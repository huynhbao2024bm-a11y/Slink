'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('wholesale wave 19: buyers, contracts, picking, overrides, delivery status, AR statement, rebates, reports and bulk import', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'ws-w19-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ Phân Phối',
      storeName: 'NPP W19'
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

  const warehouse = (await api('/warehouses')).warehouses[0].id;
  const prod = (await api('/products', { sku: 'WS-B2B-1', name: 'Nước suối thùng 24', unit: 'thùng', inventoryTracked: true, salePriceVnd: 100000, costVnd: 60000 })).product;
  await api('/purchases', {
    warehouseId: warehouse,
    supplierName: 'Nhà máy',
    items: [{ productId: prod.id, quantity: 100, unitCostVnd: 60000 }],
    amountPaidVnd: 0,
    method: 'bank_transfer'
  }, 201);

  const cust = (await api('/customers', { name: 'Đại lý Miền Tây', phone: '0901234567', customerType: 'agency', taxCode: '0301234567' }, 201)).customer;
  const today = (await api('/wholesale')).today;
  const nextMonth = new Date(Date.parse(today + 'T00:00:00Z') + 30 * 86400000).toISOString().slice(0, 10);

  // 1. Multiple buyers / delivery locations + sales route
  const buyer = (await api('/wholesale/buyers', {
    customerId: cust.id,
    buyerName: 'Anh Hải (Chi nhánh Cần Thơ)',
    buyerPhone: '0911111222',
    deliveryLocation: 'Kho Cần Thơ - Quốc lộ 1A',
    salesRoute: 'Tuyến Miền Tây 1'
  }, 201)).buyer;
  assert.equal(buyer.sales_route, 'Tuyến Miền Tây 1');

  // 2. Blanket contract & call-off cap
  const contract = (await api('/wholesale/contracts', {
    customerId: cust.id,
    contractCode: 'HD-MT-2026',
    title: 'Hợp đồng khung 2026',
    validFrom: today,
    validTo: nextMonth,
    committedVnd: '5000000'
  }, 201)).contract;
  await api('/wholesale/contracts/' + contract.id + '/call-off', { amountVnd: '2000000' });
  await api('/wholesale/contracts/' + contract.id + '/call-off', { amountVnd: '4000000' }, 409);

  // 3. Quote -> convert with contract + picking status + price override approval
  const quote = (await api('/wholesale/quotes', {
    customerId: cust.id,
    warehouseId: warehouse,
    reference: 'BG-B2B-01',
    validUntil: nextMonth,
    paymentTermsDays: 15,
    submissionId: randomUUID(),
    items: [{ productId: prod.id, quantity: 20, unitVnd: '90000' }]
  }, 201)).quote;

  const order = (await api('/wholesale/quotes/' + quote.id + '/convert', {
    contractId: contract.id,
    billingBasis: 'delivered',
    salesRoute: 'Tuyến Miền Tây 1'
  }, 201)).order;
  assert.equal(order.picking_status, 'pending');

  const picked = (await api('/wholesale/orders/' + order.id + '/picking-status', { pickingStatus: 'packed' })).order;
  assert.equal(picked.picking_status, 'packed');

  const approved = (await api('/wholesale/orders/' + order.id + '/approve-override', { reason: 'Chiết khấu mở đại lý mới' })).order;
  assert.equal(approved.price_override_reason, 'Chiết khấu mở đại lý mới');

  // 4. Ship 10 units (900,000 VND) + update delivery failed_retry & returned status tracking
  const sale = await api('/sales', {
    customerId: cust.id,
    warehouseId: warehouse,
    wholesaleShipment: { orderId: order.id, reference: 'PG-B2B-01' },
    tenders: [],
    items: [{ productId: prod.id, quantity: 10 }]
  }, 201);
  assert.equal(sale.order.totalVnd, '900000');

  const wsView = await api('/wholesale');
  const delId = wsView.quotes.find(q => q.id === quote.id).deliveries[0].id;
  const delRetry = (await api('/wholesale/deliveries/' + delId + '/status', {
    deliveryStatus: 'failed_retry',
    deliveryAddress: 'Kho Cần Thơ 2',
    failedReason: 'Đổi điểm nhận sang kho 2'
  })).delivery;
  assert.equal(delRetry.delivery_status, 'failed_retry');

  // 5. Rebate rules + Agency report + AR statement
  await api('/wholesale/rebates', {
    name: 'Mức Vàng >= 500k',
    customerGroup: 'agency',
    minRevenueVnd: '500000',
    rebateBps: 500,
    commissionBps: 200
  }, 201);

  const report = await api('/wholesale/reports');
  const ag = report.agencies.find(a => a.customer_id === cust.id);
  assert.equal(ag.revenue_vnd, '900000');
  assert.equal(ag.rebateVnd, '45000');
  assert.equal(ag.commissionVnd, '18000');

  const stmt = await api('/wholesale/ar-statement/' + cust.id);
  assert.equal(stmt.totalBilledVnd, '900000');
  assert.equal(stmt.closingReceivableVnd, '900000');

  // 6. Bulk import quote
  const bulk = await api('/wholesale/bulk-import', {
    customerId: cust.id,
    warehouseId: warehouse,
    validUntil: nextMonth,
    reference: 'BULK-001',
    items: [{ productId: prod.id, quantity: 5, unitVnd: '95000' }]
  }, 201);
  assert.equal(bulk.lineCount, 1);
});
