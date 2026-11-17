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

  // 3b. Atomic Store-Wide E-Stop Trip / Reset Endpoint
  app.post('/api/stores/:storeId/aolinks/safety/estop-all', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    const body = request.body === undefined || request.body === null ? {} : request.body;
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu lệnh an toàn phải là đối tượng JSON.');
    }
    if (body.action !== undefined && body.action !== null && typeof body.action !== 'string') {
      throw new HostApiError(400, 'validation_error', 'Hành động an toàn phải là chuỗi "trip" hoặc "reset".');
    }
    const action = body.action === undefined || body.action === null ? 'trip' : body.action.trim();
    if (!['trip', 'trip_estop', 'reset', 'reset_estop'].includes(action)) {
      throw new HostApiError(400, 'validation_error', 'Hành động an toàn chỉ hỗ trợ "trip" hoặc "reset".');
    }
    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
      throw new HostApiError(400, 'validation_error', 'Lý do an toàn phải là chuỗi văn bản.');
    }

    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được thao tác E-Stop toàn xưởng.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'safety.estop_all',
      payload: {
        action,
        ...(typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason.trim() } : {}),
      },
    });

    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'safety.estop_all.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid safety.estop_all response.');
    }

    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveCommandId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveCommandId,
      workflowId: 'safety.estop_all',
      status: replayed ? 'replayed' : String(response.payload.action || action),
      mode: 'safety_estop_all',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });

    return reply.code(200).send({
      commandId: effectiveCommandId,
      ...response.payload,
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

  // 8. Register Hardware / Simulator Device Profile Endpoint
  app.post('/api/stores/:storeId/aolinks/devices/register', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Cấu hình thiết bị phải là đối tượng JSON.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const spec = { ...body };
    delete spec.idempotencyKey;

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được khai báo cấu hình thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'driver.register_profile',
      payload: spec,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'driver.register_profile.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid register_profile response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: 'driver.register_profile',
      status: replayed ? 'replayed' : 'registered',
      mode: 'commissioning',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(replayed ? 200 : 201).send({
      profile: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 9. Connect / Disconnect Device Driver Endpoint
  app.post('/api/stores/:storeId/aolinks/devices/connection', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Yêu cầu kết nối phải là đối tượng JSON.');
    }
    const driverId = typeof body.driverId === 'string' ? body.driverId.trim() : '';
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    if (!driverId || (action !== 'connect' && action !== 'disconnect')) {
      throw new HostApiError(
        400,
        'validation_error',
        'Cần driverId hợp lệ và action là "connect" hoặc "disconnect".',
      );
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const commandName = action === 'connect' ? 'driver.connect' : 'driver.disconnect';

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được đóng/ngắt kết nối thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: commandName,
      payload: { driverId },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== `${commandName}.result`
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid connection response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: commandName,
      status: replayed ? 'replayed' : String(response.payload.status || action),
      mode: 'commissioning',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 10. Direct Device Tag Read & Write Endpoints
  app.post('/api/stores/:storeId/aolinks/devices/tags/read', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body || {};
    const driverId = typeof body.driverId === 'string' ? body.driverId.trim() : '';
    const tag = typeof body.tag === 'string' ? body.tag.trim() : '';
    if (!driverId || !tag) {
      throw new HostApiError(400, 'validation_error', 'Thiếu driverId hoặc tag.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được đọc tag thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'device.read_tag',
      payload: { driverId, tag },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'device.read_tag.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid read_tag response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/devices/tags/write', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body || {};
    const driverId = typeof body.driverId === 'string' ? body.driverId.trim() : '';
    const tag = typeof body.tag === 'string' ? body.tag.trim() : '';
    if (!driverId || !tag || body.value === undefined) {
      throw new HostApiError(400, 'validation_error', 'Thiếu driverId, tag hoặc value.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được ghi tag thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'device.write_tag',
      payload: { driverId, tag, value: body.value },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'device.write_tag.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid write_tag response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: 'device.write_tag',
      status: replayed ? 'replayed' : 'written',
      mode: 'device_command',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      ...response.payload,
      events: response.events || [],
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 11. Automation Rule Reactor Management & Event Evaluation Endpoints
  app.get('/api/stores/:storeId/aolinks/rules', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem quy tắc tự động hóa.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'rule.list',
      payload: {},
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'rule.list.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid rule.list response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/rules', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Quy tắc tự động phải là đối tượng JSON.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const ruleSpec = { ...body };
    delete ruleSpec.idempotencyKey;

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được cấu hình quy tắc tự động hóa.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'rule.upsert',
      payload: ruleSpec,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'rule.upsert.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid rule.upsert response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `rule:${response.payload.id}`,
      status: replayed ? 'replayed' : 'saved',
      mode: 'rule_config',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(replayed ? 200 : 201).send({
      rule: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  app.delete('/api/stores/:storeId/aolinks/rules/:ruleId', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const ruleId = String(request.params.ruleId || '').trim();
    if (!ruleId) {
      throw new HostApiError(400, 'validation_error', 'Mã quy tắc không hợp lệ.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xóa quy tắc tự động hóa.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'rule.delete',
      payload: { id: ruleId },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'rule.delete.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid rule.delete response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `rule:${ruleId}`,
      status: replayed ? 'replayed' : (response.payload.deleted ? 'deleted' : 'not_found'),
      mode: 'rule_config',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  app.post('/api/stores/:storeId/aolinks/rules/evaluate-event', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu kiểm tra sự kiện phải là đối tượng JSON.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được kiểm thử điều kiện sự kiện.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'command',
      name: 'workflow.evaluate_device_event',
      payload: {
        workflow: body.workflow,
        event: body.event,
      },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'workflow.evaluate_device_event.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid evaluate_device_event response.');
    }
    return reply.code(200).send(response.payload);
  });

  // 12. Real-Time Server-Sent Events (SSE) Stream for Hardware & Rule Telemetry
  app.get('/api/stores/:storeId/aolinks/events/stream', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    const rawSince = request.query?.sinceSeq ?? request.headers?.['last-event-id'];
    let cursorSeq = parseNonNegativeSafeInt(rawSince, 0, {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      label: 'sinceSeq',
    });
    const pollMs = parseNonNegativeSafeInt(request.query?.pollMs, 1000, {
      min: 100,
      max: 5000,
      label: 'pollMs',
    });
    const maxDurationMs = parseNonNegativeSafeInt(request.query?.maxDurationMs, 30_000, {
      min: 100,
      max: 300_000,
      label: 'maxDurationMs',
    });
    const maxPolls = request.query?.maxPolls !== undefined
      ? parseNonNegativeSafeInt(request.query.maxPolls, 1, {
        min: 1,
        max: 600,
        label: 'maxPolls',
      })
      : null;

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được theo dõi luồng sự kiện thời gian thực.',
    );

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    let pollCount = 0;
    let timer = null;
    const deadlineAt = Date.now() + maxDurationMs;

    const closeStream = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (!raw.writableEnded) {
        raw.end();
      }
    };

    request.raw.on('close', closeStream);
    raw.on('error', closeStream);

    const pumpOnce = async () => {
      if (closed || raw.writableEnded || raw.destroyed) return;
      pollCount += 1;
      try {
        const pollRes = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
          version: 1,
          id: randomUUID(),
          kind: 'query',
          name: 'events.poll',
          payload: { sinceSeq: cursorSeq, limit: 100 },
        });
        if (closed || raw.writableEnded || raw.destroyed) return;

        const events = pollRes?.payload?.events || [];
        const latestSeq = Number(pollRes?.payload?.latestSeq || cursorSeq);
        if (pollCount === 1) {
          raw.write(`retry: 2000\nevent: snapshot\nid: ${cursorSeq}\ndata: ${JSON.stringify({ sinceSeq: cursorSeq, latestSeq, count: events.length })}\n\n`);
        }
        for (const item of events) {
          if (closed || raw.writableEnded || raw.destroyed) return;
          raw.write(`event: device_event\nid: ${item.seq}\ndata: ${JSON.stringify(item)}\n\n`);
          if (item.seq > cursorSeq) {
            cursorSeq = item.seq;
          }
        }
        if (events.length < 100 && latestSeq > cursorSeq) {
          cursorSeq = latestSeq;
        }
        if (events.length === 0 && pollCount > 1 && !raw.writableEnded && !raw.destroyed) {
          raw.write(`: heartbeat ${latestSeq}\n\n`);
        }
      } catch (err) {
        if (!closed && !raw.writableEnded && !raw.destroyed) {
          raw.write(`event: stream_error\ndata: ${JSON.stringify({ code: err?.code || 'stream_error', message: err?.message || 'Event poll failed' })}\n\n`);
        }
        closeStream();
        return;
      }

      if (closed || raw.writableEnded || raw.destroyed || (maxPolls !== null && pollCount >= maxPolls) || Date.now() >= deadlineAt) {
        closeStream();
        return;
      }
      timer = setTimeout(pumpOnce, pollMs);
    };

    await pumpOnce();
  });

  // 13. Statistical Process Control (SPC / Six-Sigma Cp & Cpk) + Edge Predictive Drift Endpoint
  app.post('/api/stores/:storeId/aolinks/analytics/spc', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu SPC phải là đối tượng JSON.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được phân tích SPC/Cpk dây chuyền.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'command',
      name: 'analytics.evaluate_spc',
      payload: body,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'analytics.evaluate_spc.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid analytics.evaluate_spc response.');
    }
    return reply.code(200).send(response.payload);
  });

  // 14. ISA-95 Unified Namespace (UNS) & Birth Certificate Endpoints
  app.get('/api/stores/:storeId/aolinks/uns', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem Unified Namespace.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'uns.list',
      payload: {},
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'uns.list.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid uns.list response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/uns/bind', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Cấu hình ánh xạ UNS phải là đối tượng JSON.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được ánh xạ tag vào Unified Namespace.',
    );

    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const bindingSpec = { ...body };
    delete bindingSpec.idempotencyKey;
    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'uns.bind_tag',
      payload: bindingSpec,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'uns.bind_tag.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid uns.bind_tag response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: 'uns.bind_tag',
      status: replayed ? 'replayed' : 'bound',
      mode: 'commissioning',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(replayed ? 200 : 201).send({
      binding: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 15. Edge RBE Deadband Tag Historian Endpoints
  app.get('/api/stores/:storeId/aolinks/historian', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const sinceSeq = parseNonNegativeSafeInt(request.query?.sinceSeq, 0, {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      label: 'sinceSeq',
    });
    const limit = parseNonNegativeSafeInt(request.query?.limit, 100, {
      min: 1,
      max: 500,
      label: 'limit',
    });
    const unsPath = typeof request.query?.unsPath === 'string' && request.query.unsPath.trim()
      ? request.query.unsPath.trim()
      : undefined;

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được truy vấn dữ liệu Historian.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'historian.query',
      payload: { ...(unsPath ? { unsPath } : {}), sinceSeq, limit },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'historian.query.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid historian.query response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/historian/record', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Mẫu dữ liệu Historian phải là đối tượng JSON.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được ghi mẫu Historian.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'command',
      name: 'historian.record',
      payload: body,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'historian.record.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid historian.record response.');
    }
    return reply.code(200).send(response.payload);
  });

  // 16. ISA-18.2 Industrial Alarm Lifecycle Endpoints
  app.get('/api/stores/:storeId/aolinks/alarms', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem danh sách cảnh báo công nghiệp.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'alarm.list',
      payload: {},
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'alarm.list.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid alarm.list response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/alarms/:alarmId/ack', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const alarmId = String(request.params.alarmId || '').trim();
    if (!alarmId) {
      throw new HostApiError(400, 'validation_error', 'Mã cảnh báo không hợp lệ.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xác nhận (ACK) cảnh báo.',
    );

    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'alarm.acknowledge',
      payload: { id: alarmId, actor: auth.userId },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'alarm.acknowledge.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid alarm.acknowledge response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `alarm:${alarmId}`,
      status: replayed ? 'replayed' : String(response.payload.state || 'acked'),
      mode: 'alarm_ops',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      alarm: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  app.post('/api/stores/:storeId/aolinks/alarms/:alarmId/shelve', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const alarmId = String(request.params.alarmId || '').trim();
    if (!alarmId) {
      throw new HostApiError(400, 'validation_error', 'Mã cảnh báo không hợp lệ.');
    }
    const durationSec = parseNonNegativeSafeInt(request.body?.durationSec, 900, {
      min: 60,
      max: 86_400,
      label: 'durationSec',
    });
    const idempotencyKey = extractIdempotencyKey(request);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được tạm hoãn (Shelve) cảnh báo.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'alarm.shelve',
      payload: { id: alarmId, actor: auth.userId, durationSec },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'alarm.shelve.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid alarm.shelve response.');
    }
    return reply.code(200).send({
      alarm: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 17. Edge Store-and-Forward (SnF) Buffer Peek & Flush Ack Endpoints
  app.get('/api/stores/:storeId/aolinks/snf', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const limit = parseNonNegativeSafeInt(request.query?.limit, 100, {
      min: 1,
      max: 200,
      label: 'limit',
    });

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem hàng đợi Store-and-Forward.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'snf.peek',
      payload: { limit },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'snf.peek.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid snf.peek response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/snf/ack', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const upToSeq = parseNonNegativeSafeInt(request.body?.upToSeq, undefined, {
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      label: 'upToSeq',
    });
    if (upToSeq === undefined) {
      throw new HostApiError(400, 'invalid_parameter', 'Thiếu upToSeq hợp lệ.');
    }

    const idempotencyKey = extractIdempotencyKey(request);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xác nhận giải phóng bộ đệm Store-and-Forward.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'snf.ack',
      payload: { upToSeq },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'snf.ack.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid snf.ack response.');
    }
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 18. Read-Only Main Dashboard Overview Endpoint (Zero Physical Actuation)
  app.get('/api/stores/:storeId/aolinks/overview', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem tổng quan tự động hóa.',
    );

    const overviewEnvelope = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'engine.overview',
      payload: {},
    });
    if (overviewEnvelope?.version !== 1
      || overviewEnvelope?.kind !== 'result'
      || overviewEnvelope?.name !== 'engine.overview.result'
      || !overviewEnvelope?.payload) {
      throw new Error('AoLinks engine returned an invalid engine.overview response.');
    }

    const recentRuns = await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
      assertManagementRole(membership, 'Chỉ chủ cửa hàng hoặc quản lý được xem tổng quan tự động hóa.');
      try {
        const res = await client.query(
          `SELECT id, workflow_id, workflow_name, event_type, status, created_at
           FROM automation_runs
           WHERE store_id = $1
           ORDER BY created_at DESC
           LIMIT 5`,
          [storeId],
        );
        return res?.rows || [];
      } catch (err) {
        if (err?.code === '42P01' || String(err?.message || '').includes('does not exist')) {
          return [];
        }
        throw err;
      }
    });

    const payload = overviewEnvelope.payload;
    return reply.code(200).send({
      ...payload,
      engine: {
        ...(payload.engine || { status: 'ready', executionMode: 'dry_run' }),
        transport: resolveTransport(env),
      },
      recentRuns,
    });
  });

  // 19. ISA-88 Versioned Recipe Governance Endpoints
  app.get('/api/stores/:storeId/aolinks/recipes', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem công thức sản xuất.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'recipe.list',
      payload: {},
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'recipe.list.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid recipe.list response.');
    }
    return reply.code(200).send(response.payload);
  });

  app.post('/api/stores/:storeId/aolinks/recipes', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Công thức sản xuất phải là đối tượng JSON.');
    }

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được lưu công thức sản xuất.',
    );

    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();
    const recipeSpec = { ...body };
    delete recipeSpec.idempotencyKey;
    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'recipe.upsert',
      payload: recipeSpec,
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'recipe.upsert.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid recipe.upsert response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `recipe:${response.payload.id || 'unknown'}`,
      status: replayed ? 'replayed' : `v${response.payload.version || 1}`,
      mode: 'recipe_governance',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(replayed ? 200 : 201).send({
      recipe: response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  app.delete('/api/stores/:storeId/aolinks/recipes/:recipeId', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const recipeId = String(request.params.recipeId || '').trim();
    if (!recipeId) {
      throw new HostApiError(400, 'validation_error', 'Mã công thức không hợp lệ.');
    }
    const idempotencyKey = extractIdempotencyKey(request);
    const reqId = randomUUID();

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xóa công thức sản xuất.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'recipe.delete',
      payload: { id: recipeId },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'recipe.delete.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid recipe.delete response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `recipe:${recipeId}`,
      status: replayed ? 'replayed' : (response.payload.deleted ? 'deleted' : 'not_found'),
      mode: 'recipe_governance',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 20. Recipe Execution & Lot Genealogy Traceability
  app.post('/api/stores/:storeId/aolinks/recipes/:recipeId/execute', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const recipeId = String(request.params.recipeId || '').trim();
    if (!recipeId) {
      throw new HostApiError(400, 'validation_error', 'Mã công thức không hợp lệ.');
    }
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu thực thi công thức phải là đối tượng JSON.');
    }
    const idempotencyKey = extractIdempotencyKey(request);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được nạp công thức xuống dây chuyền.',
    );

    const reqId = randomUUID();
    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: reqId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'recipe.execute',
      payload: {
        recipeId,
        lotId: body.lotId,
        actor: auth.userId,
        dryRunOnly: Boolean(body.dryRunOnly),
      },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'recipe.execute.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid recipe.execute response.');
    }
    const replayed = Boolean(response.idempotency?.replayed);
    const effectiveId = replayed && response.id ? response.id : reqId;
    await recordRunLog({
      runId: effectiveId,
      workflowId: `recipe.execute:${recipeId}`,
      status: replayed ? 'replayed' : String(response.payload.lot?.status || 'executed'),
      mode: body.dryRunOnly ? 'dry_run' : 'live_recipe',
      storeId,
      actorUserId: auth.userId,
      occurredAt: new Date().toISOString(),
    });
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });

  // 21. Lot / Batch Genealogy Traceability Endpoint
  app.get('/api/stores/:storeId/aolinks/lots', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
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
      'Chỉ chủ cửa hàng hoặc quản lý được xem truy xuất nguồn gốc lô sản xuất.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'lot.list',
      payload: { limit },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'lot.list.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid lot.list response.');
    }
    return reply.code(200).send(response.payload);
  });

  // 22. Equipment Reliability (MTBF / MTTR / Alarm Pareto) Analytics
  app.get('/api/stores/:storeId/aolinks/analytics/reliability', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const windowMs = parseNonNegativeSafeInt(request.query?.windowMs, 86_400_000, {
      min: 1_000,
      max: Number.MAX_SAFE_INTEGER,
      label: 'windowMs',
    });
    const downtimeCostVndPerMinute = request.query?.downtimeCostVndPerMinute !== undefined
      ? parseNonNegativeSafeInt(request.query.downtimeCostVndPerMinute, 0, {
        min: 0,
        max: 1_000_000_000,
        label: 'downtimeCostVndPerMinute',
      })
      : undefined;

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được xem chỉ số tin cậy thiết bị (MTBF/MTTR).',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      kind: 'query',
      name: 'analytics.reliability',
      payload: {
        windowMs,
        ...(downtimeCostVndPerMinute !== undefined ? { downtimeCostVndPerMinute } : {}),
      },
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'analytics.reliability.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid analytics.reliability response.');
    }
    return reply.code(200).send(response.payload);
  });

  // 23. UNS Watchdog Heartbeat & DDEATH Sweep Endpoint
  app.post('/api/stores/:storeId/aolinks/uns/watchdogs/check', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    assertValidStoreId(storeId);
    const body = request.body === undefined || request.body === null ? {} : request.body;
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new HostApiError(400, 'validation_error', 'Dữ liệu kiểm tra watchdog phải là đối tượng JSON.');
    }
    const referenceNowMs = body.referenceNowMs !== undefined && body.referenceNowMs !== null
      ? parseNonNegativeSafeInt(body.referenceNowMs, 0, {
        min: 0,
        max: Number.MAX_SAFE_INTEGER,
        label: 'referenceNowMs',
      })
      : undefined;
    const idempotencyKey = extractIdempotencyKey(request);

    await authorizeStoreRole(
      pool,
      runWithStore,
      auth.userId,
      storeId,
      'Chỉ chủ cửa hàng hoặc quản lý được kiểm tra watchdog thiết bị.',
    );

    const response = await dispatchStoreEnvelope(dispatchMessage, env, storeId, {
      version: 1,
      id: randomUUID(),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: 'command',
      name: 'uns.check_watchdogs',
      payload: referenceNowMs !== undefined ? { referenceNowMs } : {},
    });
    if (response?.version !== 1
      || response?.kind !== 'result'
      || response?.name !== 'uns.check_watchdogs.result'
      || !response?.payload) {
      throw new Error('AoLinks engine returned an invalid uns.check_watchdogs response.');
    }
    return reply.code(200).send({
      ...response.payload,
      ...(response.idempotency ? { idempotency: response.idempotency } : {}),
    });
  });
}

module.exports = { HostApiError, registerAoLinksRoutes };
