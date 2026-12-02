'use strict';

(function initAdminLogin() {
  const form = document.getElementById('login-form');
  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const submitBtn = document.getElementById('login-submit');
  const errorBox = document.getElementById('login-error');
  const { api } = window.SlinkAdminApi;

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
  }

  // Only probe /api/platform/session when an admin CSRF cookie is present to avoid 401 console noise
  if (document.cookie && /(?:^|;\s*)slink_admin_csrf=/.test(document.cookie)) {
    api('/api/platform/session', { silentAuth: true })
      .then(() => {
        window.location.replace('/quan-tri-noi-bo');
      })
      .catch(() => {});
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();
    const email = String(emailInput.value || '').trim();
    const password = String(passwordInput.value || '');
    if (!email || !password) {
      showError('Vui lòng nhập đầy đủ email và mật khẩu quản trị.');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang xác thực...';
    try {
      await api('/api/platform/auth/login', {
        method: 'POST',
        silentAuth: true,
        skipCsrf: true,
        body: { email, password },
      });
      window.location.replace('/quan-tri-noi-bo');
    } catch (err) {
      showError(err?.message || 'Thông tin đăng nhập không chính xác.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Đăng nhập Cổng Quản trị';
    }
  });
})();
