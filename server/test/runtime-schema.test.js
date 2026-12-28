'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { assertRuntimeSchema } = require('../runtime-schema');

test('runtime rejects the pre-upgrade schema before accepting traffic and accepts applied migrations', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(); t.after(() => db.close());
  const directory = path.join(__dirname, '..', 'migrations');
  for (const name of (await fs.readdir(directory)).filter(n => n.endsWith('.sql')).sort()) {
    if (
      name.startsWith('0025_') || name.startsWith('0027_') || name.includes('purchase_unit_packs')
      || name.includes('commercial_integrations') || name.includes('cashbook_vouchers_pnl') || name.includes('kiotviet_sapo')
      || name.includes('product_serial_codes') || name.includes('warranty_granular_rbac') || name.includes('zero_touch_hr_crm')
      || name.includes('firebase_auth_identities') || name.includes('batches_staff_shifts_0100') || name.includes('platform_admin.sql')
      || name.includes('security_hardening_totp_killswitch') || name.includes('lodging_operations') || name.includes('dining_operations')
      || name.includes('wholesale_workflows') || name.includes('wave22_remaining_7_clusters') || name.includes('onboarding_wizard_lock_and_modules') || name.includes('subscription_plan_tiers') || name.includes('sik_pending_actions_and_circuit') || name.includes('sik_security_hardening_fixes') || name.includes('sik_automations_and_workflows') || name.includes('sik_chat_history')
      || name.includes('inventory_batch_ledger') || name.includes('merchant_reconciliation') || name.includes('platform_subscription_reporting') || name.includes('store_feature_policy')
    ) await assert.rejects(() => assertRuntimeSchema(db), /Apply migrations through 20261227170000/);
    await db.exec(await fs.readFile(path.join(directory, name), 'utf8'));
  }
  await assert.doesNotReject(() => assertRuntimeSchema(db));
  await db.exec('ALTER TABLE inventory_movements DISABLE TRIGGER slink_inventory_batch_posting');
  await assert.rejects(() => assertRuntimeSchema(db), /store_feature_policy/);
});

test('runtime schema check works for a least-privilege application role', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(); t.after(() => db.close());
  const directory = path.join(__dirname, '..', 'migrations');
  for (const name of (await fs.readdir(directory)).filter(n => n.endsWith('.sql')).sort()) {
    await db.exec(await fs.readFile(path.join(directory, name), 'utf8'));
  }

  await db.exec(`
    CREATE ROLE slink_runtime_probe NOLOGIN;
    GRANT USAGE ON SCHEMA public TO slink_runtime_probe;
    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM slink_runtime_probe;
    SET ROLE slink_runtime_probe;
  `);
  const access = await db.query(`
    SELECT has_table_privilege(current_user, 'public.platform_store_access', 'SELECT') AS can_read_platform_data,
      EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'platform_store_access' AND column_name = 'plan_tier') AS sees_platform_column
  `);
  assert.equal(access.rows[0].can_read_platform_data, false);
  assert.equal(access.rows[0].sees_platform_column, false);
  await assert.rejects(() => assertRuntimeSchema(db), /store_feature_policy/);
  await db.exec(`
    RESET ROLE;
    GRANT EXECUTE ON FUNCTION public.platform_store_feature_policy(uuid) TO slink_runtime_probe;
    SET ROLE slink_runtime_probe;
  `);
  await assert.doesNotReject(() => assertRuntimeSchema(db));
});
