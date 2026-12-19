'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {bootTempApp, registerOwnerInBrowser, loadPlaywright, launchBrowser}=require('./commercial-responsive');

async function run() {
  let serial = 0;
  let stockProduct;
  const aiClient = {
    async generateChatTurn({messages}) {
      const calls = messages.at(-1).role === 'user' ? stockProduct ? [{
        id:randomUUID(), name:'propose_receive_stock',args:{productId:stockProduct,quantity:7}
      }] : Array.from({length:4}, () => ({
        id:randomUUID(), name:'propose_record_expense',
        args:{amountVnd:10000 + ++serial, category:'Vận hành',method:'bank_transfer',note:'Chi thử '+serial}
      })) : [];
      return {text:calls.length?'':'Đã lập đề xuất.',toolCalls:calls,modelUsed:'fixture',providerUsed:'fixture'};
    }
  };
  const app = await bootTempApp({aiClient});
  let browser;
  try {
    browser = await launchBrowser(loadPlaywright().chromium);
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(8000);
    await registerOwnerInBrowser(page,app.origin);
    const tour = page.locator("[data-action='guided-tour-skip']:visible").first();
    if(await tour.isVisible()) await tour.click();
    const exit = page.locator("[data-action='exit-pos']:visible").first();
    if(await exit.isVisible()) await exit.click();
    await page.locator('[data-route=finance]:visible').first().click();
    await page.locator('#topbar-sik-btn').click();
    const input = page.locator('#sik-pane input[name=sikInput]');
    for(let i=1;i<=3;i++) {
      await input.fill('Đề xuất bốn phiếu chi chuyển khoản đợt '+i);
      const [chat] = await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/sik/chat')),
        input.press('Enter')
      ]);
      assert.equal(chat.status(),200);
      assert.equal((await chat.json()).pendingActions.length,4);
      await page.locator('.sik-batch-bar strong').filter({hasText:String(4*i)}).waitFor({timeout:3500});
    }
    const shown = await page.locator('[data-sik-confirm]').evaluateAll(items=>items.map(e=>e.dataset.sikConfirm));
    assert.equal(new Set(shown).size,12);
    const batchButton = page.locator('[data-sik-confirm-batch]');
    assert.ok(await batchButton.isDisabled());
    const picks = page.locator('[data-sik-pick]');
    for(let i=0;i<11;i++) await picks.nth(i).check();
    assert.ok(await batchButton.isDisabled());
    await picks.nth(10).uncheck();
    const selected = await page.locator('[data-sik-pick]:checked').evaluateAll(items=>items.map(e=>e.dataset.sikPick));
    const [result] = await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/sik/actions/confirm-batch')),
      page.locator('[data-sik-confirm-batch]').click()
    ]);
    const submitted=result.request().postDataJSON().actionIds;
    const output=await result.json();
    console.log('batch',{shown:shown.length,sent:submitted.length,confirmed:output.confirmedCount,status:result.status()});
    assert.equal(result.status(),200);
    assert.equal(output.confirmedCount,10);
    assert.deepEqual(submitted,selected);
    await page.locator('.sik-batch-bar strong').filter({hasText:'2'}).waitFor();
    assert.equal(await page.locator('[data-sik-confirm]').count(),2);
    stockProduct = await page.evaluate(async () => {
      const S = window.Slink;
      const product = await S.fn.apiRequest('/api/stores/' + S.state.store.id + '/products', {
        method:'POST',body:{name:'Giấy thử',sku:'PAPER-QA',unit:'tờ',salePriceVnd:2000,costVnd:1000,inventoryTracked:true,
          purchasePack:{name:'ram',size:'100',quantity:'1',unitCostVnd:'100000'}}
      });
      return product.product.id;
    });
    await input.fill('Tăng thêm 7 tờ giấy thử');
    await input.press('Enter');
    await page.locator('[data-sik-purchase]').click();
    const form = page.locator('form[data-form=receive]');
    await form.waitFor();
    assert.equal(Number(await form.locator('[data-purchase-quantity]').inputValue()),7);
    assert.equal(await form.locator('select option:checked').evaluateAll((opts,id)=>opts.some(opt=>opt.value===id),stockProduct),true);
    assert.equal(await form.locator('[data-purchase-mode]').evaluateAll(els=>els.some(e=>e.value==='pack')),false);
    const fresh = await page.evaluate(async id=>{
      const S=window.Slink;
      const data=await S.fn.networkRequest('/api/stores/'+S.state.store.id+'/products?productId='+id);
      return data.products.find(p=>p.id===id).on_hand;
    },stockProduct);
    assert.equal(Number(fresh),0);
    console.log('Converted stock suggestion to a 7-sheet purchase draft, no stock posted.');
    assert.equal(submitted.filter(id=>!shown.includes(id)).length,0,'Submitted expenses must match cards available for review');
  } finally {
    await browser?.close();
    await app.close();
  }
}
run().catch(e=>{console.error(e.message.slice(0,300),e.stack.split('\n')[1]);process.exitCode=1});
