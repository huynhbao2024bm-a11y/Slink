'use strict';

(function initAdminConsole() {
  const { api, escapeHtml, formatDateTime, formatNumber, formatShortDate, formatVnd, mountSafeSvg, setOnOtpRequired, uuid } = window.SlinkAdminApi;
  const views = window.SlinkAdminViews;

  const cp = window.SlinkControlPlane;

  const TAB_TITLES = {
    overview: 'Tổng quan',
    pricing: 'Gói dịch vụ',
    traction: 'Tăng trưởng & Doanh thu SaaS',
    stores: 'Quản lý Cửa hàng & Gói',
    users: 'Tài khoản & Phân quyền',
    payments: 'Lịch sử Thanh toán',
    'subscription-checkouts': 'Đối soát payOS',
    referrals: 'Thưởng Giới thiệu',
    'ai-usage': 'Hạn mức AI & Cảnh báo',
    'ai-samples': 'Mẫu Huấn luyện AI',
    'privacy-requests': 'Quyền riêng tư (PDPA)',
    settings: 'Cấu hình Hệ thống',
    security: 'Trung tâm Bảo mật & Kill-Switch',
    events: 'Nhật ký Thao tác Bất biến',
    ...(cp?.TAB_META || {}),
  };

  const state = {
    tab: 'overview',
    offset: 0,
    search: '',
    storeFilter: '',
    chartMetric: 'orders',
    eventFrom: '',
    eventTo: '',
    exportFrom: '',
    exportTo: '',
    session: null,
    items: [],
    hasMore: false,
    storesCache: [],
    overview: null,
    traction: null,
    settings: null,
    securitySummary: null,
    cpData: null,
    enrollingTotpInSession: false,
  };

  let pendingConfirm = null;

  const el = {
    sidebar: document.getElementById('sidebar'),
    sidebarToggle: document.getElementById('sidebar-toggle'),
    sidebarUser: document.getElementById('sidebar-user'),
    viewTitle: document.getElementById('view-title'),
    sessionPill: document.getElementById('session-pill'),
    searchForm: document.getElementById('search-form'),
    searchInput: document.getElementById('search'),
    refreshBtn: document.getElementById('refresh-btn'),
    clearCacheBtn: document.getElementById('clear-cache'),
    logoutBtn: document.getElementById('logout-btn'),
    toast: document.getElementById('toast'),
    gateSection: document.getElementById('gate-section'),
    gateHeading: document.getElementById('gate-heading'),
    gateDesc: document.getElementById('gate-desc'),
    gateError: document.getElementById('gate-error'),
    totpVerifyBox: document.getElementById('totp-verify-box'),
    totpVerifyForm: document.getElementById('totp-verify-form'),
    totpVerifyCode: document.getElementById('totp-verify-code'),
    totpEnrollBox: document.getElementById('totp-enroll-box'),
    totpSetupBtn: document.getElementById('totp-setup-btn'),
    totpCancelEnrollBtn: document.getElementById('totp-cancel-enroll-btn'),
    totpQrPanel: document.getElementById('totp-qr-panel'),
    totpQrWrap: document.getElementById('totp-qr-wrap'),
    totpSecretCode: document.getElementById('totp-secret-code'),
    totpEnableForm: document.getElementById('totp-enable-form'),
    totpEnableCode: document.getElementById('totp-enable-code'),
    emailOtpFallback: document.getElementById('email-otp-fallback'),
    otpSendBtn: document.getElementById('otp-send-btn'),
    otpSentHint: document.getElementById('otp-sent-hint'),
    otpVerifyForm: document.getElementById('otp-verify-form'),
    otpVerifyCode: document.getElementById('otp-verify-code'),
    workspaceSection: document.getElementById('workspace-section'),
    summaryArea: document.getElementById('summary-area'),
    toolbarArea: document.getElementById('toolbar-area'),
    list: document.getElementById('list'),
    pager: document.getElementById('pager'),
    prevPage: document.getElementById('prev-page'),
    nextPage: document.getElementById('next-page'),
    pageIndicator: document.getElementById('page-indicator'),
    drawer: document.getElementById('drawer'),
    drawerTitle: document.getElementById('drawer-title'),
    drawerBody: document.getElementById('drawer-body'),
    drawerClose: document.getElementById('drawer-close'),
    confirm: document.getElementById('confirm'),
    confirmForm: document.getElementById('confirm-form'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmSummary: document.getElementById('confirm-summary'),
    confirmExtra: document.getElementById('confirm-extra'),
    reasonInput: document.getElementById('reason'),
    confirmWordWrap: document.getElementById('confirm-word-wrap'),
    confirmWordInput: document.getElementById('confirm-word'),
    confirmError: document.getElementById('confirm-error'),
    cancelBtn: document.getElementById('cancel'),
    submitBtn: document.getElementById('submit'),
  };

  function showToast(msg, isError = false) {
    el.toast.textContent = msg;
    el.toast.classList.toggle('toast-error', isError);
    el.toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.toast.classList.add('hidden'), 4500);
  }

  function showGateError(msg) {
    if (!msg) {
      el.gateError.textContent = '';
      el.gateError.classList.add('hidden');
      return;
    }
    el.gateError.textContent = msg;
    el.gateError.classList.remove('hidden');
  }

  function applyRoleVisibility(role) {
    const superEls = document.querySelectorAll('[data-super-only="true"]');
    superEls.forEach((node) => {
      node.classList.toggle('hidden', role !== 'super');
    });
    document.querySelectorAll('[data-roles]').forEach((node) => {
      const allowed = String(node.dataset.roles || '').split(',').map((s) => s.trim()).filter(Boolean);
      node.classList.toggle('hidden', !allowed.includes(role));
    });
  }

  function setActiveNav(tab) {
    document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
      if (btn.dataset.tab === tab) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    el.searchForm.hidden = ['overview','pricing','traction','security','saas-finance','ops-inspector'].includes(tab);
    el.searchInput.placeholder = isConfigTab(tab) ? 'Tìm trong mục này…' : ({promos:'Mã hoặc ghi chú', 'support-tickets':'Mã, tiêu đề, nội dung', 'vietqr-orders':'Cửa hàng, mã chuyển khoản'})[tab] || 'Tìm kiếm…';
    el.clearCacheBtn.hidden = tab !== 'settings' || state.session?.role !== 'super';
    if (el.workspaceSection.dataset.tab !== tab) {
      el.workspaceSection.dataset.tab = tab;
      el.summaryArea.replaceChildren();
      el.toolbarArea.replaceChildren();
      el.list.textContent = 'Đang tải…';
      el.pager.classList.add('hidden');
    }
    el.viewTitle.textContent = TAB_TITLES[tab] || 'Bảng điều hành Nội bộ';
  }

  function renderSessionHeader(sess) {
    const roleLabel = sess.role === 'super' ? 'Super Admin' : sess.role === 'auditor' ? 'Finance / Auditor' : 'Ops Admin';
    el.sidebarUser.textContent = `${sess.email} (${roleLabel})`;
    el.sessionPill.textContent = `${roleLabel} • ${sess.totpEnabled ? 'TOTP Bật' : 'Chưa bật TOTP'}`;
    el.sessionPill.className = `badge ${sess.totpEnabled ? 'badge-success' : 'badge-warn'}`;
  }

  function showGate(sess, enrollingDuringVerified = false) {
    state.enrollingTotpInSession = enrollingDuringVerified;
    el.workspaceSection.classList.add('hidden');
    el.gateSection.classList.remove('hidden');
    showGateError('');

    if (!sess.totpEnabled) {
      el.gateHeading.textContent = 'Cài đặt 2FA Google Authenticator';
      el.gateDesc.textContent = 'Bảo vệ tài khoản quản trị bằng mã TOTP Google Authenticator (chuẩn RFC 6238).';
      el.totpVerifyBox.classList.add('hidden');
      el.totpEnrollBox.classList.remove('hidden');
      el.totpCancelEnrollBtn.classList.toggle('hidden', !enrollingDuringVerified);
      el.emailOtpFallback.classList.toggle('hidden', enrollingDuringVerified);
    } else {
      el.gateHeading.textContent = 'Xác thực 2FA Google Authenticator';
      el.gateDesc.textContent = 'Nhập mã 6 chữ số hiện tại trên ứng dụng Google Authenticator của bạn để mở khóa phiên.';
      el.totpVerifyBox.classList.remove('hidden');
      el.totpEnrollBox.classList.add('hidden');
      el.totpVerifyCode.value = '';
      el.totpVerifyCode.focus();
    }
  }

  function showWorkspace() {
    state.enrollingTotpInSession = false;
    el.gateSection.classList.add('hidden');
    el.workspaceSection.classList.remove('hidden');
  }

  function openConfirm({ title, summary, requireWord = true, extraHtml = '', submitLabel = 'Xác nhận thực hiện', onSubmit }) {
    pendingConfirm = { requireWord, onSubmit };
    el.confirmTitle.textContent = title;
    el.confirmSummary.textContent = summary || '';
    el.confirmExtra.innerHTML = extraHtml;
    el.reasonInput.value = '';
    el.confirmWordInput.value = '';
    el.confirmWordInput.required = Boolean(requireWord);
    el.confirmWordWrap.classList.toggle('hidden', !requireWord);
    el.confirmError.classList.add('hidden');
    el.confirmError.textContent = '';
    el.submitBtn.textContent = submitLabel;
    el.submitBtn.disabled = false;
    el.confirm.classList.remove('hidden');
    el.reasonInput.focus();
  }

  function closeConfirm() {
    pendingConfirm = null;
    el.confirm.classList.add('hidden');
  }

  function openDrawer(title, htmlContent) {
    el.drawerTitle.textContent = title;
    el.drawerBody.innerHTML = htmlContent;
    el.drawer.classList.remove('hidden');
  }

  function closeDrawer() {
    el.drawer.classList.add('hidden');
  }

  async function inspectEntity(kind, id) {
    if (kind === 'store') {
      if (cp?.openStoreDeepDrawer) {
        await cp.openStoreDeepDrawer(id, openDrawer, showToast, () => loadCurrentTab().catch(showLoadFailure), state.session?.role);
        return;
      }
      const store = state.items.find((s) => s.id === id) || state.storesCache.find((s) => s.id === id);
      if (!store) return;
      openDrawer(`Cửa hàng: ${store.name}`, `
        <div class="drawer-kv"><span>Mã cửa hàng</span><code>${escapeHtml(store.id)}</code></div>
        <div class="drawer-kv"><span>Chủ sở hữu</span><strong>${escapeHtml(store.owner_email || '—')}</strong></div>
        <div class="drawer-kv"><span>Trạng thái gói</span><strong>${escapeHtml(store.access_status)} (${escapeHtml(store.status)})</strong></div>
        <div class="drawer-kv"><span>Demo Sandbox</span><strong>${store.is_demo_sandbox ? 'Có (cho phép Reset Demo)' : 'Không'}</strong></div>
        <div class="drawer-kv"><span>Hạn gói</span><strong>${escapeHtml(formatDateTime(store.pro_until))}</strong></div>
        <div class="drawer-kv"><span>Hạn dùng thử</span><strong>${escapeHtml(formatDateTime(store.trial_until))}</strong></div>
        <div class="drawer-kv"><span>Số đơn đã bán</span><strong>${formatNumber(store.order_count)}</strong></div>
        <div class="drawer-kv"><span>Đơn gần nhất</span><strong>${escapeHtml(formatDateTime(store.last_sale_at))}</strong></div>
        <div class="drawer-kv"><span>Thiết bị / AI Bonus</span><strong>${formatNumber(store.device_count)} thiết bị / ${formatNumber(store.ai_bonus)} lượt</strong></div>
        <div class="drawer-kv"><span>Lượt AI tháng này</span><strong>${formatNumber(store.ai_calls_month)}</strong></div>
      `);
      return;
    }
    if (kind === 'user') {
      const user = state.items.find((u) => u.id === id);
      if (!user) return;
      openDrawer(`Tài khoản: ${user.email}`, `
        <div class="drawer-kv"><span>User ID</span><code>${escapeHtml(user.id)}</code></div>
        <div class="drawer-kv"><span>Tên hiển thị</span><strong>${escapeHtml(user.display_name || '—')}</strong></div>
        <div class="drawer-kv"><span>Trạng thái</span><strong>${escapeHtml(user.status)}</strong></div>
        <div class="drawer-kv"><span>Email xác minh</span><strong>${user.verified ? 'Đã xác minh' : 'Chưa xác minh'}</strong></div>
        <div class="drawer-kv"><span>Quyền Admin</span><strong>${user.is_admin ? escapeHtml(user.admin_role) : 'Không'}</strong></div>
        <div class="drawer-kv"><span>Google Auth 2FA</span><strong>${user.totp_enabled ? 'Đã bật' : 'Chưa bật'}</strong></div>
        <div class="drawer-kv"><span>Token Version</span><code>v${escapeHtml(user.token_version ?? 1)}</code></div>
        <div class="drawer-kv"><span>Ngày tạo</span><strong>${escapeHtml(formatDateTime(user.created_at))}</strong></div>
      `);
      return;
    }
    if (kind === 'event') {
      const ev = state.items.find((e) => e.id === id);
      if (!ev) return;
      openDrawer(`Nhật ký: ${ev.action}`, `
        <div class="drawer-kv"><span>Event ID</span><code>${escapeHtml(ev.id)}</code></div>
        <div class="drawer-kv"><span>Người thực hiện</span><strong>${escapeHtml(ev.actor_email)}</strong></div>
        <div class="drawer-kv"><span>Đối tượng</span><code>${escapeHtml(ev.target_id || 'Toàn hệ thống')}</code></div>
        <div class="drawer-kv"><span>Lý do</span><strong>${escapeHtml(ev.reason)}</strong></div>
        <div class="drawer-kv"><span>Thời điểm</span><strong>${escapeHtml(formatDateTime(ev.created_at))}</strong></div>
        <div><strong>Dữ liệu trước (before_value):</strong><pre class="json-box">${escapeHtml(JSON.stringify(ev.before_value ?? null, null, 2))}</pre></div>
        <div><strong>Dữ liệu sau (after_value):</strong><pre class="json-box">${escapeHtml(JSON.stringify(ev.after_value ?? null, null, 2))}</pre></div>
      `);
      return;
    }
    if (kind === 'sample') {
      const detail = await api(`/api/platform/ai-samples/${id}`);
      const img = detail?.input?.image;
      openDrawer(`Mẫu AI: ${detail.task}`, `
        <div class="drawer-kv"><span>Mã mẫu</span><code>${escapeHtml(detail.id)}</code></div>
        <div class="drawer-kv"><span>Trạng thái</span><strong>${escapeHtml(detail.state)}</strong></div>
        ${img?.base64 ? `<div><strong>Ảnh đã gỡ EXIF:</strong><br><img class="sample-photo-preview" src="data:${escapeHtml(img.mimeType || 'image/webp')};base64,${escapeHtml(img.base64)}" alt="Mẫu ảnh AI"></div>` : ''}
        <div><strong>Input:</strong><pre class="json-box">${escapeHtml(JSON.stringify(detail.input, null, 2))}</pre></div>
        <div><strong>Output chuẩn:</strong><pre class="json-box">${escapeHtml(JSON.stringify(detail.output, null, 2))}</pre></div>
      `);
    }
  }

  const isConfigTab = tab => ['settings','cms','feature-flags','tax-compliance'].includes(tab);
  function filterSettings() {
    if (!isConfigTab(state.tab)) return;
    const selector = state.tab === 'feature-flags' ? '[data-flag-card]' : 'form';
    const cards = [...el.list.querySelectorAll(selector)];
    const query = cp.normalize(el.searchInput.value.trim());
    const words = query.split(/\s+/);
    let shown = 0;
    for (const card of cards) {
      const text = cp.normalize([card.dataset.configKey, card.dataset.flagKey, card.textContent].join(' '));
      card.hidden = !words.every(word => text.includes(word));
      if (!card.hidden) shown++;
    }
    const message = el.list.querySelector('[data-setting-results]');
    if (message) {
      message.hidden = !query;
      message.textContent = shown ? 'Hiện ' + shown + ' / ' + cards.length + ' mục' : 'Không tìm thấy. Xóa từ khóa để xem tất cả.';
    }
    if (state.tab === 'feature-flags') el.list.querySelector('form')?.toggleAttribute('hidden', !shown);
  }

  let controlId = 0;
  function labelFields(container) {
    for (const label of container.querySelectorAll('.field > label:not([for])')) {
      const input = label.parentElement.querySelector('input, textarea, select');
      if (!input || label.contains(input)) continue;
      if (!input.id) input.id = 'setting-' + (++controlId);
      label.htmlFor = input.id;
    }
  }

  function renderActiveTab() {
    const role = state.session?.role || 'ops';
    let summaryHtml = '';
    let toolbarHtml = '';
    let listHtml = '';
    let showPager = false;

    if (state.tab === 'overview') {
      summaryHtml = views.renderExecutiveSummary(state.overview, state.traction, state, role);
    } else if (state.tab === 'traction') {
      const v = views.renderTractionView(state.traction);
      summaryHtml = v.summaryHtml;
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml;
    } else if (state.tab === 'stores') {
      toolbarHtml = views.renderStoreFilterToolbar(state);
      listHtml = state.items.length
        ? state.items.map((s) => views.renderStoreRow(s, role)).join('')
        : '<div class="row">Không tìm thấy cửa hàng phù hợp.</div>';
      showPager = true;
    } else if (state.tab === 'users') {
      toolbarHtml = '<div class="toolbar-card"><div class="toolbar-title">Danh bạ tài khoản &amp; Quyền quản trị</div></div>';
      listHtml = state.items.length
        ? state.items.map((u) => views.renderUserRow(u, role)).join('')
        : '<div class="row">Không tìm thấy người dùng nào.</div>';
      showPager = true;
    } else if (state.tab === 'payments') {
      const v = views.renderPaymentsView(state.items, state, role);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có giao dịch thu tiền gói nào.</div>';
      showPager = true;
    } else if (state.tab === 'subscription-checkouts') {
      const v = views.renderCheckoutsView(state.items, role);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có lệnh payOS nào.</div>';
      showPager = true;
    } else if (state.tab === 'referrals') {
      const v = views.renderReferralsView(state.items, role);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có lượt giới thiệu nào.</div>';
      showPager = true;
    } else if (state.tab === 'ai-usage') {
      const v = views.renderAiUsageView(state.items, state.overview);
      summaryHtml = v.summaryHtml;
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa phát sinh lượt gọi AI nào.</div>';
      showPager = true;
    } else if (state.tab === 'ai-samples') {
      const v = views.renderAiSamplesView(state.items, role);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có mẫu AI nào được gửi.</div>';
      showPager = true;
    } else if (state.tab === 'privacy-requests') {
      const v = views.renderPrivacyView(state.items, role);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có yêu cầu quyền riêng tư nào.</div>';
      showPager = true;
    } else if (['settings','pricing'].includes(state.tab)) {
      const v = views.renderSettingsView(state.settings, role, state.tab);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml;
    } else if (state.tab === 'security') {
      const v = views.renderSecurityView(state.securitySummary, state.session, role);
      summaryHtml = v.summaryHtml;
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có quản trị viên nào.</div>';
    } else if (state.tab === 'events') {
      const v = views.renderEventsView(state.items, state);
      toolbarHtml = v.toolbarHtml;
      listHtml = v.listHtml || '<div class="row">Chưa có nhật ký thao tác nào.</div>';
      showPager = true;
    } else if (cp?.isControlPlaneTab(state.tab)) {
      const v = cp.renderTab(state.tab, state.cpData || {}, role, state.search);
      toolbarHtml = v.toolbarHtml || '';
      listHtml = v.listHtml || '';
    }

    // Keep unsaved sibling forms and their original revision when a save refreshes this tab.
    const drafts = [...el.workspaceSection.querySelectorAll('form[data-dirty]')];
    const focused = document.activeElement;
    el.summaryArea.innerHTML = summaryHtml;
    el.toolbarArea.innerHTML = toolbarHtml;
    el.list.innerHTML = listHtml;
    for (const draft of drafts) {
      const replacement = [...el.workspaceSection.querySelectorAll('form')].find(node =>
        ['cpForm','configKey','id'].every(key => node.dataset[key] === draft.dataset[key]));
      if (!replacement) continue;
      replacement.replaceWith(draft);
      if (draft.contains(focused)) focused.focus({preventScroll:true});
    }
    labelFields(el.workspaceSection);
    if (isConfigTab(state.tab)) {
      el.list.insertAdjacentHTML('afterbegin', '<div class="muted-small" data-setting-results role="status" hidden></div>');
      filterSettings();
    }
    el.pager.classList.toggle('hidden', !showPager);
    el.prevPage.disabled = state.offset <= 0;
    el.nextPage.disabled = !state.hasMore;
    el.pageIndicator.textContent = `Trang ${Math.floor(state.offset / 50) + 1}`;
  }

  function showLoadFailure(error) {
    if (el.list.textContent === 'Đang tải…') {
      el.list.textContent = 'Chưa tải được dữ liệu. Bấm Làm mới để thử lại.';
    }
    showToast(error?.message || 'Chưa tải được dữ liệu.', true);
  }

  let tabLoadGeneration = 0;
  async function loadCurrentTab() {
    const requestId = ++tabLoadGeneration;
    const draft = { ...state };
    setActiveNav(draft.tab);
    const q = new URLSearchParams();
    q.set('offset', String(draft.offset));
    if (draft.search) q.set('search', draft.search);
    if (draft.storeFilter && ['overview', 'stores'].includes(draft.tab)) q.set('filter', draft.storeFilter);
    if (draft.tab === 'events') {
      if (draft.eventFrom) q.set('from', draft.eventFrom);
      if (draft.eventTo) q.set('to', draft.eventTo);
    }

    if (draft.tab === 'overview') {
      [draft.overview, draft.traction] = await Promise.all([
        api('/api/platform/overview'), api('/api/platform/traction'),
      ]);
      draft.items = [];
      draft.hasMore = false;
    } else if (draft.tab === 'traction') {
      draft.traction = await api('/api/platform/traction');
    } else if (['settings','pricing'].includes(draft.tab)) {
      draft.settings = await api('/api/platform/settings');
    } else if (draft.tab === 'security') {
      draft.securitySummary = await api('/api/platform/security-summary');
    } else if (draft.tab === 'ai-usage') {
      const [overview, usageRes] = await Promise.all([
        api('/api/platform/overview'),
        api('/api/platform/ai-usage?' + q.toString()),
      ]);
      draft.overview = overview;
      draft.items = usageRes.items || [];
      draft.hasMore = Boolean(usageRes.hasMore);
    } else if (cp?.isControlPlaneTab(draft.tab)) {
      draft.cpData = await cp.loadTabData(draft.tab);
    } else {
      const res = await api(`/api/platform/${draft.tab}?` + q.toString());
      draft.items = res.items || [];
      draft.hasMore = Boolean(res.hasMore);
      if (draft.tab === 'stores' && !draft.storeFilter && !draft.search) {
        draft.storesCache = draft.items;
      }
    }

    if (requestId !== tabLoadGeneration || ['tab', 'search', 'offset', 'storeFilter', 'eventFrom', 'eventTo'].some(key => state[key] !== draft[key])) return;
    for (const key of ['overview', 'traction', 'items', 'hasMore', 'storesCache', 'settings', 'securitySummary', 'cpData']) {
      if (Object.hasOwn(draft, key)) state[key] = draft[key];
    }
    renderActiveTab();
  }

  async function boot() {
    setOnOtpRequired(() => {
      if (state.session) showGate({ ...state.session, verified: false }, false);
    });

    try {
      const sess = await api('/api/platform/session');
      state.session = sess;
      applyRoleVisibility(sess.role);
      renderSessionHeader(sess);
      if (!sess.verified) {
        showGate(sess, false);
        return;
      }
      showWorkspace();
      await loadCurrentTab();
    } catch (err) {
      if (err?.status === 401) return;
      showLoadFailure(err);
    }
  }

  // Move the existing controls so keyboard shortcuts and form state survive a resize.
  const compact = matchMedia('(max-width:960px)');
  const quickSearch = document.getElementById('cmdk-trigger');
  const compactActions = document.querySelector('.compact-actions');
  function placeControls() {
    el.sidebar.classList.remove('collapsed', 'mobile-open');
    el.sidebarToggle.setAttribute('aria-expanded', String(!compact.matches));
    if (compact.matches) {
      document.querySelector('.compact-title').append(el.viewTitle);
      el.sidebarToggle.before(quickSearch);
      compactActions.append(el.sessionPill, el.refreshBtn, el.logoutBtn);
    } else {
      document.querySelector('.topbar-title-wrap').append(el.viewTitle, el.sessionPill);
      el.searchForm.before(quickSearch);
      el.clearCacheBtn.before(el.refreshBtn);
      el.clearCacheBtn.after(el.logoutBtn);
    }
  }
  placeControls();
  compact.addEventListener('change', placeControls);
  function closeNavigation() {
    if (!el.sidebar.classList.contains('mobile-open')) return;
    el.sidebar.classList.remove('mobile-open');
    el.sidebarToggle.setAttribute('aria-expanded','false');
    el.sidebarToggle.focus({ preventScroll:true });
  }
  el.sidebar.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeNavigation();
  });
  el.refreshBtn.addEventListener('click', closeNavigation);
  el.sidebarToggle.addEventListener('click', () => {
    if (compact.matches) {
      const expanded = el.sidebar.classList.toggle('mobile-open');
      el.sidebarToggle.setAttribute('aria-expanded', String(expanded));
    } else {
      const collapsed = el.sidebar.classList.toggle('collapsed');
      el.sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    }
  });

  const markDraft = event => {
    const form = event.target.closest('form[data-cp-form],form[data-config-key]');
    if (form) form.dataset.dirty = '1';
  };
  el.workspaceSection.addEventListener('input', markDraft);
  el.workspaceSection.addEventListener('change', markDraft);
  el.workspaceSection.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button && Object.keys(button.dataset).some(key => /^(add|removeRow)/.test(key))) {
      markDraft(event);
      queueMicrotask(() => labelFields(el.workspaceSection));
    }
  });
  function canLeaveTab() {
    return !el.workspaceSection.querySelector('form[data-dirty]') || window.confirm('Bỏ các thay đổi chưa lưu và chuyển mục?');
  }
  document.getElementById('sidebar-nav').addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-tab]');
    if (!btn) return;
    const nextTab = btn.dataset.tab;
    closeNavigation();
    if (nextTab === state.tab && state.offset === 0) return;
    if (nextTab !== state.tab && !canLeaveTab()) return;
    state.search = el.searchInput.value = '';
    state.storeFilter = '';
    state.tab = nextTab;
    state.offset = 0;
    try {
      await loadCurrentTab();
    } catch (err) {
      showLoadFailure(err);
    }
  });

  el.searchInput.addEventListener('input', filterSettings);
  el.searchForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isConfigTab(state.tab)) return filterSettings();
    state.search = String(el.searchInput.value || '').trim();
    state.offset = 0;
    await loadCurrentTab().catch((err) => showToast(err.message, true));
  });

  el.refreshBtn.addEventListener('click', () => {
    const drafts = [...el.workspaceSection.querySelectorAll('form[data-dirty]')];
    if (drafts.length && !window.confirm('Bỏ các thay đổi chưa lưu và tải dữ liệu mới nhất?')) return;
    for (const form of drafts) delete form.dataset.dirty;
    loadCurrentTab().catch(err => {
      for (const form of drafts) form.dataset.dirty = '1';
      throw err;
    }).then(() => showToast('Đã làm mới dữ liệu.')).catch((err) => showToast(err.message, true));
  });

  el.clearCacheBtn.addEventListener('click', () => {
    openConfirm({
      title: 'Xóa cache cấu hình công khai',
      summary: 'Làm mới bộ nhớ đệm cấu hình (flags, giá, bảo trì, pháp lý) ngay lập tức trên máy chủ.',
      requireWord: true,
      onSubmit: async ({ requestId, reason, confirmation }) => {
        await api('/api/platform/cache/clear', { method: 'POST', body: { requestId, reason, confirmation } });
        showToast('Đã xóa cache cấu hình thành công.');
      },
    });
  });

  el.logoutBtn.addEventListener('click', async () => {
    try {
      await api('/api/platform/auth/logout', { method: 'POST', body: {} });
    } catch {}
    window.location.replace('/quan-tri-noi-bo/dang-nhap');
  });

  el.prevPage.addEventListener('click', () => {
    state.offset = Math.max(0, state.offset - 50);
    loadCurrentTab().catch((err) => showToast(err.message, true));
  });

  el.nextPage.addEventListener('click', () => {
    if (!state.hasMore) return;
    state.offset += 50;
    loadCurrentTab().catch((err) => showToast(err.message, true));
  });

  // 2FA TOTP & Email OTP Gate Listeners
  el.totpVerifyForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showGateError('');
    try {
      await api('/api/platform/session/totp/verify', {
        method: 'POST',
        body: { code: el.totpVerifyCode.value.trim() },
      });
      await boot();
    } catch (err) {
      showGateError(err?.message || 'Mã Google Authenticator không đúng.');
    }
  });

  el.totpSetupBtn.addEventListener('click', async () => {
    showGateError('');
    try {
      const setup = await api('/api/platform/session/totp/setup', { method: 'POST', body: {} });
      mountSafeSvg(el.totpQrWrap, setup.qrSvg);
      el.totpSecretCode.textContent = setup.secret;
      el.totpQrPanel.classList.remove('hidden');
      el.totpEnableForm.classList.remove('hidden');
      el.totpEnableCode.focus();
    } catch (err) {
      showGateError(err?.message || 'Không thể khởi tạo mã QR TOTP.');
    }
  });

  el.totpEnableForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showGateError('');
    try {
      await api('/api/platform/session/totp/enable', {
        method: 'POST',
        body: { code: el.totpEnableCode.value.trim() },
      });
      showToast('Đã kích hoạt Google Authenticator thành công.');
      await boot();
    } catch (err) {
      showGateError(err?.message || 'Không thể kích hoạt TOTP. Kiểm tra mã 6 số.');
    }
  });

  el.totpCancelEnrollBtn.addEventListener('click', () => {
    showWorkspace();
    loadCurrentTab().catch((err) => showToast(err.message, true));
  });

  el.otpSendBtn.addEventListener('click', async () => {
    showGateError('');
    try {
      await api('/api/platform/session/request', { method: 'POST', body: {} });
      el.otpSentHint.classList.remove('hidden');
      el.otpVerifyForm.classList.remove('hidden');
      el.otpVerifyCode.focus();
    } catch (err) {
      showGateError(err?.message || 'Không thể gửi mã OTP qua email.');
    }
  });

  el.otpVerifyForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showGateError('');
    try {
      await api('/api/platform/session/verify', {
        method: 'POST',
        body: { code: el.otpVerifyCode.value.trim() },
      });
      await boot();
    } catch (err) {
      showGateError(err?.message || 'Mã OTP email không hợp lệ.');
    }
  });

  // Delegated Listeners for Workspace (#summary-area, #toolbar-area, #list)
  el.summaryArea.addEventListener('change', event => {
    if (!event.target.matches('[data-chart-select]')) return;
    state.chartMetric = event.target.value;
    renderActiveTab();
    el.summaryArea.querySelector('[data-chart-select]')?.focus({ preventScroll:true });
  });
  el.summaryArea.addEventListener('click', async (event) => {
    const chartBtn = event.target.closest('[data-chart-metric]');
    if (chartBtn) {
      state.chartMetric = chartBtn.dataset.chartMetric;
      renderActiveTab();
      el.summaryArea.querySelector('[aria-pressed=true]')?.focus({ preventScroll:true });
      return;
    }
    const jumpBtn = event.target.closest('[data-jump-tab]');
    if (jumpBtn) {
      state.search = el.searchInput.value = '';
      state.storeFilter = jumpBtn.dataset.filter || '';
      state.tab = jumpBtn.dataset.jumpTab;
      state.offset = 0;
      await loadCurrentTab().catch(showLoadFailure);
      return;
    }
    const ksBtn = event.target.closest('[data-action="ai-killswitch-reset"]');
    if (ksBtn) {
      openConfirm({
        title: 'Reset AI Global Kill-Switch',
        summary: 'Xóa trạng thái ngắt AI khẩn cấp trong ngày hôm nay và tùy chọn bật lại các cờ AI.',
        requireWord: true,
        extraHtml: '<label class="check-inline"><input type="checkbox" name="reEnableFlags" checked> Tự động bật lại orderAi, purchaseAi, channelAi</label>',
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const reEnableFlags = Boolean(form.querySelector('[name="reEnableFlags"]')?.checked);
          await api('/api/platform/ai-killswitch/reset', {
            method: 'POST',
            body: { requestId, reason, confirmation, reEnableFlags },
          });
          showToast('Đã đặt lại AI Global Kill-Switch.');
          await loadCurrentTab();
        },
      });
    }
  });

  el.toolbarArea.addEventListener('click', async (event) => {
    const filterBtn = event.target.closest('[data-store-filter]');
    if (filterBtn) {
      state.storeFilter = filterBtn.dataset.storeFilter || '';
      state.offset = 0;
      await loadCurrentTab().catch((err) => showToast(err.message, true));
    }
  });

  el.toolbarArea.addEventListener('submit', async (event) => {
    if (event.target.id === 'payments-export-form') {
      event.preventDefault();
      const fd = new FormData(event.target);
      state.exportFrom = String(fd.get('from') || '');
      state.exportTo = String(fd.get('to') || '');
      window.location.href = `/api/platform/payments.csv?from=${encodeURIComponent(state.exportFrom)}&to=${encodeURIComponent(state.exportTo)}`;
      return;
    }
    if (event.target.id === 'events-filter-form') {
      event.preventDefault();
      const fd = new FormData(event.target);
      state.eventFrom = String(fd.get('from') || '');
      state.eventTo = String(fd.get('to') || '');
      state.offset = 0;
      await loadCurrentTab().catch((err) => showToast(err.message, true));
      return;
    }
    if (event.target.id === 'ai-sample-export-form') {
      event.preventDefault();
      const task = event.target.querySelector('select[name="task"]')?.value || 'ai-voice';
      openConfirm({
        title: `Xuất dữ liệu mẫu AI (${task})`,
        summary: 'Xuất tối đa lô mẫu đã duyệt theo định dạng JSONL (đã loại bỏ thông tin cá nhân).',
        requireWord: true,
        onSubmit: async ({ reason, confirmation }) => {
          const text = await api('/api/platform/ai-samples/export', {
            method: 'POST',
            body: { task, reason, confirmation },
          });
          const blob = new Blob([typeof text === 'string' ? text : ''], { type: 'application/x-ndjson;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `slink-mau-${task}.jsonl`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          showToast(`Đã tải xuống lô mẫu ${task}.`);
        },
      });
    }
  });

  el.list.addEventListener('input', event => {
    const row = event.target.closest('[data-pricing-plan-row]');
    if (!row) return;
    const field = name => row.querySelector('[data-plan-field="' + name + '"]').value.trim();
    row.querySelector('[data-summary-name]').textContent = field('name') || 'Gói mới';
    row.querySelector('[data-summary-term]').textContent = field('months') ? field('months') + ' tháng' : '—';
    const price = field('promoVnd') || field('priceVnd');
    row.querySelector('summary strong').textContent = Number(price) > 0 ? formatVnd(price) : '—';
    const hidden = field('hidden') === 'true';
    const badge = row.querySelector('summary .badge');
    badge.className = 'badge ' + (hidden ? 'badge-neutral' : 'badge-success');
    badge.textContent = hidden ? 'Đang ẩn' : 'Công khai';
  });

  el.list.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-config-key]');
    if (!form || form.matches('[data-cp-form]')) return;
    event.preventDefault();
    const key = form.dataset.configKey;
    const revision = Number(form.dataset.revision || 0);
    const fd = new FormData(form);
    let value;

    try {
      if (key === 'flags') {
        value = {
          orderAi: Boolean(form.querySelector('[name="orderAi"]')?.checked),
          purchaseAi: Boolean(form.querySelector('[name="purchaseAi"]')?.checked),
          channelAi: Boolean(form.querySelector('[name="channelAi"]')?.checked),
          trainingSamples: Boolean(form.querySelector('[name="trainingSamples"]')?.checked),
        };
      } else if (key === 'pricing') {
        const rows = [...form.querySelectorAll('[data-pricing-plan-row]')];
        if (!rows.length) return showToast('Cần giữ lại ít nhất một gói. Bạn có thể chọn Ẩn.', true);
        const codes = new Set();
        const terms = new Set();
        const plans = [];
        for (const row of rows) {
          const fields = Object.fromEntries([...row.querySelectorAll('[data-plan-field]')]
            .map(input => [input.dataset.planField, input.value.trim()]));
          const term = fields.tier + ':' + Number(fields.months);
          const features = fields.features.split('\n').map(s => s.trim()).filter(Boolean);
          const issue = codes.has(fields.code) ? 'Mã gói đã có trong bảng.'
            : terms.has(term) ? 'Hạng và số tháng trùng với gói khác.'
            : Number(fields.promoVnd) > Number(fields.priceVnd) ? 'Giá ưu đãi vượt giá cả kỳ.'
            : features.length > 15 || features.some(s => s.length > 160) ? 'Tối đa 15 quyền lợi, mỗi dòng 160 ký tự.'
            : !fields.name ? 'Nhập tên gói.' : '';
          if (issue) {
            row.open = true;
            const target = codes.has(fields.code) ? 'code' : terms.has(term) ? 'months'
              : Number(fields.promoVnd) > Number(fields.priceVnd) ? 'promoVnd' : !fields.name ? 'name' : 'features';
            const input = row.querySelector('[data-plan-field="' + target + '"]');
            input.closest('details').open = true;
            input.focus();
            input.scrollIntoView({ block:'center' });
            return showToast(issue, true);
          }
          codes.add(fields.code);
          terms.add(term);
          plans.push({ ...fields, features, hidden:fields.hidden === 'true', months:Number(fields.months),
            priceVnd:Number(fields.priceVnd), promoVnd:fields.promoVnd ? Number(fields.promoVnd) : null });
        }
        value = {
          plans,
          freeAllMode: Boolean(state.settings.pricing.value.freeAllMode),
          trialDays: Number(fd.get('trialDays')),
          enforceAiQuota: Boolean(form.querySelector('[name="enforceAiQuota"]')?.checked),
          enforceAccountingExport: Boolean(form.querySelector('[name="enforceAccountingExport"]')?.checked),
          enforceDeviceSyncLimit: Boolean(form.querySelector('[name="enforceDeviceSyncLimit"]')?.checked),
          enforceGlobalAiKillSwitch: Boolean(form.querySelector('[name="enforceGlobalAiKillSwitch"]')?.checked),
          trialAi: Number(fd.get('trialAi')),
          proAi: Number(fd.get('proAi')),
          freeAi: Number(fd.get('freeAi')),
          maxFreeDevices: Number(fd.get('maxFreeDevices')),
          maxProDevices: Number(fd.get('maxProDevices')),
          aiAnomalyCalls: Number(fd.get('aiAnomalyCalls')),
          aiAnomalyCostVnd: Number(fd.get('aiAnomalyCostVnd')),
          globalAiDailyLimit: Number(fd.get('globalAiDailyLimit')),
        };
      } else if (key === 'referral') {
        value = {
          shops: Number(fd.get('shops')),
          percent: Number(fd.get('percent')),
          months: Number(fd.get('months')),
        };
      } else if (['ai-voice', 'ai-invoice', 'ai-order'].includes(key)) {
        const rawTemp = String(fd.get('temperature') || '').trim();
        const rawIn = String(fd.get('inputPerMillionVnd') || '').trim();
        const rawOut = String(fd.get('outputPerMillionVnd') || '').trim();
        value = {
          enabled: Boolean(form.querySelector('[name="enabled"]')?.checked),
          prompt: String(fd.get('prompt') || '').trim(),
          model: String(fd.get('model') || '').trim(),
          fallback: String(fd.get('fallback') || '').trim(),
          maxTokens: Number(fd.get('maxTokens')),
          temperature: rawTemp === '' ? null : Number(rawTemp),
          inputPerMillionVnd: rawIn === '' ? null : Number(rawIn),
          outputPerMillionVnd: rawOut === '' ? null : Number(rawOut),
        };
      } else if (key === 'ai-sik') {
        const rawTemp = String(fd.get('temperature') || '').trim();
        value = {
          enabled: Boolean(form.querySelector('[name="enabled"]')?.checked),
          circuitBreakerManualOpen: Boolean(form.querySelector('[name="circuitBreakerManualOpen"]')?.checked),
          provider: String(fd.get('provider') || 'gemini').trim(),
          model: String(fd.get('model') || 'gemini-3-flash-preview').trim(),
          fallbackModel: String(fd.get('fallbackModel') || '').trim(),
          openaiBaseUrl: String(fd.get('openaiBaseUrl') || '').trim(),
          openaiModel: String(fd.get('openaiModel') || '').trim(),
          maxTokens: Number(fd.get('maxTokens') || 1536),
          temperature: rawTemp === '' ? 0.2 : Number(rawTemp),
          circuitBreakerDailyLimit: Number(fd.get('circuitBreakerDailyLimit') || 1500),
          circuitBreakerSpikeFactor: Number(fd.get('circuitBreakerSpikeFactor') || 3),
          circuitBreakerMinBaseline: Number(fd.get('circuitBreakerMinBaseline') || 20),
          prompt: String(fd.get('prompt') || '').trim(),
        };
      } else if (key === 'maintenance') {
        value = {
          enabled: Boolean(form.querySelector('[name="enabled"]')?.checked),
          message: String(fd.get('message') || '').trim(),
        };
      } else if (key === 'banner') {
        value = {
          enabled: Boolean(form.querySelector('[name="enabled"]')?.checked),
          message: String(fd.get('message') || '').trim(),
          startsAt: String(fd.get('startsAt') || '').trim() || null,
          endsAt: String(fd.get('endsAt') || '').trim() || null,
        };
      } else if (key === 'identity') {
        value = {
          legalName: String(fd.get('legalName') || '').trim(),
          registrationNumber: String(fd.get('registrationNumber') || '').trim(),
          issuedOn: String(fd.get('issuedOn') || '').trim(),
          issuedBy: String(fd.get('issuedBy') || '').trim(),
          email: String(fd.get('email') || '').trim(),
          phone: String(fd.get('phone') || '').trim(),
          address: String(fd.get('address') || '').trim(),
          fanpage: String(fd.get('fanpage') || '').trim(),
          zalo: String(fd.get('zalo') || '').trim(),
          ministryUrl: String(fd.get('ministryUrl') || '').trim(),
          ministryImage: String(fd.get('ministryImage') || '').trim(),
        };
      } else {
        value = { format: 'markdown', body: String(fd.get('body') || '').trim() };
      }
    } catch {
      showToast('JSON hoặc giá trị cấu hình chưa hợp lệ.', true);
      return;
    }

    openConfirm({
      title: key === 'pricing' ? 'Xác nhận bảng giá mới' : `Lưu cấu hình "${key}"`,
      summary: key === 'pricing'
        ? value.plans.map(p => p.name + ' · ' + p.months + ' tháng · ' + (p.hidden ? 'Ẩn' : (p.promoVnd ?? p.priceVnd).toLocaleString('vi-VN') + ' đ')).join(' / ')
        : `Cập nhật cấu hình hệ thống (phiên bản hiện tại: rev ${revision}).`,
      requireWord: true,
      onSubmit: async ({ requestId, reason, confirmation }) => {
        await api('/api/platform/settings', {
          method: 'POST',
          body: { requestId, reason, confirmation, key, revision, value },
        });
        delete form.dataset.dirty;
        showToast(key === 'pricing' ? 'Đã lưu bảng giá.' : `Đã lưu cấu hình "${key}".`);
        await loadCurrentTab();
      },
    });
  });

  el.list.addEventListener('click', async (event) => {
    const totpEnrollBtn = event.target.closest('[data-open-totp-enroll="true"]');
    if (totpEnrollBtn && state.session) {
      showGate(state.session, true);
      return;
    }

    const inspectBtn = event.target.closest('[data-inspect]');
    if (inspectBtn) {
      try {
        await inspectEntity(inspectBtn.dataset.inspect, inspectBtn.dataset.id);
      } catch (err) {
        showToast(err?.message || 'Không thể tải chi tiết.', true);
      }
      return;
    }

    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'demo-reset') {
      openConfirm({
        title: 'Đặt lại dữ liệu Cửa hàng Demo Sandbox',
        summary: 'Thao tác này xóa giao dịch thử nghiệm trong sandbox để chuẩn bị buổi demo mới.',
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/stores/${id}/demo-reset`, { method: 'POST', body: { requestId, reason, confirmation } });
          showToast('Đã đặt lại cửa hàng Demo Sandbox.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'trial-extension') {
      openConfirm({
        title: 'Gia hạn dùng thử cho cửa hàng',
        summary: 'Ops Admin tối đa 7 ngày/lần mỗi 30 ngày; Super Admin tối đa 365 ngày.',
        requireWord: false,
        extraHtml: '<div class="field"><label for="extra-duration">Số ngày dùng thử thêm</label><input id="extra-duration" name="duration" type="number" min="1" max="365" value="7" required></div>',
        onSubmit: async ({ requestId, reason, form }) => {
          const duration = Number(form.querySelector('[name="duration"]').value);
          await api(`/api/platform/stores/${id}/trial`, { method: 'POST', body: { requestId, reason, duration } });
          showToast(`Đã gia hạn ${duration} ngày dùng thử.`);
          await loadCurrentTab();
        },
      });
    } else if (action === 'ai-bonus') {
      openConfirm({
        title: 'Tặng lượt AI bổ sung',
        summary: 'Cộng thêm lượt AI vào quỹ dự phòng (ai_bonus) của cửa hàng.',
        requireWord: false,
        extraHtml: '<div class="field"><label for="extra-duration">Số lượt AI tặng thêm</label><input id="extra-duration" name="duration" type="number" min="1" max="10000" value="50" required></div>',
        onSubmit: async ({ requestId, reason, form }) => {
          const duration = Number(form.querySelector('[name="duration"]').value);
          await api(`/api/platform/stores/${id}/ai-bonus`, { method: 'POST', body: { requestId, reason, duration } });
          showToast(`Đã tặng ${duration} lượt AI.`);
          await loadCurrentTab();
        },
      });
    } else if (action === 'pro-extension') {
      openConfirm({
        title: 'Gia hạn Slink Pro (Tặng/Bù thời gian)',
        summary: 'Cộng trực tiếp số ngày Pro cho cửa hàng mà không ghi doanh thu kế toán.',
        requireWord: true,
        extraHtml: '<div class="field"><label for="extra-duration">Số ngày Pro thêm (1–730)</label><input id="extra-duration" name="duration" type="number" min="1" max="730" value="30" required></div>',
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const duration = Number(form.querySelector('[name="duration"]').value);
          await api(`/api/platform/stores/${id}/pro`, { method: 'POST', body: { requestId, reason, confirmation, duration } });
          showToast(`Đã gia hạn ${duration} ngày Pro.`);
          await loadCurrentTab();
        },
      });
    } else if (action === 'payment') {
      openConfirm({
        title: 'Ghi nhận thu tiền gói Slink Pro thủ công',
        summary: 'Chỉ thực hiện khi có chứng từ chuyển khoản ngân hàng hợp lệ.',
        requireWord: true,
        extraHtml: `
          <div class="field"><label for="extra-ref">Mã giao dịch ngân hàng</label><input id="extra-ref" name="reference" type="text" required placeholder="BANK-2026-001"></div>
          <div class="form-grid-3">
            <label>Số tháng (1, 6, 12)<input name="duration" type="number" min="1" max="12" value="1" required></label>
            <label>Số tiền VND (nguyên)<input name="amountVnd" type="text" pattern="^[1-9]\\d*$" value="99000" required></label>
          </div>
        `,
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const reference = String(form.querySelector('[name="reference"]').value || '').trim();
          const duration = Number(form.querySelector('[name="duration"]').value);
          const amountVnd = String(form.querySelector('[name="amountVnd"]').value || '').trim();
          await api(`/api/platform/stores/${id}/payment`, { method: 'POST', body: { requestId, reason, confirmation, reference, duration, amountVnd } });
          showToast('Đã ghi nhận thu tiền gói.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'referral-link') {
      openConfirm({
        title: 'Gán cửa hàng giới thiệu',
        summary: 'Liên kết cửa hàng giới thiệu (Referrer Store UUID) cho cửa hàng này.',
        requireWord: true,
        extraHtml: '<div class="field"><label for="extra-referrer">UUID Cửa hàng giới thiệu</label><input id="extra-referrer" name="referrerId" type="text" required placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"></div>',
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const referrerId = String(form.querySelector('[name="referrerId"]').value || '').trim();
          await api(`/api/platform/stores/${id}/referral`, { method: 'POST', body: { requestId, reason, confirmation, referrerId } });
          showToast('Đã liên kết cửa hàng giới thiệu.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'store-status') {
      const nextStatus = btn.dataset.status;
      const expectedStatus = btn.dataset.expected;
      openConfirm({
        title: nextStatus === 'suspended' ? 'Tạm khóa cửa hàng' : 'Mở khóa cửa hàng',
        summary: `Chuyển trạng thái cửa hàng từ "${expectedStatus}" sang "${nextStatus}".`,
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/stores/${id}/status`, { method: 'POST', body: { requestId, reason, confirmation, status: nextStatus, expectedStatus } });
          showToast('Đã cập nhật trạng thái cửa hàng.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'revoke-sessions') {
      openConfirm({
        title: 'Đăng xuất tài khoản khỏi mọi thiết bị',
        summary: 'Tăng token_version và thu hồi ngay lập tức toàn bộ phiên đăng nhập hiện hành.',
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/users/${id}/revoke-sessions`, { method: 'POST', body: { requestId, reason, confirmation } });
          showToast('Đã thu hồi toàn bộ phiên đăng nhập.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'user-status') {
      const nextStatus = btn.dataset.status;
      const expectedStatus = btn.dataset.expected;
      openConfirm({
        title: nextStatus === 'disabled' ? 'Khóa tài khoản người dùng' : 'Mở khóa tài khoản người dùng',
        summary: `Thay đổi trạng thái tài khoản từ "${expectedStatus}" sang "${nextStatus}".`,
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/users/${id}/status`, { method: 'POST', body: { requestId, reason, confirmation, status: nextStatus, expectedStatus } });
          showToast('Đã cập nhật trạng thái người dùng.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'admin-role') {
      const targetRole = btn.dataset.role;
      openConfirm({
        title: `Cập nhật quyền quản trị -> ${targetRole}`,
        summary: 'Thay đổi vai trò trong Cổng Quản trị Nội bộ và buộc xác thực 2FA lại.',
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/users/${id}/admin-role`, { method: 'POST', body: { requestId, reason, confirmation, role: targetRole } });
          showToast('Đã cập nhật quyền quản trị.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'subscription-refund') {
      const max = btn.dataset.max;
      const mayRevoke = btn.dataset.mayRevoke === 'true';
      openConfirm({
        title: 'Ghi nhận hoàn tiền thanh toán gói',
        summary: `Số tiền hoàn tối đa còn lại: ${formatVnd(max)}.`,
        requireWord: true,
        extraHtml: `
          <div class="form-grid-3">
            <label>Mã giao dịch hoàn <input name="reference" type="text" required placeholder="REFUND-01"></label>
            <label>Số tiền hoàn (VND) <input name="amountVnd" type="text" value="${escapeHtml(max)}" required></label>
          </div>
          ${mayRevoke ? '<label class="check-inline"><input type="checkbox" name="revokeEntitlement"> Thu hồi thời hạn gói tương ứng</label>' : ''}
        `,
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const reference = String(form.querySelector('[name="reference"]').value || '').trim();
          const amountVnd = String(form.querySelector('[name="amountVnd"]').value || '').trim();
          const revokeEntitlement = Boolean(form.querySelector('[name="revokeEntitlement"]')?.checked);
          await api(`/api/platform/payments/${id}/refund`, {
            method: 'POST',
            body: { requestId, reason, confirmation, reference, amountVnd, ...(mayRevoke ? { revokeEntitlement } : {}) },
          });
          showToast('Đã ghi nhận hoàn tiền.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'checkout-refund') {
      const orderCode = Number(btn.dataset.orderCode);
      const max = btn.dataset.max;
      openConfirm({
        title: `Hoàn tiền thừa lệnh payOS #${orderCode}`,
        summary: `Số tiền dư tối đa có thể hoàn: ${formatVnd(max)}.`,
        requireWord: true,
        extraHtml: `
          <div class="form-grid-3">
            <label>Mã giao dịch hoàn <input name="reference" type="text" required placeholder="REFUND-PAYOS-01"></label>
            <label>Số tiền hoàn (VND) <input name="amountVnd" type="text" value="${escapeHtml(max)}" required></label>
          </div>
        `,
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const reference = String(form.querySelector('[name="reference"]').value || '').trim();
          const amountVnd = String(form.querySelector('[name="amountVnd"]').value || '').trim();
          await api('/api/platform/subscription-checkouts/refund', {
            method: 'POST',
            body: { requestId, reason, confirmation, orderCode, reference, amountVnd },
          });
          showToast('Đã hoàn tiền thừa payOS.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'referral-proposal') {
      openConfirm({
        title: 'Đề xuất duyệt thưởng giới thiệu',
        summary: 'Gửi đề xuất thưởng giới thiệu để Super Admin xem xét phê duyệt.',
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/referrals/${id}/propose`, { method: 'POST', body: { requestId, reason, confirmation } });
          showToast('Đã gửi đề xuất duyệt thưởng.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'referral-review') {
      const nextStatus = btn.dataset.status;
      openConfirm({
        title: nextStatus === 'approved' ? 'Duyệt thưởng giới thiệu' : 'Từ chối thưởng giới thiệu',
        summary: 'Cập nhật trạng thái phiếu giới thiệu và quyền giảm giá nếu được duyệt.',
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/referrals/${id}/review`, { method: 'POST', body: { requestId, reason, confirmation, status: nextStatus } });
          showToast('Đã xử lý lượt giới thiệu.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'ai-sample-review') {
      const nextStatus = btn.dataset.status;
      const expectedStatus = btn.dataset.expected;
      openConfirm({
        title: nextStatus === 'approved' ? 'Duyệt mẫu huấn luyện AI' : 'Loại mẫu huấn luyện AI',
        summary: `Chuyển mẫu từ "${expectedStatus}" sang "${nextStatus}".`,
        requireWord: true,
        onSubmit: async ({ requestId, reason, confirmation }) => {
          await api(`/api/platform/ai-samples/${id}/review`, {
            method: 'POST',
            body: { requestId, reason, confirmation, status: nextStatus, expectedStatus },
          });
          showToast('Đã cập nhật trạng thái mẫu AI.');
          await loadCurrentTab();
        },
      });
    } else if (action === 'privacy-review' || action === 'privacy-execute-erasure') {
      const revision = Number(btn.dataset.revision || 0);
      const isExecute = action === 'privacy-execute-erasure';
      openConfirm({
        title: isExecute ? 'Thực thi xóa dữ liệu tài khoản (PDPA)' : 'Cập nhật hồ sơ Quyền riêng tư',
        summary: isExecute ? 'Cẩn trọng: thao tác này xóa vĩnh viễn PII và thu hồi toàn bộ phiên người dùng.' : `Phiên bản hiện tại: rev ${revision}`,
        requireWord: true,
        extraHtml: `
          ${isExecute ? '' : `
            <div class="field"><label for="privacy-status">Trạng thái mới</label>
              <select id="privacy-status" name="status">
                <option value="reviewing">Đang xem xét (reviewing)</option>
                <option value="awaiting-user">Chờ xác minh chủ thể (awaiting-user)</option>
                <option value="approved">Đã duyệt thực thi (approved)</option>
                <option value="fulfilled">Đã hoàn tất (fulfilled)</option>
                <option value="declined">Từ chối (declined)</option>
              </select>
            </div>
          `}
          <div class="field"><label for="privacy-ref">Mã hồ sơ đối chiếu (Evidence Ref)</label><input id="privacy-ref" name="evidenceRef" type="text" required placeholder="PDPA-2026-001"></div>
          <div class="field"><label for="privacy-reply">Phản hồi gửi chủ thể dữ liệu</label><textarea id="privacy-reply" name="reply" rows="2" required placeholder="Nội dung phản hồi chính thức..."></textarea></div>
        `,
        onSubmit: async ({ requestId, reason, confirmation, form }) => {
          const evidenceRef = String(form.querySelector('[name="evidenceRef"]').value || '').trim();
          const reply = String(form.querySelector('[name="reply"]').value || '').trim();
          const body = { requestId, reason, confirmation, revision, evidenceRef, reply };
          if (!isExecute) {
            body.status = form.querySelector('[name="status"]').value;
            await api(`/api/platform/privacy-requests/${id}/review`, { method: 'POST', body });
          } else {
            await api(`/api/platform/privacy-requests/${id}/execute-erasure`, { method: 'POST', body });
          }
          showToast('Đã cập nhật hồ sơ quyền riêng tư.');
          await loadCurrentTab();
        },
      });
    }
  });

  // Modal & Drawer Listeners
  el.cancelBtn.addEventListener('click', closeConfirm);
  el.drawerClose.addEventListener('click', closeDrawer);
  el.drawer.addEventListener('click', (e) => {
    if (e.target === el.drawer) closeDrawer();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!el.confirm.classList.contains('hidden')) closeConfirm();
      else if (!el.drawer.classList.contains('hidden')) closeDrawer();
    }
  });

  el.confirmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!pendingConfirm || el.submitBtn.disabled) return;
    el.confirmError.classList.add('hidden');
    const reason = String(el.reasonInput.value || '').trim();
    const confirmation = String(el.confirmWordInput.value || '').trim();

    if (reason.length < 3) {
      el.confirmError.textContent = 'Vui lòng nhập lý do thao tác tối thiểu 3 ký tự.';
      el.confirmError.classList.remove('hidden');
      return;
    }
    if (pendingConfirm.requireWord && confirmation !== 'XAC NHAN') {
      el.confirmError.textContent = 'Vui lòng gõ chính xác XAC NHAN để xác thực.';
      el.confirmError.classList.remove('hidden');
      return;
    }

    el.submitBtn.disabled = true;
    try {
      await pendingConfirm.onSubmit({
        requestId: uuid(),
        reason,
        confirmation: pendingConfirm.requireWord ? confirmation : undefined,
        form: el.confirmForm,
      });
      closeConfirm();
    } catch (err) {
      el.confirmError.textContent = err?.message || 'Thao tác thất bại.';
      el.confirmError.classList.remove('hidden');
      el.submitBtn.disabled = false;
    }
  });

  document.addEventListener('click', async (event) => {
    const removeBtn = event.target.closest('[data-remove-row]');
    if (removeBtn) {
      const row = removeBtn.closest('[data-pricing-plan-row],[data-cms-faq-row],[data-cms-check-row],[data-guide-article],[data-guide-cat],[data-tax-rule],[data-einvoice-row]');
      if (row) row.remove();
      return;
    }
    const addPlanBtn = event.target.closest('[data-add-pricing-plan]');
    if (addPlanBtn) {
      const list = addPlanBtn.closest('form')?.querySelector('[data-pricing-plans-list]');
      if (list.children.length >= 12) return showToast('Tối đa 12 gói.', true);
      list.insertAdjacentHTML('beforeend', views.renderPricingRow());
      list.lastElementChild.querySelector('[data-plan-field="name"]').focus();
      return;
    }
    if (event.target.closest('[data-add-cms-faq]')) {
      const list = event.target.closest('form')?.querySelector('[data-cms-faqs-list]');
      if (list) list.insertAdjacentHTML('beforeend', `<div class="form-grid-3" data-cms-faq-row style="align-items:end;padding:8px;border:1px solid var(--border);border-radius:8px"><div class="field"><label>Câu hỏi</label><input data-faq-field="q" value="" /></div><div class="field"><label>Trả lời</label><input data-faq-field="a" value="" /></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa</button></div>`);
      return;
    }
    if (event.target.closest('[data-add-cms-check]')) {
      const list = event.target.closest('form')?.querySelector('[data-cms-checks-list]');
      if (list) list.insertAdjacentHTML('beforeend', `<div class="form-grid-3" data-cms-check-row style="align-items:end;padding:8px;border:1px solid var(--border);border-radius:8px"><div class="field"><label>Key</label><input data-check-field="key" value="" /></div><div class="field"><label>Tiêu đề</label><input data-check-field="label" value="" /></div><div class="field"><label>Mô tả</label><input data-check-field="description" value="" /></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa</button></div>`);
      return;
    }
    if (event.target.closest('[data-add-guide-cat]')) {
      const list = event.target.closest('form')?.querySelector('[data-guide-cats-list]');
      if (list) list.insertAdjacentHTML('beforeend', `<div class="card" data-guide-cat style="padding:10px;border:1px solid var(--border);border-radius:8px;display:grid;gap:8px"><div class="form-grid-3" style="align-items:end"><div class="field"><label>Mã danh mục</label><input data-cat-field="id" value="muc-moi" /></div><div class="field"><label>Tên danh mục</label><input data-cat-field="name" value="Danh mục mới" /></div><div style="display:flex;gap:6px"><button type="button" class="btn btn-outline btn-sm" data-add-guide-article>+ Thêm bài</button><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa mục</button></div></div><div data-guide-articles-list style="display:grid;gap:8px"></div></div>`);
      return;
    }
    if (event.target.closest('[data-add-guide-article]')) {
      const list = event.target.closest('[data-guide-cat]')?.querySelector('[data-guide-articles-list]');
      if (list) list.insertAdjacentHTML('beforeend', `<div class="form-grid-3" data-guide-article style="padding:8px;background:var(--bg);border-radius:6px;align-items:end"><div class="field"><label>ID bài</label><input data-art-field="id" value="bai-moi" /></div><div class="field"><label>Tiêu đề</label><input data-art-field="title" value="" /></div><div class="field"><label>Phím tắt (tùy chọn)</label><input data-art-field="shortcut" value="" /></div><div class="field" style="grid-column:span 3"><label>Tóm tắt</label><input data-art-field="summary" value="" /></div><div class="field" style="grid-column:span 2"><label>Nội dung chi tiết</label><textarea data-art-field="body" rows="2"></textarea></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa bài</button></div>`);
      return;
    }
    if (event.target.closest('[data-add-tax-rule]')) {
      const list = event.target.closest('form')?.querySelector('[data-tax-rules-list]');
      if (list) list.insertAdjacentHTML('beforeend', `<div class="form-grid-3" data-tax-rule style="padding:8px;border:1px solid var(--border);border-radius:8px;align-items:end"><div class="field"><label>Mã</label><input data-tax-field="code" value="NEW_RULE" /></div><div class="field"><label>Tên nhóm ngành</label><input data-tax-field="name" value="" /></div><div class="field"><label>Ngành</label><select data-tax-field="industry"><option value="retail">Bán lẻ</option><option value="fnb">F&amp;B</option><option value="service">Dịch vụ</option><option value="other">Khác</option></select></div><div class="field"><label>Thông tư</label><input data-tax-field="circularRef" value="TT 40/2021 & TT 152" /></div><div class="field"><label>Thuế GTGT (%)</label><input data-tax-field="vatRatePct" value="1.0" /></div><div class="field"><label>Thuế TNCN (%)</label><input data-tax-field="pitRatePct" value="0.5" /></div><div class="field"><label>Ngưỡng DT (VND)</label><input type="number" data-tax-field="revenueThresholdVnd" value="100000000" /></div><div class="field"><label>Hiệu lực từ</label><input data-tax-field="effectiveFrom" value="2026-01-01" /></div><div class="field"><label>Ghi chú</label><input data-tax-field="note" value="" /></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa biểu thuế</button></div>`);
      return;
    }
    const cpBtn = event.target.closest('[data-cp-action]');
    if (!cpBtn) return;
    const act = cpBtn.dataset.cpAction;
    const id = cpBtn.dataset.id;
    cpBtn.disabled = true;
    try {
      if (act === 'vietqr-approve' || act === 'vietqr-reject') {
        const status = act === 'vietqr-approve' ? 'approved' : 'rejected';
        const item = state.cpData.items.find(v => v.id === id);
        if (!item || item.status !== 'pending') return showToast('Hãy tải lại giao dịch.', true);
        const tier = item.plan_tier === 'business' ? 'Business' : 'Pro';
        const approving = status === 'approved';
        openConfirm({
          title: approving ? 'Kiểm tra tiền đã vào tài khoản' : 'Từ chối chuyển khoản',
          summary: [item.store_name, tier, item.plan_months + ' tháng', formatVnd(item.amount_vnd), item.transfer_ref].join(' · '),
          requireWord: false,
          submitLabel: approving ? 'Đã nhận đủ tiền · Kích hoạt ' + tier : 'Xác nhận từ chối',
          onSubmit: async ({ reason }) => {
            await api(`/api/platform/vietqr-orders/${id}/review`, { method:'POST', body:{ status, note:reason } });
            showToast(approving ? 'Đã kích hoạt gói ' + tier + '.' : 'Đã từ chối giao dịch VietQR.');
            await loadCurrentTab();
          },
        });
        return;
      } else if (act === 'promo-edit') {
        const promo = state.cpData.items.find(row => row.code === id);
        const form = el.toolbarArea.querySelector('[data-cp-form="promo-upsert"]');
        if (!promo || !form) return;
        if (form.dataset.dirty && !window.confirm('Thay bản đang sửa bằng mã đã chọn?')) return;
        const fields = { code: promo.code, discountType: promo.discount_type, discountValue: promo.discount_value,
          maxUses: promo.max_uses, note: promo.note, validUntil: promo.valid_until?.slice(0,10) };
        for (const [name, value] of Object.entries(fields)) form.elements[name].value = value ?? '';
        form.elements.discountValue.focus();
        return;
      } else if (act === 'promo-toggle') {
        await api(`/api/platform/promos/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: {} });
        showToast('Đã cập nhật trạng thái mã khuyến mãi.');
      } else if (act === 'rollback-config') {
        if (!window.confirm('Khôi phục phiên bản trước của cấu hình này?')) return;
        await api('/api/platform/config/rollback', { method: 'POST', body: { eventId: id } });
        showToast('Đã khôi phục cấu hình về phiên bản trước.');
      } else if (act === 'ticket-close') {
        await api(`/api/platform/support-tickets/${id}/status`, { method: 'POST', body: { status: 'closed' } });
        showToast('Đã đóng Ticket hỗ trợ.');
      } else if (act === 'infra-cost-delete') {
        if (!window.confirm('Xóa khoản chi hạ tầng này?')) return;
        await api(`/api/platform/saas-finance/costs/${id}/delete`, { method: 'POST', body: {} });
        showToast('Đã xóa khoản chi hạ tầng.');
      }
      await loadCurrentTab();
    } catch (err) {
      showToast(err?.message || 'Thao tác thất bại.', true);
    } finally {
      if (cpBtn.isConnected) cpBtn.disabled = false;
    }
  });

  document.addEventListener('submit', async (event) => {
    const cpForm = event.target.closest('[data-cp-form]');
    if (!cpForm) return;
    event.preventDefault();
    if (cpForm.dataset.submitting) return;
    const unmatched = [...cpForm.querySelectorAll('[data-find-store]')].find(input => input.value.trim() && !input.closest('[data-store-picker]').hidden);
    if (unmatched) {
      el.searchInput.value = '';
      filterSettings();
      unmatched.focus();
      return showToast('Chọn cửa hàng trong kết quả hoặc xóa từ khóa.', true);
    }
    if (cpForm.dataset.cpForm === 'announcement-create') {
      const target = cpForm.elements.targetSegment;
      if (target.value === 'store' && !cpForm.elements.storeId.value) {
        cpForm.querySelector('[data-find-store]').focus();
        return showToast('Chọn cửa hàng nhận thông báo.', true);
      }
      if (target.value !== 'store' && !window.confirm('Gửi thông báo đến nhóm “' + target.selectedOptions[0].textContent + '”?')) return;
    }
    if (cpForm.dataset.configKey === 'vietqr') {
      const fields = cpForm.elements;
      openConfirm({
        title:'Xác nhận tài khoản nhận tiền',
        summary: fields.enabled.checked ? [fields.bankName.value, fields.accountNo.value, fields.accountName.value].join(' · ') : 'Tắt nhận chuyển khoản VietQR.',
        onSubmit: ({ reason }) => submitControlForm(cpForm, reason),
      });
      return;
    }
    await submitControlForm(cpForm).catch(err => showToast(err.message || 'Chưa lưu được thay đổi.', true));
  });

  async function submitControlForm(cpForm, confirmedReason) {
    if (cpForm.dataset.submitting) return;
    const kind = cpForm.dataset.cpForm;
    const submit = cpForm.querySelector('button[type=submit]');
    cpForm.dataset.submitting = '1';
    if (submit) submit.disabled = true;
    try {
      if (kind === 'promo-upsert') {
        await api('/api/platform/promos', {
          method: 'POST',
          body: {
            code: cpForm.elements.code.value,
            discountType: cpForm.elements.discountType.value,
            discountValue: Number(cpForm.elements.discountValue.value),
            maxUses: cpForm.elements.maxUses.value ? Number(cpForm.elements.maxUses.value) : null,
            validUntil: cpForm.elements.validUntil.value || null,
            note: cpForm.elements.note.value,
          },
        });
        showToast('Đã lưu mã khuyến mãi.');
      } else if (kind === 'announcement-create') {
        await api('/api/platform/announcements', {
          method: 'POST',
          body: {
            title: cpForm.elements.title.value,
            channel: cpForm.elements.channel.value,
            targetSegment: cpForm.elements.targetSegment.value,
            storeId: cpForm.elements.storeId?.value.trim() || undefined,
            body: cpForm.elements.body.value,
          },
        });
        showToast('Đã phát thông báo tới phân khúc đã chọn.');
      } else if (kind === 'config-vietqr') {
        await api('/api/platform/config/extended', {
          method: 'POST',
          body: {
            key: 'vietqr',
            revision: Number(cpForm.dataset.revision || 0),
            reason: confirmedReason,
            value: {
              enabled: Boolean(cpForm.elements.enabled.checked),
              bankBin: cpForm.elements.bankBin.value,
              bankName: cpForm.elements.bankName.value,
              accountNo: cpForm.elements.accountNo.value,
              accountName: cpForm.elements.accountName.value,
              transferPrefix: cpForm.elements.transferPrefix.value,
              note: cpForm.elements.note.value,
            },
          },
        });
        showToast('Đã lưu thông tin VietQR.');
      } else if (kind === 'config-flags') {
        const value = { ...state.cpData.settings?.['feature-flags']?.value };
        cpForm.querySelectorAll('[data-flag-card]').forEach((card) => {
          const fk = card.dataset.flagKey;
          const allowedPlans = Array.from(card.querySelectorAll('[data-flag-plan]:checked')).map((cb) => cb.dataset.flagPlan);
          const allowedStoreIds = String(card.querySelector('[data-flag-field="allowedStoreIds"]')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
          const status = card.querySelector('[data-flag-field="status"]').value;
          value[fk] = {
            enabled: status === 'enabled',
            killSwitch: status === 'stopped',
            rolloutPercent: Number(card.querySelector('[data-flag-field="rolloutPercent"]')?.value ?? 100),
            explicitPlans: true, allowedPlans,
            allowedStoreIds,
            description: String(card.querySelector('[data-flag-field="description"]')?.value || '').trim(),
          };
        });
        await api('/api/platform/config/extended', { method: 'POST', body: { key: 'feature-flags', revision: Number(cpForm.dataset.revision || 0), reason: cpForm.elements.reason.value, value } });
        showToast('Đã lưu phạm vi sử dụng tính năng.');
      } else if (kind === 'config-cms-home') {
        const faqs = Array.from(cpForm.querySelectorAll('[data-cms-faq-row]')).map((r) => ({ q: r.querySelector('[data-faq-field="q"]').value.trim(), a: r.querySelector('[data-faq-field="a"]').value.trim() })).filter((f) => f.q && f.a);
        const onboardingChecklist = Array.from(cpForm.querySelectorAll('[data-cms-check-row]')).map((r) => ({ key: r.querySelector('[data-check-field="key"]').value.trim(), label: r.querySelector('[data-check-field="label"]').value.trim(), description: r.querySelector('[data-check-field="description"]').value.trim() })).filter((i) => i.key && i.label);
        const value = {
          heroTitle: cpForm.elements.heroTitle.value.trim(),
          heroSubtitle: cpForm.elements.heroSubtitle.value.trim(),
          heroCtaPrimary: cpForm.elements.heroCtaPrimary.value.trim(),
          heroCtaSecondary: cpForm.elements.heroCtaSecondary.value.trim(),
          noticeText: cpForm.elements.noticeText.value.trim(),
          apkDownloadUrl: state.cpData.settings?.['cms-home']?.value?.apkDownloadUrl || '/download/android',
          apkVersion: state.cpData.settings?.['cms-home']?.value?.apkVersion || '',
          faqs,
          onboardingChecklist,
        };
        await api('/api/platform/config/extended', { method: 'POST', body: { key: 'cms-home', revision: Number(cpForm.dataset.revision || 0), reason: cpForm.elements.reason.value, value } });
        showToast('Đã lưu CMS Trang chủ.');
      } else if (kind === 'config-guides') {
        const categories = Array.from(cpForm.querySelectorAll('[data-guide-cat]')).map((catEl) => ({
          id: catEl.querySelector('[data-cat-field="id"]').value.trim(),
          name: catEl.querySelector('[data-cat-field="name"]').value.trim(),
          articles: Array.from(catEl.querySelectorAll('[data-guide-article]')).map((artEl) => {
            const shortcut = artEl.querySelector('[data-art-field="shortcut"]').value.trim();
            return {
              id: artEl.querySelector('[data-art-field="id"]').value.trim(),
              title: artEl.querySelector('[data-art-field="title"]').value.trim(),
              summary: artEl.querySelector('[data-art-field="summary"]').value.trim(),
              body: artEl.querySelector('[data-art-field="body"]').value.trim(),
              ...(shortcut ? { shortcut } : {}),
            };
          }).filter((a) => a.id && a.title),
        })).filter((c) => c.id && c.name);
        const value = { title: cpForm.elements.title.value.trim(), subtitle: cpForm.elements.subtitle.value.trim(), categories };
        await api('/api/platform/config/extended', { method: 'POST', body: { key: 'guides', revision: Number(cpForm.dataset.revision || 0), reason: cpForm.elements.reason.value, value } });
        showToast('Đã xuất bản Hướng dẫn.');
      } else if (kind === 'config-tax-rules') {
        const rules = Array.from(cpForm.querySelectorAll('[data-tax-rule]')).map((r) => ({
          code: r.querySelector('[data-tax-field="code"]').value.trim(),
          name: r.querySelector('[data-tax-field="name"]').value.trim(),
          industry: r.querySelector('[data-tax-field="industry"]').value,
          circularRef: r.querySelector('[data-tax-field="circularRef"]').value.trim(),
          vatRatePct: r.querySelector('[data-tax-field="vatRatePct"]').value.trim(),
          pitRatePct: r.querySelector('[data-tax-field="pitRatePct"]').value.trim(),
          revenueThresholdVnd: Number(r.querySelector('[data-tax-field="revenueThresholdVnd"]').value || 0),
          effectiveFrom: r.querySelector('[data-tax-field="effectiveFrom"]').value.trim(),
          note: r.querySelector('[data-tax-field="note"]').value.trim(),
        })).filter((r) => r.code && r.name);
        const eInvoiceHub = state.cpData.settings?.['tax-rules']?.value?.eInvoiceHub || [];
        const value = { rules, reportHeaderNote: cpForm.elements.reportHeaderNote.value.trim(), eInvoiceHub };
        await api('/api/platform/config/extended', { method: 'POST', body: { key: 'tax-rules', revision: Number(cpForm.dataset.revision || 0), reason: cpForm.elements.reason.value, value } });
        showToast('Đã lưu quy tắc Thuế.');
      } else if (kind === 'config-remote') {
        const value = {
          maxImageUploadMb: Number(cpForm.elements.maxImageUploadMb.value),
          defaultTrialDays: state.cpData.settings?.pricing?.value?.trialDays ?? 14,
          sessionIdleMinutes: Number(cpForm.elements.sessionIdleMinutes.value),
          loginMaxAttempts: Number(cpForm.elements.loginMaxAttempts.value),
          pwaVersionNote: cpForm.elements.pwaVersionNote.value.trim(),
        };
        await api('/api/platform/config/extended', { method: 'POST', body: { key: 'remote-config', revision: Number(cpForm.dataset.revision || 0), reason: cpForm.elements.reason.value, value } });
        showToast('Đã lưu Remote Config.');
      } else if (kind === 'infra-cost-add') {
        await api('/api/platform/saas-finance/costs', {
          method: 'POST',
          body: {
            vendor: cpForm.elements.vendor.value,
            category: cpForm.elements.category.value,
            cycle: cpForm.elements.cycle.value,
            amountVnd: Number(cpForm.elements.amountVnd.value || 0),
            billingDay: cpForm.elements.billingDay.value ? Number(cpForm.elements.billingDay.value) : null,
            ownerEmail: cpForm.elements.ownerEmail.value,
            note: cpForm.elements.note.value,
          },
        });
        showToast('Đã lưu khoản chi hạ tầng.');
      } else if (kind === 'ticket-reply') {
        const tid = cpForm.dataset.id;
        await api(`/api/platform/support-tickets/${tid}/reply`, {
          method: 'POST',
          body: {
            body: cpForm.elements.body.value,
            nextStatus: cpForm.elements.nextStatus.value,
            assignedTo: cpForm.elements.assignedTo.value.trim(),
          },
        });
        showToast('Đã gửi phản hồi Ticket.');
      } else if (kind === 'config-extended') {
        const parsed = JSON.parse(cpForm.elements.jsonValue.value);
        await api('/api/platform/config/extended', {
          method: 'POST',
          body: {
            key: cpForm.dataset.configKey,
            revision: Number(cpForm.dataset.revision || 0),
            reason: cpForm.elements.reason.value,
            value: parsed,
          },
        });
        showToast(`Đã lưu & phát hành cấu hình ${cpForm.dataset.configKey}.`);
      }
      delete cpForm.dataset.dirty;
      if (cpForm.isConnected) await loadCurrentTab().catch(showLoadFailure);
    } finally {
      delete cpForm.dataset.submitting;
      if (submit) submit.disabled = false;
    }
  }

  cp?.initCmdK(
    (tab, search = '') => {
      if (tab !== state.tab && !canLeaveTab()) return;
      closeNavigation();
      state.tab = tab;
      state.offset = 0;
      state.storeFilter = '';
      state.search = el.searchInput.value = search;
      loadCurrentTab().catch(showLoadFailure);
    },
    (storeId) => { inspectEntity('store', storeId).catch((e) => showToast(e.message, true)); },
    showToast
  );

  boot();
})();
