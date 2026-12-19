'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildServer } = require('../index');
const { openPGliteRuntime } = require('../pglite-runtime');

function extractCookies(headers) {
  const raw = headers['set-cookie'];
  if (!raw) return {};
  const list = Array.isArray(raw) ? raw : [raw];
  const out = {};
  for (const line of list) {
    const first = String(line).split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) out[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return out;
}

let ipCounter = 1;
function makeClient(app, origin) {
  let jar = {};
  const remoteAddress = `198.51.100.${(ipCounter++ % 240) + 1}`;
  const client = {
    setCookies(res) {
      Object.assign(jar, extractCookies(res.headers));
    },
    get cookieHeader() {
      return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    },
    get csrf() {
      return jar.slink_csrf || '';
    },
    async call(method, url, payload, extraHeaders = {}) {
      const headers = { origin, ...extraHeaders };
      if (client.cookieHeader) headers.cookie = client.cookieHeader;
      if (method !== 'GET' && client.csrf) headers['x-csrf-token'] = client.csrf;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !headers['idempotency-key']) {
        headers['idempotency-key'] = randomUUID();
      }
      const res = await app.inject({
        method,
        url,
        remoteAddress,
        headers,
        payload,
      });
      client.setCookies(res);
      return res;
    },
    async storeApi(storeId, method, suffix, payload, expectedStatus = null, extraHeaders = {}) {
      const res = await client.call(method, `/api/stores/${storeId}${suffix}`, payload, extraHeaders);
      if (expectedStatus !== null) {
        const expected = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
        assert.ok(
          expected.includes(res.statusCode),
          `${method} /api/stores/${storeId}${suffix} -> ${res.statusCode} (expected ${expected.join('/')}): ${res.body}`
        );
      }
      const ct = String(res.headers['content-type'] || '');
      return {
        status: res.statusCode,
        headers: res.headers,
        rawPayload: res.rawPayload,
        body: ct.includes('application/json') ? res.json() : res.body,
      };
    },
  };
  return client;
}

async function setupModelStore(app, origin, { model, storeName, phone = '0912345678', address = '102 Nguyễn Huệ, Q.1, TP.HCM', openDrawer = true }) {
  const owner = makeClient(app, origin);
  const email = `${model}-${randomUUID().slice(0, 8)}@example.com`;
  const reg = await owner.call('POST', '/api/auth/register', {
    email,
    password: 'Slink-Prod-Password-123!',
    displayName: `Chủ ${model}`,
    storeName,
  });
  assert.equal(reg.statusCode, 201, reg.body);
  const storeId = reg.json().stores[0].id;
  const onboard = await owner.storeApi(storeId, 'POST', '/onboarding/complete', {
    model,
    storeName,
    phone,
    address,
    businessScale: 'small_2_5',
  }, 200);
  assert.equal(onboard.body.store.workflow_model, model);
  assert.equal(onboard.body.store.workflow_locked, true);

  const whRes = await owner.storeApi(storeId, 'GET', '/warehouses', undefined, 200);
  const warehouseId = whRes.body.warehouses[0].id;
  if (openDrawer) {
    await owner.storeApi(storeId, 'POST', '/cash-register/open', { openingFloatVnd: 1000000 }, 201);
  }
  return { owner, storeId, warehouseId, email };
}

async function loginClient(app, origin, email, password) {
  const c = makeClient(app, origin);
  const r = await c.call('POST', '/api/auth/login', { email, password });
  assert.equal(r.statusCode, 200, r.body);
  return { client: c, user: r.json() };
}

test('Real-world Operations Suite: All 7 Business Models x All 5 Roles x RBAC, Shifts, Payroll & Multi-tenant RLS', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-realworld-ops-'));
  const db = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });
  const origin = 'http://127.0.0.1:3999';
  const app = await buildServer({
    pool: db.pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      PUBLIC_ORIGIN: origin,
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      SLINK_ADMIN_OTP_SECRET: 'realworld-test-otp-secret-32-chars!!',
    },
  });

  t.after(async () => {
    await app.close();
    await db.pool.end();
    await fs.rm(dir, { recursive: true, force: true });
  });

  await t.test('1. Nhân sự (5 vai trò), RBAC tùy biến, Ca làm/Lương & Cô lập đa cửa hàng (RLS)', async () => {
    const { owner, storeId, warehouseId: whA } = await setupModelStore(app, origin, {
      model: 'general',
      storeName: 'Cửa hàng Tổng hợp RBAC',
    });

    // Model lock enforcement
    await owner.storeApi(storeId, 'PUT', '/workflow-profile', {
      model: 'cafe', dining: true, lodging: false, version: 2,
    }, 409);

    // Create second warehouse (Kho B) for stockkeeper warehouse-scope enforcement
    const whB = (await owner.storeApi(storeId, 'POST', '/warehouses', {
      code: 'KHO-B', name: 'Kho Chi Nhánh B',
    }, 201)).body.warehouse.id;

    // Seed 1 product in Kho A and Kho B
    const prod = (await owner.storeApi(storeId, 'POST', '/products', {
      sku: 'RBAC-01', name: 'Sản phẩm chuẩn RBAC', category: 'Chung', unit: 'cái',
      salePriceVnd: 100000, costVnd: 60000, inventoryTracked: true, warehouseId: whA,
    }, 200)).body.product;
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId: whA, supplierName: 'NCC A', items: [{ productId: prod.id, quantity: 20, unitCostVnd: 60000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId: whB, supplierName: 'NCC B', items: [{ productId: prod.id, quantity: 10, unitCostVnd: 60000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);

    // Recruit manager & cashier via REAL INVITATION FLOW (/staff/invitations -> /api/invitations/:token -> /register)
    const staffPass = 'Staff-Password-12345!';
    const inviteAndRegister = async (role, displayName) => {
      const email = `${role}-${randomUUID().slice(0, 6)}@example.com`;
      const invRes = await owner.storeApi(storeId, 'POST', '/staff/invitations', { email, role }, 201);
      const devUrl = invRes.body.developmentInviteUrl;
      assert.ok(devUrl && devUrl.includes('invite='), 'Missing developmentInviteUrl');
      const token = new URLSearchParams(new URL(devUrl).hash.slice(1)).get('invite');
      assert.ok(token && token.length >= 32);

      const staff = makeClient(app, origin);
      const getInv = await staff.call('GET', `/api/invitations/${encodeURIComponent(token)}`);
      assert.equal(getInv.statusCode, 200, getInv.body);
      assert.equal(getInv.json().invitation.role, role);

      const regStaff = await staff.call('POST', `/api/invitations/${encodeURIComponent(token)}/register`, {
        displayName, password: staffPass,
      });
      assert.equal(regStaff.statusCode, 201, regStaff.body);
      const me = await staff.call('GET', '/api/auth/me');
      assert.equal(me.statusCode, 200);
      const userId = me.json().user.id;
      return { client: staff, userId, email };
    };

    const manager = await inviteAndRegister('manager', 'Quản lý Lan');
    const cashier = await inviteAndRegister('cashier', 'Thu ngân Minh');

    // Recruit stockkeeper (scoped to Kho A only) & accountant via DIRECT CREATE
    const directCreate = async (role, displayName, extra = {}) => {
      const email = `${role}-${randomUUID().slice(0, 6)}@example.com`;
      const res = await owner.storeApi(storeId, 'POST', '/staff/direct-create', {
        email, role, displayName, password: staffPass,
        baseSalaryVnd: '8000000', salaryMode: 'monthly', standardDaysPerMonth: 26,
        ...extra,
      }, 201);
      const { client } = await loginClient(app, origin, email, staffPass);
      return { client, userId: res.body.member.user_id, email };
    };

    const stockkeeper = await directCreate('stockkeeper', 'Thủ kho Hùng', {
      warehouseScopeMode: 'selected', warehouseIds: [whA],
    });
    const accountant = await directCreate('accountant', 'Kế toán Thu');

    // Verify MANAGER: can edit products/reports/cashbook, blocked 403 on staff & period lock
    await manager.client.storeApi(storeId, 'GET', '/ops/finance/pnl-by-warehouse', undefined, 200);
    await manager.client.storeApi(storeId, 'POST', '/staff/invitations', {
      email: 'no@example.com', role: 'cashier',
    }, 403);
    await manager.client.storeApi(storeId, 'POST', '/ops/finance/periods/lock', {
      periodMonth: '2026-12', locked: true,
    }, 403);

    // Verify CASHIER: cost hidden, can sell, blocked 403 on edit/cashbook/reports/P&L/reconciliation
    const cashierProds = (await cashier.client.storeApi(storeId, 'GET', `/products?warehouseId=${whA}`, undefined, 200)).body.products;
    assert.equal(cashierProds[0].cost_vnd, null, 'Cashier must NOT see cost_vnd');
    await cashier.client.storeApi(storeId, 'POST', '/products', {
      sku: 'FAIL-C', name: 'Blocked', category: 'Chung', unit: 'cái', salePriceVnd: 1000, costVnd: 500, inventoryTracked: true,
    }, 403);
    await cashier.client.storeApi(storeId, 'POST', '/cash-movements', {
      direction: 'out', category: 'Chi khác', amountVnd: 10000, method: 'cash', note: 'Test',
    }, 403);
    await cashier.client.storeApi(storeId, 'GET', '/ops/finance/pnl-by-warehouse', undefined, 403);
    await cashier.client.storeApi(storeId, 'GET', '/ops/reconciliation', undefined, 403);

    // Custom permission cap on cashier: pos_max_discount_pct = 10% -> 10% allowed, 15% denied
    await owner.storeApi(storeId, 'PATCH', `/staff/members/${cashier.userId}`, {
      role: 'cashier', status: 'active', permissions: { pos_max_discount_pct: 10 },
    }, 200);
    await cashier.client.storeApi(storeId, 'POST', '/sales', {
      warehouseId: whA, discountVnd: 15000, tenders: [{ method: 'cash', amountReceivedVnd: 85000 }],
      items: [{ productId: prod.id, quantity: 1 }],
    }, 403);
    const cashierSale = await cashier.client.storeApi(storeId, 'POST', '/sales', {
      warehouseId: whA, discountVnd: 10000, tenders: [{ method: 'cash', amountReceivedVnd: 90000 }],
      items: [{ productId: prod.id, quantity: 1 }],
    }, 201);
    assert.equal(cashierSale.body.order.totalVnd, '90000');
    const saleDetail = (await owner.storeApi(storeId, 'GET', `/orders/${cashierSale.body.order.id}`, undefined, 200)).body;
    const cashierSaleLineId = saleDetail.order.items[0].id;
    await cashier.client.storeApi(storeId, 'POST', `/orders/${cashierSale.body.order.id}/returns`, {
      items: [{ orderLineId: cashierSaleLineId, quantity: 1 }], reason: 'Thu ngân không được tự trả',
    }, 403);

    // Verify STOCKKEEPER: can adjust Kho A, blocked on Kho B & cashbook/reports
    const skWh = (await stockkeeper.client.storeApi(storeId, 'GET', '/warehouses', undefined, 200)).body.warehouses;
    assert.deepEqual(skWh.map((w) => w.id), [whA], 'Stockkeeper only sees scoped warehouse Kho A');
    const skProdA = (await stockkeeper.client.storeApi(storeId, 'GET', `/products?warehouseId=${whA}`, undefined, 200)).body.products.find((p) => p.id === prod.id);
    await stockkeeper.client.storeApi(storeId, 'POST', '/stock-adjustments', {
      warehouseId: whA, productId: prod.id, count: 21, expectedInventoryVersion: skProdA.inventory_version, reason: 'Kiểm kê tăng Kho A',
    }, 201);
    await stockkeeper.client.storeApi(storeId, 'POST', '/stock-adjustments', {
      warehouseId: whB, productId: prod.id, count: 11, expectedInventoryVersion: 1, reason: 'Ngoài phạm vi kho',
    }, [403, 404]);
    await stockkeeper.client.storeApi(storeId, 'GET', '/ops/finance/pnl-by-warehouse', undefined, 403);

    // Verify ACCOUNTANT (including our ops-extensions & ops-wave22 fix!): P&L, periods, TT152, e-invoice, cashbook work; blocked on editing products/selling
    await accountant.client.storeApi(storeId, 'GET', '/ops/finance/pnl-by-warehouse', undefined, 200);
    await accountant.client.storeApi(storeId, 'GET', '/ops/finance/periods', undefined, 200);
    await accountant.client.storeApi(storeId, 'POST', '/ops/reconciliation', {
      sourceKind: 'bank_qr', reference: 'ACC-REC-01', expectedVnd: '100000', matchedVnd: '100000', feeVnd: '0',
    }, 201);
    const accInv = await accountant.client.storeApi(storeId, 'POST', '/ops/einvoices', {
      orderId: cashierSale.body.order.id, docKind: 'issue', taxRateBps: 800, buyerName: 'Khách Kế toán',
    }, 201);
    await accountant.client.storeApi(storeId, 'POST', `/ops/einvoices/${accInv.body.einvoice.id}/transmit`, {}, 200);
    await accountant.client.storeApi(storeId, 'GET', '/exports/accounting-tt152.xlsx', undefined, 200);
    await accountant.client.storeApi(storeId, 'POST', '/products', {
      sku: 'FAIL-ACC', name: 'Blocked', category: 'Chung', unit: 'cái', salePriceVnd: 1000, costVnd: 500, inventoryTracked: true,
    }, 403);

    // Verify SUSPENDED -> 403 -> REACTIVATED lifecycle
    await owner.storeApi(storeId, 'PATCH', `/staff/members/${cashier.userId}`, {
      role: 'cashier', status: 'suspended',
    }, 200);
    await cashier.client.storeApi(storeId, 'GET', `/products?warehouseId=${whA}`, undefined, 403);
    await owner.storeApi(storeId, 'PATCH', `/staff/members/${cashier.userId}`, {
      role: 'cashier', status: 'active',
    }, 200);
    await cashier.client.storeApi(storeId, 'GET', `/products?warehouseId=${whA}`, undefined, 200);

    // Verify SHIFTS, SALARY ADVANCE & PAYROLL SETTLEMENT
    const workDate = new Date().toISOString().slice(0, 10);
    const month = workDate.slice(0, 7);
    const shiftRes = await manager.client.storeApi(storeId, 'POST', '/shifts', {
      userId: cashier.userId, workDate, shiftType: 'morning',
    }, 200);
    const shiftId = shiftRes.body.shifts[0].id;
    await cashier.client.storeApi(storeId, 'POST', `/shifts/${shiftId}/check-in`, {}, 200);
    await cashier.client.storeApi(storeId, 'POST', `/shifts/${shiftId}/check-out`, {}, 200);

    await owner.storeApi(storeId, 'PATCH', `/staff/members/${cashier.userId}`, {
      role: 'cashier', status: 'active', baseSalaryVnd: '6000000',
    }, 200);
    await accountant.client.storeApi(storeId, 'POST', `/staff/${cashier.userId}/advances`, {
      amountVnd: '500000', method: 'bank_transfer', note: 'Ứng lương giữa tháng',
    }, 201);
    await owner.storeApi(storeId, 'GET', `/payroll?month=${month}`, undefined, 200);
    const settle = await owner.storeApi(storeId, 'POST', '/payroll/settle', {
      userId: cashier.userId, periodMonth: month, workedUnits: 26, bonusVnd: '200000',
      paymentMethod: 'bank_transfer', note: 'Lương tháng đủ công',
    }, 201);
    assert.ok(BigInt(settle.body.payslip.net_payable_vnd) > 0n);
    assert.equal(settle.body.payslip.advance_deduction_vnd, '500000');

    // Verify MULTI-TENANT RLS ISOLATION: Store B vs Store A
    const storeB = await setupModelStore(app, origin, { model: 'general', storeName: 'Cửa hàng Cô lập B' });
    await owner.storeApi(storeB.storeId, 'GET', '/products', undefined, [403, 404]);
    await cashier.client.storeApi(storeB.storeId, 'POST', '/sales', {
      warehouseId: storeB.warehouseId, tenders: [{ method: 'cash', amountReceivedVnd: 1000 }],
      items: [{ productId: prod.id, quantity: 1 }],
    }, [403, 404]);
  });

  await t.test('2. Mô hình Cafe: công thức định lượng, tùy chọn size/topping, 86 món, bar, QR gọi món, hao hụt & sổ quỹ', async () => {
    const { owner, storeId, warehouseId } = await setupModelStore(app, origin, {
      model: 'cafe', storeName: 'Slink Coffee Roastery',
    });

    const mkProd = async (payload) => (await owner.storeApi(storeId, 'POST', '/products', payload, 200)).body.product;
    const milk = await mkProd({ sku: 'CF-MILK', name: 'Sữa tươi thanh trùng', category: 'Nguyên liệu', unit: 'lít', salePriceVnd: 40000, costVnd: 25000, inventoryTracked: true });
    const pearl = await mkProd({ sku: 'CF-PEARL', name: 'Trân châu đen', category: 'Topping', unit: 'phần', salePriceVnd: 8000, costVnd: 3000, inventoryTracked: false });
    const drinkM = await mkProd({ sku: 'CF-LATTE-M', name: 'Latte Sữa Tươi Size M', category: 'Đồ uống', unit: 'ly', salePriceVnd: 45000, costVnd: 12000, inventoryTracked: false });
    const drinkL = await mkProd({ sku: 'CF-LATTE-L', name: 'Latte Sữa Tươi Size L', category: 'Đồ uống', unit: 'ly', salePriceVnd: 55000, costVnd: 16000, inventoryTracked: false });

    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId, supplierName: 'Nhà Sữa Đà Lạt', items: [{ productId: milk.id, quantity: 10, unitCostVnd: 25000 }],
      amountPaidVnd: 250000, method: 'bank_transfer',
    }, 201);

    await owner.storeApi(storeId, 'PUT', `/dining/recipes/${drinkL.id}`, {
      version: 0, components: [{ productId: milk.id, quantity: '0.250' }],
    }, 200);
    await owner.storeApi(storeId, 'PUT', `/dining/menu/${drinkM.id}`, {
      version: 0,
      groups: [
        { name: 'Kích cỡ', kind: 'size', min: 1, max: 1, choices: [{ label: 'Size M', productId: drinkM.id }, { label: 'Size L', productId: drinkL.id }] },
        { name: 'Topping', kind: 'multiple', min: 0, max: 1, choices: [{ label: 'Trân châu', productId: pearl.id }] },
      ],
    }, 200);

    // 86 toggle & restore
    await owner.storeApi(storeId, 'POST', `/dining/menu/${drinkM.id}/availability`, { unavailable: true }, 200);
    const counter = (await owner.storeApi(storeId, 'POST', '/dining/services', {
      serviceKind: 'takeaway', counterLabel: 'Mang đi 01', partySize: 1,
    }, 201)).body.service;
    await owner.storeApi(storeId, 'POST', `/dining/services/${counter.id}/lines`, {
      productId: drinkM.id, submissionId: randomUUID(), quantity: 1, station: 'bar',
    }, 409);
    await owner.storeApi(storeId, 'POST', `/dining/menu/${drinkM.id}/availability`, { unavailable: false }, 200);

    // Open QR self-order + public guest order + bar KDS workflow
    const qrToken = (await owner.storeApi(storeId, 'POST', `/dining/services/${counter.id}/qr-token`, {}, 200)).body.qrToken;
    const pub = makeClient(app, origin);
    const pubView = await pub.call('GET', `/api/public/dining-qr/${encodeURIComponent(qrToken)}`);
    assert.equal(pubView.statusCode, 200);
    const pubOrder = await pub.call('POST', `/api/public/dining-qr/${encodeURIComponent(qrToken)}/order`, {
      productId: drinkL.id, quantity: 2, station: 'bar', note: 'Ít đá',
    });
    assert.equal(pubOrder.statusCode, 201);
    const lineId = pubOrder.json().line.id;

    // Bar workflow: sent -> preparing -> ready -> served
    for (const st of ['preparing', 'ready', 'served']) {
      await owner.storeApi(storeId, 'POST', `/dining/services/${counter.id}/lines/${lineId}/status`, { state: st }, 200);
    }

    // Record waste: 0.500 lít milk
    await owner.storeApi(storeId, 'POST', '/dining/waste', {
      warehouseId, reason: 'prep_error', note: 'Đổ bình sữa ca sáng',
      items: [{ productId: milk.id, quantity: '0.500', unit: 'lít' }],
    }, 201);

    // Settle counter order with mixed cash + bank_transfer -> consumes 2 * 0.250 = 0.500 lít milk
    const settle = await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, diningServiceId: counter.id,
      tenders: [{ method: 'cash', amountReceivedVnd: 50000 }, { method: 'bank_transfer', amountReceivedVnd: 60000 }],
      items: [{ productId: drinkL.id, quantity: 2 }],
    }, 201);
    assert.equal(settle.body.order.totalVnd, '110000');

    const prodsAfter = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${warehouseId}`, undefined, 200)).body.products;
    const milkAfter = Number(prodsAfter.find((x) => x.id === milk.id).on_hand);
    assert.equal(milkAfter, 9, '10 - 0.5 waste - 0.5 recipe usage = 9 lít milk left');
  });

  await t.test('3. Mô hình Nhà hàng: bàn, đặt bàn, chuyển/gộp bàn, remedy trả món, tạm tính, tách bill, hoàn món đã thu', async () => {
    const { owner, storeId, warehouseId } = await setupModelStore(app, origin, {
      model: 'restaurant', storeName: 'Nhà hàng Phố Cổ',
    });

    const mkDish = async (sku, name, price) => (await owner.storeApi(storeId, 'POST', '/products', {
      sku, name, category: 'Món ăn', unit: 'phần', salePriceVnd: price, costVnd: Math.floor(price / 2), inventoryTracked: true,
    }, 200)).body.product;
    const dishA = await mkDish('NH-COM', 'Cơm tấm đặc biệt', 70000);
    const dishB = await mkDish('NH-LAU', 'Lẩu Thái hải sản', 300000);
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId, supplierName: 'Chợ đầu mối', items: [{ productId: dishA.id, quantity: 20, unitCostVnd: 35000 }, { productId: dishB.id, quantity: 10, unitCostVnd: 150000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);

    const t1 = (await owner.storeApi(storeId, 'POST', '/dining/tables', { area: 'Tầng 1', label: 'B1', capacity: 4 }, 201)).body.table;
    const t2 = (await owner.storeApi(storeId, 'POST', '/dining/tables', { area: 'Tầng 1', label: 'B2', capacity: 4 }, 201)).body.table;
    const t3 = (await owner.storeApi(storeId, 'POST', '/dining/tables', { area: 'VIP', label: 'V1', capacity: 8 }, 201)).body.table;

    // Reservation with deposit -> seat customer
    const rsv = (await owner.storeApi(storeId, 'POST', '/dining/reservations', {
      tableId: t1.id, customerName: 'Anh Hải', partySize: 3, depositVnd: '100000', depositMethod: 'cash',
    }, 201)).body.reservation;
    const seated = (await owner.storeApi(storeId, 'PATCH', `/dining/reservations/${rsv.id}`, { status: 'seated' }, 200)).body.reservation;
    const svc1Id = seated.service_id;

    const svc2 = (await owner.storeApi(storeId, 'POST', '/dining/services', { tableId: t2.id, partySize: 2 }, 201)).body.service;

    // Add lines & send to kitchen
    const l1 = (await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/lines`, {
      productId: dishA.id, submissionId: randomUUID(), quantity: 2, station: 'kitchen', courseName: 'main',
    }, 201)).body.line;
    const l2 = (await owner.storeApi(storeId, 'POST', `/dining/services/${svc2.id}/lines`, {
      productId: dishB.id, submissionId: randomUUID(), quantity: 1, station: 'kitchen', courseName: 'main',
    }, 201)).body.line;
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/send`, {}, 200);
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc2.id}/send`, {}, 200);

    // Prepare dishA so we can exercise REMEDY (cancel + waste none)
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/lines/${l1.id}/status`, { state: 'preparing' }, 200);
    const l3 = (await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/lines`, {
      productId: dishA.id, submissionId: randomUUID(), quantity: 2, station: 'kitchen',
    }, 201)).body.line;
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/send`, {}, 200);
    for (const s of ['preparing', 'ready', 'served']) {
      await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/lines/${l3.id}/status`, { state: s }, 200);
    }

    // Move B2 -> VIP V1 & Merge svc1 into svc2 (now on V1)
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc2.id}/move`, { tableId: t3.id }, 200);
    for (const s of ['preparing', 'ready', 'served']) {
      await owner.storeApi(storeId, 'POST', `/dining/services/${svc2.id}/lines/${l2.id}/status`, { state: s }, 200);
    }
    const curSvc1 = (await owner.storeApi(storeId, 'GET', '/dining', undefined, 200)).body.services.find((x) => x.id === svc1Id);
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/lines/${l1.id}/remedy`, {
      action: 'cancel', version: curSvc1.version, reason: 'Khách đổi món trước khi ra', wasteMode: 'none',
    }, 201);
    const svcsBeforeMerge = (await owner.storeApi(storeId, 'GET', '/dining', undefined, 200)).body.services;
    const mergeSrc = svcsBeforeMerge.find((x) => x.id === svc1Id);
    const mergeTgt = svcsBeforeMerge.find((x) => x.id === svc2.id);
    await owner.storeApi(storeId, 'POST', `/dining/services/${svc1Id}/merge`, {
      targetServiceId: svc2.id, sourceVersion: mergeSrc.version, targetVersion: mergeTgt.version,
    }, 200);

    // Proforma + Split bill (pay l3 first, then l2) + Paid Refund on l3
    const proforma = (await owner.storeApi(storeId, 'GET', `/dining/services/${svc2.id}/proforma`, undefined, 200)).body.proforma;
    assert.equal(proforma.fiscal, false);
    assert.equal(proforma.totalVnd, '440000');

    const svc2AfterMerge = (await owner.storeApi(storeId, 'GET', '/dining', undefined, 200)).body.services.find((x) => x.id === svc2.id);
    await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, diningServiceId: svc2.id,
      diningAllocation: { version: svc2AfterMerge.version, lines: [{ id: l3.id, quantity: 2 }] },
      tenders: [{ method: 'cash', amountReceivedVnd: 140000 }],
      items: [{ productId: dishA.id, quantity: 2 }],
    }, 201);

    const svc2Mid = (await owner.storeApi(storeId, 'GET', '/dining', undefined, 200)).body.services.find((x) => x.id === svc2.id);
    await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, diningServiceId: svc2.id,
      diningAllocation: { version: svc2Mid.version, lines: [{ id: l2.id, quantity: 1 }] },
      tenders: [{ method: 'bank_transfer', amountReceivedVnd: 300000 }],
      items: [{ productId: dishB.id, quantity: 1 }],
    }, 201);

    // Refund 1 paid dishA post-settlement
    const refundPaid = await owner.storeApi(storeId, 'POST', `/dining/services/${svc2.id}/lines/${l3.id}/refund-paid`, {
      quantity: 1, reason: 'Món nguội hoàn tiền khách', method: 'cash',
    }, 200);
    assert.equal(refundPaid.body.refundVnd, '70000');
  });

  await t.test('4. Mô hình Khách sạn: phòng, giá giờ/đêm, đặt phòng + cọc, chặn trùng, check-in/lưu trú, folio, đổi phòng, checkout, buồng phòng, chốt ngày', async () => {
    const { owner, storeId } = await setupModelStore(app, origin, {
      model: 'hotel', storeName: 'Khách sạn Biển Sáng',
    });
    const staffEmail = `hk-${randomUUID().slice(0, 6)}@example.com`;
    const staffPass = 'Housekeeping-12345!';
    const hkMember = (await owner.storeApi(storeId, 'POST', '/staff/direct-create', {
      email: staffEmail, role: 'cashier', displayName: 'Buồng phòng Hoa', password: staffPass,
    }, 201)).body.member;

    const today = (await owner.storeApi(storeId, 'GET', '/lodging', undefined, 200)).body.today;
    const plusDays = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

    const r1 = (await owner.storeApi(storeId, 'POST', '/lodging/rooms', { code: '101', type: 'Deluxe', capacity: 2, nightlyVnd: 500000 }, 201)).body.room;
    const r2 = (await owner.storeApi(storeId, 'POST', '/lodging/rooms', { code: '102', type: 'VIP', capacity: 4, nightlyVnd: 800000 }, 201)).body.room;
    await owner.storeApi(storeId, 'PUT', `/lodging/rooms/${r1.id}/hourly-rates`, { hourlyBaseVnd: 200000, hourlyExtraVnd: 80000, hourlyBaseHours: 2 }, 200);

    const resv1 = (await owner.storeApi(storeId, 'POST', '/lodging/reservations', {
      roomId: r1.id, arrival: today, departure: plusDays(2), guestName: 'Nguyễn Văn Khánh', guestCount: 2, submissionId: randomUUID(),
    }, 201)).body.reservation;

    // Overlap blocked 409
    await owner.storeApi(storeId, 'POST', '/lodging/reservations', {
      roomId: r1.id, arrival: today, departure: plusDays(1), guestName: 'Khách Trùng', guestCount: 1, submissionId: randomUUID(),
    }, 409);

    // Deposit + Check-in + Guest registration + Residence report
    await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/deposit`, {
      amountVnd: '300000', method: 'bank_transfer', description: 'Đặt cọc 2 đêm',
    }, 201);
    const inHouse = (await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/status`, {
      status: 'in_house', version: resv1.version + 1,
    }, 200)).body.reservation;
    await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/guests`, {
      fullName: 'Nguyễn Văn Khánh', idNumber: '079090001234', nationality: 'VN', isPrimary: true,
    }, 201);
    const resReport = await owner.storeApi(storeId, 'GET', '/lodging/residence-report', undefined, 200);
    assert.equal(resReport.body.entries.length, 1);

    // Add minibar service to folio + Move room 101 -> 102
    await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/folio/entries`, {
      submissionId: randomUUID(), kind: 'service', amountVnd: '120000', description: 'Minibar nước ngọt',
    }, 201);
    const moved = await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/move-room`, {
      roomId: r2.id, version: inHouse.version, submissionId: randomUUID(), reason: 'Nâng hạng phòng yên tĩnh',
    }, 201);

    // Preview checkout & settle full due
    const folioBefore = (await owner.storeApi(storeId, 'GET', `/lodging/reservations/${resv1.id}/folio`, undefined, 200)).body;
    const due = BigInt(folioBefore.checkoutPreview.due);
    assert.ok(due > 0n);
    await owner.storeApi(storeId, 'POST', `/lodging/reservations/${resv1.id}/folio/checkout`, {
      submissionId: randomUUID(), amountVnd: due.toString(), method: 'cash',
    }, 200);

    // Housekeeping: both r1 (from move-out) & r2 (from checkout) have dirty jobs -> assign -> finish -> accept
    const hk = (await owner.storeApi(storeId, 'GET', '/lodging/housekeeping', undefined, 200)).body;
    assert.ok(hk.jobs.length >= 2);
    for (const job of hk.jobs) {
      const a = (await owner.storeApi(storeId, 'POST', `/lodging/housekeeping/jobs/${job.id}`, {
        action: 'assign', assigneeId: hkMember.user_id, version: job.version,
      }, 200)).body.job;
      const f = (await owner.storeApi(storeId, 'POST', `/lodging/housekeeping/jobs/${job.id}`, {
        action: 'finish', version: a.version,
      }, 200)).body.job;
      await owner.storeApi(storeId, 'POST', `/lodging/housekeeping/jobs/${job.id}`, {
        action: 'accept', version: f.version,
      }, 200);
    }

    // Night close on yesterday (must succeed, and replaying returns replayed; closing today is blocked 409)
    const yesterday = plusDays(-1);
    await owner.storeApi(storeId, 'POST', '/lodging/folio/night-close', { day: yesterday }, 201);
    await owner.storeApi(storeId, 'POST', '/lodging/folio/night-close', { day: today }, 409);
  });

  await t.test('5. Mô hình Thời trang: biến thể, 2 kho, khuyến mãi, giữ/sửa đồ reserved, bán POS, đổi size & trả hàng (chặn hoàn lố)', async () => {
    const { owner, storeId, warehouseId: wh1 } = await setupModelStore(app, origin, {
      model: 'fashion', storeName: 'Slink Fashion Boutique',
    });
    const wh2 = (await owner.storeApi(storeId, 'POST', '/warehouses', { code: 'CN2', name: 'Cửa hàng 2' }, 201)).body.warehouse.id;

    const varRes = (await owner.storeApi(storeId, 'POST', '/products/variants', {
      name: 'Áo sơ mi Linen',
      category: 'Áo nam',
      unit: 'cái',
      warehouseId: wh1,
      variants: [
        { sku: 'SM-M-TR', attributes: [{ name: 'Size', value: 'M' }, { name: 'Màu', value: 'Trắng' }], salePriceVnd: 350000, costVnd: 180000, inventoryTracked: true, openingQuantity: '5' },
        { sku: 'SM-L-TR', attributes: [{ name: 'Size', value: 'L' }, { name: 'Màu', value: 'Trắng' }], salePriceVnd: 350000, costVnd: 180000, inventoryTracked: true, openingQuantity: '5' },
      ],
    }, 201)).body;
    const sizeM = varRes.products.find((v) => v.sku === 'SM-M-TR');
    const sizeL = varRes.products.find((v) => v.sku === 'SM-L-TR');
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId: wh2, supplierName: 'Xưởng May', items: [{ productId: sizeL.id, quantity: 3, unitCostVnd: 180000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);

    // Promo voucher SALE50
    await owner.storeApi(storeId, 'POST', '/promotions', {
      code: 'SALE50', name: 'Giảm 50k đơn từ 300k', discountType: 'fixed', discountVnd: 50000, minimumSubtotalVnd: 300000,
    }, 201);

    // Hold 4 units of size M (on_hand = 5 -> available = 1) -> trying to sell 2 fails 409, selling 1 passes
    const cust = (await owner.storeApi(storeId, 'POST', '/customers', { name: 'Chị Thảo', phone: '0933112233' }, 201)).body.customer;
    const hold = (await owner.storeApi(storeId, 'POST', '/ops/holds', {
      warehouseId: wh1, customerId: cust.id, productId: sizeM.id, quantity: 4, holdKind: 'alteration', depositVnd: '100000', notes: 'Sửa tay áo',
    }, 201)).body.hold;
    await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId: wh1, tenders: [{ method: 'cash', amountReceivedVnd: 700000 }],
      items: [{ productId: sizeM.id, quantity: 2 }],
    }, 409);
    await owner.storeApi(storeId, 'POST', `/ops/holds/${hold.id}/status`, { status: 'completed' }, 200);

    // Sell 2 x sizeM with promo SALE50 -> subtotal 700k - 50k = 650k
    const sale = (await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId: wh1, customerId: cust.id, promotionCode: 'SALE50',
      tenders: [{ method: 'cash', amountReceivedVnd: 650000 }],
      items: [{ productId: sizeM.id, quantity: 2 }],
    }, 201)).body.order;
    assert.equal(sale.totalVnd, '650000');

    // Exchange 1 sizeM -> 1 sizeL + Return remaining 1 sizeM; over-return must fail 409
    const fashionSaleDetail = (await owner.storeApi(storeId, 'GET', `/orders/${sale.id}`, undefined, 200)).body;
    const lineId = fashionSaleDetail.order.items[0].id;
    await owner.storeApi(storeId, 'POST', `/orders/${sale.id}/exchange`, {
      reason: 'Đổi sang size L cho vừa vai', restockPolicy: 'restock', restockWarehouseId: wh1, replacementWarehouseId: wh1,
      returnItems: [{ orderLineId: lineId, quantity: 1 }],
      replacementItems: [{ productId: sizeL.id, quantity: 1 }],
      tenders: [],
    }, 201);
    await owner.storeApi(storeId, 'POST', `/orders/${sale.id}/returns`, {
      items: [{ orderLineId: lineId, quantity: 1 }], reason: 'Trả 1 cái còn lại', restockPolicy: 'restock', restockWarehouseId: wh1, refundMethod: 'cash',
    }, 201);
    await owner.storeApi(storeId, 'POST', `/orders/${sale.id}/returns`, {
      items: [{ orderLineId: lineId, quantity: 1 }], reason: 'Thử trả lố', restockPolicy: 'restock', restockWarehouseId: wh1, refundMethod: 'cash',
    }, 409);
  });

  await t.test('6. Mô hình Bán sỉ B2B: khách sỉ, giá bậc thang, báo giá/sửa phiên bản, chuyển đơn, ứng trước, giao từng phần, trả hàng & hủy phần còn lại', async () => {
    const { owner, storeId, warehouseId } = await setupModelStore(app, origin, {
      model: 'wholesale', storeName: 'Tổng Đại Lý Sỉ Miền Nam',
    });

    const buyer = (await owner.storeApi(storeId, 'POST', '/customers', {
      name: 'Đại lý Minh Tâm', customerType: 'agency', phone: '0977665544',
    }, 201)).body.customer;
    const item = (await owner.storeApi(storeId, 'POST', '/products', {
      sku: 'WS-BOX-01', name: 'Nước tăng lực thùng 24', category: 'Đồ uống', unit: 'thùng', salePriceVnd: 220000, costVnd: 160000, inventoryTracked: true,
    }, 200)).body.product;
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId, supplierName: 'Nhà máy', items: [{ productId: item.id, quantity: 200, unitCostVnd: 160000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);

    await owner.storeApi(storeId, 'PUT', `/wholesale/pricing/${item.id}`, {
      customerType: 'agency',
      version: 0,
      rule: {
        minimum: 10,
        multiple: 5,
        tiers: [{ from: 10, unitVnd: 200000 }, { from: 50, unitVnd: 185000 }],
      },
    }, 200);

    const validUntil = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const quoteV1 = (await owner.storeApi(storeId, 'POST', '/wholesale/quotes', {
      customerId: buyer.id, warehouseId, reference: 'BG-S1-001', validUntil, paymentTermsDays: 15, submissionId: randomUUID(),
      items: [{ productId: item.id, quantity: 20, unitVnd: 200000, expectedPolicyVersion: 1 }],
    }, 201)).body.quote;

    // Revise quote to 50 boxes @ 185,000 VND
    const quoteV2 = (await owner.storeApi(storeId, 'POST', '/wholesale/quotes', {
      customerId: buyer.id, warehouseId, reference: 'BG-S1-002', validUntil, paymentTermsDays: 15, submissionId: randomUUID(),
      previousQuoteId: quoteV1.id,
      items: [{ productId: item.id, quantity: 50, unitVnd: 185000, expectedPolicyVersion: 1 }],
    }, 201)).body.quote;

    const wsOrder = (await owner.storeApi(storeId, 'POST', `/wholesale/quotes/${quoteV2.id}/convert`, {}, 201)).body.order;
    const adv = (await owner.storeApi(storeId, 'POST', '/wholesale/advances', {
      customerId: buyer.id, quoteId: quoteV2.id, submissionId: randomUUID(), amountVnd: '2000000', method: 'bank_transfer', note: 'Đặt cọc đơn sỉ',
    }, 201)).body.advance;

    // Partial delivery: 30 boxes (total 5,550,000 VND) via /sales
    const deliv1 = (await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, customerId: buyer.id,
      tenders: [],
      wholesaleShipment: { orderId: wsOrder.id, reference: 'XK-001' },
      items: [{ productId: item.id, quantity: 30 }],
    }, 201)).body.order;
    assert.equal(deliv1.totalVnd, '5550000');

    // Apply advance 2,000,000 -> due 3,550,000; then return 5 boxes; then cancel remainder (20 boxes)
    const applied = await owner.storeApi(storeId, 'POST', `/wholesale/advances/${adv.id}/apply`, {
      saleOrderId: deliv1.id, submissionId: randomUUID(), amountVnd: '2000000',
    }, 201);
    assert.equal(applied.body.remainingAdvanceVnd, '0');

    const wsState = (await owner.storeApi(storeId, 'GET', '/wholesale', undefined, 200)).body;
    const deliveryId = wsState.quotes.find((q) => q.order_id === wsOrder.id).deliveries[0].id;
    await owner.storeApi(storeId, 'POST', `/wholesale/orders/${wsOrder.id}/return`, {
      deliveryId, submissionId: randomUUID(), reason: 'Móp vỏ 5 thùng khi vận chuyển',
      items: [{ productId: item.id, quantity: 5 }],
    }, 201);

    await owner.storeApi(storeId, 'POST', `/wholesale/orders/${wsOrder.id}/cancel-remainder`, {
      reason: 'Khách đổi lịch phần còn lại',
    }, 200);

    const stockAfter = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${warehouseId}`, undefined, 200)).body.products[0];
    assert.equal(Number(stockAfter.on_hand), 175, '200 - 30 delivered + 5 returned = 175');
    assert.equal(Number(stockAfter.reserved), 0, 'Remainder reservation released cleanly');
  });

  await t.test('7. Mô hình Kho vận: 2 kho, PO nhận từng phần, lô/HSD, serial/IMEI, chuyển kho, kiểm kho hàng loạt & trả NCC', async () => {
    const { owner, storeId, warehouseId: whMain } = await setupModelStore(app, origin, {
      model: 'warehouse', storeName: 'Tổng kho Phân Phối Slink',
    });
    const whSub = (await owner.storeApi(storeId, 'POST', '/warehouses', { code: 'KV-2', name: 'Kho Miền Trung' }, 201)).body.warehouse.id;
    const sup = (await owner.storeApi(storeId, 'POST', '/suppliers', { name: 'NCC Thiết Bị Gốc', phone: '02838889999' }, 201)).body.supplier;

    const batchProd = (await owner.storeApi(storeId, 'POST', '/products', {
      sku: 'KV-LOT', name: 'Hộp mực in lô', category: 'Vật tư', unit: 'hộp', salePriceVnd: 250000, costVnd: 150000, inventoryTracked: true, batchTracked: true,
    }, 200)).body.product;
    const serialProd = (await owner.storeApi(storeId, 'POST', '/products', {
      sku: 'KV-SER', name: 'Máy quét mã vạch Pro', category: 'Thiết bị', unit: 'cái', salePriceVnd: 1500000, costVnd: 1000000, inventoryTracked: true, serialTracked: true,
    }, 200)).body.product;

    // PO -> Place -> Partial Receive -> Pay supplier
    const po = (await owner.storeApi(storeId, 'POST', '/purchase-orders', {
      supplierId: sup.id, warehouseId: whMain, items: [{ productId: batchProd.id, quantity: 10, unitCostVnd: 150000 }],
    }, 201)).body.purchaseOrder;
    await owner.storeApi(storeId, 'POST', `/purchase-orders/${po.id}/place`, {}, 200);
    const poDetail = (await owner.storeApi(storeId, 'GET', '/finance', undefined, 200)).body.purchaseOrders.find((p) => p.id === po.id);
    const poLineId = poDetail.lines[0].id;
    await owner.storeApi(storeId, 'POST', `/purchase-orders/${po.id}/receipts`, {
      items: [{ purchaseOrderLineId: poLineId, quantity: 6 }], amountPaidVnd: 400000, method: 'bank_transfer',
    }, 201);

    // Add explicit batch + serials
    await owner.storeApi(storeId, 'POST', `/products/${batchProd.id}/batches`, {
      warehouseId: whMain, batchCode: 'LO-2026-A', expiryDate: new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10), quantity: '4',
    }, 200);
    await owner.storeApi(storeId, 'POST', `/products/${serialProd.id}/serials`, {
      warehouseId: whMain, codes: ['SCAN-001', 'SCAN-002'],
    }, 201);

    // Warehouse Transfer batchProd (3 units whMain -> whSub) & Serial Transfer (SCAN-001 -> whSub)
    const tr = (await owner.storeApi(storeId, 'POST', '/warehouse-transfers', {
      sourceWarehouseId: whMain, destinationWarehouseId: whSub, items: [{ productId: batchProd.id, quantity: 3 }],
    }, 201)).body.transfer;
    await owner.storeApi(storeId, 'POST', `/warehouse-transfers/${tr.id}/dispatch`, {}, 200);
    const trDetail = (await owner.storeApi(storeId, 'GET', '/warehouse-transfers', undefined, 200)).body.transfers.find((x) => x.id === tr.id);
    const lots = async wh => (await owner.storeApi(storeId, 'GET',
      `/batches?warehouseId=${wh}&productId=${batchProd.id}`, undefined, 200)).body;
    assert.equal(Number((await lots(whMain)).unassigned[0].quantity), 6);
    for (const quantity of [1, 2]) {
      await owner.storeApi(storeId, 'POST', `/warehouse-transfers/${tr.id}/receipts`, {
        items: [{ transferLineId: trDetail.lines[0].id, quantity }],
      }, 200);
    }
    const destination = await lots(whSub);
    assert.equal(destination.batches[0].batch_code, 'LO-2026-A');
    assert.equal(Number(destination.batches[0].quantity), 3);
    assert.equal(destination.unassigned.length, 0);
    assert.equal(Number((await lots(whMain)).batches[0].quantity), 1);
    await owner.storeApi(storeId, 'POST', '/serials/transfer', {
      productId: serialProd.id, sourceWarehouseId: whMain, destinationWarehouseId: whSub, codes: ['SCAN-001'],
    }, 201);

    // Bulk count adjustment (from 7 -> 6 loss 1) & Supplier return (1 unit to sup)
    const beforeBulk = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${whMain}`, undefined, 200)).body.products.find((p) => p.id === batchProd.id);
    await owner.storeApi(storeId, 'POST', '/stock-adjustments/bulk', {
      warehouseId: whMain, reason: 'Kiểm kho định kỳ',
      items: [{ productId: batchProd.id, count: 6, expectedInventoryVersion: beforeBulk.inventory_version, sourceLine: 2 }],
    }, 200);
    await owner.storeApi(storeId, 'POST', '/supplier-returns', {
      supplierId: sup.id, warehouseId: whMain, reason: 'Lỗi bao bì 1 hộp',
      items: [{ productId: batchProd.id, quantity: 1, unitCostVnd: 150000 }], refundReceivedVnd: 0,
    }, 201);

    const whMainProds = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${whMain}`, undefined, 200)).body.products;
    const whSubProds = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${whSub}`, undefined, 200)).body.products;
    assert.equal(Number(whMainProds.find((p) => p.id === batchProd.id).on_hand), 5);
    assert.equal(Number(whSubProds.find((p) => p.id === batchProd.id).on_hand), 3);
    assert.equal(Number(whMainProds.find((p) => p.id === serialProd.id).on_hand), 1);
    assert.equal(Number(whSubProds.find((p) => p.id === serialProd.id).on_hand), 1);
    const assignPath = `/products/${batchProd.id}/batch-operations`;
    const assignment = { mode: 'assign', warehouseId: whMain, batchCode: 'OLD-STOCK', quantity: '4' };
    const assignHeaders = { 'idempotency-key': randomUUID() };
    assert.equal(Number((await lots(whMain)).unassigned[0].quantity), 4);
    await owner.storeApi(storeId, 'POST', assignPath, { ...assignment, quantity: '4.001' }, 409);
    await owner.storeApi(storeId, 'POST', assignPath, assignment, 200, assignHeaders);
    await owner.storeApi(storeId, 'POST', assignPath, assignment, 200, assignHeaders);
    const assigned = await lots(whMain);
    assert.equal(assigned.unassigned.length, 0);
    assert.equal(assigned.batches.reduce((sum, b) => sum + Number(b.quantity), 0), 5);
    const counted = (await owner.storeApi(storeId, 'GET', `/products?warehouseId=${whMain}`, undefined, 200)).body;
    assert.equal(Number(counted.products.find(p => p.id === batchProd.id).on_hand), 5);
    const checkedLot = assigned.batches.find(b => b.batch_code === 'OLD-STOCK');
    const count = { productId: batchProd.id, warehouseId: whMain, countedBatchId: checkedLot.id,
      count: '2', reason: 'Kiểm tra lô bị thiếu', expectedInventoryVersion: Number(checkedLot.inventory_version) };
    const countHeaders = { 'idempotency-key': randomUUID() };
    await owner.storeApi(storeId, 'POST', '/stock-adjustments', count, 400);
    await owner.storeApi(storeId, 'POST', '/stock-adjustments/batch', count, 201, countHeaders);
    await owner.storeApi(storeId, 'POST', '/stock-adjustments/batch', count, 201, countHeaders);
    await owner.storeApi(storeId, 'POST', '/stock-adjustments/batch', count, 409);
    const adjusted = await lots(whMain);
    assert.equal(Number(adjusted.batches.find(b => b.id === checkedLot.id).quantity), 2);
    assert.equal(Number(adjusted.batches.find(b => b.id !== checkedLot.id).quantity), 1);
    assert.equal(adjusted.unassigned.length, 0);
    await owner.storeApi(storeId, 'POST', '/stock-adjustments/batch', {
      ...count, count: '4', expectedInventoryVersion: Number(adjusted.batches[0].inventory_version),
    }, 201);
    assert.equal(Number((await lots(whMain)).batches.find(b => b.id === checkedLot.id).quantity), 4);
  });

  await t.test('8. Mô hình Bán lẻ tổng hợp & Bất biến bảo vệ dữ liệu: idempotency, âm kho, công nợ, quỹ, chốt ca, kỳ kế toán, TT152, offline sync', async () => {
    const { owner, storeId, warehouseId } = await setupModelStore(app, origin, {
      model: 'general', storeName: 'Siêu thị Mini Tổng Hợp',
    });
    const item = (await owner.storeApi(storeId, 'POST', '/products', {
      sku: 'GEN-01', name: 'Dầu ăn 1L', category: 'Nhu yếu phẩm', unit: 'chai', salePriceVnd: 60000, costVnd: 45000, inventoryTracked: true,
    }, 200)).body.product;
    await owner.storeApi(storeId, 'POST', '/purchases', {
      warehouseId, supplierName: 'NCC Dầu', items: [{ productId: item.id, quantity: 5, unitCostVnd: 45000 }],
      amountPaidVnd: 0, method: 'bank_transfer',
    }, 201);

    // Oversell blocked 409
    await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, tenders: [{ method: 'cash', amountReceivedVnd: 600000 }],
      items: [{ productId: item.id, quantity: 10 }],
    }, 409);

    // Idempotent sale replay must NOT double deduct stock
    const idemKey = randomUUID();
    const saleBody = { warehouseId, tenders: [{ method: 'cash', amountReceivedVnd: 120000 }], items: [{ productId: item.id, quantity: 2 }] };
    const s1 = await owner.storeApi(storeId, 'POST', '/sales', saleBody, 201, { 'idempotency-key': idemKey });
    const s2 = await owner.storeApi(storeId, 'POST', '/sales', saleBody, 201, { 'idempotency-key': idemKey });
    assert.equal(s1.body.order.id, s2.body.order.id);
    assert.equal(s2.headers['idempotent-replayed'], 'true');

    // Credit sale + partial customer payment
    const cust = (await owner.storeApi(storeId, 'POST', '/customers', { name: 'Chị Loan', phone: '0911223344' }, 201)).body.customer;
    await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId, customerId: cust.id, allowPartialPayment: true,
      tenders: [{ method: 'cash', amountReceivedVnd: 20000 }],
      items: [{ productId: item.id, quantity: 1 }],
    }, 201);
    await owner.storeApi(storeId, 'POST', `/customers/${cust.id}/payments`, {
      amountVnd: 40000, method: 'bank_transfer', note: 'Thu nốt nợ',
    }, 201);

    // Offline queued sale sync
    const liveReg = (await owner.storeApi(storeId, 'GET', '/cash-register', undefined, 200)).body.session;
    const offlineSale = await owner.storeApi(storeId, 'POST', '/sales', {
      warehouseId,
      tenders: [{ method: 'cash', amountReceivedVnd: 60000 }],
      items: [{ productId: item.id, quantity: 1, expectedUnitPriceVnd: '60000' }],
      totalVnd: '60000',
      offline: {
        deviceId: randomUUID(),
        occurredAt: new Date().toISOString(),
        cashSessionId: liveReg.id,
        expectedCashVnd: liveReg.expectedCashVnd,
      },
    }, 201);
    assert.equal(offlineSale.body.order.totalVnd, '60000');

    // Cash transfer + void manual voucher + close register
    await owner.storeApi(storeId, 'POST', '/cash-transfers', {
      fromFund: 'cash', toFund: 'bank', amountVnd: 100000, bankMethod: 'bank_transfer', note: 'Nộp tiền ngân hàng',
    }, 201);
    const manualCm = (await owner.storeApi(storeId, 'POST', '/cash-movements', {
      direction: 'out', category: 'Chi mua văn phòng phẩm', amountVnd: 50000, method: 'cash', note: 'Nhập nhầm thử hủy',
    }, 201)).body.movement;
    await owner.storeApi(storeId, 'POST', `/cash-movements/${manualCm.movementId}/void`, { reason: 'Nhập sai số tiền' }, 201);

    const reg = (await owner.storeApi(storeId, 'GET', '/cash-register', undefined, 200)).body.session;
    const closed = await owner.storeApi(storeId, 'POST', `/cash-register/${reg.id}/close`, {
      countedCashVnd: reg.expectedCashVnd, note: 'Khớp két cuối ngày',
    }, 201);
    assert.equal(closed.body.session.varianceVnd, '0');

    // Period lock & reopen + TT152 Excel export valid PK zip
    await owner.storeApi(storeId, 'POST', '/ops/finance/periods/lock', { periodMonth: '2026-12', locked: true }, 200);
    await owner.storeApi(storeId, 'POST', '/ops/finance/periods/lock', { periodMonth: '2026-12', locked: false, reason: 'Kiểm toán điều chỉnh' }, 200);
    const xlsx = await owner.storeApi(storeId, 'GET', '/exports/accounting-tt152.xlsx', undefined, 200);
    assert.equal(xlsx.rawPayload.slice(0, 2).toString('utf8'), 'PK', 'TT152 export must be a valid .xlsx zip binary');
  });
});
