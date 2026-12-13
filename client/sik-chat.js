(function () {
  'use strict';

  var S = window.SlinkApp;
  if (!S) return;

  var state = {
    open: false,
    loading: false,
    storeId: '',
    circuitOpen: false,
    circuitReason: '',
    messages: [],
    pendingActions: [],
  };

  function ensureRoot() {
    var root = document.getElementById('sik-fab-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'sik-fab-root';
      root.className = 'sik-fab-root';
      root.hidden = true;
      document.body.appendChild(root);
    }
    return root;
  }

  function esc(value) {
    return S.fn.esc ? S.fn.esc(value) : String(value ?? '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function canUseSik() {
    if (!S.dom.appShell || S.dom.appShell.hidden) return false;
    if (!S.state.authSession?.user || !S.state.store?.id) return false;
    var role = S.state.membership?.role || S.state.store?.role;
    if (role === 'affiliate') return false;
    return true;
  }

  function formatRemaining(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'Sắp hết hạn';
    var mins = Math.ceil(ms / 60000);
    return 'Còn ~' + mins + ' phút';
  }

  async function refreshPending(storeId) {
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/pending');
      if (state.storeId === storeId && Array.isArray(data?.actions)) {
        state.pendingActions = data.actions;
        renderWidget();
      }
    } catch { /* Silent background sync */ }
  }

  async function refreshStatus(storeId) {
    try {
      var status = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/status');
      if (state.storeId === storeId && status) {
        state.circuitOpen = Boolean(status.circuitOpen);
        state.circuitReason = status.circuitReason || '';
        renderWidget();
      }
    } catch { /* Keep interactive UI */ }
  }

  function mergePendingAction(action) {
    if (!action?.id) return;
    var idx = state.pendingActions.findIndex(function (item) { return item.id === action.id; });
    if (idx >= 0) state.pendingActions[idx] = action;
    else state.pendingActions.unshift(action);
  }

  async function handleActionDecision(actionId, verb, button) {
    if (!state.storeId || !actionId) return;
    if (button) button.disabled = true;
    try {
      var endpoint = '/api/stores/' + encodeURIComponent(state.storeId) + '/sik/actions/' + encodeURIComponent(actionId) + '/' + verb;
      var result = await S.fn.apiRequest(endpoint, { method: 'POST', body: {} });
      if (verb === 'cancel') {
        state.pendingActions = state.pendingActions.filter(function (a) { return a.id !== actionId; });
        S.fn.toast?.('Đã hủy đề xuất', 'Chưa có thay đổi nào được ghi nhận.', 'info');
      } else if (result?.action) {
        mergePendingAction(result.action);
        var title = verb === 'confirm' ? 'Đã xác nhận thao tác SIK' : 'Đã hoàn tác thao tác';
        S.fn.toast?.(title, result.action.resultSummary || '', 'success');
        if (typeof S.fn.loadStore === 'function') S.fn.loadStore().catch(function () {});
      }
      renderWidget();
    } catch (err) {
      if (button) button.disabled = false;
      S.fn.toast?.('Không thực hiện được', err?.message || 'Vui lòng thử lại.', 'error');
    }
  }

  async function sendChatMessage(rawText) {
    var text = String(rawText || '').trim();
    if (!text || state.loading || !state.storeId) return;
    state.messages.push({ role: 'user', text: text });
    state.loading = true;
    renderWidget();
    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(state.storeId) + '/sik/chat', {
        method: 'POST',
        body: { message: text },
      });
      if (res?.circuitOpen) {
        state.circuitOpen = true;
        state.circuitReason = '';
      }
      if (Array.isArray(res?.pendingActions)) {
        res.pendingActions.forEach(mergePendingAction);
      }
      state.messages.push({
        role: 'assistant',
        text: res?.reply || 'Đã xử lý xong.',
        meta: res?.preFiltered ? '0đ · phản hồi nhanh' : (res?.modelUsed || ''),
      });
    } catch (err) {
      state.messages.push({
        role: 'assistant',
        text: err?.message || 'Trợ lý SIK đang bận. Các chức năng POS, Kho và Sổ quỹ vẫn hoạt động bình thường.',
        error: true,
      });
    } finally {
      state.loading = false;
      renderWidget();
      var bodyEl = document.querySelector('#sik-fab-root .sik-messages');
      if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
    }
  }

  function renderActionCard(action) {
    var status = action.status;
    if (status === 'pending') {
      return [
        "<article class='sik-action-card' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><span class='badge badge-warning'>Chờ xác nhận</span><small>" + esc(formatRemaining(action.expires_at)) + '</small></div>',
        "<p class='sik-action-summary'>" + esc(action.summary_text) + '</p>',
        "<div class='sik-action-btns'>",
        "<button type='button' class='btn btn-primary btn-sm' data-sik-confirm='" + esc(action.id) + "'>Xác nhận</button>",
        "<button type='button' class='btn btn-secondary btn-sm' data-sik-cancel='" + esc(action.id) + "'>Hủy</button>",
        '</div></article>',
      ].join('');
    }
    if (status === 'confirmed') {
      return [
        "<article class='sik-action-card is-confirmed' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><span class='badge badge-success'>Đã áp dụng</span><small>" + esc(formatRemaining(action.undo_deadline_at || action.undoDeadlineAt)) + '</small></div>',
        "<p class='sik-action-summary'>" + esc(action.resultSummary || action.result_summary || action.summary_text) + '</p>',
        "<div class='sik-action-btns'>",
        "<button type='button' class='btn btn-secondary btn-sm' data-sik-undo='" + esc(action.id) + "'>Hoàn tác (1 chạm)</button>",
        '</div></article>',
      ].join('');
    }
    return [
      "<article class='sik-action-card is-undone'>",
      "<div class='sik-action-head'><span class='badge'>Đã hoàn tác</span></div>",
      "<p class='sik-action-summary'>" + esc(action.resultSummary || action.result_summary || action.summary_text) + '</p>',
      '</article>',
    ].join('');
  }

  function renderWidget() {
    var root = ensureRoot();
    if (!canUseSik()) {
      root.hidden = true;
      return;
    }
    root.hidden = false;
    var activePendingCount = state.pendingActions.filter(function (a) { return a.status === 'pending'; }).length;

    if (!state.open) {
      root.innerHTML = [
        "<button type='button' class='sik-fab-btn' data-sik-toggle aria-label='Mở trợ lý SIK'>",
        "<span class='sik-fab-dot' aria-hidden='true'>✦</span>",
        "<span>Trợ lý SIK</span>",
        activePendingCount ? "<span class='sik-fab-count'>" + activePendingCount + '</span>' : '',
        '</button>',
      ].join('');
      bindEvents(root);
      return;
    }

    var msgsHtml = state.messages.length
      ? state.messages.map(function (m) {
        return "<div class='sik-msg " + (m.role === 'user' ? 'is-user' : 'is-bot') + (m.error ? ' is-error' : '') + "'><p>" + esc(m.text).replace(/\n/g, '<br>') + '</p>' + (m.meta ? "<small class='sik-msg-meta'>" + esc(m.meta) + '</small>' : '') + '</div>';
      }).join('')
      : "<div class='sik-empty'><p>Hỏi SIK doanh thu hôm nay, hàng sắp hết hoặc ra lệnh nhập kho / ghi chi an toàn 2 pha.</p><div class='sik-chips'><button type='button' class='sik-chip' data-sik-prompt='Hàng sắp hết'>Hàng sắp hết</button><button type='button' class='sik-chip' data-sik-prompt='Doanh thu hôm nay'>Doanh thu hôm nay</button></div></div>";

    var cardsHtml = state.pendingActions.slice(0, 5).map(renderActionCard).join('');
    var circuitBanner = state.circuitOpen
      ? "<div class='sik-circuit-banner'>Trợ lý SIK đang tạm bảo trì. 6 phân hệ POS, Kho &amp; Sổ quỹ vẫn hoạt động bình thường 100%.</div>"
      : '';

    root.innerHTML = [
      "<section class='sik-drawer' aria-label='Trợ lý điều hành SIK'>",
      "<header class='sik-drawer-head'>",
      "<div><strong>Trợ lý SIK</strong><small>Xác nhận 2 pha · Hoàn tác 10 phút</small></div>",
      "<button type='button' class='btn btn-ghost btn-sm' data-sik-toggle aria-label='Đóng trợ lý SIK'>✕</button>",
      '</header>',
      circuitBanner,
      "<div class='sik-messages'>" + msgsHtml + (state.loading ? "<div class='sik-msg is-bot'><em>Đang kiểm tra dữ liệu cửa hàng…</em></div>" : '') + '</div>',
      cardsHtml ? "<div class='sik-pending-list'>" + cardsHtml + '</div>' : '',
      "<form class='sik-input-bar' data-sik-form>",
      "<input type='text' class='input' name='sikInput' maxlength='600' placeholder='VD: nhập 5 thùng sữa ông thọ...' autocomplete='off'" + (state.loading ? ' disabled' : '') + ' />',
      "<button type='submit' class='btn btn-primary btn-sm'" + (state.loading ? ' disabled' : '') + '>Gửi</button>',
      '</form></section>',
    ].join('');
    bindEvents(root);
  }

  function bindEvents(root) {
    root.querySelectorAll('[data-sik-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.open = !state.open;
        renderWidget();
        if (state.open && state.storeId) refreshPending(state.storeId);
      });
    });
    root.querySelectorAll('[data-sik-prompt]').forEach(function (btn) {
      btn.addEventListener('click', function () { sendChatMessage(btn.dataset.sikPrompt); });
    });
    root.querySelectorAll('[data-sik-confirm]').forEach(function (btn) {
      btn.addEventListener('click', function () { handleActionDecision(btn.dataset.sikConfirm, 'confirm', btn); });
    });
    root.querySelectorAll('[data-sik-undo]').forEach(function (btn) {
      btn.addEventListener('click', function () { handleActionDecision(btn.dataset.sikUndo, 'undo', btn); });
    });
    root.querySelectorAll('[data-sik-cancel]').forEach(function (btn) {
      btn.addEventListener('click', function () { handleActionDecision(btn.dataset.sikCancel, 'cancel', btn); });
    });
    var form = root.querySelector('[data-sik-form]');
    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = form.elements.sikInput;
        var val = input?.value || '';
        if (input) input.value = '';
        sendChatMessage(val);
      });
    }
  }

  S.fn.syncSikWidget = function syncSikWidget() {
    var nextStoreId = S.state.store?.id || '';
    if (nextStoreId !== state.storeId) {
      state.storeId = nextStoreId;
      state.messages = [];
      state.pendingActions = [];
      state.circuitOpen = false;
      state.open = false;
      if (nextStoreId && canUseSik()) {
        refreshStatus(nextStoreId);
        refreshPending(nextStoreId);
      }
    }
    renderWidget();
  };
})();
