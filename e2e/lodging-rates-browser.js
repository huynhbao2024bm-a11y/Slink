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
      email:'calendar-rate-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Khách sạn kiểm thử QA',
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
    await profile.locator('[name=model]').selectOption('hotel');
    const [setProfile]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/workflow-profile')&&r.request().method()==='PUT'),
      profile.getByRole('button',{name:'Lưu nghiệp vụ chuyên ngành'}).click()]);
    assert.equal(setProfile.status(),200);
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.version===2);


    const setup=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json(),base='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(route,body){
        const response=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!response.ok)throw Error(route+' '+await response.text());return response.json();
      }
      const today=(await api('/lodging')).today;
      const room=(await api('/lodging/rooms',{code:'R110',type:'Đôi',capacity:2,nightlyVnd:250000})).room;
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,today,room:room.id};
    });
    const plus=(n)=>new Date(Date.parse(setup.today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
    const nav=p.locator(".sidebar [data-route='lodging']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const details=p.locator('details').filter({has:p.getByText('Biểu giá phòng theo ngày',{exact:true})});
    const rate=p.locator("form[data-lodging='rate-calendar']");
    async function save(from,to,value){
      if(!await rate.isVisible())await details.locator('summary').click();
      await rate.locator('[name=roomId]').selectOption(setup.room);
      await rate.locator('[name=from]').fill(from);await rate.locator('[name=to]').fill(to);
      await rate.locator('[name=amountVnd]').fill(String(value));
      const [r]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/rates')&&r.request().method()==='PUT'),
        rate.getByRole('button',{name:'Lưu giá theo ngày'}).click()]);
      assert.equal(r.status(),200,await r.text());
      assert.equal((await r.json()).changed,1);
    }
    await save(plus(0),plus(1),350000);
    await save(plus(1),plus(2),480000);
    await rate.locator('[name=from]').fill(plus(0));await rate.locator('[name=to]').fill(plus(2));
    await rate.getByRole('button',{name:'Xem biểu giá đang áp dụng'}).click();
    await rate.getByText(/R110 · 2 đêm · tổng 830.000/).waitFor();
    await screenshots('43-bieu-gia-hai-dem');
    const booking=p.locator("form[data-lodging='booking']");
    await booking.locator('[name=roomId]').selectOption(setup.room);
    await booking.locator('[name=guestName]').fill('Khách QA biểu giá');
    await booking.locator('[name=departure]').fill(plus(2));
    await booking.getByRole('button',{name:'Xem giá từng đêm'}).click();
    await booking.getByText(/830.000 ₫/).waitFor();
    await screenshots('44-xem-gia-truoc-khi-dat');
    const [accepted]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/lodging/reservations')&&r.request().method()==='POST'),
      booking.getByRole('button',{name:'Lưu đặt phòng'}).click()]);
    assert.equal(accepted.status(),201,await accepted.text());
    const reservation=(await accepted.json()).reservation;
    assert.deepEqual(reservation.nightly_prices,{[plus(0)]:'350000',[plus(1)]:'480000'});
    const row=p.locator('#lodging-reservation-'+reservation.id);
    await row.getByText(/tổng 830.000/).waitFor();
    await save(plus(0),plus(1),500000);
    await row.getByText(/tổng 830.000/).waitFor();
    await row.getByText('Thao tác',{exact:true}).click();
    await row.getByRole('button',{name:'Nhận phòng',exact:true}).click();
    await row.getByText('Đang ở',{exact:true}).waitFor();
    await row.getByRole('button',{name:'Mở sổ phòng'}).click();
    const checkout=p.locator('[data-folio="out"]');
    await checkout.getByRole('button',{name:'Tất toán và trả phòng'}).waitFor();
    assert.equal(await checkout.evaluate(f=>new FormData(f).get('amountVnd')),'350000');
    await checkout.locator('[name=method]').selectOption('cash');
    const [settled]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/folio/checkout')),
      checkout.getByRole('button',{name:'Tất toán và trả phòng'}).click()]);
    assert.equal(settled.status(),200,await settled.text());
    assert.equal((await settled.json()).totals.due,'0');
    await row.getByText('Đã rời phòng',{exact:true}).waitFor();
    const result=await p.evaluate(async ({base,id,today})=>{
      const get=async x=>(await (await fetch(base+x)).json());
      const [f,cash,d]=await Promise.all([get('/lodging/reservations/'+id+'/folio'),get('/cash-register'),get('/lodging/folio/daily?day='+today)]);
      return {charges:f.entries.filter(x=>x.kind==='night').map(x=>x.amount_vnd),drawer:cash.session.expectedCashVnd,report:d.room};
    },{base:setup.base,id:reservation.id,today:setup.today});
    assert.deepEqual(result,{charges:['350000'],drawer:'450000',report:'350000'});
    await screenshots('45-tat-toan-dung-gia-da-giu');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',quoted:['350000','480000'],changedCalendar:'500000',checkout:result},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];for(const page of pages)console.error('UI at failure:',(await page.locator('body').innerText().catch(()=>'' )).slice(-4400));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
