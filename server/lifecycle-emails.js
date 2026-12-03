'use strict';

const { deliverEmail } = require('./auth');

function formatVnd(amount) {
  return `${Number(amount || 0).toLocaleString('vi-VN')} đ`;
}

function formatDateVi(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('vi-VN');
}

function buildLifecycleTemplate(kind, data = {}) {
  const storeName = data.storeName || 'Cửa hàng của bạn';
  switch (kind) {
    case 'welcome':
      return {
        subject: `Chào mừng ${storeName} đến với Slink`,
        text: `Xin chào ${data.displayName || 'bạn'},\n\nCửa hàng "${storeName}" đã sẵn sàng trên Slink (14 ngày dùng thử miễn phí).\n\nBắt đầu tại: https://slink.com.vn/\nHướng dẫn sử dụng: https://slink.com.vn/huong-dan\nHỗ trợ trực tiếp: support@slink.com.vn\n\nTrân trọng,\nĐội ngũ Slink`,
      };
    case 'payment_success':
      return {
        subject: `[Slink] Biên nhận thanh toán thành công · ${data.reference || ''}`,
        text: `Xin chào,\n\nSlink xác nhận đã nhận thanh toán cho cửa hàng "${storeName}":\n- Mã giao dịch: ${data.reference || '—'}\n- Kênh: ${String(data.channel || 'payos').toUpperCase()}\n- Gói: ${data.months || 1} tháng Pro\n- Số tiền: ${formatVnd(data.amountVnd)}\n- Hạn sử dụng mới: ${formatDateVi(data.proUntil)}\n\nNếu cần xuất hóa đơn hoặc hỗ trợ, vui lòng phản hồi trực tiếp email này (support@slink.com.vn).\n\nTrân trọng,\nĐội ngũ Slink`,
      };
    case 'renewed':
      return {
        subject: `[Slink] Gia hạn gói Pro thành công cho ${storeName}`,
        text: `Xin chào,\n\nGói Pro của cửa hàng "${storeName}" vừa được gia hạn thêm ${data.months || 1} tháng.\n- Mã giao dịch: ${data.reference || '—'}\n- Hạn Pro mới: ${formatDateVi(data.proUntil)}\n\nCảm ơn bạn đã tiếp tục đồng hành cùng Slink.\n`,
      };
    case 'payment_failed':
      return {
        subject: `[Slink] Giao dịch thanh toán chưa hoàn tất · ${data.reference || ''}`,
        text: `Xin chào,\n\nGiao dịch ${data.reference || ''} cho cửa hàng "${storeName}" chưa hoàn tất${data.reason ? ` (${data.reason})` : ''}.\nBạn có thể tạo lại yêu cầu tại https://slink.com.vn/goi-slink hoặc phản hồi email này (support@slink.com.vn) để được hỗ trợ.\n`,
      };
    case 'expiring_soon':
      return {
        subject: `[Slink] Gói dịch vụ của ${storeName} còn ${data.daysLeft} ngày`,
        text: `Xin chào,\n\nGói dịch vụ của cửa hàng "${storeName}" sẽ hết hạn vào ${formatDateVi(data.expiresAt)} (còn ${data.daysLeft} ngày).\nSau khi hết hạn, Slink vẫn giữ nguyên toàn bộ dữ liệu của bạn, có 3 ngày ân hạn và sau đó chuyển về gói Miễn phí.\n\nGia hạn nhanh tại: https://slink.com.vn/goi-slink\n`,
      };
    case 'policy_or_maintenance':
      return {
        subject: `[Slink] ${data.title || 'Thông báo hệ thống'}`,
        text: `${data.body || ''}\n\nChi tiết liên hệ: support@slink.com.vn`,
      };
    default:
      return null;
  }
}

async function sendLifecycleEmail(pool, env, kind, data = {}) {
  if (!env?.RESEND_API_KEY && !env?.EMAIL_DELIVERY_URL) return { skipped: true };
  let recipient = data.email;
  let storeName = data.storeName;
  let proUntil = data.proUntil;
  if (!recipient && pool && data.storeId) {
    const contactRes = await pool.query('SELECT public.platform_store_owner_contact($1) AS c', [data.storeId]);
    const c = contactRes.rows[0]?.c;
    if (!c?.email) return { skipped: true };
    recipient = c.email;
    storeName = storeName || c.storeName;
    proUntil = proUntil || c.proUntil;
  }
  if (!recipient) return { skipped: true };
  if (pool && data.storeId && data.eventKey) {
    const rec = await pool.query('SELECT public.platform_record_lifecycle_email($1, $2, $3) AS inserted', [data.storeId, data.eventKey, recipient]);
    if (!rec.rows[0]?.inserted) return { deduplicated: true };
  }
  const tpl = buildLifecycleTemplate(kind, { ...data, storeName, proUntil });
  if (!tpl) return { skipped: true };
  const replyTo = env.EMAIL_REPLY_TO || 'support@slink.com.vn';
  return deliverEmail(env, recipient, tpl.subject, tpl.text, undefined, { replyTo });
}

async function runDueExpiryEmailSweep(pool, env) {
  if (!pool || (!env?.RESEND_API_KEY && !env?.EMAIL_DELIVERY_URL)) return 0;
  const res = await pool.query('SELECT public.platform_due_expiry_emails() AS items');
  const items = Array.isArray(res.rows[0]?.items) ? res.rows[0].items : [];
  let sent = 0;
  for (const item of items) {
    const dayKey = String(item.expires_at || '').slice(0, 10);
    const eventKey = `${item.event_kind}:${dayKey}`;
    const daysLeft = item.event_kind === 'expiring_1d' ? 1 : 3;
    try {
      const r = await sendLifecycleEmail(pool, env, 'expiring_soon', {
        storeId: item.store_id,
        storeName: item.store_name,
        email: item.email,
        expiresAt: item.expires_at,
        daysLeft,
        eventKey,
      });
      if (r && r.delivered) sent += 1;
    } catch { /* Non-blocking background email */ }
  }
  return sent;
}

module.exports = {
  buildLifecycleTemplate,
  sendLifecycleEmail,
  runDueExpiryEmailSweep,
};
