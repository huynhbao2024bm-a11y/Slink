(function (S) {
  'use strict';

  S.state.extendedSettingsState = {
    storeId: '', loading: false, error: '',
    hardwareProfiles: [], periodLocks: [], budgets: [], giftCards: [], duplicateGroups: [],
  };

  S.fn.applyStoreProfile = function applyStoreProfile(settings) {
    S.state.store.settings.storeName = settings.name;
    S.state.store.settings.phone = settings.phone || '';
    S.state.store.settings.address = settings.address || '';
    S.state.store.settings.receiptFooter = settings.receipt_footer || '';
    S.state.store.settings.businessScale = settings.business_scale || '';
    S.state.store.settings.taxCode = settings.tax_code || '';
    S.state.store.settings.version = Number(settings.version) || 1;
    if (settings.loyalty_earn_unit_vnd != null) S.state.store.settings.loyaltyEarnUnitVnd = String(settings.loyalty_earn_unit_vnd);
    if (settings.loyalty_redeem_value_vnd != null) S.state.store.settings.loyaltyRedeemValueVnd = String(settings.loyalty_redeem_value_vnd);
    if (settings.protect_cost_margin !== undefined) S.state.store.settings.protectCostMargin = settings.protect_cost_margin !== false;
    if (settings.allow_duplicate_barcodes !== undefined) S.state.store.settings.allowDuplicateBarcodes = Boolean(settings.allow_duplicate_barcodes);
    if (settings.auto_generate_barcode !== undefined) S.state.store.settings.autoGenerateBarcode = Boolean(settings.auto_generate_barcode);
    if (settings.workflow_model) S.fn.applyWorkflowProfile?.(settings);
    const activeStore = S.state.authSession && S.state.authSession.stores.find(function (item) { return item.id === S.state.store.id; });
    if (activeStore) Object.assign(activeStore, {
      name: settings.name,
      phone: settings.phone,
      address: settings.address,
      receipt_footer: settings.receipt_footer,
      business_scale: S.state.store.settings.businessScale,
      tax_code: S.state.store.settings.taxCode,
      version: settings.version,
      loyalty_earn_unit_vnd: S.state.store.settings.loyaltyEarnUnitVnd,
      loyalty_redeem_value_vnd: S.state.store.settings.loyaltyRedeemValueVnd,
      protect_cost_margin: S.state.store.settings.protectCostMargin,
      allow_duplicate_barcodes: S.state.store.settings.allowDuplicateBarcodes,
      auto_generate_barcode: S.state.store.settings.autoGenerateBarcode,
      ...(settings.workflow_model ? {
        workflow_model: settings.workflow_model,
        workflow_dining: settings.workflow_dining,
        workflow_lodging: settings.workflow_lodging,
        workflow_version: settings.workflow_version,
        workflow_locked: settings.workflow_locked,
        workflow_locked_at: settings.workflow_locked_at,
        workflow_features: settings.workflow_features,
      } : {}),
    });
  }

  S.fn.loadExtendedSettingsData = async function loadExtendedSettingsData() {
    if (!S.state.authSession || !S.state.store.id) return;
    const storeId = S.state.store.id;
    const canViewOps = S.fn.hasPerm('manageSettings') || S.fn.hasPerm('viewFinance') || S.fn.hasPerm('manageCustomers');
    const canViewStaff = S.state.store.role === 'owner';
    if (!canViewOps && !canViewStaff) {
      S.state.extendedSettingsState = {
        storeId, loading: false, error: '',
        hardwareProfiles: [], periodLocks: [], budgets: [], giftCards: [], duplicateGroups: [],
      };
      return;
    }
    S.state.extendedSettingsState.loading = true;
    S.state.extendedSettingsState.storeId = storeId;
    const safeGet = async (suffix) => {
      try { return await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/ops${suffix}`); }
      catch (_) { return null; }
    };
    const [periodsRes, hwRes, gcRes, dupRes, staffRes] = await Promise.all([
      canViewOps ? safeGet('/finance/periods') : Promise.resolve(null),
      canViewOps ? safeGet('/hardware/profiles') : Promise.resolve(null),
      canViewOps ? safeGet('/gift-cards') : Promise.resolve(null),
      canViewOps ? safeGet('/crm/duplicates') : Promise.resolve(null),
      canViewStaff ? S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/staff`).catch(() => null) : Promise.resolve(null),
    ]);
    if (S.state.store.id !== storeId) return;
    if (staffRes) {
      S.state.staffState.members = staffRes.members || [];
      S.state.staffState.invitations = staffRes.invitations || [];
      S.state.staffState.warehouses = staffRes.warehouses || [];
      S.state.staffState.summary = staffRes.summary || null;
      S.state.staffState.loading = false;
    }
    S.state.extendedSettingsState = {
      storeId,
      loading: false,
      error: '',
      periodLocks: periodsRes?.periodLocks || [],
      budgets: periodsRes?.budgets || [],
      hardwareProfiles: hwRes?.profiles || [],
      giftCards: gcRes?.giftCards || [],
      duplicateGroups: dupRes?.duplicateGroups || [],
    };
    if (S.state.page === 'settings') S.fn.render();
  };


  S.fn.loadStoreProfile = async function loadStoreProfile() {
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/settings`);
      S.fn.applyStoreProfile(result.settings);
      if (S.state.page === 'settings') S.fn.render();
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else S.fn.toast('Chưa tải được thông tin cửa hàng', error.message, 'error');
    }
  }


  S.fn.loadIntegrationStatus = async function loadIntegrationStatus(force = false) {
    if (!S.state.authSession || !S.state.store.id) return;
    if (!force && S.state.integrationState.storeId === S.state.store.id && (S.state.integrationState.data || S.state.integrationState.loading)) return;
    const storeId = S.state.store.id;
    const requestNumber = ++S.state.integrationState.requestNumber;
    S.state.integrationState.loading = true;
    S.state.integrationState.error = '';
    S.state.integrationState.storeId = storeId;
    if (S.state.page === 'settings') S.fn.render();
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/integrations/status`);
      if (requestNumber !== S.state.integrationState.requestNumber || S.state.store.id !== storeId) return;
      S.state.integrationState.data = result;
      S.state.integrationState.loading = false;
    } catch (error) {
      if (requestNumber !== S.state.integrationState.requestNumber || S.state.store.id !== storeId) return;
      S.state.integrationState.loading = false;
      S.state.integrationState.error = error.message;
      if (error.status === 401) return S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
    }
    if (S.state.page === 'settings') S.fn.render();
    else if (S.state.page === 'pos' && !S.dom.modal.hidden) {
      const checkoutForm = S.dom.modal.querySelector('[data-form="checkout"]');
      if (checkoutForm) S.fn.updateCheckoutTenderSummary(checkoutForm);
    }
  }


  S.fn.saveIntegrationSettings = async function saveIntegrationSettings(form) {
    if (!S.fn.hasPerm('manageSettings')) return;
    if (S.state.integrationState.loading || !S.state.integrationState.data) {
      return S.fn.toast('Đang tải dữ liệu cửa hàng', 'Vui lòng chờ giây lát rồi bấm Lưu tài khoản.', 'error');
    }
    const data = new FormData(form);
    const submit = form.querySelector('[type="submit"]');
    const credentials = {};
    for (const [key, val] of data.entries()) {
      if (typeof key === 'string' && key.startsWith('cred:')) {
        const trimmed = String(val || '').trim();
        if (trimmed) credentials[key.slice(5)] = trimmed;
      }
    }
    const savedMode = S.state.integrationState.data.credentials?.GHN_SANDBOX?.sandbox;
    const mode = credentials.GHN_SANDBOX;
    const switchingToLive = mode === 'false' && savedMode !== false;
    if (switchingToLive && !window.confirm('Chuyển sang GHN thật? Vận đơn tạo sau khi lưu có thể được lấy hàng và tính phí.')) return;
    if (mode === String(savedMode) || (savedMode == null && !credentials.GHN_TOKEN && !credentials.GHN_SHOP_ID && !S.state.integrationState.data.credentials?.GHN_TOKEN?.set)) {
      delete credentials.GHN_SANDBOX;
    }
    const current = S.state.integrationState.data.settings || {};
    const payload = {
      bankBin: String(data.has('bankBin') ? data.get('bankBin') : (current.bankBin || '')).trim(),
      bankAccountNumber: String(data.has('bankAccountNumber') ? data.get('bankAccountNumber') : (current.bankAccountNumber || '')).trim(),
      bankAccountName: String(data.has('bankAccountName') ? data.get('bankAccountName') : (current.bankAccountName || '')).trim(),
      bankWebhookProvider: String(data.has('bankWebhookProvider') ? data.get('bankWebhookProvider') : (current.bankWebhookProvider || 'none')).trim(),
      einvoiceProvider: String(data.has('einvoiceProvider') ? data.get('einvoiceProvider') : (current.einvoiceProvider || 'none')).trim(),
      taxCode: String(data.has('taxCode') ? data.get('taxCode') : (current.taxCode || '')).trim(),
      einvoiceTemplateCode: String(data.has('einvoiceTemplateCode') ? data.get('einvoiceTemplateCode') : (current.einvoiceTemplateCode || '')).trim(),
      einvoiceSerial: String(data.has('einvoiceSerial') ? data.get('einvoiceSerial') : (current.einvoiceSerial || '')).trim(),
      shippingProvider: String(data.has('shippingProvider') ? data.get('shippingProvider') : (current.shippingProvider || 'none')).trim(),
      credentials,
      confirmGhnProduction: switchingToLive,
    };
    if (submit) submit.disabled = true;
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/integrations/settings`, { method: 'PUT', body: payload });
      delete form.dataset.dirty;
      S.state.integrationState.data = {
        ...(S.state.integrationState.data || {}),
        settings: result.settings,
        connectors: result.connectors,
        credentials: result.credentials,
        ghnShopId: result.ghnShopId,
      };
      await S.fn.loadIntegrationStatus(true);
      S.fn.toast('Đã lưu cấu hình kết nối', result.ghnShopId ? `GHN Shop ID ${result.ghnShopId} · Cập nhật thành công` : 'Cập nhật thành công');
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else S.fn.toast('Chưa lưu được tài khoản', error.message, 'error');
      if (submit?.isConnected) submit.disabled = false;
    }
  }

  S.fn.clearIntegrationCredential = async function clearIntegrationCredential(key, button) {
    if (!S.fn.hasPerm('manageSettings') || !key) return;
    const current = S.state.integrationState.data?.settings || {};
    if (button) button.disabled = true;
    try {
      await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/integrations/settings`, {
        method: 'PUT',
        body: { ...current, clearCredentials: [key] },
      });
      await S.fn.loadIntegrationStatus(true);
      S.fn.toast('Đã xóa khóa kết nối', key);
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else S.fn.toast('Chưa xóa được khóa', error.message, 'error');
      if (button?.isConnected) button.disabled = false;
    }
  }


  S.fn.showPartnerUnconnectedNotice = function showPartnerUnconnectedNotice(partnerName) {
    const label = partnerName ? ` <strong>${S.fn.esc(partnerName)}</strong>` : '';
    S.fn.showModal(
      'Chưa kết nối',
      '',
      `<div class='partner-apology-box'><span class='partner-status-pill'>Chưa kết nối</span><p>Xin lỗi, dịch vụ${label} hiện chưa được kết nối với nhà cung cấp.</p></div>`,
      `<button class='btn btn-primary' type='button' data-action='close-modal'>Đã hiểu</button>`
    );
  }


  S.fn.updateIntegrationVietQrPreview = function updateIntegrationVietQrPreview(form) {
    const preview = form?.querySelector('#int-vietqr-preview');
    if (!preview || !window.SlinkIntegrationsUI) return;
    const bankBin = String(form.elements.bankBin?.value || '').trim();
    const bankAccountNumber = String(form.elements.bankAccountNumber?.value || '').trim();
    const bankAccountName = String(form.elements.bankAccountName?.value || '').trim();
    const found = window.SlinkBanksVn?.findBankByBin?.(bankBin);
    const html = bankBin && bankAccountNumber
      ? window.SlinkIntegrationsUI.renderVietQrCard({
        bankBin,
        bankAccountNumber,
        bankAccountName,
        bankName: found?.shortName || '',
        amountVnd: '100000',
        note: 'SLINK TEST',
      })
      : '';
    preview.innerHTML = html;
    preview.hidden = !html;
  }


  S.fn.handleEscPosAction = async function handleEscPosAction(action, orderId) {
    const printer = window.SlinkEscPosPrinter;
    if (!printer) return;
    try {
      if (action === 'escpos-connect') {
        const caps = printer.capabilities();
        if (caps.btSupported) {
          const devices = await printer.listBluetoothPrinters();
          if (!devices.length) {
            S.fn.toast('Chưa có máy in Bluetooth đã ghép đôi', 'Mở Cài đặt Bluetooth trên điện thoại, ghép đôi máy in nhiệt 58mm/80mm rồi thử lại.', 'error');
            return;
          }
          const rows = devices.map(d => `<button type='button' class='btn btn-secondary' style='width:100%;justify-content:space-between;margin-bottom:8px' data-action='select-bt-printer' data-address='${S.fn.esc(d.address)}' data-name='${S.fn.esc(d.name || d.address)}'><span><strong>${S.fn.esc(d.name || 'Máy in Bluetooth')}</strong><br/><small class='muted'>${S.fn.esc(d.address)}</small></span><span>Chọn</span></button>`).join('');
          S.fn.showModal('Chọn máy in nhiệt Bluetooth', 'Chọn máy in đã ghép đôi với điện thoại.', `<div>${rows}</div>`, `<button class='btn btn-secondary' type='button' data-action='close-modal'>Đóng</button>`);
          return;
        }
        await printer.connectSerialPrinter(9600);
        S.fn.toast('Đã kết nối máy in hóa đơn', 'Sẵn sàng in trực tiếp.');
        if (S.state.page === 'settings') S.fn.render();
      } else if (action === 'escpos-kick-drawer') {
        await printer.openCashDrawer();
        S.fn.toast('Đã gửi lệnh mở két tiền');
      } else if (action === 'escpos-test-print') {
        await printer.printReceipt({
          storeName: S.state.store.settings.storeName || 'Slink',
          address: S.state.store.settings.address || '',
          phone: S.state.store.settings.phone || '',
          orderNumber: 'SLINK-TEST',
          createdAt: S.fn.humanDate(new Date().toISOString(), true),
          items: [{ name: 'In thu hoa don', quantity: 1, unitPriceVnd: '100000', lineTotalVnd: '100000' }],
          subtotalVnd: '100000',
          discountVnd: '0',
          totalVnd: '100000',
          paidVnd: '100000',
          footer: S.state.store.settings.receiptFooter || 'Cam on quy khach!',
        });
        S.fn.toast('Đã in hóa đơn thử nghiệm');
      } else if (action === 'escpos-print-order' && orderId) {
        const o = S.state.store.orders.find(item => item.id === orderId);
        if (!o) return;
        const c = S.fn.customerById(o.customerId);
        await printer.printReceipt({
          storeName: S.state.store.settings.storeName || 'Slink',
          address: S.state.store.settings.address || '',
          phone: S.state.store.settings.phone || '',
          orderNumber: o.number,
          createdAt: S.fn.humanDate(o.createdAt, true),
          customerName: o.customerName || c?.name || '',
          items: (o.items || []).map(i => ({
            name: i.name,
            quantity: i.qty,
            unitPriceVnd: i.priceVnd ?? String(i.price || 0),
            lineTotalVnd: i.totalVnd ?? String(i.total || 0),
          })),
          subtotalVnd: o.subtotalVndText ?? String(o.subtotal || 0),
          discountVnd: o.discountVndText ?? String(o.discount || 0),
          totalVnd: o.totalVndText ?? String(o.total || 0),
          paidVnd: o.paidVndText ?? String(o.paid || 0),
          footer: S.state.store.settings.receiptFooter || 'Cam on quy khach!',
        });
        S.fn.toast('Đã in hóa đơn', o.number);
      }
    } catch (error) {
      S.fn.toast('Thao tác máy in chưa hoàn tất', error.message, 'error');
    }
  }


  S.fn.loadAccountSecurity = async function loadAccountSecurity() {
    if (!S.state.authSession) return;
    const requestNumber = ++S.state.accountSecurityState.requestNumber;
    S.state.accountSecurityState.loading = true;
    S.state.accountSecurityState.error = '';
    if (S.state.page === 'settings') S.fn.render();
    try {
      const result = await S.fn.apiRequest('/api/auth/security');
      if (requestNumber !== S.state.accountSecurityState.requestNumber) return;
      S.state.accountSecurityState.sessions = result.sessions || [];
      S.state.accountSecurityState.events = result.events || [];
      S.state.accountSecurityState.loading = false;
    } catch (error) {
      if (requestNumber !== S.state.accountSecurityState.requestNumber) return;
      S.state.accountSecurityState.loading = false;
      S.state.accountSecurityState.error = error.message;
      if (error.status === 401) return S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
    }
    if (S.state.page === 'settings') S.fn.render();
  }


  S.fn.revokeAccountSession = async function revokeAccountSession(sessionId) {
    if (!sessionId || !window.confirm('Đăng xuất phiên được chọn? Thiết bị đó sẽ phải đăng nhập lại.')) return;
    try {
      const result = await S.fn.apiRequest(`/api/auth/sessions/${encodeURIComponent(sessionId)}/revoke`, { method: 'POST', body: {} });
      S.fn.toast(result.status === 'revoked' ? 'Đã đăng xuất thiết bị' : 'Phiên này đã được đăng xuất');
      await S.fn.loadAccountSecurity();
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập hiện tại đã hết hạn. Hãy đăng nhập lại.', 'error');
      else S.fn.toast('Chưa đăng xuất được thiết bị', error.message, 'error');
    }
  }


  S.fn.loadAuditEvents = async function loadAuditEvents(filters, offset) {
    if (!S.state.authSession || !S.state.store.id || !S.fn.hasPerm('viewAudit')) return;
    if (filters) S.state.auditState.filters = { from: filters.from || '', to: filters.to || '', q: filters.q || '' };
    const requestNumber = ++S.state.auditState.requestNumber;
    S.state.auditState.offset = Math.max(0, Number(offset) || 0);
    S.state.auditState.loading = true;
    S.state.auditState.error = '';
    if (S.state.page === 'audit') S.fn.render();
    const params = new URLSearchParams({ limit: String(S.state.auditState.limit), offset: String(S.state.auditState.offset) });
    if (S.state.auditState.filters.from) params.set('from', S.state.auditState.filters.from);
    if (S.state.auditState.filters.to) params.set('to', S.state.auditState.filters.to);
    if (S.state.auditState.filters.q) params.set('q', S.state.auditState.filters.q);
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/audit-events?${params}`);
      if (requestNumber !== S.state.auditState.requestNumber) return;
      S.state.auditState.events = result.events || [];
      S.state.auditState.total = Number(result.total) || 0;
      S.state.auditState.nextOffset = result.nextOffset;
      S.state.auditState.loading = false;
    } catch (error) {
      if (requestNumber !== S.state.auditState.requestNumber) return;
      S.state.auditState.loading = false;
      S.state.auditState.error = error.status === 404
        ? 'Chưa tải được nhật ký lúc này. Vui lòng thử lại.'
        : error.message;
      if (error.status === 401) return S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
    }
    if (S.state.page === 'audit') S.fn.render();
  }


  S.fn.renderPosPrefsSettings = function renderPosPrefsSettings() {
    const voiceEnabled = S.state.posPrefs.voiceAnnounce !== false;
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'><h2>Thiết lập bán hàng &amp; In</h2></div>
      <form data-form='pos-prefs'>
        <div class='form-field settings-paper-field'>
          <label class='input-label' for='pos-pref-paper'>Khổ giấy in mặc định</label>
          <div class='select-wrap'><select class='input' id='pos-pref-paper' name='paperWidth'><option value='80mm' ${S.state.posPrefs.paperWidth === '80mm' ? 'selected' : ''}>Khổ nhiệt 80mm</option><option value='58mm' ${S.state.posPrefs.paperWidth === '58mm' ? 'selected' : ''}>Khổ nhiệt 58mm</option><option value='a4' ${S.state.posPrefs.paperWidth === 'a4' ? 'selected' : ''}>Khổ giấy A4 / A5</option></select></div>
        </div>
        <div class='settings-toggle-list'>
          <label class='settings-toggle-row'>
            <span class='settings-toggle-copy'><strong>Tự động in hóa đơn</strong></span>
            <span class='ui-switch'><input type='checkbox' name='autoPrint' ${S.state.posPrefs.autoPrint ? 'checked' : ''}/><span class='ui-switch-track' aria-hidden='true'></span></span>
          </label>
          <label class='settings-toggle-row'>
            <span class='settings-toggle-copy'><strong>Chỉ thu đủ khi bán hàng</strong></span>
            <span class='ui-switch'><input type='checkbox' name='requireFullPayment' ${S.state.posPrefs.requireFullPayment ? 'checked' : ''}/><span class='ui-switch-track' aria-hidden='true'></span></span>
          </label>
          <label class='settings-toggle-row'>
            <span class='settings-toggle-copy'><strong>Loa đọc số tiền</strong></span>
            <span class='ui-switch'><input type='checkbox' name='voiceAnnounce' ${voiceEnabled ? 'checked' : ''}/><span class='ui-switch-track' aria-hidden='true'></span></span>
          </label>
        </div>
        <div class='modal-footer settings-form-footer'>
          <button class='btn btn-secondary' type='button' data-action='test-pos-voice'>Thử loa</button>
          <button class='btn btn-primary' type='submit'>Lưu thiết lập</button>
        </div>
      </form>
    </section>`;
  }

  S.fn.renderWorkflowModelCard = function renderWorkflowModelCard() {
    const wf = S.state.store.workspaceWorkflow || { model: 'general', version: 1, locked: false, features: {} };
    const meta = S.fn.getWorkflowModelMeta ? S.fn.getWorkflowModelMeta(wf.model) : { badge: 'Bán lẻ', name: wf.model || 'general', toggles: [] };
    if (wf.locked) {
      return `<section class='panel settings-panel settings-card workflow-locked-card' data-workflow-locked='true'>
        <div class='settings-card-head workflow-locked-head'>
          <h2>Mô hình kinh doanh</h2>
          <span class='workflow-lock-badge'>Đã khóa</span>
        </div>
        <div class='workflow-locked-model'>
          <span class='model-card-badge'>${S.fn.esc(meta.badge || meta.tagline || meta.name)}</span>
          <strong>${S.fn.esc(meta.name)}</strong>
        </div>
      </section>`;
    }
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'>
        <h2>Mô hình kinh doanh</h2>
        ${S.state.store.role === 'owner' ? `<button type='button' class='btn btn-primary' data-action='open-onboarding-wizard'>Thiết lập &amp; Khóa</button>` : ''}
      </div>
      <div class='workflow-locked-model'>
        <span class='model-card-badge'>${S.fn.esc(meta.badge || meta.tagline || meta.name)}</span>
        <strong>${S.fn.esc(meta.name)}</strong>
      </div>
    </section>`;
  };

  S.fn.renderModelTogglesSection = function renderModelTogglesSection(canEdit) {
    const wf = S.state.store.workspaceWorkflow || { model: 'general', version: 1, locked: false, features: {} };
    const meta = S.fn.getWorkflowModelMeta ? S.fn.getWorkflowModelMeta(wf.model) : { name: wf.model, toggles: [] };
    const toggles = Array.isArray(meta.toggles) ? meta.toggles : [];
    if (!toggles.length) return '';
    const locked = Boolean(wf.locked);
    const inputDisabled = (!canEdit || locked) ? 'disabled' : '';
    const rows = toggles.map((t) => {
      const checked = Boolean(wf.features?.[t.key]);
      return `<label class='settings-toggle-row'>
        <span class='settings-toggle-copy'><strong>${S.fn.esc(t.title)}</strong></span>
        <span class='ui-switch'><input type='checkbox' name='feat:${S.fn.esc(t.key)}' ${checked ? 'checked' : ''} ${inputDisabled}/><span class='ui-switch-track' aria-hidden='true'></span></span>
      </label>`;
    }).join('');
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'>
        <h2>Tùy chọn ${S.fn.esc(meta.name)}</h2>
        ${locked ? `<span class='badge badge-neutral'>Đã khóa</span>` : ''}
      </div>
      <form data-form='workflow-profile' data-workflow-profile data-version='${wf.version || 1}'>
        <div class='settings-toggle-list'>${rows}</div>
        ${!locked && canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu tùy chọn</button></div>` : ''}
      </form>
    </section>`;
  };

  S.fn.renderStaffSummaryTab = function renderStaffSummaryTab() {
    const isOwner = S.state.store.role === 'owner';
    const members = S.state.staffState?.members || [];
    const warehouses = S.state.staffState?.warehouses?.length ? S.state.staffState.warehouses : (S.state.warehouses || []);
    const activeCount = members.filter(m => m.status === 'active').length;
    const pendingInvites = (S.state.staffState?.invitations || []).filter(i => i.status === 'pending').length;
    const whMap = new Map(warehouses.map(w => [w.id, w.name]));
    const rows = members.slice(0, 12).map((m) => {
      const scopeText = m.role !== 'stockkeeper'
        ? 'Theo vai trò'
        : (m.warehouse_scope_mode === 'selected'
          ? ((m.warehouse_scope_ids || []).map(id => whMap.get(id)).filter(Boolean).join(', ') || 'Chưa gán')
          : 'Tất cả kho');
      const statusBadge = m.status === 'active'
        ? `<span class='badge badge-success'>Hoạt động</span>`
        : `<span class='badge badge-neutral'>Tạm khóa</span>`;
      const roleCell = S.fn.renderRolePill ? S.fn.renderRolePill(m.role) : S.fn.esc(S.fn.staffRoleName(m.role));
      return `<tr><td><strong>${S.fn.esc(m.display_name || m.email)}</strong></td><td>${roleCell}</td><td>${S.fn.esc(scopeText)}</td><td>${statusBadge}</td></tr>`;
    }).join('');
    const currentRoleCell = S.fn.renderRolePill ? S.fn.renderRolePill(S.state.store.role) : S.fn.esc(S.fn.staffRoleName(S.state.store.role));
    const whBadges = warehouses.map(w => `<span class='badge badge-neutral'>${S.fn.esc(w.name)}${w.is_default ? ' · Chính' : ''}</span>`).join(' ');
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'>
        <h2>Nhân sự &amp; Chi nhánh / Kho</h2>
        ${isOwner ? `<button type='button' class='btn btn-primary' data-route='staff'>Quản lý nhân viên →</button>` : ''}
      </div>
      <dl class='settings-identity'>
        <div><dt>Vai trò hiện tại</dt><dd>${currentRoleCell}</dd></div>
        <div><dt>Chi nhánh / Kho</dt><dd>${whBadges || `${S.fn.number(warehouses.length)} kho`}</dd></div>
        ${isOwner ? `<div><dt>Nhân viên</dt><dd>${S.fn.number(activeCount)}/${S.fn.number(members.length)} hoạt động${pendingInvites ? ` · ${S.fn.number(pendingInvites)} chờ` : ''}</dd></div>` : ''}
      </dl>
      ${isOwner ? `<div class='table-wrap' style='margin-top:12px'><table class='data-table'><thead><tr><th>Nhân viên</th><th>Vai trò</th><th>Phạm vi kho</th><th>Trạng thái</th></tr></thead><tbody>${rows || `<tr><td colspan='4'><div class='empty-state'><strong>Chưa có nhân viên</strong></div></td></tr>`}</tbody></table></div>` : ''}
    </section>`;
  };

  S.fn.renderEinvoiceSettingsSection = function renderEinvoiceSettingsSection(canEdit) {
    const data = S.state.integrationState?.data;
    const loading = Boolean(S.state.integrationState?.loading);
    const settings = data?.settings || {};
    const formReady = !loading && Boolean(data);
    const disabled = (canEdit && formReady) ? '' : 'disabled';
    const provider = settings.einvoiceProvider || 'none';
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'><h2>Hóa đơn điện tử</h2></div>
      <form data-form='integration-settings'>
        <div class='form-grid'>
          <div class='form-field'>
            <label class='input-label' for='int-einvoice-provider'>Nhà cung cấp</label>
            <div class='select-wrap'><select class='input' id='int-einvoice-provider' name='einvoiceProvider' ${disabled}>
              <option value='none' ${provider === 'none' ? 'selected' : ''}>Chưa kết nối</option>
              <option value='misa' ${provider === 'misa' ? 'selected' : ''}>MISA meInvoice</option>
              <option value='viettel' ${provider === 'viettel' ? 'selected' : ''}>Viettel S-Invoice</option>
              <option value='vnpt' ${provider === 'vnpt' ? 'selected' : ''}>VNPT Invoice</option>
            </select></div>
          </div>
          <div class='form-field'>
            <label class='input-label' for='int-einvoice-template'>Mẫu số hóa đơn</label>
            <input class='input' id='int-einvoice-template' name='einvoiceTemplateCode' value='${S.fn.esc(settings.einvoiceTemplateCode || '')}' maxlength='40' placeholder='1/001' ${disabled}/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='int-einvoice-serial'>Ký hiệu hóa đơn</label>
            <input class='input' id='int-einvoice-serial' name='einvoiceSerial' value='${S.fn.esc(settings.einvoiceSerial || '')}' maxlength='40' placeholder='C26TAA' ${disabled}/>
          </div>
        </div>
        ${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit' ${formReady ? '' : 'disabled'}>Lưu hóa đơn điện tử</button></div>` : ''}
      </form>
    </section>`;
  };


  S.fn.showStoreReferralLink = async function showStoreReferralLink(button) {
    const storeId = S.state.store.id;
    const actor = S.state.authSession?.user?.id;
    button.disabled = true;
    try {
      const {code} = await S.fn.apiRequest('/api/stores/' + encodeURIComponent(storeId) + '/referral-code', { method:'POST',body:{} });
      if (S.state.store.id !== storeId || S.state.authSession?.user?.id !== actor) return;
      const shareUrl = new URL('/',window.location.origin);
      shareUrl.searchParams.set('ref',code);
      S.fn.showModal('Giới thiệu Slink','',`<label class='input-label' for='store-referral-share'>Liên kết tạo cửa hàng</label><input class='input' id='store-referral-share' value='${S.fn.esc(shareUrl.href)}' readonly>`,
        `<button class='btn btn-secondary' data-action='close-modal' type='button'>Đóng</button><button class='btn btn-primary' data-action='copy-store-referral-link' type='button'>Sao chép</button>`, true);
    } catch (error) {
      S.fn.toast('Chưa mở được liên kết',error.message,'error');
    } finally { if (button.isConnected) button.disabled = false; }
  };

  S.fn.renderSettings = function renderSettings() {
    const canEdit = S.fn.hasPerm('manageSettings');
    const disabled = canEdit ? '' : 'disabled';
    const wf = S.state.store.workspaceWorkflow || { model: 'general', locked: false, features: {} };
    const printerBlock = window.SlinkIntegrationsUI?.renderPrinterHardwareSection?.({ escposCaps: window.SlinkEscPosPrinter?.capabilities?.() }) || '';
    if (S.state.store.role === 'affiliate' || (!canEdit && !S.fn.hasPerm('manageInventory') && !S.fn.hasPerm('viewReports') && !S.fn.hasPerm('recordCashbook'))) {
      return S.fn.pageHeading('Cài đặt', '', '') +
        (S.fn.hasPerm('posSell') ? `<section class='settings-panel settings-group' data-label='Vận hành & In'>${S.fn.renderPosPrefsSettings()}${printerBlock}</section>` : '') +
        `<section class='settings-panel settings-group' data-label='Tài khoản'>${S.fn.renderAccountSummary()}${S.fn.renderChangePasswordForm()}${S.fn.renderAccountSecurity()}${S.fn.renderDeviceSettings()}</section>`;
    }

    const caps = S.fn.modelCaps ? S.fn.modelCaps() : { supportsVariants: true, supportsBarcodePrimary: true, supportsLoyalty: true, supportsGiftCards: true };
    const storeInfoBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Thông tin cửa hàng</h2></div><form id='entity-form' data-form='settings' data-version='${S.state.store.settings.version || 1}'><div class='form-grid'><div class='form-field'><label class='input-label' for='setting-store-name'>Tên cửa hàng *</label><input class='input' id='setting-store-name' name='storeName' value='${S.fn.esc(S.state.store.settings.storeName)}' required minlength='2' maxlength='160' ${disabled}/></div><div class='form-field'><label class='input-label' for='setting-phone'>Số điện thoại</label><input class='input' id='setting-phone' name='phone' value='${S.fn.esc(S.state.store.settings.phone)}' inputmode='tel' maxlength='40' placeholder='0912345678' ${disabled}/></div><div class='form-field full'><label class='input-label' for='setting-address'>Địa chỉ</label><input class='input' id='setting-address' name='address' value='${S.fn.esc(S.state.store.settings.address)}' maxlength='300' ${disabled}/></div><div class='form-field'><label class='input-label' for='setting-scale'>Quy mô</label><select class='input' id='setting-scale' name='businessScale' ${disabled}><option value='' ${!S.state.store.settings.businessScale ? 'selected' : ''}>Chưa khai báo</option><option value='solo' ${S.state.store.settings.businessScale === 'solo' ? 'selected' : ''}>Cá nhân (1 người)</option><option value='small_2_5' ${S.state.store.settings.businessScale === 'small_2_5' ? 'selected' : ''}>Nhỏ (2 – 5)</option><option value='medium_6_20' ${S.state.store.settings.businessScale === 'medium_6_20' ? 'selected' : ''}>Vừa (6 – 20)</option><option value='chain_20_plus' ${S.state.store.settings.businessScale === 'chain_20_plus' ? 'selected' : ''}>Chuỗi (20+)</option></select></div><div class='form-field'><label class='input-label' for='setting-tax-code'>Mã số thuế</label><input class='input' id='setting-tax-code' name='taxCode' value='${S.fn.esc(S.state.store.settings.taxCode || '')}' maxlength='32' placeholder='0101234567' ${disabled}/></div></div>${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu thay đổi</button></div>` : ''}</form></section>`;

    const subPlan = S.state.store.plan === 'business' ? 'Gói Business' : S.state.store.plan === 'pro' ? 'Gói Pro' : S.state.store.plan === 'trial' ? 'Dùng thử Pro' : S.state.store.plan === 'grace' ? 'Đang gia hạn' : 'Miễn phí';
    const subDays = Number(S.state.store.planDaysLeft);
    const subMeta = Number.isFinite(subDays) && subDays > 0 ? `Còn ${S.fn.number(subDays)} ngày` : 'Cơ bản';
    const subBadgeClass = ['pro', 'business'].includes(S.state.store.plan) ? 'badge-success' : 'badge-neutral';
    const subscriptionBlock = S.state.store.role === 'owner' && S.state.store.id
      ? `<section class='panel settings-panel settings-card settings-plan-card'><div class='settings-card-head'><div><h2>Gói dịch vụ Slink</h2><small class='muted'>${S.fn.esc(subMeta)}</small></div><span class='badge ${subBadgeClass}'>${S.fn.esc(subPlan)}</span></div><div class='settings-actions'><a class='btn btn-primary' href='/goi-slink?store=${encodeURIComponent(S.state.store.id)}'>Quản lý gói &amp; Gia hạn</a><button type='button' class='btn btn-secondary' data-action='store-referral-link'>Link giới thiệu</button></div></section>` : '';

    const marginChecked = S.state.store.settings.protectCostMargin !== false ? 'checked' : '';
    const dupBarcodeChecked = S.state.store.settings.allowDuplicateBarcodes === true ? 'checked' : '';
    const autoBarcodeChecked = S.state.store.settings.autoGenerateBarcode === true ? 'checked' : '';
    const showMarginGuard = wf.model !== 'hotel';
    const showAutoBarcode = caps.supportsBarcodePrimary;
    const showDupBarcode = caps.supportsVariants;
    const opsToggleRows = [
      showMarginGuard ? `<label class='settings-toggle-row'><span class='settings-toggle-copy'><strong>Chặn bán dưới giá vốn</strong></span><span class='ui-switch'><input type='checkbox' name='protectCostMargin' ${marginChecked} ${disabled}/><span class='ui-switch-track' aria-hidden='true'></span></span></label>` : '',
      showAutoBarcode ? `<label class='settings-toggle-row'><span class='settings-toggle-copy'><strong>Tự động sinh mã vạch EAN-13</strong></span><span class='ui-switch'><input type='checkbox' name='autoGenerateBarcode' ${autoBarcodeChecked} ${disabled}/><span class='ui-switch-track' aria-hidden='true'></span></span></label>` : '',
      showDupBarcode ? `<label class='settings-toggle-row'><span class='settings-toggle-copy'><strong>Dùng chung mã vạch giữa biến thể</strong></span><span class='ui-switch'><input type='checkbox' name='allowDuplicateBarcodes' ${dupBarcodeChecked} ${disabled}/><span class='ui-switch-track' aria-hidden='true'></span></span></label>` : '',
    ].filter(Boolean).join('');
    const receiptAndOpsBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Hóa đơn &amp; Kiểm soát bán</h2></div><form data-form='settings' data-has-ops-toggles='true' data-version='${S.state.store.settings.version || 1}'><div class='form-field'><label class='input-label' for='setting-footer'>Lời chào cuối hóa đơn</label><input class='input' id='setting-footer' name='receiptFooter' value='${S.fn.esc(S.state.store.settings.receiptFooter)}' maxlength='240' placeholder='Cảm ơn quý khách' ${disabled}/></div>${opsToggleRows ? `<div class='settings-toggle-list' style='margin-top:12px'>${opsToggleRows}</div>` : ''}${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu thiết lập</button></div>` : ''}</form></section>`;

    const ext = S.state.extendedSettingsState || {};
    const printerLabel = { escpos_80mm: 'Nhiệt 80mm ESC/POS', escpos_58mm: 'Nhiệt 58mm ESC/POS', browser_print: 'In trình duyệt / A4' };
    const hwRows = (ext.hardwareProfiles || []).map(p => `<tr><td><strong>${S.fn.esc(p.station_name)}</strong></td><td>${S.fn.esc(printerLabel[p.printer_type] || p.printer_type)}</td><td><code>${S.fn.esc(p.printer_target)}</code></td><td>${p.open_drawer_on_cash ? 'Có' : 'Không'}</td><td>${p.scanner_mode === 'camera' ? 'Camera' : 'USB/BT'}</td></tr>`).join('');
    const hardwareProfilesBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Hồ sơ máy in &amp; Quầy</h2></div><form data-form='ops-hardware-profile'><div class='form-grid'><div class='form-field'><label class='input-label' for='hw-station'>Tên quầy *</label><input class='input' id='hw-station' name='stationName' required maxlength='60' placeholder='Quầy 1' ${disabled}/></div><div class='form-field'><label class='input-label' for='hw-type'>Chuẩn in</label><select class='input' id='hw-type' name='printerType' ${disabled}><option value='escpos_80mm'>Nhiệt 80mm ESC/POS</option><option value='escpos_58mm'>Nhiệt 58mm ESC/POS</option><option value='browser_print'>In trình duyệt / A4</option></select></div><div class='form-field'><label class='input-label' for='hw-target'>Cổng USB / IP</label><input class='input' id='hw-target' name='printerTarget' maxlength='80' value='USB001' placeholder='USB001' ${disabled}/></div><div class='form-field'><label class='input-label' for='hw-scanner'>Quét mã</label><select class='input' id='hw-scanner' name='scannerMode' ${disabled}><option value='hid_keyboard'>USB / Bluetooth</option><option value='camera'>Camera</option></select></div></div><label class='settings-toggle-row' style='margin-top:10px'><span class='settings-toggle-copy'><strong>Mở két tiền khi thu tiền mặt</strong></span><span class='ui-switch'><input type='checkbox' name='openDrawerOnCash' checked ${disabled}/><span class='ui-switch-track' aria-hidden='true'></span></span></label>${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu hồ sơ quầy</button></div>` : ''}</form><div class='table-wrap' style='margin-top:12px'><table class='data-table'><thead><tr><th>Quầy</th><th>Chuẩn in</th><th>Cổng/IP</th><th>Két tiền</th><th>Quét mã</th></tr></thead><tbody>${hwRows || `<tr><td colspan='5'><div class='empty-state'><strong>Chưa có hồ sơ quầy</strong></div></td></tr>`}</tbody></table></div></section>`;

    const integrationsBlock = canEdit && window.SlinkIntegrationsUI
      ? window.SlinkIntegrationsUI.renderIntegrationSettingsSection({ data: S.state.integrationState.data, loading: S.state.integrationState.loading, error: S.state.integrationState.error, canEdit })
      : '';
    const loyaltyEarn = S.state.store.settings.loyaltyEarnUnitVnd || '100000';
    const loyaltyRedeem = S.state.store.settings.loyaltyRedeemValueVnd || '1000';
    const loyaltyBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Quy tắc tích điểm</h2></div><form data-form='loyalty-settings' data-version='${S.state.store.settings.version || 1}'><div class='form-grid'><div class='form-field'><label class='input-label' for='setting-loyalty-earn'>Chi tiêu tích 1 điểm (VNĐ)</label><input class='input' id='setting-loyalty-earn' name='loyaltyEarnUnitVnd' type='number' min='1000' max='100000000' step='1000' value='${S.fn.esc(loyaltyEarn)}' ${disabled}/></div><div class='form-field'><label class='input-label' for='setting-loyalty-redeem'>Giá trị 1 điểm (VNĐ)</label><input class='input' id='setting-loyalty-redeem' name='loyaltyRedeemValueVnd' type='number' min='100' max='10000000' step='100' value='${S.fn.esc(loyaltyRedeem)}' ${disabled}/></div></div>${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu tích điểm</button></div>` : ''}</form></section>`;

    const giftCardRows = (ext.giftCards || []).map(g => `<tr><td><code>${S.fn.esc(g.card_code)}</code></td><td class='text-right'>${S.fn.moneyVndText(g.initial_vnd)}</td><td class='text-right'><strong>${S.fn.moneyVndText(g.balance_vnd)}</strong></td><td>${g.status === 'active' ? `<span class='badge badge-success'>Hiệu lực</span>` : `<span class='badge badge-neutral'>${S.fn.esc(g.status)}</span>`}</td></tr>`).join('');
    const giftCardsBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Thẻ quà tặng</h2></div><form data-form='ops-gift-card'><div class='form-grid'><div class='form-field'><label class='input-label' for='gc-code'>Mã thẻ *</label><input class='input' id='gc-code' name='cardCode' required minlength='3' maxlength='40' placeholder='VIP500K' ${disabled}/></div><div class='form-field'><label class='input-label' for='gc-amount'>Mệnh giá (VNĐ) *</label><input class='input' id='gc-amount' name='initialVnd' inputmode='numeric' required value='500000' ${disabled}/></div></div>${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Phát hành thẻ</button></div>` : ''}</form><div class='table-wrap' style='margin-top:12px'><table class='data-table'><thead><tr><th>Mã thẻ</th><th class='text-right'>Mệnh giá</th><th class='text-right'>Còn lại</th><th>Trạng thái</th></tr></thead><tbody>${giftCardRows || `<tr><td colspan='4'><div class='empty-state'><strong>Chưa phát hành thẻ</strong></div></td></tr>`}</tbody></table></div></section>`;

    const currentMonth = new Date().toISOString().slice(0, 7);
    const periodRows = (ext.periodLocks || []).map(l => `<tr><td><strong>${S.fn.esc(l.period_month)}</strong></td><td>${l.locked ? `<span class='badge badge-warning'>Đã khóa</span>` : `<span class='badge badge-success'>Đang mở</span>`}</td><td>${S.fn.esc(l.reopen_reason || '—')}</td></tr>`).join('');
    const budgetRows = (ext.budgets || []).map(b => `<tr><td>${S.fn.esc(b.period_month)}</td><td><strong>${S.fn.esc(b.scope_name)}</strong></td><td class='text-right'>${S.fn.moneyVndText(b.revenue_target_vnd)}</td><td class='text-right'>${S.fn.moneyVndText(b.expense_budget_vnd)}</td></tr>`).join('');
    const financeControlBlock = `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Khóa kỳ &amp; Ngân sách</h2></div>${S.state.store.role === 'owner' ? `<form data-form='ops-period-lock'><div class='form-grid'><div class='form-field'><label class='input-label' for='fp-month'>Kỳ tháng *</label><input class='input' id='fp-month' name='periodMonth' value='${S.fn.esc(currentMonth)}' required pattern='^20\\d{2}-(0[1-9]|1[0-2])$' placeholder='2026-12'/></div><div class='form-field'><label class='input-label' for='fp-action'>Trạng thái</label><select class='input' id='fp-action' name='locked'><option value='true'>Khóa kỳ</option><option value='false'>Mở lại kỳ</option></select></div><div class='form-field full'><label class='input-label' for='fp-reason'>Lý do mở lại</label><input class='input' id='fp-reason' name='reason' maxlength='240'/></div></div><div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Áp dụng kỳ</button></div></form>` : ''}<div class='table-wrap' style='margin-top:12px'><table class='data-table'><thead><tr><th>Kỳ</th><th>Trạng thái</th><th>Ghi chú</th></tr></thead><tbody>${periodRows || `<tr><td colspan='3'><div class='empty-state'><strong>Chưa có kỳ khóa</strong></div></td></tr>`}</tbody></table></div><form data-form='ops-finance-budget' style='margin-top:14px'><div class='form-grid'><div class='form-field'><label class='input-label' for='fb-month'>Tháng ngân sách *</label><input class='input' id='fb-month' name='periodMonth' value='${S.fn.esc(currentMonth)}' required pattern='^20\\d{2}-(0[1-9]|1[0-2])$' ${disabled}/></div><div class='form-field'><label class='input-label' for='fb-scope'>Phạm vi *</label><input class='input' id='fb-scope' name='scopeName' required maxlength='60' value='Toàn cửa hàng' ${disabled}/></div><div class='form-field'><label class='input-label' for='fb-rev'>Chỉ tiêu thu (VNĐ)</label><input class='input' id='fb-rev' name='revenueTargetVnd' inputmode='numeric' required value='100000000' ${disabled}/></div><div class='form-field'><label class='input-label' for='fb-exp'>Trần chi phí (VNĐ)</label><input class='input' id='fb-exp' name='expenseBudgetVnd' inputmode='numeric' required value='30000000' ${disabled}/></div></div>${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit'>Lưu ngân sách</button></div>` : ''}</form><div class='table-wrap' style='margin-top:12px'><table class='data-table'><thead><tr><th>Tháng</th><th>Phạm vi</th><th class='text-right'>Chỉ tiêu thu</th><th class='text-right'>Trần chi phí</th></tr></thead><tbody>${budgetRows || `<tr><td colspan='4'><div class='empty-state'><strong>Chưa có ngân sách</strong></div></td></tr>`}</tbody></table></div></section>`;

    return S.fn.pageHeading('Cài đặt', '', '') +
      `<section class='settings-panel settings-group' data-label='Cửa hàng'>${storeInfoBlock}${S.fn.renderWorkflowModelCard()}${subscriptionBlock}</section>` +
      `<section class='settings-panel settings-group' data-label='Vận hành & In'>${S.fn.renderModelTogglesSection(canEdit)}${S.fn.renderPosPrefsSettings()}${receiptAndOpsBlock}${printerBlock}${hardwareProfilesBlock}</section>` +
      `<section class='settings-panel settings-group' data-label='Nhân sự'>${S.fn.renderStaffSummaryTab()}</section>` +
      `<section class='settings-panel settings-group' data-label='Thanh toán'>${subscriptionBlock}${integrationsBlock}${canEdit ? S.fn.renderEinvoiceSettingsSection(canEdit) : ''}${caps.supportsLoyalty ? loyaltyBlock : ''}${caps.supportsGiftCards ? giftCardsBlock : ''}${financeControlBlock}</section>` +
      `<section class='settings-panel settings-group' data-label='Tài khoản'>${S.fn.renderAccountSummary()}${S.fn.renderChangePasswordForm()}${S.fn.renderAccountSecurity()}${S.fn.renderSupportTicketsSection()}${S.fn.renderDeviceSettings()}</section>`;
  }

  S.fn.loadSupportTickets = async function loadSupportTickets() {
    if (!S.state.authSession || !S.state.store.id) return;
    const storeId = S.state.store.id;
    const prev = S.state.supportTicketsState?.storeId === storeId ? S.state.supportTicketsState.items : [];
    S.state.supportTicketsState = { storeId, items: prev, loading: true, error: '' };
    try {
      const res = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/support-tickets`);
      if (S.state.store.id !== storeId) return;
      S.state.supportTicketsState = { storeId, items: res.items || [], loading: false, error: '' };
    } catch (err) {
      if (S.state.store.id !== storeId) return;
      S.state.supportTicketsState = { storeId, items: [], loading: false, error: err.message || '' };
    }
    if (S.state.page === 'settings') S.fn.render();
  }

  S.fn.renderSupportTicketsSection = function renderSupportTicketsSection() {
    if (!S.state.store.id) return '';
    const st = S.state.supportTicketsState || { items: [], loading: false, error: '' };
    const statusLabels = { open: 'Mới tiếp nhận', in_progress: 'Đang xử lý', waiting_user: 'Chờ bạn phản hồi', closed: 'Đã đóng' };
    const catLabels = { technical: 'Kỹ thuật', billing: 'Thanh toán / Gói', account: 'Tài khoản', operations: 'Nghiệp vụ' };
    const listHtml = (st.items || []).map((t) => {
      const msgs = (t.messages || []).map((m) => `<div style='padding:6px 8px;border-radius:8px;background:${m.sender_type === 'admin' ? 'var(--surface-subtle)' : 'transparent'};border:1px solid var(--border);font-size:13px'><strong>${S.fn.esc(m.sender_name || (m.sender_type === 'admin' ? 'Hỗ trợ Slink' : 'Bạn'))}</strong> <small class='muted'>${S.fn.humanDate(m.created_at, true)}</small><div>${S.fn.esc(m.body)}</div></div>`).join('');
      const replyForm = t.status !== 'closed'
        ? `<form data-form='support-ticket-reply' data-id='${S.fn.esc(t.id)}' style='display:flex;gap:8px;margin-top:8px'><input class='input' name='body' maxlength='2000' required placeholder='Phản hồi thêm...'/><button class='btn btn-secondary' type='submit'>Gửi</button></form>`
        : '';
      return `<details class='work-details' style='margin-top:8px'><summary><code>${S.fn.esc(t.ticket_code)}</code> · <strong>${S.fn.esc(t.subject)}</strong> · <span class='muted'>${S.fn.esc(statusLabels[t.status] || t.status)}</span></summary><div style='display:grid;gap:6px;margin-top:8px'><small class='muted'>Danh mục: ${S.fn.esc(catLabels[t.category] || t.category)}</small>${msgs}${replyForm}</div></details>`;
    }).join('');
    return `<section class='panel settings-panel settings-card'><div class='settings-card-head'><h2>Hỗ trợ kỹ thuật &amp; CSKH (SLA ≤ 4h)</h2></div><form data-form='support-ticket-create'><div class='form-grid'><div class='form-field'><label class='input-label' for='ticket-category'>Danh mục</label><select class='input' id='ticket-category' name='category'><option value='technical'>Kỹ thuật</option><option value='billing'>Thanh toán / Gói</option><option value='account'>Tài khoản &amp; Phân quyền</option><option value='operations'>Nghiệp vụ bán hàng</option></select></div><div class='form-field'><label class='input-label' for='ticket-subject'>Tiêu đề *</label><input class='input' id='ticket-subject' name='subject' required minlength='3' maxlength='160' placeholder='Mô tả ngắn vấn đề...'/></div><div class='form-field full'><label class='input-label' for='ticket-body'>Chi tiết *</label><textarea class='input' id='ticket-body' name='body' rows='2' required maxlength='2000' placeholder='Nhập nội dung cần hỗ trợ...'></textarea></div></div><div class='modal-footer settings-form-footer'><a class='btn btn-secondary' href='/lien-he'>Kênh liên hệ &amp; SLA</a><button class='btn btn-primary' type='submit'>Gửi yêu cầu hỗ trợ</button></div></form>${listHtml ? `<div style='margin-top:12px'><strong>Yêu cầu gần đây</strong>${listHtml}</div>` : (st.loading ? `<p class='muted'>Đang tải yêu cầu hỗ trợ…</p>` : '')}</section>`;
  }

  S.fn.submitSupportTicket = async function submitSupportTicket(form) {
    const fd = new FormData(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/support-tickets`, {
        method: 'POST',
        body: { category: String(fd.get('category') || 'technical'), subject: String(fd.get('subject') || '').trim(), body: String(fd.get('body') || '').trim() },
      });
      form.reset();
      S.fn.toast('Đã gửi yêu cầu hỗ trợ', `Mã theo dõi: ${res.item?.ticket_code || ''}`);
      await S.fn.loadSupportTickets();
    } catch (err) {
      S.fn.toast('Chưa gửi được yêu cầu', err.message, 'error');
    } finally {
      if (submitBtn && submitBtn.isConnected) submitBtn.disabled = false;
    }
  }

  S.fn.submitSupportTicketReply = async function submitSupportTicketReply(form) {
    const ticketId = form.dataset.id;
    const fd = new FormData(form);
    const body = String(fd.get('body') || '').trim();
    if (!ticketId || !body) return;
    try {
      await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/support-tickets/${encodeURIComponent(ticketId)}/reply`, {
        method: 'POST',
        body: { body },
      });
      S.fn.toast('Đã gửi phản hồi');
      await S.fn.loadSupportTickets();
    } catch (err) {
      S.fn.toast('Chưa gửi được phản hồi', err.message, 'error');
    }
  }


  S.fn.renderAccountSummary = function renderAccountSummary() {
    const user = S.state.authSession.user;
    const initials = S.fn.initials ? S.fn.initials(user.displayName || user.email || 'U') : 'SL';
    const rolePill = S.fn.renderRolePill ? S.fn.renderRolePill(S.state.store.role) : `<span class='badge badge-neutral'>${S.fn.esc(S.fn.staffRoleName(S.state.store.role))}</span>`;
    return `<section class='panel settings-panel settings-card account-hero-card'>
      <div class='account-hero-main'>
        <span class='account-hero-avatar' aria-hidden='true'>${S.fn.esc(initials)}</span>
        <div class='account-hero-copy'>
          <div class='account-hero-title'><strong>${S.fn.esc(user.displayName)}</strong>${rolePill}</div>
          <span class='muted'>${S.fn.esc(user.email)}</span>
        </div>
      </div>
      <div class='settings-actions'>
        ${user.platformAdmin ? `<a class='btn btn-secondary' href='/quan-tri-noi-bo'>Quản trị Slink</a>` : ''}
        ${S.state.authSession.stores.length > 1 ? `<button class='btn btn-secondary' type='button' data-action='store-picker'>Đổi cửa hàng</button>` : ''}
        <button class='btn btn-secondary' type='button' data-action='account-logout'>Đăng xuất</button>
      </div>
    </section>`;
  }


  S.fn.renderDeviceSettings = function renderDeviceSettings() {
    const dataLinks = [
      S.state.store.id ? `<button class='btn btn-secondary' type='button' data-action='offline-records'>Chứng từ ngoại tuyến</button>` : '',
      S.fn.canExportData() && S.state.store.id ? `<button class='btn btn-secondary' type='button' data-action='open-export'>Xuất dữ liệu CSV</button>` : '',
      `<a class='btn btn-secondary' href='/yeu-cau-du-lieu${S.state.store.id ? '?store=' + encodeURIComponent(S.state.store.id) : ''}'>Yêu cầu dữ liệu cá nhân</a>`,
      S.state.store.role === 'owner' && S.state.store.id ? `<a class='btn btn-secondary' href='/mau-cai-thien-ai?store=${encodeURIComponent(S.state.store.id)}'>Mẫu cải thiện AI</a>` : '',
    ].filter(Boolean).join('');
    const legalLinks = [
      `<button class='legal-pill-link' type='button' data-action='open-legal' data-kind='terms'>Điều khoản sử dụng</button>`,
      `<button class='legal-pill-link' type='button' data-action='open-legal' data-kind='privacy'>Bảo vệ dữ liệu (Luật 91/2025)</button>`,
      `<button class='legal-pill-link' type='button' data-action='open-legal' data-kind='payment'>Thanh toán &amp; Hoàn tiền</button>`,
      `<button class='legal-pill-link' type='button' data-action='open-legal' data-kind='service'>Dịch vụ &amp; SLA</button>`,
      `<button class='legal-pill-link' type='button' data-action='open-legal' data-kind='dpa'>Thỏa thuận xử lý dữ liệu (DPA)</button>`,
    ].join('');
    const data = `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'><h2>Dữ liệu &amp; Pháp lý</h2></div>
      <div class='settings-actions'>${dataLinks}</div>
      <div class='legal-pill-row'>${legalLinks}</div>
    </section>`;
    const updates = window.SlinkAndroid ? `<section class='panel settings-panel settings-card' data-app-update-state><div class='settings-card-head'><h2>Phiên bản ứng dụng</h2></div><p data-app-version>Slink</p><p data-app-update-message></p><div class='settings-actions'><button class='btn btn-secondary' type='button' data-action='check-app-update'>Kiểm tra cập nhật</button><button class='btn btn-primary' type='button' data-action='install-app-update' hidden>Cài bản mới</button></div></section>` : '';
    return data + updates;
  }


  S.fn.renderBusinessProfileSettings = function renderBusinessProfileSettings(canEdit) {
    return `<section class='panel settings-panel'><h2>Mô hình cửa hàng</h2><form data-form='business-profile'><div class='business-profile-choices'>${S.fn.renderBusinessProfileChoices(S.state.store.businessProfile || 'retail')}</div>${canEdit ? `<div class='modal-footer' style='padding:14px 0 0;margin-top:10px'><button class='btn btn-primary' type='submit'>Áp dụng mô hình</button></div>` : ''}</form></section>`;
  }


  S.fn.renderChangePasswordForm = function renderChangePasswordForm() {
    const email = S.state.authSession?.user?.email || '';
    const emailState = S.state.passwordChangeEmailState || {};
    return `<section class='panel settings-panel'>
      <h2>Đổi mật khẩu</h2>
      <div class='settings-email-change-box'>
        <div><button class='btn btn-secondary' type='button' data-action='request-password-change-email'>Gửi email xác nhận (${S.fn.esc(email)})</button></div>
        ${emailState.message ? `<div class='auth-message ${emailState.tone === 'error' ? 'error' : ''}' role='status'>${S.fn.esc(emailState.message)}${emailState.developmentUrl ? `<br/><a href='${S.fn.esc(emailState.developmentUrl)}'>Mở liên kết xác nhận</a>` : ''}</div>` : ''}
      </div>
      <form class='auth-form account-password-form' data-form='confirm-email-password-change'>
        <div class='form-field'><label class='input-label' for='settings-reset-code'>Mã xác nhận</label><input class='input' id='settings-reset-code' name='code' required maxlength='2048' autocomplete='off' placeholder='Mã hoặc liên kết từ email'/></div>
        ${S.fn.authPasswordField('settings-new-password', 'newPassword', 'Mật khẩu mới (≥ 12 ký tự)', 'new-password')}
        ${S.fn.authPasswordField('settings-confirm-password', 'confirmPassword', 'Nhập lại mật khẩu mới', 'new-password', 'settings-new-password')}
        <div class='auth-message error' data-password-feedback role='alert' hidden></div>
        <button class='btn btn-primary auth-submit' type='submit'>Đổi mật khẩu</button>
      </form>
    </section>`;
  }


  S.fn.securityEventLabel = function securityEventLabel(type) {
    return ({
      login_succeeded: 'Đăng nhập thành công',
      login_failed: 'Đăng nhập không thành công',
      email_verified: 'Xác nhận email',
      logout: 'Đăng xuất',
      password_changed: 'Đổi mật khẩu',
      session_revoked: 'Đăng xuất phiên từ xa',
    })[type] || 'Hoạt động bảo mật';
  }


  S.fn.renderAccountSecurity = function renderAccountSecurity() {
    const sessionRows = S.state.accountSecurityState.sessions.map(function (session) {
      return `<div class='security-session-row'><span><strong>${session.current ? 'Thiết bị hiện tại' : 'Phiên đang đăng nhập'}</strong><small>Đăng nhập ${S.fn.humanDate(session.createdAt, true)} · Hết hạn ${S.fn.humanDate(session.expiresAt, true)}</small></span>${session.current ? `<span class='badge badge-success'><i class='badge-dot'></i>Đang dùng</span>` : `<button class='btn btn-secondary' data-action='revoke-session' data-id='${S.fn.esc(session.id)}'>Đăng xuất thiết bị</button>`}</div>`;
    }).join('');
    const eventRows = S.state.accountSecurityState.events.slice(0, 12).map(function (item) {
      return `<tr><td>${S.fn.humanDate(item.occurredAt, true)}</td><td>${S.fn.esc(S.fn.securityEventLabel(item.type))}</td></tr>`;
    }).join('');
    return `<section class='panel settings-panel settings-card account-security-panel'>
      <div class='settings-card-head'><h2>Bảo mật &amp; Phiên đăng nhập</h2><button class='link-button' data-action='reload-security'>Làm mới</button></div>
      ${S.state.accountSecurityState.loading ? `<div class='install-hint' role='status' aria-live='polite'>Đang tải phiên đăng nhập…</div>` : ''}
      ${S.state.accountSecurityState.error ? `<div class='auth-message error' role='alert'>${S.fn.esc(S.state.accountSecurityState.error)}</div>` : ''}
      <div class='security-session-list'>${sessionRows || `<div class='empty-state'><strong>${S.state.accountSecurityState.loading ? 'Đang tải phiên đăng nhập…' : 'Không có phiên đang hoạt động'}</strong></div>`}</div>
      <details class='slink-action-drawer' style='margin-top:12px'>
        <summary>Nhật ký bảo mật gần đây</summary>
        <div class='table-wrap' style='margin-top:10px'><table class='data-table'><thead><tr><th>Thời gian</th><th>Hoạt động</th></tr></thead><tbody>${eventRows || `<tr><td colspan='2'><div class='empty-state'><strong>${S.state.accountSecurityState.loading ? 'Đang tải lịch sử…' : 'Chưa có hoạt động bảo mật'}</strong></div></td></tr>`}</tbody></table></div>
      </details>
    </section>`;
  }

  S.fn.auditActionLabel = function auditActionLabel(action) {
    const labels = {
      'sale.created': 'Tạo đơn bán', 'sale.voided': 'Hủy đơn chưa thanh toán', 'order.payment_recorded': 'Ghi nhận thanh toán',
      'return.created': 'Trả hàng / hoàn tiền', 'purchase.received': 'Nhận hàng nhập kho', 'inventory.adjusted': 'Điều chỉnh tồn kho',
      'purchase_order.created': 'Tạo đơn đặt hàng', 'purchase_order.updated': 'Sửa đơn đặt hàng', 'purchase_order.placed': 'Xác nhận đã gửi đơn',
      'purchase_order.cancelled': 'Hủy đơn đặt hàng', 'purchase_order.receipt_recorded': 'Nhận một chuyến hàng',
      'product.created': 'Tạo sản phẩm', 'product.updated': 'Cập nhật sản phẩm', 'products.imported': 'Nhập danh mục CSV',
      'product.bulk_updated': 'Cập nhật danh mục hàng loạt', 'product.archived': 'Ngừng kinh doanh sản phẩm',
      'customer.created': 'Tạo khách hàng', 'customer.updated': 'Cập nhật khách hàng', 'customer.archived': 'Lưu trữ khách hàng',
      'customer.opening_balance_recorded': 'Ghi nhận công nợ đầu kỳ', 'customer.payment_recorded': 'Thu công nợ khách hàng', 'supplier.created': 'Tạo nhà cung cấp',
      'cash_session.opened': 'Mở ca tiền mặt', 'cash_session.closed': 'Chốt ca tiền mặt', 'cash_movement.created': 'Ghi thu chi',
      'supplier.opening_balance_recorded': 'Ghi nhận phải trả đầu kỳ', 'supplier.payment_recorded': 'Thanh toán nhà cung cấp',
      'channel.profile_created': 'Khai báo gian hàng bán', 'channel.profile_updated': 'Cập nhật tên gian hàng', 'channel.profile_archived': 'Lưu trữ gian hàng',
      'channel.mapping_created': 'Tạo ánh xạ SKU thủ công', 'channel.mapping_updated': 'Cập nhật ánh xạ SKU', 'channel.mapping_archived': 'Lưu trữ ánh xạ SKU',
      'order.note_added': 'Thêm ghi chú nội bộ', 'order.tag_added': 'Gắn nhãn đơn hàng', 'order.tag_removed': 'Gỡ nhãn đơn hàng',
      'staff.invited': 'Mời nhân viên', 'staff.joined': 'Nhân viên tham gia', 'staff.access_changed': 'Thay đổi quyền nhân viên',
      'staff.invitation_resent': 'Gửi lại lời mời', 'staff.invitation_revoked': 'Thu hồi lời mời', 'store.settings_updated': 'Cập nhật cài đặt cửa hàng',
      'data.exported': 'Xuất dữ liệu cửa hàng'
    };
    return labels[action] || String(action || '').replace(/\./g, ' · ');
  }


  S.fn.renderAudit = function renderAudit() {
    if (!S.fn.canAccessRoute('audit')) return `<section class='panel locked-page'><h2>Không có quyền xem nhật ký</h2><p>Khu vực này chỉ dành cho chủ cửa hàng và quản lý.</p></section>`;
    const entityLabels = { order: 'Đơn hàng', product: 'Sản phẩm', customer: 'Khách hàng', supplier: 'Nhà cung cấp', store: 'Cửa hàng', cash_session: 'Ca tiền mặt', cash_movement: 'Phiếu thu/chi', purchase_order: 'Đơn nhập', membership: 'Nhân viên' };
    const rows = S.state.auditState.events.map(function (item) {
      const entity = entityLabels[item.entityType] || 'Bản ghi';
      return `<tr><td>${S.fn.humanDate(item.occurredAt, true)}</td><td>${S.fn.esc(item.actor.name)}</td><td><strong>${S.fn.esc(S.fn.auditActionLabel(item.action))}</strong></td><td>${S.fn.esc(entity)}</td><td>${S.fn.esc(item.reason || '—')}</td></tr>`;
    }).join('');
    return S.fn.pageHeading('Nhật ký hoạt động', '', `<button class='btn btn-secondary' data-action='reload-audit'>Tải lại</button>`) +
      `<section class='panel'><form id='audit-filter-form' data-form='audit-filter' class='audit-filter-form'><div class='form-field'><label class='input-label' for='audit-from'>Từ ngày</label><input class='input' id='audit-from' name='from' type='date' value='${S.fn.esc(S.state.auditState.filters.from)}'/></div><div class='form-field'><label class='input-label' for='audit-to'>Đến ngày</label><input class='input' id='audit-to' name='to' type='date' value='${S.fn.esc(S.state.auditState.filters.to)}'/></div><div class='form-field audit-search-field'><label class='input-label' for='audit-q'>Tìm thao tác, nhân viên, mã bản ghi hoặc lý do</label><input class='input' id='audit-q' name='q' type='search' maxlength='100' value='${S.fn.esc(S.state.auditState.filters.q)}' placeholder='Ví dụ: nhập hàng, Nguyễn…'/></div><button class='btn btn-primary audit-filter-button' type='submit'>Lọc nhật ký</button></form>${S.state.auditState.loading ? `<div class='install-hint' role='status' aria-live='polite'>Đang tải nhật ký hoạt động…</div>` : ''}${S.state.auditState.error ? `<div class='auth-message error' role='alert'>${S.fn.esc(S.state.auditState.error)}</div>` : ''}<div class='table-wrap'><table class='data-table'><thead><tr><th>Thời gian</th><th>Người thực hiện</th><th>Thao tác</th><th>Bản ghi</th><th>Lý do</th></tr></thead><tbody>${rows || `<tr><td colspan='5'><div class='empty-state'><strong>${S.state.auditState.loading ? 'Đang tải…' : S.state.auditState.error ? 'Chưa tải được nhật ký' : 'Chưa có thao tác nào'}</strong></div></td></tr>`}</tbody></table></div><div class='pagination'><span>${S.state.auditState.total ? `Hiển thị ${S.state.auditState.offset + 1}–${S.state.auditState.offset + S.state.auditState.events.length} trên ${S.fn.number(S.state.auditState.total)} mục` : `${S.fn.number(S.state.auditState.total)} mục`}</span><span class='pagination-actions'>${S.state.auditState.offset > 0 ? `<button class='page-button' data-action='audit-page' data-offset='${Math.max(0, S.state.auditState.offset - S.state.auditState.limit)}' aria-label='Trang trước'>‹</button>` : ''}<span class='page-button current'>${Math.floor(S.state.auditState.offset / S.state.auditState.limit) + 1}</span>${S.state.auditState.nextOffset !== null ? `<button class='page-button' data-action='audit-page' data-offset='${S.state.auditState.nextOffset}' aria-label='Trang sau'>›</button>` : ''}</span></div></section>`;
  }


  S.fn.selectSettingsArea = function selectSettingsArea(index) {
    const sections = Array.from(S.dom.root.querySelectorAll('.settings-panel'));
    S.state.activeSettingsArea = index >= 0 && index < sections.length ? index : 0;
    sections.forEach(function (section, i) { section.hidden = i !== S.state.activeSettingsArea; });
    S.dom.root.querySelectorAll('[data-action="settings-area"]').forEach(function (button, i) { button.setAttribute('aria-selected', String(i === S.state.activeSettingsArea)); button.tabIndex = i === S.state.activeSettingsArea ? 0 : -1; });
    S.fn.syncTabGliders?.(S.dom.root);
  }


  S.fn.saveSettings = async function saveSettings(form) {
    const data = new FormData(form);
    const cur = S.state.store.settings || {};
    const hasOpsToggles = form.dataset.hasOpsToggles === 'true';
    const submitButton = form.querySelector('[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    try {
      const body = {
        name: String(data.has('storeName') ? data.get('storeName') : (cur.storeName || '')).trim(),
        phone: String(data.has('phone') ? data.get('phone') : (cur.phone || '')).trim(),
        address: String(data.has('address') ? data.get('address') : (cur.address || '')).trim(),
        receiptFooter: String(data.has('receiptFooter') ? data.get('receiptFooter') : (cur.receiptFooter || '')).trim(),
        businessScale: String(data.has('businessScale') ? data.get('businessScale') : (cur.businessScale || '')).trim(),
        taxCode: String(data.has('taxCode') ? data.get('taxCode') : (cur.taxCode || '')).trim(),
        version: Number(form.dataset.version || cur.version || 1),
      };
      if (hasOpsToggles) {
        if (form.elements.protectCostMargin) body.protectCostMargin = data.get('protectCostMargin') === 'on';
        if (form.elements.autoGenerateBarcode) body.autoGenerateBarcode = data.get('autoGenerateBarcode') === 'on';
        if (form.elements.allowDuplicateBarcodes) body.allowDuplicateBarcodes = data.get('allowDuplicateBarcodes') === 'on';
      }
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/settings`, {
        method: 'PUT',
        body,
      });
      const settings = result.settings;
      delete form.dataset.dirty;
      S.fn.applyStoreProfile(settings);
      S.fn.emitSyncDomains(['settings', 'dashboard'], { source: 'store-settings' });
      S.fn.render();
      S.fn.toast('Đã lưu cài đặt cửa hàng');
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else if (error.code === 'version_conflict') {
        try {
          const latest = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/settings`);
          S.fn.applyStoreProfile(latest.settings);
          S.fn.render();
          S.fn.toast('Cài đặt đã được cập nhật ở thiết bị khác', 'Đã tải phiên bản mới. Kiểm tra lại trước khi lưu.', 'error');
        } catch (reloadError) { S.fn.toast('Chưa lưu được cài đặt', reloadError.message, 'error'); }
      } else S.fn.toast('Chưa lưu được cài đặt', error.message, 'error');
      if (submitButton) submitButton.disabled = false;
    }
  }


  S.fn.saveLoyaltySettings = async function saveLoyaltySettings(form) {
    const data = new FormData(form);
    const cur = S.state.store.settings || {};
    const submitButton = form.querySelector('[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/settings`, {
        method: 'PUT',
        body: {
          name: cur.storeName,
          phone: cur.phone || '',
          address: cur.address || '',
          receiptFooter: cur.receiptFooter || '',
          businessScale: cur.businessScale || '',
          taxCode: cur.taxCode || '',
          loyaltyEarnUnitVnd: String(data.get('loyaltyEarnUnitVnd') || cur.loyaltyEarnUnitVnd || '100000').trim(),
          loyaltyRedeemValueVnd: String(data.get('loyaltyRedeemValueVnd') || cur.loyaltyRedeemValueVnd || '1000').trim(),
          protectCostMargin: form.elements.protectCostMargin ? data.get('protectCostMargin') === 'on' : cur.protectCostMargin !== false,
          autoGenerateBarcode: form.elements.autoGenerateBarcode ? data.get('autoGenerateBarcode') === 'on' : cur.autoGenerateBarcode === true,
          allowDuplicateBarcodes: form.elements.allowDuplicateBarcodes ? data.get('allowDuplicateBarcodes') === 'on' : cur.allowDuplicateBarcodes === true,
          version: Number(form.dataset.version || cur.version || 1),
        },
      });
      delete form.dataset.dirty;
      S.fn.applyStoreProfile(result.settings);
      S.fn.emitSyncDomains(['settings', 'dashboard'], { source: 'store-settings' });
      S.fn.render();
      S.fn.toast('Đã lưu cấu hình tích điểm');
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else S.fn.toast('Chưa lưu được cấu hình tích điểm', error.message, 'error');
      if (submitButton?.isConnected) submitButton.disabled = false;
    }
  }


  S.fn.saveBusinessProfile = async function saveBusinessProfile(profile, form) {
    const feedback = form ? form.querySelector('[data-profile-error]') : S.dom.modal.querySelector('[data-profile-error]');
    if (!S.state.businessProfileOptions.some(function (item) { return item.value === profile; })) {
      if (feedback) { feedback.hidden = false; feedback.textContent = 'Hãy chọn một cách sử dụng cửa hàng.'; }
      return;
    }
    const submitButton = form?.querySelector('[type="submit"]') || S.dom.modal.querySelector('button[form="business-profile-onboarding"]');
    const generation = S.state.modalGeneration;
    const session = S.state.authSession;
    const storeId = S.state.store.id;
    const wasModalForm = Boolean(form?.closest('#modal'));
    const selectedFocus = form?.dataset.taskFocusEdited === 'true' ? String(new FormData(form).get('taskFocusRoute') || '') : '';
    if (submitButton) submitButton.disabled = true;
    try {
      const result = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(S.state.store.id)}/business-profile`, {
        method: 'PUT', body: { businessProfile: profile },
      });
      if (S.state.authSession !== session || S.state.store.id !== storeId) return;
      S.state.store.businessProfile = result.businessProfile;
      S.state.store.onboardingCompletedAt = result.onboardingCompletedAt;
      S.fn.emitSyncDomains(['settings'], { source: 'business-profile' });
      S.state.authSession.stores = S.state.authSession.stores.map(function (item) {
        return item.id === S.state.store.id ? Object.assign({}, item, { business_profile: result.businessProfile, onboarding_completed_at: result.onboardingCompletedAt }) : item;
      });
      if (S.state.offlineDisk) {
        try {
          const userId = S.state.authSession.user.id, saved = await S.state.offlineDisk.getMeta('session|' + userId);
          if (saved && await S.state.offlineDisk.getMeta('active-user') === userId) await S.state.offlineDisk.putMeta('session|' + userId, { ...saved, stores: S.state.authSession.stores });
        } catch (error) { S.state.offlineState.storageIssue = error.message; S.fn.updateOfflineStatus(); }
      }
      if (S.state.authSession !== session || S.state.store.id !== storeId) return;
      if (selectedFocus) {
        if (!S.fn.saveTaskFocusRoute(selectedFocus)) S.fn.saveTaskFocusRoute(S.fn.defaultTaskFocusRoute());
      } else if (S.state.taskFocusRoute && !S.fn.taskFocusOptions().some(function (option) { return option.route === S.state.taskFocusRoute; })) {
        S.fn.saveTaskFocusRoute(S.fn.defaultTaskFocusRoute());
      }
      if (S.state.modalGeneration !== generation || (wasModalForm && S.dom.modal.hidden)) {
        S.fn.renderShell();
        S.fn.toast('Đã lưu cách sắp xếp cửa hàng', S.fn.businessProfileLabel(profile));
        return;
      }
      if (wasModalForm) S.fn.closeModal();
      if (S.state.page === 'settings') S.fn.render();
      else if (!selectedFocus && profile === 'online' && S.fn.canAccessRoute('channels')) { S.state.channelState.view = 'orders'; S.fn.routeTo('channels'); }
      else {
        S.fn.renderShell();
        if (S.state.taskFocusRoute && S.state.taskFocusRoute !== S.state.page) S.fn.routeTo(S.state.taskFocusRoute);
      }
      S.fn.toast('Đã lưu cách sắp xếp cửa hàng', S.fn.businessProfileLabel(profile));
      S.fn.scheduleInitialGuidedTour();
    } catch (error) {
      if (error.status === 401) S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else if (feedback) { feedback.hidden = false; feedback.textContent = error.message; }
      else S.fn.toast('Chưa lưu được lựa chọn', error.message, 'error');
      if (submitButton && submitButton.isConnected) submitButton.disabled = false;
    }
  }


  S.fn.requestPasswordChangeEmail = async function requestPasswordChangeEmail(button) {
    if (button) button.disabled = true;
    try {
      const result = await S.fn.apiRequest('/api/auth/change-password/request', { method: 'POST', body: {} });
      S.state.passwordChangeEmailState = {
        tone: 'success',
        message: result.message || 'Đã gửi email xác nhận đổi mật khẩu. Hãy kiểm tra hộp thư và dán mã vào ô bên dưới.',
        developmentUrl: result.developmentResetUrl || '',
      };
      S.fn.render();
      document.getElementById('settings-reset-code')?.focus();
      S.fn.toast('Đã gửi email xác nhận', result.email || '');
    } catch (error) {
      if (error.status === 401 && error.code === 'unauthorized') S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else {
        S.state.passwordChangeEmailState = { tone: 'error', message: error.message || 'Chưa gửi được email xác nhận.' };
        S.fn.render();
      }
    } finally {
      if (button && button.isConnected) button.disabled = false;
    }
  }


  S.fn.confirmEmailPasswordChange = async function confirmEmailPasswordChange(form) {
    if (!S.fn.updatePasswordConfirmation(form)) {
      const confirmation = form.querySelector('[data-password-confirm-for]');
      if (confirmation) confirmation.reportValidity();
      return;
    }
    const data = new FormData(form);
    const submitButton = form.querySelector('[type="submit"]');
    const feedback = form.querySelector('[data-password-feedback]');
    const rawCode = String(data.get('code') || '').trim();
    const newPassword = String(data.get('newPassword') || '');
    if (submitButton) submitButton.disabled = true;
    if (feedback) feedback.hidden = true;
    try {
      const email = S.state.authSession?.user?.email || '';
      const cfg = S.state.firebaseConfig?.enabled
        ? S.state.firebaseConfig
        : (window.SlinkFirebaseAuth ? await window.SlinkFirebaseAuth.loadConfig() : { enabled: false });
      S.state.firebaseConfig = cfg;
      let result;
      if (cfg?.enabled && window.SlinkFirebaseAuth) {
        await window.SlinkFirebaseAuth.confirmPasswordResetWithCode(rawCode, newPassword, { config: cfg });
        const signed = await window.SlinkFirebaseAuth.signInWithEmailPassword(email, newPassword, { config: cfg });
        result = await S.fn.apiRequest('/api/auth/change-password/confirm', {
          method: 'POST',
          body: { idToken: signed.idToken },
        });
      } else {
        const match = rawCode.match(/[?&#]reset=([^&#]+)/i);
        const token = match ? decodeURIComponent(match[1]) : rawCode;
        result = await S.fn.apiRequest('/api/auth/password-reset/complete', {
          method: 'POST',
          body: { token, password: newPassword },
        });
      }
      form.reset();
      S.state.passwordChangeEmailState = null;
      await S.fn.loadAccountSecurity();
      S.fn.toast(result.message || 'Đã đổi mật khẩu', 'Mật khẩu mới đã có hiệu lực.');
    } catch (error) {
      if (error.status === 401 && error.code === 'unauthorized') S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else if (feedback) { feedback.hidden = false; feedback.textContent = error.message; }
      else S.fn.toast('Chưa đổi được mật khẩu', error.message, 'error');
    } finally {
      if (submitButton && submitButton.isConnected) submitButton.disabled = false;
    }
  }


  S.fn.saveAccountPassword = async function saveAccountPassword(form) {
    if (!S.fn.updatePasswordConfirmation(form)) {
      const confirmation = form.querySelector('[data-password-confirm-for]');
      if (confirmation) confirmation.reportValidity();
      return;
    }
    const data = new FormData(form);
    const submitButton = form.querySelector('[type="submit"]');
    const feedback = form.querySelector('[data-password-feedback]');
    if (submitButton) submitButton.disabled = true;
    if (feedback) feedback.hidden = true;
    try {
      const result = await S.fn.apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: String(data.get('currentPassword') || ''),
          newPassword: String(data.get('newPassword') || ''),
        },
      });
      form.reset();
      form.querySelectorAll('[data-action="toggle-password"]').forEach(function (button) {
        const input = document.getElementById(button.dataset.target);
        if (input) input.type = 'password';
        button.setAttribute('aria-label', 'Hiện mật khẩu');
        button.setAttribute('aria-pressed', 'false');
        button.title = 'Hiện mật khẩu';
        button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/></svg>';
      });
      await S.fn.loadAccountSecurity();
      S.fn.toast(result.message, 'Mật khẩu mới đã có hiệu lực.');
    } catch (error) {
      if (error.status === 401 && error.code === 'unauthorized') S.fn.showSignedOut('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.', 'error');
      else if (feedback) { feedback.hidden = false; feedback.textContent = error.message; }
      else S.fn.toast('Chưa đổi được mật khẩu', error.message, 'error');
    } finally {
      if (submitButton && submitButton.isConnected) submitButton.disabled = false;
    }
  }

  document.addEventListener('submit', async function (event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const type = form.dataset.form;
    if (!['workflow-profile', 'ops-hardware-profile', 'ops-gift-card', 'ops-period-lock', 'ops-finance-budget'].includes(type)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const storeId = S.state.store.id;
    if (!storeId) return;
    const fd = new FormData(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      if (type === 'workflow-profile') {
        const wf = S.state.store.workspaceWorkflow || { model: 'general', version: 1, features: {} };
        const features = { ...(wf.features || {}) };
        form.querySelectorAll('input[type="checkbox"][name^="feat:"]').forEach(el => {
          features[el.name.slice(5)] = Boolean(el.checked);
        });
        if (wf.model === 'hotel') features.pos = Boolean(features.dining);
        const res = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/workflow-profile`, {
          method: 'PUT',
          body: {
            model: wf.model || 'general',
            dining: Boolean(features.dining),
            lodging: Boolean(wf.lodging || wf.model === 'hotel'),
            version: Number(form.dataset.version || wf.version || 1),
            features,
          },
        });
        if (res?.profile) S.fn.applyWorkflowProfile?.(res.profile);
        delete form.dataset.dirty;
        S.fn.emitSyncDomains(['settings'], { source: 'workflow-profile' });
        S.fn.render();
        S.fn.toast('Đã lưu tùy chọn mô hình');
        return;
      }
      if (type === 'ops-hardware-profile') {
        await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/ops/hardware/profiles`, {
          method: 'POST',
          body: {
            stationName: String(fd.get('stationName') || '').trim(),
            printerType: String(fd.get('printerType') || 'escpos_80mm'),
            printerTarget: String(fd.get('printerTarget') || 'USB001').trim(),
            scannerMode: String(fd.get('scannerMode') || 'hid_keyboard'),
            openDrawerOnCash: fd.get('openDrawerOnCash') === 'on',
          },
        });
        form.reset();
        S.fn.toast('Đã lưu hồ sơ máy in & quầy');
      } else if (type === 'ops-gift-card') {
        await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/ops/gift-cards`, {
          method: 'POST',
          body: {
            cardCode: String(fd.get('cardCode') || '').trim(),
            initialVnd: S.fn.moneyInputRaw ? S.fn.moneyInputRaw(String(fd.get('initialVnd') || '0')) : String(fd.get('initialVnd') || '0').replace(/\D/g, ''),
          },
        });
        form.reset();
        S.fn.toast('Đã phát hành thẻ quà tặng');
      } else if (type === 'ops-period-lock') {
        const locked = String(fd.get('locked') || 'true') === 'true';
        await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/ops/finance/periods/lock`, {
          method: 'POST',
          body: {
            periodMonth: String(fd.get('periodMonth') || '').trim(),
            locked,
            reason: String(fd.get('reason') || '').trim(),
          },
        });
        S.fn.toast(locked ? 'Đã khóa kỳ kế toán' : 'Đã mở lại kỳ kế toán');
      } else if (type === 'ops-finance-budget') {
        const raw = (v) => S.fn.moneyInputRaw ? S.fn.moneyInputRaw(String(v || '0')) : String(v || '0').replace(/\D/g, '');
        await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/ops/finance/budgets`, {
          method: 'POST',
          body: {
            periodMonth: String(fd.get('periodMonth') || '').trim(),
            scopeName: String(fd.get('scopeName') || '').trim(),
            revenueTargetVnd: raw(fd.get('revenueTargetVnd')),
            expenseBudgetVnd: raw(fd.get('expenseBudgetVnd')),
          },
        });
        S.fn.toast('Đã lưu ngân sách tháng');
      }
      delete form.dataset.dirty;
      await S.fn.loadExtendedSettingsData();
    } catch (error) {
      S.fn.toast('Chưa lưu được cấu hình', error.message, 'error');
    } finally {
      if (submitBtn && submitBtn.isConnected) submitBtn.disabled = false;
    }
  }, true);

})(window.Slink = window.Slink || { dom: {}, c: {}, state: {}, fn: {}, charts: {} });
