'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {bootTempApp,completeSequentialOnboarding}=require('./commercial-responsive');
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
    await completeSequentialOnboarding(p,{model:'cafe'});
    await p.locator('.app-shell').waitFor({state:'visible'});
    const tour=p.locator("[data-action='guided-tour-skip']:visible").first();
    await tour.waitFor({state:'visible',timeout:2500}).catch(()=>{});
    if(await tour.isVisible())await tour.click();
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.model==='cafe'&&window.Slink.state.store.workspaceWorkflow?.locked===true);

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
    await p.reload({waitUntil:'networkidle'});
    if(await tour.isVisible().catch(()=>false))await tour.click();
    await p.locator('.slink-split').first().waitFor({state:'visible'});
    for(const [id,total] of [[setup.first,'30.000'],[setup.second,'70.000']]){
      await p.locator(`.dining-drink-card[data-product-id='${id}']`).click();
      const modalForm=p.locator(".modal:not([hidden]) form[data-dining='cafe-add']");
      await modalForm.waitFor({state:'visible'});
      await modalForm.locator("[name=station]").selectOption('bar');
      await modalForm.getByRole('button',{name:'Thêm vào đơn',exact:true}).click();
      await p.locator('#modal[hidden]').waitFor({state:'attached'});
      await p.locator('.dining-ticket .dining-total-main').getByText(total+' ₫',{exact:false}).waitFor();
    }
    await p.locator('.dining-ticket').getByRole('button',{name:'Gửi Bar',exact:true}).click();
    await p.locator("[data-dining-subtab='kds']").click();
    await p.locator('.dining-kds-grid').waitFor({state:'visible'});
    const first=p.locator('.dining-kds-card').filter({hasText:'Latte làm lại'});
    const second=p.locator('.dining-kds-card').filter({hasText:'Latte hủy'});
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
      await row.getByText('Trả/Làm lại',{exact:true}).click();
      await row.getByRole('button',{name:'Mở xử lý làm lại / hủy'}).click();
      const edit=row.locator("[data-dining='remedy']");
      await edit.locator('[name=action]').selectOption(action);
      await edit.locator('[name=reason]').fill(reason);
      await edit.locator('[name=wasteMode]').selectOption('record');
      await edit.locator('[name=warehouseId]').selectOption(setup.warehouse);
      await edit.getByRole('spinbutton',{name:'Sữa thử',exact:true}).fill(amount);
      if(action==='remake')await screenshots('29-xu-ly-mon-lam-lai');
      const [saved]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/remedy')&&r.request().method()==='POST'),
        edit.getByRole('button',{name:'Xác nhận',exact:true}).click()]);
      assert.equal(saved.status(),201,await saved.text());
      return (await saved.json()).remedy;
    }
    const one=await remedy(first,'remake','0.075','Pha sai, chỉ bỏ 75 mL');
    await first.getByText(/Làm lại #1/).waitFor();
    const middle=await snap();
    assert.equal(middle.milk,0.925);assert.equal(middle.revenue,'0');assert.equal(middle.till,'100000');
    const two=await remedy(second,'cancel','0.150','Hủy ly đã pha sai');
    const beforePay=await snap();
    assert.equal(beforePay.milk,0.775);assert.equal(beforePay.count,0);assert.equal(beforePay.till,'100000');
    await p.locator('details summary',{hasText:'Xử lý món gần đây'}).waitFor();
    await screenshots('30-xu-ly-mon-tra-lai-bar-va-huy');
    for(const step of ['Bắt đầu','Báo xong','Đã phục vụ'])await first.getByRole('button',{name:step,exact:true}).click();
    await p.locator("[data-dining-subtab='']").click();
    await p.locator('.dining-ticket .dining-total-main').getByText('30.000 ₫',{exact:false}).waitFor();
    await p.locator("[data-dining-action='open-pay-modal']").click();
    const pay=p.locator(".modal:not([hidden]) form[data-dining='pay']");
    await pay.waitFor({state:'visible'});
    const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      pay.getByRole('button',{name:'Xác nhận thu tiền',exact:true}).click()]);
    assert.equal(response.status(),201,await response.text());
    const sold=(await response.json()).order;
    assert.equal(sold.totalVnd,'30000');
    await p.locator('.dining-ticket').getByText('Đơn mới',{exact:true}).waitFor();
    const end=await snap();assert.equal(end.milk,0.675);assert.equal(end.till,'130000');assert.equal(end.count,1);
    assert.deepEqual(new Set(end.waste.map(x=>x.id)),new Set([one.wasteId.slice(0,8),two.wasteId.slice(0,8)]));
    await screenshots('31-xu-ly-mon-mot-hoa-don-va-hai-phieu');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',order:sold.number,before:start,afterRemake:middle,beforePay,afterPay:end},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
