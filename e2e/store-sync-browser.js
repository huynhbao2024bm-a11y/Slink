'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { bootTempApp, registerOwnerInBrowser, launchBrowser, loadPlaywright } = require('./commercial-responsive');

async function run() {
  const app = await bootTempApp();
  let browser;
  try {
    browser = await launchBrowser(loadPlaywright().chromium);
    const a = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const b = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    for (const p of [a,b]) p.on('pageerror', e => errors.push(e.message));
    const { email } = await registerOwnerInBrowser(a, app.origin);
    const id = await a.evaluate(() => window.Slink.state.store.id);
    const endpoint = app.origin + '/api/stores/' + id + '/sync-revision';
    assert.equal((await b.request.get(endpoint)).status(),401);
    const login = await b.request.post(app.origin + '/api/auth/login', {
      data: { email, password: 'correct horse battery staple 77' }, headers: { origin: app.origin },
    });
    assert.ok(login.ok(), 'independent session ' + login.status());
    assert.equal((await b.request.get(app.origin + '/api/stores/' + randomUUID() + '/sync-revision')).status(),403);
    const api = async (path, body, key = randomUUID(), expected = 200) => {
      const [status, result] = await a.evaluate(async ({ id, path, body, key }) => {
        const csrf = document.cookie.split('; ').find(c=>c.startsWith('slink_csrf='))?.split('=')[1];
        const r = await fetch('/api/stores/' + id + path, body ? {
          method:'POST', headers:{'x-csrf-token':csrf, 'content-type':'application/json', 'idempotency-key':key},
          body:JSON.stringify(body),
        } : {});
        return [r.status, await r.json()];
      }, { id, path, body, key });
      assert.ok(expected === 201 ? [200,201].includes(status) : status === expected, path + ' ' + status + ' ' + (result.error?.message || ''));
      return result;
    };
    const product = (await api('/products', { name:'Giấy đồng bộ', sku:'DB-01', unit:'tờ', salePriceVnd:2000,
      costVnd:1000, inventoryTracked:true, lowStockThreshold:2 }, undefined, 201)).product;
    await b.goto(app.origin, {waitUntil:'networkidle'});
    await b.waitForFunction(id => window.Slink?.state.store?.id === id, id);
    const skip = b.locator("[data-action='guided-tour-skip']:visible").first();
    if (await skip.isVisible()) await skip.click();
    const go = route => b.evaluate(r => window.Slink.fn.routeTo(r), route);
    await go('inventory');
    await b.locator('[data-inventory-result-list]:visible').getByText('Giấy đồng bộ',{exact:true}).filter({visible:true}).first().waitFor();
    const stock = () => api('/inventory').then(r=>r.products.find(p=>p.id===product.id));
    const initial = await stock();
    const receipt = { supplierName:'Kho thử',method:'bank_transfer',amountPaidVnd:'4000',
      items:[{productId:product.id,pack:{name:'ram',size:'10',quantity:'1',unitCostVnd:'10000'}}] };
    const key = randomUUID();
    const before = await api('/sync-revision');
    assert.deepEqual(Object.keys(before),['revision']);
    await api('/purchase-packs', receipt, key, 201);
    const posted = await api('/sync-revision');
    assert.notEqual(posted.revision,before.revision);
    await api('/purchase-packs', receipt, key, 201);
    assert.deepEqual(await api('/sync-revision'),posted);
    const waitStock = qty => b.waitForFunction(q => window.Slink.state.inventoryProducts.some(p=>p.sku==='DB-01' && Number(p.stock)===q),qty,{timeout:19000});
    await waitStock(10);
    await b.locator('[data-inventory-result-list] .stock-number:visible').filter({hasText:'10 tờ'}).first().waitFor();
    let inventoryReads = 0;
    b.on('request', r => { if (new URL(r.url()).pathname.endsWith('/inventory')) inventoryReads++; });
    await b.evaluate(()=>window.Slink.fn.checkStoreChanges());
    assert.equal(inventoryReads,0,'idle inventory should not reload');
    console.log('PASS stock arrived, idle list unchanged');
    await api('/stock-adjustments',{ productId:product.id, expectedInventoryVersion:initial.inventory_version, count:'3', reason:'Kiểm cũ' },undefined,409);
    await go('finance');
    const totals = b.locator('.fv-kpi-grid .stat-value:is(.finance-amount-in,.finance-amount-out)');
    const amount = async (i,n) => {
      await totals.nth(i).filter({hasText:n}).waitFor({timeout:19000});
      assert.equal((await totals.nth(i).innerText()).replace(/\D/g,''),n.replace(/\D/g,''));
    };
    await amount(1,'4.000');
    await b.route('**/sync-revision', route=>route.abort(), {times:1});
    await b.evaluate(()=>window.Slink.fn.checkStoreChanges());
    await amount(1,'4.000');
    await api('/cash-movements',{direction:'in',category:'Thu khác',method:'bank_transfer',amountVnd:'7000'},undefined,201);
    await amount(0,'7.000');
    console.log('PASS incoming');
    await b.locator("[data-action='new-expense'][data-direction='out']:visible").first().click();
    const note = b.locator(".modal [data-form='cash'] [name='note']");
    await note.fill('Phiếu đang nhập');
    await api('/cash-movements',{direction:'out',category:'Chi khác',method:'bank_transfer',amountVnd:'3000'},undefined,201);
    await amount(1,'7.000');
    assert.equal(await note.inputValue(),'Phiếu đang nhập');
    assert.ok(await note.evaluate(el=>el===document.activeElement));
    assert.equal((await api('/finance')).summary.supplierPayableVnd,'6000');
    console.log('PASS finance and draft');
    await b.evaluate(()=>window.Slink.fn.closeModal());
    await b.locator("[data-action='finance-tab'][data-tab='payables']").click();
    const payable = n => b.locator('.finance-balance strong').filter({hasText:n}).first().waitFor({timeout:19000});
    await payable('6.000');
    const supplier = (await api('/finance')).suppliers.find(s=>s.name==='Kho thử');
    const payKey = randomUUID();
    const payment = {amountVnd:'2000',method:'bank_transfer'};
    for (let i=0;i<2;i++) await api('/suppliers/'+supplier.id+'/payments',payment,payKey,201);
    await payable('4.000');
    assert.equal((await api('/finance')).summary.todayOutVnd,'9000');
    console.log('PASS payable and duplicate payment');
    await go('inventory');
    await waitStock(10);
    await b.context().setOffline(true);
    await b.waitForFunction(()=>!navigator.onLine);
    await api('/sales',{items:[{productId:product.id,quantity:2}],tenders:[{method:'bank_transfer',amountReceivedVnd:'4000'}]},undefined,201);
    await b.context().setOffline(false);
    await waitStock(8);
    assert.equal(Number((await stock()).on_hand),8);
    await b.locator("[data-action='inventory-tab'][data-tab='purchases']").click();
    const receipts = b.locator('[data-inventory-purchases] [data-action="purchase-detail"]');
    await receipts.first().waitFor();
    await api('/purchase-packs', receipt, randomUUID(), 201);
    await receipts.nth(1).waitFor({timeout:19000});
    assert.equal(await receipts.count(),2);
    await b.locator("[data-action='inventory-tab'][data-tab='stock']").click();
    await waitStock(18);
    const final = (await api('/finance')).summary;
    assert.equal(final.supplierPayableVnd,'10000');
    assert.equal(final.todayInVnd,'11000');
    assert.equal(final.todayOutVnd,'13000');
    assert.equal((await api('/inventory')).summary.stockValueVnd,'18000');
    console.log('PASS purchase history and final debt');
    // The close dialog must compare what the user saw, even if a remote sale
    // lands while they are entering a variance reason.
    await api('/cash-register/open',{openingFloatVnd:'100000'},undefined,201);
    await go('finance');
    await b.locator("[data-action='finance-tab'][data-tab='shifts']").click();
    await b.locator("[data-action='close-cash-session']:visible").first().click();
    const close = b.locator('form[data-form="cash-session-close"]');
    const counted = close.locator('[name=countedCashVnd]');
    const reason = close.locator('[name=note]');
    const submit = b.locator('.modal button[type="submit"][form="entity-form"]');
    await counted.fill('99000');
    await reason.fill('Đang kiểm tra phần thiếu');
    await api('/cash-movements',{direction:'in',category:'Thu khác',method:'cash',amountVnd:'15000'},undefined,201);
    const confirm = async expected => {
      const [response] = await Promise.all([
        b.waitForResponse(r=>r.url().endsWith('/close') && r.request().method()==='POST'), submit.click(),
      ]);
      assert.equal(response.status(),expected);
    };
    await confirm(409);
    await close.locator('[data-cash-close-update]').filter({hasText:'vừa thay đổi'}).waitFor({timeout:6000});
    assert.equal(await close.getAttribute('data-expected-cash-vnd'),'115000');
    assert.equal((await counted.inputValue()).replace(/\D/g,''),'99000');
    assert.equal(await reason.inputValue(),'Đang kiểm tra phần thiếu');
    await close.locator('[data-cash-close-variance]').filter({hasText:'16.000'}).waitFor({timeout:3000});
    await counted.fill('115000');
    await confirm(201);
    await close.waitFor({state:'hidden'});
    assert.equal((await api('/cash-register')).lastClosed.varianceVnd,'0');
    console.log('PASS stale drawer refused, input kept and confirmed on updated total');
    assert.deepEqual(errors,[]);
    console.log('PASS reconnect');
  } finally { await browser?.close(); await app.close(); }
}
run().catch(e=>{console.error(e); process.exitCode=1;});
