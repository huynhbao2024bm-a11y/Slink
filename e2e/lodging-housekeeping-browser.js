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
      email:'housekeeping-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Khách sạn kiểm thử QA',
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
        const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!r.ok)throw Error(route+' '+await r.text());return r.json();
      }
      const day=(await api('/lodging')).today, tomorrow=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
      const room=async code=>(await api('/lodging/rooms',{code,type:'Đôi',capacity:2,nightlyVnd:250000})).room;
      const a=await room('H101'),b=await room('H102');
      const stay=async guestName=>(await api('/lodging/reservations',{roomId:a.id,arrival:day,departure:tomorrow,
        guestName,guestCount:1,submissionId:crypto.randomUUID()})).reservation;
      const first=await stay('Khách QA kín');
      await api('/lodging/reservations/'+first.id+'/status',{status:'in_house',version:first.version});
      await api('/lodging/reservations/'+first.id+'/folio/checkout',{amountVnd:'250000',method:'bank_transfer',submissionId:crypto.randomUUID()});
      const next=await stay('Khách QA mới');
      await api('/lodging/rooms/'+b.id+'/condition',{condition:'dirty',version:b.version});
      const inv=await api('/staff/invitations',{email:'worker-'+crypto.randomUUID()+'@example.com',role:'stockkeeper'});
      const token=new URLSearchParams(new URL(inv.developmentInviteUrl).hash.slice(1)).get('invite');
      return {base,a:a.id,b:b.id,token,next:next.id,day};
    });
    const staff=await browser.newPage({viewport:{width:1440,height:1000}});
    staff.setDefaultTimeout(8000);
    staff.on('pageerror',e=>errors.push(e.message));
    staff.on('response',r=>{if(r.status()>=500)errors.push(r.status()+' '+r.url());});
    const registeredStaff=await staff.request.post(app.origin+'/api/invitations/'+setup.token+'/register',{headers:{origin:app.origin},
      data:{displayName:'Nhân viên dọn QA',password:'Password12345!'}});
    assert.equal(registeredStaff.status(),201,await registeredStaff.text());
    await staff.goto(app.origin,{waitUntil:'networkidle'});
    await staff.locator('.app-shell').waitFor({state:'visible'});
    const skip=staff.locator("[data-action='guided-tour-skip']:visible").first();
    if(await skip.isVisible())await skip.click();
    async function showLodging(page){
      const nav=page.locator(".sidebar [data-route='lodging']").first();
      if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
      await nav.click();
      return page.locator('section.panel').filter({has:page.getByRole('heading',{name:'Công việc buồng phòng',exact:true})});
    }
    const ownerTasks=await showLodging(p),staffTasks=await showLodging(staff);
    await staff.getByRole('heading',{name:'Việc dọn buồng',exact:true}).waitFor();
    await staffTasks.getByText('Không có việc dọn phù hợp.').waitFor();
    assert.equal(await staff.getByRole('heading',{name:'Khách và đặt chỗ'}).count(),0);
    const h101=ownerTasks.locator('article').filter({hasText:'H101'});
    await h101.getByText('Khách trả phòng',{exact:false}).waitFor();
    await h101.locator('[name=assigneeId]').selectOption({label:'Nhân viên dọn QA'});
    await h101.getByRole('button',{name:'Giao việc',exact:true}).click();
    await h101.getByText('Đã giao · cần dọn',{exact:true}).waitFor();
    await screenshots('40-giao-viec-don-buong');
    const reloadWorker=()=>staffTasks.getByRole('button',{name:'Làm mới việc dọn buồng'}).click();
    const reloadOwner=()=>ownerTasks.getByRole('button',{name:'Làm mới việc dọn buồng'}).click();
    await reloadWorker();
    const workerJob=staffTasks.locator('article').filter({hasText:'H101'});
    await workerJob.getByRole('button',{name:'Báo dọn xong'}).waitFor();
    assert.equal(await staffTasks.getByText('H102 · Đôi',{exact:true}).count(),0);
    assert.equal(await staff.getByText(/Khách QA (mới|kín)/).count(),0);
    await workerJob.getByRole('button',{name:'Báo dọn xong'}).click();
    await workerJob.getByText('Dọn xong · chờ kiểm',{exact:true}).waitFor();
    if(dir)await staff.screenshot({path:path.join(dir,'41-nhan-vien-chi-thay-viec-cua-minh.png'),animations:'disabled',fullPage:true});
    await reloadOwner();
    await h101.getByText('Dọn xong · chờ kiểm',{exact:true}).waitFor();
    const card=p.locator('section.panel').filter({has:p.getByRole('heading',{name:'Tình trạng buồng',exact:true})}).locator('form').filter({hasText:'H101'});
    assert.equal(await card.locator('[name=condition]').inputValue(),'dirty');
    const next=p.locator('#lodging-reservation-'+setup.next);
    assert.equal(await next.getByRole('button',{name:'Nhận phòng',exact:true}).count(),0);
    await h101.getByText('Yêu cầu dọn lại',{exact:true}).click();
    await h101.locator("form[data-housekeeping='reject'] [name=note]").fill('Còn bụi bàn cạnh cửa');
    await h101.getByRole('button',{name:'Gửi dọn lại'}).click();
    await h101.getByText('Đã giao · cần dọn',{exact:true}).waitFor();
    await reloadWorker();
    await workerJob.getByText('Còn bụi bàn cạnh cửa',{exact:true}).waitFor();
    await workerJob.getByRole('button',{name:'Báo dọn xong'}).click();
    await workerJob.getByText('Dọn xong · chờ kiểm',{exact:true}).waitFor();
    await reloadOwner();
    await h101.getByRole('button',{name:'Đạt, mở lại buồng'}).click();
    await h101.getByText('Đã kiểm · bàn giao',{exact:true}).waitFor();
    assert.equal(await card.locator('[name=condition]').inputValue(),'clean');
    const filters=ownerTasks.locator("[data-housekeeping='filter']");
    await filters.locator('[name=day]').fill(setup.day);
    await filters.locator('[name=assignee]').selectOption({label:'Nhân viên dọn QA'});
    await filters.getByRole('button',{name:'Lọc lịch dọn'}).click();
    await h101.getByText('Đã kiểm · bàn giao',{exact:true}).waitFor();
    assert.equal(await ownerTasks.locator('article').filter({hasText:'H102'}).count(),0);
    await next.getByText('Thao tác',{exact:true}).click();
    await next.getByRole('button',{name:'Nhận phòng',exact:true}).click();
    await next.getByText('Đang ở',{exact:true}).waitFor();
    await screenshots('42-kiem-buong-dat-va-nhan-khach');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',room:'H101',generatedBy:'checkout',staffVisibility:'one assigned job; no guest or unassigned room',
      transitions:['open','assigned','awaiting_check','assigned','awaiting_check','verified'],whileAwaitingInspection:'dirty',after:'next guest checked in'},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];for(const page of pages)console.error('UI at failure:',(await page.locator('body').innerText().catch(()=>'' )).slice(-4000));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
