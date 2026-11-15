'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const Fastify = require('fastify');
const { registerAoLinksRoutes } = require('../src/http/register');
const { dispatch } = require('../src/core/engine');

const storeId = 'c65c2ea6-81db-4c65-9ab3-53f774bf6b31';
const userId = '8be51a88-4726-462c-a7bb-1f40e0f6a812';

function setup({ role = 'owner', authenticated = true, csrfValid = true, failRunLog = false } = {}) {
  const app = Fastify({ logger: false });
  const inserted = [];
  const logged = [];
  const dependencies = {
    pool: {},
    env: {},
    authenticateSession: async () => {
      if (!authenticated) {
        const error = new Error('Vui lòng đăng nhập.');
        error.statusCode = 401;
        error.code = 'unauthorized';
        throw error;
      }
      return { userId };
    },
    verifyCsrf: () => {
      if (!csrfValid) {
        const error = new Error('CSRF không hợp lệ.');
        error.statusCode = 403;
        error.code = 'csrf_rejected';
        throw error;
      }
    },
    dispatchMessage: async (message) => {
      assert.equal(message.version, 1);
      assert.ok(message.id);
      assert.ok(message.kind);
      assert.ok(message.name);
      return dispatch(message);
    },
    runWithStore: async (_pool, actorId, requestedStoreId, operation) => {
      assert.equal(actorId, userId);
      assert.equal(requestedStoreId, storeId);
      return operation({
        query: async (sql, params) => {
          inserted.push({ sql, params });
          return {
            rowCount: 1,
            rows: [
              {
                id: 'run-synthetic-1',
                store_id: storeId,
                actor_user_id: userId,
                workflow_id: 'debt-warning',
                workflow_name: 'Debt warning',
                event_type: 'customer.balance_changed',
                mode: 'dry_run',
                status: 'matched',
                result: { mode: 'dry_run' },
                created_at: new Date().toISOString(),
              },
            ],
          };
        },
      }, { role });
    },
    recordRunLog: async (record) => {
      if (failRunLog) throw new Error('test log unavailable');
      logged.push(record);
    },
  };
  registerAoLinksRoutes(app, dependencies);
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({ error: { code: error.code || 'internal_error', message: error.message } });
  });
  return { app, inserted, logged };
}

const payload = {
  workflow: {
    id: 'debt-warning',
    name: 'Debt warning',
    trigger: { type: 'customer.balance_changed' },
    conditions: [{ path: 'data.balanceVnd', operator: 'greater_than', value: 50000 }],
    actions: [{ id: 'draft-message', type: 'message.preview', config: { body: 'private config' } }],
  },
  event: { type: 'customer.balance_changed', data: { balanceVnd: 60000, customerName: 'Synthetic customer' } },
};

test('dry-run endpoint enforces CSRF, store scope, role, and persists only redacted metadata', async (t) => {
  const { app, inserted, logged } = setup();
  t.after(() => app.close());
  const response = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/dry-runs`,
    payload,
  });

  assert.equal(response.statusCode, 201, response.body);
  assert.equal(response.json().status, 'matched');
  assert.equal(response.json().sideEffects, false);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].params[1], storeId);
  assert.equal(inserted[0].params[2], userId);
  assert.equal(inserted[0].params[5], 'customer.balance_changed');
  assert.equal(inserted[0].params[6], 'matched');
  assert.equal(JSON.stringify(inserted[0].params).includes('Synthetic customer'), false);
  assert.equal(JSON.stringify(inserted[0].params).includes('private config'), false);
  assert.deepEqual(logged.map(({ workflowId, status }) => ({ workflowId, status })), [
    { workflowId: 'debt-warning', status: 'matched' },
  ]);
  assert.equal(JSON.stringify(logged).includes('Synthetic customer'), false);
});

test('dry-run endpoint denies unauthenticated, invalid-CSRF, and cashier requests', async (t) => {
  const unauthenticated = setup({ authenticated: false });
  const invalidCsrf = setup({ csrfValid: false });
  const cashier = setup({ role: 'cashier' });
  t.after(async () => Promise.all([unauthenticated.app.close(), invalidCsrf.app.close(), cashier.app.close()]));

  const send = (app) => app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/dry-runs`,
    payload,
  });
  assert.equal((await send(unauthenticated.app)).statusCode, 401);
  assert.equal((await send(invalidCsrf.app)).statusCode, 403);
  assert.equal((await send(cashier.app)).statusCode, 403);
  assert.equal(cashier.inserted.length, 0);
});

test('invalid workflow input creates no run record', async (t) => {
  const { app, inserted } = setup();
  t.after(() => app.close());
  const response = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/dry-runs`,
    payload: { workflow: {}, event: {} },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'workflow_validation_error');
  assert.equal(inserted.length, 0);
});

test('required activity-log failure fails the request instead of reporting success', async (t) => {
  const { app } = setup({ failRunLog: true });
  t.after(() => app.close());
  const response = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/dry-runs`,
    payload,
  });
  assert.equal(response.statusCode, 500);
  assert.equal(response.json().error.code, 'internal_error');
});

test('GET /devices returns engine health, connected devices with tags, and recent runs', async (t) => {
  const { app } = setup({ role: 'owner' });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });

  assert.equal(response.statusCode, 200, response.body);
  const data = response.json();
  assert.equal(data.engine.status, 'ready');
  assert.ok(Array.isArray(data.devices));
  assert.ok(data.devices.length >= 1);
  const sim = data.devices.find((d) => d.id === 'sim-warehouse-01');
  assert.ok(sim, 'sim-warehouse-01 device exists');
  assert.equal(sim.protocol, 'simulator/digital-twin');
  assert.ok(typeof sim.tags === 'object' && sim.tags !== null);
  assert.ok(Array.isArray(data.runs));
  assert.equal(data.runs.length, 1);
});

test('GET /devices rejects cashier role with 403', async (t) => {
  const { app } = setup({ role: 'cashier' });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });

  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'forbidden');
});

test('POST /devices/command executes high-level commands, logs execution, and rejects cashier', async (t) => {
  const { app, logged } = setup({ role: 'manager' });
  t.after(() => app.close());

  // 1. Start Conveyor
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: {
      driverId: 'sim-warehouse-01',
      command: 'start_conveyor',
      params: { speed_rpm: 90 },
    },
  });
  assert.equal(startRes.statusCode, 200, startRes.body);
  assert.equal(startRes.json().result.status, 'running');
  assert.equal(startRes.json().result.speed_rpm, 90);
  assert.ok(startRes.json().commandId);

  // 2. Divert Package to Lane 2
  const divertRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: {
      driverId: 'sim-warehouse-01',
      command: 'divert_package',
      params: { lane: 2 },
    },
  });
  assert.equal(divertRes.statusCode, 200, divertRes.body);
  assert.equal(divertRes.json().result.diverted_to_lane, 2);
  assert.ok(divertRes.json().events.some((e) => e.event_type === 'package.diverted'));

  // 3. Simulate Weight and Tare
  const weightRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: {
      command: 'simulate_weight',
      params: { weight_grams: 1450 },
    },
  });
  assert.equal(weightRes.statusCode, 200, weightRes.body);
  assert.equal(weightRes.json().result.weight_grams, 1450);

  const tareRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: {
      command: 'tare_scale',
    },
  });
  assert.equal(tareRes.statusCode, 200, tareRes.body);
  assert.equal(tareRes.json().result.weight_grams, 0);

  // 4. Verify run logging
  assert.ok(logged.some((l) => l.workflowId === 'device.command' && l.status === 'executed'));

  // 5. Cashier role rejection
  const cashierApp = setup({ role: 'cashier' }).app;
  t.after(() => cashierApp.close());
  const cashierRes = await cashierApp.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'start_conveyor' },
  });
  assert.equal(cashierRes.statusCode, 403);
  assert.equal(cashierRes.json().error.code, 'forbidden');
});

test('POST /devices/command enforces Emergency Stop (E-Stop) safety interlock with 409', async (t) => {
  const { app } = setup({ role: 'owner' });
  t.after(() => app.close());

  // Trip E-Stop
  const tripRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'trip_estop' },
  });
  assert.equal(tripRes.statusCode, 200);
  assert.equal(tripRes.json().result.estop_active, true);

  // Mechanical commands must fail with 409 emergency_stop_active
  const failRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'start_conveyor', params: { speed_rpm: 60 } },
  });
  assert.equal(failRes.statusCode, 409, failRes.body);
  assert.equal(failRes.json().error.code, 'emergency_stop_active');

  // Reset E-Stop
  const resetRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'reset_estop' },
  });
  assert.equal(resetRes.statusCode, 200);
  assert.equal(resetRes.json().result.estop_active, false);

  // Starting conveyor now succeeds
  const resumeRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'start_conveyor', params: { speed_rpm: 60 } },
  });
  assert.equal(resumeRes.statusCode, 200);
  assert.equal(resumeRes.json().result.status, 'running');
});
