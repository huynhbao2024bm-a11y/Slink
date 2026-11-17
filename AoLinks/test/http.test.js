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

let cachedLoopbackRoundtrip = null;

async function canUseLoopbackRoundtrip() {
  if (cachedLoopbackRoundtrip !== null) return cachedLoopbackRoundtrip;
  const http = require('node:http');
  const probeServer = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  const listened = await new Promise((resolve, reject) => {
    probeServer.once('error', (err) => {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        resolve(false);
        return;
      }
      reject(err);
    });
    probeServer.listen(0, '127.0.0.1', () => resolve(true));
  });
  if (!listened) {
    cachedLoopbackRoundtrip = false;
    return false;
  }

  const port = probeServer.address()?.port;
  const probed = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 300 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.once('error', (err) => {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        resolve(false);
        return;
      }
      reject(err);
    });
    req.once('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });

  probeServer.closeAllConnections?.();
  await new Promise((resolve) => probeServer.close(() => resolve()));
  cachedLoopbackRoundtrip = Boolean(probed);
  return cachedLoopbackRoundtrip;
}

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

  // 1. Complete batch inserts with mode='dry_run', status='matched' (with Idempotency-Key)
  const okRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    headers: { 'idempotency-key': 'pg-auto-idem-1' },
    payload: { runs: 10, mode: 'zero_drift' },
  });
  assert.equal(okRes.statusCode, 201, okRes.body);
  const originalRunId = okRes.json().runId;

  // Replay exact same Idempotency-Key -> returns 200 with original runId and ZERO duplicate DB row!
  const replayOkRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    headers: { 'idempotency-key': 'pg-auto-idem-1' },
    payload: { runs: 10, mode: 'zero_drift' },
  });
  assert.equal(replayOkRes.statusCode, 200, replayOkRes.body);
  assert.equal(replayOkRes.json().runId, originalRunId);
  assert.deepEqual(replayOkRes.json().idempotency, { key: 'pg-auto-idem-1', replayed: true });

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

  // 3. Custom DAG run also persists cleanly under PGlite RLS + CHECK constraints
  const dagPgRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/dag-runs`,
    payload: {
      pipelineId: 'pg-custom-dag-v1',
      nameVi: 'Dây chuyền PGlite Custom DAG',
      runs: 5,
      mode: 'zero_drift',
      stations: [
        {
          stationId: 'PG-01',
          metricName: 'torque',
          unit: 'mN·m',
          targetValue: 500,
          minAcceptable: 490,
          maxAcceptable: 510,
          dependsOn: [],
          cycleTimeMs: 250,
        },
      ],
    },
  });
  assert.equal(dagPgRes.statusCode, 201, dagPgRes.body);

  // 4. GET /devices returns exactly 3 persisted rows (no duplicate row from replay)
  const devRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/devices`,
  });
  assert.equal(devRes.statusCode, 200, devRes.body);
  const runs = devRes.json().runs;
  assert.equal(runs.length, 3);
  assert.deepEqual(runs.map((r) => r.status).sort(), ['matched', 'matched', 'not_matched']);
  assert.ok(runs.every((r) => r.mode === 'dry_run'));
});

test('POST /devices/command enforces Idempotency-Key replay and 409 conflict', async (t) => {
  const { app, logged } = setup({ role: 'owner' });
  t.after(() => app.close());

  const idemKey = `cmd-scan-${Date.now()}`;
  const reqPayload = {
    driverId: 'sim-warehouse-01',
    command: 'simulate_scan',
    params: { barcode: 'IDEM-893001' },
  };

  // First execution succeeds normally
  const firstRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    headers: { 'idempotency-key': idemKey },
    payload: reqPayload,
  });
  assert.equal(firstRes.statusCode, 200, firstRes.body);
  assert.equal(firstRes.json().idempotency, undefined);
  assert.equal(firstRes.json().events.length, 1);

  // Exact retry returns cached replay metadata
  const replayRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    headers: { 'idempotency-key': idemKey },
    payload: reqPayload,
  });
  assert.equal(replayRes.statusCode, 200, replayRes.body);
  assert.deepEqual(replayRes.json().idempotency, { key: idemKey, replayed: true });
  assert.ok(logged.some((l) => l.status === 'replayed'));

  // Reusing same key with modified payload returns 409 idempotency_conflict
  const conflictRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    headers: { 'idempotency-key': idemKey },
    payload: {
      driverId: 'sim-warehouse-01',
      command: 'simulate_scan',
      params: { barcode: 'DIFFERENT-999' },
    },
  });
  assert.equal(conflictRes.statusCode, 409, conflictRes.body);
  assert.equal(conflictRes.json().error.code, 'idempotency_conflict');

  // Invalid Idempotency-Key returns 400
  const invalidKeyRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    headers: { 'idempotency-key': 'bad key with spaces!' },
    payload: reqPayload,
  });
  assert.equal(invalidKeyRes.statusCode, 400);
  assert.equal(invalidKeyRes.json().error.code, 'invalid_parameter');
});

test('GET /events and POST /orchestrator/dag-runs support event cursoring, custom DAGs, and role gating', async (t) => {
  const { app, inserted } = setup({ role: 'manager' });
  const cashier = setup({ role: 'cashier' });
  t.after(async () => Promise.all([app.close(), cashier.app.close()]));

  // Generate an event and query /events incrementally
  const beforePoll = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events?sinceSeq=0&limit=50`,
  });
  assert.equal(beforePoll.statusCode, 200, beforePoll.body);
  const startSeq = beforePoll.json().latestSeq;

  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: 'sim-warehouse-01', command: 'simulate_weight', params: { weight_grams: 2222 } },
  });

  const afterPoll = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events?sinceSeq=${startSeq}&limit=50`,
  });
  assert.equal(afterPoll.statusCode, 200, afterPoll.body);
  assert.ok(afterPoll.json().latestSeq > startSeq);
  assert.ok(afterPoll.json().events.some((entry) => entry.event.event_type === 'scale.weight_updated'));

  // Cashier rejected on /events
  const cashierEvents = await cashier.app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events`,
  });
  assert.equal(cashierEvents.statusCode, 403);

  // Invalid query params return 400
  const badPoll = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events?sinceSeq=-1`,
  });
  assert.equal(badPoll.statusCode, 400);

  // Custom DAG zero_drift run
  const customPayload = {
    pipelineId: 'smt-pcb-line-v1',
    nameVi: 'Dây chuyền Dán linh kiện SMT',
    runs: 25,
    mode: 'zero_drift',
    stations: [
      {
        stationId: 'SMT-01',
        shopId: 'SHOP-PASTE',
        nameVi: 'In kem hàn SPI',
        metricName: 'solder_thickness_um',
        unit: 'µm',
        targetValue: 120,
        minAcceptable: 110,
        maxAcceptable: 130,
        dependsOn: [],
        cycleTimeMs: 400,
      },
      {
        stationId: 'SMT-02',
        shopId: 'SHOP-REFLOW',
        nameVi: 'Lò hàn Reflow 10 vùng nhiệt',
        metricName: 'peak_temp_cdeg_c',
        unit: '0.01°C',
        targetValue: 24500,
        minAcceptable: 24200,
        maxAcceptable: 24800,
        dependsOn: ['SMT-01'],
        cycleTimeMs: 900,
      },
    ],
  };
  const dagRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/dag-runs`,
    payload: customPayload,
  });
  assert.equal(dagRes.statusCode, 201, dagRes.body);
  assert.equal(dagRes.json().pipelineId, 'smt-pcb-line-v1');
  assert.equal(dagRes.json().zeroDriftVerified, true);
  assert.equal(dagRes.json().maxRepeatabilityError, 0);
  assert.equal(inserted[0].params[3], 'smt-pcb-line-v1');
  assert.equal(inserted[0].params[6], 'matched');

  // Cyclic custom DAG returns 400 invalid_dag_cycle
  const cycRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/dag-runs`,
    payload: {
      ...customPayload,
      stations: [
        { ...customPayload.stations[0], dependsOn: ['SMT-02'] },
        customPayload.stations[1],
      ],
    },
  });
  assert.equal(cycRes.statusCode, 400, cycRes.body);
  assert.equal(cycRes.json().error.code, 'invalid_dag_cycle');

  // Cashier rejected on custom DAG run
  const cashierDag = await cashier.app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/dag-runs`,
    payload: customPayload,
  });
  assert.equal(cashierDag.statusCode, 403);

  // Blank or overflowing sinceSeq query params must fail with 400 invalid_parameter
  const blankSeq = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events?sinceSeq=`,
  });
  assert.equal(blankSeq.statusCode, 400);
  const unsafeSeq = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events?sinceSeq=9007199254740992`,
  });
  assert.equal(unsafeSeq.statusCode, 400);
});

test('Multi-tenant isolation across stores and dispatchDaemon timeout/auth/error handling', async (t) => {
  const storeB = 'e91d4fa2-51ac-4c11-94b2-2a4f1c9a0d77';
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, requestedStoreId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    recordRunLog: async () => {},
  });

  // Store A trips E-Stop and runs an idempotent barcode scan
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    headers: { 'idempotency-key': 'shared-cross-store-key' },
    payload: { driverId: 'sim-warehouse-01', command: 'simulate_scan', params: { barcode: 'SECRET-A' } },
  });
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: 'sim-warehouse-01', command: 'trip_estop' },
  });

  // Store A automotive run is blocked (409)
  const aBlocked = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 2, mode: 'zero_drift' },
  });
  assert.equal(aBlocked.statusCode, 409);

  // Store B must NOT see Store A's barcode, E-Stop, or idempotency key!
  const bDevices = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeB}/aolinks/devices`,
  });
  assert.equal(bDevices.statusCode, 200);
  const bSim = bDevices.json().devices.find((d) => d.id === 'sim-warehouse-01');
  assert.equal(bSim.tags['scanner.barcode'].value, '');
  assert.equal(bSim.tags['safety.estop_active'].value, false);

  const bCmd = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeB}/aolinks/devices/command`,
    headers: { 'idempotency-key': 'shared-cross-store-key' },
    payload: { driverId: 'sim-warehouse-01', command: 'simulate_scan', params: { barcode: 'STORE-B' } },
  });
  assert.equal(bCmd.statusCode, 200);
  assert.equal(bCmd.json().idempotency, undefined);

  const bAuto = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeB}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 2, mode: 'zero_drift' },
  });
  assert.equal(bAuto.statusCode, 201);

  // Reset Store A E-Stop for clean state
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: 'sim-warehouse-01', command: 'reset_estop' },
  });

  // Verify dispatchDaemon timeout (504), Bearer auth header, and WAL error sanitization (500)
  const { dispatchDaemon, dispatchDaemonWithTransport } = require('../src/core/engine');
  const http = require('node:http');

  const slowServer = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer daemon-secret') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized: bad token' }));
      return;
    }
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: 1, id: 'x', kind: 'result', name: 'engine.health.result', payload: {}, events: [] }));
    }, 300);
  });
  const canBindLoopback = await canUseLoopbackRoundtrip();
  if (canBindLoopback) {
    await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
    t.after(() => slowServer.close());
    const port = slowServer.address().port;

    await assert.rejects(
      () => dispatchDaemon(
        { version: 1, id: 't1', kind: 'query', name: 'engine.health', payload: {} },
        { AOLINKS_DAEMON_URL: `http://127.0.0.1:${port}`, AOLINKS_DAEMON_TOKEN: 'daemon-secret', AOLINKS_DAEMON_TIMEOUT_MS: '60' },
      ),
      (err) => err.statusCode === 504 && err.code === 'daemon_timeout',
    );

    // Verify WAL internal error sanitization maps to 500 without leaking OS paths
    const errServer = http.createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'wal_io_error: failed writing C:\\secret\\path\\wal.jsonl' }));
    });
    await new Promise((resolve) => errServer.listen(0, '127.0.0.1', resolve));
    t.after(() => errServer.close());
    const errPort = errServer.address().port;

    await assert.rejects(
      () => dispatchDaemon(
        { version: 1, id: 't2', kind: 'query', name: 'engine.health', payload: {} },
        { AOLINKS_DAEMON_URL: `http://127.0.0.1:${errPort}` },
      ),
      (err) => err.statusCode === 500 && err.code === 'wal_io_error' && !err.message.includes('C:\\secret'),
    );
  } else {
    // Restricted sandbox fallback when loopback socket binding is prohibited (EPERM/EACCES)
    await assert.rejects(
      () => dispatchDaemonWithTransport(
        { version: 1, id: 't1', kind: 'query', name: 'engine.health', payload: {} },
        { AOLINKS_DAEMON_URL: 'http://127.0.0.1:7100', AOLINKS_DAEMON_TOKEN: 'daemon-secret', AOLINKS_DAEMON_TIMEOUT_MS: '60' },
        async (_url, _body, headers, timeoutMs) => {
          assert.equal(headers.Authorization, 'Bearer daemon-secret');
          const timeoutError = new Error(`AoLinks daemon timed out after ${timeoutMs}ms.`);
          timeoutError.code = 'daemon_timeout';
          timeoutError.statusCode = 504;
          throw timeoutError;
        },
      ),
      (err) => err.statusCode === 504 && err.code === 'daemon_timeout',
    );
    await assert.rejects(
      () => dispatchDaemonWithTransport(
        { version: 1, id: 't2', kind: 'query', name: 'engine.health', payload: {} },
        { AOLINKS_DAEMON_URL: 'http://127.0.0.1:7100' },
        async () => ({
          statusCode: 500,
          statusMessage: 'Internal Server Error',
          text: JSON.stringify({ error: 'wal_io_error: failed writing C:\\secret\\path\\wal.jsonl' }),
        }),
      ),
      (err) => err.statusCode === 500 && err.code === 'wal_io_error' && !err.message.includes('C:\\secret'),
    );
  }
});

test('workflow.evaluate_device_event, OEE/bottleneck analytics, safety door interlock, and single-trip GET /devices', async (t) => {
  const { dispatch } = require('../src/core/engine');

  // 1. workflow.evaluate_device_event with within_range & inclusive threshold operators
  const evalMatched = await dispatch({
    version: 1,
    id: 'eval-dev-1',
    kind: 'command',
    name: 'workflow.evaluate_device_event',
    payload: {
      workflow: {
        id: 'paint-temp-guard',
        name: 'Paint Booth Guard',
        trigger: { type: 'telemetry.sample' },
        conditions: [
          { path: 'data.tempC', operator: 'within_range', value: { min: 20, max: 26 } },
          { path: 'data.humidityPct', operator: 'less_or_equal', value: 65 },
        ],
        actions: [{ id: 'ok', type: 'message.preview', config: { body: 'stable' } }],
      },
      event: { type: 'telemetry.sample', data: { tempC: 24, humidityPct: 65 } },
    },
  });
  assert.equal(evalMatched.name, 'workflow.evaluate_device_event.result');
  assert.equal(evalMatched.payload.status, 'matched');

  const evalMissed = await dispatch({
    version: 1,
    id: 'eval-dev-2',
    kind: 'command',
    name: 'workflow.evaluate_device_event',
    payload: {
      workflow: {
        id: 'paint-temp-guard',
        name: 'Paint Booth Guard',
        trigger: { type: 'telemetry.sample' },
        conditions: [{ path: 'data.tempC', operator: 'within_range', value: { min: 20, max: 26 } }],
        actions: [],
      },
      event: { type: 'telemetry.sample', data: { tempC: 29 } },
    },
  });
  assert.equal(evalMissed.payload.status, 'not_matched');

  // 2. Integer OEE basis points & bottleneck metadata + safety door 409 interlock + 1-trip GET /devices
  const dispatchedNames = [];
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, _storeId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    dispatchMessage: async (msg, envArg) => {
      dispatchedNames.push(msg.name);
      return dispatch(msg, envArg);
    },
    recordRunLog: async () => {},
  });
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({
      error: { code: error.code || 'internal_error', message: error.message },
    });
  });

  const doorStore = 'f83d9e10-2c10-4b2a-9a1b-111122223333';
  await app.inject({
    method: 'POST',
    url: `/api/stores/${doorStore}/aolinks/devices/command`,
    payload: { command: 'open_safety_door' },
  });
  const blockedByDoor = await app.inject({
    method: 'POST',
    url: `/api/stores/${doorStore}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 2, mode: 'zero_drift' },
  });
  assert.equal(blockedByDoor.statusCode, 409);
  assert.equal(blockedByDoor.json().error.code, 'interlock_open');

  await app.inject({
    method: 'POST',
    url: `/api/stores/${doorStore}/aolinks/devices/command`,
    payload: { command: 'close_safety_door' },
  });

  const autoRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${doorStore}/aolinks/orchestrator/automotive-runs`,
    payload: { runs: 4, mode: 'zero_drift' },
  });
  assert.equal(autoRes.statusCode, 201, autoRes.body);
  const autoJson = autoRes.json();
  assert.equal(autoJson.oeeBps, 10000);
  assert.equal(autoJson.bottleneckStationId, 'ST-04');
  assert.equal(autoJson.bottleneckShopId, 'SHOP-BIW');
  assert.equal(autoJson.shopMetrics.length, 6);

  // Verify GET /devices performs 1 IPC call (device.list), not 2 (engine.health + device.list)
  const beforeLen = dispatchedNames.length;
  const devRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${doorStore}/aolinks/devices`,
  });
  assert.equal(devRes.statusCode, 200);
  assert.deepEqual(dispatchedNames.slice(beforeLen), ['device.list']);
  assert.equal(devRes.json().engine.status, 'ready');
});

test('dispatchDaemon enforces streaming response limit, Keep-Alive socket reuse, and production TLS/token rules', async (t) => {
  const { dispatchDaemon, dispatchDaemonWithTransport } = require('../src/core/engine');
  const http = require('node:http');

  // 1. Streaming response cap (> 2 MiB) fails with 502 daemon_response_too_large
  const hugePayload = 'x'.repeat(2 * 1024 * 1024 + 512);
  const oversizedServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(`{"pad":"${hugePayload}"}`);
  });
  const canBindLoopback = await canUseLoopbackRoundtrip();

  if (canBindLoopback) {
    await new Promise((resolve) => oversizedServer.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      oversizedServer.closeAllConnections?.();
      oversizedServer.close();
    });
    const overPort = oversizedServer.address().port;

    await assert.rejects(
      () => dispatchDaemon(
        { version: 1, id: 'big-1', kind: 'query', name: 'device.list', payload: {} },
        { AOLINKS_DAEMON_URL: `http://127.0.0.1:${overPort}` },
      ),
      (err) => err.statusCode === 502 && err.code === 'daemon_response_too_large',
    );

    // 2. Keep-Alive connection reuse across sequential daemon dispatches
    const socketIds = new Set();
    const kaServer = http.createServer((req, res) => {
      socketIds.add(req.socket.remotePort);
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' });
      res.end(JSON.stringify({ version: 1, id: 'ka', kind: 'result', name: 'device.list.result', payload: {}, events: [] }));
    });
    await new Promise((resolve) => kaServer.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      kaServer.closeAllConnections?.();
      kaServer.close();
    });
    const kaPort = kaServer.address().port;

    for (let i = 0; i < 3; i += 1) {
      const out = await dispatchDaemon(
        { version: 1, id: `ka-${i}`, kind: 'query', name: 'device.list', payload: {} },
        { AOLINKS_DAEMON_URL: `http://127.0.0.1:${kaPort}` },
      );
      assert.equal(out.name, 'device.list.result');
    }
    assert.equal(socketIds.size, 1);
  } else {
    // Restricted sandbox fallback when loopback socket binding is prohibited (EPERM/EACCES)
    await assert.rejects(
      () => dispatchDaemonWithTransport(
        { version: 1, id: 'big-1', kind: 'query', name: 'device.list', payload: {} },
        { AOLINKS_DAEMON_URL: 'http://127.0.0.1:7100' },
        async (_url, _body, _headers, _timeoutMs, maxBytes) => {
          assert.equal(maxBytes, 2 * 1024 * 1024);
          const sizeError = new Error('AoLinks daemon response exceeded safety size limit.');
          sizeError.code = 'daemon_response_too_large';
          sizeError.statusCode = 502;
          throw sizeError;
        },
      ),
      (err) => err.statusCode === 502 && err.code === 'daemon_response_too_large',
    );
  }

  // 3. Production fails closed without >=32 char token or over plain HTTP non-loopback
  await assert.rejects(
    () => dispatchDaemon(
      { version: 1, id: 'prod-1', kind: 'query', name: 'device.list', payload: {} },
      { NODE_ENV: 'production', AOLINKS_DAEMON_URL: 'http://daemon.internal:7100', AOLINKS_DAEMON_TOKEN: 'a'.repeat(32) },
    ),
    (err) => err.statusCode === 500 && err.code === 'daemon_misconfigured',
  );
  await assert.rejects(
    () => dispatchDaemon(
      { version: 1, id: 'prod-2', kind: 'query', name: 'device.list', payload: {} },
      { NODE_ENV: 'production', AOLINKS_DAEMON_URL: 'http://127.0.0.1:7100', AOLINKS_DAEMON_TOKEN: 'short-token' },
    ),
    (err) => err.statusCode === 500 && err.code === 'daemon_misconfigured',
  );
});

test('Hardware commissioning, tag read/write, rule reactor HTTP APIs, and SSE event stream', async (t) => {
  const commissionStore = 'a1111111-2222-4333-8444-555566667777';
  const logged = [];
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, _storeId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    recordRunLog: async (entry) => { logged.push(entry); },
  });
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({
      error: { code: error.code || 'internal_error', message: error.message },
    });
  });

  // 1. Register Serial Scale profile + connect + verify SSRF protection on Modbus host
  const ssrfRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/register`,
    payload: { id: 'bad-plc', type: 'modbus_tcp', host: '127.0.0.1', port: 502 },
  });
  assert.equal(ssrfRes.statusCode, 400);

  const regScaleRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/register`,
    headers: { 'idempotency-key': 'reg-scale-01' },
    payload: {
      id: 'scale-com4',
      type: 'serial',
      portName: 'COM4',
      baudRate: 9600,
      profile: 'electronic_scale',
      autoConnect: false,
    },
  });
  assert.equal(regScaleRes.statusCode, 201, regScaleRes.body);
  assert.equal(regScaleRes.json().profile.status, 'disconnected');

  // Connect device
  const connRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/connection`,
    payload: { driverId: 'scale-com4', action: 'connect' },
  });
  assert.equal(connRes.statusCode, 200);
  assert.equal(connRes.json().status, 'connected');

  // 2. Write & read tag on Modbus simulated PLC (safety tags must remain read-only 409)
  await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/register`,
    payload: {
      id: 'plc-pack-01',
      type: 'modbus_tcp',
      host: '10.0.20.50',
      port: 502,
      autoConnect: true,
      tags: [{ name: 'belt.speed_rpm', table: 'holding_register', address: 40010 }],
    },
  });
  const safetyWriteErr = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/tags/write`,
    payload: { driverId: 'plc-pack-01', tag: 'safety.estop_active', value: false },
  });
  assert.equal(safetyWriteErr.statusCode, 409);
  assert.equal(safetyWriteErr.json().error.code, 'interlock_open');

  const writeTagRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/tags/write`,
    payload: { driverId: 'plc-pack-01', tag: 'belt.speed_rpm', value: 145 },
  });
  assert.equal(writeTagRes.statusCode, 200);
  const readTagRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/tags/read`,
    payload: { driverId: 'plc-pack-01', tag: 'belt.speed_rpm' },
  });
  assert.equal(readTagRes.statusCode, 200);
  assert.equal(readTagRes.json().value.value, 145);

  // 3. Upsert auto-actuate rule + evaluate-event test + trigger via serial ingest_frame
  const ruleRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/rules`,
    payload: {
      id: 'auto-lane-3',
      name: 'Kiện nặng > 3kg sang làn 3',
      eventType: 'scale.weight_measured',
      conditions: [{ path: 'data.weight_grams', operator: 'greater_or_equal', value: 3000 }],
      autoActuate: true,
      targetDriverId: 'sim-warehouse-01',
      targetCommand: 'divert_package',
      targetParams: { lane: 3 },
    },
  });
  assert.equal(ruleRes.statusCode, 201, ruleRes.body);

  const listRulesRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${commissionStore}/aolinks/rules`,
  });
  assert.equal(listRulesRes.statusCode, 200);
  assert.equal(listRulesRes.json().count, 1);

  const evalRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/rules/evaluate-event`,
    payload: {
      workflow: {
        id: 'test-eval',
        name: 'Probe',
        trigger: { type: 'scale.weight_measured' },
        conditions: [{ path: 'data.weight_grams', operator: 'within_range', value: { min: 2500, max: 5000 } }],
        actions: [],
      },
      event: { type: 'scale.weight_measured', data: { weight_grams: 3500 } },
    },
  });
  assert.equal(evalRes.statusCode, 200);
  assert.equal(evalRes.json().status, 'matched');

  const ingestRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${commissionStore}/aolinks/devices/command`,
    payload: { driverId: 'scale-com4', command: 'ingest_frame', params: { frame: 'ST,GS,+003.80kg' } },
  });
  assert.equal(ingestRes.statusCode, 200, ingestRes.body);
  const ingestEvents = ingestRes.json().events.map((e) => e.event_type);
  assert.ok(ingestEvents.includes('scale.weight_measured'));
  assert.ok(ingestEvents.includes('rule.actuated'));
  assert.ok(ingestEvents.includes('package.diverted'));

  // 4. SSE Real-Time Event Stream receives buffered events and stops cleanly at maxPolls=2
  const sseRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${commissionStore}/aolinks/events/stream?sinceSeq=0&pollMs=100&maxPolls=2`,
  });
  assert.equal(sseRes.statusCode, 200);
  assert.ok(sseRes.headers['content-type'].startsWith('text/event-stream'));
  assert.ok(sseRes.body.includes('event: snapshot'));
  assert.ok(sseRes.body.includes('event: device_event'));
  assert.ok(sseRes.body.includes('package.diverted'));

  // 5. Delete rule cleans up properly & run-log captured commissioning actions
  const delRuleRes = await app.inject({
    method: 'DELETE',
    url: `/api/stores/${commissionStore}/aolinks/rules/auto-lane-3`,
  });
  assert.equal(delRuleRes.statusCode, 200);
  assert.equal(delRuleRes.json().deleted, true);
  assert.ok(logged.some((entry) => entry.mode === 'commissioning'));
  assert.ok(logged.some((entry) => entry.mode === 'rule_config'));
});

test('OPC UA, ISA-95 UNS with RBE deadband Historian, SnF outbox, ISA-18.2 alarms, and SPC/Cpk ML drift analytics', async (t) => {
  const scadaStore = 'b2222222-3333-4444-8555-666677778888';
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, _storeId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    recordRunLog: async () => {},
  });
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({
      error: { code: error.code || 'internal_error', message: error.message },
    });
  });

  // 1. Register OPC UA driver + bind UNS path with 5_000 milli deadband + write tags
  const regUa = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/devices/register`,
    payload: {
      id: 'ua-press-01',
      type: 'opcua',
      host: '10.0.50.10',
      port: 4840,
      autoConnect: true,
      nodes: [{ tag: 'force_kn', nodeId: 'ns=2;s=Press.ForceKn', writable: true }],
    },
  });
  assert.equal(regUa.statusCode, 201, regUa.body);

  const bindRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/uns/bind`,
    payload: {
      unsPath: 'factory/hp/stamping/line_1/press_01/force_kn',
      driverId: 'ua-press-01',
      tag: 'force_kn',
      deadbandMilli: 5000,
    },
  });
  assert.equal(bindRes.statusCode, 201, bindRes.body);
  assert.equal(bindRes.json().binding.birthStatus, 'DBIRTH');

  for (const forceVal of [100, 102, 110]) {
    const w = await app.inject({
      method: 'POST',
      url: `/api/stores/${scadaStore}/aolinks/devices/tags/write`,
      payload: { driverId: 'ua-press-01', tag: 'force_kn', value: forceVal },
    });
    assert.equal(w.statusCode, 200);
  }

  // Only 100 and 110 pass 5-unit deadband (102 suppressed)
  const histRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${scadaStore}/aolinks/historian`,
  });
  assert.equal(histRes.statusCode, 200);
  assert.equal(histRes.json().count, 2);

  // Store-and-Forward buffer holds those 2 samples until upstream ACKs them
  const snfRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${scadaStore}/aolinks/snf`,
  });
  assert.equal(snfRes.statusCode, 200);
  assert.equal(snfRes.json().bufferedCount, 2);
  const ackSnfRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/snf/ack`,
    payload: { upToSeq: snfRes.json().newestSeq },
  });
  assert.equal(ackSnfRes.statusCode, 200);
  assert.equal(ackSnfRes.json().remainingCount, 0);

  // 2. E-Stop auto-raises ISA-18.2 Critical alarm -> ACK & Shelve
  await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/devices/command`,
    payload: { driverId: 'ua-press-01', command: 'trip_estop' },
  });
  const alarmsBefore = await app.inject({
    method: 'GET',
    url: `/api/stores/${scadaStore}/aolinks/alarms`,
  });
  assert.equal(alarmsBefore.statusCode, 200);
  assert.equal(alarmsBefore.json().summary.criticalActiveCount, 1);
  assert.equal(alarmsBefore.json().summary.unackedCount, 1);

  const ackAlarm = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/alarms/safety:ua-press-01:trip_estop/ack`,
  });
  assert.equal(ackAlarm.statusCode, 200);
  assert.equal(ackAlarm.json().alarm.state, 'active_acked');

  const shelveAlarm = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/alarms/safety:ua-press-01:trip_estop/shelve`,
    payload: { durationSec: 600 },
  });
  assert.equal(shelveAlarm.statusCode, 200);
  assert.equal(shelveAlarm.json().alarm.state, 'shelved');

  // 3. SPC / Cpk + Predictive Drift Analytics (fallback + full Six-Sigma EWMA/Z-Score model)
  const spcFallback = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/analytics/spc`,
    payload: { lsl: 95, usl: 105, samples: [100, 101, 108] },
  });
  assert.equal(spcFallback.statusCode, 200);
  assert.equal(spcFallback.json().modelMode, 'heuristic_fallback');
  assert.equal(spcFallback.json().outOfSpecCount, 1);

  const spcFull = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/analytics/spc`,
    payload: {
      metricName: 'weld_current_ma',
      unit: 'mA',
      lsl: 9000,
      targetValue: 10000,
      usl: 11000,
      samples: [9995, 10005, 10000, 9998, 10002, 10000, 10001, 9999],
    },
  });
  assert.equal(spcFull.statusCode, 200);
  assert.equal(spcFull.json().modelMode, 'ewma_zscore_spc');
  assert.equal(spcFull.json().healthStatus, 'healthy');
  assert.ok(spcFull.json().cpkMilli >= 2000);

  // 4. Read-only /overview endpoint (single IPC call distinguishing simulator vs live hardware)
  const overviewRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${scadaStore}/aolinks/overview`,
  });
  assert.equal(overviewRes.statusCode, 200, overviewRes.body);
  const ov = overviewRes.json();
  assert.equal(ov.engine.operatingMode, 'mixed');
  assert.equal(ov.engine.safetyInterlockActive, true);
  assert.equal(ov.engine.safetyInterlockCode, 'emergency_stop_active');
  assert.equal(ov.deviceCount, 2);
  assert.equal(ov.unsBindingCount, 1);

  // 5. Idempotency replay on alarm acknowledge preserves original response cleanly
  const ackReplay = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/alarms/safety:ua-press-01:trip_estop/ack`,
    headers: { 'idempotency-key': 'idem-ack-1' },
  });
  assert.equal(ackReplay.statusCode, 200);
  const ackReplay2 = await app.inject({
    method: 'POST',
    url: `/api/stores/${scadaStore}/aolinks/alarms/safety:ua-press-01:trip_estop/ack`,
    headers: { 'idempotency-key': 'idem-ack-1' },
  });
  assert.equal(ackReplay2.statusCode, 200);
  assert.equal(ackReplay2.json().idempotency.replayed, true);
});

test('ISA-88 recipes, lot genealogy, watchdog DDEATH sweep, Historian-coupled SPC, and MTBF/MTTR reliability HTTP APIs', async (t) => {
  const storeId = '55555555-5555-4555-8555-555555555555';
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, _storeId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    recordRunLog: async () => {},
  });
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({
      error: { code: error.code || 'internal_error', message: error.message },
    });
  });

  // 1. Connect simulator and bind UNS tag with watchdogTimeoutMs
  const connRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/connection`,
    payload: { driverId: 'sim-warehouse-01', action: 'connect' },
  });
  assert.equal(connRes.statusCode, 200, connRes.body);

  const bindRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/uns/bind`,
    payload: {
      unsPath: 'slink/hcm/roastery/line_1/speed_rpm',
      driverId: 'sim-warehouse-01',
      tag: 'conveyor.speed_rpm',
      deadbandMilli: 0,
      watchdogTimeoutMs: 5000,
    },
  });
  assert.equal(bindRes.statusCode, 201, bindRes.body);

  // 2. Upsert recipe with Idempotency-Key -> execute 5 lots -> Historian auto-fed
  const upsertRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/recipes`,
    headers: { 'idempotency-key': 'idem-rcp-1' },
    payload: {
      id: 'espresso-roast-01',
      name: 'Rang Espresso Chuẩn',
      productCode: 'CF-ESP-01',
      setpoints: [
        { driverId: 'sim-warehouse-01', tag: 'conveyor.speed_rpm', targetValue: 205, minValue: 195, maxValue: 215, unit: 'RPM' },
      ],
    },
  });
  assert.equal(upsertRes.statusCode, 201, upsertRes.body);
  assert.equal(upsertRes.json().recipe.version, 1);

  for (let i = 1; i <= 5; i += 1) {
    const exRes = await app.inject({
      method: 'POST',
      url: `/api/stores/${storeId}/aolinks/recipes/espresso-roast-01/execute`,
      headers: { 'idempotency-key': `idem-lot-${i}` },
      payload: { lotId: `LOT-20261117-${i}` },
    });
    assert.equal(exRes.statusCode, 200, exRes.body);
    assert.equal(exRes.json().lot.status, 'executed');
  }

  const lotsRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/lots?limit=10`,
  });
  assert.equal(lotsRes.statusCode, 200);
  assert.equal(lotsRes.json().count, 5);

  // 3. Historian-coupled SPC without passing explicit samples array
  const spcFromUns = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/analytics/spc`,
    payload: {
      unsPath: 'slink/hcm/roastery/line_1/speed_rpm',
      lsl: 195,
      targetValue: 205,
      usl: 215,
      sampleUnit: 'unit',
    },
  });
  assert.equal(spcFromUns.statusCode, 200, spcFromUns.body);
  assert.equal(spcFromUns.json().sampleCount, 5);
  assert.equal(spcFromUns.json().capabilityGrade, 'six_sigma_zero_drift');

  // 4. Watchdog sweep in the future trips DDEATH & raises High alarm -> reflected in Reliability & Overview
  const wdRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/uns/watchdogs/check`,
    payload: { referenceNowMs: Date.now() + 60_000 },
  });
  assert.equal(wdRes.statusCode, 200, wdRes.body);
  assert.equal(wdRes.json().trippedCount, 1);

  const relRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/analytics/reliability?windowMs=3600000&downtimeCostVndPerMinute=25000`,
  });
  assert.equal(relRes.statusCode, 200, relRes.body);
  assert.equal(relRes.json().failureEvents, 1);
  assert.equal(relRes.json().healthGrade, 'attention_required');

  const ovRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/overview`,
  });
  assert.equal(ovRes.statusCode, 200, ovRes.body);
  assert.equal(ovRes.json().recipeCount, 1);
  assert.equal(ovRes.json().badQualityTagCount, 1);
  assert.equal(ovRes.json().recipes.length, 1);
  assert.equal(ovRes.json().recipes[0].setpointCount, 1);
  assert.equal(ovRes.json().recentLots.length, 5);
  assert.ok(Number.isInteger(ovRes.json().latestEventSeq));
});

test('P0-A endpoints: atomic estop-all, recipe delete, overview enrichment, rule/watchdog idempotency, and SSE retry directive', async (t) => {
  const storeId = '66666666-6666-4666-8666-666666666666';
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  registerAoLinksRoutes(app, {
    pool: {},
    env: {},
    authenticateSession: async () => ({ userId }),
    verifyCsrf: () => {},
    runWithStore: async (_pool, _actorId, _storeId, operation) => (
      operation({ query: async () => ({ rows: [] }) }, { role: 'owner' })
    ),
    recordRunLog: async () => {},
  });
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error.statusCode || 500).send({
      error: { code: error.code || 'internal_error', message: error.message },
    });
  });

  // Register a 2nd simulator so estop-all affects multiple drivers
  const regRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/register`,
    payload: { id: 'sim-pack-02', type: 'simulator' },
  });
  assert.equal(regRes.statusCode, 201, regRes.body);

  // Atomic estop-all trip + Idempotency-Key replay
  const trip1 = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/safety/estop-all`,
    headers: { 'idempotency-key': 'idem-estop-trip-1' },
    payload: { action: 'trip', reason: 'Kiểm tra dừng khẩn cấp toàn xưởng' },
  });
  assert.equal(trip1.statusCode, 200, trip1.body);
  assert.equal(trip1.json().safetyInterlockActive, true);
  assert.deepEqual(trip1.json().affectedDrivers, ['sim-pack-02', 'sim-warehouse-01']);

  const tripReplay = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/safety/estop-all`,
    headers: { 'idempotency-key': 'idem-estop-trip-1' },
    payload: { action: 'trip', reason: 'Kiểm tra dừng khẩn cấp toàn xưởng' },
  });
  assert.equal(tripReplay.statusCode, 200, tripReplay.body);
  assert.equal(tripReplay.json().idempotency.replayed, true);
  assert.equal(tripReplay.json().commandId, trip1.json().commandId);

  // Open door on sim-pack-02 -> atomic reset must reject with 409 interlock_open
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: 'sim-pack-02', command: 'open_safety_door' },
  });
  const resetBlocked = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/safety/estop-all`,
    payload: { action: 'reset' },
  });
  assert.equal(resetBlocked.statusCode, 409, resetBlocked.body);
  assert.equal(resetBlocked.json().error.code, 'interlock_open');

  // Close door -> wildcard reset via /devices/command works cleanly
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: 'sim-pack-02', command: 'close_safety_door' },
  });
  const resetWildcard = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/devices/command`,
    payload: { driverId: '*', command: 'reset_estop' },
  });
  assert.equal(resetWildcard.statusCode, 200, resetWildcard.body);
  assert.equal(resetWildcard.json().result.safetyInterlockActive, false);

  // Recipe upsert + DELETE /recipes/:id with Idempotency-Key replay
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/recipes`,
    payload: {
      id: 'rcp-del-test',
      name: 'Công thức thử xóa',
      productCode: 'PRD-01',
      setpoints: [{ driverId: 'sim-warehouse-01', tag: 'conveyor.speed_rpm', targetValue: 100 }],
    },
  });
  const delRcp1 = await app.inject({
    method: 'DELETE',
    url: `/api/stores/${storeId}/aolinks/recipes/rcp-del-test`,
    headers: { 'idempotency-key': 'idem-del-rcp-1' },
  });
  assert.equal(delRcp1.statusCode, 200, delRcp1.body);
  assert.equal(delRcp1.json().deleted, true);

  const delRcp2 = await app.inject({
    method: 'DELETE',
    url: `/api/stores/${storeId}/aolinks/recipes/rcp-del-test`,
    headers: { 'idempotency-key': 'idem-del-rcp-1' },
  });
  assert.equal(delRcp2.statusCode, 200, delRcp2.body);
  assert.equal(delRcp2.json().idempotency.replayed, true);
  assert.equal(delRcp2.json().deleted, true);

  // Rule upsert + DELETE /rules/:id with Idempotency-Key replay
  await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/rules`,
    payload: {
      id: 'rule-del-test',
      name: 'Rule thử xóa',
      eventType: 'device.telemetry',
      condition: { field: 'value', operator: 'greater_or_equal', value: 1 },
    },
  });
  const delRule1 = await app.inject({
    method: 'DELETE',
    url: `/api/stores/${storeId}/aolinks/rules/rule-del-test`,
    headers: { 'idempotency-key': 'idem-del-rule-1' },
  });
  assert.equal(delRule1.statusCode, 200, delRule1.body);
  assert.equal(delRule1.json().deleted, true);

  const delRule2 = await app.inject({
    method: 'DELETE',
    url: `/api/stores/${storeId}/aolinks/rules/rule-del-test`,
    headers: { 'idempotency-key': 'idem-del-rule-1' },
  });
  assert.equal(delRule2.statusCode, 200, delRule2.body);
  assert.equal(delRule2.json().idempotency.replayed, true);

  // Watchdog sweep Idempotency-Key replay
  const wd1 = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/uns/watchdogs/check`,
    headers: { 'idempotency-key': 'idem-wd-1' },
    payload: {},
  });
  assert.equal(wd1.statusCode, 200, wd1.body);
  const wd2 = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/uns/watchdogs/check`,
    headers: { 'idempotency-key': 'idem-wd-1' },
    payload: {},
  });
  assert.equal(wd2.statusCode, 200, wd2.body);
  assert.equal(wd2.json().idempotency.replayed, true);

  // Non-string action must return 400 validation_error
  const badActionRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/aolinks/safety/estop-all`,
    payload: { action: ['trip'] },
  });
  assert.equal(badActionRes.statusCode, 400);

  // Cashier role denied with 403 on P0-A endpoints
  const cashierSetup = setup({ role: 'cashier' });
  t.after(() => cashierSetup.app.close());
  const cashierStoreId = 'c65c2ea6-81db-4c65-9ab3-53f774bf6b31';
  const cashierEstop = await cashierSetup.app.inject({
    method: 'POST',
    url: `/api/stores/${cashierStoreId}/aolinks/safety/estop-all`,
    payload: { action: 'trip' },
  });
  assert.equal(cashierEstop.statusCode, 403);
  const cashierDelRcp = await cashierSetup.app.inject({
    method: 'DELETE',
    url: `/api/stores/${cashierStoreId}/aolinks/recipes/rcp-del-test`,
  });
  assert.equal(cashierDelRcp.statusCode, 403);

  // SSE stream opens with retry: 2000 directive before snapshot event
  const sseRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${storeId}/aolinks/events/stream?maxPolls=1&pollMs=100`,
  });
  assert.equal(sseRes.statusCode, 200, sseRes.body);
  assert.ok(sseRes.body.startsWith('retry: 2000\nevent: snapshot\n'), `unexpected SSE start: ${sseRes.body.slice(0, 80)}`);
});
