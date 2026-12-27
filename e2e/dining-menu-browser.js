'use strict';
const {diningSteps}=require('./dining-steps');

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {bootTempApp,enterBusinessWorkspace}=require('./commercial-responsive');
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
    await enterBusinessWorkspace(p, app.origin, 'restaurant', { registered: true });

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
    const steps=diningSteps(p);
    await steps.recipeTab('menu');
    const find=p.locator("[data-dining='menu-find']");
    await find.locator('[name=query]').fill('Opt Trà');
    await find.getByRole('button',{name:'Tìm món'}).click();
    await p.locator("[data-dining='menu-open'] [name=productId]").selectOption(setup.root);
    await p.getByRole('button',{name:'Mở cấu hình'}).click();
    const editor=p.locator("[data-dining='menu-save']");
    await editor.locator('[name=skuQuery]').fill('Opt');
    await editor.getByRole('button',{name:'Tìm SKU'}).click();
    await editor.getByText('4 SKU phù hợp.').waitFor();
    const groups=[
      ['Kích cỡ','size',1,1,[['M',setup.root],['L',setup.large]]],
      ['Đường','single',1,1,[['Ít đường'],['Vừa']]],
      ['Đá','single',1,1,[['Không đá'],['Bình thường']]],
      ['Topping','multiple',0,2,[['Trân châu',setup.pearl],['Thạch',setup.jelly]]],
    ];
    for(const [i,[title,kind,min,max,choices]] of groups.entries()){
      await editor.getByRole('button',{name:'+ Nhóm tùy chọn'}).click();
      const g=editor.locator('[data-menu-group]').nth(i);
      await g.locator('[data-group-label]').fill(title);
      await g.locator('[data-group-kind]').selectOption(kind);
      await g.locator('[data-group-min]').fill(String(min));await g.locator('[data-group-max]').fill(String(max));
      for(const [j,[label,product]] of choices.entries()){
        if(j)await g.getByRole('button',{name:'+ Lựa chọn'}).click();
        const row=g.locator('[data-menu-choice]').nth(j);
        await row.locator('[data-choice-label]').fill(label);
        if(product)await row.locator('[data-choice-product]').selectOption(product);
      }
    }
    const [saved]=await Promise.all([p.waitForResponse(r=>r.url().includes('/dining/menu/')&&r.request().method()==='PUT'),
      editor.getByRole('button',{name:'Lưu cấu hình'}).click()]);
    assert.equal(saved.status(),200,await saved.text());
    await p.getByRole('heading',{name:'Opt Trà M · v1'}).waitFor();
    await screenshots('25-tuy-chinh-mon-cau-hinh');
    await steps.subtab('');
    await steps.addTable('Quầy','T1');
    const card=steps.ticket;
    const add=await steps.openTable('T1','Opt Trà M');
    async function choose(size,sugar,ice,qty,addons){
      await add.locator('[name=productId]').selectOption(setup.root);
      await add.getByLabel('Kích cỡ *',{exact:true}).selectOption({label:size});
      await add.getByLabel('Đường *',{exact:true}).selectOption({label:sugar});
      await add.getByLabel('Đá *',{exact:true}).selectOption({label:ice});
      for(const topping of addons)await add.getByRole('checkbox',{name:topping}).check();
      await add.locator('[name=quantity]').fill(String(qty));await add.locator('[name=station]').selectOption('bar');
    }
    await choose('L · 40.000 ₫','Ít đường','Không đá',2,[/Trân châu/,/Thạch/]);
    await add.getByText('Đơn giá: 52.000 ₫',{exact:true}).waitFor();
    await screenshots('26-tuy-chinh-mon-goi-size-topping');
    await add.getByRole('button',{name:'Thêm món',exact:true}).click();
    await card.getByText(/Kích cỡ: L · Đường: Ít đường · Đá: Không đá · Topping: Trân châu, Thạch/).waitFor();
    await choose('M · 30.000 ₫','Vừa','Bình thường',1,[]);
    await add.getByRole('button',{name:'Thêm món',exact:true}).click();
    await card.locator('.dining-total-main').getByText('134.000 ₫',{exact:true}).waitFor();
    await steps.send();
    await steps.subtab('kds');
    const bar=p.locator('.dining-kds-grid');
    await bar.getByText(/Topping: Trân châu, Thạch/).waitFor();
    await screenshots('27-tuy-chinh-mon-phieu-bar');
    for(const sku of ['Opt Trà L','Opt Trà M'])await steps.serve(steps.kitchenLine(sku,'Bar'));
    await steps.subtab('');
    const stocks=()=>p.evaluate(async s=>{
      const products=(await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json()).products;
      return [s.milk,s.rawPearls,s.rawJelly].map(id=>Number(products.find(x=>x.id===id).on_hand));
    },setup);
    assert.deepEqual(await stocks(),[1,0.2,0.2]);
    const split=await steps.split();
    await split.getByLabel(/Opt Trà L/).fill('1');
    await split.getByText('52.000 ₫',{exact:true}).waitFor();
    await split.locator('[name=cashReceived]').fill('52000');
    const [part]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),split.getByRole('button',{name:'Thu phần đã chọn'}).click()]);
    assert.equal(part.status(),201,await part.text());const one=await part.json();
    await card.locator('.dining-total-main').getByText('82.000 ₫',{exact:true}).waitFor();
    assert.deepEqual(await stocks(),[0.8,0.165,0.175]);
    const final=await steps.payment();
    const [last]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),final.getByRole('button',{name:'Xác nhận thu tiền'}).click()]);
    assert.equal(last.status(),201,await last.text());const two=await last.json();
    await steps.history('T1',one.order,two.order);
    assert.deepEqual(await stocks(),[0.475,0.13,0.15]);
    await screenshots('28-tuy-chinh-mon-hai-hoa-don');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',receipts:[[one.order.number,one.order.totalVnd],[two.order.number,two.order.totalVnd]],stocks:[[1,0.2,0.2],[0.8,0.165,0.175],[0.475,0.13,0.15]]},null,2));
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-4500));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
