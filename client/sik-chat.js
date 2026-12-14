(function () {
  'use strict';

  var S = window.Slink;
  if (!S) return;

  var SLASH_COMMANDS = [
    { cmd: '/doanhthu', label: 'Doanh thu hôm nay', autoSend: true },
    { cmd: '/tonkho', label: 'Hàng sắp hết', autoSend: true },
    { cmd: '/canbang', label: 'Cân bằng kho', autoSend: true },
    { cmd: '/congno', label: 'Công nợ khách', autoSend: true },
    { cmd: '/tim ', label: 'Tìm sản phẩm', autoSend: false },
    { cmd: '/mo ', label: 'Mở màn hình', autoSend: false },
    { cmd: '/tudong', label: 'Quy tắc tự động', autoSend: true },
  ];

  var state = {
    desktopMode: 'closed', // 'closed' | 'split' | 'full'
    mobileMode: 'work',    // 'work' | 'sik'
    loading: false,
    storeId: '',
    circuitOpen: false,
    messages: [],
    pendingActions: [],
    inFlightActions: new Set(),
    slashDismissed: false,
    slashIndex: 0,
  };

  function esc(value) {
    return S.fn.esc ? S.fn.esc(value) : String(value ?? '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function formatRemaining(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'Sắp hết hạn';
    return 'Còn ~' + Math.ceil(ms / 60000) + ' phút';
  }

  function isMobileViewport() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
  }

  function canUseSik() {
    if (!S.dom.appShell || S.dom.appShell.hidden) return false;
    if (!S.state.authSession?.user || !S.state.store?.id) return false;
    if (S.state.authSession.user.impersonateStoreId) return false;
    if (S.state.page === 'pos') return false;
    var role = S.state.store?.role || S.state.membership?.role;
    return role !== 'affiliate';
  }

  function isPaneVisible() {
    if (!canUseSik()) return false;
    return isMobileViewport() ? state.mobileMode === 'sik' : state.desktopMode !== 'closed';
  }

  function filteredSlashCommands(value) {
    if (state.slashDismissed) return [];
    var raw = String(value || '');
    if (!raw.startsWith('/') || raw.indexOf(' ') !== -1) return [];
    var q = raw.toLowerCase();
    return SLASH_COMMANDS.filter(function (item) {
      return item.cmd.toLowerCase().startsWith(q) || item.label.toLowerCase().includes(q.slice(1));
    });
  }

  function updateSlashMenuDom(inputVal) {
    var menu = document.getElementById('sik-slash-menu');
    if (!menu) return;
    var matches = filteredSlashCommands(inputVal);
    if (!matches.length) {
      menu.hidden = true;
      menu.innerHTML = '';
      state.slashIndex = 0;
      return;
    }
    if (state.slashIndex >= matches.length) state.slashIndex = 0;
    menu.hidden = false;
    menu.innerHTML = matches.map(function (item, idx) {
      return "<button type='button' role='option' class='sik-slash-item" + (idx === state.slashIndex ? ' is-active' : '') + "' data-sik-slash-cmd='" + esc(item.cmd) + "' data-auto-send='" + (item.autoSend ? '1' : '0') + "'><code>" + esc(item.cmd.trim()) + '</code><span>' + esc(item.label) + '</span></button>';
    }).join('');
  }

  function syncNavControlsAndLayout() {
    var shell = S.dom.appShell;
    var pane = document.getElementById('sik-pane');
    var allowed = canUseSik();
    var mobile = isMobileViewport();
    var paneOpen = isPaneVisible();

    if (shell) {
      shell.classList.toggle('sik-split', allowed && !mobile && state.desktopMode === 'split');
      shell.classList.toggle('sik-fullscreen', allowed && !mobile && state.desktopMode === 'full');
      shell.classList.toggle('sik-mobile-active', allowed && mobile && state.mobileMode === 'sik');
    }
    if (pane) pane.hidden = !paneOpen;

    var pendingCount = state.pendingActions.filter(function (a) { return a.status === 'pending'; }).length;
    document.querySelectorAll('[data-sik-badge]').forEach(function (el) {
      el.hidden = pendingCount <= 0;
      el.textContent = String(pendingCount > 99 ? '99+' : pendingCount);
    });

    var topbarBtn = document.getElementById('topbar-sik-btn');
    var desktopOpen = allowed && !mobile && state.desktopMode !== 'closed';
    if (topbarBtn) {
      topbarBtn.classList.toggle('is-active', desktopOpen);
      topbarBtn.setAttribute('aria-expanded', String(desktopOpen));
    }

    document.querySelectorAll('[data-sik-mobile-mode]').forEach(function (btn) {
      var active = btn.dataset.sikMobileMode === state.mobileMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  async function refreshStatus(storeId) {
    try {
      var status = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/status');
      if (state.storeId === storeId && status) {
        state.circuitOpen = Boolean(status.circuitOpen);
        renderPane();
      }
    } catch { /* silent */ }
  }

  async function refreshPending(storeId) {
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/pending');
      if (state.storeId === storeId && Array.isArray(data?.actions)) {
        state.pendingActions = data.actions;
        renderPane();
      }
    } catch { /* silent */ }
  }

  function mergePendingAction(action) {
    if (!action?.id) return;
    var idx = state.pendingActions.findIndex(function (item) { return item.id === action.id; });
    if (idx >= 0) state.pendingActions[idx] = action;
    else state.pendingActions.unshift(action);
  }

  async function handleActionDecision(actionId, verb, button) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !actionId || state.inFlightActions.has(actionId)) return;
    state.inFlightActions.add(actionId);
    if (button) button.disabled = true;
    renderPane();
    try {
      var endpoint = '/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/actions/' + encodeURIComponent(actionId) + '/' + verb;
      var result = await S.fn.apiRequest(endpoint, { method: 'POST', body: {} });
      if (state.storeId !== reqStoreId) return;
      if (verb === 'cancel') {
        state.pendingActions = state.pendingActions.filter(function (a) { return a.id !== actionId; });
        S.fn.toast?.('Đã hủy đề xuất', '', 'info');
      } else if (result?.action) {
        mergePendingAction(result.action);
        var title = verb === 'confirm' ? 'Đã áp dụng' : 'Đã hoàn tác';
        S.fn.toast?.(title, result.action.resultSummary || '', 'success');
        if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains('products', 'inventory', 'finance', 'purchases', 'orders');
      }
    } catch (err) {
      if (state.storeId === reqStoreId) S.fn.toast?.('Không thực hiện được', err?.message || 'Vui lòng thử lại.', 'error');
    } finally {
      state.inFlightActions.delete(actionId);
      if (state.storeId === reqStoreId) renderPane();
    }
  }

  async function handleConfirmBatch(button) {
    var reqStoreId = state.storeId;
    var pendingIds = state.pendingActions.filter(function (a) { return a.status === 'pending'; }).map(function (a) { return a.id; }).slice(0, 20);
    if (!reqStoreId || !pendingIds.length) return;
    if (button) button.disabled = true;
    pendingIds.forEach(function (id) { state.inFlightActions.add(id); });
    renderPane();
    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/actions/confirm-batch', {
        method: 'POST',
        body: { actionIds: pendingIds },
      });
      if (state.storeId !== reqStoreId) return;
      if (Array.isArray(res?.actions)) res.actions.forEach(mergePendingAction);
      S.fn.toast?.('Đã duyệt ' + (res?.confirmedCount || 0) + ' đề xuất', '', 'success');
      if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains('products', 'inventory', 'finance', 'purchases', 'orders');
    } catch (err) {
      if (state.storeId === reqStoreId) S.fn.toast?.('Duyệt hàng loạt thất bại', err?.message || 'Thử lại từng thẻ.', 'error');
    } finally {
      pendingIds.forEach(function (id) { state.inFlightActions.delete(id); });
      if (state.storeId === reqStoreId) renderPane();
    }
  }

  async function sendChatMessage(rawText) {
    var text = String(rawText || '').trim();
    var reqStoreId = state.storeId;
    if (!text || state.loading || !reqStoreId) return;

    var compactHistory = state.messages
      .filter(function (m) { return !m.error && (m.role === 'user' || m.role === 'assistant'); })
      .slice(-4)
      .map(function (m) { return { role: m.role, content: String(m.text || '').slice(0, 400) }; });

    state.slashDismissed = false;
    state.slashIndex = 0;
    state.messages.push({ role: 'user', text: text });
    state.loading = true;
    renderPane();

    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/chat', {
        method: 'POST',
        body: { message: text, history: compactHistory },
      });
      if (state.storeId !== reqStoreId) return;
      state.circuitOpen = Boolean(res?.circuitOpen);
      if (Array.isArray(res?.pendingActions)) res.pendingActions.forEach(mergePendingAction);
      state.messages.push({
        role: 'assistant',
        text: res?.reply || 'Đã xử lý xong.',
      });
      if (Array.isArray(res?.uiActions)) {
        res.uiActions.forEach(function (act) {
          if (act?.type === 'navigate' && act.route && typeof S.fn.routeTo === 'function') {
            if (isMobileViewport()) state.mobileMode = 'work';
            S.fn.routeTo(act.route);
          }
        });
      }
    } catch (err) {
      if (state.storeId !== reqStoreId) return;
      state.messages.push({
        role: 'assistant',
        text: err?.message || 'SIK đang bận. Vui lòng thử lại.',
        error: true,
      });
    } finally {
      if (state.storeId === reqStoreId) {
        state.loading = false;
        renderPane();
        var bodyEl = document.querySelector('#sik-pane .sik-messages');
        if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
      }
    }
  }

  function renderActionCard(action) {
    var busy = state.inFlightActions.has(action.id);
    if (action.status === 'pending') {
      return [
        "<article class='sik-action-card' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><span class='badge badge-warning'>Chờ duyệt</span><small>" + esc(formatRemaining(action.expires_at)) + '</small></div>',
        "<p class='sik-action-summary'>" + esc(action.summary_text) + '</p>',
        "<div class='sik-action-btns'>",
        "<button type='button' class='btn btn-primary btn-sm' data-sik-confirm='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">Xác nhận</button>",
        "<button type='button' class='btn btn-secondary btn-sm' data-sik-cancel='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">Hủy</button>",
        '</div></article>',
      ].join('');
    }
    if (action.status === 'confirmed') {
      return [
        "<article class='sik-action-card is-confirmed' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><span class='badge badge-success'>Đã áp dụng</span><small>" + esc(formatRemaining(action.undo_deadline_at || action.undoDeadlineAt)) + '</small></div>',
        "<p class='sik-action-summary'>" + esc(action.resultSummary || action.result_summary || action.summary_text) + '</p>',
        "<div class='sik-action-btns'>",
        "<button type='button' class='btn btn-secondary btn-sm' data-sik-undo='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">Hoàn tác</button>",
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

  function applySlashSelection(cmd, autoSend) {
    var input = document.querySelector('#sik-pane input[name="sikInput"]');
    state.slashDismissed = true;
    state.slashIndex = 0;
    updateSlashMenuDom('');
    if (autoSend) {
      if (input) input.value = '';
      sendChatMessage(cmd);
      return;
    }
    if (input) {
      input.value = cmd;
      input.focus();
      if (input.setSelectionRange) input.setSelectionRange(cmd.length, cmd.length);
    }
  }

  function renderPane() {
    var pane = document.getElementById('sik-pane');
    if (!pane) return;
    if (!pane.dataset.sikBound) {
      pane.dataset.sikBound = '1';
      pane.addEventListener('click', handlePaneClick);
      pane.addEventListener('submit', handlePaneSubmit);
      pane.addEventListener('input', handlePaneInput);
      pane.addEventListener('keydown', handlePaneKeydown);
    }

    syncNavControlsAndLayout();
    if (!isPaneVisible()) return;

    var prevInput = pane.querySelector('input[name="sikInput"]');
    var savedVal = prevInput ? prevInput.value : '';
    var hadFocus = Boolean(prevInput && document.activeElement === prevInput);
    var selStart = hadFocus && prevInput.selectionStart != null ? prevInput.selectionStart : null;
    var selEnd = hadFocus && prevInput.selectionEnd != null ? prevInput.selectionEnd : null;

    var pendingOnly = state.pendingActions.filter(function (a) { return a.status === 'pending'; });
    var msgsHtml = state.messages.map(function (m) {
      return "<div class='sik-msg " + (m.role === 'user' ? 'is-user' : 'is-bot') + (m.error ? ' is-error' : '') + "'><p>" + esc(m.text).replace(/\n/g, '<br>') + '</p></div>';
    }).join('');
    var batchBar = pendingOnly.length >= 2
      ? "<div class='sik-batch-bar'><span><strong>" + pendingOnly.length + "</strong> đề xuất</span><button type='button' class='btn btn-primary btn-sm' data-sik-confirm-batch>Duyệt tất cả</button></div>"
      : '';
    var cardsHtml = state.pendingActions.slice(0, 10).map(renderActionCard).join('');

    var mobile = isMobileViewport();
    var headerControls = mobile
      ? "<button type='button' class='btn btn-ghost btn-sm' data-sik-close aria-label='Đóng'>✕</button>"
      : "<button type='button' class='btn btn-ghost btn-sm' data-sik-expand>" + (state.desktopMode === 'full' ? 'Thu nhỏ' : 'Mở rộng') + "</button><button type='button' class='btn btn-ghost btn-sm' data-sik-close aria-label='Đóng'>✕</button>";

    var circuitBanner = state.circuitOpen
      ? "<div class='sik-circuit-banner'>AI tạm nghỉ · Lệnh / vẫn hoạt động</div>"
      : '';

    pane.innerHTML = [
      "<header class='sik-pane-head'>",
      '<strong>✦ SIK</strong>',
      "<div class='sik-pane-controls'>" + headerControls + '</div>',
      '</header>',
      circuitBanner,
      "<div class='sik-messages'>" + msgsHtml + (state.loading ? "<div class='sik-msg is-bot'><em>…</em></div>" : '') + '</div>',
      batchBar,
      cardsHtml ? "<div class='sik-pending-list'>" + cardsHtml + '</div>' : '',
      "<div class='sik-input-wrap'>",
      "<div id='sik-slash-menu' class='sik-slash-menu' role='listbox' hidden></div>",
      "<form class='sik-input-bar' data-sik-form><input type='text' class='input' name='sikInput' maxlength='600' placeholder='Nhắn hoặc gõ /' autocomplete='off'" + (state.loading ? ' disabled' : '') + " /><button type='submit' class='btn btn-primary btn-sm'" + (state.loading ? ' disabled' : '') + '>Gửi</button></form>',
      '</div>',
    ].join('');

    var nextInput = pane.querySelector('input[name="sikInput"]');
    if (nextInput && savedVal) nextInput.value = savedVal;
    updateSlashMenuDom(savedVal);
    if (nextInput && hadFocus) {
      nextInput.focus({ preventScroll: true });
      if (selStart !== null && nextInput.setSelectionRange) nextInput.setSelectionRange(selStart, selEnd);
    }
  }

  function handlePaneInput(event) {
    if (event.target?.name !== 'sikInput') return;
    state.slashDismissed = false;
    state.slashIndex = 0;
    updateSlashMenuDom(event.target.value);
  }

  function handlePaneKeydown(event) {
    if (event.target?.name !== 'sikInput') return;
    var matches = filteredSlashCommands(event.target.value);
    if (!matches.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      state.slashIndex = (state.slashIndex + 1) % matches.length;
      updateSlashMenuDom(event.target.value);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      state.slashIndex = (state.slashIndex - 1 + matches.length) % matches.length;
      updateSlashMenuDom(event.target.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      state.slashDismissed = true;
      updateSlashMenuDom('');
    } else if (event.key === 'Tab' || (event.key === 'Enter' && matches.length && String(event.target.value || '').trim().length < 2)) {
      event.preventDefault();
      var chosen = matches[state.slashIndex] || matches[0];
      if (chosen) applySlashSelection(chosen.cmd, chosen.autoSend && event.key === 'Enter');
    }
  }

  function handlePaneClick(event) {
    var btn = event.target && event.target.closest ? event.target.closest('button') : null;
    if (!btn) return;
    if (btn.hasAttribute('data-sik-close')) {
      if (isMobileViewport()) state.mobileMode = 'work';
      else state.desktopMode = 'closed';
      renderPane();
      return;
    }
    if (btn.hasAttribute('data-sik-expand')) {
      state.desktopMode = state.desktopMode === 'full' ? 'split' : 'full';
      renderPane();
      return;
    }
    if (btn.hasAttribute('data-sik-slash-cmd')) {
      applySlashSelection(btn.dataset.sikSlashCmd, btn.dataset.autoSend === '1');
      return;
    }
    if (btn.hasAttribute('data-sik-confirm')) {
      handleActionDecision(btn.dataset.sikConfirm, 'confirm', btn);
      return;
    }
    if (btn.hasAttribute('data-sik-undo')) {
      handleActionDecision(btn.dataset.sikUndo, 'undo', btn);
      return;
    }
    if (btn.hasAttribute('data-sik-cancel')) {
      handleActionDecision(btn.dataset.sikCancel, 'cancel', btn);
      return;
    }
    if (btn.hasAttribute('data-sik-confirm-batch')) {
      handleConfirmBatch(btn);
    }
  }

  function handlePaneSubmit(event) {
    var form = event.target;
    if (!form || !form.hasAttribute('data-sik-form')) return;
    event.preventDefault();
    var input = form.elements.sikInput;
    var val = input ? input.value : '';
    if (!String(val || '').trim() || state.loading) return;
    if (input) input.value = '';
    sendChatMessage(val);
  }

  function bindGlobalTriggers() {
    if (document.body.dataset.sikTriggersBound) return;
    document.body.dataset.sikTriggersBound = '1';
    document.body.addEventListener('click', function (event) {
      var btn = event.target && event.target.closest ? event.target.closest('#topbar-sik-btn, [data-sik-mobile-mode]') : null;
      if (!btn) return;
      if (btn.id === 'topbar-sik-btn') {
        state.desktopMode = state.desktopMode === 'closed' ? 'split' : 'closed';
        renderPane();
        if (state.desktopMode !== 'closed' && state.storeId) refreshPending(state.storeId);
        return;
      }
      if (btn.hasAttribute('data-sik-mobile-mode')) {
        state.mobileMode = btn.dataset.sikMobileMode === 'sik' ? 'sik' : 'work';
        renderPane();
        if (state.mobileMode === 'sik' && state.storeId) refreshPending(state.storeId);
      }
    });
    window.addEventListener('resize', syncNavControlsAndLayout);
  }

  S.fn.toggleSikPane = function toggleSikPane() {
    if (isMobileViewport()) state.mobileMode = state.mobileMode === 'sik' ? 'work' : 'sik';
    else state.desktopMode = state.desktopMode === 'closed' ? 'split' : 'closed';
    renderPane();
  };

  S.fn.syncSikWidget = function syncSikWidget() {
    bindGlobalTriggers();
    var nextStoreId = S.state.store?.id || '';
    if (nextStoreId !== state.storeId) {
      state.storeId = nextStoreId;
      state.messages = [];
      state.pendingActions = [];
      state.inFlightActions.clear();
      state.circuitOpen = false;
      state.desktopMode = 'closed';
      state.mobileMode = 'work';
      state.slashDismissed = false;
      state.slashIndex = 0;
      if (nextStoreId && canUseSik()) {
        refreshStatus(nextStoreId);
        refreshPending(nextStoreId);
      }
    }
    renderPane();
  };
})();
