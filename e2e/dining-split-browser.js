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
      email:'folio-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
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
    await profile.locator('[name=model]').selectOption('restaurant');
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
      const product=async(sku,name,salePriceVnd)=>(await api('/products',{sku,name,salePriceVnd,costVnd:10000,category:'Nhà hàng',unit:'phần',inventoryTracked:true})).product.id;
      const tea=await product('SPL-TEA','Trà sen QA',30000), food=await product('SPL-FOOD','Cơm QA',40000);
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:[tea,food].map(productId=>({productId,quantity:8,unitCostVnd:10000})),amountPaidVnd:160000,method:'bank_transfer'});
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,warehouse,tea,food};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const form=p.locator("form[data-dining='table']");
    for(const label of ['A1','A2']){
      await form.locator('[name=area]').fill('Tầng 1');await form.locator('[name=label]').fill(label);await form.locator('[name=capacity]').fill('6');
      const [created]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/dining/tables')&&r.request().method()==='POST'),form.getByRole('button',{name:'Thêm bàn',exact:true}).click()]);
      assert.equal(created.status(),201,await created.text());
      await p.getByRole('heading',{name:'Tầng 1 · '+label,exact:true}).waitFor();
    }
    const card=(n)=>p.locator('article').filter({has:p.getByRole('heading',{name:'Tầng 1 · '+n,exact:true})});
    const a1=card('A1'),a2=card('A2');
    async function fillTable(card,party,name,product,quantity,station){
      await card.locator('[name=partySize]').fill(String(party));
      await card.getByRole('button',{name:'Mở bàn',exact:true}).click();
      await card.locator('[name=query]').fill(name);
      await card.getByRole('button',{name:'Tìm món',exact:true}).click();
      await card.locator('[name=productId]').selectOption(product);
      await card.locator('[name=quantity]').fill(String(quantity));
      await card.locator('[name=station]').selectOption(station);
      await card.getByRole('button',{name:'Thêm món',exact:true}).click();
      await card.getByRole('button',{name:'Gửi món mới',exact:true}).click();
      await card.getByText('Đã gửi',{exact:false}).first().waitFor();
    }
    await fillTable(a1,2,'Trà sen QA',setup.tea,3,'bar');
    await fillTable(a2,1,'Cơm QA',setup.food,2,'kitchen');
    await a1.getByRole('button',{name:'Gộp bàn',exact:true}).click();
    await a1.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    await a2.getByText('3 khách · Đang phục vụ',{exact:true}).waitFor();
    const bar=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bar',exact:true})});
    const kitchen=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bếp',exact:true})});
    await bar.getByText('A2 · Trà sen QA × 3',{exact:true}).waitFor();
    await kitchen.getByText('A2 · Cơm QA × 2',{exact:true}).waitFor();
    await screenshots('16-dining-merged-existing-tickets');
    async function serve(q){
      for(const name of ['Bắt đầu','Báo xong','Đã phục vụ'])await q.getByRole('button',{name,exact:true}).click();
    }
    await serve(bar);
    await a2.getByText('Tách hóa đơn theo món',{exact:true}).click();
    const split=a2.locator("form[data-dining='pay-split']");
    await split.locator('[name^=portion]').fill('1');
    await split.locator('[name=cashReceived]').fill('30000');
    await split.getByText('Tổng phần chọn: 30.000 ₫',{exact:true}).waitFor();
    await screenshots('17-dining-split-selection');
    const [first]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      split.getByRole('button',{name:'Thu phần món đã chọn',exact:true}).click()]);
    assert.equal(first.status(),201,await first.text());
    const one=await first.json();
    assert.equal(one.order.totalVnd,'30000');assert.equal(one.diningSettlement.closed,false);
    await a2.getByText('Còn phải thu: 140.000 ₫',{exact:true}).waitFor();
    await a2.getByText(/Đã thu 1\/3/).waitFor();
    await kitchen.getByText('A2 · Cơm QA × 2',{exact:true}).waitFor();
    async function stocks(){
      return p.evaluate(async s=>{
        const rows=(await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json()).products;
        const cash=(await (await fetch(s.base+'/cash-register')).json()).session.expectedCashVnd;
        return {stock:[s.tea,s.food].map(id=>Number(rows.find(x=>x.id===id).on_hand)),cash};
      },setup);
    }
    assert.deepEqual(await stocks(),{stock:[7,8],cash:'130000'});
    await screenshots('18-dining-split-paid-remainder-open');
    await serve(kitchen);
    const full=a2.locator("form[data-dining='pay']");
    await full.locator('[name=cashReceived]').fill('0');
    await full.locator('[name=bankReceived]').fill('140000');
    const [second]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),
      full.getByRole('button',{name:'Thu tiền và đóng bàn',exact:true}).click()]);
    assert.equal(second.status(),201,await second.text());
    const two=await second.json();
    assert.equal(two.order.totalVnd,'140000');assert.equal(two.diningSettlement.closed,true);
    await a2.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    await p.getByText('A2 · '+one.order.number,{exact:true}).waitFor();
    await p.getByText('A2 · '+two.order.number,{exact:true}).waitFor();
    assert.deepEqual(await stocks(),{stock:[5,6],cash:'130000'});
    await screenshots('19-dining-two-receipts-table-free');
    assert.deepEqual(errors,[]);
    console.log('PASS: merged A1 → A2, existing bar/kitchen tickets stayed sent, collected 30,000 for one tea; 140,000 and unfinished food stayed on table. Paid final 140,000 by bank; stock 8/8 → 7/8 → 5/6, drawer 130,000, two real POS orders and table free.');
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-3000));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
