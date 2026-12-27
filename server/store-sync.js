'use strict';
const { createHash } = require('node:crypto');
const { authenticate, ApiError } = require('./auth');
const { withStore, UUID_PATTERN } = require('./db');

// Indexed tail, rather than a timestamp alone: concurrent transactions may
// commit out of timestamp order. Also reconcile periodically on the client.
async function storeRevision(client, storeId, member) {
  const { rows } = await client.query(
    'SELECT id FROM audit_events WHERE store_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT 32',
    [storeId]
  );
  return createHash('sha256').update(JSON.stringify([storeId, member.role, member.permissions,
    member.warehouse_scope_mode, member.warehouse_scope_ids, rows])).digest('hex');
}

function registerStoreSync(app, { pool }) {
  app.get('/api/stores/:storeId/sync-revision', async (request, reply) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    reply.header('Cache-Control', 'private, no-store');
    return withStore(pool, auth.userId, storeId, async (client, member) => {
      if (member.role === 'affiliate') throw new ApiError(403, 'forbidden', 'Không có quyền xem cửa hàng.');
      return { revision: await storeRevision(client, storeId, member) };
    });
  });
}
module.exports = { registerStoreSync, storeRevision };
