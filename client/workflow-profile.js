(function (S) {
  'use strict';

  const e = v => S.fn.esc(String(v ?? ''));

  const MODEL_CATALOG = [
    {
      id: 'cafe',
      name: 'Quán cà phê / Đồ uống',
      tagline: 'Quầy · Bar · Định lượng',
      tone: 'tone-cafe',
      icon: 'coffee',
      defaultRoute: 'dining',
      defaults: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
      toggles: [
        { key: 'qrOrdering', title: 'Gọi món qua mã QR tại bàn' },
        { key: 'recipes', title: 'Định lượng nguyên liệu (Công thức)' },
        { key: 'promotions', title: 'Khuyến mãi & Combo' },
        { key: 'multiWarehouse', title: 'Nhiều chi nhánh / Điều chuyển kho' },
        { key: 'channels', title: 'Kênh bán Online' },
      ],
    },
    {
      id: 'restaurant',
      name: 'Nhà hàng phục vụ bàn',
      tagline: 'Sơ đồ bàn · Bếp · Đặt bàn',
      tone: 'tone-restaurant',
      icon: 'utensils',
      defaultRoute: 'dining',
      defaults: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
      toggles: [
        { key: 'qrOrdering', title: 'Thực đơn QR tại bàn' },
        { key: 'recipes', title: 'Định mức nguyên liệu bếp' },
        { key: 'promotions', title: 'Khuyến mãi & Giảm giá hóa đơn' },
        { key: 'multiWarehouse', title: 'Nhiều bếp / Chi nhánh' },
        { key: 'channels', title: 'Kênh bán Online' },
      ],
    },
    {
      id: 'hotel',
      name: 'Khách sạn / Lưu trú',
      tagline: 'Phòng · Buồng · Chốt ngày',
      tone: 'tone-hotel',
      icon: 'bed',
      defaultRoute: 'lodging',
      defaults: { pos: false, dining: false, lodging: true, wholesale: false, inventory: false, multiWarehouse: false, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: true, housekeeping: true, holds: false, qrOrdering: false },
      toggles: [
        { key: 'hourlyRates', title: 'Tính giá phòng theo giờ / nghỉ ngắn' },
        { key: 'housekeeping', title: 'Điều phối buồng phòng' },
        { key: 'dining', title: 'Nhà hàng / Quầy bar nội bộ' },
      ],
    },
    {
      id: 'fashion',
      name: 'Shop quần áo / Thời trang',
      tagline: 'POS · Size/Màu · Đổi trả',
      tone: 'tone-fashion',
      icon: 'shirt',
      defaultRoute: 'pos',
      defaults: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: true, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: true, qrOrdering: false },
      toggles: [
        { key: 'holds', title: 'Đặt cọc giữ hàng & Sửa đồ' },
        { key: 'promotions', title: 'Khuyến mãi & Mã giảm giá' },
        { key: 'channels', title: 'Kênh bán Online' },
        { key: 'multiWarehouse', title: 'Nhiều chi nhánh / Điều chuyển kho' },
      ],
    },
    {
      id: 'wholesale',
      name: 'Đại lý / Bán sỉ',
      tagline: 'Đơn sỉ · Báo giá · Công nợ',
      tone: 'tone-wholesale',
      icon: 'boxes',
      defaultRoute: 'wholesale',
      defaults: { pos: false, dining: false, lodging: false, wholesale: true, inventory: true, multiWarehouse: true, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'pos', title: 'Quầy bán lẻ trực tiếp (POS)' },
        { key: 'promotions', title: 'Chính sách chiết khấu & Khuyến mãi' },
        { key: 'multiWarehouse', title: 'Nhiều kho / Điều chuyển kho' },
      ],
    },
  ];

  const LEGACY_MODELS = [
    {
      id: 'warehouse',
      name: 'Kho tổng / Hậu cần',
      icon: 'layers',
      defaultRoute: 'inventory',
      defaults: { pos: false, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'pos', title: 'Mở quầy xuất bán tại kho (POS)' },
      ],
    },
    {
      id: 'general',
      name: 'Bán lẻ / Tạp hóa',
      icon: 'shop',
      defaultRoute: 'dashboard',
      defaults: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'promotions', title: 'Chương trình Khuyến mãi' },
        { key: 'channels', title: 'Kênh bán Online' },
        { key: 'multiWarehouse', title: 'Quản lý nhiều kho / Chuyển kho' },
      ],
    },
  ];

  const A1_MODEL_MAP = Object.fromEntries(MODEL_CATALOG.map(m => [m.id, m]));
  const MODEL_MAP = Object.fromEntries([...MODEL_CATALOG, ...LEGACY_MODELS].map(m => [m.id, m]));

  S.state.workflowModelCatalog = MODEL_CATALOG;

  S.fn.getWorkflowModelMeta = function getWorkflowModelMeta(modelId) {
    return MODEL_MAP[modelId] || MODEL_MAP.general;
  };

  S.fn.applyWorkflowProfile = function applyWorkflowProfile(profile) {
    const rawModel = profile?.workflow_model;
    const model = Object.hasOwn(MODEL_MAP, rawModel) ? rawModel : 'general';
    const meta = MODEL_MAP[model];
    const storedFeatures = (profile?.workflow_features && typeof profile.workflow_features === 'object') ? profile.workflow_features : {};
    const features = { ...meta.defaults, ...storedFeatures };
    if (profile?.workflow_dining === true) features.dining = true;
    if (profile?.workflow_lodging === true) features.lodging = true;
    S.state.store.workspaceWorkflow = {
      model,
      dining: profile?.workflow_dining === true || Boolean(features.dining && ['cafe', 'restaurant', 'hotel'].includes(model)),
      lodging: profile?.workflow_lodging === true || model === 'hotel',
      version: Number(profile?.workflow_version) || 1,
      locked: Boolean(profile?.workflow_locked),
      lockedAt: profile?.workflow_locked_at || null,
      features,
    };
  };

  S.fn.modelAllowedRoutes = function modelAllowedRoutes(wfInput) {
    const wf = wfInput || S.state.store.workspaceWorkflow || { model: 'general', dining: false, lodging: false, locked: false, features: {} };
    const model = wf.model || 'general';
    const f = wf.features || {};
    const routes = new Set(['dashboard', 'settings', 'staff', 'audit', 'finance', 'reports', 'workspace']);

    if (!wf.locked && model === 'general' && !wf.dining && !wf.lodging) {
      ['pos', 'products', 'orders', 'inventory', 'inventory-count', 'inventory-transfer', 'inventory-receive', 'promotions', 'customers', 'suppliers', 'channels'].forEach(r => routes.add(r));
      return routes;
    }

    if (model === 'cafe') {
      routes.add('dining'); routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers'); routes.add('suppliers');
      if (f.promotions !== false) routes.add('promotions');
      if (f.multiWarehouse) routes.add('inventory-transfer');
      if (f.channels) routes.add('channels');
    } else if (model === 'restaurant') {
      routes.add('dining'); routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('suppliers'); routes.add('customers');
      if (f.promotions !== false) routes.add('promotions');
      if (f.multiWarehouse) routes.add('inventory-transfer');
      if (f.channels) routes.add('channels');
    } else if (model === 'hotel') {
      routes.add('lodging'); routes.add('customers');
      if (wf.dining || f.dining) {
        routes.add('dining'); routes.add('pos'); routes.add('products'); routes.add('orders');
        routes.add('inventory'); routes.add('inventory-receive');
      }
    } else if (model === 'fashion') {
      routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers'); routes.add('suppliers');
      if (f.multiWarehouse !== false) routes.add('inventory-transfer');
      if (f.promotions !== false) routes.add('promotions');
      if (f.channels) routes.add('channels');
    } else if (model === 'wholesale') {
      routes.add('wholesale'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers'); routes.add('suppliers');
      if (f.multiWarehouse !== false) routes.add('inventory-transfer');
      if (f.pos) routes.add('pos');
      if (f.promotions) routes.add('promotions');
    } else if (model === 'warehouse') {
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('inventory-transfer'); routes.add('products'); routes.add('suppliers');
      if (f.pos) { routes.add('pos'); routes.add('orders'); routes.add('customers'); }
    } else {
      routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers'); routes.add('suppliers');
      if (f.multiWarehouse !== false) routes.add('inventory-transfer');
      if (f.promotions !== false) routes.add('promotions');
      if (f.channels) routes.add('channels');
    }
    return routes;
  };

  S.fn.modelNavItems = function modelNavItems(wfInput) {
    const wf = wfInput || S.state.store.workspaceWorkflow || { model: 'general', dining: false, lodging: false, locked: false, features: {} };
    const model = wf.model || 'general';
    if (model === 'cafe') {
      return [
        { route: 'dining', subtab: '', label: 'Quầy', icon: 'coffee' },
        { route: 'dining', subtab: 'kds', label: 'Bar', icon: 'clock' },
        { route: 'products', label: 'Thực đơn', icon: 'box' },
        { route: 'inventory', label: 'Nguyên liệu', icon: 'layers' },
        { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    if (model === 'restaurant') {
      return [
        { route: 'dining', subtab: '', label: 'Sơ đồ bàn', icon: 'utensils' },
        { route: 'dining', subtab: 'kds', label: 'Bếp / Bar', icon: 'clock' },
        { route: 'dining', subtab: 'reservations', label: 'Đặt bàn', icon: 'calendar' },
        { route: 'products', label: 'Thực đơn', icon: 'box' },
        { route: 'inventory', label: 'Nguyên liệu', icon: 'layers' },
        { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    if (model === 'hotel') {
      return [
        { route: 'lodging', subtab: '', label: 'Phòng', icon: 'bed' },
        { route: 'lodging', subtab: 'reservations', label: 'Đặt phòng', icon: 'calendar' },
        { route: 'lodging', subtab: 'housekeeping', label: 'Buồng phòng', icon: 'check' },
        { route: 'customers', label: 'Lưu trú', icon: 'users' },
        { route: 'lodging', subtab: 'audit', label: 'Chốt ngày', icon: 'receipt' },
        { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    if (model === 'fashion') {
      return [
        { route: 'pos', label: 'Bán hàng', icon: 'cart' },
        { route: 'orders', label: 'Đổi trả', icon: 'receipt' },
        { route: 'products', label: 'Sản phẩm', icon: 'shirt' },
        { route: 'inventory', label: 'Kho', icon: 'layers' },
        { route: 'customers', label: 'Khách hàng', icon: 'users' },
        { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    if (model === 'wholesale') {
      return [
        { route: 'wholesale', subtab: '', label: 'Đơn sỉ', icon: 'boxes' },
        { route: 'wholesale', subtab: 'quotes', label: 'Báo giá', icon: 'receipt' },
        { route: 'wholesale', subtab: 'fulfillment', label: 'Giao hàng', icon: 'truck' },
        { route: 'customers', label: 'Đại lý', icon: 'users' },
        { route: 'finance', label: 'Công nợ', icon: 'wallet' },
        { route: 'inventory', label: 'Kho', icon: 'layers' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    if (model === 'warehouse') {
      return [
        { route: 'inventory', label: 'Kho', icon: 'layers' },
        { route: 'inventory-receive', label: 'Nhập hàng', icon: 'download' },
        { route: 'inventory-count', label: 'Kiểm kê', icon: 'check' },
        { route: 'inventory-transfer', label: 'Điều chuyển', icon: 'truck' },
        { route: 'products', label: 'Sản phẩm', icon: 'box' },
        { route: 'suppliers', label: 'Nhà cung cấp', icon: 'shop' },
        { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
        { route: 'settings', label: 'Cài đặt', icon: 'settings' },
      ];
    }
    return [
      { route: 'dashboard', label: 'Tổng quan', icon: 'home' },
      { route: 'pos', label: 'Bán hàng', icon: 'cart' },
      { route: 'products', label: 'Sản phẩm', icon: 'box' },
      { route: 'orders', label: 'Đơn hàng', icon: 'receipt' },
      { route: 'inventory', label: 'Kho', icon: 'layers' },
      { route: 'customers', label: 'Khách hàng', icon: 'users' },
      { route: 'finance', label: 'Sổ quỹ', icon: 'wallet' },
      { route: 'settings', label: 'Cài đặt', icon: 'settings' },
    ];
  };

  S.fn.isModelRouteAllowed = function isModelRouteAllowed(routeId) {
    if (!routeId || ['settings', 'workspace', 'affiliate'].includes(routeId)) return true;
    const mapped = routeId === 'order-detail' ? 'orders' : routeId === 'product-detail' ? 'products' : routeId;
    return S.fn.modelAllowedRoutes().has(mapped);
  };

  S.fn.modelDefaultRoute = function modelDefaultRoute(wfInput) {
    const wf = wfInput || S.state.store.workspaceWorkflow || {};
    const meta = MODEL_MAP[wf.model] || MODEL_MAP.general;
    const candidate = wf.model === 'cafe' && !wf.dining ? 'pos' : meta.defaultRoute;
    if (S.fn.canAccessRoute(candidate)) return candidate;
    if (S.fn.canAccessRoute('dashboard')) return 'dashboard';
    return 'settings';
  };

  S.fn.needsMandatoryOnboarding = function needsMandatoryOnboarding() {
    if (!S.state.authSession || !S.state.store?.id) return false;
    if (S.state.store.role !== 'owner') return false;
    if (S.state.store.workspaceWorkflow?.locked) return false;
    return !S.state.store.onboardingCompletedAt;
  };

  function defaultWizardDraft() {
    const store = S.state.store || {};
    const settings = store.settings || {};
    const wf = store.workspaceWorkflow || {};
    const model = Object.hasOwn(A1_MODEL_MAP, wf.model) ? wf.model : 'cafe';
    const meta = MODEL_MAP[model];
    return {
      step: 1,
      model,
      storeName: settings.storeName || '',
      phone: settings.phone || '',
      address: settings.address || '',
      businessScale: settings.businessScale || '',
      taxCode: settings.taxCode || '',
      receiptFooter: settings.receiptFooter || '',
      features: { ...meta.defaults },
      confirmLock: false,
      error: '',
      submitting: false,
    };
  }

  S.fn.openMandatoryOnboardingScreen = function openMandatoryOnboardingScreen(resetDraft) {
    if (!S.dom.onboardingRoot) return;
    if (resetDraft || !S.state.onboardingWizard || S.state.onboardingWizard.storeId !== S.state.store.id) {
      S.state.onboardingWizard = { ...defaultWizardDraft(), storeId: S.state.store.id };
    }
    if (S.dom.authRoot) S.dom.authRoot.hidden = true;
    if (S.dom.appShell) S.dom.appShell.hidden = true;
    S.dom.onboardingRoot.hidden = false;
    document.body.dataset.page = 'onboarding';
    document.title = 'Chọn mô hình kinh doanh — Slink';
    S.fn.renderMandatoryOnboarding();
  };

  function validateStep2(draft) {
    const name = String(draft.storeName || '').trim();
    const digits = String(draft.phone || '').trim().replace(/[\s.\-()]/g, '');
    const address = String(draft.address || '').trim();
    if (name.length < 2 || name.length > 160) return 'Vui lòng nhập Tên cửa hàng (từ 2 đến 160 ký tự).';
    if (!/^0[1-9]\d{8}$/.test(digits)) {
      return 'Vui lòng nhập Số điện thoại Việt Nam (10 số bắt đầu bằng 0).';
    }
    if (address.length < 3 || address.length > 300) return 'Vui lòng nhập Địa chỉ (ít nhất 3 ký tự).';
    return '';
  }

  S.fn.renderMandatoryOnboarding = function renderMandatoryOnboarding() {
    const root = S.dom.onboardingRoot;
    if (!root) return;
    const draft = S.state.onboardingWizard || (S.state.onboardingWizard = { ...defaultWizardDraft(), storeId: S.state.store.id });
    const meta = A1_MODEL_MAP[draft.model] || MODEL_CATALOG[0];
    const stepNames = [
      { n: 1, title: 'Chọn mô hình' },
      { n: 2, title: 'Thông tin cửa hàng' },
      { n: 3, title: 'Xác nhận' },
    ];

    const stepperHtml = `<nav class='onboarding-stepper' aria-label='Các bước thiết lập'>${stepNames.map(s => {
      const cls = s.n === draft.step ? 'is-active' : s.n < draft.step ? 'is-done' : '';
      return `<div class='onboarding-step ${cls}'><span class='onboarding-step-num'>${s.n < draft.step ? '✓' : s.n}</span><span class='onboarding-step-label'>${e(s.title)}</span></div>`;
    }).join('')}</nav>`;

    let bodyHtml = '';
    if (draft.step === 1) {
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='1'>
        <div class='onboarding-pane-head'>
          <h1>Chọn mô hình kinh doanh</h1>
        </div>
        <div class='model-card-grid onb-model-grid'>
          ${MODEL_CATALOG.map(m => {
            const active = draft.model === m.id;
            return `<button type='button' class='model-card onb-model-card ${active ? 'is-selected' : ''}' data-action='wizard-select-model' data-workflow-model='${e(m.id)}' data-model='${e(m.id)}' aria-pressed='${active ? 'true' : 'false'}'>
              <span class='onb-model-icon ${e(m.tone || '')}' aria-hidden='true'>${S.fn.icon(m.icon, 28)}</span>
              <span class='onb-model-name'>${e(m.name)}</span>
              <span class='onb-model-tagline'>${e(m.tagline || '')}</span>
            </button>`;
          }).join('')}
        </div>
      </section>`;
    } else if (draft.step === 2) {
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='2'>
        <div class='onboarding-pane-head'>
          <h1>Thông tin cửa hàng</h1>
        </div>
        <form id='ob-step2-form' class='onboarding-form-grid' data-ob-step2>
          <div class='form-field full'>
            <label class='input-label' for='ob-store-name'>Tên cửa hàng *</label>
            <input class='input' id='ob-store-name' name='storeName' value='${e(draft.storeName)}' required minlength='2' maxlength='160' placeholder='VD: Tiệm Cà Phê Sáng'/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='ob-phone'>Số điện thoại *</label>
            <input class='input' id='ob-phone' name='phone' type='tel' inputmode='tel' value='${e(draft.phone)}' required maxlength='20' placeholder='0912345678'/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='ob-address'>Địa chỉ *</label>
            <input class='input' id='ob-address' name='address' value='${e(draft.address)}' required minlength='3' maxlength='300' placeholder='VD: 45 Nguyễn Huệ, Quận 1'/>
          </div>
        </form>
      </section>`;
    } else {
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='3'>
        <div class='onboarding-pane-head'>
          <h1>Xác nhận &amp; Khóa mô hình</h1>
        </div>
        <div class='onboarding-summary-card'>
          <dl class='onboarding-summary-dl'>
            <div><dt>Mô hình</dt><dd>${e(meta.name)}</dd></div>
            <div><dt>Tên cửa hàng</dt><dd>${e(draft.storeName)}</dd></div>
            <div><dt>Số điện thoại</dt><dd>${e(draft.phone)}</dd></div>
            <div><dt>Địa chỉ</dt><dd>${e(draft.address)}</dd></div>
          </dl>
        </div>
        <div class='onboarding-lock-warning' role='note'>
          <p>Sau khi xác nhận sẽ không đổi được mô hình.</p>
          <label class='onboarding-confirm-check'>
            <input type='checkbox' data-action='wizard-toggle-confirm' ${draft.confirmLock ? 'checked' : ''}/>
            <span>Tôi đồng ý khóa mô hình <strong>${e(meta.name)}</strong></span>
          </label>
        </div>
      </section>`;
    }

    const backBtn = draft.step > 1
      ? `<button type='button' class='btn btn-secondary' data-action='ob-prev' ${draft.submitting ? 'disabled' : ''}>← Quay lại</button>`
      : '<span></span>';
    const nextBtn = draft.step < 3
      ? `<button type='button' class='btn btn-primary onboarding-next-btn' data-action='ob-next'>Tiếp tục →</button>`
      : `<button type='button' class='btn btn-primary onboarding-next-btn' data-action='ob-submit' ${draft.submitting || !draft.confirmLock ? 'disabled' : ''}>${draft.submitting ? 'Đang thiết lập…' : 'Bắt đầu sử dụng'}</button>`;

    root.innerHTML = `<div class='onboarding-shell'>
      <header class='onboarding-topbar'>
        <div class='brand-lockup'>
          <span class='brand-mark' aria-hidden='true'><svg viewBox='0 0 32 32'><path d='M8 8.5h16v5H13v2h11v8H8v-5h11v-2H8z' fill='currentColor'/><circle cx='24.5' cy='7.5' r='2.5' fill='#c8f36c'/></svg></span>
          <span class='brand-name'>slink<span class='brand-period'>.</span></span>
        </div>
        ${stepperHtml}
        <div class='onboarding-account-meta'>
          <button type='button' class='link-button' data-action='account-logout'>Đăng xuất</button>
        </div>
      </header>
      <div class='onboarding-body'>
        ${bodyHtml}
        ${draft.error ? `<div class='auth-message error onboarding-error' role='alert'>${e(draft.error)}</div>` : ''}
      </div>
      <footer class='onboarding-footer'>
        ${backBtn}
        <div class='onboarding-footer-right'>
          ${nextBtn}
        </div>
      </footer>
    </div>`;
  };

  function captureStep2Inputs() {
    const draft = S.state.onboardingWizard;
    if (!draft || draft.step !== 2) return;
    const form = S.dom.onboardingRoot?.querySelector('#ob-step2-form');
    if (!form) return;
    draft.storeName = String(form.elements.storeName?.value || '').trim();
    draft.phone = String(form.elements.phone?.value || '').trim();
    draft.address = String(form.elements.address?.value || '').trim();
  }

  S.fn.submitMandatoryOnboarding = async function submitMandatoryOnboarding() {
    const draft = S.state.onboardingWizard;
    if (!draft || draft.submitting || !S.state.store?.id) return;
    if (!draft.confirmLock) {
      draft.error = 'Vui lòng đánh dấu xác nhận trước khi tiếp tục.';
      S.fn.renderMandatoryOnboarding();
      return;
    }
    draft.error = '';
    draft.submitting = true;
    S.fn.renderMandatoryOnboarding();
    const storeId = S.state.store.id;
    const meta = A1_MODEL_MAP[draft.model] || MODEL_CATALOG[0];
    try {
      const res = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/onboarding/complete`, {
        method: 'POST',
        body: {
          model: meta.id,
          storeName: draft.storeName,
          phone: draft.phone,
          address: draft.address,
          businessScale: draft.businessScale || '',
          taxCode: draft.taxCode || '',
          receiptFooter: draft.receiptFooter || '',
          features: { ...meta.defaults },
        },
      });
      const updated = res.store || {};
      if (S.state.authSession?.stores) {
        S.state.authSession.stores = S.state.authSession.stores.map(item => (
          item.id === storeId ? { ...item, ...updated } : item
        ));
      }
      S.state.store.businessProfile = updated.business_profile || S.state.store.businessProfile;
      S.state.store.onboardingCompletedAt = updated.onboarding_completed_at || new Date().toISOString();
      S.state.store.settings.storeName = updated.name || draft.storeName;
      S.state.store.settings.phone = updated.phone || draft.phone;
      S.state.store.settings.address = updated.address || draft.address;
      S.state.store.settings.receiptFooter = updated.receipt_footer || draft.receiptFooter || '';
      S.state.store.settings.businessScale = updated.business_scale || draft.businessScale || '';
      S.state.store.settings.taxCode = updated.tax_code || draft.taxCode || '';
      S.state.store.settings.version = Number(updated.version) || S.state.store.settings.version;
      S.fn.applyWorkflowProfile(updated);

      if (S.state.offlineDisk && S.state.authSession?.user?.id) {
        try {
          const userId = S.state.authSession.user.id;
          const saved = await S.state.offlineDisk.getMeta('session|' + userId);
          if (saved && await S.state.offlineDisk.getMeta('active-user') === userId) {
            await S.state.offlineDisk.putMeta('session|' + userId, { ...saved, stores: S.state.authSession.stores });
          }
        } catch (_) { /* ignore offline cache error */ }
      }

      S.state.onboardingWizard = null;
      S.state.verticalSubtab = '';
      if (S.dom.onboardingRoot) {
        S.dom.onboardingRoot.hidden = true;
        S.dom.onboardingRoot.innerHTML = '';
      }
      if (S.dom.appShell) S.dom.appShell.hidden = false;

      const targetRoute = S.fn.modelDefaultRoute();
      S.fn.routeTo(targetRoute);
      S.fn.toast('Thiết lập hoàn tất', meta.name);
    } catch (err) {
      draft.submitting = false;
      draft.error = err.message || 'Chưa lưu được thiết lập cửa hàng.';
      S.fn.renderMandatoryOnboarding();
    }
  };

  S.fn.renderWorkflowProfile = function renderWorkflowProfile() {
    if (!['owner', 'manager'].includes(S.state.store.role) || !S.state.store.id) return '';
    const wf = S.state.store.workspaceWorkflow || { model: 'general', version: 1, locked: false, features: {} };
    const meta = MODEL_MAP[wf.model] || MODEL_MAP.general;
    if (wf.locked) {
      const lockedDate = wf.lockedAt ? S.fn.humanDate(wf.lockedAt, true) : '';
      return `<section class='panel settings-panel settings-card workflow-locked-card' data-workflow-locked='true'>
        <div class='settings-card-head workflow-locked-head'>
          <h2>Mô hình kinh doanh</h2>
          <span class='workflow-lock-badge'>Đã khóa</span>
        </div>
        <div class='workflow-locked-body'>
          <div class='workflow-locked-model'>
            <span class='nav-icon'>${S.fn.icon(meta.icon || 'shop', 20)}</span>
            <strong>${e(meta.name)}</strong>
            ${lockedDate ? `<small class='muted'>${e(lockedDate)}</small>` : ''}
          </div>
        </div>
      </section>`;
    }

    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'>
        <h2>Mô hình kinh doanh</h2>
        ${S.state.store.role === 'owner' ? `<button type='button' class='btn btn-primary' data-action='open-onboarding-wizard'>Thiết lập mô hình</button>` : ''}
      </div>
      <p class='muted'>${e(meta.name)}</p>
    </section>`;
  };

  const MODEL_CAPABILITIES = {
    cafe: {
      supportsVariants: false,
      supportsSerialWarranty: false,
      supportsBarcodePrimary: false,
      supportsGiftCards: true,
      supportsLoyalty: true,
      catalogTitle: 'Thực đơn',
      itemNoun: 'món',
      itemPlaceholder: 'VD: Cà phê sữa đá, Trà đào cam sả',
      defaultUnit: 'ly',
      unitPresets: ['ly', 'cốc', 'chai', 'lon', 'phần', 'hộp', 'kg', 'lít'],
    },
    restaurant: {
      supportsVariants: false,
      supportsSerialWarranty: false,
      supportsBarcodePrimary: false,
      supportsGiftCards: true,
      supportsLoyalty: true,
      catalogTitle: 'Thực đơn',
      itemNoun: 'món',
      itemPlaceholder: 'VD: Bò lúc lắc, Lẩu thái hải sản',
      defaultUnit: 'phần',
      unitPresets: ['phần', 'đĩa', 'tô', 'nồi', 'ly', 'chai', 'lon', 'kg'],
    },
    hotel: {
      supportsVariants: false,
      supportsSerialWarranty: false,
      supportsBarcodePrimary: false,
      supportsGiftCards: false,
      supportsLoyalty: true,
      catalogTitle: 'Dịch vụ & Minibar',
      itemNoun: 'dịch vụ',
      itemPlaceholder: 'VD: Nước suối, Giặt ủi, Đưa đón sân bay',
      defaultUnit: 'lượt',
      unitPresets: ['lượt', 'chai', 'lon', 'gói', 'bộ', 'giờ', 'đêm'],
    },
    fashion: {
      supportsVariants: true,
      supportsSerialWarranty: true,
      supportsBarcodePrimary: true,
      supportsGiftCards: true,
      supportsLoyalty: true,
      catalogTitle: 'Sản phẩm',
      itemNoun: 'sản phẩm',
      itemPlaceholder: 'VD: Áo thun cotton, Quần jean ống rộng',
      defaultUnit: 'cái',
      unitPresets: ['cái', 'chiếc', 'bộ', 'đôi', 'hộp', 'túi'],
    },
    general: {
      supportsVariants: true,
      supportsSerialWarranty: true,
      supportsBarcodePrimary: true,
      supportsGiftCards: true,
      supportsLoyalty: true,
      catalogTitle: 'Sản phẩm',
      itemNoun: 'sản phẩm',
      itemPlaceholder: 'VD: Áo thun cotton, Quần jean ống rộng',
      defaultUnit: 'cái',
      unitPresets: ['cái', 'chiếc', 'bộ', 'đôi', 'hộp', 'túi'],
    },
    wholesale: {
      supportsVariants: false,
      supportsSerialWarranty: false,
      supportsBarcodePrimary: true,
      supportsGiftCards: false,
      supportsLoyalty: false,
      catalogTitle: 'Hàng hóa',
      itemNoun: 'hàng hóa',
      itemPlaceholder: 'VD: Thùng nước ngọt 24 lon, Gạo ST25 5kg',
      defaultUnit: 'thùng',
      unitPresets: ['thùng', 'kiện', 'hộp', 'lốc', 'bao', 'cái', 'kg'],
    },
    warehouse: {
      supportsVariants: false,
      supportsSerialWarranty: false,
      supportsBarcodePrimary: true,
      supportsGiftCards: false,
      supportsLoyalty: false,
      catalogTitle: 'Hàng hóa',
      itemNoun: 'hàng hóa',
      itemPlaceholder: 'VD: Thùng nước ngọt 24 lon, Gạo ST25 5kg',
      defaultUnit: 'thùng',
      unitPresets: ['thùng', 'kiện', 'hộp', 'lốc', 'bao', 'cái', 'kg'],
    },
  };

  /** Returns normalized UI and workflow capabilities for a business model. */
  S.fn.modelCaps = function modelCaps(modelId) {
    const id = modelId || S.state.store?.workspaceWorkflow?.model || 'general';
    const base = MODEL_CAPABILITIES[id] || MODEL_CAPABILITIES.general;
    return { ...base, unitPresets: base.unitPresets.slice() };
  };

  document.addEventListener('click', ev => {
    const btn = ev.target?.closest?.('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const draft = S.state.onboardingWizard;

    if (action === 'open-onboarding-wizard' && S.state.store.role === 'owner' && !S.state.store.workspaceWorkflow?.locked) {
      S.fn.openMandatoryOnboardingScreen(true);
      return;
    }
    if (!draft) return;

    if (action === 'wizard-select-model' || action === 'ob-select-model') {
      const nextModel = btn.dataset.workflowModel || btn.dataset.model;
      if (!Object.hasOwn(A1_MODEL_MAP, nextModel)) return;
      draft.model = nextModel;
      draft.features = { ...A1_MODEL_MAP[nextModel].defaults };
      draft.error = '';
      S.fn.renderMandatoryOnboarding();
    } else if (action === 'ob-next') {
      if (draft.step === 2) {
        captureStep2Inputs();
        const err = validateStep2(draft);
        if (err) {
          draft.error = err;
          S.fn.renderMandatoryOnboarding();
          return;
        }
      }
      draft.error = '';
      draft.step = Math.min(3, draft.step + 1);
      S.fn.renderMandatoryOnboarding();
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (action === 'ob-prev') {
      if (draft.step === 2) captureStep2Inputs();
      draft.error = '';
      draft.step = Math.max(1, draft.step - 1);
      S.fn.renderMandatoryOnboarding();
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (action === 'ob-submit') {
      S.fn.submitMandatoryOnboarding();
    }
  });

  document.addEventListener('change', ev => {
    const target = ev.target;
    const draft = S.state.onboardingWizard;
    if (!draft || !target) return;
    if (target.dataset.action === 'wizard-toggle-confirm' || target.dataset.action === 'ob-confirm-lock') {
      draft.confirmLock = Boolean(target.checked);
      draft.error = '';
      S.fn.renderMandatoryOnboarding();
    } else if (target.closest('#ob-step2-form')) {
      captureStep2Inputs();
    }
  });

  document.addEventListener('input', ev => {
    if (ev.target?.closest?.('#ob-step2-form')) {
      captureStep2Inputs();
      if (S.state.onboardingWizard) S.state.onboardingWizard.error = '';
    }
  });
})(window.Slink);
