'use strict';
const {diningSteps}=require('./dining-steps');

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {bootTempApp,enterBusinessWorkspace}=require('./commercial-responsive');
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
    // Test setup uses the real registration endpoint with this browser context's cookies.
    const registered=await p.request.post(app.origin+'/api/auth/register',{headers:{origin:app.origin},data:{
      email:'folio-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
    }});
    assert.equal(registered.status(),201,await registered.text());
    await enterBusinessWorkspace(p, app.origin, 'restaurant', { registered: true });

    const setup=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json();
      const base='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(route,body){
        const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!r.ok)throw Error(route+' '+(await r.text()));return r.json();
      }
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const product=async(sku,name,salePriceVnd)=>(await api('/products',{sku,name,salePriceVnd,costVnd:10000,category:'Nhà hàng',unit:'phần',inventoryTracked:true})).product.id;
      const tea=await product('SPL-TEA','Trà sen QA',30000), food=await product('SPL-FOOD','Cơm QA',40000);
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:[tea,food].map(productId=>({productId,quantity:8,unitCostVnd:10000})),amountPaidVnd:160000,method:'bank_transfer'});
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,warehouse,tea,food};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const steps=diningSteps(p);
    for(const label of ['A1','A2'])await steps.addTable('Tầng 1',label,6);
    async function fillTable(label,party,name,product,quantity,station){
      const add=await steps.openTable(label,name,party);
      await add.locator('[name=productId]').selectOption(product);
      await add.locator('[name=quantity]').fill(String(quantity));
      await add.locator('[name=station]').selectOption(station);
      await add.getByRole('button',{name:'Thêm món',exact:true}).click();
      await steps.send();
    }
    await fillTable('A1',2,'Trà sen QA',setup.tea,3,'bar');
    await fillTable('A2',1,'Cơm QA',setup.food,2,'kitchen');
    await steps.table('A1').click();
    await steps.ticket.locator('[data-dining-action="open-move-merge"]').click();
    await p.locator('[data-dining="merge"]').getByRole('button',{name:'Gộp bàn',exact:true}).click();
    await steps.table('A1').getByText('Trống',{exact:true}).waitFor();
    await steps.table('A2').click();
    const a2=steps.ticket;
    await a2.getByText('3 khách',{exact:true}).waitFor();
    await steps.subtab('kds');
    const bar=steps.kitchenLine('Trà sen QA × 3','Bar');
    const kitchen=steps.kitchenLine('Cơm QA × 2','Bếp');
    await bar.getByText('Tầng 1 · A2',{exact:true}).waitFor();
    await kitchen.getByText('Tầng 1 · A2',{exact:true}).waitFor();
    await screenshots('16-dining-merged-existing-tickets');
    await steps.serve(bar);
    await steps.subtab('');
    const split=await steps.split();
    await split.locator('[name^=portion]').fill('1');
    await split.locator('[name=cashReceived]').fill('30000');
    await split.getByText('30.000 ₫',{exact:true}).waitFor();
    await screenshots('17-dining-split-selection');
    const [first]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      split.getByRole('button',{name:'Thu phần đã chọn',exact:true}).click()]);
    assert.equal(first.status(),201,await first.text());
    const one=await first.json();
    assert.equal(one.order.totalVnd,'30000');assert.equal(one.diningSettlement.closed,false);
    await a2.locator('.dining-total-main').getByText('140.000 ₫',{exact:true}).waitFor();
    await a2.getByText(/Đã thu 1\/3/).waitFor();
    await steps.subtab('kds');
    await kitchen.getByText('Tầng 1 · A2',{exact:true}).waitFor();
    async function stocks(){
      return p.evaluate(async s=>{
        const rows=(await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json()).products;
        const cash=(await (await fetch(s.base+'/cash-register')).json()).session.expectedCashVnd;
        return {stock:[s.tea,s.food].map(id=>Number(rows.find(x=>x.id===id).on_hand)),cash};
      },setup);
    }
    assert.deepEqual(await stocks(),{stock:[7,8],cash:'130000'});
    await screenshots('18-dining-split-paid-remainder-open');
    await steps.serve(kitchen);
    await steps.subtab('');
    const full=await steps.payment(true);
    await full.locator('[name=cashReceived]').fill('0');
    await full.locator('[name=bankReceived]').fill('140000');
    const [second]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      full.getByRole('button',{name:'Xác nhận thu tiền',exact:true}).click()]);
    assert.equal(second.status(),201,await second.text());
    const two=await second.json();
    assert.equal(two.order.totalVnd,'140000');assert.equal(two.diningSettlement.closed,true);
    await steps.history('A2',one.order,two.order);
    assert.deepEqual(await stocks(),{stock:[5,6],cash:'130000'});
    await screenshots('19-dining-two-receipts-table-free');
    assert.deepEqual(errors,[]);
    console.log('PASS: merged A1 → A2, existing bar/kitchen tickets stayed sent, collected 30,000 for one tea; 140,000 and unfinished food stayed on table. Paid final 140,000 by bank; stock 8/8 → 7/8 → 5/6, drawer 130,000, two real POS orders and table free.');
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-3000));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
