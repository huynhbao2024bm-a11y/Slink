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
      email:'menu-browser-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng kiểm thử QA',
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
      const root=await product('M','Opt Trà M','ly',false,30000);
      const large=await product('L','Opt Trà L','ly',false,40000);
      const pearl=await product('TP','Opt Trân châu','phần',false,7000);
      const jelly=await product('TJ','Opt Thạch','phần',false,5000);
      const milk=await product('RM','NL Sữa','lít',true,2000);
      const rawPearls=await product('RP','NL Trân châu','kg',true,2000);
      const rawJelly=await product('RJ','NL Thạch','kg',true,2000);
      await api('/purchases',{warehouseId:warehouse,supplierName:'Nhà cung cấp QA',items:
        [[milk,1],[rawPearls,0.2],[rawJelly,0.2]].map(([productId,quantity])=>({productId,quantity,unitCostVnd:1000})),amountPaidVnd:0,method:'bank_transfer'});
      for(const [id,productId,quantity] of [[root,milk,'0.125'],[large,milk,'0.200'],[pearl,rawPearls,'0.035'],[jelly,rawJelly,'0.025']]){
        await api('/dining/recipes/'+id,{version:0,components:[{productId,quantity}]},'PUT');
      }
      await api('/cash-register/open',{openingFloatVnd:100000});
      return {base,warehouse,root,large,pearl,jelly,milk,rawPearls,rawJelly};
    });
    const nav=p.locator(".sidebar [data-route='dining']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    await p.getByText('Cấu hình kích cỡ, đường/đá và topping',{exact:true}).click();
    const find=p.locator("[data-dining='menu-find']");
    await find.locator('[name=query]').fill('Opt Trà');
    await find.getByRole('button',{name:'Tìm món gốc'}).click();
    await p.locator("[data-dining='menu-open'] [name=productId]").selectOption(setup.root);
    await p.getByRole('button',{name:'Mở cấu hình món'}).click();
    const editor=p.locator("[data-dining='menu-save']");
    await editor.locator('[name=skuQuery]').fill('Opt');
    await editor.getByRole('button',{name:'Tìm SKU liên kết'}).click();
    await editor.getByText('4 SKU phù hợp.').waitFor();
    const groups=[
      ['Kích cỡ','size',1,1,[['M',setup.root],['L',setup.large]]],
      ['Đường','single',1,1,[['Ít đường'],['Vừa']]],
      ['Đá','single',1,1,[['Không đá'],['Bình thường']]],
      ['Topping','multiple',0,2,[['Trân châu',setup.pearl],['Thạch',setup.jelly]]],
    ];
    for(const [i,[title,kind,min,max,choices]] of groups.entries()){
      await editor.getByRole('button',{name:'Thêm nhóm tùy chọn'}).click();
      const g=editor.locator('[data-menu-group]').nth(i);
      await g.locator('[data-group-label]').fill(title);
      await g.locator('[data-group-kind]').selectOption(kind);
      await g.locator('[data-group-min]').fill(String(min));await g.locator('[data-group-max]').fill(String(max));
      for(const [j,[label,product]] of choices.entries()){
        if(j)await g.getByRole('button',{name:'Thêm lựa chọn'}).click();
        const row=g.locator('[data-menu-choice]').nth(j);
        await row.locator('[data-choice-label]').fill(label);
        if(product)await row.locator('[data-choice-product]').selectOption(product);
      }
    }
    const [saved]=await Promise.all([p.waitForResponse(r=>r.url().includes('/dining/menu/')&&r.request().method()==='PUT'),
      editor.getByRole('button',{name:'Lưu cấu hình món'}).click()]);
    assert.equal(saved.status(),200,await saved.text());
    await p.getByRole('heading',{name:'Opt Trà M · cấu hình v1'}).waitFor();
    await screenshots('25-tuy-chinh-mon-cau-hinh');
    await p.getByText('Cấu hình kích cỡ, đường/đá và topping',{exact:true}).click();
    const table=p.locator("form[data-dining='table']");
    await table.locator('[name=area]').fill('Quầy');await table.locator('[name=label]').fill('T1');
    await table.getByRole('button',{name:'Thêm bàn',exact:true}).click();
    const card=p.locator('article').filter({has:p.getByRole('heading',{name:'Quầy · T1',exact:true})});
    await card.getByRole('button',{name:'Mở bàn',exact:true}).click();
    await card.locator('[name=query]').fill('Opt Trà M');
    await card.getByRole('button',{name:'Tìm món',exact:true}).click();
    const add=card.locator("[data-dining='line-add']");
    async function choose(size,sugar,ice,qty,addons){
      await add.locator('[name=productId]').selectOption(setup.root);
      await add.getByLabel('Kích cỡ · bắt buộc',{exact:true}).selectOption({label:size});
      await add.getByLabel('Đường · bắt buộc',{exact:true}).selectOption({label:sugar});
      await add.getByLabel('Đá · bắt buộc',{exact:true}).selectOption({label:ice});
      for(const topping of addons)await add.getByRole('checkbox',{name:topping}).check();
      await add.locator('[name=quantity]').fill(String(qty));await add.locator('[name=station]').selectOption('bar');
    }
    await choose('L · 40.000 ₫','Ít đường','Không đá',2,[/Trân châu/,/Thạch/]);
    await add.getByText('Giá dự kiến mỗi phần: 52.000 ₫',{exact:true}).waitFor();
    await screenshots('26-tuy-chinh-mon-goi-size-topping');
    await add.getByRole('button',{name:'Thêm món',exact:true}).click();
    await card.getByText(/Kích cỡ: L · Đường: Ít đường · Đá: Không đá · Topping: Trân châu, Thạch/).waitFor();
    await choose('M · 30.000 ₫','Vừa','Bình thường',1,[]);
    await add.getByRole('button',{name:'Thêm món',exact:true}).click();
    await card.getByText('Còn phải thu: 134.000 ₫',{exact:true}).waitFor();
    await card.getByRole('button',{name:'Gửi món mới'}).click();
    const bar=p.locator('section.lodging-room').filter({has:p.getByRole('heading',{name:'Bar',exact:true})});
    await bar.getByText(/Topping: Trân châu, Thạch/).waitFor();
    await screenshots('27-tuy-chinh-mon-phieu-bar');
    for(const name of ['Bắt đầu','Báo xong','Đã phục vụ']){
      for(const sku of ['Opt Trà L','Opt Trà M']){
        await bar.locator('li').filter({hasText:sku}).getByRole('button',{name,exact:true}).click();
      }
    }
    const stocks=()=>p.evaluate(async s=>{
      const products=(await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json()).products;
      return [s.milk,s.rawPearls,s.rawJelly].map(id=>Number(products.find(x=>x.id===id).on_hand));
    },setup);
    assert.deepEqual(await stocks(),[1,0.2,0.2]);
    await card.getByText('Tách hóa đơn theo món').click();
    const split=card.locator("[data-dining='pay-split']");
    await split.getByLabel(/Opt Trà L/).fill('1');
    await split.getByText('Tổng phần chọn: 52.000 ₫',{exact:true}).waitFor();
    await split.locator('[name=cashReceived]').fill('52000');
    const [part]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),split.getByRole('button',{name:'Thu phần món đã chọn'}).click()]);
    assert.equal(part.status(),201,await part.text());const one=await part.json();
    await card.getByText('Còn phải thu: 82.000 ₫',{exact:true}).waitFor();
    assert.deepEqual(await stocks(),[0.8,0.165,0.175]);
    const final=card.locator("[data-dining='pay']");
    const [last]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),final.getByRole('button',{name:'Thu tiền và đóng bàn'}).click()]);
    assert.equal(last.status(),201,await last.text());const two=await last.json();
    await p.getByText('T1 · '+one.order.number,{exact:true}).waitFor();
    await p.getByText('T1 · '+two.order.number,{exact:true}).waitFor();
    await card.getByRole('button',{name:'Mở bàn',exact:true}).waitFor();
    assert.deepEqual(await stocks(),[0.475,0.13,0.15]);
    await screenshots('28-tuy-chinh-mon-hai-hoa-don');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',receipts:[[one.order.number,one.order.totalVnd],[two.order.number,two.order.totalVnd]],stocks:[[1,0.2,0.2],[0.8,0.165,0.175],[0.475,0.13,0.15]]},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
