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
      email:'recipe-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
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
      const product=async(sku,name,unit,inventoryTracked,salePriceVnd)=>(await api('/products',{sku,name,salePriceVnd,costVnd:1000,category:'Đồ uống',unit,inventoryTracked})).product.id;
      const latte=await product('B-LATTE','Latte kiểm thử','ly',false,30000);
      const coffee=await product('B-CF','NL Cà phê','kg',true,2000);
      const milk=await product('B-SUA','NL Sữa','lít',true,2000);
      const cup=await product('B-LY','NL Ly','cái',true,2000);
      const lid=await product('B-NAP','NL Nắp','cái',true,2000);
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:
        [[coffee,0.1],[milk,0.5],[cup,5],[lid,5]].map(([productId,quantity])=>({productId,quantity,unitCostVnd:1000})),amountPaidVnd:0,method:'bank_transfer'});
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,warehouse,latte,coffee,milk,cup,lid};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    await p.getByText('Định lượng nguyên liệu',{exact:true}).click();
    const find=p.locator("[data-dining='recipe-find']");
    await find.locator('[name=query]').fill('Latte');
    await find.getByRole('button',{name:'Tìm món pha chế'}).click();
    await p.getByRole('button',{name:'Mở công thức'}).click();
    const editor=p.locator("[data-dining='recipe-save']");
    await editor.locator('[name=ingredientQuery]').fill('NL');
    await editor.getByRole('button',{name:'Tìm nguyên liệu',exact:true}).click();
    await editor.getByText('4 nguyên liệu phù hợp.').waitFor();
    for(const [index,[id,q]] of [[setup.coffee,'0.018'],[setup.milk,'0.125'],[setup.cup,'1'],[setup.lid,'1']].entries()){
      if(index>0)await editor.getByRole('button',{name:'Thêm dòng nguyên liệu'}).click();
      const row=editor.locator('[data-recipe-row]').nth(index);
      await row.locator('[name=ingredient]').selectOption(id);
      await row.locator('[name=quantity]').fill(q);
    }
    const [save]=await Promise.all([p.waitForResponse(r=>r.url().includes('/dining/recipes/')&&r.request().method()==='PUT'),
      editor.getByRole('button',{name:'Lưu công thức'}).click()]);
    assert.equal(save.status(),200,await save.text());
    await p.getByRole('heading',{name:'Latte kiểm thử · phiên bản 1'}).waitFor();
    await screenshots('20-dinh-luong-nguyen-lieu');
    const table=p.locator("form[data-dining='table']");
    await table.locator('[name=area]').fill('Quầy');await table.locator('[name=label]').fill('C1');
    await table.getByRole('button',{name:'Thêm bàn',exact:true}).click();
    const card=p.locator('article').filter({has:p.getByRole('heading',{name:'Quầy · C1',exact:true})});
    await card.getByRole('button',{name:'Mở bàn',exact:true}).click();
    await card.locator('[name=query]').fill('Latte');
    await card.getByRole('button',{name:'Tìm món',exact:true}).click();
    await card.locator('[name=productId]').selectOption(setup.latte);
    await card.locator('[name=quantity]').fill('3');await card.locator('[name=station]').selectOption('bar');
    await card.getByRole('button',{name:'Thêm món',exact:true}).click();
    await card.getByText(/Định lượng v1/).waitFor();
    await card.getByRole('button',{name:'Gửi món mới'}).click();
    const bar=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bar',exact:true})});
    for(const name of ['Bắt đầu','Báo xong','Đã phục vụ'])await bar.getByRole('button',{name,exact:true}).click();
    const stocks=()=>p.evaluate(async s=>{
      const products=(await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json()).products;
      const money=(await (await fetch(s.base+'/cash-register')).json()).session.expectedCashVnd;
      return {stock:[s.coffee,s.milk,s.cup,s.lid].map(id=>Number(products.find(x=>x.id===id).on_hand)),money};
    },setup);
    assert.deepEqual(await stocks(),{stock:[0.1,0.5,5,5],money:'100000'});
    await card.getByText('Tách hóa đơn theo món').click();
    const split=card.locator("[data-dining='pay-split']");
    await split.locator('[name^=portion]').fill('1');await split.locator('[name=cashReceived]').fill('30000');
    const [part]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),split.getByRole('button',{name:'Thu phần món đã chọn'}).click()]);
    assert.equal(part.status(),201,await part.text());const one=await part.json();
    await card.getByText('Còn phải thu: 60.000 ₫',{exact:true}).waitFor();
    assert.deepEqual(await stocks(),{stock:[0.082,0.375,4,4],money:'130000'});
    await screenshots('21-dinh-luong-thu-mot-phan');
    const final=card.locator("[data-dining='pay']");
    const [last]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),final.getByRole('button',{name:'Thu tiền và đóng bàn'}).click()]);
    assert.equal(last.status(),201,await last.text());const two=await last.json();
    await p.getByText('C1 · '+one.order.number,{exact:true}).waitFor();
    await p.getByText('C1 · '+two.order.number,{exact:true}).waitFor();
    await card.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    assert.deepEqual(await stocks(),{stock:[0.046,0.125,2,2],money:'190000'});
    await screenshots('22-dinh-luong-hai-hoa-don');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',orders:[{number:one.order.number,totalVnd:one.order.totalVnd},{number:two.order.number,totalVnd:two.order.totalVnd}],
      stocksCoffeeKgMilkLiterCupLid:[[0.1,0.5,5,5],[0.082,0.375,4,4],[0.046,0.125,2,2]],cashVnd:'190000'},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
