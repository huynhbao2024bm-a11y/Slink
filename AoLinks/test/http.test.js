'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const Fastify = require('fastify');
const { PGlite } = require('@electric-sql/pglite');
const { registerAoLinksRoutes } = require('../src/http/register');
const { dispatch } = require('../src/core/engine');

const storeId = 'c65c2ea6-81db-4c65-9ab3-53f774bf6b31';
const userId = '8be51a88-4726-462c-a7bb-1f40e0f6a812';

function setup({ role = 'owner', authenticated = true, csrfValid = true, failRunLog = false, env = {} } = {}) {
  const app = Fastify({ logger: false });
  const inserted = [];
  const logged = [];
  const dependencies = {
    pool: {},
    env,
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
  assert.equal(data.engine.transport, 'napi');
  assert.ok(Array.isArray(data.devices));
  assert.ok(data.devices.length >= 1);
  const sim = data.devices.find((d) => d.id === 'sim-warehouse-01');
  assert.ok(sim, 'sim-warehouse-01 device exists');
  assert.equal(sim.protocol, 'simulator/digital-twin');
  assert.ok(typeof sim.tags === 'object' && sim.tags !== null);
  assert.ok(Array.isArray(data.runs));
  assert.equal(data.runs.length, 1);

  const daemonEnvSetup = setup({ role: 'owner', env: { AOLINKS_TRANSPORT: 'daemon' } });
  t.after(() => daemonEnvSetup.app.close());
  const daemonRes = await daemonEnvSetup.app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });
  assert.equal(daemonRes.statusCode, 200, daemonRes.body);
  assert.equal(daemonRes.json().engine.transport, 'daemon');

  const daemonUrlSetup = setup({ role: 'owner', env: { AOLINKS_DAEMON_URL: 'http://127.0.0.1:7100' } });
  t.after(() => daemonUrlSetup.app.close());
  const daemonUrlRes = await daemonUrlSetup.app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });
  assert.equal(daemonUrlRes.statusCode, 200, daemonUrlRes.body);
  assert.equal(daemonUrlRes.json().engine.transport, 'daemon');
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

test('GET /orchestrator/blueprint returns 6-shop 18-station DAG and rejects cashier', async (t) => {
  const { app } = setup({ role: 'owner' });
  const cashier = setup({ role: 'cashier' });
  t.after(async () => Promise.all([app.close(), cashier.app.close()]));

  const res = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/orchestrator/blueprint`,
  });
  assert.equal(res.statusCode, 200, res.body);
  const bp = res.json();
  assert.equal(bp.pipelineId, 'automotive_factory_v1');
  assert.equal(bp.criticalPathCycleTimeMs, 37300);
  assert.equal(bp.waveCount, 15);
  assert.equal(bp.shops.length, 6);
  assert.equal(bp.stations.length, 18);

  const st13 = bp.stations.find((s) => s.stationId === 'ST-13');
  assert.ok(st13);
  assert.deepEqual(st13.dependsOn, ['ST-11', 'ST-12']);
  assert.equal(st13.wave, 9);

  const cashierRes = await cashier.app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/orchestrator/blueprint`,
  });
  assert.equal(cashierRes.statusCode, 403);
  assert.equal(cashierRes.json().error.code, 'forbidden');
});

test('POST /orchestrator/automotive-runs verifies zero-drift, closed-loop tolerance, fault drills, validation, and E-Stop 409', async (t) => {
  const { app, inserted, logged } = setup({ role: 'manager' });
  const cashier = setup({ role: 'cashier' });
  t.after(async () => Promise.all([app.close(), cashier.app.close()]));

  // 1. Zero-drift 100 runs
  const zeroRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 100, mode: 'zero_drift', seed: 42, disturbanceLevel: 50, faultInjection: null },
  });
  assert.equal(zeroRes.statusCode, 201, zeroRes.body);
  const zeroBody = zeroRes.json();
  assert.ok(zeroBody.runId);
  assert.equal(zeroBody.status, 'complete');
  assert.equal(zeroBody.packmlState, 'Complete');
  assert.equal(zeroBody.completedVehicles, 100);
  assert.equal(zeroBody.maxRepeatabilityError, 0);
  assert.equal(zeroBody.zeroDriftVerified, true);
  assert.equal(zeroBody.withinToleranceAllRuns, true);
  assert.equal(zeroBody.outOfToleranceCount, 0);
  assert.ok(String(zeroBody.referenceDigest).startsWith('0x'));
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].params[6], 'matched');
  assert.ok(logged.some((l) => l.workflowId === 'automotive_factory_v1' && l.status === 'matched'));

  // 2. Tolerance-controlled 100 runs at max disturbanceLevel = 100
  const tolRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 100, mode: 'tolerance_controlled', seed: 42, disturbanceLevel: 100 },
  });
  assert.equal(tolRes.statusCode, 201, tolRes.body);
  const tolBody = tolRes.json();
  assert.equal(tolBody.status, 'complete');
  assert.equal(tolBody.packmlState, 'Complete');
  assert.equal(tolBody.completedVehicles, 100);
  assert.equal(tolBody.outOfToleranceCount, 0);
  assert.equal(tolBody.withinToleranceAllRuns, true);
  assert.equal(inserted.length, 2);

  // 3. Inline E-Stop fault drill at ST-13 -> PackML Aborted, downstream skipped, dbStatus='not_matched'
  const abortRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: {
      runs: 10,
      mode: 'zero_drift',
      faultInjection: { type: 'estop', stationId: 'ST-13', runIndex: 0 },
    },
  });
  assert.equal(abortRes.statusCode, 201, abortRes.body);
  const abortBody = abortRes.json();
  assert.equal(abortBody.status, 'aborted');
  assert.equal(abortBody.packmlState, 'Aborted');
  assert.equal(abortBody.abortedAtStation, 'ST-13');
  const st14 = abortBody.stationSummaries.find((s) => s.stationId === 'ST-14');
  assert.equal(st14.executions, 0);
  assert.equal(st14.status, 'skipped');
  assert.equal(inserted.length, 3);
  assert.equal(inserted[2].params[6], 'not_matched');

  // 4. DAG cycle fault drill -> HTTP 400 invalid_dag_cycle, no DB insert
  const cycleRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 10, faultInjection: { type: 'dag_cycle' } },
  });
  assert.equal(cycleRes.statusCode, 400, cycleRes.body);
  assert.equal(cycleRes.json().error.code, 'invalid_dag_cycle');
  assert.equal(inserted.length, 3);

  // 5. Validation rejection on out-of-range runs / invalid mode -> HTTP 400 invalid_parameter
  for (const badPayload of [
    { runs: 0 },
    { runs: 1001 },
    { runs: 10, disturbanceLevel: 101 },
    { runs: 10, mode: 'unsafe_mode' },
    ['not-an-object'],
  ]) {
    const badRes = await app.inject({
      method: 'POST',
      url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
      payload: badPayload,
    });
    assert.equal(badRes.statusCode, 400, `Expected 400 for ${JSON.stringify(badPayload)}: ${badRes.body}`);
    assert.equal(badRes.json().error.code, 'invalid_parameter');
  }
  assert.equal(inserted.length, 3);

  // 6. Hardware E-Stop on DriverManager blocks automotive-runs with 409 emergency_stop_active
  const tripRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'trip_estop' },
  });
  assert.equal(tripRes.statusCode, 200);

  const blockedRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 10, mode: 'zero_drift' },
  });
  assert.equal(blockedRes.statusCode, 409, blockedRes.body);
  assert.equal(blockedRes.json().error.code, 'emergency_stop_active');
  assert.equal(inserted.length, 3);

  // Blueprint query remains readable during hardware E-Stop
  const bpDuringEstop = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/orchestrator/blueprint`,
  });
  assert.equal(bpDuringEstop.statusCode, 200);

  // Reset hardware E-Stop and confirm recovery
  const resetRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { command: 'reset_estop' },
  });
  assert.equal(resetRes.statusCode, 200);

  const recoveredRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 10, mode: 'zero_drift' },
  });
  assert.equal(recoveredRes.statusCode, 201);
  assert.equal(inserted.length, 4);

  // 7. Cashier role rejected with 403
  const cashierRes = await cashier.app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 10 },
  });
  assert.equal(cashierRes.statusCode, 403);
  assert.equal(cashierRes.json().error.code, 'forbidden');
});

test('POST /orchestrator/automotive-runs satisfies real PostgreSQL CHECK constraints and RLS via PGlite', async (t) => {
  const db = new PGlite();
  const logRoot = path.resolve(__dirname, '../Logs/test-runs');
  const tmpLogDir = await mkdtemp(path.join(logRoot, '.http-pg-log-'));
  t.after(async () => {
    await rm(tmpLogDir, { recursive: true, force: true });
    await db.close();
  });

  await db.exec(`
    CREATE ROLE slink_app NOLOGIN NOSUPERUSER;
    CREATE TABLE stores (id uuid PRIMARY KEY);
    CREATE TABLE users (id uuid PRIMARY KEY);
  `);
  const migration = await readFile(path.resolve(__dirname, '../migrations/001_aolinks_run_log.sql'), 'utf8');
  await db.exec(migration);
  await db.query('INSERT INTO stores (id) VALUES ($1)', [storeId]);
  await db.query('INSERT INTO users (id) VALUES ($1)', [userId]);

  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: db,
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (pool, actorId, requestedStoreId, operation) => {
      await pool.exec('BEGIN');
      try {
        await pool.exec('SET LOCAL ROLE slink_app');
        await pool.query("SELECT set_config('app.store_id', $1, true)", [requestedStoreId]);
        const out = await operation(pool, { role: 'owner' });
        await pool.exec('COMMIT');
        return out;
      } catch (err) {
        await pool.exec('ROLLBACK');
        throw err;
      }
    },
    recordRunLog: async (record) => {
      const { writeRunLog } = require('../src/observability/run-log');
      await writeRunLog(record, tmpLogDir);
    },
  });

  // 1. Complete batch inserts with mode='dry_run', status='matched'
  const okRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 10, mode: 'zero_drift' },
  });
  assert.equal(okRes.statusCode, 201, okRes.body);

  // 2. Aborted batch inserts with mode='dry_run', status='not_matched'
  const abortRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: {
      runs: 5,
      mode: 'tolerance_controlled',
      faultInjection: { type: 'tolerance_breach', stationId: 'ST-04', runIndex: 0 },
    },
  });
  assert.equal(abortRes.statusCode, 201, abortRes.body);

  // 3. GET /devices returns both persisted rows from automation_runs
  const devRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });
  assert.equal(devRes.statusCode, 200, devRes.body);
  const runs = devRes.json().runs;
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((r) => r.status).sort(), ['matched', 'not_matched']);
  assert.ok(runs.every((r) => r.mode === 'dry_run' && r.workflow_id === 'automotive_factory_v1'));
});
