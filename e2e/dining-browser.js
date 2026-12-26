'use strict';
const {diningSteps}=require('./dining-steps');

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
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
    const screenshots=async name=>{if(dir) await p.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',fullPage:true});};
    await enterBusinessWorkspace(p, app.origin, 'restaurant');


    const setup=await p.evaluate(async()=>{
      const who=await (await fetch('/api/auth/me')).json();
      const base='/api/stores/'+who.stores[0].id;
      const csrf=document.cookie.split('; ').find(v=>v.startsWith('slink_csrf='))?.split('=')[1];
      async function api(suffix,body){const res=await fetch(base+suffix,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!res.ok)throw new Error(suffix+': '+(await res.text()));return res.json();}
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const product=(await api('/products',{name:'Cà phê đen QA',sku:'DINING-QA',category:'Đồ uống',unit:'ly',salePriceVnd:30000,costVnd:6000,lowStockThreshold:0,inventoryTracked:true})).product;
      await api('/purchases',{warehouseId:warehouse,supplierName:'NCC kiểm thử',items:[{productId:product.id,quantity:5,unitCostVnd:6000}],amountPaidVnd:30000,method:'bank_transfer'});
      await api('/cash-register/open',{openingFloatVnd:100000});return {base,warehouse,product:product.id};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    const steps=diningSteps(p);
    await steps.addTable('Tầng 1','A1');
    const add=await steps.openTable('A1','Cà phê đen');
    await add.locator('[name=productId]').selectOption(setup.product);
    await add.locator('[name=quantity]').fill('2');
    await add.locator('[name=station]').selectOption('bar');
    await add.locator('summary').click();
    await add.locator('[name=note]').fill('Ít đá');
    await add.getByRole('button',{name:'Thêm món',exact:true}).click();
    await steps.send();
    await steps.subtab('kds');
    const queue=steps.kitchenLine('Cà phê đen QA × 2','Bar');
    await queue.getByText('Tầng 1 · A1',{exact:true}).waitFor();
    await queue.getByText('Ít đá',{exact:true}).waitFor();
    await screenshots('05-dining-bar-queue');
    await steps.serve(queue);
    await steps.subtab('');
    const pay=await steps.payment(true);
    await pay.locator('[name=cashReceived]').fill('40000');
    await pay.locator('[name=bankReceived]').fill('20000');
    await screenshots('06-dining-before-charge');
    const [sold]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),pay.getByRole('button',{name:'Xác nhận thu tiền',exact:true}).click()]);
    assert.equal(sold.status(),201,await sold.text());
    const order=(await sold.json()).order;
    assert.equal(order.totalVnd,'60000');assert.equal(order.paidVnd,'60000');
    assert.deepEqual(order.payments,[{method:'cash',amountVnd:'40000'},{method:'bank_transfer',amountVnd:'20000'}]);
    await steps.history('A1',order);
    const after=await p.evaluate(async f=>{
      const r=await (await fetch(f.base+'/products?warehouseId='+f.warehouse)).json();
      return Number(r.products.find(p=>p.id===f.product).on_hand);
    },setup);
    assert.equal(after,3);
    assert.deepEqual(errors,[]);
    await screenshots('07-dining-paid-and-table-free');
    console.log('PASS: UI opened table; sent two drinks to bar; advanced prep states; charged '+order.number+' for 40,000 cash and 20,000 bank VND; stock 5 → 3; table reopened.');
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-2000));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
