'use strict';

// Read metadata only. Refuse traffic when code was deployed before its schema.
async function assertRuntimeSchema(pool) {
  const result = await pool.query(`
    SELECT
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='workspace_mode')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='image_version')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='image_content_type')
      AND to_regclass('public.product_images') IS NOT NULL
      AND to_regclass('public.affiliate_links') IS NOT NULL
      AND to_regclass('public.offline_operation_receipts') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='purchase_pack')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='purchase_lines' AND column_name='purchase_pack')
      AND to_regclass('public.integration_webhook_events') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stores' AND column_name='bank_bin')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name='einvoice_status')
      AND to_regclass('public.cash_categories') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='cash_movements' AND column_name='voucher_number')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='memberships' AND column_name='commission_rate_bps')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='customers' AND column_name='customer_code')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='extra_barcodes')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='serial_tracked')
      AND to_regclass('public.product_serial_codes') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='warranty_months')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='product_serial_codes' AND column_name='warranty_expires_at')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='memberships' AND column_name='permissions')
      AND to_regclass('public.customer_point_ledger_entries') IS NOT NULL
      AND to_regclass('public.staff_payslips') IS NOT NULL
      AND to_regclass('public.pos_prebill_events') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='firebase_uid')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='auth_provider')
      AND to_regclass('public.product_batches') IS NOT NULL
      AND to_regclass('public.staff_shifts') IS NOT NULL
      AND to_regclass('public.platform_admins') IS NOT NULL
      AND to_regclass('public.platform_subscription_checkouts') IS NOT NULL
      AND to_regclass('public.platform_privacy_requests') IS NOT NULL
      AND to_regclass('public.platform_ai_global_usage') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='token_version')
      AND to_regclass('public.platform_support_tickets') IS NOT NULL
      AND to_regclass('public.lodging_rooms') IS NOT NULL
      AND to_regclass('public.lodging_folio_entries') IS NOT NULL
      AND to_regclass('public.lodging_housekeeping_jobs') IS NOT NULL
      AND to_regclass('public.lodging_guests') IS NOT NULL
      AND to_regclass('public.dining_tables') IS NOT NULL
      AND to_regclass('public.dining_settlements') IS NOT NULL
      AND to_regclass('public.dining_reservations') IS NOT NULL
      AND to_regclass('public.wholesale_quotes') IS NOT NULL
      AND to_regclass('public.wholesale_customer_advances') IS NOT NULL
      AND to_regclass('public.wholesale_buyers') IS NOT NULL
      AND to_regclass('public.finance_period_locks') IS NOT NULL
      AND to_regclass('public.einvoice_documents') IS NOT NULL
      AND to_regclass('public.retail_holds_alterations') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stores' AND column_name='workflow_model')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stores' AND column_name='workflow_locked')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stores' AND column_name='workflow_features')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stores' AND column_name='onboarding_completed_at')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = to_regclass('public.platform_store_access') AND attname = 'plan_tier' AND NOT attisdropped)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = to_regclass('public.platform_subscription_checkouts') AND attname = 'plan_tier' AND NOT attisdropped)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = to_regclass('public.platform_vietqr_orders') AND attname = 'plan_tier' AND NOT attisdropped) AS compatible
  `);
  if (result.rows[0]?.compatible !== true) {
    throw new Error('Database schema is behind this application. Apply migrations through 20261209140000_subscription_plan_tiers.sql before deploying.');
  }
}

module.exports = { assertRuntimeSchema };
