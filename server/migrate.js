const fs = require('node:fs/promises');
const path = require('node:path');
const { existsSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { Pool } = require('pg');
const { assertMigrationRole } = require('./migration-role');
const { databaseTransportOptions } = require('./database-transport');

const envFile = path.resolve(__dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required.');

const pool = new Pool({
  connectionString,
  ...databaseTransportOptions(process.env, connectionString, 'MIGRATION_DATABASE_URL'),
  max: 1,
  connectionTimeoutMillis: 10000,
});

async function main() {
  const client = await pool.connect();
  let locked = false;
  try {
    const migrationRole = await client.query(`
      SELECT current_user AS rolname, r.rolsuper, r.rolbypassrls,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public_schema
      FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
    `);
    assertMigrationRole(migrationRole.rows[0]);

    const applicationRole = await client.query(
      "SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'slink_app'"
    );
    if (!applicationRole.rowCount) {
      throw new Error('Required PostgreSQL role slink_app is missing. Create it before running migrations.');
    }

    await client.query('SELECT pg_advisory_lock($1)', [741293847]);
    locked = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const directory = path.join(__dirname, 'migrations');
    const files = (await fs.readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
    for (const version of files) {
      const sql = await fs.readFile(path.join(directory, version), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const applied = await client.query('SELECT checksum FROM public.schema_migrations WHERE version = $1', [version]);
      if (applied.rowCount) {
        if (applied.rows[0].checksum !== checksum) throw new Error(`Applied migration was edited: ${version}`);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)', [version, checksum]);
        await client.query('COMMIT');
        process.stdout.write(`Applied ${version}\n`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    await client.query(`
      GRANT USAGE ON SCHEMA public TO slink_app;
            DO $$
      DECLARE
        app_table record;
      BEGIN
        FOR app_table IN
          SELECT ns.nspname, cls.relname
          FROM pg_catalog.pg_class AS cls
          JOIN pg_catalog.pg_namespace AS ns ON ns.oid = cls.relnamespace
          WHERE ns.nspname = 'public'
            AND cls.relkind IN ('r', 'p')
            AND cls.relowner = (
              SELECT r.oid
              FROM pg_catalog.pg_roles AS r
              WHERE r.rolname = current_user
            )
        LOOP
          EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.%I TO slink_app',
            app_table.nspname,
            app_table.relname
          );
        END LOOP;
      END;
      $$;
      DO $$
      DECLARE
        app_sequence record;
      BEGIN
        FOR app_sequence IN
          SELECT ns.nspname, cls.relname
          FROM pg_catalog.pg_class AS cls
          JOIN pg_catalog.pg_namespace AS ns ON ns.oid = cls.relnamespace
          WHERE ns.nspname = 'public'
            AND cls.relkind = 'S'
            AND cls.relowner = (
              SELECT r.oid
              FROM pg_catalog.pg_roles AS r
              WHERE r.rolname = current_user
            )
        LOOP
          EXECUTE format(
            'GRANT USAGE, SELECT, UPDATE ON SEQUENCE %I.%I TO slink_app',
            app_sequence.nspname,
            app_sequence.relname
          );
        END LOOP;
      END;
      $$;
      REVOKE ALL ON public.schema_migrations FROM slink_app;
      REVOKE ALL ON public.platform_admins, public.platform_admin_events, public.platform_config, public.platform_store_access, public.platform_subscription_payments, public.platform_ai_usage,public.platform_referrals,public.platform_referral_rewards FROM slink_app;
      REVOKE ALL ON public.platform_promo_codes, public.platform_vietqr_orders, public.platform_announcements, public.platform_store_overrides FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_control_plane_store(text,uuid,jsonb), public.platform_control_plane_admin(text,jsonb),
        public.platform_control_plane_review_vietqr(uuid,text,text), public.platform_control_plane_save_config(text,integer,jsonb,text) TO slink_app;
      REVOKE ALL ON public.platform_subscription_checkouts, public.platform_subscription_transfers, public.platform_subscription_refunds, public.platform_privacy_requests, public.platform_referral_codes, public.platform_store_devices, public.platform_ai_global_usage FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_accounting_export_available(uuid) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_record_store_device(uuid, uuid, timestamptz) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_is_super_admin(text, uuid), public.platform_admin_totp(text, jsonb), public.platform_ai_release(uuid, text, boolean) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_referral_code_for_owner(uuid),
        public.platform_referral_code_available(uuid), public.platform_referral_signup(uuid,uuid) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_privacy_subject(text,jsonb) TO slink_app;
      REVOKE ALL ON public.platform_support_tickets, public.platform_support_messages, public.platform_infra_costs FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_store_tickets_rpc(text,uuid,jsonb),
        public.platform_admin_tickets_rpc(text,jsonb), public.platform_admin_finance_rpc(text,jsonb),
        public.platform_store_feature_policy(uuid), public.platform_admin_vietqr_queue(), public.platform_settle_subscription(bigint,text,text,bigint) TO slink_app;
      REVOKE ALL ON public.platform_ai_samples FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_ai_sample_owner(uuid,text,jsonb) TO slink_app;
      REVOKE ALL ON SEQUENCE public.platform_subscription_checkouts_order_code_seq FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_subscription_owner(uuid,text,jsonb),
        public.platform_subscription_receive(bigint,text,text,bigint) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_is_admin(), public.platform_admin_role(), public.platform_public_config(text), public.platform_ai_access(uuid,text,boolean), public.platform_ai_record_tokens(uuid,text,integer,integer), public.platform_admin_execute(text, uuid, jsonb) TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.offline_operation_receipts FROM slink_app;
      GRANT SELECT, INSERT ON public.offline_operation_receipts TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.promotions, public.promotion_redemptions FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.promotions TO slink_app;
      GRANT SELECT, INSERT ON public.promotion_redemptions TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.user_security_events FROM slink_app;
      GRANT SELECT, INSERT ON public.user_security_events TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.order_internal_notes, public.order_tag_events FROM slink_app;
      GRANT SELECT, INSERT ON public.order_internal_notes, public.order_tag_events TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.customer_tag_events FROM slink_app;
      GRANT SELECT, INSERT ON public.customer_tag_events TO slink_app;
      REVOKE UPDATE ON SEQUENCE public.customer_tag_events_id_seq FROM slink_app;
      GRANT USAGE, SELECT ON SEQUENCE public.customer_tag_events_id_seq TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.product_sale_price_history FROM slink_app;
      GRANT SELECT, INSERT ON public.product_sale_price_history TO slink_app;
      REVOKE UPDATE ON SEQUENCE public.product_sale_price_history_id_seq FROM slink_app;
      GRANT USAGE, SELECT ON SEQUENCE public.product_sale_price_history_id_seq TO slink_app;
      REVOKE ALL ON public.sales_channel_profiles, public.channel_product_mappings FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.sales_channel_profiles, public.channel_product_mappings TO slink_app;
      REVOKE ALL ON public.channel_orders, public.channel_order_lines, public.channel_order_events FROM slink_app;
      GRANT SELECT, INSERT ON public.channel_orders, public.channel_order_lines, public.channel_order_events TO slink_app;
      GRANT UPDATE (fulfillment_status, version, updated_by, updated_at, packed_at, shipped_at, delivered_at, cancelled_at) ON public.channel_orders TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.integration_webhook_events FROM slink_app;
      GRANT SELECT, INSERT ON public.integration_webhook_events TO slink_app;
      REVOKE DELETE, TRUNCATE ON public.cash_categories FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.cash_categories TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.product_serial_codes, public.customer_point_ledger_entries, public.staff_payslips, public.pos_prebill_events FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.product_serial_codes TO slink_app;
      GRANT SELECT, INSERT ON public.customer_point_ledger_entries, public.staff_payslips TO slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.pos_prebill_events TO slink_app;
      REVOKE ALL ON public.consumed_security_tickets FROM slink_app;
      GRANT SELECT, INSERT, DELETE ON public.consumed_security_tickets TO slink_app;
      REVOKE ALL ON public.lodging_rooms, public.lodging_reservations, public.lodging_room_nights,
        public.dining_tables, public.dining_services, public.dining_service_lines FROM slink_app;
      GRANT SELECT, INSERT ON public.lodging_rooms, public.lodging_reservations, public.lodging_room_nights,
        public.dining_tables, public.dining_services, public.dining_service_lines TO slink_app;
      GRANT UPDATE (condition,version) ON public.lodging_rooms TO slink_app;
      GRANT UPDATE (room_id,guest_name,guest_count,arrival,departure,nightly_vnd,status,reason,version) ON public.lodging_reservations TO slink_app;
      GRANT DELETE ON public.lodging_room_nights TO slink_app;
      GRANT UPDATE (table_id,state,order_id,closed_at) ON public.dining_services TO slink_app;
      GRANT UPDATE (state,cancel_reason) ON public.dining_service_lines TO slink_app;
      REVOKE ALL ON public.wholesale_quotes, public.wholesale_quote_lines, public.wholesale_orders,
        public.wholesale_deliveries, public.wholesale_delivery_lines FROM slink_app;
      GRANT SELECT, INSERT ON public.wholesale_quotes, public.wholesale_quote_lines, public.wholesale_orders,
        public.wholesale_deliveries, public.wholesale_delivery_lines TO slink_app;
      GRANT UPDATE (state) ON public.wholesale_quotes TO slink_app;
      GRANT UPDATE (state,cancel_reason) ON public.wholesale_orders TO slink_app;
      REVOKE ALL ON public.lodging_rate_dates FROM slink_app;
      GRANT SELECT,INSERT,DELETE ON public.lodging_rate_dates TO slink_app;
      GRANT UPDATE(amount_vnd) ON public.lodging_rate_dates TO slink_app;
      REVOKE ALL ON public.lodging_housekeeping_jobs FROM slink_app;
      GRANT SELECT,INSERT ON public.lodging_housekeeping_jobs TO slink_app;
      GRANT UPDATE(state,assignee_id,version,completed_at,completed_by,inspected_at,inspected_by,last_note) ON public.lodging_housekeeping_jobs TO slink_app;
      REVOKE ALL ON public.lodging_folio_entries FROM slink_app;
      GRANT SELECT,INSERT ON public.lodging_folio_entries TO slink_app;
      GRANT UPDATE(checked_in_day,checked_out_day,nightly_prices) ON public.lodging_reservations TO slink_app;
      REVOKE ALL ON public.dining_settlements, public.dining_settlement_lines FROM slink_app;
      GRANT SELECT,INSERT ON public.dining_settlements, public.dining_settlement_lines TO slink_app;
      GRANT UPDATE(version,party_size,merged_into_id) ON public.dining_services TO slink_app;
      GRANT UPDATE(service_id,original_service_id,paid_quantity,remake_count) ON public.dining_service_lines TO slink_app;
      REVOKE DELETE, TRUNCATE ON public.sik_pending_actions FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.sik_pending_actions TO slink_app;
      REVOKE DELETE, TRUNCATE ON public.sik_automations FROM slink_app;
      GRANT SELECT, INSERT, UPDATE ON public.sik_automations TO slink_app;
      REVOKE UPDATE, DELETE, TRUNCATE ON public.sik_automation_runs FROM slink_app;
      GRANT SELECT, INSERT ON public.sik_automation_runs TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_sik_runtime_config() TO slink_app;
    `);
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [741293847]).catch(() => {});
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`Migration failed: ${error.message}\n`);
  process.exitCode = 1;
});
