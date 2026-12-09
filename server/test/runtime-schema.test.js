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
      || name.includes('wholesale_workflows') || name.includes('wave22_remaining_7_clusters') || name.includes('onboarding_wizard_lock_and_modules') || name.includes('subscription_plan_tiers')
    ) await assert.rejects(() => assertRuntimeSchema(db), /Apply migrations through 20261209140000/);
    await db.exec(await fs.readFile(path.join(directory, name), 'utf8'));
  }
  await assert.doesNotReject(() => assertRuntimeSchema(db));
});
