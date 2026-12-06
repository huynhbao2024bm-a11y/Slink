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
      email:'room-move-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Khách sạn kiểm thử QA',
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
      async function api(suffix,body){
        const response=await fetch(base+suffix,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!response.ok)throw Error(suffix+' '+await response.text());return response.json();
      }
      const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
      const today=(await api('/lodging')).today;
      const room=async(code,nightlyVnd)=>(await api('/lodging/rooms',{code,type:'Đôi',capacity:2,nightlyVnd})).room;
      const a=await room('A101',250000),b=await room('B201',400000),c=await room('C301',300000);
      const reserve=async(roomId,guestName,arrival=today)=>(await api('/lodging/reservations',{roomId,arrival,departure:plus(today,3),
        guestName,guestCount:1,submissionId:crypto.randomUUID()})).reservation;
      const stay=await reserve(a.id,'Khách An');
      await reserve(c.id,'Khách đến mai',plus(today,1));
      const folio='/lodging/reservations/'+stay.id+'/folio';
      await api(folio+'/entries',{kind:'deposit',amountVnd:'100000',method:'bank_transfer',submissionId:crypto.randomUUID()});
      await api('/lodging/reservations/'+stay.id+'/status',{status:'in_house',version:stay.version});
      await api(folio+'/entries',{kind:'service',amountVnd:'50000',description:'Minibar',submissionId:crypto.randomUUID()});
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,today,a,b,c,stay:stay.id,folio};
    });
    const nav=p.locator(".sidebar [data-route='lodging']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const stay=p.locator('#lodging-reservation-'+setup.stay);
    const original=await stay.getByRole('cell',{name:'A101',exact:true}).textContent();
    assert.equal(original,'A101');
    await stay.getByRole('button',{name:'Mở sổ phòng'}).click();
    await p.getByRole('heading',{name:'Sổ phòng · Khách An'}).waitFor();
    await stay.getByText('Thao tác',{exact:true}).click();
    await stay.getByText('Chuyển phòng đang ở',{exact:true}).click();
    const move=stay.locator('form[data-lodging="room-move"]');
    const submit=move.getByRole('button',{name:'Xác nhận chuyển phòng'});
    await move.locator('[name=roomId]').selectOption(setup.c.id);
    await move.locator('[name=reason]').fill('Khách đề nghị phòng yên tĩnh');
    const [blocked]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/move-room')),submit.click()]);
    assert.equal(blocked.status(),409);
    assert.equal((await blocked.json()).error.code,'room_already_reserved');
    await move.getByRole('alert').waitFor();
    await screenshots('37-chuyen-phong-chan-trung-lich');
    await move.locator('[name=roomId]').selectOption(setup.b.id);
    const [moved]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/move-room')),submit.click()]);
    assert.equal(moved.status(),201,await moved.text());const relocation=(await moved.json()).move;
    await stay.getByRole('cell',{name:'B201',exact:true}).waitFor();
    await stay.getByText('250.000 ₫/đêm',{exact:true}).waitFor();
    await p.getByText('Lịch sử chuyển phòng',{exact:true}).waitFor();
    await p.getByText('A101 → B201',{exact:true}).waitFor();
    const buong=p.locator('section').filter({has:p.getByRole('heading',{name:'Tình trạng buồng',exact:true})});
    assert.equal(await buong.locator('.lodging-room').filter({hasText:'A101'}).locator('[name=condition]').inputValue(),'dirty');
    const snap=()=>p.evaluate(async s=>{
      const fetchJSON=async route=>await (await fetch(s.base+route)).json();
      const [state,folio,cash]=await Promise.all([fetchJSON('/lodging'),fetchJSON(s.folio),fetchJSON('/cash-register')]);
      return {rooms:state.rooms.filter(x=>[s.a.id,s.b.id].includes(x.id)).map(x=>[x.room_code,x.condition]),
        held:state.roomNights.filter(x=>x.reservation_id===s.stay).map(x=>[x.room_id,x.night]),
        count:folio.roomMoves.length,totals:folio.totals,expected:cash.session.expectedCashVnd};
    },setup);
    const before=await snap();
    assert.equal(before.count,1);assert.equal(before.totals.deposit,'100000');assert.equal(before.totals.charged,'50000');
    assert.equal(before.expected,'100000');assert.equal(before.held.length,3);assert.ok(before.held.every(x=>x[0]===setup.b.id));
    await screenshots('38-chuyen-phong-giu-gia-va-so');
    const pay=p.locator('[data-folio="out"]');
    assert.equal(await pay.evaluate(f=>new FormData(f).get('amountVnd')),'200000');
    await pay.locator('[name=method]').selectOption('cash');
    const [checkout]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/folio/checkout')),pay.getByRole('button',{name:'Tất toán và trả phòng'}).click()]);
    assert.equal(checkout.status(),200,await checkout.text());
    await stay.getByText('Đã rời phòng',{exact:true}).waitFor();
    const after=await snap();assert.equal(after.expected,'300000');assert.equal(after.totals.due,'0');
    assert.equal(after.totals.charged,'300000');assert.equal(after.count,1);assert.equal(after.held.length,0);
    assert.deepEqual(after.rooms,[['A101','dirty'],['B201','dirty']]);
    await screenshots('39-chuyen-phong-tat-toan-buong-dich');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',relocation:[relocation.fromRoomCode,relocation.toRoomCode],movedNights:relocation.nightCount,
      rateVnd:relocation.nightlyVnd,depositVnd:before.totals.deposit,serviceVnd:before.totals.charged,
      checkoutVnd:after.totals.settlement,drawer:[before.expected,after.expected],after:after.rooms},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-5500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
