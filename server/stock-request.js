'use strict';

const { ApiError } = require('./auth');

function requireKey(request) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 16 || key.length > 200) throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn. Hãy thử lại.');
  return key;
}

async function reserveIdempotency(client, storeId, actorId, key, digest) {
  const inserted = await client.query(
    `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
    [storeId, actorId, key, digest]
  );
  if (inserted.rowCount) return null;
  const previous = await client.query(
    `SELECT request_hash, response_status, response_body FROM idempotency_records
     WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
    [storeId, actorId, key]
  );
  const record = previous.rows[0];
  if (!record || !Buffer.from(record.request_hash).equals(digest)) throw new ApiError(409, 'idempotency_conflict', 'Mã thao tác đã được dùng cho nội dung khác.');
  if (!record.response_status || !record.response_body) throw new ApiError(409, 'request_in_progress', 'Thao tác đang được xử lý. Hãy kiểm tra lại sau.');
  return { status: record.response_status, body: record.response_body, replayed: true };
}

async function saveResponse(client, storeId, actorId, key, status, body) {
  await client.query(
    `UPDATE idempotency_records SET response_status = $4, response_body = $5::jsonb, completed_at = now()
     WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
    [storeId, actorId, key, status, JSON.stringify(body)]
  );
}

function finish(reply, outcome) {
  if (outcome.replayed) reply.header('idempotent-replayed', 'true');
  return reply.code(outcome.status).send(outcome.body);
}

module.exports = { requireKey, reserveIdempotency, saveResponse, finish };
