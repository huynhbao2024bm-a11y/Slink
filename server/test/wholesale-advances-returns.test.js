'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('wholesale wave 14: advances (receive/apply/refund), payment terms due dates, AR aging, and wholesale returns', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  async function registerOwner(name) {
    const r = await fetch(app.origin + '/api/auth/register', {
      method: 'POST',
      headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ws14-' + randomUUID() + '@example.com', password: 'Password12345!', displayName: 'Chủ Sỉ 14', storeName: name }),
    });
    assert.equal(r.status, 201, await r.clone().text());
    const jar = Object.fromEntries(r.headers.getSetCookie().map((x) => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
    const heads = {
      origin: app.origin,
      cookie: Object.entries(jar).map((x) => x.join('=')).join('; '),
      'x-csrf-token': jar.slink_csrf,
      'content-type': 'application/json',
    };
    const who = await (await fetch(app.origin + '/api/auth/me', { headers: heads })).json();
    return { heads, store: who.stores[0].id };
  }

  const a = await registerOwner('Bán sỉ W14 A');
  const b = await registerOwner('Bán sỉ W14 B');

  async function api(path, body, expect = 200, opts = {}) {
    const who = opts.who || a;
    const r = await fetch(app.origin + '/api/stores/' + (opts.store || who.store) + path, {
      method: opts.method || (body ? 'POST' : 'GET'),
      headers: { ...who.heads, 'idempotency-key': opts.key || randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json();
    if (expect !== null) assert.equal(r.status, expect, JSON.stringify(j));
    return { status: r.status, ...j };
  }

  const customer = (await api('/customers', { name: 'Đại lý Cọc', customerType: 'agency' }, 201)).customer;
  const whId = (await api('/warehouses')).warehouses[0].id;
  const prod = (await api('/products', {
    name: 'Nước sỉ W14',
    sku: 'WS14-01',
    category: 'Đồ uống',
    unit: 'thùng',
    salePriceVnd: 100000,
    costVnd: 60000,
    lowStockThreshold: 0,
    inventoryTracked: true,
  })).product;

  await api('/purchases', {
    warehouseId: whId,
    supplierName: 'NCC W14',
    items: [{ productId: prod.id, quantity: 10, unitCostVnd: 60000 }],
    amountPaidVnd: 600000,
    method: 'bank_transfer',
  }, 201);

  // 1. Receive advance 300,000 VND (bank_transfer) -> cashbook inflow, NOT revenue
  const advSub = randomUUID();
  const advRes = await api('/wholesale/advances', {
    customerId: customer.id,
    amountVnd: '300000',
    method: 'bank_transfer',
    note: 'Cọc hợp đồng Q4',
    submissionId: advSub,
  }, 201);
  assert.equal(advRes.advance.amount_vnd, '300000');
  assert.equal(advRes.advance.status, 'open');

  // Replay advance is idempotent
  const advReplay = await api('/wholesale/advances', {
    customerId: customer.id,
    amountVnd: '300000',
    method: 'bank_transfer',
    note: 'Cọc hợp đồng Q4',
    submissionId: advSub,
  }, 200);
  assert.equal(advReplay.replayed, true);

  // Cross-store access denied
  await api('/wholesale/advances', {
    customerId: customer.id,
    amountVnd: '100000',
    method: 'bank_transfer',
    submissionId: randomUUID(),
  }, 403, { who: b, store: a.store });

  // 2. Create wholesale quote with paymentTermsDays=15, convert, and deliver 5 units @ 100,000 = 500,000
  const ws0 = await api('/wholesale');
  const today = ws0.today;
  const quote = (await api('/wholesale/quotes', {
    customerId: customer.id,
    warehouseId: whId,
    reference: 'BG-W14-01',
    validUntil: today,
    paymentTermsDays: 15,
    note: 'Hạn 15 ngày',
    submissionId: randomUUID(),
    items: [{ productId: prod.id, quantity: 5, unitVnd: '100000' }],
  }, 201)).quote;
  assert.equal(quote.payment_terms_days, 15);

  const ord = (await api(`/wholesale/quotes/${quote.id}/convert`, {}, 201)).order;
  assert.ok(ord.due_date > today, 'due_date should be 15 days after today');

  const sale = await api('/sales', {
    customerId: customer.id,
    warehouseId: whId,
    wholesaleShipment: { orderId: ord.id, reference: 'PG-W14-01' },
    tenders: [],
    items: [{ productId: prod.id, quantity: 5 }],
  }, 201);
  const saleOrderId = sale.order.id;

  // 3. Apply 200,000 VND of advance to the wholesale delivery order (leaving 300,000 due, 100,000 advance remaining)
  const applyRes = await api(`/wholesale/advances/${advRes.advance.id}/apply`, {
    saleOrderId,
    amountVnd: '200000',
    submissionId: randomUUID(),
  }, 201);
  assert.equal(applyRes.remainingAdvanceVnd, '100000');

  // 4. Refund remaining 100,000 VND advance
  const refundAdv = await api(`/wholesale/advances/${advRes.advance.id}/refund`, {
    amountVnd: '100000',
    method: 'bank_transfer',
    reason: 'Hoàn phần cọc dư',
    submissionId: randomUUID(),
  }, 200);
  assert.equal(refundAdv.status, 'settled');
  assert.equal(refundAdv.remainingAdvanceVnd, '0');

  // 5. Check AR aging before return (300,000 due in currentVnd)
  const ws1 = await api('/wholesale');
  assert.equal(ws1.aging.currentVnd, '300000');
  const deliveryId = ws1.quotes[0].deliveries[0].id;

  // 6. Wholesale return of 2 units (200,000 VND) -> credit applied to order debt, stock 5 -> 7, due 300,000 -> 100,000
  const retRes = await api(`/wholesale/orders/${ord.id}/return`, {
    deliveryId,
    reason: 'Khách trả 2 thùng lỗi bao bì',
    refundMethod: 'credit',
    submissionId: randomUUID(),
    items: [{ productId: prod.id, quantity: 2 }],
  }, 201);
  assert.equal(retRes.wholesaleReturn.total_refund_vnd, '200000');
  assert.equal(retRes.wholesaleReturn.credit_applied_vnd, '200000');
  assert.equal(retRes.wholesaleReturn.cash_refund_vnd, '0');

  const ws2 = await api('/wholesale');
  assert.equal(ws2.aging.currentVnd, '100000');
  assert.equal(ws2.quotes[0].deliveries[0].due_vnd, '100000');

  const prodsAfter = await api(`/products?warehouseId=${whId}`);
  const updatedProd = prodsAfter.products.find((p) => p.id === prod.id);
  assert.equal(Number(updatedProd.on_hand), 7);
});
