'use strict';

const { randomUUID } = require('node:crypto');
const { dispatch } = require('../core/engine');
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
      const evaluatedEnvelope = await dispatchMessage({
        version: 1,
        id: runId,
        kind: 'command',
        name: 'workflow.dry_run',
        payload: {
          workflow: request.body?.workflow,
          event: request.body?.event,
        },
      });
      if (evaluatedEnvelope.version !== 1 || evaluatedEnvelope.id !== runId
        || evaluatedEnvelope.kind !== 'result'
        || evaluatedEnvelope.name !== 'workflow.dry_run.result'
        || !evaluatedEnvelope.payload || evaluatedEnvelope.payload.mode !== 'dry_run') {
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
}

module.exports = { HostApiError, registerAoLinksRoutes };
