'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {bootTempApp}=require('./commercial-responsive');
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
      email:'waste-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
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
    await profile.locator('[name=model]').selectOption('cafe');
    const [setProfile]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/workflow-profile')&&r.request().method()==='PUT'),
      profile.getByRole('button',{name:'Lưu nghiệp vụ chuyên ngành'}).click()]);
    assert.equal(setProfile.status(),200);
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.version===2);

    const setup=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json();
      const base='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(route,body){
        const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!r.ok)throw Error(route+' '+(await r.text()));return r.json();
      }
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const product=async(sku,name,unit)=>(await api('/products',{sku,name,salePriceVnd:12000,costVnd:1000,category:'Nguyên liệu',unit,inventoryTracked:true})).product.id;
      const milk=await product('W-SUA','NL Sữa','lít');
      const cups=await product('W-LY','NL Ly','cái');
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:[milk,cups].map(productId=>({productId,quantity:5,unitCostVnd:1000})),amountPaidVnd:0,method:'bank_transfer'});
      await api('/cash-register/open',{openingFloatVnd:100000});
      await api('/sales',{warehouseId:warehouse,items:[{productId:cups,quantity:1}],tenders:[{method:'cash',amountReceivedVnd:'12000'}]});
      return {base,warehouse,milk,cups};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const head=p.getByText('Ghi hao hụt nguyên liệu',{exact:true});
    await head.click();
    await p.getByRole('button',{name:'Tải danh sách kho'}).click();
    const pick=p.locator("form[data-dining='waste-warehouse']");
    await pick.locator('[name=warehouseId]').selectOption(setup.warehouse);
    await pick.getByRole('button',{name:'Chọn kho / xem lịch sử'}).click();
    const entry=p.locator("form[data-dining='waste-save']");
    await entry.locator('[name=reason]').selectOption('prep_error');
    await entry.locator('[name=note]').fill('Pha nhầm hai ly khi đổi ca');
    await entry.locator('[name=wasteQuery]').fill('NL');
    await entry.getByRole('button',{name:'Tìm nguyên liệu hao hụt',exact:true}).click();
    await entry.getByText('2 nguyên liệu phù hợp.').waitFor();
    await entry.getByRole('button',{name:'Thêm dòng hao hụt'}).click();
    for(const [i,[id,qty]] of [[setup.milk,'0.250'],[setup.cups,'2']].entries()){
      const row=entry.locator('[data-waste-row]').nth(i);
      await row.locator('[name=ingredient]').selectOption(id);
      await row.locator('[name=quantity]').fill(qty);
    }
    const snapshot=()=>p.evaluate(async s=>{
      const fetchJSON=async path=>await (await fetch(s.base+path)).json();
      const products=(await fetchJSON('/products?warehouseId='+s.warehouse)).products;
      const drawer=(await fetchJSON('/cash-register')).session.expectedCashVnd;
      const summary=(await fetchJSON('/analytics')).summary;
      return {stocks:[s.milk,s.cups].map(id=>Number(products.find(x=>x.id===id).on_hand)),drawer,summary};
    },setup);
    const before=await snapshot();
    assert.deepEqual(before.stocks,[5,4]);assert.equal(before.drawer,'112000');assert.equal(before.summary.netSalesVnd,'12000');
    await screenshots('23-hao-hut-nhap-hai-dong');
    const [saved]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/dining/waste')&&r.request().method()==='POST'),entry.getByRole('button',{name:'Ghi phiếu hao hụt'}).click()]);
    assert.equal(saved.status(),201,await saved.text());const recorded=(await saved.json()).entry;
    const id=recorded.id.slice(0,8);
    await p.getByText(new RegExp('Phiếu '+id)).waitFor();
    const after=await snapshot();
    assert.deepEqual(after.stocks,[4.75,2]);assert.equal(after.drawer,before.drawer);assert.deepEqual(after.summary,before.summary);
    await p.reload({waitUntil:'networkidle'});
    if(!await head.isVisible())await nav.click();
    await head.click();
    await p.getByRole('button',{name:'Tải danh sách kho'}).click();
    await pick.locator('[name=warehouseId]').selectOption(setup.warehouse);
    await pick.getByRole('button',{name:'Chọn kho / xem lịch sử'}).click();
    await p.getByText(new RegExp('Phiếu '+id)).waitFor();
    await p.getByText(/NL Sữa: −0\.250 lít · còn 4\.750/).waitFor();
    await p.getByText(/NL Ly: −2\.000 cái · còn 2\.000/).waitFor();
    await screenshots('24-hao-hut-lich-su-sau-tai-lai');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',slip:id,stocks:[before.stocks,after.stocks],drawers:[before.drawer,after.drawer],
      netSalesVnd:[before.summary.netSalesVnd,after.summary.netSalesVnd],orderCount:[before.summary.orderCount,after.summary.orderCount]},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
