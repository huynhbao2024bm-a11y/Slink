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
      email:'folio-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Khách sạn kiểm thử QA',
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

    async function enter(){
      const link=p.locator(".sidebar [data-route='lodging']").first();
      if(!await link.isVisible()){
        const summary=link.locator('xpath=ancestor::details[1]/summary');
        if(await summary.count())await summary.click();
      }
      await link.click();
      await p.getByRole('heading',{name:'Lịch phòng',exact:true}).waitFor();
    }
    await enter();
    const room=p.locator("form[data-lodging='room']");
    await room.locator('[name=code]').fill('101');
    await room.locator('[name=type]').fill('Phòng đôi');
    await room.locator('[name=nightlyVnd]').fill('350000');
    const [created]=await Promise.all([p.waitForResponse(r=>/\/lodging\/rooms$/.test(r.url())&&r.request().method()==='POST'),room.getByRole('button',{name:'Thêm phòng',exact:true}).click()]);
    assert.equal(created.status(),201);
    const booking=p.locator("form[data-lodging='booking']");
    await booking.waitFor();
    await booking.locator('[name=guestName]').fill('Khách giả An');
    const [booked]=await Promise.all([p.waitForResponse(r=>/\/lodging\/reservations$/.test(r.url())&&r.request().method()==='POST'),booking.getByRole('button',{name:'Lưu đặt phòng'}).click()]);
    assert.equal(booked.status(),201);
    let row=p.getByRole('row').filter({hasText:'Khách giả An'});
    await row.getByText('Đã đặt',{exact:true}).waitFor();
    await screenshots('01-dat-phong');
    await p.reload({waitUntil:'networkidle'});
    await enter();
    row=p.getByRole('row').filter({hasText:'Khách giả An'});
    await row.getByText('Đã đặt',{exact:true}).waitFor();
    await booking.locator('[name=guestName]').fill('Khách giả Trùng');
    const [conflict]=await Promise.all([p.waitForResponse(r=>/\/lodging\/reservations$/.test(r.url())&&r.request().method()==='POST'),booking.getByRole('button',{name:'Lưu đặt phòng'}).click()]);
    assert.equal(conflict.status(),409);
    await booking.getByRole('alert').getByText(/đã được đặt/i).waitFor();
    assert.equal(await p.getByRole('row').filter({hasText:'Khách giả Trùng'}).count(),0);
    await screenshots('02-chan-dat-trung');
    await row.getByText('Thao tác',{exact:true}).click();
    await row.getByText('Sửa đặt phòng',{exact:true}).click();
    const edit=row.locator("form[data-lodging='booking-edit']");
    const prev=await edit.locator('[name=departure]').inputValue();
    const dep=new Date(Date.parse(prev+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    await edit.locator('[name=departure]').fill(dep);
    const [edited]=await Promise.all([p.waitForResponse(r=>/\/lodging\/reservations\/[^/]+\/edit$/.test(r.url())&&r.request().method()==='POST'),
      edit.getByRole('button',{name:'Lưu thay đổi đặt phòng'}).click()]);
    assert.equal(edited.status(),200);
    await row.getByText(new RegExp(dep)).waitFor();
    await screenshots('02b-sua-dat-phong');
    await row.getByText('Thao tác',{exact:true}).click();
    await row.getByRole('button',{name:'Mở sổ phòng',exact:true}).click();
    const desk=p.locator('#stay-folio');
    const deposit=desk.locator("form[data-folio='entry']").filter({has:p.getByRole('button',{name:'Lưu tiền cọc',exact:true})});
    await deposit.locator('[name=amountVnd]').fill('200000');
    await deposit.getByRole('button',{name:'Lưu tiền cọc',exact:true}).click();
    await desk.getByText(/cọc 200.000/).waitFor();
    await screenshots('13-folio-deposit');
    await row.getByText('Thao tác',{exact:true}).click();
    await row.getByRole('button',{name:'Nhận phòng',exact:true}).click();
    await row.getByText('Đang ở',{exact:true}).waitFor();
    await screenshots('03-da-nhan-phong');
    await row.getByRole('button',{name:'Mở sổ phòng',exact:true}).click();
    const service=desk.locator("form[data-folio='entry']").filter({has:p.getByRole('button',{name:'Ghi phí dịch vụ',exact:true})});
    await service.locator('[name=amountVnd]').fill('80000');
    await service.locator('[name=description]').fill('Minibar QA');
    await service.getByRole('button',{name:'Ghi phí dịch vụ',exact:true}).click();
    await desk.getByText(/Còn thu 230.000/).waitFor();
    const out=desk.locator("form[data-folio='out']");
    assert.equal(await out.evaluate(f=>new FormData(f).get('amountVnd')),'230000');
    await screenshots('14-folio-preview');
    const who=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json();
      const path='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      const opened=await fetch(path+'/cash-register/open',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify({openingFloatVnd:100000})});
      return {path,status:opened.status};
    });
    assert.equal(who.status,201);
    await out.locator('[name=method]').selectOption('cash');
    await out.getByRole('button',{name:'Tất toán và trả phòng',exact:true}).click();
    await row.getByText('Đã rời phòng',{exact:true}).waitFor();
    await desk.getByText(/thu thêm 230.000/).waitFor();
    await p.getByRole('button',{name:'Xem đối soát ngày',exact:true}).click();
    await p.getByText(/Tiền mặt ròng 230.000/).waitFor();
    const drawer=await p.evaluate(async path=>(await (await fetch(path+'/cash-register')).json()).session.expectedCashVnd,who.path);
    assert.equal(drawer,'330000');
    await screenshots('15-folio-checkout-reconciled');

    assert.equal(await p.locator("form[data-lodging='condition'] select").inputValue(),'dirty');
    await screenshots('04-roi-phong-va-can-don');
    assert.deepEqual(errors,[]);
    console.log('PASS: browser created room and reservation; reload persisted; overlapping booking rejected; edit persisted; check-in; recorded 200,000 bank deposit + 80,000 service; 350,000 one-night charge; 230,000 cash checkout; balance 0; drawer 330,000 and room needs cleaning; 0 JS or 5xx errors.');
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-2000));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
