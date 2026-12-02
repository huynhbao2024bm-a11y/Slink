'use strict';
// Run once with the migration connection; never deploy this credential to the API.
const { Pool } = require('pg');
const { randomBytes } = require('node:crypto');
const { hashPassword } = require('../server/auth');
const { databaseTransportOptions } = require('../server/database-transport');

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--generate-password') {
    const pw = randomBytes(48).toString('base64url');
    process.stdout.write(`${pw}\n`);
    return;
  }

  const isReset = args[0] === '--reset-super-password';
  const email = String(isReset ? (args[1] || '') : (args[0] || '')).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('Provide the administrator email.');
  }
  const configuredEmails = String(process.env.SLINK_SUPER_ADMIN_EMAILS || '').toLowerCase().split(',').map(value => value.trim());
  if (!configuredEmails.includes(email)) throw new Error('The administrator email must be present in SLINK_SUPER_ADMIN_EMAILS.');
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required.');

  const pool = new Pool({ connectionString: url, ...databaseTransportOptions(process.env, url, 'MIGRATION_DATABASE_URL'), max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE platform_admins IN EXCLUSIVE MODE');
    const identity = await client.query('SELECT current_user AS name');
    if (identity.rows[0].name !== 'slink_migrator') throw new Error('Use the migration role.');

    if (isReset) {
      const nextPassword = randomBytes(48).toString('base64url');
      const nextHash = await hashPassword(nextPassword);
      const target = await client.query(
        `SELECT u.id FROM public.users u
         JOIN public.platform_admins a ON a.user_id = u.id
         WHERE u.email_normalized = $1 AND a.enabled AND a.role = 'super' FOR UPDATE OF u`,
        [email]
      );
      if (!target.rowCount) throw new Error('Active super administrator account not found.');
      const userId = target.rows[0].id;
      await client.query(
        'UPDATE public.users SET password_hash = $2, password_changed_at = now(), token_version = token_version + 1, updated_at = now() WHERE id = $1',
        [userId, nextHash]
      );
      await client.query('UPDATE public.sessions SET revoked_at = now(), platform_verified_until = NULL WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await client.query(
        "INSERT INTO public.platform_admin_events(actor_id, action, target_id, reason, request_id) VALUES($1, 'super-password-rotated', $1, 'Đặt lại mật khẩu Super Admin qua CLI vận hành', gen_random_uuid())",
        [userId]
      );
      await client.query('COMMIT');
      console.log('Super Admin password rotated (64 characters). Save directly to your encrypted password manager; all existing sessions revoked:');
      console.log(nextPassword);
      return;
    }

    const count = await client.query('SELECT count(*)::integer AS count FROM platform_admins');
    if (count.rows[0].count !== 0) throw new Error('An administrator already exists; bootstrap is closed.');
    let user = await client.query('SELECT id, status FROM users WHERE email_normalized = $1 FOR UPDATE', [email]);
    if (user.rowCount && user.rows[0].status === 'disabled') throw new Error('This account is disabled; it was not changed.');
    if (!user.rowCount) {
      const hash = await hashPassword(randomBytes(48).toString('base64url'));
      user = await client.query("INSERT INTO users(email,email_normalized,display_name,password_hash,status) VALUES($1,$1,'Quản trị Slink',$2,'pending') RETURNING id", [email, hash]);
    }
    const id = user.rows[0].id;
    await client.query('INSERT INTO platform_admins(user_id) VALUES($1)', [id]);
    await client.query("INSERT INTO platform_admin_events(actor_id,action,target_id,reason) VALUES($1,'bootstrap',$1,'Khởi tạo quản trị qua công cụ vận hành')", [id]);
    await client.query('COMMIT');
    console.log('Administrator enrolled. Sign in with the verified Google account for this email; no password was generated for distribution. Open the internal operations page after signing in.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(() => {
  console.error('Administrator operation failed. Check the email allowlist, migration role, and migration state. No credentials are logged.');
  process.exitCode = 1;
});
