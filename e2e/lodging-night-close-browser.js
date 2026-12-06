'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {bootTempApp}=require('./commercial-responsive');
const {randomUUID}=require('node:crypto');
const {withStore}=require('../server/db');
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
      email:'night-close-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Khách sạn kiểm thử QA',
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
      const me=await (await fetch('/api/auth/me')).json();
      const store=me.stores[0].id,base='/api/stores/'+store;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(suffix,body){
        const response=await fetch(base+suffix,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!response.ok)throw Error(suffix+' '+await response.text());return response.json();
      }
      const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
      const today=(await api('/lodging')).today;
      const reserve=async(code,guestName,nightlyVnd)=>{
        const {room}=await api('/lodging/rooms',{code,type:'Đôi',capacity:2,nightlyVnd});
        return (await api('/lodging/reservations',{roomId:room.id,arrival:today,departure:plus(today,2),
          guestName,guestCount:1,submissionId:crypto.randomUUID()})).reservation;
      };
      const a=await reserve('A101','Khách An',250000),b=await reserve('B201','Khách Bình',300000),c=await reserve('C301','Khách Chi',200000);
      await api('/lodging/reservations/'+a.id+'/status',{status:'in_house',version:a.version});
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,store,user:me.user.id,today,night:plus(today,-1),a,b,c};
    });
    const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
    async function seed(res,arrival,departure,inHouse){
      await withStore(app.pool,setup.user,setup.store,async c=>{
        await c.query('UPDATE lodging_reservations SET checked_in_day=$3,arrival=$4,departure=$5 WHERE store_id=$1 AND id=$2',
          [setup.store,res.id,inHouse?arrival:null,arrival,departure]);
        await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2',[setup.store,res.id]);
        await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
          SELECT $1,$2,n::date,$3 FROM generate_series($4::date::timestamp,$5::date::timestamp-interval '1 day',interval '1 day') n`,
          [setup.store,res.room_id,res.id,arrival,departure]);
      });
    }
    // Historical setup only in test DB; actual posting, no-show, extension and day close all run through the app.
    await seed(setup.a,setup.night,setup.a.departure,true);
    const nativeCall=async (route,body)=>p.evaluate(async ({route,body,base})=>{
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      const response=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
      if(!response.ok)throw Error(route+' '+await response.text());return response.json();
    },{route,body,base:setup.base});
    assert.equal((await nativeCall('/lodging/folio/night-audit',{cutoff:setup.today})).posted,1);
    await nativeCall('/lodging/reservations/'+setup.b.id+'/status',{status:'in_house',version:setup.b.version});
    await seed(setup.b,plus(setup.night,-1),setup.night,true);
    await seed(setup.c,setup.night,setup.today,false);
    const nav=p.locator(".sidebar [data-route='lodging']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const section=p.locator('section.panel').filter({has:p.getByRole('heading',{name:'Chốt ngày lưu trú',exact:true})});
    const inspect=section.getByRole('button',{name:'Kiểm tra chốt ngày'});
    await inspect.click();
    await section.getByText('B201 · Khách Bình',{exact:true}).waitFor();
    await section.getByText('C301 · Khách Chi',{exact:true}).waitFor();
    assert.equal(await section.getByRole('button',{name:'Chốt ngày lưu trú',exact:true}).count(),0);
    await screenshots('35-chot-ngay-hai-ngoai-le');
    const chi=section.locator('li').filter({hasText:'C301 · Khách Chi'});
    await chi.getByRole('button',{name:'Tìm kỳ ở'}).click();
    const chiRow=p.locator('#lodging-reservation-'+setup.c.id);
    const noShow=chiRow.locator("form[data-lodging='reservation-status']").filter({has:p.getByRole('button',{name:'Khách không đến'})});
    await noShow.locator('[name=reason]').fill('Khách xác nhận không đến');
    await noShow.getByRole('button',{name:'Khách không đến'}).click();
    await chiRow.waitFor({state:'hidden'}); // On today's calendar the old no-show is no longer pending.
    const binh=section.locator('li').filter({hasText:'B201 · Khách Bình'});
    await binh.getByRole('button',{name:'Tìm kỳ ở'}).click();
    const bRow=p.locator('#lodging-reservation-'+setup.b.id);
    await bRow.getByText('Gia hạn kỳ ở',{exact:true}).click();
    const extend=bRow.locator('[data-lodging="booking-extend"]');
    await extend.locator('[name=departure]').fill(plus(setup.today,2));
    await extend.getByRole('button',{name:'Xác nhận gia hạn'}).click();
    await bRow.getByText(plus(setup.night,-1)+' → '+plus(setup.today,2),{exact:true}).waitFor();
    await inspect.click();
    await section.getByText('550.000 ₫',{exact:true}).waitFor();
    await section.getByRole('button',{name:'Chốt ngày lưu trú',exact:true}).click();
    await section.getByRole('heading',{name:'Ngày đã chốt'}).waitFor();
    await section.getByText(/Ghi mới 1, đã ghi trước 1/).first().waitFor();
    const closure=(await nativeCall('/lodging/folio/night-close?day='+setup.night)).closed;
    assert.equal(closure.newlyPosted,1);assert.equal(closure.room_vnd,'550000');
    assert.equal((await nativeCall('/cash-register')).session.expectedCashVnd,'100000');
    assert.equal((await nativeCall('/lodging/folio/daily?day='+setup.night)).room,'550000');
    await screenshots('36-chot-ngay-tong-phi-va-ket');
    await inspect.click();
    await section.getByRole('heading',{name:'Ngày đã chốt'}).waitFor();
    assert.equal(await section.getByRole('button',{name:'Chốt ngày lưu trú',exact:true}).count(),0);
    await section.getByRole('button',{name:'Xem ngày cần chốt tiếp'}).click();
    await section.getByText('Ngày này chưa kết thúc.',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',day:setup.night,timezone:closure.timezone,alreadyPosted:closure.alreadyPosted,
      newlyPosted:closure.newlyPosted,roomVnd:closure.room_vnd,cashNet:closure.cash_net,bankNet:closure.bank_net,
      blockersResolved:['arrival_pending','departure_pending'],drawerVnd:'100000'},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-5500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
