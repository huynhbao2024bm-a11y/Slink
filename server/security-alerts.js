'use strict';

const { deliverEmail } = require('./auth');

const MAX_TRACKER_KEYS = 500;

function sanitizeAlertMessage(raw) {
  return String(raw || '')
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-dsn]')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:key|token|secret|password|apikey|api_key)=)[^\s&"']+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function setBounded(map, key, value) {
  if (!map.has(key) && map.size >= MAX_TRACKER_KEYS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

async function sendSecurityAlert(env = {}, { kind = 'security', severity = 'HIGH', title, details = '' }, { fetchImpl = globalThis.fetch } = {}) {
  const botToken = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || '').trim();
  const alertEmail = String(env.SLINK_ALERT_EMAIL || '').trim();
  const text = [`[SLINK ${severity}] ${title}`, details ? String(details).slice(0, 600) : ''].filter(Boolean).join('\n');

  let telegramSent = false;
  let emailSent = false;

  if (botToken && chatId && typeof fetchImpl === 'function') {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(5_000),
      });
      telegramSent = Boolean(response?.ok);
    } catch {
      telegramSent = false;
    }
  }

  if (alertEmail) {
    try {
      const res = await deliverEmail(env, alertEmail, `[Slink Security] ${title}`, text);
      emailSent = Boolean(res?.delivered);
    } catch {
      emailSent = false;
    }
  }

  return { kind, telegramSent, emailSent };
}

function createAnomalyTracker({ env = {}, fetchImpl = globalThis.fetch, nowFn = () => Date.now() } = {}) {
  const events = new Map();
  const cooldowns = new Map();

  function record(key, { windowMs, threshold, cooldownMs = 15 * 60_000, onTrigger }) {
    const now = nowFn();
    const list = (events.get(key) || []).filter((ts) => now - ts <= windowMs);
    list.push(now);
    setBounded(events, key, list);

    if (list.length >= threshold) {
      const lastSent = cooldowns.get(key) || 0;
      if (now - lastSent >= cooldownMs) {
        setBounded(cooldowns, key, now);
        Promise.resolve(onTrigger(list.length)).catch(() => {});
        return true;
      }
    }
    return false;
  }

  return {
    recordHttp5xx({ route, statusCode }) {
      const threshold = Number(env.SLINK_ALERT_5XX_THRESHOLD || 5);
      return record('http_5xx', {
        windowMs: 5 * 60_000,
        threshold,
        onTrigger: (count) => sendSecurityAlert(env, {
          kind: 'http_5xx_spike',
          severity: 'CRITICAL',
          title: 'Cảnh báo lỗi hệ thống 5xx tăng đột biến',
          details: `Phát hiện ${count} lỗi >= 500 trong 5 phút gần nhất (gần nhất: HTTP ${statusCode} tại ${route || 'unknown'}).`,
        }, { fetchImpl }),
      });
    },
    recordAdminLoginFailure({ ip = 'unknown' } = {}) {
      const threshold = Number(env.SLINK_ALERT_ADMIN_FAIL_THRESHOLD || 5);
      return record('admin_login_fail', {
        windowMs: 15 * 60_000,
        threshold,
        onTrigger: (count) => sendSecurityAlert(env, {
          kind: 'admin_login_burst',
          severity: 'HIGH',
          title: 'Cảnh báo đăng nhập sai cổng Quản trị',
          details: `Có ${count} lần thử đăng nhập cổng Quản trị thất bại trong 15 phút (IP gần nhất: ${ip}).`,
        }, { fetchImpl }),
      });
    },
    recordCriticalError({ category = 'server_error', storeId = null, route = 'unknown', code = 'error', message = '' } = {}) {
      const now = nowFn();
      const storeScope = storeId || 'global';
      const routeScope = route || 'unknown';
      const dedupKey = `critical:${category}:${storeScope}:${routeScope}`;
      const cooldownMs = Number(env.SLINK_CRITICAL_ALERT_COOLDOWN_MS || 60_000);
      const lastSent = cooldowns.get(dedupKey) || 0;
      if (now - lastSent < cooldownMs) return false;
      setBounded(cooldowns, dedupKey, now);
      const safeMsg = sanitizeAlertMessage(message);
      Promise.resolve(sendSecurityAlert(env, {
        kind: category,
        severity: 'CRITICAL',
        title: `Lỗi nghiêm trọng (${category}) tại ${routeScope}`,
        details: [
          `store_id: ${storeScope}`,
          `route: ${routeScope}`,
          `code: ${code || 'error'}`,
          safeMsg ? `chi tiết: ${safeMsg}` : '',
        ].filter(Boolean).join(' | '),
      }, { fetchImpl })).catch(() => {});
      return true;
    },
  };
}

module.exports = { sendSecurityAlert, createAnomalyTracker, sanitizeAlertMessage };
