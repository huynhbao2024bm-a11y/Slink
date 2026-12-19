const { Pool } = require('pg');
const { databaseTransportOptions } = require('./database-transport');
const { normalizeStoredPermissions, resolveEffectivePermissions } = require('./rbac');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class DatabaseError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'DatabaseError';
    this.statusCode = statusCode;
  }
}

function createPool(env = process.env) {
  if (!env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is required for the application runtime.');
  return new Pool({
    connectionString: env.APP_DATABASE_URL,
    ...databaseTransportOptions(env, env.APP_DATABASE_URL, 'APP_DATABASE_URL'),
    max: Number(env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: Number(env.DB_STATEMENT_TIMEOUT_MS || 10000),
    query_timeout: Number(env.DB_QUERY_TIMEOUT_MS || 15000),
    application_name: 'slink-api',
  });
}

async function withContext(pool, userId, storeId, operation) {
  if (!UUID_PATTERN.test(String(userId || ''))) throw new DatabaseError('Phiên đăng nhập không hợp lệ.', 401);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (storeId) {
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.store_id', $2, true), set_config('app.batch_ledger', '1', true)", [userId, storeId]);
    } else {
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    }
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function withUser(pool, userId, operation) {
  return withContext(pool, userId, null, operation);
}

async function withStore(pool, userId, storeId, operation) {
  if (!UUID_PATTERN.test(String(userId || '')) || !UUID_PATTERN.test(String(storeId || ''))) {
    throw new DatabaseError('Cửa hàng hoặc phiên đăng nhập không hợp lệ.', 401);
  }
  return withContext(pool, userId, storeId, async (client) => {
    const membership = await client.query(
      `SELECT m.role, COALESCE(m.permissions, '{}'::jsonb) AS permissions, m.warehouse_scope_mode,
              COALESCE((SELECT array_agg(mws.warehouse_id ORDER BY mws.warehouse_id)
                        FROM membership_warehouse_scopes mws
                        JOIN warehouses scoped_w ON scoped_w.store_id = mws.store_id AND scoped_w.id = mws.warehouse_id AND scoped_w.status = 'active'
                        WHERE mws.store_id = m.store_id AND mws.user_id = m.user_id), ARRAY[]::uuid[]) AS warehouse_scope_ids,
              s.name AS store_name, s.status AS store_status, s.timezone
       FROM memberships m
       JOIN stores s ON s.id = m.store_id
       WHERE m.store_id = $1 AND m.user_id = $2 AND m.status = 'active' AND s.status = 'active'`,
      [storeId, userId]
    );
    if (!membership.rowCount) throw new DatabaseError('Bạn không có quyền truy cập cửa hàng này.', 403);
    const row = membership.rows[0];
    const permissions = normalizeStoredPermissions(row.permissions);
    const effectivePermissions = resolveEffectivePermissions(row.role, permissions);
    return operation(client, { ...row, permissions, effectivePermissions });
  });
}

async function listStores(pool, userId) {
  return withUser(pool, userId, async (client) => {
    const memberships = await client.query(
      `SELECT store_id, role, COALESCE(permissions, '{}'::jsonb) AS permissions, warehouse_scope_mode
       FROM memberships WHERE user_id = $1 AND status = 'active' ORDER BY joined_at, created_at`,
      [userId]
    );
    const stores = [];
    for (const member of memberships.rows) {
      await client.query("SELECT set_config('app.store_id', $1, true)", [member.store_id]);
      const store = await client.query(
        `SELECT id, name, phone, address, receipt_footer, version, timezone, currency,
                business_profile, onboarding_completed_at, workflow_model, workflow_dining, workflow_lodging, workflow_version,
                COALESCE(workflow_locked, false) AS workflow_locked, workflow_locked_at,
                COALESCE(workflow_features, '{}'::jsonb) AS workflow_features,
                COALESCE(business_scale, '') AS business_scale,
                COALESCE(tax_code, '') AS tax_code,
                COALESCE(loyalty_earn_unit_vnd, 100000)::text AS loyalty_earn_unit_vnd,
                COALESCE(loyalty_redeem_value_vnd, 1000)::text AS loyalty_redeem_value_vnd,
                COALESCE(protect_cost_margin, true) AS protect_cost_margin,
                COALESCE(allow_duplicate_barcodes, false) AS allow_duplicate_barcodes,
                COALESCE(auto_generate_barcode, false) AS auto_generate_barcode
         FROM stores WHERE id = $1 AND status = 'active'`,
        [member.store_id]
      );
      if (store.rowCount) {
        const permissions = normalizeStoredPermissions(member.permissions);
        const effectivePermissions = resolveEffectivePermissions(member.role, permissions);
        const warehouses = member.warehouse_scope_mode === 'selected'
          ? await client.query('SELECT warehouse_id FROM membership_warehouse_scopes WHERE store_id = $1 AND user_id = $2 ORDER BY warehouse_id', [member.store_id, userId])
          : { rows: [] };
        stores.push({ ...store.rows[0], role: member.role, permissions, effectivePermissions,
          warehouse_scope_mode: member.warehouse_scope_mode, allowed_warehouse_ids: warehouses.rows.map(row => row.warehouse_id) });
      }
    }
    return stores;
  });
}

module.exports = { DatabaseError, UUID_PATTERN, createPool, listStores, withStore, withUser };
