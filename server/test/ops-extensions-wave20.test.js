'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('ops extensions wave 20: periods, budgets, pnl, reconciliation, einvoice, tax, barcodes, bins, fefo/quarantine, unlinked returns, gift cards and crm', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'ops-w20-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ Shop W20',
      storeName: 'Cửa hàng W20'
    })
  });
  assert.equal(reg.status, 201, await reg.clone().text());
  const jar = Object.fromEntries(reg.headers.getSetCookie().map(x => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const h = {
    origin: app.origin,
    cookie: Object.entries(jar).map(x => x.join('=')).join('; '),
    'x-csrf-token': jar.slink_csrf,
    'content-type': 'application/json'
  };
  const s = (await (await fetch(app.origin + '/api/auth/me', { headers: h })).json()).stores[0].id;

  async function api(route, b, exp = 200) {
    const r = await fetch(app.origin + '/api/stores/' + s + route, {
      method: b !== undefined ? 'POST' : 'GET',
      headers: { ...h, 'idempotency-key': randomUUID() },
      body: b !== undefined ? JSON.stringify(b) : undefined
    });
    const j = await r.json();
    if (exp !== null) assert.equal(r.status, exp, JSON.stringify(j));
    return j;
  }

  await api('/cash-register/open', { openingFloatVnd: 500000 }, 201);
  const warehouse = (await api('/warehouses')).warehouses[0].id;

  // 1. Period locks, budgets, reconciliation
  const lock = (await api('/ops/finance/periods/lock', { periodMonth: '2026-12', locked: true })).periodLock;
  assert.equal(lock.locked, true);
  const reopen = (await api('/ops/finance/periods/lock', { periodMonth: '2026-12', locked: false, reason: 'Điều chỉnh cuối tháng' })).periodLock;
  assert.equal(reopen.locked, false);
  await api('/ops/finance/budgets', { periodMonth: '2026-12', scopeName: 'Toàn shop', revenueTargetVnd: '10000000', expenseBudgetVnd: '3000000' }, 201);
  const periods = await api('/ops/finance/periods');
  assert.equal(periods.budgets.length, 1);

  const rec = (await api('/ops/reconciliation', { sourceKind: 'food_app', reference: 'GRAB-0612', expectedVnd: '1000000', matchedVnd: '800000', feeVnd: '200000' }, 201)).batch;
  assert.equal(rec.status, 'matched');
  assert.equal(rec.discrepancy_vnd, '0');

  // 2. Product tax/season/collection, extra barcode, bin, batch quarantine/FEFO, landed cost & unlinked return
  const prod = (await api('/products', { sku: 'AO-WINTER-M', name: 'Áo khoác Đông Size M', unit: 'cái', inventoryTracked: true, batchTracked: true, salePriceVnd: 540000, costVnd: 300000 })).product;
  await api('/ops/products/' + prod.id + '/tax-catalog', { taxRateBps: 800, taxInclusive: true, seasonTag: 'FW2026', collectionName: 'Thu Đông', brandName: 'SlinkWear' });
  await api('/ops/barcodes', { productId: prod.id, barcode: '8938500111222', label: 'Thùng/Tem phụ' }, 201);
  const lookup = await api('/ops/barcodes/lookup?code=8938500111222');
  assert.equal(lookup.product.id, prod.id);
  await api('/ops/bins', { warehouseId: warehouse, productId: prod.id, binCode: 'KE-A1-02', quantity: 10 }, 201);

  // Create 2 batches (auto-adds sellable stock in inventory_balances) -> test quarantine + FEFO
  const b1 = (await api('/products/' + prod.id + '/batches', { warehouseId: warehouse, batchCode: 'LOT-SOON', expiryDate: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10), quantity: 4 }, 200)).batch;
  const b2 = (await api('/products/' + prod.id + '/batches', { warehouseId: warehouse, batchCode: 'LOT-LATER', expiryDate: new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10), quantity: 6 }, 200)).batch;
  await api('/ops/batches/' + b1.id + '/quarantine', { quarantined: true, reason: 'Kiểm tra ẩm' });
  const fefo = await api('/ops/batches/fefo-pick?productId=' + prod.id + '&warehouseId=' + warehouse);
  assert.equal(fefo.fefoBatches.length, 1);
  assert.equal(fefo.fefoBatches[0].id, b2.id);

  // Landed cost allocation
  const lc = await api('/ops/inventory/landed-cost-allocate', {
    extraCostVnd: '100000',
    lines: [{ productId: prod.id, baseCostVnd: '1000000' }]
  });
  assert.equal(lc.allocated[0].newTotalCostVnd, '1100000');

  // Sale & e-invoice MTT
  const sale = await api('/sales', {
    warehouseId: warehouse,
    tenders: [{ method: 'cash', amountReceivedVnd: 540000 }],
    items: [{ productId: prod.id, quantity: 1 }]
  }, 201);
  const einv = (await api('/ops/einvoices', { orderId: sale.order.id, docKind: 'issue', taxRateBps: 800, buyerName: 'Khách MTT' }, 201)).einvoice;
  assert.equal(einv.total_vnd, '540000');
  assert.equal(einv.subtotal_vnd, '500000');
  assert.equal(einv.tax_vnd, '40000');

  // P&L by warehouse & inventory health
  const pnl = await api('/ops/finance/pnl-by-warehouse');
  assert.ok(pnl.byWarehouse.some(w => w.warehouse_id === warehouse && w.revenue_vnd === '540000'));
  const health = await api('/ops/inventory/health');
  assert.ok(health.crossWarehouseAvailability.length >= 1);

  // Unlinked return (cash outflow + damaged grade doesn't add to good sellable stock)
  const unlinked = (await api('/ops/returns/unlinked', {
    warehouseId: warehouse,
    productId: prod.id,
    quantity: 1,
    refundVnd: '100000',
    method: 'cash',
    conditionGrade: 'damaged',
    reason: 'Hàng lỗi không còn hóa đơn'
  }, 201)).unlinkedReturn;
  assert.equal(unlinked.condition_grade, 'damaged');

  // 3. Gift card, CRM duplicates, consent, interactions, export, metrics & anonymize
  const gc = (await api('/ops/gift-cards', { cardCode: 'GIFT-VIP-1', initialVnd: '200000' }, 201)).giftCard;
  const redeemed = (await api('/ops/gift-cards/' + gc.id + '/redeem', { amountVnd: '200000' })).giftCard;
  assert.equal(redeemed.status, 'exhausted');

  const c1 = (await api('/customers', { name: 'Chị Hoa 1', phone: '0988777666' }, 201)).customer;
  await api('/customers', { name: 'Chị Hoa 2', phone: '0988777666' }, 201);
  const dups = await api('/ops/crm/duplicates');
  assert.equal(dups.duplicateGroups.length, 1);

  await api('/ops/crm/' + c1.id + '/consent', { marketingConsent: true });
  await api('/ops/crm/interactions', { customerId: c1.id, kind: 'callback', stage: 'contacted', subject: 'Gọi CSKH sau mua' }, 201);
  const expData = await api('/ops/crm/' + c1.id + '/export');
  assert.equal(expData.customer.marketing_consent, true);
  assert.equal(expData.interactions.length, 1);
  const metrics = await api('/ops/crm/metrics');
  assert.ok(metrics.totalCustomers >= 2);
  const anon = (await api('/ops/crm/' + c1.id + '/anonymize', { reason: 'Yêu cầu xóa dữ liệu cá nhân' })).customer;
  assert.equal(anon.status, 'archived');
});
