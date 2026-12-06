(function (S) {
  'use strict';

  const e = v => S.fn.esc(String(v ?? ''));

  const SCALES = [
    { value: '', label: 'Chọn quy mô (không bắt buộc)' },
    { value: 'solo', label: 'Cá nhân / Chủ tự quản lý (1 người)' },
    { value: 'small_2_5', label: 'Cửa hàng nhỏ (2 – 5 nhân sự)' },
    { value: 'medium_6_20', label: 'Cửa hàng vừa (6 – 20 nhân sự)' },
    { value: 'chain_20_plus', label: 'Chuỗi / Doanh nghiệp (20+ nhân sự)' },
  ];

  const MODEL_CATALOG = [
    {
      id: 'cafe',
      name: 'Cà phê & Đồ uống',
      tagline: 'Order nhanh tại quầy & bàn, QR tại bàn, công thức pha chế, in tem/bill bếp.',
      badge: 'F&B Nhanh',
      defaultRoute: 'dining',
      includedLabels: ['Phục vụ bàn & Mang đi', 'Quầy thu ngân POS', 'QR tại bàn & Bếp', 'Công thức pha chế', 'Kho nguyên liệu', 'Thu chi & Báo cáo'],
      hiddenLabels: ['Lưu trú / Phòng', 'Bán sỉ B2B', 'Kênh sàn TMĐT'],
      defaults: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
      toggles: [
        { key: 'qrOrdering', title: 'Gọi món qua mã QR tại bàn', detail: 'Tạo mã QR riêng từng bàn cho khách quét xem menu & đặt món' },
        { key: 'recipes', title: 'Định lượng nguyên liệu (Công thức)', detail: 'Tự động trừ nguyên liệu pha chế khi xuất món' },
        { key: 'promotions', title: 'Chương trình khuyến mãi & combo', detail: 'Tạo mã giảm giá, combo giờ vàng tại quầy' },
        { key: 'multiWarehouse', title: 'Nhiều chi nhánh / Điều chuyển kho', detail: 'Mở màn hình chuyển kho khi bạn có từ 2 cơ sở trở lên' },
      ],
    },
    {
      id: 'restaurant',
      name: 'Nhà hàng phục vụ bàn',
      tagline: 'Sơ đồ bàn theo khu vực, tách/gộp bàn, gọi món QR, bếp bar, định lượng & nhà cung cấp.',
      badge: 'Nhà hàng',
      defaultRoute: 'dining',
      includedLabels: ['Sơ đồ bàn & Bếp bar', 'Tách/gộp bill & Thu ngân', 'Nguyên liệu & Định lượng', 'Nhà cung cấp', 'Thu chi & Báo cáo'],
      hiddenLabels: ['Lưu trú / Phòng', 'Bán sỉ B2B', 'Kênh sàn TMĐT'],
      defaults: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
      toggles: [
        { key: 'qrOrdering', title: 'Thực đơn QR tại bàn', detail: 'Khách quét QR tại bàn để xem món & gọi thêm' },
        { key: 'recipes', title: 'Định mức nguyên liệu bếp', detail: 'Theo dõi hao hụt và trừ kho nguyên liệu theo món' },
        { key: 'promotions', title: 'Khuyến mãi & Giảm giá hóa đơn', detail: 'Mở mục quản lý chương trình ưu đãi theo khung giờ' },
        { key: 'multiWarehouse', title: 'Nhiều bếp / Chi nhánh', detail: 'Bật điều chuyển hàng hóa giữa các cơ sở' },
      ],
    },
    {
      id: 'hotel',
      name: 'Khách sạn / Lưu trú',
      tagline: 'Sơ đồ phòng, check-in/out, giá theo đêm/giờ, dọn phòng, minibar & folio công nợ.',
      badge: 'Lưu trú',
      defaultRoute: 'lodging',
      includedLabels: ['Sơ đồ phòng & Đặt phòng', 'Giá theo đêm / theo giờ', 'Buồng phòng & Minibar', 'Folio & Công nợ đoàn', 'Tài chính & Báo cáo'],
      hiddenLabels: ['Bán sỉ B2B', 'Kênh sàn TMĐT', 'Khuyến mãi bán lẻ'],
      defaults: { pos: false, dining: false, lodging: true, wholesale: false, inventory: false, multiWarehouse: false, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: true, housekeeping: true, holds: false, qrOrdering: false },
      toggles: [
        { key: 'hourlyRates', title: 'Tính giá phòng theo giờ / nghỉ ngắn', detail: 'Áp dụng bảng giá block giờ đầu và phụ thu quá giờ' },
        { key: 'housekeeping', title: 'Điều phối dọn phòng (Housekeeping)', detail: 'Theo dõi trạng thái sạch / bẩn / đang bảo trì' },
        { key: 'dining', title: 'Có kèm Nhà hàng / Quầy bar nội bộ', detail: 'Chỉ bật nếu khách sạn vận hành thêm quầy ăn uống' },
      ],
    },
    {
      id: 'fashion',
      name: 'Thời trang / Mỹ phẩm',
      tagline: 'Biến thể Màu/Size, mã vạch EAN-13 & tem nhãn, giữ hàng/sửa đồ, đổi trả linh hoạt & CRM.',
      badge: 'Bán lẻ chuyên',
      defaultRoute: 'pos',
      includedLabels: ['POS & Mã vạch nhanh', 'Biến thể Màu/Size', 'Giữ hàng & Sửa đồ', 'Khuyến mãi & Voucher', 'Tồn kho & Đa chi nhánh', 'Khách hàng & NCC'],
      hiddenLabels: ['Sơ đồ bàn F&B', 'Lưu trú / Phòng', 'Bán sỉ hợp đồng'],
      defaults: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: true, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: true, qrOrdering: false },
      toggles: [
        { key: 'holds', title: 'Đặt cọc giữ hàng & Sửa đồ theo số đo', detail: 'Quản lý phiếu giữ đồ/cọc tiền và lịch hẹn lấy hàng' },
        { key: 'promotions', title: 'Chiến dịch Khuyến mãi & Mã giảm giá', detail: 'Bật quản lý ưu đãi theo mùa, bộ sưu tập' },
        { key: 'channels', title: 'Quản lý Kênh bán Online (Zalo/FB/Sàn)', detail: 'Đối chiếu đơn và SKU trên các sàn & mạng xã hội' },
      ],
    },
    {
      id: 'wholesale',
      name: 'Đại lý / Bán sỉ / Phân phối',
      tagline: 'Bảng giá sỉ theo hạng khách, báo giá, hợp đồng, tạm ứng công nợ, aging & giao nhận kho.',
      badge: 'Bán sỉ B2B',
      defaultRoute: 'wholesale',
      includedLabels: ['Báo giá & Đơn hàng sỉ B2B', 'Bảng giá bậc & Hạn mức nợ', 'Kho hàng & Điều chuyển', 'Nhà cung cấp & Nhập sỉ', 'Sổ quỹ & Báo cáo'],
      hiddenLabels: ['Sơ đồ bàn F&B', 'Lưu trú / Phòng', 'Kênh bán lẻ online'],
      defaults: { pos: false, dining: false, lodging: false, wholesale: true, inventory: true, multiWarehouse: true, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'pos', title: 'Bật thêm quầy bán lẻ trực tiếp (POS)', detail: 'Chỉ bật nếu tổng đại lý có kiêm quầy bán lẻ vãng lai' },
        { key: 'promotions', title: 'Chính sách chiết khấu & Khuyến mãi', detail: 'Mở trang tạo chương trình chiết khấu tổng đơn' },
      ],
    },
    {
      id: 'warehouse',
      name: 'Kho tổng / Hậu cần',
      tagline: 'Tập trung nhập xuất tồn, kiểm kê mã vạch nhanh, chuyển kho đa điểm, đặt hàng NCC & công nợ.',
      badge: 'Kho vận',
      defaultRoute: 'inventory',
      includedLabels: ['Tồn kho đa điểm & Bin', 'Kiểm kê nhanh & Chuyển kho', 'Đặt hàng & Trả hàng NCC', 'Tài chính NCC & Báo cáo'],
      hiddenLabels: ['Quầy bán hàng POS', 'Sơ đồ bàn F&B', 'Lưu trú / Phòng', 'Bán sỉ B2B'],
      defaults: { pos: false, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'pos', title: 'Mở thêm quầy xuất bán tại kho (POS)', detail: 'Hiển thị màn hình Bán hàng và Hóa đơn khi cần xuất bán trực tiếp' },
      ],
    },
    {
      id: 'general',
      name: 'Tạp hóa / Siêu thị mini / Bán lẻ',
      tagline: 'Bán lẻ mã vạch tốc độ cao, tích điểm SĐT, quản lý hạn sử dụng lô hàng, công nợ & thu chi.',
      badge: 'Bán lẻ chuẩn',
      defaultRoute: 'dashboard',
      includedLabels: ['Quầy POS tốc độ cao', 'Hàng hóa, Lô & Hạn dùng', 'Nhập kho & Kiểm kho', 'Khách hàng & Tích điểm SĐT', 'Thu chi & Báo cáo'],
      hiddenLabels: ['Sơ đồ bàn F&B', 'Lưu trú / Phòng', 'Bán sỉ B2B'],
      defaults: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
      toggles: [
        { key: 'promotions', title: 'Chương trình Khuyến mãi', detail: 'Tạo khuyến mãi mua kèm hoặc giảm giá mặt hàng' },
        { key: 'channels', title: 'Kênh bán hàng Online', detail: 'Ghi nhận đơn giao từ Zalo, Facebook, sàn TMĐT' },
        { key: 'multiWarehouse', title: 'Quản lý nhiều kho / Chuyển kho', detail: 'Dùng khi cửa hàng có kho tổng và quầy tách riêng' },
      ],
    },
  ];

  const MODEL_MAP = Object.fromEntries(MODEL_CATALOG.map(m => [m.id, m]));
  const SCALE_LABEL = Object.fromEntries(SCALES.map(s => [s.value, s.label]));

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

    // Unconfigured legacy store (neither locked nor customized): allow standard retail + unlocked extras
    if (!wf.locked && model === 'general' && !wf.dining && !wf.lodging) {
      ['pos', 'products', 'orders', 'inventory', 'inventory-count', 'inventory-transfer', 'inventory-receive', 'promotions', 'customers', 'suppliers', 'channels'].forEach(r => routes.add(r));
      return routes;
    }

    if (model === 'cafe') {
      routes.add('dining'); routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers');
      if (f.promotions !== false) routes.add('promotions');
      if (f.multiWarehouse) routes.add('inventory-transfer');
    } else if (model === 'restaurant') {
      routes.add('dining'); routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('suppliers'); routes.add('customers');
      if (f.promotions !== false) routes.add('promotions');
      if (f.multiWarehouse) routes.add('inventory-transfer');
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
      // general retail
      routes.add('pos'); routes.add('products'); routes.add('orders');
      routes.add('inventory'); routes.add('inventory-receive'); routes.add('inventory-count');
      routes.add('customers'); routes.add('suppliers');
      if (f.multiWarehouse !== false) routes.add('inventory-transfer');
      if (f.promotions !== false) routes.add('promotions');
      if (f.channels) routes.add('channels');
    }
    return routes;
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
    const model = Object.hasOwn(MODEL_MAP, wf.model) && wf.model !== 'general' ? wf.model : 'cafe';
    const meta = MODEL_MAP[model];
    const shouldKeepExisting = Boolean(wf.locked || (wf.model && wf.model !== 'general'));
    return {
      step: 1,
      model,
      storeName: settings.storeName || '',
      phone: settings.phone || '',
      address: settings.address || '',
      businessScale: settings.businessScale || '',
      taxCode: settings.taxCode || '',
      receiptFooter: settings.receiptFooter || 'Cảm ơn quý khách!',
      features: shouldKeepExisting ? { ...meta.defaults, ...(wf.features || {}) } : { ...meta.defaults },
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
    document.title = 'Thiết lập mô hình cửa hàng — Slink';
    S.fn.renderMandatoryOnboarding();
  };

  function validateStep2(draft) {
    const name = String(draft.storeName || '').trim();
    const phone = String(draft.phone || '').trim();
    const digits = phone.replace(/[\s.\-()]/g, '');
    const address = String(draft.address || '').trim();
    if (name.length < 2 || name.length > 160) return 'Vui lòng nhập Tên cửa hàng (từ 2 đến 160 ký tự).';
    if (!/^(0|\+84)[1-9]\d{7,9}$/.test(digits)) {
      return 'Vui lòng nhập Số điện thoại hợp lệ tại Việt Nam (VD: 0912345678 hoặc +84912345678).';
    }
    if (address.length < 3 || address.length > 300) return 'Vui lòng nhập Địa chỉ kinh doanh cụ thể (ít nhất 3 ký tự).';
    if (String(draft.taxCode || '').trim().length > 32) return 'Mã số thuế tối đa 32 ký tự.';
    return '';
  }

  S.fn.renderMandatoryOnboarding = function renderMandatoryOnboarding() {
    const root = S.dom.onboardingRoot;
    if (!root) return;
    const draft = S.state.onboardingWizard || (S.state.onboardingWizard = { ...defaultWizardDraft(), storeId: S.state.store.id });
    const meta = MODEL_MAP[draft.model] || MODEL_MAP.cafe;
    const user = S.state.authSession?.user || {};
    const stepNames = [
      { n: 1, title: 'Loại hình' },
      { n: 2, title: 'Thông tin cửa hàng' },
      { n: 3, title: 'Vận hành' },
      { n: 4, title: 'Xác nhận & Khóa' },
    ];

    const stepperHtml = `<nav class='onboarding-stepper' aria-label='Các bước thiết lập'>${stepNames.map(s => {
      const cls = s.n === draft.step ? 'is-active' : s.n < draft.step ? 'is-done' : '';
      return `<div class='onboarding-step ${cls}'><span class='onboarding-step-num'>${s.n < draft.step ? '✓' : s.n}</span><span class='onboarding-step-label'>${e(s.title)}</span></div>`;
    }).join('')}</nav>`;

    let bodyHtml = '';
    if (draft.step === 1) {
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='1'>
        <div class='onboarding-pane-head'>
          <span class='onboarding-eyebrow'>Bước 1 / 4 · Bắt buộc chọn đúng ngành hàng</span>
          <h1>Cửa hàng của bạn kinh doanh mô hình nào?</h1>
          <p class='muted'>Slink sẽ ẩn toàn bộ chức năng thừa và tối ưu màn hình thu ngân, kho vận, báo cáo đúng với mô hình bạn chọn. <strong>Lưu ý: Mô hình sẽ được khóa sau khi hoàn tất.</strong></p>
        </div>
        <div class='model-card-grid'>
          ${MODEL_CATALOG.map(m => {
            const active = draft.model === m.id;
            return `<button type='button' class='model-card ${active ? 'is-selected' : ''}' data-action='ob-select-model' data-model='${e(m.id)}' aria-pressed='${active ? 'true' : 'false'}'>
              <div class='model-card-top'>
                <span class='model-card-badge'>${e(m.badge)}</span>
                <span class='model-card-check' aria-hidden='true'>${active ? 'Đã chọn' : 'Chọn'}</span>
              </div>
              <h3>${e(m.name)}</h3>
              <p class='model-card-tagline'>${e(m.tagline)}</p>
              <div class='model-card-features'>
                ${m.includedLabels.slice(0, 4).map(l => `<span class='model-chip is-on'>✓ ${e(l)}</span>`).join('')}
                ${m.hiddenLabels.slice(0, 2).map(l => `<span class='model-chip is-off'>Ẩn ${e(l)}</span>`).join('')}
              </div>
            </button>`;
          }).join('')}
        </div>
      </section>`;
    } else if (draft.step === 2) {
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='2'>
        <div class='onboarding-pane-head'>
          <span class='onboarding-eyebrow'>Bước 2 / 4 · Hồ sơ cửa hàng chính thức</span>
          <h1>Thông tin liên hệ &amp; hóa đơn cho <em>${e(meta.name)}</em></h1>
          <p class='muted'>Số điện thoại và địa chỉ là thông tin bắt buộc để in trên hóa đơn bán hàng, tạo mã VietQR và định danh cửa hàng.</p>
        </div>
        <form id='ob-step2-form' class='onboarding-form-grid' data-ob-step2>
          <div class='form-field'>
            <label class='input-label' for='ob-store-name'>Tên cửa hàng *</label>
            <input class='input' id='ob-store-name' name='storeName' value='${e(draft.storeName)}' required minlength='2' maxlength='160' placeholder='VD: Cà phê Mộc / Khách sạn Biển Xanh'/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='ob-phone'>Số điện thoại cửa hàng *</label>
            <input class='input' id='ob-phone' name='phone' type='tel' inputmode='tel' value='${e(draft.phone)}' required maxlength='40' placeholder='VD: 0912345678'/>
            <small class='muted'>Bắt buộc nhập SĐT Việt Nam (10 số bắt đầu bằng 0 hoặc +84).</small>
          </div>
          <div class='form-field full'>
            <label class='input-label' for='ob-address'>Địa chỉ kinh doanh *</label>
            <input class='input' id='ob-address' name='address' value='${e(draft.address)}' required minlength='3' maxlength='300' placeholder='Số nhà, tên đường, phường/xã, tỉnh/thành phố'/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='ob-scale'>Quy mô nhân sự</label>
            <select class='input' id='ob-scale' name='businessScale'>
              ${SCALES.map(sc => `<option value='${e(sc.value)}' ${draft.businessScale === sc.value ? 'selected' : ''}>${e(sc.label)}</option>`).join('')}
            </select>
          </div>
          <div class='form-field'>
            <label class='input-label' for='ob-tax-code'>Mã số thuế (nếu có)</label>
            <input class='input' id='ob-tax-code' name='taxCode' value='${e(draft.taxCode)}' maxlength='32' placeholder='VD: 0101234567'/>
          </div>
          <div class='form-field full'>
            <label class='input-label' for='ob-footer'>Lời chào cuối hóa đơn</label>
            <input class='input' id='ob-footer' name='receiptFooter' value='${e(draft.receiptFooter)}' maxlength='240' placeholder='Cảm ơn quý khách và hẹn gặp lại!'/>
          </div>
        </form>
      </section>`;
    } else if (draft.step === 3) {
      const toggles = meta.toggles || [];
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='3'>
        <div class='onboarding-pane-head'>
          <span class='onboarding-eyebrow'>Bước 3 / 4 · Tùy chỉnh chức năng theo thực tế</span>
          <h1>Thiết lập chi tiết cho <em>${e(meta.name)}</em></h1>
          <p class='muted'>Bật đúng những nghiệp vụ bạn thực sự dùng để thanh điều hướng luôn gọn gàng, không bị tràn tính năng.</p>
        </div>
        <div class='onboarding-ops-box'>
          <div class='onboarding-ops-included'>
            <h3>Chức năng mặc định sẽ được kích hoạt</h3>
            <div class='model-card-features'>
              ${meta.includedLabels.map(l => `<span class='model-chip is-on'>✓ ${e(l)}</span>`).join('')}
            </div>
            <h3 style='margin-top:14px'>Chức năng sẽ được ẩn khỏi hệ thống</h3>
            <div class='model-card-features'>
              ${meta.hiddenLabels.map(l => `<span class='model-chip is-off'>✕ ${e(l)}</span>`).join('')}
            </div>
          </div>
          ${toggles.length ? `<div class='onboarding-toggle-group'>
            <h3>Tùy chọn bổ sung cho mô hình này</h3>
            ${toggles.map(t => `<label class='settings-toggle-row onboarding-toggle-row'>
              <span class='settings-toggle-copy'><strong>${e(t.title)}</strong><small>${e(t.detail)}</small></span>
              <span class='ui-switch'><input type='checkbox' data-action='ob-toggle-feature' data-feature='${e(t.key)}' ${draft.features[t.key] ? 'checked' : ''}/><span class='ui-switch-track' aria-hidden='true'></span></span>
            </label>`).join('')}
          </div>` : ''}
        </div>
      </section>`;
    } else {
      const enabledCount = Object.entries(draft.features).filter(([, v]) => Boolean(v)).length;
      bodyHtml = `<section class='onboarding-pane' data-onboarding-step='4'>
        <div class='onboarding-pane-head'>
          <span class='onboarding-eyebrow'>Bước 4 / 4 · Kiểm tra lần cuối &amp; Khóa mô hình</span>
          <h1>Xác nhận thiết lập cửa hàng</h1>
          <p class='muted'>Vui lòng kiểm tra kỹ loại hình kinh doanh và thông tin trước khi khóa chính thức.</p>
        </div>
        <div class='onboarding-summary-grid'>
          <div class='onboarding-summary-card'>
            <small class='muted'>Loại hình kinh doanh đã chọn</small>
            <strong>${e(meta.name)}</strong>
            <p class='muted'>${e(meta.tagline)}</p>
            <div class='model-card-features'>
              ${meta.includedLabels.map(l => `<span class='model-chip is-on'>✓ ${e(l)}</span>`).join('')}
              <span class='model-chip is-on'>${enabledCount} tính năng chuyên ngành bật</span>
            </div>
          </div>
          <div class='onboarding-summary-card'>
            <small class='muted'>Hồ sơ cửa hàng</small>
            <dl class='onboarding-summary-dl'>
              <div><dt>Tên cửa hàng</dt><dd>${e(draft.storeName)}</dd></div>
              <div><dt>Số điện thoại</dt><dd>${e(draft.phone)}</dd></div>
              <div><dt>Địa chỉ</dt><dd>${e(draft.address)}</dd></div>
              <div><dt>Quy mô</dt><dd>${e(SCALE_LABEL[draft.businessScale] || 'Chưa khai báo')}</dd></div>
              ${draft.taxCode ? `<div><dt>Mã số thuế</dt><dd>${e(draft.taxCode)}</dd></div>` : ''}
            </dl>
          </div>
        </div>
        <div class='onboarding-lock-warning' role='note'>
          <strong>Lưu ý quan trọng: Khóa mô hình sau khi hoàn tất</strong>
          <p>Sau khi bấm <strong>Xác nhận &amp; Bắt đầu</strong>, loại hình kinh doanh <strong>${e(meta.name)}</strong> sẽ được <strong>khóa cố định</strong> trên máy chủ để đảm bảo cấu trúc kho, thu ngân và sổ sách kế toán đồng nhất, không bị lẫn dữ liệu giữa các ngành. Bạn vẫn có thể sửa Tên, Số điện thoại, Địa chỉ và các thiết lập vận hành trong mục Cài đặt.</p>
          <label class='onboarding-confirm-check'>
            <input type='checkbox' data-action='ob-confirm-lock' ${draft.confirmLock ? 'checked' : ''}/>
            <span>Tôi đã kiểm tra đúng loại hình <strong>${e(meta.name)}</strong> và đồng ý khóa mô hình sau khi thiết lập.</span>
          </label>
        </div>
      </section>`;
    }

    const backBtn = draft.step > 1
      ? `<button type='button' class='btn btn-secondary' data-action='ob-prev' ${draft.submitting ? 'disabled' : ''}>← Quay lại</button>`
      : '<span></span>';
    const nextBtn = draft.step < 4
      ? `<button type='button' class='btn btn-primary onboarding-next-btn' data-action='ob-next'>Tiếp tục →</button>`
      : `<button type='button' class='btn btn-primary onboarding-next-btn' data-action='ob-submit' ${draft.submitting || !draft.confirmLock ? 'disabled' : ''}>${draft.submitting ? 'Đang thiết lập & khóa…' : 'Xác nhận &amp; Bắt đầu →'}</button>`;

    root.innerHTML = `<div class='onboarding-shell'>
      <header class='onboarding-topbar'>
        <div class='brand-lockup'>
          <span class='brand-mark' aria-hidden='true'><svg viewBox='0 0 32 32'><path d='M8 8.5h16v5H13v2h11v8H8v-5h11v-2H8z' fill='currentColor'/><circle cx='24.5' cy='7.5' r='2.5' fill='#c8f36c'/></svg></span>
          <span class='brand-name'>slink<span class='brand-period'>.</span></span>
        </div>
        ${stepperHtml}
        <div class='onboarding-account-meta'>
          <span class='muted'>${e(user.displayName || user.email || '')}</span>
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
          ${draft.step === 4 ? `<small class='muted'>Khóa mô hình để bảo vệ dữ liệu chuẩn VND</small>` : ''}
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
    draft.businessScale = String(form.elements.businessScale?.value || '').trim();
    draft.taxCode = String(form.elements.taxCode?.value || '').trim();
    draft.receiptFooter = String(form.elements.receiptFooter?.value || '').trim();
  }

  S.fn.submitMandatoryOnboarding = async function submitMandatoryOnboarding() {
    const draft = S.state.onboardingWizard;
    if (!draft || draft.submitting || !S.state.store?.id) return;
    if (!draft.confirmLock) {
      draft.error = 'Vui lòng đánh dấu xác nhận đồng ý khóa mô hình kinh doanh trước khi tiếp tục.';
      S.fn.renderMandatoryOnboarding();
      return;
    }
    draft.error = '';
    draft.submitting = true;
    S.fn.renderMandatoryOnboarding();
    const storeId = S.state.store.id;
    try {
      const res = await S.fn.apiRequest(`/api/stores/${encodeURIComponent(storeId)}/onboarding/complete`, {
        method: 'POST',
        body: {
          model: draft.model,
          storeName: draft.storeName,
          phone: draft.phone,
          address: draft.address,
          businessScale: draft.businessScale,
          taxCode: draft.taxCode,
          receiptFooter: draft.receiptFooter,
          features: draft.features,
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
      S.state.store.settings.receiptFooter = updated.receipt_footer || draft.receiptFooter;
      S.state.store.settings.businessScale = updated.business_scale || draft.businessScale;
      S.state.store.settings.taxCode = updated.tax_code || draft.taxCode;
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
      if (S.dom.onboardingRoot) {
        S.dom.onboardingRoot.hidden = true;
        S.dom.onboardingRoot.innerHTML = '';
      }
      if (S.dom.appShell) S.dom.appShell.hidden = false;

      const targetRoute = S.fn.modelDefaultRoute();
      S.fn.routeTo(targetRoute);
      S.fn.toast('Thiết lập cửa hàng hoàn tất', `Đã kích hoạt & khóa mô hình ${MODEL_MAP[draft.model]?.name || draft.model}.`);
      S.fn.scheduleInitialGuidedTour?.();
    } catch (err) {
      draft.submitting = false;
      draft.error = err.message || 'Chưa lưu được thiết lập cửa hàng. Vui lòng kiểm tra lại.';
      S.fn.renderMandatoryOnboarding();
    }
  };

  S.fn.renderWorkflowProfile = function renderWorkflowProfile() {
    if (!['owner', 'manager'].includes(S.state.store.role) || !S.state.store.id) return '';
    const wf = S.state.store.workspaceWorkflow || { model: 'general', version: 1, locked: false, features: {} };
    const meta = MODEL_MAP[wf.model] || MODEL_MAP.general;
    if (wf.locked) {
      const lockedDate = wf.lockedAt ? S.fn.humanDate(wf.lockedAt, true) : 'Khi khởi tạo cửa hàng';
      const activeChips = meta.includedLabels.map(l => `<span class='model-chip is-on'>✓ ${e(l)}</span>`).join('');
      const hiddenChips = meta.hiddenLabels.map(l => `<span class='model-chip is-off'>Ẩn ${e(l)}</span>`).join('');
      return `<section class='panel settings-panel settings-card workflow-locked-card' data-workflow-locked='true'>
        <div class='settings-card-head workflow-locked-head'>
          <div>
            <h2>Mô hình kinh doanh &amp; Nghiệp vụ</h2>
            <p class='muted'>Được chọn tuần tự khi tạo cửa hàng để loại bỏ chức năng thừa và đồng bộ sổ sách.</p>
          </div>
          <span class='workflow-lock-badge'>Đã khóa cố định</span>
        </div>
        <div class='workflow-locked-body'>
          <div class='workflow-locked-model'>
            <span class='model-card-badge'>${e(meta.badge)}</span>
            <strong>${e(meta.name)}</strong>
            <small class='muted'>Khóa lúc: ${e(lockedDate)}</small>
          </div>
          <p class='muted' style='margin:8px 0'>${e(meta.tagline)}</p>
          <div class='model-card-features'>${activeChips}${hiddenChips}</div>
          <div class='notice-item' style='margin-top:12px'>
            <span>🔒</span>
            <span><strong>Không thể thay đổi loại hình kinh doanh</strong><small>Mô hình đã khóa cố định sau thiết lập ban đầu. Nếu mở thêm ngành hàng khác biệt hoàn toàn, vui lòng tạo cửa hàng mới.</small></span>
          </div>
        </div>
      </section>`;
    }

    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'>
        <div><h2>Mô hình kinh doanh</h2><p class='muted'>Cửa hàng chưa hoàn tất thiết lập khóa mô hình chuẩn.</p></div>
        ${S.state.store.role === 'owner' ? `<button type='button' class='btn btn-primary' data-action='open-onboarding-wizard'>Mở trang thiết lập tuần tự</button>` : ''}
      </div>
      <p class='muted'>Mô hình hiện tại: <strong>${e(meta.name)}</strong></p>
    </section>`;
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

    if (action === 'ob-select-model') {
      const nextModel = btn.dataset.model;
      if (!Object.hasOwn(MODEL_MAP, nextModel)) return;
      draft.model = nextModel;
      draft.features = { ...MODEL_MAP[nextModel].defaults };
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
      draft.step = Math.min(4, draft.step + 1);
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
    if (target.dataset.action === 'ob-toggle-feature') {
      const key = target.dataset.feature;
      if (key) {
        draft.features[key] = Boolean(target.checked);
        if (key === 'dining' && draft.model === 'hotel') draft.features.pos = Boolean(target.checked);
      }
    } else if (target.dataset.action === 'ob-confirm-lock') {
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
