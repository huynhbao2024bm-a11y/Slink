'use strict';

// Read catalog metadata only. information_schema.columns hides columns from
// roles without table privileges, which is expected for the restricted app role.
// pg_catalog metadata lets readiness validate the installed schema without
// granting access to customer data.
const REQUIRED_COLUMNS = [
  ['products', 'cost_basis_vnd'],
  ['products', 'cost_basis_qty'],
  ['orders', 'ghn_status_at'],
  ['orders', 'ghn_fee_at'],
  ['inventory_movements', 'selected_batch_id'],
  ['inventory_movements', 'batch_allocations'],
  ['product_batches', 'quarantined'],
  ['users', 'workspace_mode'],
  ['products', 'image_version'],
  ['products', 'image_content_type'],
  ['products', 'purchase_pack'],
  ['purchase_lines', 'purchase_pack'],
  ['stores', 'bank_bin'],
  ['orders', 'einvoice_status'],
  ['cash_movements', 'voucher_number'],
  ['memberships', 'commission_rate_bps'],
  ['customers', 'customer_code'],
  ['products', 'extra_barcodes'],
  ['products', 'serial_tracked'],
  ['products', 'warranty_months'],
  ['product_serial_codes', 'warranty_expires_at'],
  ['memberships', 'permissions'],
  ['users', 'firebase_uid'],
  ['users', 'auth_provider'],
  ['users', 'token_version'],
  ['stores', 'workflow_model'],
  ['stores', 'workflow_locked'],
  ['stores', 'workflow_features'],
  ['stores', 'onboarding_completed_at'],
  ['platform_store_access', 'plan_tier'],
  ['platform_subscription_checkouts', 'plan_tier'],
  ['platform_vietqr_orders', 'plan_tier'],
  ['sik_pending_actions', 'updated_at'],
  ['sik_pending_actions', 'batch_group_id'],
];

const REQUIRED_TABLES = [
  'product_images',
  'affiliate_links',
  'offline_operation_receipts',
  'integration_webhook_events',
  'cash_categories',
  'product_serial_codes',
  'customer_point_ledger_entries',
  'staff_payslips',
  'pos_prebill_events',
  'product_batches',
  'staff_shifts',
  'platform_admins',
  'platform_subscription_checkouts',
  'platform_privacy_requests',
  'platform_ai_global_usage',
  'platform_support_tickets',
  'lodging_rooms',
  'lodging_folio_entries',
  'lodging_housekeeping_jobs',
  'lodging_guests',
  'dining_tables',
  'dining_settlements',
  'dining_reservations',
  'wholesale_quotes',
  'wholesale_customer_advances',
  'wholesale_buyers',
  'finance_period_locks',
  'einvoice_documents',
  'retail_holds_alterations',
  'sik_pending_actions',
  'sik_automations',
  'sik_automation_runs',
  'sik_chat_threads',
  'sik_chat_messages',
];

async function assertRuntimeSchema(pool) {
  const result = await pool.query(`
    SELECT
      NOT EXISTS (
        SELECT 1
        FROM unnest($1::text[], $2::text[]) AS required(table_name, column_name)
        WHERE NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_attribute a
          JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname = required.table_name
            AND a.attname = required.column_name
            AND a.attnum > 0
            AND NOT a.attisdropped
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM unnest($3::text[]) AS required(table_name)
        WHERE pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(required.table_name)) IS NULL
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = pg_catalog.to_regclass('public.inventory_movements')
          AND tgname = 'slink_inventory_batch_posting' AND tgenabled IN ('O','A')
      )
      AND pg_catalog.to_regprocedure('public.platform_settle_subscription(bigint,text,text,bigint)') IS NOT NULL
      AND pg_catalog.to_regprocedure('public.platform_admin_vietqr_queue()') IS NOT NULL
      AND pg_catalog.has_function_privilege(current_user,
        pg_catalog.to_regprocedure('public.platform_store_feature_policy(uuid)'), 'EXECUTE') IS TRUE AS compatible
  `, [
    REQUIRED_COLUMNS.map(([table]) => table),
    REQUIRED_COLUMNS.map(([, column]) => column),
    REQUIRED_TABLES,
  ]);

  if (result.rows[0]?.compatible !== true) {
    throw new Error('Database schema is behind this application. Apply migrations through 20261227170000_store_feature_policy.sql before deploying.');
  }
}

module.exports = { assertRuntimeSchema };
