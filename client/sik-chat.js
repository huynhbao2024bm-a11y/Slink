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

  var STORAGE_PREFIX = 'slink_sik_hist_v1:';
  var state = {
    desktopMode: 'closed', // 'closed' | 'split' | 'full'
    mobileMode: 'work',    // 'work' | 'sik'
    loading: false,
    storeId: '',
    circuitOpen: false,
    activeThreadId: null,
    threads: [],
    historyOpen: false,
    messages: [],
    messagesVersion: 0,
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

  function storageKey(storeId) {
    var uid = S.state.authSession?.user?.id || 'anon';
    return STORAGE_PREFIX + uid + ':' + storeId;
  }

  function readLocalCache(storeId) {
    if (!storeId) return null;
    try {
      var raw = window.localStorage.getItem(storageKey(storeId));
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeLocalCache(storeId) {
    if (!storeId) return;
    try {
      var prev = readLocalCache(storeId) || {};
      var map = prev.messagesByThread && typeof prev.messagesByThread === 'object' ? prev.messagesByThread : {};
      if (state.activeThreadId) {
        map[state.activeThreadId] = state.messages
          .filter(function (m) { return !m.error; })
          .slice(-40)
          .map(function (m) { return { role: m.role, text: m.text }; });
      }
      var keepIds = {};
      state.threads.slice(0, 5).forEach(function (t) { keepIds[t.id] = true; });
      if (state.activeThreadId) keepIds[state.activeThreadId] = true;
      var trimmedMap = {};
      Object.keys(map).forEach(function (k) {
        if (keepIds[k]) trimmedMap[k] = map[k];
      });
      window.localStorage.setItem(storageKey(storeId), JSON.stringify({
        activeThreadId: state.activeThreadId || null,
        threads: state.threads.slice(0, 20),
        messagesByThread: trimmedMap,
      }));
    } catch { /* ignore storage quota/private mode errors */ }
  }

  function formatRemaining(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'Sắp hết hạn';
    return 'Còn ~' + Math.ceil(ms / 60000) + ' phút';
  }

  function formatThreadTime(iso) {
    var ts = new Date(iso).getTime();
    if (!Number.isFinite(ts)) return '';
    var mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (mins < 1) return 'Vừa xong';
    if (mins < 60) return mins + 'p';
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'g';
    var d = new Date(ts);
    return d.getDate() + '/' + (d.getMonth() + 1);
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

  async function loadThreadMessages(storeId, threadId, opts) {
    if (!storeId || !threadId) return;
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/threads/' + encodeURIComponent(threadId) + '/messages');
      if (state.storeId !== storeId || state.activeThreadId !== threadId) return;
      if (Array.isArray(data?.messages)) {
        state.messages = data.messages.map(function (m) {
          return { role: m.role, text: m.content };
        });
        state.messagesVersion += 1;
        writeLocalCache(storeId);
        renderPane();
        var bodyEl = document.querySelector('#sik-pane .sik-messages');
        if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
      }
    } catch (err) {
      if (!opts?.silent && state.storeId === storeId) {
        S.fn.toast?.('Không tải được lịch sử chat', err?.message || 'Vui lòng thử lại.', 'error');
      }
    }
  }

  async function refreshThreads(storeId, opts) {
    if (!storeId) return;
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/threads');
      if (state.storeId !== storeId || !Array.isArray(data?.threads)) return;
      state.threads = data.threads;
      if (state.activeThreadId && !state.threads.some(function (t) { return t.id === state.activeThreadId; })) {
        state.activeThreadId = state.threads[0]?.id || null;
        if (!state.activeThreadId) {
          state.messages = [];
          state.messagesVersion += 1;
        }
      } else if (!state.activeThreadId && opts?.autoLoadLatest && state.threads.length && !state.messages.length) {
        state.activeThreadId = state.threads[0].id;
      }
      writeLocalCache(storeId);
      renderPane();
      if (opts?.autoLoadLatest && state.activeThreadId && !state.loading) {
        loadThreadMessages(storeId, state.activeThreadId, { silent: true });
      }
    } catch { /* silent */ }
  }

  function startNewThread() {
    state.activeThreadId = null;
    state.historyOpen = false;
    state.messages = [];
    state.messagesVersion += 1;
    writeLocalCache(state.storeId);
    renderPane();
    var input = document.querySelector('#sik-pane input[name="sikInput"]');
    if (input) input.focus();
  }

  function selectThread(threadId) {
    if (!threadId || !state.storeId) return;
    state.historyOpen = false;
    state.activeThreadId = threadId;
    var cache = readLocalCache(state.storeId);
    var cachedMsgs = cache?.messagesByThread?.[threadId];
    state.messages = Array.isArray(cachedMsgs) ? cachedMsgs.slice() : [];
    state.messagesVersion += 1;
    writeLocalCache(state.storeId);
    renderPane();
    loadThreadMessages(state.storeId, threadId);
  }

  async function deleteThread(threadId) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !threadId) return;
    state.threads = state.threads.filter(function (t) { return t.id !== threadId; });
    if (state.activeThreadId === threadId) {
      state.activeThreadId = null;
      state.messages = [];
      state.messagesVersion += 1;
    }
    try {
      var cache = readLocalCache(reqStoreId);
      if (cache?.messagesByThread?.[threadId]) {
        delete cache.messagesByThread[threadId];
        window.localStorage.setItem(storageKey(reqStoreId), JSON.stringify(cache));
      }
    } catch { /* ignore */ }
    writeLocalCache(reqStoreId);
    renderPane();
    try {
      await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/threads/' + encodeURIComponent(threadId), {
        method: 'DELETE',
      });
    } catch (err) {
      if (state.storeId === reqStoreId) {
        S.fn.toast?.('Không xóa được hội thoại', err?.message || 'Vui lòng thử lại.', 'error');
        refreshThreads(reqStoreId);
      }
    }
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
        if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains(['products', 'stock', 'cashbook', 'debts', 'suppliers', 'dashboard', 'reports']);
      }
    } catch (err) {
      if (state.storeId === reqStoreId) S.fn.toast?.('Không thực hiện được', err?.message || 'Vui lòng thử lại.', 'error');
    } finally {
      state.inFlightActions.delete(actionId);
      if (state.storeId === reqStoreId) renderPane();
    }
  }

  async function convertStockProposal(id) {
    var action = state.pendingActions.find(function (a) { return a.id === id && a.status === 'pending'; });
    if (action?.action_type !== 'receive_stock' || state.inFlightActions.has(id)) return;
    if (S.fn.loadPendingPurchase() || !S.dom.modal.hidden) {
      S.fn.toast('Đang có phiếu nhập', 'Hoàn thành phiếu đang mở trước.', 'info');
      return;
    }
    var storeId = state.storeId;
    var payload = action.payload;
    state.inFlightActions.add(id);
    renderPane();
    try {
      var session = S.state.authSession, generation = S.state.modalGeneration;
      var current = function () {
        return storeId === state.storeId && S.state.authSession === session && S.state.modalGeneration === generation && S.dom.modal.hidden;
      };
      if (!S.state.warehouses.length) await S.fn.loadWarehouses({ includeTransfers: false });
      if (!current()) return;
      if (!S.state.warehouses.some(function (wh) { return wh.id === payload.warehouseId; })) throw new Error('Kiểm tra lại kho đã chọn.');
      var data = await S.fn.networkRequest('/api/stores/' + encodeURIComponent(storeId) + '/products?limit=1&productId=' + encodeURIComponent(payload.productId) + '&warehouseId=' + encodeURIComponent(payload.warehouseId));
      if (!current()) return;
      var product = data.products.find(function (p) { return p.id === payload.productId; });
      if (!product || product.unit !== payload.unit || !product.inventory_tracked) throw new Error('Mặt hàng đã thay đổi. Tạo lại đề xuất.');
      S.fn.mapProduct(product);
      // Retire the quantity-only action before opening the purchase form.
      // No stock change until the usual purchase confirmation succeeds.
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/actions/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} });
      if (state.storeId !== storeId || res.status !== 'cancelled') return;
      state.pendingActions = state.pendingActions.filter(function (a) { return a.id !== id; });
      if (!current()) return;
      if (isMobileViewport()) state.mobileMode = 'work';
      else state.desktopMode = 'closed';
      await S.fn.openReceive(payload.productId, payload);
    } catch (err) {
      if (state.storeId === storeId) S.fn.toast('Chưa nhập hàng', err.message || 'Vui lòng thử lại.', 'error');
    } finally {
      state.inFlightActions.delete(id);
      if (state.storeId === storeId) renderPane();
    }
  }

  async function handleConfirmBatch(button) {
    var reqStoreId = state.storeId;
    var zone = button?.closest('.sik-pending-zone');
    if (!zone || button.disabled) return;
    var pendingIds = Array.from(zone.querySelectorAll('[data-sik-pick]:checked:enabled'), function (el) { return el.dataset.sikPick; });
    if (pendingIds.length > 10 || pendingIds.some(function (id) { return state.inFlightActions.has(id); })) return;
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
      if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains(['products', 'stock', 'cashbook', 'debts', 'suppliers', 'dashboard', 'reports']);
    } catch (err) {
      if (state.storeId === reqStoreId) S.fn.toast?.('Duyệt hàng loạt thất bại', err?.message || 'Thử lại từng thẻ.', 'error');
    } finally {
      pendingIds.forEach(function (id) { state.inFlightActions.delete(id); });
      if (state.storeId === reqStoreId) renderPane();
    }
  }

  function upsertThreadSummary(threadId, threadTitle, previewText, updatedAt) {
    if (!threadId) return;
    var idx = state.threads.findIndex(function (t) { return t.id === threadId; });
    var prevCount = idx >= 0 ? Number(state.threads[idx].message_count || 0) : 0;
    var entry = {
      id: threadId,
      title: threadTitle || (idx >= 0 ? state.threads[idx].title : 'Cuộc trò chuyện mới'),
      message_count: prevCount + 2,
      last_message_preview: String(previewText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      updated_at: updatedAt || new Date().toISOString(),
    };
    if (idx >= 0) state.threads.splice(idx, 1);
    state.threads.unshift(entry);
    if (state.threads.length > 30) state.threads.length = 30;
  }

  async function sendChatMessage(rawText) {
    var text = String(rawText || '').trim();
    var reqStoreId = state.storeId;
    var reqThreadId = state.activeThreadId;
    if (!text || state.loading || !reqStoreId) return;

    var compactHistory = state.messages
      .filter(function (m) { return !m.error && (m.role === 'user' || m.role === 'assistant'); })
      .slice(-6)
      .map(function (m) { return { role: m.role, content: String(m.text || '').slice(0, 500) }; });

    state.slashDismissed = false;
    state.slashIndex = 0;
    state.historyOpen = false;
    state.messages.push({ role: 'user', text: text });
    state.loading = true;
    writeLocalCache(reqStoreId);
    renderPane();

    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/chat', {
        method: 'POST',
        body: {
          message: text,
          threadId: reqThreadId || undefined,
          history: compactHistory,
        },
      });
      if (state.storeId !== reqStoreId) return;
      state.circuitOpen = Boolean(res?.circuitOpen);
      if (Array.isArray(res?.pendingActions)) res.pendingActions.forEach(mergePendingAction);
      var botReply = res?.reply || 'Đã xử lý xong.';
      if (res?.threadId) {
        state.activeThreadId = res.threadId;
        upsertThreadSummary(res.threadId, res.threadTitle, botReply, res.updatedAt);
      }
      state.messages.push({ role: 'assistant', text: botReply });
      writeLocalCache(reqStoreId);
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
      }
    }
  }

  function renderActionCard(action) {
    var busy = state.inFlightActions.has(action.id);
    if (action.status === 'pending') {
      return [
        "<article class='sik-action-card' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><label class='sik-pick'><input type='checkbox' data-sik-pick='" + esc(action.id) + "' aria-label='" + esc('Chọn ' + action.summary_text) + "'" + (busy ? ' disabled' : '') + "> Chọn</label><small>" + esc(formatRemaining(action.expires_at)) + '</small></div>',
        "<p class='sik-action-summary'>" + esc(action.summary_text) + '</p>',
        action.action_type === 'receive_stock' ? "<p class='sik-action-summary'>Chỉ chỉnh số lượng. Nếu có tiền hàng, hãy lập phiếu nhập.</p>" : '',
        action.action_type === 'record_expense' ? "<p class='sik-action-summary'>" + esc(action.payload?.method === 'cash' ? 'Tiền mặt' : action.payload?.method === 'bank_transfer' ? 'Chuyển khoản' : action.payload?.method || '') + '</p>' : '',
        "<div class='sik-action-btns'>",
        action.action_type === 'receive_stock' ? "<button type='button' class='btn btn-primary btn-sm' data-sik-purchase='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">Lập phiếu nhập</button>" : '',
        "<button type='button' class='btn btn-sm " + (action.action_type === 'receive_stock' ? 'btn-secondary' : 'btn-primary') + "' data-sik-confirm='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">" + (action.action_type === 'receive_stock' ? 'Chỉ tăng tồn' : 'Xác nhận') + "</button>",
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

  function createMessageNode(m) {
    var div = document.createElement('div');
    div.className = 'sik-msg ' + (m.role === 'user' ? 'is-user' : 'is-bot') + (m.error ? ' is-error' : '');
    var p = document.createElement('p');
    p.innerHTML = esc(m.text).replace(/\n/g, '<br>');
    div.appendChild(p);
    return div;
  }

  function ensurePaneShell(pane) {
    if (pane.dataset.sikShell === '1') return;
    pane.dataset.sikShell = '1';
    pane.innerHTML = [
      "<header class='sik-pane-head'>",
      '<strong>✦ SIK</strong>',
      "<div class='sik-pane-controls'></div>",
      '</header>',
      "<div id='sik-history-menu' class='sik-history-menu' role='menu' hidden></div>",
      "<div class='sik-circuit-banner' hidden>AI tạm nghỉ · Lệnh / vẫn hoạt động</div>",
      "<div class='sik-messages'></div>",
      "<div class='sik-pending-zone'></div>",
      "<div class='sik-input-wrap'>",
      "<div id='sik-slash-menu' class='sik-slash-menu' role='listbox' hidden></div>",
      "<form class='sik-input-bar' data-sik-form><input type='text' class='input' name='sikInput' maxlength='600' placeholder='Nhắn hoặc gõ /' autocomplete='off' /><button type='submit' class='btn btn-primary btn-sm'>Gửi</button></form>",
      '</div>',
    ].join('');
  }

  function updateHeaderControlsDom(pane) {
    var controls = pane.querySelector('.sik-pane-controls');
    if (!controls) return;
    var mobile = isMobileViewport();
    var modeKey = (mobile ? 'm' : state.desktopMode) + ':' + (state.historyOpen ? '1' : '0');
    if (controls.dataset.key === modeKey) return;
    controls.dataset.key = modeKey;

    var historyBtn = "<button type='button' class='btn btn-ghost btn-sm sik-icon-btn" + (state.historyOpen ? ' is-active' : '') + "' data-sik-history-toggle aria-label='Lịch sử chat' aria-expanded='" + (state.historyOpen ? 'true' : 'false') + "' title='Lịch sử chat'>🕘</button>";
    var newBtn = "<button type='button' class='btn btn-ghost btn-sm sik-icon-btn' data-sik-new-thread aria-label='Cuộc trò chuyện mới' title='Cuộc trò chuyện mới'>＋</button>";
    var closeBtn = "<button type='button' class='btn btn-ghost btn-sm' data-sik-close aria-label='Đóng'>✕</button>";
    var expandBtn = mobile ? '' : "<button type='button' class='btn btn-ghost btn-sm' data-sik-expand>" + (state.desktopMode === 'full' ? 'Thu nhỏ' : 'Mở rộng') + '</button>';
    controls.innerHTML = historyBtn + newBtn + expandBtn + closeBtn;
  }

  function updateHistoryMenuDom(pane) {
    var menu = pane.querySelector('#sik-history-menu');
    if (!menu) return;
    menu.hidden = !state.historyOpen;
    if (!state.historyOpen) return;
    if (!state.threads.length) {
      menu.innerHTML = "<div class='sik-history-empty'>Chưa có lịch sử</div>";
      return;
    }
    menu.innerHTML = state.threads.map(function (t) {
      var active = t.id === state.activeThreadId;
      return [
        "<div class='sik-history-row" + (active ? ' is-active' : '') + "'>",
        "<button type='button' role='menuitem' class='sik-history-item' data-sik-thread-select='" + esc(t.id) + "'>",
        "<span class='sik-history-title'>" + esc(t.title || 'Cuộc trò chuyện') + '</span>',
        "<small class='sik-history-meta'>" + esc(formatThreadTime(t.updated_at)) + '</small>',
        '</button>',
        "<button type='button' class='sik-history-del' data-sik-thread-delete='" + esc(t.id) + "' aria-label='Xóa cuộc trò chuyện' title='Xóa'>×</button>",
        '</div>',
      ].join('');
    }).join('');
  }

  function syncMessagesDom(pane) {
    var msgsEl = pane.querySelector('.sik-messages');
    if (!msgsEl) return;
    var renderedVer = Number(msgsEl.dataset.ver || -1);
    var renderedCount = Number(msgsEl.dataset.count || 0);
    var shouldScroll = false;

    if (renderedVer !== state.messagesVersion || renderedCount > state.messages.length) {
      msgsEl.innerHTML = '';
      var frag = document.createDocumentFragment();
      for (var i = 0; i < state.messages.length; i += 1) {
        frag.appendChild(createMessageNode(state.messages[i]));
      }
      msgsEl.appendChild(frag);
      msgsEl.dataset.ver = String(state.messagesVersion);
      msgsEl.dataset.count = String(state.messages.length);
      shouldScroll = state.messages.length > 0;
    } else if (renderedCount < state.messages.length) {
      var existingLoader = msgsEl.querySelector('.sik-msg-loading');
      if (existingLoader) existingLoader.remove();
      var appendFrag = document.createDocumentFragment();
      for (var j = renderedCount; j < state.messages.length; j += 1) {
        appendFrag.appendChild(createMessageNode(state.messages[j]));
      }
      msgsEl.appendChild(appendFrag);
      msgsEl.dataset.count = String(state.messages.length);
      shouldScroll = true;
    }

    var loader = msgsEl.querySelector('.sik-msg-loading');
    if (state.loading && !loader) {
      var el = document.createElement('div');
      el.className = 'sik-msg is-bot sik-msg-loading';
      el.innerHTML = '<em>…</em>';
      msgsEl.appendChild(el);
      shouldScroll = true;
    } else if (!state.loading && loader) {
      loader.remove();
    }

    if (shouldScroll) msgsEl.scrollTop = msgsEl.scrollHeight;
  }

  function updateSelection(zone) {
    var button = zone.querySelector('[data-sik-confirm-batch]');
    if (!button) return;
    var count = zone.querySelectorAll('[data-sik-pick]:checked:enabled').length;
    button.disabled = !count || count > 10;
    button.textContent = count > 10 ? 'Chọn tối đa 10' : count ? 'Duyệt ' + count + ' đã chọn' : 'Duyệt đã chọn';
  }

  function updatePendingDom(pane) {
    var zone = pane.querySelector('.sik-pending-zone');
    if (!zone) return;
    var pendingOnly = state.pendingActions.filter(function (a) { return a.status === 'pending'; });
    var visibleCards = pendingOnly.concat(state.pendingActions.filter(function (a) { return a.status === 'confirmed'; }));
    var key = visibleCards.map(function (a) {
      return a.id + ':' + a.status + ':' + (state.inFlightActions.has(a.id) ? '1' : '0');
    }).join('|') + '#' + pendingOnly.length;
    if (zone.dataset.key === key) return;
    zone.dataset.key = key;

    var oldList = zone.querySelector('.sik-pending-list');
    var scroll = oldList?.scrollTop || 0;
    var checked = new Set(Array.from(zone.querySelectorAll('[data-sik-pick]:checked'), function (el) { return el.dataset.sikPick; }));
    var batchBar = pendingOnly.length >= 2
      ? "<div class='sik-batch-bar'><span><strong>" + pendingOnly.length + "</strong> đề xuất</span><button type='button' class='btn btn-primary btn-sm' data-sik-confirm-batch disabled>Duyệt đã chọn</button></div>"
      : '';
    var cardsHtml = visibleCards.map(renderActionCard).join('');
    zone.innerHTML = batchBar + (cardsHtml ? "<div class='sik-pending-list'>" + cardsHtml + '</div>' : '');
    var list = zone.querySelector('.sik-pending-list');
    if (list) list.scrollTop = scroll;
    zone.querySelectorAll('[data-sik-pick]').forEach(function (el) {
      el.checked = !el.disabled && checked.has(el.dataset.sikPick);
      el.closest('label').hidden = pendingOnly.length < 2;
      el.onchange = function () { updateSelection(zone); };
    });
    updateSelection(zone);
  }

  function updateInputStateDom(pane) {
    var banner = pane.querySelector('.sik-circuit-banner');
    if (banner) banner.hidden = !state.circuitOpen;
    var input = pane.querySelector('input[name="sikInput"]');
    var submit = pane.querySelector('button[type="submit"]');
    if (input) input.disabled = state.loading;
    if (submit) submit.disabled = state.loading;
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

    ensurePaneShell(pane);
    updateHeaderControlsDom(pane);
    updateHistoryMenuDom(pane);
    syncMessagesDom(pane);
    updatePendingDom(pane);
    updateInputStateDom(pane);
  }

  function handlePaneInput(event) {
    if (event.target?.name !== 'sikInput') return;
    state.slashDismissed = false;
    state.slashIndex = 0;
    updateSlashMenuDom(event.target.value);
  }

  function handlePaneKeydown(event) {
    if (event.key === 'Escape' && state.historyOpen) {
      event.preventDefault();
      state.historyOpen = false;
      renderPane();
      return;
    }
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
    if (!btn) {
      if (state.historyOpen && !event.target.closest?.('#sik-history-menu')) {
        state.historyOpen = false;
        renderPane();
      }
      return;
    }
    if (btn.hasAttribute('data-sik-history-toggle')) {
      state.historyOpen = !state.historyOpen;
      renderPane();
      if (state.historyOpen && state.storeId) refreshThreads(state.storeId);
      return;
    }
    if (btn.hasAttribute('data-sik-new-thread')) {
      startNewThread();
      return;
    }
    if (btn.hasAttribute('data-sik-thread-select')) {
      selectThread(btn.dataset.sikThreadSelect);
      return;
    }
    if (btn.hasAttribute('data-sik-thread-delete')) {
      deleteThread(btn.dataset.sikThreadDelete);
      return;
    }
    if (btn.hasAttribute('data-sik-close')) {
      state.historyOpen = false;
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
    if (btn.hasAttribute('data-sik-purchase')) {
      convertStockProposal(btn.dataset.sikPurchase);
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
    updateSlashMenuDom('');
    sendChatMessage(val);
  }

  function bindGlobalTriggers() {
    if (document.body.dataset.sikTriggersBound) return;
    document.body.dataset.sikTriggersBound = '1';
    document.body.addEventListener('click', function (event) {
      if (state.historyOpen && !event.target.closest?.('#sik-history-menu, [data-sik-history-toggle]')) {
        state.historyOpen = false;
        renderPane();
      }
      var btn = event.target && event.target.closest ? event.target.closest('#topbar-sik-btn, [data-sik-mobile-mode]') : null;
      if (!btn) return;
      if (btn.id === 'topbar-sik-btn') {
        state.desktopMode = state.desktopMode === 'closed' ? 'split' : 'closed';
        renderPane();
        if (state.desktopMode !== 'closed' && state.storeId) {
          refreshPending(state.storeId);
          refreshThreads(state.storeId, { autoLoadLatest: !state.messages.length });
        }
        return;
      }
      if (btn.hasAttribute('data-sik-mobile-mode')) {
        state.mobileMode = btn.dataset.sikMobileMode === 'sik' ? 'sik' : 'work';
        renderPane();
        if (state.mobileMode === 'sik' && state.storeId) {
          refreshPending(state.storeId);
          refreshThreads(state.storeId, { autoLoadLatest: !state.messages.length });
        }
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
      state.activeThreadId = null;
      state.threads = [];
      state.historyOpen = false;
      state.messages = [];
      state.messagesVersion += 1;
      state.pendingActions = [];
      state.inFlightActions.clear();
      state.circuitOpen = false;
      state.desktopMode = 'closed';
      state.mobileMode = 'work';
      state.slashDismissed = false;
      state.slashIndex = 0;

      if (nextStoreId && canUseSik()) {
        var cached = readLocalCache(nextStoreId);
        if (cached) {
          if (Array.isArray(cached.threads)) state.threads = cached.threads;
          if (cached.activeThreadId) {
            state.activeThreadId = cached.activeThreadId;
            var cachedMsgs = cached.messagesByThread?.[cached.activeThreadId];
            if (Array.isArray(cachedMsgs)) {
              state.messages = cachedMsgs.slice();
              state.messagesVersion += 1;
            }
          }
        }
        refreshStatus(nextStoreId);
        refreshPending(nextStoreId);
        refreshThreads(nextStoreId, { autoLoadLatest: true });
      }
    }
    renderPane();
  };
})();
