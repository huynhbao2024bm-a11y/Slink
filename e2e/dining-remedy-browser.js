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
      email:'remedy-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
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
      async function api(route,body,method='POST'){
        const r=await fetch(base+route,body?{method,headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!r.ok)throw Error(route+' '+(await r.text()));return r.json();
      }
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const product=async(sku,name,unit,inventoryTracked,salePriceVnd)=>(await api('/products',{sku,name,salePriceVnd,costVnd:1000,category:'Đồ uống',unit,inventoryTracked})).product.id;
      const first=await product('RM-A','Latte làm lại','ly',false,30000);
      const second=await product('RM-B','Latte hủy','ly',false,40000);
      const milk=await product('RM-NL','Sữa thử','lít',true,2000);
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:
        [{productId:milk,quantity:1,unitCostVnd:1000}],amountPaidVnd:0,method:'bank_transfer'});
      for(const [id,quantity] of [[first,'0.100'],[second,'0.150']])
        await api('/dining/recipes/'+id,{version:0,components:[{productId:milk,quantity}]},'PUT');
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,warehouse,first,second,milk};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const table=p.locator("form[data-dining='table']");
    await table.locator('[name=area]').fill('Quầy');await table.locator('[name=label]').fill('R1');
    await table.getByRole('button',{name:'Thêm bàn',exact:true}).click();
    const card=p.locator('article').filter({has:p.getByRole('heading',{name:'Quầy · R1',exact:true})});
    await card.getByRole('button',{name:'Mở bàn',exact:true}).click();
    await card.locator('[name=query]').fill('Latte');
    await card.getByRole('button',{name:'Tìm món',exact:true}).click();
    const add=card.locator("[data-dining='line-add']");
    for(const [id,total] of [[setup.first,'30.000'],[setup.second,'70.000']]){
      await add.locator('[name=productId]').selectOption(id);
      await add.locator('[name=station]').selectOption('bar');
      await add.getByRole('button',{name:'Thêm món',exact:true}).click();
      await card.getByText('Còn phải thu: '+total+' ₫',{exact:true}).waitFor();
    }
    await card.getByText('Còn phải thu: 70.000 ₫',{exact:true}).waitFor();
    await card.getByRole('button',{name:'Gửi món mới'}).click();
    const bar=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bar',exact:true})});
    const first=bar.locator('li').filter({hasText:'Latte làm lại'});
    const second=bar.locator('li').filter({hasText:'Latte hủy'});
    for(const row of [first,second]){
      await row.getByRole('button',{name:'Bắt đầu',exact:true}).click();
      await row.getByRole('button',{name:'Báo xong',exact:true}).click();
    }
    const snap=()=>p.evaluate(async s=>{
      const fetchJSON=async route=>await (await fetch(s.base+route)).json();
      const [products,cash,sales,waste]=await Promise.all(['/products?warehouseId='+s.warehouse,'/cash-register','/analytics','/dining/waste?warehouseId='+s.warehouse].map(fetchJSON));
      return {milk:Number(products.products.find(x=>x.id===s.milk).on_hand),till:cash.session.expectedCashVnd,
        count:sales.summary.orderCount,revenue:sales.summary.netSalesVnd,waste:waste.entries.map(x=>({id:x.id.slice(0,8),amount:x.items[0].quantity,action:x.diningRemedy?.action}))};
    },setup);
    const start=await snap();
    assert.deepEqual(start,{milk:1,till:'100000',count:0,revenue:'0',waste:[]});
    async function remedy(row,action,amount,reason){
      await row.getByText('Xử lý món đã chế biến',{exact:true}).click();
      await row.getByRole('button',{name:'Mở xử lý làm lại / hủy'}).click();
      const edit=row.locator("[data-dining='remedy']");
      await edit.locator('[name=action]').selectOption(action);
      await edit.locator('[name=reason]').fill(reason);
      await edit.locator('[name=wasteMode]').selectOption('record');
      await edit.locator('[name=warehouseId]').selectOption(setup.warehouse);
      await edit.getByRole('spinbutton',{name:'Sữa thử',exact:true}).fill(amount);
      if(action==='remake')await screenshots('29-xu-ly-mon-lam-lai');
      const [saved]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/remedy')&&r.request().method()==='POST'),
        edit.getByRole('button',{name:'Xác nhận xử lý món'}).click()]);
      assert.equal(saved.status(),201,await saved.text());
      return (await saved.json()).remedy;
    }
    const one=await remedy(first,'remake','0.075','Pha sai, chỉ bỏ 75 mL');
    await first.getByText(/Làm lại lần 1/).waitFor();
    await card.getByText('Còn phải thu: 70.000 ₫',{exact:true}).waitFor();
    const middle=await snap();
    assert.equal(middle.milk,0.925);assert.equal(middle.revenue,'0');assert.equal(middle.till,'100000');
    const two=await remedy(second,'cancel','0.150','Hủy ly đã pha sai');
    await card.getByText('Còn phải thu: 30.000 ₫',{exact:true}).waitFor();
    const beforePay=await snap();
    assert.equal(beforePay.milk,0.775);assert.equal(beforePay.count,0);assert.equal(beforePay.till,'100000');
    await p.getByRole('heading',{name:'Xử lý món gần đây'}).waitFor();
    await screenshots('30-xu-ly-mon-tra-lai-bar-va-huy');
    for(const step of ['Bắt đầu','Báo xong','Đã phục vụ'])await first.getByRole('button',{name:step,exact:true}).click();
    const pay=card.locator("[data-dining='pay']");
    const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      pay.getByRole('button',{name:'Thu tiền và đóng bàn'}).click()]);
    assert.equal(response.status(),201,await response.text());
    const sold=(await response.json()).order;
    assert.equal(sold.totalVnd,'30000');
    await card.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    const end=await snap();assert.equal(end.milk,0.675);assert.equal(end.till,'130000');assert.equal(end.count,1);
    assert.deepEqual(new Set(end.waste.map(x=>x.id)),new Set([one.wasteId.slice(0,8),two.wasteId.slice(0,8)]));
    await screenshots('31-xu-ly-mon-mot-hoa-don-va-hai-phieu');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',order:sold.number,before:start,afterRemake:middle,beforePay,afterPay:end},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
