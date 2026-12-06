'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {bootTempApp,registerOwnerInBrowser}=require('./commercial-responsive');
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
    const screenshots=async name=>{if(dir) await p.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',fullPage:true});};
    await registerOwnerInBrowser(p, app.origin);
    const tour=p.locator("[data-action='guided-tour-skip']:visible").first();
    await tour.waitFor({state:'visible',timeout:2500}).catch(()=>{});
    if(await tour.isVisible())await tour.click();
    const settings=p.locator(".sidebar [data-route='settings']").first();
    if(!await settings.isVisible())await settings.locator('xpath=ancestor::details[1]/summary').click();
    await settings.click();
    const profile=p.locator('form[data-workflow-profile]');
    await profile.locator('[name=model]').selectOption('wholesale');
    const [setProfile]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/workflow-profile')&&r.request().method()==='PUT'),
      profile.getByRole('button',{name:'Lưu nghiệp vụ chuyên ngành'}).click()]);
    assert.equal(setProfile.status(),200);
    await p.waitForFunction(()=>window.Slink.state.store.workspaceWorkflow?.version===2);


    const setup=await p.evaluate(async()=>{
      const me=await (await fetch('/api/auth/me')).json();
      const base='/api/stores/'+me.stores[0].id;
      const csrf=document.cookie.split('; ').find(x=>x.startsWith('slink_csrf='))?.split('=')[1];
      async function api(suffix,body){
        const res=await fetch(base+suffix,body?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{});
        if(!res.ok)throw Error(suffix+' '+await res.text());return res.json();
      }
      const warehouse=(await api('/warehouses')).warehouses[0].id;
      const customer=(await api('/customers',{name:'Đại lý Sen QA',customerType:'agency'})).customer;
      const product=(await api('/products',{name:'Trà chai QA',sku:'WS-E2E',category:'Đồ uống',unit:'chai',salePriceVnd:15000,costVnd:6000,lowStockThreshold:0,inventoryTracked:true})).product;
      await api('/purchases',{warehouseId:warehouse,supplierName:'NCC QA',items:[{productId:product.id,quantity:8,unitCostVnd:6000}],amountPaidVnd:48000,method:'bank_transfer'});
      return {base,warehouse,product:product.id,customer:customer.id};
    });
    const nav=p.locator(".sidebar [data-route='wholesale']").first();
    if(!await nav.isVisible())await nav.locator('xpath=ancestor::details[1]/summary').click();
    await nav.click();
    const selectCustomer=p.locator("form[data-ws='customer']");
    await selectCustomer.locator('[name=search]').fill('Đại lý Sen QA');
    await selectCustomer.getByRole('button',{name:'Tìm khách sỉ'}).click();
    const quote=p.locator("form[data-ws='quote']");
    await quote.locator('[name=customerId]').selectOption(setup.customer);
    await quote.locator('[name=reference]').fill('BG-001');
    const lookup=p.locator("form[data-ws='product']");
    await lookup.locator('[name=search]').fill('Trà chai QA');
    await lookup.getByRole('button',{name:'Tìm hàng'}).click();
    const add=p.locator("form[data-ws='add']");
    await add.locator('[name=productId]').selectOption(setup.product);
    await add.getByRole('button',{name:'Thêm vào báo giá'}).click();
    await quote.locator('[name="qty.'+setup.product+'"]').fill('5');
    await quote.locator('[name="unit.'+setup.product+'"]').fill('12000');
    await quote.getByRole('button',{name:'Lưu báo giá',exact:true}).click();
    const card=p.locator('article').filter({has:p.getByRole('heading',{name:'BG-001 · Đại lý Sen QA',exact:true})});
    await card.getByText(/Tổng báo giá 60.000/).waitFor();
    const [download]=await Promise.all([p.waitForEvent('download'),card.getByRole('button',{name:'Tải thông tin báo giá'}).click()]);
    assert.equal(download.suggestedFilename(),'Slink-BG-001.txt');
    assert.match(await fs.readFile(await download.path(),'utf8'),/Tổng: 60.000/);
    await screenshots('08-wholesale-quote');
    async function ledger(){
      return p.evaluate(async s=>{
        const b=await (await fetch(s.base+'/products?warehouseId='+s.warehouse)).json();
        const row=b.products.find(x=>x.id===s.product);
        const d=await (await fetch(s.base+'/customers/'+s.customer+'/debts')).json();
        return [Number(row.on_hand),Number(row.reserved),String(d.balanceVnd)];
      },setup);
    }
    assert.deepEqual(await ledger(),[8,0,'0']);
    await card.getByRole('button',{name:'Chuyển thành đơn sỉ và giữ hàng'}).click();
    const ship=card.locator("form[data-ws='ship']");
    await ship.waitFor();
    assert.deepEqual(await ledger(),[8,5,'0']);
    await screenshots('09-wholesale-reserved');
    async function deliver(ref,qty){
      await ship.locator('[name=reference]').fill(ref);
      await ship.locator('[name="deliver.'+setup.product+'"]').fill(String(qty));
      const [r]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/sales')&&r.request().method()==='POST'),ship.getByRole('button',{name:'Ghi nhận đã giao và tạo khoản phải thu'}).click()]);
      assert.equal(r.status(),201,await r.text());
      const saved=await r.json();await card.getByText(ref+' · '+saved.order.number,{exact:true}).waitFor();return saved.order;
    }
    const one=await deliver('PG-01',3);
    assert.equal(one.totalVnd,'36000');
    assert.deepEqual(await ledger(),[5,2,'36000']);
    await screenshots('10-wholesale-first-dispatch');
    const two=await deliver('PG-02',2);
    assert.equal(two.totalVnd,'24000');
    assert.deepEqual(await ledger(),[3,0,'60000']);
    const first=card.locator('li').filter({has:p.getByText('PG-01 · '+one.number,{exact:true})});
    await first.getByText('Thu nợ '+one.number,{exact:true}).click();
    await first.locator('[name=amountVnd]').fill('20000');
    await first.getByRole('button',{name:'Lưu khoản thu'}).click();
    await first.getByText(/Còn thu 16.000/).waitFor();
    assert.deepEqual(await ledger(),[3,0,'40000']);
    await screenshots('11-wholesale-reconciled');
    await quote.locator('[name=customerId]').selectOption(setup.customer);
    await quote.locator('[name=reference]').fill('BG-GOC');
    await add.locator('[name=productId]').selectOption(setup.product);
    await add.getByRole('button',{name:'Thêm vào báo giá'}).click();
    await quote.getByRole('button',{name:'Lưu báo giá',exact:true}).click();
    const orig=p.locator('article').filter({has:p.getByRole('heading',{name:'BG-GOC · Đại lý Sen QA',exact:true})});
    await orig.getByRole('button',{name:'Tạo bản báo giá sửa đổi',exact:true}).click();
    await quote.locator('[name=reference]').fill('BG-SUA');
    await quote.locator('[name="unit.'+setup.product+'"]').fill('11000');
    await quote.getByRole('button',{name:'Lưu báo giá',exact:true}).click();
    const revised=p.locator('article').filter({has:p.getByRole('heading',{name:'BG-SUA · Đại lý Sen QA',exact:true})});
    await revised.getByText(/Sửa từ BG-GOC/).waitFor();
    await orig.getByText(/Đã có bản thay thế/).waitFor();
    assert.equal(await orig.getByRole('button',{name:'Chuyển thành đơn sỉ và giữ hàng'}).count(),0);
    assert.deepEqual(await ledger(),[3,0,'40000']);
    await screenshots('12-wholesale-quote-revisions');
    assert.deepEqual(errors,[]);
    console.log('PASS: UI quote export, reserve 5, deliver 3+2 exactly once, collect 20,000; 3 left, 0 reserved, debt 40,000; old quote retained and disabled after revision; no JS or 5xx errors.');
  }catch(err){const pages=browser?.contexts().flatMap(c=>c.pages())||[];if(pages[0])console.error('UI at failure:',(await pages[0].locator('body').innerText().catch(()=>'' )).slice(-2300));throw err;}finally{if(browser)await browser.close();await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
