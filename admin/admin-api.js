'use strict';

(function initAdminApi() {
  let otpHandler = null;

  function readCookie(name) {
    const prefix = name + '=';
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
    return '';
  }

  function readCsrfToken() {
    return readCookie('slink_admin_csrf') || readCookie('slink_csrf');
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.floor(Math.random() * 16);
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function formatVnd(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0 đ';
    return new Intl.NumberFormat('vi-VN').format(Math.round(num)) + ' đ';
  }

  function formatNumber(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0';
    return new Intl.NumberFormat('vi-VN').format(num);
  }

  function formatDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatShortDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }

  function mountSafeSvg(container, svgMarkup) {
    if (!container) return;
    container.textContent = '';
    if (!svgMarkup || typeof svgMarkup !== 'string') return;
    try {
      const doc = new DOMParser().parseFromString(svgMarkup.trim(), 'image/svg+xml');
      const root = doc.documentElement;
      if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return;
      const unsafe = root.querySelectorAll('script, foreignObject, iframe, object, embed');
      unsafe.forEach((node) => node.remove());
      container.appendChild(document.importNode(root, true));
    } catch {
      container.textContent = '';
    }
  }

  async function api(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = {
      accept: 'application/json',
      ...(options.headers || {}),
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      if (!options.skipCsrf) {
        const csrf = readCsrfToken();
        if (csrf) headers['x-csrf-token'] = csrf;
      }
    }

    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();

    if (!res.ok) {
      const code = data?.error?.code || 'request_error';
      const message = data?.error?.message || `Yêu cầu thất bại (HTTP ${res.status})`;
      if (res.status === 401 && !options.silentAuth) {
        window.location.replace('/quan-tri-noi-bo/dang-nhap');
      }
      if (res.status === 403 && code === 'otp_required' && typeof otpHandler === 'function') {
        otpHandler();
      }
      const err = new Error(message);
      err.status = res.status;
      err.code = code;
      err.data = data;
      throw err;
    }

    return data;
  }

  window.SlinkAdminApi = {
    api,
    uuid,
    readCsrfToken,
    escapeHtml,
    formatVnd,
    formatNumber,
    formatDateTime,
    formatShortDate,
    mountSafeSvg,
    setOnOtpRequired(fn) {
      otpHandler = fn;
    },
  };
})();
