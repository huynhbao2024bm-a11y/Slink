'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {bootTempApp,registerOwnerInBrowser}=require('./commercial-responsive');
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
    await registerOwnerInBrowser(p, app.origin);
    const tour=p.locator("[data-action='guided-tour-skip']:visible").first();
    await tour.waitFor({state:'visible',timeout:2500}).catch(()=>{});
    if(await tour.isVisible())await tour.click();
    const settings=p.locator(".sidebar [data-route='settings']").first();
    if(!await settings.isVisible())await settings.locator('xpath=ancestor::details[1]/summary').click();
    await settings.click();
    const profile=p.locator('form[data-workflow-profile]');
    await profile.locator('[name=model]').selectOption('restaurant');
    const [setProfile]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/workflow-profile')&&r.request().method()==='PUT'),
      profile.getByRole('button',{name:'Lưu nghiệp vụ chuyên ngành'}).click()]);
    assert.equal(setProfile.status(),200);
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.version===2);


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
    await nav.click();
    const tbl=p.locator("form[data-dining='table']");
    await tbl.locator('[name=area]').fill('Tầng 1');await tbl.locator('[name=label]').fill('A1');
    await tbl.getByRole('button',{name:'Thêm bàn',exact:true}).click();
    const table=p.locator('article').filter({has:p.getByRole('heading',{name:'Tầng 1 · A1',exact:true})});
    await table.getByRole('button',{name:'Mở bàn',exact:true}).click();
    await table.locator('[name=query]').fill('Cà phê đen');
    await table.getByRole('button',{name:'Tìm món',exact:true}).click();
    await table.locator('[name=productId]').selectOption(setup.product);
    await table.locator('[name=quantity]').fill('2');
    await table.locator('[name=station]').selectOption('bar');
    await table.locator('[name=note]').fill('Ít đá');
    await table.getByRole('button',{name:'Thêm món',exact:true}).click();
    await table.getByRole('button',{name:'Gửi món mới',exact:true}).click();
    const queue=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bar',exact:true})});
    await queue.getByText('A1 · Cà phê đen QA × 2',{exact:true}).waitFor();
    await screenshots('05-dining-bar-queue');
    await queue.getByRole('button',{name:'Bắt đầu',exact:true}).click();
    await queue.getByRole('button',{name:'Báo xong',exact:true}).click();
    await queue.getByRole('button',{name:'Đã phục vụ',exact:true}).click();
    await table.getByRole('button',{name:'Thu tiền và đóng bàn',exact:true}).waitFor();
    await table.locator('[name=cashReceived]').fill('40000');
    await table.locator('[name=bankReceived]').fill('20000');
    await screenshots('06-dining-before-charge');
    const [sold]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),table.getByRole('button',{name:'Thu tiền và đóng bàn',exact:true}).click()]);
    assert.equal(sold.status(),201,await sold.text());
    const order=(await sold.json()).order;
    assert.equal(order.totalVnd,'60000');assert.equal(order.paidVnd,'60000');
    assert.deepEqual(order.payments,[{method:'cash',amountVnd:'40000'},{method:'bank_transfer',amountVnd:'20000'}]);
    await table.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    await p.getByText('A1 · '+order.number,{exact:true}).waitFor();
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
