'use strict';

const { randomUUID } = require('node:crypto');
const { dispatch, normalizeEngineError, resolveTransport } = require('../core/engine');
const { writeRunLog } = require('../observability/run-log');

const MANAGEMENT_ROLES = new Set(['owner', 'manager']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

class HostApiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function wrapEngineError(err) {
  return err?.statusCode ? err : normalizeEngineError(err);
}

function assertValidStoreId(storeId) {
  if (!UUID_PATTERN.test(storeId)) {
    throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
  }
}

function assertManagementRole(membership, message) {
  if (!MANAGEMENT_ROLES.has(membership?.role)) {
    throw new HostApiError(403, 'forbidden', message);
  }
}

function extractIdempotencyKey(request) {
  const headerVal = request.headers?.['idempotency-key'];
  const bodyVal = request.body && typeof request.body === 'object' && !Array.isArray(request.body)
    ? request.body.idempotencyKey
    : undefined;
  const raw = headerVal !== undefined ? headerVal : bodyVal;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !IDEMPOTENCY_PATTERN.test(raw.trim())) {
    throw new HostApiError(400, 'invalid_parameter', 'Mã Idempotency-Key không hợp lệ.');
  }
  return raw.trim();
}

function parseNonNegativeSafeInt(raw, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, label }) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new HostApiError(400, 'invalid_parameter', `Tham số ${label} không hợp lệ.`);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      throw new HostApiError(400, 'invalid_parameter', `Tham số ${label} nằm ngoài giới hạn [${min}..${max}].`);
    }
    return parsed;
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= min && raw <= max) {
    return raw;
  }
  throw new HostApiError(400, 'invalid_parameter', `Tham số ${label} không hợp lệ.`);
}

async function dispatchStoreEnvelope(dispatchMessage, env, storeId, envelope) {
  try {
    return await dispatchMessage({ ...envelope, storeId }, env);
  } catch (err) {
    throw wrapEngineError(err);
  }
}

async function authorizeStoreRole(pool, runWithStore, userId, storeId, message) {
  return runWithStore(pool, userId, storeId, async (_client, membership) => {
    assertManagementRole(membership, message);
    return { role: membership.role };
  });
}

function registerAoLinksRoutes(app, {
  pool,
  env,
  authenticateSession,
  verifyCsrf,
  runWithStore,
  dispatchMessage = dispatch,
  recordRunLog = writeRunLog,
} = {}) {
  if (!pool || !env || typeof authenticateSession !== 'function'
    || typeof verifyCsrf !== 'function' || typeof runWithStore !== 'function'
    || typeof dispatchMessage !== 'function' || typeof recordRunLog !== 'function') {
    throw new Error('AoLinks host adapters for database, authentication, authorization, CSRF, dispatch, and logging are required.');
  }

  // 1. Dry Run Endpoint
  app.post('/api/stores/:storeId/aolinks/dry-runs', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được chạy mô phỏng.',
    );

    const evaluatedEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'workflow.dry_run',
      payload: {
        workflow: request.body?.workflow,
        event: request.body?.event,
      },
    });
    if (evaluatedEnvelope?.version !== 1
      || evaluatedEnvelope?.kind !== 'result'
      || evaluatedEnvelope?.name !== 'workflow.dry_run.result'
      || !evaluatedEnvelope?.payload || evaluatedEnvelope.payload.mode !== 'dry_run') {
      throw new Error('AoLinks engine returned an invalid command response.');
    }
    const replayed = Boolean(evaluatedEnvelope.idempotency?.replayed);
    const effectiveRunId = replayed && evaluatedEnvelope.id ? evaluatedEnvelope.id : reqId;
    const evaluated = evaluatedEnvelope.payload;
    const occurredAt = new Date().toISOString();

    if (!replayed) {
      await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
        assertManagementRole(membership, 'Chỉ chủ cửa hàng hoặc quản lý được chạy mô phỏng.');
        await client.query(
          `INSERT INTO automation_runs
             (id, store_id, actor_user_id, workflow_id, workflow_name, event_type, mode, status, result, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'dry_run', $7, $8::jsonb, $9)`,
          [
            effectiveRunId,
            storeId,
            auth.userId,
            evaluated.workflow.id,
            evaluated.workflow.name,
            evaluated.eventType,
            evaluated.status,
            JSON.stringify(evaluated),
            occurredAt,
          ],
        );
      });
    }

    await recordRunLog({
      runId: effectiveRunId,
      workflowId: evaluated.workflow.id,
      status: replayed ? 'replayed' : evaluated.status,
      mode: 'dry_run',
      storeId,
      actorUserId: auth.userId,
      occurredAt,
    });

    return reply.code(replayed ? 200 : 201).send({
      runId: effectiveRunId,
      ...evaluated,
      ...(evaluatedEnvelope.idempotency ? { idempotency: evaluatedEnvelope.idempotency } : {}),
    });
  });

  // 2. Devices and Status Query Endpoint (single IPC roundtrip + slim JSONB projection)
  app.get('/api/stores/:storeId/aolinks/devices', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem danh sách thiết bị.',
    );

    const listEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'device.list',
      payload: {},
    });

    const engine = {
      ...(listEnvelope?.payload?.engine || { status: 'ready', executionMode: 'dry_run' }),
      transport: resolveTransport(env),
    };
    const devices = listEnvelope?.payload?.drivers || listEnvelope?.payload?.devices || [];

    const runs = await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
      assertManagementRole(membership, 'Chỉ chủ cửa hàng hoặc quản lý được xem danh sách thiết bị.');
      try {
        const queryResult = await client.query(
          `SELECT id, workflow_id, workflow_name, event_type, mode, status,
                  jsonb_build_object('pipelineId', result->'pipelineId', 'mode', result->'mode') AS result,
                  created_at
           FROM automation_runs
           WHERE store_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [storeId],
        );
        return queryResult?.rows || [];
      } catch (err) {
        if (err?.code === '42P01' || String(err?.message || '').includes('does not exist')) {
          return [];
        }
        throw err;
      }
    });

    return reply.code(200).send({ engine, devices, runs });
  });

  // 3. Device Command Endpoint
  app.post('/api/stores/:storeId/aolinks/devices/command', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    const body = request.body || {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu lệnh phải là một đối tượng JSON.');
    }
    const command = body.command;
    if (!command || typeof command !== 'string' || !command.trim()) {
      throw new HostApiError(400, 'validation_error', 'Lệnh điều khiển thiết bị không hợp lệ.');
    }
    if (body.driverId !== undefined && (typeof body.driverId !== 'string' || !body.driverId.trim())) {
      throw new HostApiError(400, 'validation_error', 'Mã driverId không hợp lệ.');
    }
    if (body.params !== undefined && body.params !== null && (typeof body.params !== 'object' || Array.isArray(body.params))) {
      throw new HostApiError(400, 'validation_error', 'Tham số params phải là một đối tượng JSON.');
    }

    const driverId = typeof body.driverId === 'string' ? body.driverId.trim() : 'sim-warehouse-01';
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được điều khiển thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'device.command',
      payload: {
        driverId,
        command: command.trim(),
        params,
      },
    });

    if (response?.kind !== 'result' || response?.name !== 'device.command.result') {
      throw new Error('AoLinks engine returned an invalid command response.');
    }

    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveCommandId = replayed && response.id ? response.id : reqId;
    const occurredAt = new Date().toISOString();

    await recordRunLog({
      runId: effectiveCommandId,
      workflowId: 'device.command',
      status: replayed ? 'replayed' : 'executed',
      mode: 'device_command',
      storeId,
      actorUserId: auth.userId,
      occurredAt,
    });

    return reply.code(200).send({
      commandId: effectiveCommandId,
      result: response.payload,
      events: response.events || [],
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 4. Automotive DAG Blueprint Endpoint
  app.get('/api/stores/:storeId/aolinks/orchestrator/blueprint', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem sơ đồ dây chuyền.',
    );

    const blueprintEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'orchestrator.blueprint',
      payload: {},
    });
    if (blueprintEnvelope?.version !== 1
      || blueprintEnvelope?.kind !== 'result'
      || blueprintEnvelope?.name !== 'orchestrator.blueprint.result'
      || !blueprintEnvelope?.payload) {
      throw new Error('AoLinks engine returned an invalid blueprint response.');
    }
    return reply.code(200).send(blueprintEnvelope.payload);
  });

  async function handleOrchestratorBatchRoute(request, reply, {
    envelopeName,
    expectedResultName,
    defaultWorkflowId,
    defaultWorkflowName,
    eventTypePrefix,
    forbiddenMessage,
  }) {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    if (request.body !== undefined && request.body !== null
      && (typeof request.body !== 'object' || Array.isArray(request.body))) {
      throw new HostApiError(400, 'invalid_parameter', 'Dữ liệu đầu vào phải là một đối tượng JSON.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const rawBody = request.body && typeof request.body === 'object' ? { ...request.body } : {};
    delete rawBody.idempotencyKey;
    const reqId = randomUUID();

    await authorizeStoreRole(pool, runWithStore, auth.userId, storeId, forbiddenMessage);

    const evaluatedEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: envelopeName,
      payload: rawBody,
    });

    if (evaluatedEnvelope?.version !== 1
      || evaluatedEnvelope?.kind !== 'result'
      || evaluatedEnvelope?.name !== expectedResultName
      || !evaluatedEnvelope?.payload) {
      throw new Error('AoLinks engine returned an invalid orchestrator response.');
    }

    const replayed = Boolean(evaluatedEnvelope.idempotency?.replayed);
    const effectiveRunId = replayed && evaluatedEnvelope.id ? evaluatedEnvelope.id : reqId;
    const evaluated = evaluatedEnvelope.payload;
    const occurredAt = new Date().toISOString();
    const dbStatus = (evaluated.status === 'complete' && evaluated.withinToleranceAllRuns === true)
      ? 'matched'
      : 'not_matched';
    const workflowId = String(evaluated.pipelineId || defaultWorkflowId).slice(0, 80);
    const workflowName = String(evaluated.nameVi || evaluated.pipelineId || defaultWorkflowName).slice(0, 120);
    const eventType = `${eventTypePrefix}.${evaluated.mode || 'zero_drift'}`.slice(0, 80);

    if (!replayed) {
      await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
        assertManagementRole(membership, forbiddenMessage);
        await client.query(
          `INSERT INTO automation_runs
             (id, store_id, actor_user_id, workflow_id, workflow_name, event_type, mode, status, result, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'dry_run', $7, $8::jsonb, $9)`,
          [
            effectiveRunId,
            storeId,
            auth.userId,
            workflowId,
            workflowName,
            eventType,
            dbStatus,
            JSON.stringify(evaluated),
            occurredAt,
          ],
        );
      });
    }

    await recordRunLog({
      runId: effectiveRunId,
      workflowId,
      status: replayed ? 'replayed' : dbStatus,
      mode: 'dry_run',
      storeId,
      actorUserId: auth.userId,
      occurredAt,
    });

    return reply.code(replayed ? 200 : 201).send({
      runId: effectiveRunId,
      ...evaluated,
      ...(evaluatedEnvelope.idempotency ? { idempotency: evaluatedEnvelope.idempotency } : {}),
    });
  }

  // 5. Automotive Manufacturing DAG Orchestrator Run Endpoint
  app.post('/api/stores/:storeId/aolinks/orchestrator/automotive-runs', async (request, reply) => (
    handleOrchestratorBatchRoute(request, reply, {
      envelopeName: 'orchestrator.run_automotive',
      expectedResultName: 'orchestrator.run_automotive.result',
      defaultWorkflowId: 'automotive_factory_v1',
      defaultWorkflowName: 'Dây chuyền Sản xuất Ô tô (18 Trạm · 6 Phân xưởng)',
      eventTypePrefix: 'orchestrator.automotive',
      forbiddenMessage: 'Chỉ chủ cửa hàng hoặc quản lý được vận hành dây chuyền ô tô.',
    })
  ));

  // 6. Custom Industrial DAG Orchestrator Run Endpoint
  app.post('/api/stores/:storeId/aolinks/orchestrator/dag-runs', async (request, reply) => (
    handleOrchestratorBatchRoute(request, reply, {
      envelopeName: 'orchestrator.run_dag',
      expectedResultName: 'orchestrator.run_dag.result',
      defaultWorkflowId: 'custom_dag',
      defaultWorkflowName: 'Dây chuyền DAG Tùy chỉnh AoLinks',
      eventTypePrefix: 'orchestrator.dag',
      forbiddenMessage: 'Chỉ chủ cửa hàng hoặc quản lý được vận hành dây chuyền DAG.',
    })
  ));

  // 7. Buffered Hardware / Simulator Event Polling Endpoint
  app.get('/api/stores/:storeId/aolinks/events', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const sinceSeq = parseNonNegativeSafeInt(request.query?.sinceSeq, 0, {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      label: 'sinceSeq',
    });
    const limit = parseNonNegativeSafeInt(request.query?.limit, 50, {
      min: 1,
      max: 200,
      label: 'limit',
    });

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem sự kiện thiết bị.',
    );

    const eventsEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'events.poll',
      payload: { sinceSeq, limit },
    });
    if (eventsEnvelope?.version !== 1
      || eventsEnvelope?.kind !== 'result'
      || eventsEnvelope?.name !== 'events.poll.result'
      || !eventsEnvelope?.payload) {
      throw new Error('AoLinks engine returned an invalid events response.');
    }
    return reply.code(200).send(eventsEnvelope.payload);
  });
}

module.exports = { HostApiError, registerAoLinksRoutes };
