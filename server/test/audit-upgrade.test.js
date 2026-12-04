'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openPGliteRuntime, applyMigrations } = require('../pglite-runtime');

test('audit migration upgrades an existing database and preserves costs across retries', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-upgrade-audit-'));
  const old = path.join(dir, 'old'); await fs.mkdir(old);
  const migrations = path.resolve(__dirname, '../migrations');
  const added = '20261204090000_support_finance_authorization.sql';
  for (const name of await fs.readdir(migrations)) {
    if (name.endsWith('.sql') && name < added) await fs.copyFile(path.join(migrations, name), path.join(old, name));
  }
  const runtime = await openPGliteRuntime({ dataDirectory: path.join(dir, 'db'), migrationsDirectory: old });
  t.after(async () => { await runtime.pool.end(); await fs.rm(dir, { recursive: true, force: true }); });
  await runtime.db.exec('RESET ROLE');
  await runtime.db.query("INSERT INTO public.platform_infra_costs (vendor, amount_vnd) VALUES ('Fixture retained cost', 123456)");
  const before = await runtime.db.query('SELECT * FROM public.platform_infra_costs');
  await applyMigrations(runtime.db, migrations);
  const first = await runtime.db.query('SELECT * FROM public.platform_infra_costs');
  assert.deepEqual(first.rows, before.rows);
  await applyMigrations(runtime.db, migrations);
  const second = await runtime.db.query('SELECT * FROM public.platform_infra_costs');
  assert.deepEqual(second.rows, before.rows);
  const result = await runtime.db.query('SELECT count(*)::integer AS n FROM public.schema_migrations WHERE version = $1', [added]);
  assert.equal(result.rows[0].n, 1);
});
