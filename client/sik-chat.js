(function () {
  'use strict';

  var S = window.Slink;
  if (!S) return;

  var state = {
    desktopMode: 'closed', // 'closed' | 'split' | 'full'
    mobileMode: 'work',    // 'work' | 'sik'
    activeTab: 'chat',     // 'chat' | 'briefing' | 'automations'
    loading: false,
    briefingLoading: false,
    automationsLoading: false,
    storeId: '',
    circuitOpen: false,
    circuitReason: '',
    messages: [],
    pendingActions: [],
    inFlightActions: new Set(),
    briefing: null,
    automations: [],
    recentRuns: [],
    canConfigureAuto: false,
    showNewAutomationForm: false,
  };

  function esc(value) {
    return S.fn.esc ? S.fn.esc(value) : String(value ?? '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function formatVnd(vnd) {
    return Number(vnd || 0).toLocaleString('vi-VN') + ' ₫';
  }

  function formatRemaining(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'Sắp hết hạn';
    var mins = Math.ceil(ms / 60000);
    return 'Còn ~' + mins + ' phút';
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
    if (role === 'affiliate') return false;
    return true;
  }

  function isPaneVisible() {
    if (!canUseSik()) return false;
    return isMobileViewport() ? state.mobileMode === 'sik' : state.desktopMode !== 'closed';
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

    var activePendingCount = state.pendingActions.filter(function (a) { return a.status === 'pending'; }).length;
    var briefingAlertCount = (state.briefing?.lowStock?.length || 0) + (state.briefing?.overdueDebt?.length || 0);
    var totalBadge = activePendingCount || briefingAlertCount;

    document.querySelectorAll('[data-sik-badge]').forEach(function (el) {
      el.hidden = totalBadge <= 0;
      el.textContent = String(totalBadge > 99 ? '99+' : totalBadge);
    });

    var topbarBtn = document.getElementById('topbar-sik-btn');
    var sidebarBtn = document.getElementById('sidebar-sik-btn');
    var desktopOpen = allowed && !mobile && state.desktopMode !== 'closed';
    if (topbarBtn) {
      topbarBtn.classList.toggle('is-active', desktopOpen);
      topbarBtn.setAttribute('aria-expanded', String(desktopOpen));
    }
    if (sidebarBtn) {
      sidebarBtn.classList.toggle('active', desktopOpen);
      sidebarBtn.setAttribute('aria-expanded', String(desktopOpen));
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
        state.circuitReason = status.circuitReason || '';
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

  async function loadBriefing(storeId) {
    if (!storeId) return;
    state.briefingLoading = true;
    renderPane();
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/briefing');
      if (state.storeId === storeId && data) {
        state.briefing = data;
      }
    } catch (err) {
      S.fn.toast?.('Chưa tải được đề xuất hôm nay', err?.message || 'Thử lại sau.', 'error');
    } finally {
      if (state.storeId === storeId) {
        state.briefingLoading = false;
        renderPane();
      }
    }
  }

  async function loadAutomations(storeId) {
    if (!storeId) return;
    state.automationsLoading = true;
    renderPane();
    try {
      var data = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/sik/automations');
      if (state.storeId === storeId && data) {
        state.automations = Array.isArray(data.automations) ? data.automations : [];
        state.recentRuns = Array.isArray(data.recentRuns) ? data.recentRuns : [];
        state.canConfigureAuto = Boolean(data.canConfigureAuto);
      }
    } catch (err) {
      S.fn.toast?.('Chưa tải được quy tắc 0đ', err?.message || 'Thử lại sau.', 'error');
    } finally {
      if (state.storeId === storeId) {
        state.automationsLoading = false;
        renderPane();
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
        S.fn.toast?.('Đã hủy đề xuất', 'Chưa có thay đổi nào được ghi nhận.', 'info');
      } else if (result?.action) {
        mergePendingAction(result.action);
        var title = verb === 'confirm' ? 'Đã xác nhận thao tác SIK' : 'Đã hoàn tác thao tác';
        S.fn.toast?.(title, result.action.resultSummary || '', 'success');
        if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains('products', 'inventory', 'finance', 'purchases', 'orders');
      }
    } catch (err) {
      if (state.storeId === reqStoreId) {
        S.fn.toast?.('Không thực hiện được', err?.message || 'Vui lòng thử lại.', 'error');
      }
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
      if (Array.isArray(res?.actions)) {
        res.actions.forEach(mergePendingAction);
      }
      S.fn.toast?.('Đã duyệt hàng loạt', 'Đã áp dụng ' + (res?.confirmedCount || 0) + ' đề xuất (có Hoàn tác 10 phút).', 'success');
      if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains('products', 'inventory', 'finance', 'purchases', 'orders');
    } catch (err) {
      if (state.storeId === reqStoreId) S.fn.toast?.('Duyệt hàng loạt thất bại', err?.message || 'Thử lại từng thẻ.', 'error');
    } finally {
      pendingIds.forEach(function (id) { state.inFlightActions.delete(id); });
      if (state.storeId === reqStoreId) renderPane();
    }
  }

  async function proposeRebalance(button) {
    var reqStoreId = state.storeId;
    if (!reqStoreId) return;
    if (button) button.disabled = true;
    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/briefing/propose-rebalance', {
        method: 'POST',
        body: {},
      });
      if (state.storeId !== reqStoreId) return;
      if (Array.isArray(res?.actions) && res.actions.length) {
        res.actions.forEach(mergePendingAction);
        state.activeTab = 'chat';
        state.messages.push({
          role: 'assistant',
          text: 'Đã lập sẵn ' + res.actions.length + ' đề xuất cân bằng / nhập bù kho (0đ). Bấm "Duyệt tất cả" bên dưới để áp dụng.',
          meta: 'sik-local-0d',
        });
        S.fn.toast?.('Đã tạo ' + res.actions.length + ' đề xuất kho (0đ)', 'Xem thẻ duyệt trong tab Trò chuyện.', 'success');
      } else {
        S.fn.toast?.('Kho đã cân bằng', 'Chưa có mặt hàng nào dưới ngưỡng cần bổ sung.', 'info');
      }
      renderPane();
    } catch (err) {
      S.fn.toast?.('Chưa lập được đề xuất', err?.message || 'Thử lại sau.', 'error');
    } finally {
      if (button) button.disabled = false;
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
      if (Array.isArray(res?.pendingActions)) {
        res.pendingActions.forEach(mergePendingAction);
      }
      state.messages.push({
        role: 'assistant',
        text: res?.reply || 'Đã xử lý xong.',
        meta: res?.modelUsed === 'pre-filter-0d' || res?.modelUsed === 'sik-local-0d'
          ? '0đ · xử lý tức thì'
          : (res?.modelUsed || ''),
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
        text: err?.message || 'Trợ lý SIK đang bận. Các chức năng Bán hàng, Kho và Sổ quỹ vẫn hoạt động bình thường.',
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

  async function runAutomation(id, button) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !id) return;
    if (button) button.disabled = true;
    try {
      var res = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/automations/' + encodeURIComponent(id) + '/run', {
        method: 'POST',
        body: {},
      });
      if (state.storeId !== reqStoreId) return;
      if (Array.isArray(res?.actions)) res.actions.forEach(mergePendingAction);
      S.fn.toast?.('Đã chạy quy tắc 0đ', res?.run?.summary || 'Hoàn tất.', res?.queuedCount ? 'info' : 'success');
      if (typeof S.fn.emitSyncDomains === 'function') S.fn.emitSyncDomains('products', 'inventory', 'finance');
      await loadAutomations(reqStoreId);
    } catch (err) {
      S.fn.toast?.('Chưa chạy được quy tắc', err?.message || 'Vui lòng thử lại.', 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function toggleAutomationPause(id, curStatus) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !id) return;
    try {
      await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/automations/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: { status: curStatus === 'paused' ? 'active' : 'paused' },
      });
      await loadAutomations(reqStoreId);
    } catch (err) {
      S.fn.toast?.('Không đổi được trạng thái', err?.message || 'Vui lòng thử lại.', 'error');
    }
  }

  async function toggleAutomationAutoExecute(id, curAuto) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !id) return;
    try {
      await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/automations/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: { autoExecute: !curAuto },
      });
      await loadAutomations(reqStoreId);
    } catch (err) {
      S.fn.toast?.('Không bật/tắt được tự thực thi', err?.message || 'Chỉ Chủ cửa hàng mới đổi được cài đặt này.', 'error');
    }
  }

  async function deleteAutomation(id) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !id) return;
    try {
      await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/automations/' + encodeURIComponent(id), {
        method: 'DELETE',
      });
      S.fn.toast?.('Đã xóa quy tắc 0đ', '', 'info');
      await loadAutomations(reqStoreId);
    } catch (err) {
      S.fn.toast?.('Không xóa được quy tắc', err?.message || 'Vui lòng thử lại.', 'error');
    }
  }

  async function submitNewAutomation(form) {
    var reqStoreId = state.storeId;
    if (!reqStoreId || !form) return;
    var fd = new FormData(form);
    var template = String(fd.get('template') || 'daily_summary');
    var stepsMap = {
      daily_summary: [
        { type: 'daily_summary_report', label: 'Tổng kết doanh thu & thu chi' },
        { type: 'scan_low_stock', label: 'Quét hàng sắp hết' },
        { type: 'scan_overdue_debt', label: 'Quét công nợ khách' },
      ],
      rebalance_stock: [
        { type: 'auto_rebalance_plan', label: 'Cân bằng & bổ sung tồn kho dưới ngưỡng' },
      ],
      debt_scan: [
        { type: 'scan_overdue_debt', label: 'Lập danh sách khách dư nợ & mẫu nhắc' },
      ],
    };
    var triggerType = String(fd.get('triggerType') || 'daily');
    var scheduleTime = triggerType === 'manual' || triggerType === 'low_stock' ? null : String(fd.get('scheduleTime') || '21:00');
    var autoExec = state.canConfigureAuto && form.elements.autoExecute?.checked;
    var maxQty = Number(fd.get('maxAutoQty') || 20);
    var maxVnd = Number(fd.get('maxAutoVnd') || 500000);
    try {
      await S.fn.apiRequest('/api/stores/' + encodeURIComponent(reqStoreId) + '/sik/automations', {
        method: 'POST',
        body: {
          name: String(fd.get('name') || '').trim(),
          description: String(fd.get('description') || '').trim(),
          triggerType: triggerType,
          scheduleTime: scheduleTime,
          steps: stepsMap[template] || stepsMap.daily_summary,
          autoExecute: Boolean(autoExec),
          maxAutoQty: autoExec ? maxQty : 0,
          maxAutoVnd: autoExec ? maxVnd : 0,
        },
      });
      state.showNewAutomationForm = false;
      S.fn.toast?.('Đã lưu quy tắc 0đ mới', 'Bạn có thể chạy ngay bằng 1 chạm hoặc nhắn "chạy <tên quy tắc>".', 'success');
      await loadAutomations(reqStoreId);
    } catch (err) {
      S.fn.toast?.('Kiểm tra lại quy tắc', err?.message || 'Không lưu được quy tắc.', 'error');
    }
  }

  function renderActionCard(action) {
    var busy = state.inFlightActions.has(action.id);
    if (action.status === 'pending') {
      return [
        "<article class='sik-action-card' data-sik-action-id='" + esc(action.id) + "'>",
        "<div class='sik-action-head'><span class='badge badge-warning'>Chờ xác nhận</span><small>" + esc(formatRemaining(action.expires_at)) + '</small></div>',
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
        "<button type='button' class='btn btn-secondary btn-sm' data-sik-undo='" + esc(action.id) + "'" + (busy ? ' disabled' : '') + ">Hoàn tác (1 chạm)</button>",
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

  function renderChatTab() {
    var pendingOnly = state.pendingActions.filter(function (a) { return a.status === 'pending'; });
    var msgsHtml = state.messages.length
      ? state.messages.map(function (m) {
        return "<div class='sik-msg " + (m.role === 'user' ? 'is-user' : 'is-bot') + (m.error ? ' is-error' : '') + "'><p>" + esc(m.text).replace(/\n/g, '<br>') + '</p>' + (m.meta ? "<small class='sik-msg-meta'>" + esc(m.meta) + '</small>' : '') + '</div>';
      }).join('')
      : "<div class='sik-empty'><p>Hỏi nhanh hoặc điều khiển Slink (70–80% câu lệnh xử lý tức thì 0đ, không tốn token AI):</p><div class='sik-chips'>" +
        "<button type='button' class='sik-chip' data-sik-prompt='doanh thu hôm nay'>Doanh thu hôm nay</button>" +
        "<button type='button' class='sik-chip' data-sik-prompt='hàng sắp hết'>Hàng sắp hết</button>" +
        "<button type='button' class='sik-chip' data-sik-prompt='cân bằng kho'>Cân bằng kho 0đ</button>" +
        "<button type='button' class='sik-chip' data-sik-prompt='công nợ khách'>Công nợ khách</button>" +
        "<button type='button' class='sik-chip' data-sik-prompt='mở kho'>Mở Kho hàng</button>" +
        '</div></div>';

    var batchBar = pendingOnly.length >= 2
      ? "<div class='sik-batch-bar'><span>Có <strong>" + pendingOnly.length + "</strong> đề xuất chờ duyệt</span><button type='button' class='btn btn-primary btn-sm' data-sik-confirm-batch>Duyệt tất cả (" + pendingOnly.length + ')</button></div>'
      : '';
    var cardsHtml = state.pendingActions.slice(0, 12).map(renderActionCard).join('');

    return {
      bodyHtml: "<div class='sik-messages'>" + msgsHtml + (state.loading ? "<div class='sik-msg is-bot'><em>Đang xử lý…</em></div>" : '') + '</div>' +
        batchBar +
        (cardsHtml ? "<div class='sik-pending-list'>" + cardsHtml + '</div>' : ''),
      hasForm: true,
    };
  }

  function renderBriefingTab() {
    if (state.briefingLoading && !state.briefing) {
      return { bodyHtml: "<div class='sik-pane-scroll'><p class='sik-muted'>Đang quét dữ liệu cửa hàng (0đ)…</p></div>", hasForm: false };
    }
    var b = state.briefing || { lowStock: [], overdueDebt: [], shiftNotice: {}, dueAutomations: [] };
    var lowHtml = b.lowStock?.length
      ? b.lowStock.map(function (item) {
        return "<div class='sik-brief-item'><div><strong>" + esc(item.name) + '</strong><small>' + esc(item.warehouseName) + ' · còn ' + esc(Number(item.onHand || 0)) + '/' + esc(Number(item.lowStockThreshold || 0)) + ' ' + esc(item.unit) + '</small></div><span class="badge ' + (item.urgent ? 'badge-danger' : 'badge-warning') + '">' + (item.suggestedAction === 'transfer_stock' ? 'Chuyển ' + item.suggestedQty : 'Nhập ' + item.suggestedQty) + '</span></div>';
      }).join('')
      : "<p class='sik-muted'>Chưa có mặt hàng nào dưới ngưỡng cảnh báo.</p>";

    var debtHtml = b.overdueDebt?.length
      ? b.overdueDebt.map(function (c) {
        return "<div class='sik-brief-item'><div><strong>" + esc(c.name) + "</strong><small>Nợ " + esc(formatVnd(c.balanceVnd)) + (c.phone ? ' · ' + esc(c.phone) : '') + "</small></div><button type='button' class='btn btn-secondary btn-sm' data-sik-copy-text='" + esc(c.reminderText) + "'>Chép nhắc nợ</button></div>";
      }).join('')
      : "<p class='sik-muted'>Không có khách hàng dư nợ.</p>";

    return {
      bodyHtml: [
        "<div class='sik-pane-scroll'>",
        "<div class='sik-brief-toolbar'><span>Báo cáo quét 0đ · cập nhật tức thì</span><button type='button' class='btn btn-secondary btn-sm' data-sik-refresh-briefing>Quét lại</button></div>",
        "<section class='sik-brief-card'><div class='sik-brief-head'><h4>Hàng sắp hết (" + (b.lowStock?.length || 0) + ")</h4>" +
          (b.lowStock?.length ? "<button type='button' class='btn btn-primary btn-sm' data-sik-propose-rebalance>Tạo đề xuất kho</button>" : '') +
          '</div>' + lowHtml + '</section>',
        "<section class='sik-brief-card'><div class='sik-brief-head'><h4>Công nợ cần nhắc (" + (b.overdueDebt?.length || 0) + ')</h4></div>' + debtHtml + '</section>',
        "<section class='sik-brief-card'><div class='sik-brief-head'><h4>Ca két tiền mặt</h4></div><p class='sik-muted'>" + esc(b.shiftNotice?.message || 'Chưa có thông tin ca.') + '</p></section>',
        '</div>',
      ].join(''),
      hasForm: false,
    };
  }

  function renderAutomationsTab() {
    var formHtml = state.showNewAutomationForm
      ? [
        "<form class='sik-auto-form' data-sik-new-auto>",
        "<label class='form-field'><span class='input-label'>Tên quy tắc</span><input class='input' name='name' required minlength='2' maxlength='100' placeholder='VD: Kiểm kho & tổng kết 21h'/></label>",
        "<div class='sik-auto-grid'>",
        "<label class='form-field'><span class='input-label'>Mẫu công việc 0đ</span><select class='input' name='template'><option value='daily_summary'>Tổng kết doanh thu + quét kho & nợ</option><option value='rebalance_stock'>Tự cân bằng / nhập bù kho</option><option value='debt_scan'>Quét danh sách khách dư nợ</option></select></label>",
        "<label class='form-field'><span class='input-label'>Lịch chạy</span><select class='input' name='triggerType'><option value='daily'>Hàng ngày</option><option value='weekly'>Hàng tuần</option><option value='manual'>Chạy thủ công</option></select></label>",
        "<label class='form-field'><span class='input-label'>Giờ chạy</span><input class='input' name='scheduleTime' value='21:00' pattern='^([01]\\d|2[0-3]):[0-5]\\d$'/></label>",
        '</div>',
        state.canConfigureAuto
          ? "<div class='sik-auto-safety'><label><input type='checkbox' name='autoExecute'/> <strong>Cho phép tự thực thi trong trần an toàn</strong> (có Hoàn tác 10 phút)</label><div class='sik-auto-grid'><label class='form-field'><span class='input-label'>Trần SL / lần</span><input class='input' type='number' name='maxAutoQty' min='0' max='1000' value='20'/></label><label class='form-field'><span class='input-label'>Trần VND / lần</span><input class='input' type='number' name='maxAutoVnd' min='0' max='50000000' step='1000' value='500000'/></label></div></div>"
          : "<p class='sik-muted'>Mọi thay đổi kho/tiền sẽ dừng ở thẻ Duyệt 1 chạm (chỉ Chủ cửa hàng mới bật được Tự thực thi).</p>",
        "<div class='sik-action-btns'><button type='submit' class='btn btn-primary btn-sm'>Lưu quy tắc</button><button type='button' class='btn btn-secondary btn-sm' data-sik-toggle-new-auto>Đóng</button></div>",
        '</form>',
      ].join('')
      : '';

    var listHtml = state.automations.length
      ? state.automations.map(function (a) {
        var sched = a.trigger_type === 'manual' ? 'Thủ công' : (a.trigger_type + (a.schedule_time ? ' · ' + a.schedule_time : ''));
        return [
          "<article class='sik-auto-card'>",
          "<div class='sik-auto-head'><div><strong>" + esc(a.name) + '</strong><small>' + esc(sched) + ' · Đã chạy ' + esc(a.run_count) + ' lần</small></div>',
          "<span class='badge " + (a.status === 'active' ? 'badge-success' : '') + "'>" + (a.status === 'active' ? 'Đang bật' : 'Tạm dừng') + '</span></div>',
          a.last_run_summary ? "<p class='sik-muted'>" + esc(a.last_run_summary) + '</p>' : '',
          "<div class='sik-auto-meta'>",
          a.auto_execute
            ? "<span class='badge badge-warning'>Tự thực thi · trần " + esc(Number(a.max_auto_qty || 0)) + ' SP / ' + esc(formatVnd(a.max_auto_vnd)) + '</span>'
            : "<span class='badge'>Duyệt 1 chạm</span>",
          '</div>',
          "<div class='sik-action-btns'>",
          "<button type='button' class='btn btn-primary btn-sm' data-sik-run-auto='" + esc(a.id) + "'>Chạy ngay (0đ)</button>",
          "<button type='button' class='btn btn-secondary btn-sm' data-sik-pause-auto='" + esc(a.id) + "' data-status='" + esc(a.status) + "'>" + (a.status === 'paused' ? 'Bật lại' : 'Tạm dừng') + '</button>',
          state.canConfigureAuto ? "<button type='button' class='btn btn-secondary btn-sm' data-sik-auto-exec='" + esc(a.id) + "' data-auto='" + String(Boolean(a.auto_execute)) + "'>" + (a.auto_execute ? 'Tắt tự chạy' : 'Bật tự chạy') + '</button>' : '',
          "<button type='button' class='btn btn-ghost btn-sm' data-sik-del-auto='" + esc(a.id) + "'>Xóa</button>",
          '</div></article>',
        ].join('');
      }).join('')
      : "<p class='sik-muted'>Chưa có quy tắc nào. Bấm \"+ Tạo quy tắc 0đ\" hoặc nhắn SIK tự thiết lập quy tắc để chạy không tốn token.</p>";

    return {
      bodyHtml: [
        "<div class='sik-pane-scroll'>",
        "<div class='sik-brief-toolbar'><span>Quy tắc 0đ chạy lặp không tốn AI</span><button type='button' class='btn btn-primary btn-sm' data-sik-toggle-new-auto>+ Tạo quy tắc 0đ</button></div>",
        formHtml,
        "<div class='sik-auto-list'>" + listHtml + '</div>',
        '</div>',
      ].join(''),
      hasForm: false,
    };
  }

  function renderPane() {
    var pane = document.getElementById('sik-pane');
    if (!pane) return;
    if (!pane.dataset.sikBound) {
      pane.dataset.sikBound = '1';
      pane.addEventListener('click', handlePaneClick);
      pane.addEventListener('submit', handlePaneSubmit);
    }

    syncNavControlsAndLayout();
    if (!isPaneVisible()) return;

    var prevInput = pane.querySelector('input[name="sikInput"]');
    var savedVal = prevInput ? prevInput.value : '';
    var hadFocus = Boolean(prevInput && document.activeElement === prevInput);
    var selStart = hadFocus && prevInput.selectionStart != null ? prevInput.selectionStart : null;
    var selEnd = hadFocus && prevInput.selectionEnd != null ? prevInput.selectionEnd : null;

    var tabContent = state.activeTab === 'briefing'
      ? renderBriefingTab()
      : state.activeTab === 'automations'
        ? renderAutomationsTab()
        : renderChatTab();

    var mobile = isMobileViewport();
    var headerControls = mobile
      ? "<button type='button' class='btn btn-ghost btn-sm' data-sik-close aria-label='Quay lại làm việc'>✕</button>"
      : "<button type='button' class='btn btn-ghost btn-sm' data-sik-expand>" + (state.desktopMode === 'full' ? 'Thu nhỏ' : 'Mở rộng') + "</button><button type='button' class='btn btn-ghost btn-sm' data-sik-close aria-label='Đóng SIK'>✕</button>";

    var circuitBanner = state.circuitOpen
      ? "<div class='sik-circuit-banner'>Lớp AI đang tạm nghỉ; lệnh 0đ, Đề xuất hôm nay và Quy tắc 0đ vẫn hoạt động 100%.</div>"
      : '';

    var formHtml = tabContent.hasForm
      ? "<form class='sik-input-bar' data-sik-form><input type='text' class='input' name='sikInput' maxlength='600' placeholder='Nhắn lệnh, VD: mở kho / cân bằng kho / nhập 5 hộp sữa...' autocomplete='off'" + (state.loading ? ' disabled' : '') + " /><button type='submit' class='btn btn-primary btn-sm'" + (state.loading ? ' disabled' : '') + '>Gửi</button></form>'
      : '';

    var tabsHtml = [
      "<div class='sik-pane-tabs' role='tablist'>",
      "<button type='button' role='tab' class='sik-pane-tab " + (state.activeTab === 'chat' ? 'is-active' : '') + "' data-sik-tab='chat'>Trò chuyện</button>",
      "<button type='button' role='tab' class='sik-pane-tab " + (state.activeTab === 'briefing' ? 'is-active' : '') + "' data-sik-tab='briefing'>Đề xuất hôm nay</button>",
      "<button type='button' role='tab' class='sik-pane-tab " + (state.activeTab === 'automations' ? 'is-active' : '') + "' data-sik-tab='automations'>Tự động 0đ</button>",
      '</div>',
    ].join('');

    pane.innerHTML = [
      "<header class='sik-pane-head'>",
      "<div><strong>✦ Trợ lý SIK</strong><small>2 tầng 0đ + AI · An toàn 2 pha</small></div>",
      "<div class='sik-pane-controls'>" + headerControls + '</div>',
      '</header>',
      tabsHtml,
      circuitBanner,
      tabContent.bodyHtml,
      formHtml,
    ].join('');

    var nextInput = pane.querySelector('input[name="sikInput"]');
    if (nextInput && savedVal) nextInput.value = savedVal;
    if (nextInput && hadFocus) {
      nextInput.focus({ preventScroll: true });
      if (selStart !== null && nextInput.setSelectionRange) nextInput.setSelectionRange(selStart, selEnd);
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
    if (btn.hasAttribute('data-sik-tab')) {
      var nextTab = btn.dataset.sikTab;
      state.activeTab = nextTab;
      renderPane();
      if (nextTab === 'briefing' && state.storeId) loadBriefing(state.storeId);
      if (nextTab === 'automations' && state.storeId) loadAutomations(state.storeId);
      return;
    }
    if (btn.hasAttribute('data-sik-prompt')) {
      sendChatMessage(btn.dataset.sikPrompt);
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
      return;
    }
    if (btn.hasAttribute('data-sik-refresh-briefing')) {
      loadBriefing(state.storeId);
      return;
    }
    if (btn.hasAttribute('data-sik-propose-rebalance')) {
      proposeRebalance(btn);
      return;
    }
    if (btn.hasAttribute('data-sik-copy-text')) {
      var msg = btn.dataset.sikCopyText || '';
      if (navigator.clipboard && msg) {
        navigator.clipboard.writeText(msg).then(function () {
          S.fn.toast?.('Đã chép tin nhắn nhắc nợ', '', 'success');
        }).catch(function () {});
      }
      return;
    }
    if (btn.hasAttribute('data-sik-toggle-new-auto')) {
      state.showNewAutomationForm = !state.showNewAutomationForm;
      renderPane();
      return;
    }
    if (btn.hasAttribute('data-sik-run-auto')) {
      runAutomation(btn.dataset.sikRunAuto, btn);
      return;
    }
    if (btn.hasAttribute('data-sik-pause-auto')) {
      toggleAutomationPause(btn.dataset.sikPauseAuto, btn.dataset.status);
      return;
    }
    if (btn.hasAttribute('data-sik-auto-exec')) {
      toggleAutomationAutoExecute(btn.dataset.sikAutoExec, btn.dataset.auto === 'true');
      return;
    }
    if (btn.hasAttribute('data-sik-del-auto')) {
      deleteAutomation(btn.dataset.sikDelAuto);
    }
  }

  function handlePaneSubmit(event) {
    var form = event.target;
    if (!form) return;
    if (form.hasAttribute('data-sik-form')) {
      event.preventDefault();
      var input = form.elements.sikInput;
      var val = input ? input.value : '';
      if (!String(val || '').trim() || state.loading) return;
      if (input) input.value = '';
      sendChatMessage(val);
      return;
    }
    if (form.hasAttribute('data-sik-new-auto')) {
      event.preventDefault();
      submitNewAutomation(form);
    }
  }

  function bindGlobalTriggers() {
    if (document.body.dataset.sikTriggersBound) return;
    document.body.dataset.sikTriggersBound = '1';
    document.body.addEventListener('click', function (event) {
      var btn = event.target && event.target.closest ? event.target.closest('#topbar-sik-btn, #sidebar-sik-btn, [data-sik-mobile-mode]') : null;
      if (!btn) return;
      if (btn.id === 'topbar-sik-btn' || btn.id === 'sidebar-sik-btn') {
        state.desktopMode = state.desktopMode === 'closed' ? 'split' : 'closed';
        renderPane();
        if (state.desktopMode !== 'closed' && state.storeId) {
          refreshPending(state.storeId);
          if (state.activeTab === 'briefing') loadBriefing(state.storeId);
          if (state.activeTab === 'automations') loadAutomations(state.storeId);
        }
        return;
      }
      if (btn.hasAttribute('data-sik-mobile-mode')) {
        state.mobileMode = btn.dataset.sikMobileMode === 'sik' ? 'sik' : 'work';
        renderPane();
        if (state.mobileMode === 'sik' && state.storeId) {
          refreshPending(state.storeId);
        }
      }
    });
    window.addEventListener('resize', syncNavControlsAndLayout);
  }

  S.fn.toggleSikPane = function toggleSikPane() {
    if (isMobileViewport()) {
      state.mobileMode = state.mobileMode === 'sik' ? 'work' : 'sik';
    } else {
      state.desktopMode = state.desktopMode === 'closed' ? 'split' : 'closed';
    }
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
      state.briefing = null;
      state.automations = [];
      state.recentRuns = [];
      state.circuitOpen = false;
      state.desktopMode = 'closed';
      state.mobileMode = 'work';
      if (nextStoreId && canUseSik()) {
        refreshStatus(nextStoreId);
        refreshPending(nextStoreId);
        loadBriefing(nextStoreId);
      }
    }
    renderPane();
  };
})();
