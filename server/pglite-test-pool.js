'use strict';

function createPGlitePool(db) {
  const initialize = db.query("SELECT to_regprocedure('public.platform_public_config(text)') AS platform")
    .then(result => result.rows[0].platform ? db.exec(`
      REVOKE ALL ON public.platform_admins,public.platform_admin_events,public.platform_config,public.platform_store_access,
        public.platform_subscription_payments,public.platform_ai_usage,public.platform_referrals,public.platform_referral_rewards FROM slink_app;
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
      REVOKE ALL ON public.platform_ai_samples FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_ai_sample_owner(uuid,text,jsonb) TO slink_app;
      REVOKE ALL ON SEQUENCE public.platform_subscription_checkouts_order_code_seq FROM slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_subscription_owner(uuid,text,jsonb),
        public.platform_subscription_receive(bigint,text,text,bigint) TO slink_app;
      GRANT EXECUTE ON FUNCTION public.platform_public_config(text),public.platform_ai_access(uuid,text,boolean),
        public.platform_ai_record_tokens(uuid,text,integer,integer) TO slink_app
    `) : undefined);
  return {
    async query(sql, params) {
      await initialize;
      return db.query(sql, params);
    },
    async connect() {
      await initialize;
      let activeTransaction = null;
      let transactionPromise = null;
      let finishTransaction = null;
      return {
        async query(sql, params = []) {
          const command = String(sql).trim().toUpperCase();
          if (command === 'BEGIN') {
            let announceReady;
            const ready = new Promise((resolve) => { announceReady = resolve; });
            const finished = new Promise((resolve) => { finishTransaction = resolve; });
            transactionPromise = db.transaction(async (tx) => {
              await tx.query('SET ROLE slink_app');
              activeTransaction = tx;
              announceReady();
              const commit = await finished;
              if (!commit) throw new Error('test transaction rollback');
            });
            transactionPromise.catch(() => {});
            await ready;
            return { rows: [], rowCount: null };
          }
          if (command === 'COMMIT') {
            await activeTransaction.query('RESET ROLE');
            finishTransaction(true);
            await transactionPromise;
            activeTransaction = null;
            transactionPromise = null;
            return { rows: [], rowCount: null };
          }
          if (command === 'ROLLBACK') {
            finishTransaction(false);
            try { await transactionPromise; } catch {}
            activeTransaction = null;
            transactionPromise = null;
            return { rows: [], rowCount: null };
          }
          if (!activeTransaction) throw new Error('PGlite test pool requires an active transaction.');
          return activeTransaction.query(sql, params);
        },
        release() {},
      };
    },
    async end() { await db.close(); },
  };
}

module.exports = { createPGlitePool };
