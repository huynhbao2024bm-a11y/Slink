'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {bootTempApp}=require('./commercial-responsive');
const {randomUUID}=require('node:crypto');
async function run(){
  const driver=process.env.SLINK_PLAYWRIGHT_MODULE || 'playwright';
  const {chromium}=require(driver);
  const opt={headless:true};
  if(process.env.SLINK_CHROMIUM_MODULE){
    const portable=await import(pathToFileURL(require.resolve('@sparticuz/chromium',{paths:[process.env.SLINK_CHROMIUM_MODULE]})).href);
    const provider=portable.default||portable;
    opt.executablePath=await provider.executablePath();
    opt.args=['--no-sandbox','--disable-dev-shm-usage'];
  } else if(process.env.PLAYWRIGHT_EXECUTABLE_PATH){opt.executablePath=process.env.PLAYWRIGHT_EXECUTABLE_PATH;}
  const dir=process.env.SLINK_E2E_SCREENSHOT_DIR;
  if(dir)await fs.mkdir(dir,{recursive:true});
  const app=await bootTempApp();
  let browser;
  try{
    browser=await chromium.launch(opt);
    const p=await browser.newPage({viewport:{width:1440,height:1000}});
    p.setDefaultTimeout(8000);
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.on('response',r=>{if(r.status()>=500)errors.push(r.status()+' '+r.url());});
    const screenshots=async name=>{if(dir){
      await p.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await p.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',fullPage:true});
    }};
    const registered=await p.request.post(app.origin+'/api/auth/register',{headers:{origin:app.origin},data:{
      email:'ws-price-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Đại lý kiểm thử QA',
    }});
    assert.equal(registered.status(),201,await registered.text());
    await p.goto(app.origin,{waitUntil:'networkidle'});
    await p.locator('.app-shell').waitFor({state:'visible'});
    const onboard=p.locator("button[form='business-profile-onboarding']");
    await onboard.waitFor({state:'visible',timeout:4000}).catch(()=>{});
    if(await onboard.isVisible()){
      await p.locator('.business-profile-choices .business-profile-choice:visible').filter({hasText:'Cửa hàng bán lẻ'}).first().click();
      await onboard.click();
      await p.locator('#modal').waitFor({state:'hidden'});
    }
    const tour=p.locator("[data-action='guided-tour-skip']:visible").first();
    await tour.waitFor({state:'visible',timeout:2500}).catch(()=>{});
    if(await tour.isVisible())await tour.click();
    const settings=p.locator(".sidebar [data-route='settings']").first();
    if(!await settings.isVisible())await settings.locator('xpath=ancestor::details[1]/summary').click();
    await settings.click();
    const profile=p.locator('form[data-workflow-profile]');
    await profile.locator('[name=model]').selectOption('wholesale');
    const [setProfile]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/workflow-profile')&&r.request().method()==='PUT'),
      profile.getByRole('button',{name:'Lưu nghiệp vụ chuyên ngành'}).click()]);
    assert.equal(setProfile.status(),200);
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.version===2);


    const setup=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json();
      const base='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(suffix,body){
        const res=await fetch(base+suffix,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!res.ok)throw Error(suffix+' '+await res.text());return res.json();
      }
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const customer=(await api('/customers',{name:'Đại lý Sen QA',customerType:'agency'})).customer;
      const product=(await api('/products',{name:'Trà chai QA',sku:'WS-E2E',category:'Đồ uống',unit:'chai',salePriceVnd:15000,costVnd:6000,lowStockThreshold:0,inventoryTracked:true})).product;
      await api('/purchases',{warehouseId:warehouse,supplierName:'NCC QA',items:[{productId:product.id,quantity:120,unitCostVnd:6000}],amountPaidVnd:720000,method:'bank_transfer'});
      return {base,warehouse,product:product.id,customer:customer.id};
    });
    const nav=p.locator(".sidebar [data-route='wholesale']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const lookup=p.locator("form[data-ws='product']");
    await lookup.locator('[name=search]').fill('Trà chai QA');
    await lookup.getByRole('button',{name:'Tìm hàng'}).click();
    const panel=p.locator('details[data-ws-pricing]');
    await panel.locator('summary').click();
    await panel.getByRole('button',{name:'Mở quy tắc bán sỉ'}).click();
    const rule=panel.locator("form[data-ws='policy-save']");
    await rule.locator('[name=minimum]').fill('10');await rule.locator('[name=multiple]').fill('10');
    for(const [i,[qty,price]] of [[10,13000],[50,11000],[100,10000]].entries()){
      if(i>0)await rule.getByRole('button',{name:'Thêm bậc giá'}).click();
      const row=rule.locator('[data-ws-tier]').nth(i);
      await row.locator('[data-tier-from]').fill(String(qty));await row.locator('[data-tier-unit]').fill(String(price));
    }
    const [saved]=await Promise.all([p.waitForResponse(r=>r.url().includes('/wholesale/pricing/')&&r.request().method()==='PUT'),
      rule.getByRole('button',{name:'Lưu quy tắc bán sỉ'}).click()]);
    assert.equal(saved.status(),200,await saved.text());
    await panel.getByRole('heading',{name:'Trà chai QA · phiên bản 1'}).waitFor();
    await screenshots('32-ban-si-bac-gia-dai-ly');
    await panel.locator('summary').click();
    const selectCustomer=p.locator("form[data-ws='customer']");
    await selectCustomer.locator('[name=search]').fill('Đại lý Sen QA');
    await selectCustomer.getByRole('button',{name:'Tìm khách sỉ'}).click();
    const quote=p.locator("form[data-ws='quote']");
    await quote.locator('[name=customerId]').selectOption(setup.customer);
    await quote.locator('[name=reference]').fill('BG-BAC');
    const add=p.locator("form[data-ws='add']");
    await add.locator('[name=productId]').selectOption(setup.product);
    await add.getByRole('button',{name:'Thêm vào báo giá'}).click();
    const qty=quote.locator('[name="qty.'+setup.product+'"]'),unit=quote.locator('[name="unit.'+setup.product+'"]');
    async function preview(n,code){
      await qty.fill(String(n));
      const [r]=await Promise.all([p.waitForResponse(x=>x.url().endsWith('/wholesale/quote-pricing')),quote.getByRole('button',{name:'Tính giá bán sỉ'}).click()]);
      assert.equal(r.status(),code,await r.text());
      return r.json();
    }
    assert.equal((await preview(9,409)).error.code,'wholesale_below_minimum');
    assert.equal((await preview(55,409)).error.code,'wholesale_pack_multiple');
    await quote.getByRole('alert').waitFor();
    await screenshots('33-ban-si-chan-sai-boi-so');
    assert.equal((await preview(50,200)).lines[0].pricing.unitVnd,'11000');
    await quote.getByText('Giá Đại lý từ 50 · tối thiểu 10 · bội số 10').waitFor();
    assert.equal((await preview(100,200)).lines[0].pricing.unitVnd,'10000');
    await quote.getByText('Giá Đại lý từ 100 · tối thiểu 10 · bội số 10').waitFor();
    assert.equal(await unit.inputValue(),'10000');
    await quote.getByRole('button',{name:'Lưu báo giá',exact:true}).click();
    const card=p.locator('article').filter({has:p.getByRole('heading',{name:'BG-BAC · Đại lý Sen QA',exact:true})});
    await card.getByText('Tổng báo giá 1.000.000 ₫',{exact:true}).waitFor();
    const [download]=await Promise.all([p.waitForEvent('download'),card.getByRole('button',{name:'Tải thông tin báo giá'}).click()]);
    assert.match(await fs.readFile(await download.path(),'utf8'),/Tổng: 1\.000\.000/);
    async function ledger(){
      return p.evaluate(async s=>{
        const b=await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json();
        const row=b.products.find(x=>x.id===s.product);
        const d=await (await fetch(s.base+'/customers/'+s.customer+'/debts')).json();
        return [Number(row.on_hand),Number(row.reserved),String(d.balanceVnd)];
      },setup);
    }
    assert.deepEqual(await ledger(),[120,0,'0']);
    // Change the live rate; the previously issued quote still uses its original rate.
    await panel.locator('summary').click();
    await rule.locator('[data-tier-unit]').nth(2).fill('10500');
    const [edited]=await Promise.all([p.waitForResponse(r=>r.url().includes('/wholesale/pricing/')&&r.request().method()==='PUT'),
      rule.getByRole('button',{name:'Lưu quy tắc bán sỉ'}).click()]);
    assert.equal(edited.status(),200,await edited.text());
    await panel.getByRole('heading',{name:'Trà chai QA · phiên bản 2'}).waitFor();
    await card.getByText('Tổng báo giá 1.000.000 ₫',{exact:true}).waitFor();
    await card.getByRole('button',{name:'Chuyển thành đơn sỉ và giữ hàng'}).click();
    const ship=card.locator("form[data-ws='ship']");
    await ship.waitFor();assert.deepEqual(await ledger(),[120,100,'0']);
    async function deliver(ref,qty){
      await ship.locator('[name=reference]').fill(ref);
      await ship.locator('[name="deliver.'+setup.product+'"]').fill(String(qty));
      const [r]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),ship.getByRole('button',{name:'Ghi nhận đã giao và tạo khoản phải thu'}).click()]);
      assert.equal(r.status(),201,await r.text());
      const saved=await r.json();await card.getByText(ref+' · '+saved.order.number,{exact:true}).waitFor();return saved.order;
    }
    const one=await deliver('BG-P1',17);
    assert.equal(one.totalVnd,'170000');assert.deepEqual(await ledger(),[103,83,'170000']);
    const two=await deliver('BG-P2',83);
    assert.equal(two.totalVnd,'830000');assert.deepEqual(await ledger(),[20,0,'1000000']);
    await screenshots('34-ban-si-gia-da-chot-sau-hai-dot');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',rates:[13000,11000,10000],changedRate:10500,
      receipts:[[one.number,17,one.totalVnd],[two.number,83,two.totalVnd]],stock:[[120,0,'0'],[120,100,'0'],[103,83,'170000'],[20,0,'1000000']]},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4200));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
