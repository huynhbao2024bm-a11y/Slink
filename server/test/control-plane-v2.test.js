'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { buildServer } = require('../index');
const { createPool, withUser } = require('../db');
const { clearPublicConfigCache } = require('../platform-config');
const { openPGliteRuntime } = require('../pglite-runtime');
const { computeTotp } = require('../security-totp');

const SUPER_EMAIL = 'super@slink.test';
const ADMIN_OTP_SECRET = '0123456789abcdef0123456789abcdef';
const ORIGIN_HDR = { origin: 'https://slink.com.vn', host: 'slink.com.vn' };

function cookieHeader(res) {
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

function csrfFrom(res) {
  const m = cookieHeader(res).match(/slink_admin_csrf=([^;]+)/) || cookieHeader(res).match(/slink_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

test('Control Plane v2: TOTP re-enroll guard, bootstrap ETag, /huong-dan, /legal/*, VietQR, Promo, Impersonation & Rollback', async (t) => {
  const native = process.env.SLINK_NATIVE_CONTROL_TEST === 'true';
  let dir;
  let runtime;
  if (native) {
    const database = process.env.SLINK_ACCEPTANCE_DATABASE;
    assert.match(database || '', /^slink_(accept_[a-f0-9]{12}|control_plane_ci)$/);
    for (const [key, role] of [['APP_DATABASE_URL', 'slink_app'], ['MIGRATION_DATABASE_URL', 'slink_migrator']]) {
      const url = new URL(process.env[key]);
      assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
      assert.equal(url.pathname, '/' + database);
      assert.equal(url.username, role);
    }
    const pool = createPool(process.env);
    const db = createPool({ ...process.env, APP_DATABASE_URL: process.env.MIGRATION_DATABASE_URL });
    runtime = { pool, db };
    t.after(() => db.end());
  } else {
    dir = mkdtempSync(path.join(os.tmpdir(), 'slink-cp2-'));
    runtime = await openPGliteRuntime({ dataDirectory: dir, migrationsDirectory: path.join(__dirname, '..', 'migrations') });
  }
  const { pool } = runtime;

  const app = await buildServer({
    pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      SLINK_SUPER_ADMIN_EMAILS: SUPER_EMAIL,
      SLINK_ADMIN_OTP_SECRET: ADMIN_OTP_SECRET,
      PUBLIC_ORIGIN: 'https://slink.com.vn',
    },
  });

  t.after(async () => {
    clearPublicConfigCache(pool);
    await app.close();
    if (!native) await pool.end();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // 1. Register owner & promote to Super Admin
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, displayName: 'Super Admin', password: 'StrongPassword123!', storeName: 'Shop Control Plane', phone: '0909123456' },
  });
  assert.equal(reg.statusCode, 201, reg.body);
  const ownerCookie = cookieHeader(reg);
  const ownerCsrf = csrfFrom(reg);
  const me = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ownerCookie } })).json();
  const storeId = me.stores[0].id;

  if (!native) await runtime.db.exec('RESET ROLE;');
  await runtime.db.query('UPDATE public.users SET email_verified_at = now() WHERE id = $1', [me.user.id]);
  await runtime.db.query("INSERT INTO public.platform_admins(user_id, role, enabled) VALUES($1, 'super', true)", [me.user.id]);

  // 2. Admin login + enable TOTP 2FA
  const adminLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, password: 'StrongPassword123!' },
  });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const adminCookie = cookieHeader(adminLogin);
  const adminCsrf = csrfFrom(adminLogin);
  const adminHeaders = { ...ORIGIN_HDR, cookie: adminCookie, 'x-csrf-token': adminCsrf };

  const setup1 = await app.inject({ method: 'POST', url: '/api/platform/session/totp/setup', headers: adminHeaders, payload: {} });
  assert.equal(setup1.statusCode, 200, setup1.body);
  const secret1 = setup1.json().secret;
  const code1 = computeTotp(secret1, Math.floor(Date.now() / 30000));

  const enable1 = await app.inject({ method: 'POST', url: '/api/platform/session/totp/enable', headers: adminHeaders, payload: { code: code1 } });
  assert.equal(enable1.statusCode, 200, enable1.body);

  // 3. Re-login without 2FA and verify TOTP re-enrollment bypass is BLOCKED (CRITICAL fix)
  const adminLogin2 = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, password: 'StrongPassword123!' },
  });
  const unverifiedHeaders = { ...ORIGIN_HDR, cookie: cookieHeader(adminLogin2), 'x-csrf-token': csrfFrom(adminLogin2) };
  const bypassAttempt = await app.inject({ method: 'POST', url: '/api/platform/session/totp/setup', headers: unverifiedHeaders, payload: {} });
  assert.equal(bypassAttempt.statusCode, 403, bypassAttempt.body);
  assert.equal(bypassAttempt.json().error.code, 'totp_reauth_required');

  if (native) {
    const grants = await pool.query(`
      SELECT current_user AS role, r.rolbypassrls AS bypass,
        (SELECT bool_or(has_table_privilege(current_user, 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
         FROM unnest(ARRAY['platform_promo_codes','platform_vietqr_orders','platform_announcements','platform_store_overrides']) t) AS table_grant,
        has_function_privilege(current_user, 'public.platform_control_plane_log(text,uuid,text,jsonb)', 'EXECUTE') AS log_grant
      FROM pg_roles r WHERE r.rolname = current_user
    `);
    assert.deepEqual(grants.rows[0], { role: 'slink_app', bypass: false, table_grant: false, log_grant: false });
    await assert.rejects(withUser(pool, me.user.id, client =>
      client.query("SELECT public.platform_control_plane_admin('promo-list')")), { code: '42501' });
  }

  // Fresh databases must grant RPC access without granting direct table access.
  const supportOwnerHeaders = { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf };
  const supportUrl = `/api/stores/${storeId}/support-tickets`;
  const createdTicket = await app.inject({ method: 'POST', url: supportUrl, headers: supportOwnerHeaders,
    payload: { category: 'technical', subject: 'Kiểm tra hỗ trợ', body: 'Cần hỗ trợ nhập kho', priority: 'normal' } });
  assert.equal(createdTicket.statusCode, 200, createdTicket.body);
  const ticketId = createdTicket.json().item.id;
  const adminTickets = await app.inject({ method: 'GET', url: '/api/platform/support-tickets', headers: adminHeaders });
  assert.equal(adminTickets.statusCode, 200, adminTickets.body);
  assert.ok(adminTickets.json().items.some(item => item.id === ticketId));
  const reply = await app.inject({ method: 'POST', url: `/api/platform/support-tickets/${ticketId}/reply`, headers: adminHeaders,
    payload: { body: 'Đã kiểm tra phiếu nhập', nextStatus: 'waiting_user' } });
  assert.equal(reply.statusCode, 200, reply.body);
  const shopTickets = await app.inject({ method: 'GET', url: supportUrl, headers: supportOwnerHeaders });
  assert.equal(shopTickets.statusCode, 200, shopTickets.body);
  assert.equal(shopTickets.json().items.find(item => item.id === ticketId).messages.length, 2);
  const closed = await app.inject({ method: 'POST', url: `/api/platform/support-tickets/${ticketId}/status`, headers: adminHeaders,
    payload: { status: 'closed' } });
  assert.equal(closed.statusCode, 200, closed.body);
  const lateReply = await app.inject({ method: 'POST', url: `${supportUrl}/${ticketId}/reply`, headers: supportOwnerHeaders, payload: { body: 'Thử gửi tiếp' } });
  assert.equal(lateReply.statusCode, 400, lateReply.body);
  const otherStore = await app.inject({ method: 'GET', url: `/api/stores/${randomUUID()}/support-tickets`, headers: supportOwnerHeaders });
  assert.equal(otherStore.statusCode, 403);
  const cost = await app.inject({ method: 'POST', url: '/api/platform/saas-finance/costs', headers: adminHeaders,
    payload: { vendor: 'Fixture hosting', category: 'hosting', cycle: 'monthly', amountVnd: 120000 } });
  assert.equal(cost.statusCode, 200, cost.body);
  const acl = await pool.query(`SELECT
    has_table_privilege(current_user, 'public.platform_support_tickets', 'SELECT,INSERT,UPDATE,DELETE') AS tickets,
    has_table_privilege(current_user, 'public.platform_infra_costs', 'SELECT,INSERT,UPDATE,DELETE') AS costs`);
  assert.deepEqual(acl.rows[0], { tickets: false, costs: false });
  for (const rpc of ['platform_admin_tickets_rpc', 'platform_admin_finance_rpc']) {
    await assert.rejects(withUser(pool, me.user.id, client => client.query(`SELECT public.${rpc}('summary', '{}'::jsonb)`)), { code: '42501' });
  }
  const finance = await app.inject({ method: 'GET', url: '/api/platform/saas-finance', headers: adminHeaders });
  assert.equal(finance.statusCode, 200, finance.body);
  for (const url of ['/api/platform/support-tickets', '/api/platform/saas-finance']) {
    const rejected = await app.inject({ method: 'GET', url, headers: unverifiedHeaders });
    assert.equal(rejected.statusCode, 403, rejected.body);
  }

  // 4. Verify public pages: /huong-dan, /legal/payment-policy, /legal/service-policy, /api/platform/bootstrap ETag
  const guideRes = await app.inject({ method: 'GET', url: '/huong-dan' });
  assert.equal(guideRes.statusCode, 200);
  assert.match(guideRes.body, /src="\/guides.js"/);
  assert.doesNotMatch(guideRes.body, /<script>/);
  const guideScript = await app.inject({ method: 'GET', url: '/guides.js' });
  assert.equal(guideScript.statusCode, 200);
  assert.match(guideScript.headers['content-type'], /javascript/);

  assert.match(guideRes.body, /Trung tâm Hướng dẫn Sử dụng Slink/);

  assert.equal((await app.inject({ method: 'GET', url: '/legal/payment-policy' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/legal/service-policy' })).statusCode, 200);

  const boot1 = await app.inject({ method: 'GET', url: '/api/platform/bootstrap' });
  assert.equal(boot1.statusCode, 200);
  const etag = boot1.headers.etag;
  assert.ok(etag);
  const boot304 = await app.inject({ method: 'GET', url: '/api/platform/bootstrap', headers: { 'if-none-match': etag } });
  assert.equal(boot304.statusCode, 304);

  // 5. Save VietQR config + Promo + 1-Click Rollback using verified admin session
  const saveVietqr = await app.inject({
    method: 'POST',
    url: '/api/platform/config/extended',
    headers: adminHeaders,
    payload: {
      key: 'vietqr',
      revision: 0,
      reason: 'Bật VietQR test',
      value: { enabled: true, bankBin: '970422', bankName: 'MB Bank', accountNo: '0123456789', accountName: 'SLINK TEST', transferPrefix: 'SLK', note: 'Test' },
    },
  });
  assert.equal(saveVietqr.statusCode, 200, saveVietqr.body);

  const savePromo = await app.inject({
    method: 'POST',
    url: '/api/platform/promos',
    headers: adminHeaders,
    payload: { code: 'TEST20', discountType: 'percent', discountValue: 20, maxUses: 10 },
  });
  assert.equal(savePromo.statusCode, 200, savePromo.body);

  // 6. Store creates VietQR order with Promo -> Admin approves 1 tap
  const qrOrder = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/vietqr-orders`,
    headers: { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { months: 1, promoCode: 'TEST20' },
  });
  assert.equal(qrOrder.statusCode, 200, qrOrder.body);
  assert.equal(qrOrder.json().order.amount_vnd, '79200'); // 99000 - 20% = 79200

  const approveQr = await app.inject({
    method: 'POST',
    url: `/api/platform/vietqr-orders/${qrOrder.json().order.id}/review`,
    headers: adminHeaders,
    payload: { status: 'approved', note: 'OK' },
  });
  assert.equal(approveQr.statusCode, 200, approveQr.body);

  const inspector = await app.inject({ method: 'GET', url: '/api/platform/ops/inspector', headers: adminHeaders });
  assert.equal(inspector.statusCode, 200, inspector.body);
  assert.ok(inspector.json().events.some(event => event.action === 'promo-upsert'));
  assert.ok(inspector.json().events.some(event => event.action === 'vietqr-review'));
  assert.equal(inspector.json().vietqr.find(row => row.id === qrOrder.json().order.id)?.status, 'approved');
  const search = await app.inject({ method: 'GET', url: '/api/platform/search?q=Control', headers: adminHeaders });
  assert.equal(search.statusCode, 200, search.body);
  assert.ok(search.json().items.some(row => row.id === storeId));
  const detail = await app.inject({ method: 'GET', url: '/api/platform/stores/' + storeId + '/detail', headers: adminHeaders });
  assert.equal(detail.statusCode, 200, detail.body);
  const badOverride = await app.inject({
    method:'POST', url:'/api/platform/stores/'+storeId+'/override', headers:adminHeaders,
    payload:{featureOverrides:{ai_voice_order:'false'}},
  });
  assert.equal(badOverride.statusCode,400);
  const invalidTarget = await app.inject({method:'POST',url:'/api/platform/announcements',headers:adminHeaders,
    payload:{title:'Invalid target',body:'Must not broadcast to everyone',targetSegment:'typo'}});
  assert.equal(invalidTarget.statusCode,400);
  const override = await app.inject({
    method: 'POST', url: '/api/platform/stores/' + storeId + '/override', headers: adminHeaders,
    payload: { tags: ['fixture'], crmNote: 'Audit control', featureOverrides: {} },
  });
  assert.equal(override.statusCode, 200, override.body);
  // These switches must change real requests, not only the settings response.
  const setOverride = async features => {
    const r = await app.inject({method:'POST',url:'/api/platform/stores/'+storeId+'/override',headers:adminHeaders,
      payload:{tags:['fixture'], crmNote:'Audit control', featureOverrides:features}});
    assert.equal(r.statusCode,200,r.body);
  };
  const saveRules = async (revision, rules) => {
    const r = await app.inject({method:'POST',url:'/api/platform/config/extended',headers:adminHeaders,
      payload:{key:'feature-flags',revision,reason:'Verify effective store policy',value:rules}});
    assert.equal(r.statusCode,200,r.body);
    return r.json().revision;
  };
  const readFlags = async () => withUser(pool,me.user.id,client=>require('../platform-config').readStoreFeatures(client,storeId));
  const flags = { ai_voice_order:{enabled:true,rolloutPercent:0},ai_invoice_scan:{enabled:true,allowedPlans:[],explicitPlans:true},
    ai_channel_order:{enabled:true,allowedStoreIds:[storeId],rolloutPercent:0},auto_tax_report:{enabled:false} };
  const rev = await saveRules(0,flags);
  assert.deepEqual(await readFlags(),{ai_voice_order:false,ai_invoice_scan:false,ai_channel_order:true,auto_tax_report:false});
  const disabled = await app.inject({method:'POST',url:'/api/stores/'+storeId+'/ai/parse-order',headers:supportOwnerHeaders,
    payload:{ transcript:'Một mặt hàng' }});
  assert.equal(disabled.statusCode,503,disabled.body);
  assert.equal(disabled.json().error.code,'ai_disabled');
  const noExcel = await app.inject({method:'GET',url:'/api/stores/'+storeId+'/exports/accounting-tt152.xlsx?from=2026-05-01&to=2026-05-02',headers:supportOwnerHeaders});
  assert.equal(noExcel.statusCode,403,noExcel.body.slice(0,100));
  assert.equal(noExcel.json().error.code,'accounting_export_disabled');
  await setOverride({ai_voice_order:true,ai_channel_order:false});
  assert.equal((await readFlags()).ai_voice_order,true);
  assert.equal((await readFlags()).ai_channel_order,false);
  const rev2 = await saveRules(rev,{...flags,ai_voice_order:{enabled:true,killSwitch:true}});
  assert.equal((await readFlags()).ai_voice_order,false);
  await setOverride({});
  await saveRules(rev2,{});
  assert.equal((await readFlags()).auto_tax_report,true);
  const newerConfig = await app.inject({
    method: 'POST', url: '/api/platform/config/extended', headers: adminHeaders,
    payload: { key: 'vietqr', revision: saveVietqr.json().revision, reason: 'Rollback fixture',
      value: { ...saveVietqr.json().value, note: 'New value' } },
  });
  assert.equal(newerConfig.statusCode, 200, newerConfig.body);
  const configLog = await app.inject({ method: 'GET', url: '/api/platform/ops/inspector', headers: adminHeaders });
  const configId = configLog.json().events.find(event => event.action === 'config' && event.reason === 'Rollback fixture').id;
  const restored = await app.inject({
    method: 'POST', url: '/api/platform/config/rollback', headers: adminHeaders, payload: { eventId: configId },
  });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().result.value.note, 'Test');

  const cap = await app.inject({
    method: 'POST', url: '/api/platform/promos', headers: adminHeaders,
    payload: { code: 'ONELEFT', discountType: 'percent', discountValue: 15, maxUses: 1 },
  });
  assert.equal(cap.statusCode, 200, cap.body);
  const create = () => app.inject({
    method: 'POST', url: '/api/stores/' + storeId + '/vietqr-orders',
    headers: { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { months: 1, promoCode: 'ONELEFT' },
  });
  const tickets = [await create(), await create()];
  tickets.forEach(ticket => assert.equal(ticket.statusCode, 200, ticket.body));
  const decisions = await Promise.all(tickets.map(ticket => app.inject({
    method: 'POST', url: '/api/platform/vietqr-orders/' + ticket.json().order.id + '/review', headers: adminHeaders,
    payload: { status: 'approved' },
  })));
  assert.deepEqual(decisions.map(response => response.statusCode).sort(), [200, 409], decisions.map(response => response.body).join(' '));
  assert.equal(decisions.find(response => response.statusCode === 409).json().error.code, 'promo_reconciliation_required');
  if (!native) await runtime.db.exec('RESET ROLE;');
  const promo = await runtime.db.query("SELECT used_count FROM public.platform_promo_codes WHERE code='ONELEFT'");
  assert.equal(promo.rows[0].used_count, 1);
  const reviewed = await runtime.db.query("SELECT status FROM public.platform_vietqr_orders WHERE promo_code='ONELEFT' ORDER BY status");
  assert.deepEqual(reviewed.rows.map(row => row.status), ['approved', 'pending']);

  if (native) {
    await runtime.db.query("ALTER TABLE public.platform_admin_events ADD CONSTRAINT test_reject_event CHECK (reason <> 'audit fixture') NOT VALID");
    try {
      const rejected = await app.inject({
        method: 'POST', url: '/api/platform/announcements', headers: adminHeaders,
        payload: { title: 'audit fixture', body: 'Synthetic announcement' },
      });
      assert.equal(rejected.statusCode, 500, rejected.body);
      const rows = await runtime.db.query("SELECT id FROM public.platform_announcements WHERE title='audit fixture'");
      assert.equal(rows.rowCount, 0);
    } finally {
      await runtime.db.query("ALTER TABLE public.platform_admin_events DROP CONSTRAINT test_reject_event");
    }
  }


  const ownerHeaders = { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf };
  const storeApi = '/api/stores/' + storeId;
  const warehouse = await app.inject({
    method: 'POST', url: storeApi + '/warehouses', headers: { ...ownerHeaders, 'idempotency-key': randomUUID() },
    payload: { code: 'BATCH-RBAC', name: 'Kho được giao' },
  });
  assert.equal(warehouse.statusCode, 201, warehouse.body);
  const assigned = warehouse.json().warehouse.id;
  const allWarehouses = (await app.inject({ method: 'GET', url: storeApi + '/warehouses', headers: ownerHeaders })).json().warehouses;
  const defaultId = allWarehouses.find(row => row.is_default).id;
  const product = await app.inject({
    method: 'POST', url: storeApi + '/products', headers: ownerHeaders,
    payload: { name: 'Hàng thử phân quyền', sku: 'BATCH-RBAC', unit: 'cái', salePriceVnd: 15000, inventoryTracked: true, batchTracked: true },
  });
  assert.equal(product.statusCode, 200, product.body);
  const batchesUrl = storeApi + '/products/' + product.json().product.id + '/batches';
  const ownerBatch = await app.inject({
    method: 'POST', url: batchesUrl, headers: { ...ownerHeaders, 'idempotency-key': randomUUID() },
    payload: { warehouseId: defaultId, batchCode: 'MAIN-FIXTURE', quantity: '0', costVnd: 5000 },
  });
  assert.equal(ownerBatch.statusCode, 200, ownerBatch.body);
  assert.equal(ownerBatch.json().batch.cost_vnd, '5000');
  const staff = { email: 'batch-staff@slink.test', password: 'Fixture passphrase 01!', displayName: 'Thủ kho kiểm thử' };
  const createdStaff = await app.inject({
    method: 'POST', url: storeApi + '/staff/direct-create', headers: ownerHeaders,
    payload: { ...staff, role: 'stockkeeper', permissions: { edit_products: true, view_cost_price: false },
      warehouseScopeMode: 'selected', warehouseIds: [assigned] },
  });
  assert.equal(createdStaff.statusCode, 201, createdStaff.body);
  const staffLogin = await app.inject({ method: 'POST', url: '/api/auth/login', headers: ORIGIN_HDR,
    payload: { email: staff.email, password: staff.password } });
  assert.equal(staffLogin.statusCode, 200, staffLogin.body);
  const staffHeaders = { ...ORIGIN_HDR, cookie: cookieHeader(staffLogin), 'x-csrf-token': csrfFrom(staffLogin) };
  const staffMe = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: staffHeaders })).json();
  assert.deepEqual(staffMe.stores[0].allowed_warehouse_ids, [assigned]);
  const received = await app.inject({ method: 'POST', url: batchesUrl, headers: { ...staffHeaders, 'idempotency-key': randomUUID() },
    payload: { batchCode: 'ASSIGNED-FIXTURE', quantity: '1' } });
  assert.equal(received.statusCode, 200, received.body);
  assert.equal(received.json().batch.cost_vnd, null);
  const allowedList = await app.inject({ method: 'GET', url: storeApi + '/batches?includeEmpty=true', headers: staffHeaders });
  assert.equal(allowedList.statusCode, 200, allowedList.body);
  assert.deepEqual(allowedList.json().batches.map(batch => [batch.warehouse_id, batch.cost_vnd]), [[assigned, null]]);
  const deniedCost = await app.inject({ method: 'POST', url: batchesUrl, headers: { ...staffHeaders, 'idempotency-key': randomUUID() },
    payload: { batchCode: 'COST-FIXTURE', quantity: '1', costVnd: 10 } });
  assert.equal(deniedCost.statusCode, 403, deniedCost.body);
  const deniedWarehouse = await app.inject({ method: 'POST', url: batchesUrl, headers: { ...staffHeaders, 'idempotency-key': randomUUID() },
    payload: { warehouseId: defaultId, batchCode: 'OTHER-WAREHOUSE', quantity: '1' } });
  assert.equal(deniedWarehouse.statusCode, 404, deniedWarehouse.body);
  const deniedDelete = await app.inject({ method: 'DELETE', url: storeApi + '/batches/' + ownerBatch.json().batch.id, headers: staffHeaders });
  assert.equal(deniedDelete.statusCode, 409, deniedDelete.body);
  const foreignLot = ownerBatch.json().batch.id;
  const deniedQuarantine = await app.inject({ method: 'POST', url: storeApi + '/ops/batches/' + foreignLot + '/quarantine',
    headers: staffHeaders, payload: { quarantined: true } });
  assert.equal(deniedQuarantine.statusCode, 404, deniedQuarantine.body);
  const deniedPick = await app.inject({ method: 'GET', headers: staffHeaders,
    url: storeApi + '/ops/batches/fefo-pick?productId=' + product.json().product.id + '&warehouseId=' + defaultId });
  assert.equal(deniedPick.statusCode, 403, deniedPick.body);
  const ownerList = await app.inject({ method: 'GET', url: storeApi + '/batches?includeEmpty=true', headers: ownerHeaders });
  assert.equal(ownerList.json().batches.length, 2);

  // 7. Read-Only Impersonation blocks store mutations
  if (!native) await runtime.db.exec('RESET ROLE;');
  await runtime.db.query("UPDATE public.platform_admins SET role='auditor' WHERE user_id=$1", [me.user.id]);
  for (const [route, expected] of [['overview',200], ['saas-finance',200], ['settings',403], ['users',403]]) {
    const read = await app.inject({ method:'GET', url:'/api/platform/' + route, headers:adminHeaders });
    assert.equal(read.statusCode,expected,route);
  }
  const rejectedWrite = await app.inject({
    method:'POST',url:'/api/platform/stores/' + storeId + '/trial',headers:adminHeaders,
    payload:{requestId:randomUUID(),reason:'Read-only role',duration:1},
  });
  assert.equal(rejectedWrite.statusCode,403);
  assert.equal(rejectedWrite.json().error.code,'read_only');
  if (!native) await runtime.db.exec('RESET ROLE;');
  await runtime.db.query("UPDATE public.platform_admins SET role='super' WHERE user_id=$1", [me.user.id]);
  await runtime.db.query('UPDATE public.sessions SET impersonate_store_id = $1 WHERE user_id = $2', [storeId, me.user.id]);
  const blockedWrite = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/vietqr-orders`,
    headers: { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { months: 1 },
  });
  assert.equal(blockedWrite.statusCode, 403, blockedWrite.body);
  assert.equal(blockedWrite.json().error.code, 'impersonation_read_only');
});
