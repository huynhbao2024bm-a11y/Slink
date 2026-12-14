'use strict';

const { ApiError } = require('./auth');

/**
 * Blocks financial, order, purchase, return, and cashbook mutations when the target YYYY-MM period is locked.
 */
async function assertPeriodOpen(client, storeId, occurredAt = null) {
  const res = await client.query(
    `SELECT f.period_month
     FROM finance_period_locks f
     JOIN stores s ON s.id = f.store_id
     WHERE f.store_id = $1
       AND f.locked = true
       AND f.period_month = to_char(
         COALESCE($2::timestamptz, NULLIF(current_setting('app.offline_occurred_at', true), '')::timestamptz, now())
         AT TIME ZONE COALESCE(NULLIF(s.timezone, ''), 'Asia/Ho_Chi_Minh'),
         'YYYY-MM'
       )
     LIMIT 1`,
    [storeId, occurredAt || null]
  );
  if (res.rowCount) {
    throw new ApiError(409, 'period_locked', `Kỳ kế toán ${res.rows[0].period_month} đã khóa. Hãy mở lại kỳ trước khi ghi hoặc sửa chứng từ.`);
  }
}

module.exports = { assertPeriodOpen };
