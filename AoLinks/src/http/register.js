'use strict';

const { randomUUID } = require('node:crypto');
const { dispatch, resolveTransport } = require('../core/engine');
const { writeRunLog } = require('../observability/run-log');

const MANAGEMENT_ROLES = new Set(['owner', 'manager']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class HostApiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function wrapEngineError(err) {
  const msg = String(err?.message || '');
  if (!err.statusCode) {
    if (msg.startsWith('emergency_stop_active:')) {
      err.statusCode = 409;
      err.code = 'emergency_stop_active';
    } else if (msg.startsWith('interlock_open:')) {
      err.statusCode = 409;
      err.code = 'interlock_open';
    } else if (msg.startsWith('driver_not_found:')) {
      err.statusCode = 404;
      err.code = 'driver_not_found';
    } else if (msg.startsWith('tag_not_found:')) {
      err.statusCode = 404;
      err.code = 'tag_not_found';
    } else if (msg.startsWith('invalid_dag_cycle:')) {
      err.statusCode = 400;
      err.code = 'invalid_dag_cycle';
    } else if (msg.startsWith('invalid_parameter:')) {
      err.statusCode = 400;
      err.code = 'invalid_parameter';
    } else if (err.code === 'InvalidArg' || msg.startsWith('invalid_message:')) {
      err.statusCode = 400;
      err.code = 'workflow_validation_error';
    }
  }
  return err;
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
    if (!UUID_PATTERN.test(storeId)) {
      throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    }
    const runId = randomUUID();
    const result = await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!MANAGEMENT_ROLES.has(membership.role)) {
        throw new HostApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý được chạy mô phỏng.');
      }
      let evaluatedEnvelope;
      try {
        evaluatedEnvelope = await dispatchMessage({
          version: 1,
          id: runId,
          kind: 'command',
          name: 'workflow.dry_run',
          payload: {
            workflow: request.body?.workflow,
            event: request.body?.event,
          },
        });
      } catch (err) {
        throw wrapEngineError(err);
      }
      if (evaluatedEnvelope?.version !== 1 || evaluatedEnvelope?.id !== runId
        || evaluatedEnvelope?.kind !== 'result'
        || evaluatedEnvelope?.name !== 'workflow.dry_run.result'
        || !evaluatedEnvelope?.payload || evaluatedEnvelope.payload.mode !== 'dry_run') {
        throw new Error('AoLinks engine returned an invalid command response.');
      }
      const evaluated = evaluatedEnvelope.payload;
      const occurredAt = new Date().toISOString();
      await client.query(
        `INSERT INTO automation_runs
           (id, store_id, actor_user_id, workflow_id, workflow_name, event_type, mode, status, result, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'dry_run', $7, $8::jsonb, $9)`,
        [
          runId,
          storeId,
          auth.userId,
          evaluated.workflow.id,
          evaluated.workflow.name,
          evaluated.eventType,
          evaluated.status,
          JSON.stringify(evaluated),
          occurredAt,
        ]
      );
      await recordRunLog({
        runId,
        workflowId: evaluated.workflow.id,
        status: evaluated.status,
        occurredAt,
      });
      return evaluated;
    });
    return reply.code(201).send({ runId, ...result });
  });

  // 2. Devices and Status Query Endpoint
  app.get('/api/stores/:storeId/aolinks/devices', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    if (!UUID_PATTERN.test(storeId)) {
      throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    }
    const result = await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!MANAGEMENT_ROLES.has(membership.role)) {
        throw new HostApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý được xem danh sách thiết bị.');
      }

      let healthEnvelope;
      try {
        healthEnvelope = await dispatchMessage({
          version: 1,
          id: randomUUID(),
          kind: 'query',
          name: 'engine.health',
          payload: {},
        });
      } catch (err) {
        throw wrapEngineError(err);
      }

      let listEnvelope;
      try {
        listEnvelope = await dispatchMessage({
          version: 1,
          id: randomUUID(),
          kind: 'query',
          name: 'device.list',
          payload: {},
        });
      } catch (err) {
        throw wrapEngineError(err);
      }

      const transport = resolveTransport(env);
      const engine = {
        ...(healthEnvelope?.payload || { status: 'ready', executionMode: 'dry_run' }),
        transport,
      };
      const devices = listEnvelope?.payload?.drivers || listEnvelope?.payload?.devices || [];

      let runs = [];
      try {
        const queryResult = await client.query(
          `SELECT id, workflow_id, workflow_name, event_type, mode, status, result, created_at
           FROM automation_runs
           WHERE store_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [storeId]
        );
        runs = queryResult?.rows || [];
      } catch {
        // Mock DBs or environments without PostgreSQL tables return empty list safely
        runs = [];
      }

      return { engine, devices, runs };
    });
    return reply.code(200).send(result);
  });

  // 3. Device Command Endpoint
  app.post('/api/stores/:storeId/aolinks/devices/command', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    if (!UUID_PATTERN.test(storeId)) {
      throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    }
    const body = request.body || {};
    const command = body.command;
    if (!command || typeof command !== 'string' || !command.trim()) {
      throw new HostApiError(400, 'validation_error', 'Lệnh điều khiển thiết bị không hợp lệ.');
    }
    const driverId = typeof body.driverId === 'string' && body.driverId.trim()
      ? body.driverId.trim()
      : 'sim-warehouse-01';
    const params = body.params && typeof body.params === 'object' ? body.params : {};

    const commandId = randomUUID();
    const result = await runWithStore(pool, auth.userId, storeId, async (_client, membership) => {
      if (!MANAGEMENT_ROLES.has(membership.role)) {
        throw new HostApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý được điều khiển thiết bị.');
      }
      let response;
      try {
        response = await dispatchMessage({
          version: 1,
          id: commandId,
          kind: 'command',
          name: 'device.command',
          payload: {
            driverId,
            command: command.trim(),
            params,
          },
        });
      } catch (err) {
        throw wrapEngineError(err);
      }

      if (response?.kind !== 'result' || response?.name !== 'device.command.result') {
        throw new Error('AoLinks engine returned an invalid command response.');
      }

      const occurredAt = new Date().toISOString();
      await recordRunLog({
        runId: commandId,
        workflowId: 'device.command',
        status: 'executed',
        occurredAt,
      });

      return {
        commandId,
        result: response.payload,
        events: response.events || [],
      };
    });
    return reply.code(200).send(result);
  });

  // 4. Automotive DAG Blueprint Endpoint
  app.get('/api/stores/:storeId/aolinks/orchestrator/blueprint', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    const storeId = request.params.storeId;
    if (!UUID_PATTERN.test(storeId)) {
      throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    }
    const result = await runWithStore(pool, auth.userId, storeId, async (_client, membership) => {
      if (!MANAGEMENT_ROLES.has(membership.role)) {
        throw new HostApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý được xem sơ đồ dây chuyền.');
      }
      let blueprintEnvelope;
      try {
        blueprintEnvelope = await dispatchMessage({
          version: 1,
          id: randomUUID(),
          kind: 'query',
          name: 'orchestrator.blueprint',
          payload: {},
        });
      } catch (err) {
        throw wrapEngineError(err);
      }
      if (blueprintEnvelope?.version !== 1
        || blueprintEnvelope?.kind !== 'result'
        || blueprintEnvelope?.name !== 'orchestrator.blueprint.result'
        || !blueprintEnvelope?.payload) {
        throw new Error('AoLinks engine returned an invalid blueprint response.');
      }
      return blueprintEnvelope.payload;
    });
    return reply.code(200).send(result);
  });

  // 5. Automotive Manufacturing DAG Orchestrator Run Endpoint
  app.post('/api/stores/:storeId/aolinks/orchestrator/automotive-runs', async (request, reply) => {
    const auth = await authenticateSession(pool, request);
    verifyCsrf(request, env);
    const storeId = request.params.storeId;
    if (!UUID_PATTERN.test(storeId)) {
      throw new HostApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    }
    if (request.body !== undefined && request.body !== null
      && (typeof request.body !== 'object' || Array.isArray(request.body))) {
      throw new HostApiError(400, 'invalid_parameter', 'Dữ liệu đầu vào phải là một đối tượng JSON.');
    }
    const payload = request.body && typeof request.body === 'object' ? request.body : {};
    const runId = randomUUID();

    const result = await runWithStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!MANAGEMENT_ROLES.has(membership.role)) {
        throw new HostApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý được vận hành dây chuyền ô tô.');
      }
      let evaluatedEnvelope;
      try {
        evaluatedEnvelope = await dispatchMessage({
          version: 1,
          id: runId,
          kind: 'command',
          name: 'orchestrator.run_automotive',
          payload,
        });
      } catch (err) {
        throw wrapEngineError(err);
      }

      if (evaluatedEnvelope?.version !== 1
        || evaluatedEnvelope?.id !== runId
        || evaluatedEnvelope?.kind !== 'result'
        || evaluatedEnvelope?.name !== 'orchestrator.run_automotive.result'
        || !evaluatedEnvelope?.payload) {
        throw new Error('AoLinks engine returned an invalid orchestrator response.');
      }

      const evaluated = evaluatedEnvelope.payload;
      const occurredAt = new Date().toISOString();
      const dbStatus = (evaluated.status === 'complete' && evaluated.withinToleranceAllRuns === true)
        ? 'matched'
        : 'not_matched';
      const workflowId = 'automotive_factory_v1';
      const workflowName = 'Dây chuyền Sản xuất Ô tô (18 Trạm · 6 Phân xưởng)';
      const eventType = `orchestrator.automotive.${evaluated.mode || 'zero_drift'}`.slice(0, 80);

      await client.query(
        `INSERT INTO automation_runs
           (id, store_id, actor_user_id, workflow_id, workflow_name, event_type, mode, status, result, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'dry_run', $7, $8::jsonb, $9)`,
        [
          runId,
          storeId,
          auth.userId,
          workflowId,
          workflowName,
          eventType,
          dbStatus,
          JSON.stringify(evaluated),
          occurredAt,
        ]
      );
      await recordRunLog({
        runId,
        workflowId,
        status: dbStatus,
        occurredAt,
      });
      return evaluated;
    });

    return reply.code(201).send({ runId, ...result });
  });
}

module.exports = { HostApiError, registerAoLinksRoutes };
