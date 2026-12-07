(function (S) {
  'use strict';

  const LINE_STATUS = {
    draft: 'Chưa gửi',
    sent: 'Chờ làm',
    preparing: 'Đang làm',
    ready: 'Xong',
    served: 'Đã phục vụ',
    cancelled: 'Đã hủy',
  };
  const NEXT_ACTION = {
    sent: { target: 'preparing', label: 'Bắt đầu' },
    preparing: { target: 'ready', label: 'Báo xong' },
    ready: { target: 'served', label: 'Đã phục vụ' },
  };
  const STATIONS = { kitchen: 'Bếp', bar: 'Bar' };
  const COURSES = {
    starter: 'Khai vị',
    main: 'Món chính',
    dessert: 'Tráng miệng',
    drink: 'Đồ uống',
  };
  const CAFE_MODES = [
    { id: 'dine_in', label: 'Tại chỗ' },
    { id: 'takeaway', label: 'Mang đi' },
    { id: 'delivery', label: 'Giao đi' },
  ];
  const RES_STATUS = {
    booked: 'Đã đặt',
    waitlist: 'Danh sách chờ',
    seated: 'Đã vào bàn',
    cancelled: 'Đã hủy',
    no_show: 'Không đến',
  };
  const WASTE_REASONS = [
    ['spill', 'Đổ / vỡ'],
    ['prep_error', 'Pha hoặc chế biến sai'],
    ['expired', 'Hết hạn'],
    ['staff_meal', 'Món dùng nội bộ'],
    ['other', 'Lý do khác'],
  ];

  const e = v => S.fn.esc(String(v ?? ''));
  const toBig = n => {
    try { return BigInt(n || 0); } catch { return 0n; }
  };
  const money = n => new Intl.NumberFormat('vi-VN').format(toBig(n)) + ' ₫';
  const unitPrice = x => x.unit_total_vnd ?? x.unit_vnd ?? 0;
  const menuText = x => (x.menu_detail || []).map(g => g.group + ': ' + g.choices.join(', ')).join(' · ');
  const manager = () => ['owner', 'manager'].includes(S.state.store.role);
  const canVoid = () => manager() && Boolean(S.state.store.effectivePermissions?.void_or_return_order);
  const canEditMenu = () => manager() && Boolean(S.state.store.effectivePermissions?.edit_products);

  let stateCache = {};
  function state() {
    const key = [S.state.store.id, S.state.store.role, S.state.authSession?.user?.id].join(':');
    if (stateCache.key !== key) {
      stateCache = {
        key,
        store: S.state.store.id,
        seq: 0,
        loading: false,
        error: '',
        data: null,
        catalog: [],
        catalogLoaded: false,
        product: [],
        query: '',
        category: '',
        queried: false,
        cafeMode: 'takeaway',
        cafeTableId: '',
        activeServiceId: '',
        heldIds: new Set(),
        selectedTableId: '',
        zoneFilter: '',
        kdsStation: 'all',
        resFilter: 'all',
        resData: null,
        resLoading: false,
        showAddDrawer: false,
        menuCache: new Map(),
        recipeTab: 'recipes',
      };
    }
    return stateCache;
  }

  const base = s => '/api/stores/' + encodeURIComponent(s.store);
  const currentModel = () => (S.state.store.workspaceWorkflow?.model === 'cafe' ? 'cafe' : 'restaurant');
  function currentSubtab(model) {
    const raw = S.state.verticalSubtab || '';
    if (model === 'cafe') return ['kds', 'recipes'].includes(raw) ? raw : '';
    return ['kds', 'reservations', 'recipes'].includes(raw) ? raw : '';
  }

  function injectStyles() {
    if (document.getElementById('slink-dining-styles')) return;
    const style = document.createElement('style');
    style.id = 'slink-dining-styles';
    style.textContent = `
      .dining-page{display:grid;gap:14px}
      .dining-topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .dining-topbar h1{margin:0;font-size:clamp(1.2rem,2vw,1.5rem);font-weight:750;color:var(--ink,#0f172a)}
      .dining-subtabs{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .dining-subtab{min-height:40px;padding:7px 14px;border-radius:999px;border:1px solid rgba(15,42,34,.12);background:linear-gradient(145deg,rgba(255,255,255,.86),rgba(240,247,244,.72));-webkit-backdrop-filter:blur(22px) saturate(185%);backdrop-filter:blur(22px) saturate(185%);box-shadow:inset 0 1px 0 #fff,0 4px 10px -4px rgba(15,35,28,.08);color:var(--ink,#0f172a);font-weight:650;font-size:13.5px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:transform .34s cubic-bezier(.34,1.56,.64,1),background .2s ease}
      .dining-subtab:hover{transform:translateY(-1.5px)}
      .dining-subtab.is-active{background:linear-gradient(180deg,#127B5A 0%,#0F6B4E 100%);color:#fff;border-color:#0B553E;box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 8px 18px -6px rgba(15,107,78,.36)}
      .dining-mode-bar,.dining-pill-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .dining-mode-bar{padding:4px;background:rgba(232,242,238,.78);-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);border:1px solid rgba(15,42,34,.11);box-shadow:inset 0 1px 0 rgba(255,255,255,.78);border-radius:14px;width:fit-content;max-width:100%}
      .dining-mode-btn{min-height:38px;padding:6px 14px;border:0;border-radius:10px;background:transparent;color:var(--muted,#475569);font-weight:700;font-size:13.5px;cursor:pointer;transition:transform .28s cubic-bezier(.34,1.56,.64,1),background .18s ease}
      .dining-mode-btn.is-active{background:#fff;color:var(--primary,#0f6b4e);box-shadow:0 4px 10px -2px rgba(15,35,28,.12)}
      .dining-chip{min-height:36px;padding:5px 12px;border-radius:999px;border:1px solid rgba(15,42,34,.11);background:#fff;color:var(--ink,#0f172a);font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;box-shadow:0 2px 6px -2px rgba(15,35,28,.06);transition:transform .28s cubic-bezier(.34,1.56,.64,1)}
      .dining-chip:hover{transform:translateY(-1px)}
      .dining-chip.is-active{background:var(--primary-soft,#ecf9f3);color:var(--primary,#0f6b4e);border-color:var(--primary,#0f6b4e)}
      .dining-search-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .dining-search-row input{flex:1 1 200px;min-width:0}
      .dining-drink-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,158px),1fr));gap:10px}
      .dining-drink-card{position:relative;display:grid;gap:8px;align-content:space-between;padding:12px;border:1px solid rgba(15,42,34,.11);border-radius:14px;background:#fff;text-align:left;cursor:pointer;min-height:88px;box-shadow:inset 0 1px 0 #fff,0 10px 22px -10px rgba(15,35,28,.12),0 3px 8px -2px rgba(15,35,28,.05);transition:transform .34s cubic-bezier(.22,1.38,.36,1),border-color .16s ease,box-shadow .34s ease}
      .dining-drink-card:hover:not(.is-out){border-color:rgba(15,107,78,.42);transform:translateY(-2px);box-shadow:inset 0 1px 0 #fff,0 16px 30px -10px rgba(15,107,78,.18)}
      .dining-drink-card:active:not(.is-out){transform:scale(.97);transition-duration:.09s}
      .dining-drink-card.is-out{opacity:.58;background:#f4f8f6;cursor:not-allowed}
      .dining-drink-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
      .dining-drink-name{font-weight:700;font-size:14px;color:var(--ink,#0f172a);line-height:1.3;min-width:0}
      .dining-drink-price{font-weight:750;font-size:14px;color:var(--primary,#0f6b4e);font-variant-numeric:tabular-nums}
      .dining-86-btn{flex-shrink:0;padding:2px 8px;font-size:11px;border-radius:999px;border:1px solid rgba(15,42,34,.12);background:#f8fbfa;color:var(--muted,#64748b);cursor:pointer}
      .dining-table-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,154px),1fr));gap:10px}
      .dining-table-card{display:grid;gap:6px;padding:12px;border:1px solid rgba(15,42,34,.11);border-radius:14px;background:#fff;text-align:left;cursor:pointer;min-height:94px;box-shadow:inset 0 1px 0 #fff,0 10px 22px -10px rgba(15,35,28,.12);transition:transform .34s cubic-bezier(.22,1.38,.36,1),border-color .16s ease}
      .dining-table-card:hover{transform:translateY(-2px)}
      .dining-table-card.is-occupied{border-color:#f59e0b;background:#fffbeb}
      .dining-table-card.is-reserved{border-color:#3b82f6;background:#eff6ff}
      .dining-table-card.is-selected{box-shadow:0 0 0 2px rgba(15,107,78,.22),0 14px 28px -10px rgba(15,107,78,.22);border-color:var(--primary,#0f6b4e)}
      .dining-table-head{display:flex;justify-content:space-between;align-items:center;gap:6px;font-weight:750;font-size:14px}
      .dining-ticket{display:grid;gap:12px;padding:16px;border:1px solid rgba(15,42,34,.12);border-radius:18px;background:linear-gradient(155deg,rgba(255,255,255,.84),rgba(242,248,245,.68));-webkit-backdrop-filter:blur(28px) saturate(195%);backdrop-filter:blur(28px) saturate(195%);box-shadow:inset 0 1.5px 0 #fff,inset 0 0 0 1px rgba(255,255,255,.72),0 22px 46px -14px rgba(15,35,28,.16)}
      .dining-ticket-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid rgba(15,42,34,.09)}
      .dining-ticket-lines{display:grid;gap:8px;margin:0;padding:0;list-style:none}
      .dining-ticket-line{display:grid;gap:6px;padding:10px;border:1px solid rgba(15,42,34,.10);border-radius:12px;background:#fff;box-shadow:0 4px 10px -4px rgba(15,35,28,.08)}
      .dining-line-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
      .dining-line-meta{display:flex;flex-wrap:wrap;gap:5px;font-size:12px;color:var(--muted,#64748b)}
      .dining-line-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
      .dining-held-strip{display:flex;gap:6px;flex-wrap:wrap;padding:10px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;align-items:center}
      .dining-total-box{display:grid;gap:6px;padding-top:10px;border-top:1px solid var(--border,#e2e8f0)}
      .dining-total-row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-variant-numeric:tabular-nums}
      .dining-total-main{font-size:1.1rem;font-weight:800;color:var(--ink,#0f172a)}
      .dining-action-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px}
      .dining-kds-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
      .dining-kds-col{display:grid;gap:10px;padding:12px;border:1px solid var(--border,#e2e8f0);border-radius:12px;background:#f8fafc}
      .dining-kds-col h2{margin:0;font-size:15px;display:flex;justify-content:space-between;align-items:center}
      .dining-kds-card{display:grid;gap:8px;padding:12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:#fff}
      .dining-res-list{display:grid;gap:10px}
      .dining-res-card{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 14px;border:1px solid var(--border,#e2e8f0);border-radius:12px;background:#fff}
      .dining-mod-group{display:grid;gap:8px;padding:10px 0;border-bottom:1px solid var(--border,#e2e8f0)}
      .dining-mod-options{display:flex;flex-wrap:wrap;gap:8px}
      .dining-mod-opt{position:relative;display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:6px 12px;border:1px solid var(--border,#cbd5e1);border-radius:10px;background:#fff;cursor:pointer;font-size:13.5px;font-weight:600}
      .dining-mod-opt:has(input:checked){background:var(--primary-soft,#e6f4ef);border-color:var(--primary,#0f6b4e);color:var(--primary,#0f6b4e)}
      .dining-mod-opt.is-disabled{opacity:.45;cursor:not-allowed}
      .dining-inline-form{display:grid;gap:10px}
      .dining-tabular{font-variant-numeric:tabular-nums}
      .dining-allergy{display:inline-block;padding:2px 7px;border-radius:6px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:12px;font-weight:700}
      @media (max-width:1023px){.dining-kds-grid{grid-template-columns:1fr}}
      @media (max-width:767px){
        .dining-page .btn,.dining-subtab,.dining-mode-btn,.dining-chip,.dining-mod-opt{min-height:48px}
        .dining-drink-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
        .dining-table-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
      }
    `;
    document.head.appendChild(style);
  }

  function form(kind, sid, content, lid = '') {
    return `<form data-dining='${e(kind)}' data-service='${e(sid || '')}' data-line='${e(lid)}' class='lodging-form'>${content}</form>`;
  }
  const submitBtn = (label, main = false, extra = '') =>
    `<button type='submit' class='btn ${main ? 'btn-primary' : 'btn-secondary'}' ${extra}>${e(label)}</button>`;

  async function loadCatalog(s) {
    const q = new URLSearchParams({ status: 'active', limit: '100' });
    const res = await S.fn.apiRequest(base(s) + '/products?' + q);
    return (res.products || []).filter(p => !p.serial_tracked);
  }

  async function loadReservations(silent = false) {
    const s = state();
    s.resLoading = true;
    if (!silent && S.state.page === 'dining') S.fn.render();
    try {
      const r = await S.fn.apiRequest(base(s) + '/dining/reservations');
      if (state() === s) s.resData = r;
    } catch (err) {
      if (state() === s && !silent) s.error = err.message;
    } finally {
      if (state() === s) {
        s.resLoading = false;
        if (S.state.page === 'dining') S.fn.render();
      }
    }
  }

  S.fn.loadDining = async function loadDining() {
    const s = state(), tag = ++s.seq;
    s.loading = true;
    s.error = '';
    if (!s.data && S.state.page === 'dining') S.fn.render();
    try {
      const model = currentModel();
      const jobs = [
        S.fn.apiRequest(base(s) + '/dining'),
        s.catalogLoaded ? Promise.resolve(s.catalog) : loadCatalog(s),
        model === 'restaurant' || currentSubtab(model) === 'reservations'
          ? S.fn.apiRequest(base(s) + '/dining/reservations').catch(() => s.resData)
          : Promise.resolve(s.resData),
      ];
      const [d, cat, res] = await Promise.all(jobs);
      if (state() !== s || tag !== s.seq) return;
      s.data = d;
      if (!s.catalogLoaded && Array.isArray(cat)) {
        s.catalog = cat;
        s.catalogLoaded = true;
      }
      if (res) s.resData = res;
      syncSelectionDefaults(s);
    } catch (err) {
      if (state() === s && tag === s.seq) s.error = err.message;
    } finally {
      if (state() === s && tag === s.seq) {
        s.loading = false;
        if (S.state.page === 'dining') S.fn.render();
      }
    }
  };

  function syncSelectionDefaults(s) {
    const d = s.data;
    if (!d) return;
    const openSvcs = (d.services || []).filter(v => v.state === 'open');
    const openIds = new Set(openSvcs.map(v => v.id));
    for (const hid of [...s.heldIds]) {
      if (!openIds.has(hid)) s.heldIds.delete(hid);
    }
    if (s.activeServiceId && !openIds.has(s.activeServiceId)) {
      s.activeServiceId = '';
    }
    if (currentModel() === 'restaurant') {
      const validTable = (d.tables || []).some(t => t.id === s.selectedTableId);
      const validTakeaway = s.activeServiceId && openSvcs.some(v => v.id === s.activeServiceId && v.service_kind === 'takeaway');
      if (!validTable && !validTakeaway && d.tables.length) {
        const occupied = d.tables.find(t => openSvcs.some(v => v.table_id === t.id));
        s.selectedTableId = (occupied || d.tables[0]).id;
      }
    }
  }

  function serviceTotals(d, svc) {
    const lines = (d.lines || []).filter(l => l.service_id === svc.id);
    const sell = lines.filter(l => l.state !== 'cancelled');
    const pending = sell.filter(l => l.quantity - l.paid_quantity > 0);
    const served = pending.filter(l => l.state === 'served');
    let itemsSubtotal = 0n;
    for (const x of pending) {
      itemsSubtotal += toBig(unitPrice(x)) * BigInt(x.quantity - x.paid_quantity);
    }
    const fees = toBig(svc.service_fee_vnd) + toBig(svc.packaging_fee_vnd);
    const bills = (d.settlements || []).filter(x => x.service_id === svc.id);
    return { lines, sell, pending, served, itemsSubtotal, fees, grandTotal: itemsSubtotal + fees, bills };
  }

  function servicePlaceLabel(d, svc) {
    if (!svc) return 'Đơn mới';
    if (svc.table_id) {
      const t = (d.tables || []).find(x => x.id === svc.table_id);
      if (t) return `${t.area} · ${t.label}`;
    }
    const q = svc.queue_number ? `#${String(svc.queue_number).padStart(3, '0')}` : '';
    const lbl = svc.counter_label || 'Mang đi';
    return q ? `${q} · ${lbl}` : lbl;
  }

  function lineControls(x, sid, compact = false) {
    const next = NEXT_ACTION[x.state];
    const attempt = `<input type='hidden' name='attempt' value='${e(x.remake_count || 0)}'>`;
    const advBtn = next
      ? form('line', sid, attempt + `<input type='hidden' name='state' value='${next.target}'>` + submitBtn(next.label, true), x.id)
      : '';
    const allowVoid = canVoid();
    const cancelAllowed = !x.paid_quantity && (x.state === 'draft' || (x.state === 'sent' && allowVoid));
    let cancelHtml = '';
    if (cancelAllowed) {
      if (x.state === 'draft') {
        cancelHtml = form('line', sid, attempt + `<input type='hidden' name='state' value='cancelled'><input type='hidden' name='reason' value='Khách đổi ý'>` + submitBtn('Bỏ'), x.id);
      } else {
        cancelHtml = `<details><summary class='btn btn-secondary'>Bỏ món</summary>${form('line', sid, attempt + `<input type='hidden' name='state' value='cancelled'><label>Lý do<input name='reason' required maxlength='240'></label>` + submitBtn('Xác nhận bỏ'), x.id)}</details>`;
      }
    }
    const remedyHtml = !x.paid_quantity && allowVoid && ['preparing', 'ready', 'served'].includes(x.state)
      ? `<details><summary class='btn btn-secondary'>${compact ? 'Trả/Làm lại' : 'Xử lý món'}</summary><div data-remedy-panel>${form('remedy-open', sid, submitBtn('Mở xử lý làm lại / hủy'), x.id)}</div></details>`
      : '';
    const refundable = Number(x.paid_quantity || 0) - Number(x.refunded_quantity || 0);
    const refundHtml = refundable > 0 && allowVoid
      ? `<details><summary class='btn btn-secondary'>Hoàn tiền</summary>${form('refund-paid', sid, `<label>Số phần<input name='quantity' type='number' min='1' max='${e(refundable)}' value='1' required></label><label>Phương thức<select name='method'><option value='cash'>Tiền mặt</option><option value='bank_transfer'>Chuyển khoản</option></select></label><label>Lý do<input name='reason' required maxlength='240'></label>` + submitBtn('Hoàn tiền'), x.id)}</details>`
      : '';
    return `<div class='dining-line-actions'>${advBtn}${cancelHtml}${remedyHtml}${refundHtml}</div>`;
  }

  function remedyForm(info, warehouses, sid, lid) {
    const canRecord = info.items.length > 0 && warehouses.length > 0;
    const options = warehouses.map(w => `<option value='${e(w.id)}'>${e(w.name)}</option>`).join('');
    const itemFields = info.items.map((item, i) => `<label>${e(item.name)} (${e(item.unit)}) · tối đa ${e(item.quantity)}
      <input aria-label='${e(item.name)}' data-remedy-item='${i}' name='waste.${e(item.productId)}' data-unit='${e(item.unit)}'
        type='number' min='0' max='${e(item.quantity)}' step='0.001' required value='${info.items.length <= 20 ? e(item.quantity) : '0'}'></label>`).join('');
    return form('remedy', sid, `<input type='hidden' name='version' value='${e(info.version)}'>
      <label>Xử lý (${e(info.quantity)} phần)<select name='action' required><option value=''>Chọn</option><option value='remake'>Làm lại</option><option value='cancel'>Hủy món</option></select></label>
      <label>Lý do<input name='reason' required maxlength='240'></label>
      <label>Hao hụt<select name='wasteMode' required><option value=''>Chọn</option><option value='none'>Không hao hụt</option>${canRecord ? "<option value='record'>Ghi lượng bỏ</option>" : ''}</select></label>
      ${canRecord ? `<fieldset data-remedy-waste hidden disabled><legend>Kho & định lượng bỏ</legend>
        <label>Kho<select name='warehouseId' required><option value=''>Chọn kho</option>${options}</select></label>
        ${itemFields}</fieldset>` : ''}
      ${submitBtn('Xác nhận', true)}`, lid);
  }

  // ---- Subtab bar ----
  function renderTopBar(model, subtab) {
    const tabs = model === 'cafe'
      ? [
          { id: '', label: 'Quầy' },
          { id: 'kds', label: 'Bar' },
          ...(manager() ? [{ id: 'recipes', label: 'Công thức' }] : []),
        ]
      : [
          { id: '', label: 'Sơ đồ bàn' },
          { id: 'kds', label: 'Bếp / Bar' },
          { id: 'reservations', label: 'Đặt bàn' },
          ...(manager() ? [{ id: 'recipes', label: 'Công thức' }] : []),
        ];
    const title = tabs.find(t => t.id === subtab)?.label || tabs[0].label;
    return `<header class='dining-topbar'>
      <div class='dining-subtabs' role='tablist' aria-label='Phân hệ F&B'>
        <h1>${e(title)}</h1>
        ${tabs.map(t => `<button type='button' role='tab' aria-selected='${subtab === t.id ? 'true' : 'false'}' class='dining-subtab${subtab === t.id ? ' is-active' : ''}' data-dining-subtab='${e(t.id)}'>${e(t.label)}</button>`).join('')}
      </div>
      <div>${form('reload', '', submitBtn('Làm mới'))}</div>
    </header>`;
  }

  // ---- Cafe Workspace (CA-*) ----
  function renderCafeQuay(s, d) {
    const unavailable = new Set(d.unavailableProductIds || []);
    const openSvcs = (d.services || []).filter(v => v.state === 'open');
    const activeSvc = openSvcs.find(v => v.id === s.activeServiceId) || null;
    const heldSvcs = openSvcs.filter(v => v.id !== activeSvc?.id);

    const sourceCatalog = s.product.length && s.queried ? s.product : s.catalog;
    const categories = [...new Set(s.catalog.map(p => (p.category || '').trim()).filter(Boolean))];
    const qNorm = S.fn.normalizeViSearch ? S.fn.normalizeViSearch(s.query) : (s.query || '').toLowerCase();
    const filtered = sourceCatalog.filter(p => {
      if (s.category && (p.category || '').trim() !== s.category) return false;
      if (qNorm) {
        const nameNorm = S.fn.normalizeViSearch ? S.fn.normalizeViSearch(p.name) : p.name.toLowerCase();
        const skuNorm = (p.sku || '').toLowerCase();
        if (!nameNorm.includes(qNorm) && !skuNorm.includes(qNorm)) return false;
      }
      return true;
    });

    const tableChips = s.cafeMode === 'dine_in' && d.tables.length
      ? `<div class='dining-pill-row'>
          <button type='button' class='dining-chip${!s.cafeTableId ? ' is-active' : ''}' data-dining-action='cafe-table' data-table-id=''>Tại quầy</button>
          ${d.tables.map(t => {
            const occ = openSvcs.find(v => v.table_id === t.id);
            return `<button type='button' class='dining-chip${s.cafeTableId === t.id ? ' is-active' : ''}' data-dining-action='cafe-table' data-table-id='${e(t.id)}'>${e(t.label)}${occ ? ' · Đang mở' : ''}</button>`;
          }).join('')}
        </div>`
      : '';

    const drinkCards = filtered.map(p => {
      const noStock = p.inventory_tracked && p.on_hand !== undefined && Number(p.on_hand) <= 0;
      const isOut = unavailable.has(p.id) || noStock;
      const toggle86 = canEditMenu()
        ? `<button type='button' class='dining-86-btn' data-dining-action='toggle-avail' data-product-id='${e(p.id)}' data-unavailable='${unavailable.has(p.id) ? 'true' : 'false'}'>${unavailable.has(p.id) ? 'Mở bán' : 'Hết'}</button>`
        : '';
      const thumbHtml = p.imageUrl && S.fn.productThumb ? S.fn.productThumb(p, 'dining-drink-thumb') : '';
      return `<div class='dining-drink-card${isOut ? ' is-out' : ''}${thumbHtml ? ' has-thumb' : ''}' role='button' tabindex='${isOut ? '-1' : '0'}' data-dining-action='${isOut ? '' : 'cafe-pick'}' data-product-id='${e(p.id)}' aria-disabled='${isOut ? 'true' : 'false'}'>
        ${thumbHtml ? `<div class='dining-drink-main'>${thumbHtml}<div class='dining-drink-body'>` : ''}
        <div class='dining-drink-head'><span class='dining-drink-name'>${e(p.name)}</span>${toggle86}</div>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px'>
          <span class='dining-drink-price'>${e(money(p.sale_price_vnd))}</span>
          ${isOut ? "<span class='badge badge-neutral'>Hết món</span>" : ''}
        </div>
        ${thumbHtml ? `</div></div>` : ''}
      </div>`;
    }).join('');

    const leftPane = `<section class='slink-split-main panel' style='display:grid;gap:12px;align-content:start'>
      <div class='dining-mode-bar' role='group' aria-label='Hình thức phục vụ'>
        ${CAFE_MODES.map(m => `<button type='button' class='dining-mode-btn${s.cafeMode === m.id ? ' is-active' : ''}' data-dining-action='cafe-mode' data-mode='${m.id}'>${e(m.label)}</button>`).join('')}
      </div>
      ${tableChips}
      <div class='dining-search-row'>
        <input class='input' type='search' placeholder='Tìm đồ uống, SKU...' value='${e(s.query || '')}' data-dining-search>
        ${form('search', activeSvc?.id || '', `<input type='hidden' name='query' value='${e(s.query || '')}'>` + submitBtn('Tìm trên kho'))}
      </div>
      ${categories.length ? `<div class='dining-pill-row'>
        <button type='button' class='dining-chip${!s.category ? ' is-active' : ''}' data-dining-action='cat' data-cat=''>Tất cả</button>
        ${categories.map(c => `<button type='button' class='dining-chip${s.category === c ? ' is-active' : ''}' data-dining-action='cat' data-cat='${e(c)}'>${e(c)}</button>`).join('')}
      </div>` : ''}
      <div class='dining-drink-grid'>${drinkCards || "<div class='badge badge-neutral'>Chưa có món phù hợp</div>"}</div>
    </section>`;

    const heldStrip = heldSvcs.length
      ? `<div class='dining-held-strip'>
          <strong>Đơn đang hoãn (${heldSvcs.length})</strong>
          ${heldSvcs.map(h => {
            const tot = serviceTotals(d, h);
            const qtySum = tot.sell.reduce((acc, l) => acc + Number(l.quantity || 0), 0);
            return `<button type='button' class='dining-chip' data-dining-action='resume-service' data-service-id='${e(h.id)}'>${e(servicePlaceLabel(d, h))} · ${qtySum} ly · <span class='dining-tabular'>${e(money(tot.grandTotal))}</span></button>`;
          }).join('')}
        </div>`
      : '';

    let ticketHtml = '';
    if (!activeSvc) {
      const modeName = CAFE_MODES.find(m => m.id === s.cafeMode)?.label || 'Mang đi';
      ticketHtml = `<div class='dining-ticket'>
        <div class='dining-ticket-head'>
          <div><strong>Đơn mới</strong> · <span class='badge badge-info'>${e(modeName)}</span></div>
        </div>
        <div class='dining-total-box'>
          <div class='dining-total-row dining-total-main'><span>Tổng cộng</span><span>0 ₫</span></div>
        </div>
      </div>`;
    } else {
      const t = serviceTotals(d, activeSvc);
      const qBadge = activeSvc.queue_number ? `#${String(activeSvc.queue_number).padStart(3, '0')}` : '#';
      const linesHtml = t.lines.filter(l => l.state !== 'cancelled').map(x => {
        const lineTotal = toBig(unitPrice(x)) * BigInt(x.quantity);
        const mod = menuText(x);
        return `<li class='dining-ticket-line'>
          <div class='dining-line-top'>
            <div>
              <strong>${e(x.item_name)} × ${e(x.quantity)}</strong>
              <div class='dining-line-meta'>
                <span class='badge badge-neutral'>${e(LINE_STATUS[x.state] || x.state)}</span>
                ${mod ? `<span>${e(mod)}</span>` : ''}
                ${x.note ? `<span>${e(x.note)}</span>` : ''}
                ${x.allergy_note ? `<span class='dining-allergy'>Dị ứng: ${e(x.allergy_note)}</span>` : ''}
                ${x.paid_quantity ? `<span class='badge badge-success'>Đã thu ${e(x.paid_quantity)}/${e(x.quantity)}</span>` : ''}
              </div>
            </div>
            <strong class='dining-tabular'>${e(money(lineTotal))}</strong>
          </div>
          ${lineControls(x, activeSvc.id, true)}
        </li>`;
      }).join('');

      const canCancelSvc = !t.sell.some(x => x.state !== 'draft');
      const hasDraft = t.sell.some(x => x.state === 'draft');
      const hasPayable = t.pending.length > 0;
      const canClosePaid = !t.pending.length && t.bills.length > 0;

      ticketHtml = `<div class='dining-ticket'>
        <div class='dining-ticket-head'>
          <div>
            <strong class='dining-tabular' style='font-size:1.05rem'>${e(qBadge)}</strong>
            <span class='badge badge-info'>${e(servicePlaceLabel(d, activeSvc))}</span>
          </div>
          <div style='display:flex;gap:6px;flex-wrap:wrap'>
            <button type='button' class='btn btn-secondary btn-sm' data-dining-action='new-ticket'>+ Đơn mới</button>
            ${canCancelSvc ? form('cancel', activeSvc.id, submitBtn('Hủy đơn')) : ''}
          </div>
        </div>
        <ul class='dining-ticket-lines'>${linesHtml || ''}</ul>
        <div class='dining-total-box'>
          ${t.fees > 0n ? `<div class='dining-total-row'><span>Phụ thu tạm tính</span><span>${e(money(t.fees))}</span></div>` : ''}
          <div class='dining-total-row dining-total-main'><span>Còn phải thu</span><span>${e(money(t.itemsSubtotal))}</span></div>
        </div>
        <div class='dining-action-grid'>
          <button type='button' class='btn btn-secondary' data-dining-action='hold-service' data-service-id='${e(activeSvc.id)}'>Hoãn</button>
          ${hasDraft ? form('send', activeSvc.id, submitBtn('Gửi Bar', !hasPayable)) : ''}
          ${hasPayable ? `<button type='button' class='btn btn-primary' data-dining-action='open-pay-modal' data-service-id='${e(activeSvc.id)}'>Thu tiền</button>` : ''}
          ${canClosePaid ? form('close-paid', activeSvc.id, `<input type='hidden' name='version' value='${e(activeSvc.version)}'>` + submitBtn('Đóng đơn', true)) : ''}
        </div>
      </div>`;
    }

    const rightPane = `<aside class='slink-split-side' style='display:grid;gap:10px;align-content:start'>
      ${heldStrip}
      ${ticketHtml}
    </aside>`;

    return `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  }

  // ---- KDS (Bar / Bếp) ----
  function renderKdsView(s, d, model) {
    const tableMap = new Map((d.tables || []).map(t => [t.id, t]));
    const svcMap = new Map((d.services || []).map(v => [v.id, v]));
    const stationFilter = model === 'cafe' ? 'all' : s.kdsStation;
    const activeLines = (d.lines || []).filter(l => {
      if (!['sent', 'preparing', 'ready'].includes(l.state)) return false;
      if (stationFilter !== 'all' && l.station !== stationFilter) return false;
      return true;
    });

    const cols = [
      { key: 'sent', title: 'Chờ làm' },
      { key: 'preparing', title: 'Đang làm' },
      { key: 'ready', title: 'Xong' },
    ];

    const gridHtml = `<div class='dining-kds-grid'>
      ${cols.map(col => {
        const items = activeLines.filter(l => l.state === col.key);
        return `<section class='dining-kds-col'>
          <h2><span>${e(col.title)}</span><span class='badge badge-neutral dining-tabular'>${items.length}</span></h2>
          ${items.map(x => {
            const svc = svcMap.get(x.service_id);
            const tab = tableMap.get(svc?.table_id);
            const place = tab ? `${tab.area} · ${tab.label}` : (svc?.queue_number ? `#${String(svc.queue_number).padStart(3, '0')} · ${svc.counter_label || 'Quầy'}` : (svc?.counter_label || 'Mang đi'));
            const mod = menuText(x);
            return `<article class='dining-kds-card'>
              <div style='display:flex;justify-content:space-between;gap:6px;align-items:center'>
                <strong>${e(place)}</strong>
                <span class='badge badge-info'>${e(STATIONS[x.station] || x.station)}${x.course_name && x.course_name !== 'main' ? ' · ' + e(COURSES[x.course_name] || x.course_name) : ''}</span>
              </div>
              <div><strong>${e(x.item_name)} × ${e(x.quantity)}</strong></div>
              ${mod || x.note || x.seat_label || x.allergy_note || x.remake_count ? `<div class='dining-line-meta'>
                ${mod ? `<span>${e(mod)}</span>` : ''}
                ${x.seat_label ? `<span>Ghế ${e(x.seat_label)}</span>` : ''}
                ${x.note ? `<span>${e(x.note)}</span>` : ''}
                ${x.allergy_note ? `<span class='dining-allergy'>Dị ứng: ${e(x.allergy_note)}</span>` : ''}
                ${x.remake_count ? `<span class='badge badge-warning'>Làm lại #${e(x.remake_count)}</span>` : ''}
              </div>` : ''}
              <div class='dining-line-actions'>
                ${lineControls(x, x.service_id, true)}
                ${form(x.station === 'kitchen' ? 'reprint-kitchen' : 'reprint-bar', x.service_id, submitBtn('In lại phiếu'))}
              </div>
            </article>`;
          }).join('') || "<div class='badge badge-neutral'>Trống</div>"}
        </section>`;
      }).join('')}
    </div>`;

    const stationTabs = model === 'restaurant'
      ? `<div class='dining-pill-row'>
          ${[['all', 'Tất cả'], ['kitchen', 'Bếp'], ['bar', 'Bar']].map(([id, lbl]) =>
            `<button type='button' class='dining-chip${s.kdsStation === id ? ' is-active' : ''}' data-dining-action='kds-station' data-station='${id}'>${e(lbl)}</button>`).join('')}
        </div>`
      : '';

    const servedLines = model === 'restaurant'
      ? (d.lines || []).filter(l => l.state === 'served' && !l.paid_quantity && (stationFilter === 'all' || l.station === stationFilter))
      : [];
    const servedSection = servedLines.length && canVoid()
      ? `<section class='panel' style='display:grid;gap:8px'>
          <details><summary><strong>Món đã phục vụ — Làm lại / Trả món (${servedLines.length})</strong></summary>
            <div class='dining-res-list' style='margin-top:8px'>
              ${servedLines.map(x => {
                const svc = svcMap.get(x.service_id);
                return `<div class='dining-res-card'>
                  <div><strong>${e(servicePlaceLabel(d, svc))} · ${e(x.item_name)} × ${e(x.quantity)}</strong></div>
                  ${lineControls(x, x.service_id, true)}
                </div>`;
              }).join('')}
            </div>
          </details>
        </section>`
      : '';

    const remedies = (d.remedies || []).length
      ? `<section class='panel' style='display:grid;gap:6px'>
          <details><summary><strong>Xử lý món gần đây (${d.remedies.length})</strong></summary>
            <ul>${d.remedies.map(x => `<li><strong>${x.action === 'remake' ? 'Làm lại' : 'Hủy'} · ${e(x.itemName)} × ${e(x.quantity)}</strong> · ${e(x.reason)}${x.wasteId ? ' · Hao hụt ' + e(x.wasteId.slice(0, 8)) : ''} · ${e(S.fn.humanDate(x.occurredAt, true))}</li>`).join('')}</ul>
          </details>
        </section>`
      : '';

    return `<div style='display:grid;gap:12px'>${stationTabs}${gridHtml}${servedSection}${remedies}</div>`;
  }

  // ---- Restaurant Table Map (NH-*) ----
  function renderRestaurantTables(s, d) {
    const openByTable = new Map((d.services || []).filter(v => v.state === 'open' && v.table_id).map(v => [v.table_id, v]));
    const reservedByTable = new Map();
    for (const r of s.resData?.reservations || []) {
      if (r.status === 'booked' && r.table_id && !reservedByTable.has(r.table_id)) {
        reservedByTable.set(r.table_id, r);
      }
    }
    const zones = [...new Set((d.tables || []).map(t => t.area).filter(Boolean))];
    const visibleTables = (d.tables || []).filter(t => !s.zoneFilter || t.area === s.zoneFilter);
    const takeawayOpen = (d.services || []).filter(v => v.state === 'open' && v.service_kind === 'takeaway');

    const selectedTakeaway = takeawayOpen.find(v => v.id === s.activeServiceId) || null;
    const selectedTable = !selectedTakeaway ? ((d.tables || []).find(t => t.id === s.selectedTableId) || null) : null;

    const tableGrid = visibleTables.map(t => {
      const occ = openByTable.get(t.id);
      const res = !occ ? reservedByTable.get(t.id) : null;
      const isSelected = selectedTable?.id === t.id;
      let cls = 'dining-table-card';
      let statusBadge = `<span class='badge badge-neutral'>Trống</span>`;
      let bodyLine = `<span class='dining-tabular'>${e(t.capacity)} chỗ</span>`;
      if (occ) {
        cls += ' is-occupied';
        const tot = serviceTotals(d, occ);
        statusBadge = `<span class='badge badge-warning'>Có khách</span>`;
        bodyLine = `<div style='display:flex;justify-content:space-between;gap:6px'><span class='dining-tabular'>${e(occ.party_size)}/${e(t.capacity)} khách</span><strong class='dining-tabular'>${e(money(tot.grandTotal))}</strong></div>`;
      } else if (res) {
        cls += ' is-reserved';
        statusBadge = `<span class='badge badge-info'>Đã đặt</span>`;
        bodyLine = `<span>${e(res.customer_name)} · ${e(res.party_size)} khách</span>`;
      }
      if (isSelected) cls += ' is-selected';
      return `<button type='button' class='${cls}' data-dining-action='select-table' data-table-id='${e(t.id)}'>
        <div class='dining-table-head'><span>${e(t.label)}</span>${statusBadge}</div>
        <div style='font-size:12px;color:var(--muted,#64748b)'>${e(t.area)}</div>
        <div style='font-size:13px'>${bodyLine}</div>
      </button>`;
    }).join('');

    const leftPane = `<section class='slink-split-main panel' style='display:grid;gap:12px;align-content:start'>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
        <div class='dining-pill-row'>
          <button type='button' class='dining-chip${!s.zoneFilter ? ' is-active' : ''}' data-dining-action='zone' data-zone=''>Tất cả (${(d.tables || []).length})</button>
          ${zones.map(z => `<button type='button' class='dining-chip${s.zoneFilter === z ? ' is-active' : ''}' data-dining-action='zone' data-zone='${e(z)}'>${e(z)}</button>`).join('')}
        </div>
        <div style='display:flex;gap:6px;flex-wrap:wrap'>
          ${form('open-takeaway', '', "<input type='hidden' name='counterLabel' value='Mang đi'><input type='hidden' name='partySize' value='1'>" + submitBtn('+ Mang đi'))}
          ${manager() ? `<button type='button' class='btn btn-secondary' data-dining-action='open-add-table'>+ Thêm bàn</button>` : ''}
        </div>
      </div>
      <div class='dining-table-grid'>${tableGrid || "<div class='badge badge-neutral'>Chưa có bàn</div>"}</div>
      ${takeawayOpen.length ? `<div style='display:grid;gap:6px'>
        <strong>Mang đi (${takeawayOpen.length})</strong>
        <div class='dining-pill-row'>
          ${takeawayOpen.map(v => {
            const tot = serviceTotals(d, v);
            return `<button type='button' class='dining-chip${selectedTakeaway?.id === v.id ? ' is-active' : ''}' data-dining-action='select-takeaway' data-service-id='${e(v.id)}'>${e(servicePlaceLabel(d, v))} · <span class='dining-tabular'>${e(money(tot.grandTotal))}</span></button>`;
          }).join('')}
        </div>
      </div>` : ''}
    </section>`;

    let rightHtml = '';
    const activeSvc = selectedTakeaway || (selectedTable ? openByTable.get(selectedTable.id) : null);

    if (!selectedTable && !selectedTakeaway) {
      rightHtml = `<div class='dining-ticket'><strong>Chọn bàn để thao tác</strong></div>`;
    } else if (selectedTable && !activeSvc) {
      const res = reservedByTable.get(selectedTable.id);
      rightHtml = `<div class='dining-ticket'>
        <div class='dining-ticket-head'>
          <div><strong>${e(selectedTable.area)} · ${e(selectedTable.label)}</strong></div>
          <span class='badge badge-neutral'>Trống · ${e(selectedTable.capacity)} chỗ</span>
        </div>
        ${res ? `<div style='display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:#eff6ff'>
          <span><strong>${e(res.customer_name)}</strong> · ${e(res.party_size)} khách</span>
          <button type='button' class='btn btn-primary btn-sm' data-dining-action='res-seat' data-res-id='${e(res.id)}' data-table-id='${e(selectedTable.id)}'>Nhận bàn đặt</button>
        </div>` : ''}
        ${form('open', '', `<input type='hidden' name='tableId' value='${e(selectedTable.id)}'>
          <label>Số khách<input name='partySize' type='number' min='1' max='${e(selectedTable.capacity)}' value='2' required></label>
          ` + submitBtn('Mở bàn', true))}
      </div>`;
    } else if (activeSvc) {
      const t = serviceTotals(d, activeSvc);
      const place = servicePlaceLabel(d, activeSvc);
      const unavailable = new Set(d.unavailableProductIds || []);
      const catalogList = s.product.length && s.queried ? s.product : s.catalog;
      const options = catalogList.map(p => `<option value='${e(p.id)}'>${e(p.name)} · ${e(money(p.sale_price_vnd))}${unavailable.has(p.id) ? ' · [Hết món]' : ''}</option>`).join('');

      const addDrawer = s.showAddDrawer
        ? `<div style='padding:10px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:#f8fafc;display:grid;gap:8px'>
            ${form('search', activeSvc.id, `<label>Tìm món<input name='query' value='${e(s.query || '')}' maxlength='80' placeholder='Tên món...'></label>` + submitBtn('Tìm'))}
            ${options ? form('line-add', activeSvc.id, `
              <label>Món<select name='productId' required><option value=''>Chọn món</option>${options}</select></label>
              <div data-menu-picks></div>
              <label>Số phần<input name='quantity' type='number' value='1' required min='1' max='999'></label>
              <label>Trạm<select name='station'><option value='kitchen'>Bếp</option><option value='bar'>Bar</option></select></label>
              <label>Đợt món<select name='courseName'><option value='main'>Món chính</option><option value='starter'>Khai vị</option><option value='dessert'>Tráng miệng</option><option value='drink'>Đồ uống</option></select></label>
              <details style='width:100%'><summary>Ghế · Dị ứng · Gram · Ghi chú</summary>
                <div class='lodging-form' style='margin-top:6px'>
                  <label>Ghế<input name='seatLabel' maxlength='30'></label>
                  <label>Dị ứng<input name='allergyNote' maxlength='160'></label>
                  <label>Gram<input name='weightGrams' type='number' min='1' max='500000'></label>
                  <label>Ghi chú<input name='note' maxlength='240'></label>
                </div>
              </details>
              ` + submitBtn('Thêm món', true)) : "<span class='badge badge-neutral'>Chưa có món phù hợp</span>"}
          </div>`
        : '';

      const linesHtml = t.lines.filter(l => l.state !== 'cancelled').map(x => {
        const lineTotal = toBig(unitPrice(x)) * BigInt(x.quantity);
        const mod = menuText(x);
        return `<li class='dining-ticket-line'>
          <div class='dining-line-top'>
            <div>
              <strong>${e(x.item_name)} × ${e(x.quantity)}</strong>
              <div class='dining-line-meta'>
                <span class='badge badge-neutral'>${e(COURSES[x.course_name] || 'Món chính')}</span>
                <span class='badge badge-info'>${e(STATIONS[x.station] || x.station)}</span>
                <span class='badge badge-neutral'>${e(LINE_STATUS[x.state] || x.state)}</span>
                ${x.seat_label ? `<span>Ghế ${e(x.seat_label)}</span>` : ''}
                ${x.weight_grams ? `<span>${e(x.weight_grams)}g</span>` : ''}
                ${mod ? `<span>${e(mod)}</span>` : ''}
                ${x.note ? `<span>${e(x.note)}</span>` : ''}
                ${x.allergy_note ? `<span class='dining-allergy'>Dị ứng: ${e(x.allergy_note)}</span>` : ''}
                ${x.paid_quantity ? `<span class='badge badge-success'>Đã thu ${e(x.paid_quantity)}/${e(x.quantity)}</span>` : ''}
              </div>
            </div>
            <strong class='dining-tabular'>${e(money(lineTotal))}</strong>
          </div>
          ${lineControls(x, activeSvc.id)}
        </li>`;
      }).join('');

      const hasDraft = t.sell.some(x => x.state === 'draft');
      const canCancelSvc = !t.sell.some(x => x.state !== 'draft');
      const canClosePaid = !t.pending.length && t.bills.length > 0;
      const canPay = t.served.length > 0 || canClosePaid;

      rightHtml = `<div class='dining-ticket'>
        <div class='dining-ticket-head'>
          <div>
            <strong style='font-size:1.05rem'>${e(place)}</strong>
            <span class='badge badge-warning'>${e(activeSvc.party_size)} khách</span>
          </div>
          <div style='display:flex;gap:6px;flex-wrap:wrap'>
            <button type='button' class='btn btn-primary btn-sm' data-dining-action='toggle-add-drawer'>${s.showAddDrawer ? 'Đóng chọn món' : '+ Thêm món'}</button>
            ${canCancelSvc ? form('cancel', activeSvc.id, submitBtn('Hủy bàn')) : ''}
          </div>
        </div>
        ${addDrawer}
        <ul class='dining-ticket-lines'>${linesHtml || ''}</ul>
        <div class='dining-total-box'>
          ${t.fees > 0n ? `<div class='dining-total-row'><span>Phụ thu tạm tính</span><span>${e(money(t.fees))}</span></div>` : ''}
          <div class='dining-total-row dining-total-main'><span>Còn phải thu</span><span>${e(money(t.itemsSubtotal))}</span></div>
        </div>
        <div class='dining-action-grid'>
          ${hasDraft ? form('send', activeSvc.id, submitBtn('Gửi Bếp/Bar', !canPay)) : ''}
          ${selectedTable ? `<button type='button' class='btn btn-secondary' data-dining-action='open-move-merge' data-service-id='${e(activeSvc.id)}'>Chuyển / Gộp</button>` : ''}
          ${t.served.length || t.itemsSubtotal > 0n ? `<button type='button' class='btn btn-secondary' data-dining-action='open-split-modal' data-service-id='${e(activeSvc.id)}'>Tách bill</button>` : ''}
          <button type='button' class='btn btn-secondary' data-dining-action='open-proforma-modal' data-service-id='${e(activeSvc.id)}'>Tạm tính</button>
          ${canClosePaid ? form('close-paid', activeSvc.id, `<input type='hidden' name='version' value='${e(activeSvc.version)}'>` + submitBtn('Đóng bàn', true)) : ''}
          ${t.pending.length ? `<button type='button' class='btn btn-primary' data-dining-action='open-pay-modal' data-service-id='${e(activeSvc.id)}'>Thanh toán</button>` : ''}
        </div>
      </div>`;
    }

    return `<div class='slink-split'>${leftPane}<aside class='slink-split-side'>${rightHtml}</aside></div>`;
  }

  // ---- Reservations View (NH-03..NH-06) ----
  function renderReservationsView(s, d) {
    const all = s.resData?.reservations || [];
    const list = all.filter(r => {
      if (s.resFilter === 'all') return true;
      if (s.resFilter === 'closed') return ['cancelled', 'no_show'].includes(r.status);
      return r.status === s.resFilter;
    });

    const filters = [
      ['all', `Tất cả (${all.length})`],
      ['booked', 'Đã đặt'],
      ['waitlist', 'Danh sách chờ'],
      ['seated', 'Đã vào bàn'],
      ['closed', 'Hủy / Không đến'],
    ];

    const freeTables = (d.tables || []).filter(t => !(d.services || []).some(v => v.state === 'open' && v.table_id === t.id));

    return `<div style='display:grid;gap:12px'>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
        <div class='dining-pill-row'>
          ${filters.map(([id, lbl]) => `<button type='button' class='dining-chip${s.resFilter === id ? ' is-active' : ''}' data-dining-action='res-filter' data-filter='${id}'>${e(lbl)}</button>`).join('')}
        </div>
        <button type='button' class='btn btn-primary' data-dining-action='open-res-modal'>+ Đặt bàn / Chờ bàn</button>
      </div>
      <div class='dining-res-list'>
        ${list.map(r => {
          const canAct = ['booked', 'waitlist'].includes(r.status);
          const seatTableSelect = canAct && !r.table_id
            ? `<select class='input' data-res-table-for='${e(r.id)}' aria-label='Chọn bàn'>
                <option value=''>Chọn bàn</option>
                ${freeTables.map(t => `<option value='${e(t.id)}'>${e(t.area)} · ${e(t.label)} (${e(t.capacity)})</option>`).join('')}
              </select>`
            : '';
          return `<article class='dining-res-card'>
            <div style='display:grid;gap:4px'>
              <div>
                <strong>${e(r.customer_name)}</strong>
                ${r.customer_phone ? ` · <span class='dining-tabular'>${e(r.customer_phone)}</span>` : ''}
                · <span class='badge badge-info dining-tabular'>${e(r.party_size)} khách</span>
                <span class='badge ${r.status === 'seated' ? 'badge-success' : r.status === 'booked' ? 'badge-info' : r.status === 'waitlist' ? 'badge-warning' : 'badge-neutral'}'>${e(RES_STATUS[r.status] || r.status)}</span>
              </div>
              <div class='dining-line-meta'>
                <span>${e(S.fn.humanDate(r.reserved_for, true))}</span>
                <span>${r.table_label ? `${e(r.area)} · ${e(r.table_label)}` : 'Chưa xếp bàn'}</span>
                ${r.deposit_vnd && r.deposit_vnd !== '0' ? `<span class='badge badge-success dining-tabular'>Cọc ${e(money(r.deposit_vnd))}</span>` : ''}
                ${r.notes ? `<span>${e(r.notes)}</span>` : ''}
              </div>
            </div>
            ${canAct ? `<div style='display:flex;gap:6px;flex-wrap:wrap;align-items:center'>
              ${seatTableSelect}
              <button type='button' class='btn btn-primary btn-sm' data-dining-action='res-seat' data-res-id='${e(r.id)}' data-table-id='${e(r.table_id || '')}'>Nhận bàn</button>
              <button type='button' class='btn btn-secondary btn-sm' data-dining-action='res-noshow' data-res-id='${e(r.id)}'>Không đến</button>
              <button type='button' class='btn btn-secondary btn-sm' data-dining-action='res-cancel' data-res-id='${e(r.id)}'>Hủy</button>
            </div>` : ''}
          </article>`;
        }).join('') || "<div class='panel'><span class='badge badge-neutral'>Chưa có lịch đặt bàn</span></div>"}
      </div>
    </div>`;
  }

  // ---- Recipes, Menu Options, Waste & History ----
  function recipeRow(x = {}, list = []) {
    const found = new Map(list.map(p => [p.id, p]));
    if (x.id && !found.has(x.id)) found.set(x.id, x);
    const options = [...found.values()].map(p => `<option value='${e(p.id)}'${p.id === x.id ? ' selected' : ''}>${e(p.name)} · ${e(p.unit)}</option>`).join('');
    const q = x.milli ? String(BigInt(x.milli) / 1000n) + '.' + String(BigInt(x.milli) % 1000n).padStart(3, '0') : '';
    return `<div class='lodging-form' data-recipe-row><label>Nguyên liệu<select name='ingredient' required><option value=''>Chọn</option>${options}</select></label>
      <label>Lượng / 1 phần<input name='quantity' required type='number' min='0.001' step='0.001' max='9999999.999' value='${e(q)}'></label>
      <button type='button' class='btn btn-secondary' data-recipe-remove>Bỏ</button></div>`;
  }

  function menuProductOptions(list, chosen = {}) {
    const found = new Map(list.map(p => [p.id, p.name]));
    if (chosen.productId && !found.has(chosen.productId)) found.set(chosen.productId, chosen.productName || 'SKU');
    return "<option value=''>Không liên kết SKU</option>" + [...found].map(([id, name]) =>
      `<option value='${e(id)}'${id === chosen.productId ? ' selected' : ''}>${e(name)}</option>`).join('');
  }

  function renderChoice(choice, list) {
    return `<div class='lodging-form' data-menu-choice><label>Lựa chọn<input data-choice-label maxlength='60' required value='${e(choice.label || '')}'></label>
      <label>SKU<select data-choice-product>${menuProductOptions(list, choice)}</select></label>
      <button type='button' class='btn btn-secondary' data-menu-action='remove-choice'>Bỏ</button></div>`;
  }

  function renderMenuGroup(group, list) {
    const kinds = [['size', 'Kích cỡ'], ['single', 'Chọn một'], ['multiple', 'Chọn nhiều topping']];
    return `<fieldset data-menu-group><legend>Nhóm tùy chọn</legend><div class='lodging-form'>
      <label>Tên nhóm<input data-group-label maxlength='60' required value='${e(group.name || '')}'></label>
      <label>Loại<select data-group-kind>${kinds.map(([k, n]) => `<option value='${k}'${(group.kind || 'single') === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Tối thiểu<input data-group-min type='number' min='0' max='8' required value='${e(group.min ?? 1)}'></label>
      <label>Tối đa<input data-group-max type='number' min='1' max='8' required value='${e(group.max ?? 1)}'></label></div>
      <div data-menu-choices>${(group.choices || [{}]).map(x => renderChoice(x, list)).join('')}</div>
      <button type='button' class='btn btn-secondary' data-menu-action='choice'>+ Lựa chọn</button>
      <button type='button' class='btn btn-secondary' data-menu-action='remove-group'>Bỏ nhóm</button></fieldset>`;
  }

  function wasteRow(products) {
    return `<div class='lodging-form' data-waste-row><label>Nguyên liệu<select name='ingredient' required>
      <option value=''>Chọn</option>${products.map(p => `<option value='${e(p.id)}' data-unit='${e(p.unit)}'>${e(p.name)} · ${e(p.unit)}</option>`).join('')}</select></label>
      <label>Lượng bỏ<input name='quantity' type='number' min='0.001' step='0.001' required></label>
      <button type='button' class='btn btn-secondary' data-waste-remove>Bỏ</button></div>`;
  }

  function renderRecipesView(s, d) {
    if (!manager()) return '';
    const subTabs = [
      ['recipes', 'Định lượng'],
      ['menu', 'Tùy chọn món'],
      ['waste', 'Hao hụt'],
      ['history', 'Đơn 24h'],
    ];
    const nav = `<div class='dining-pill-row'>
      ${subTabs.map(([id, lbl]) => `<button type='button' class='dining-chip${s.recipeTab === id ? ' is-active' : ''}' data-dining-action='recipe-tab' data-tab='${id}'>${e(lbl)}</button>`).join('')}
    </div>`;

    let body = '';
    if (s.recipeTab === 'recipes') {
      const dishOptions = (s.recipeProducts || []).filter(p => (!p.inventory_tracked && !p.serial_tracked && !p.batch_tracked) || p.id === s.recipe?.productId)
        .map(p => `<option value='${e(p.id)}'>${e(p.name)}</option>`).join('');
      const r = s.recipe, list = s.recipeStock || [];
      body = `<section class='panel' style='display:grid;gap:12px'>
        ${form('recipe-find', '', `<label>Tìm món<input name='query' maxlength='80' value='${e(s.recipeQuery || '')}'></label>` + submitBtn('Tìm món'))}
        ${dishOptions ? form('recipe-open', '', `<label>Món<select name='productId' required>${dishOptions}</select></label>` + submitBtn('Mở công thức')) : ''}
        ${r ? `<h3>${e(r.name)} · v${e(r.version)}</h3>` + form('recipe-save', '', `
          <div class='lodging-form'><label>Tìm nguyên liệu kho<input name='ingredientQuery' maxlength='80' value='${e(s.recipeStockQuery || '')}'></label>
          <button type='button' class='btn btn-secondary' data-recipe-search>Tìm nguyên liệu</button></div>
          <p data-recipe-lookup role='status'></p>
          <div data-recipe-rows>${r.components.map(x => recipeRow(x, list)).join('')}</div>
          <button type='button' class='btn btn-secondary' data-recipe-add>+ Dòng nguyên liệu</button>
          ${submitBtn('Lưu công thức', true)}`) : ''}
      </section>`;
    } else if (s.recipeTab === 'menu') {
      const m = s.menuEditor;
      const options = (s.menuRoots || []).map(x => `<option value='${e(x.id)}'${x.id === m?.productId ? ' selected' : ''}>${e(x.name)}</option>`).join('');
      body = `<section class='panel' style='display:grid;gap:12px'>
        ${form('menu-find', '', `<label>Tìm món gốc<input name='query' maxlength='80' value='${e(s.menuQuery || '')}'></label>` + submitBtn('Tìm món'))}
        ${options ? form('menu-open', '', `<label>Món gốc<select name='productId' required>${options}</select></label>` + submitBtn('Mở cấu hình')) : ''}
        ${m ? `<h3>${e(m.name)} · v${e(m.version)}</h3>` + form('menu-save', '', `
          <div class='lodging-form'><label>Tìm SKU liên kết<input name='skuQuery' maxlength='80'></label>
          <button type='button' class='btn btn-secondary' data-menu-action='search'>Tìm SKU</button></div>
          <p data-menu-status role='status'></p>
          <div data-menu-groups>${m.groups.map(g => renderMenuGroup(g, s.menuSKUs || [])).join('')}</div>
          <button type='button' class='btn btn-secondary' data-menu-action='group'>+ Nhóm tùy chọn</button>${submitBtn('Lưu cấu hình', true)}`) : ''}
      </section>`;
    } else if (s.recipeTab === 'waste') {
      const current = s.wasteData?.warehouse;
      const warehouses = (s.wasteWarehouses || []).map(w => `<option value='${e(w.id)}'${current?.id === w.id ? ' selected' : ''}>${e(w.name)}</option>`).join('');
      const list = s.wasteData?.entries.map(entry => `<li><strong>${e(entry.reasonLabel)}</strong> · ${e(S.fn.humanDate(entry.occurredAt, true))} · ${e(entry.id.slice(0, 8))}<ul>${entry.items.map(x => `<li>${e(x.name)}: −${e(x.quantity)} ${e(x.unit)}</li>`).join('')}</ul></li>`).join('');
      body = `<section class='panel' style='display:grid;gap:12px'>
        ${warehouses ? form('waste-warehouse', '', `<label>Kho<select name='warehouseId' required>${warehouses}</select></label>` + submitBtn('Chọn kho')) : form('waste-load', '', submitBtn('Tải danh sách kho'))}
        ${current ? `<h3>${e(current.name)}</h3>` + form('waste-save', '', `
          <label>Lý do<select name='reason' required><option value=''>Chọn</option>${WASTE_REASONS.map(([id, lbl]) => `<option value='${id}'>${e(lbl)}</option>`).join('')}</select></label>
          <label>Ghi chú<input name='note' maxlength='240'></label>
          <div class='lodging-form'><label>Tìm nguyên liệu<input name='wasteQuery' maxlength='80'></label><button type='button' class='btn btn-secondary' data-waste-search>Tìm</button></div>
          <p data-waste-lookup role='status'></p><div data-waste-rows></div>
          <button type='button' class='btn btn-secondary' data-waste-add>+ Dòng hao hụt</button>${submitBtn('Ghi hao hụt', true)}`) + (list ? `<ul>${list}</ul>` : '') : ''}
      </section>`;
    } else {
      const tableMap = new Map((d.tables || []).map(t => [t.id, t]));
      const svcMap = new Map((d.services || []).map(v => [v.id, v]));
      const settled = new Set((d.settlements || []).map(v => v.service_id));
      const rows = (d.settlements || []).map(v => {
        const svc = svcMap.get(v.service_id);
        const place = tableMap.get(svc?.table_id)?.label || svc?.counter_label || 'Mang đi';
        return `<li><strong>${e(place)} · ${e(v.order_number)}</strong> · <span class='dining-tabular'>${e(money(v.total_vnd))}</span>${v.status === 'voided' ? ' · Đã hủy' : ''}</li>`;
      }).join('') + (d.services || []).filter(v => v.state === 'closed' && !settled.has(v.id)).map(v => `<li>${e(tableMap.get(v.table_id)?.label || v.counter_label || 'Mang đi')} · ${e(v.order_number || '')}</li>`).join('');
      body = `<section class='panel'>${rows ? `<ul>${rows}</ul>` : "<span class='badge badge-neutral'>Chưa có đơn trong 24h</span>"}</section>`;
    }

    return `<div style='display:grid;gap:12px'>${nav}${body}</div>`;
  }

  // ---- Modals ----
  async function openCafeModifierModal(product) {
    const s = state();
    let menu = s.menuCache.get(product.id);
    S.fn.showModal(product.name, money(product.sale_price_vnd), "<p role='status'>Đang tải...</p>", '');
    if (!menu) {
      try {
        const res = await S.fn.apiRequest(base(s) + '/dining/menu/' + encodeURIComponent(product.id));
        menu = res.menu;
        s.menuCache.set(product.id, menu);
      } catch (err) {
        S.fn.showModal(product.name, '', `<p role='alert'>${e(err.message)}</p>`, '');
        return;
      }
    }
    if (S.dom.modal.hidden || S.state.page !== 'dining') return;

    const groupsHtml = (menu.groups || []).map(g => {
      if (g.kind === 'multiple') {
        return `<div class='dining-mod-group' data-order-group data-min='${g.min}' data-max='${g.max}'>
          <strong>${e(g.name)} (${g.min}–${g.max})</strong>
          <div class='dining-mod-options'>
            ${g.choices.map(o => `<label class='dining-mod-opt${o.available ? '' : ' is-disabled'}'>
              <input type='checkbox' name='menuChoice' value='${e(o.id)}' data-add-price='${e(o.price)}'${o.available ? '' : ' disabled'}>
              <span>${e(o.label)} +${e(money(o.price))}</span>
            </label>`).join('')}
          </div>
        </div>`;
      }
      const isSize = g.kind === 'size';
      const firstAvail = g.choices.find(o => o.available)?.id || '';
      const optionalNone = g.min === 0
        ? `<label class='dining-mod-opt'><input type='radio' name='menuGroup_${e(g.id)}' value='' checked><span>Không chọn</span></label>`
        : '';
      return `<div class='dining-mod-group'>
        <strong>${e(g.name)}${g.min > 0 ? ' *' : ''}</strong>
        <div class='dining-mod-options'>
          ${optionalNone}
          ${g.choices.map(o => `<label class='dining-mod-opt${o.available ? '' : ' is-disabled'}'>
            <input type='radio' name='menuGroup_${e(g.id)}' value='${e(o.id)}'
              data-${isSize ? 'base' : 'add'}-price='${e(o.price)}'
              ${g.min > 0 && o.id === firstAvail ? 'checked' : ''}
              ${o.available ? '' : 'disabled'} ${g.min > 0 ? 'required' : ''}>
            <span>${e(o.label)}${o.productId ? ' · ' + (isSize ? '' : '+') + e(money(o.price)) : ''}</span>
          </label>`).join('')}
        </div>
      </div>`;
    }).join('');

    const groupNamesLower = (menu.groups || []).map(g => (g.name || '').toLowerCase());
    const hasSugar = groupNamesLower.some(n => n.includes('đường'));
    const hasIce = groupNamesLower.some(n => n.includes('đá'));
    const hasMilk = groupNamesLower.some(n => n.includes('sữa'));

    const quickGroup = (name, field, opts) => `<div class='dining-mod-group'>
      <strong>${e(name)}</strong>
      <div class='dining-mod-options'>
        ${opts.map((opt, idx) => `<label class='dining-mod-opt'><input type='radio' name='${field}' value='${e(opt)}'${idx === 0 ? ' checked' : ''}><span>${e(opt)}</span></label>`).join('')}
      </div>
    </div>`;

    const body = `<form data-dining='cafe-add' data-product='${e(product.id)}' data-menu-version='${e(menu.version)}' class='dining-inline-form'>
      ${groupsHtml}
      ${!hasSugar ? quickGroup('Đường', 'quickSugar', ['', '100% đường', '70% đường', '50% đường', '0% đường'].map(x => x || 'Mặc định')) : ''}
      ${!hasIce ? quickGroup('Đá', 'quickIce', ['', 'Bình thường', 'Ít đá', 'Không đá', 'Nóng'].map(x => x || 'Mặc định')) : ''}
      ${!hasMilk ? quickGroup('Sữa thay thế', 'quickMilk', ['', 'Sữa yến mạch', 'Sữa hạnh nhân', 'Sữa đậu nành'].map(x => x || 'Mặc định')) : ''}
      <label>Ghi chú cốc<input class='input' name='cupNote' maxlength='140' placeholder='Ít bọt, mang kèm ống hút...'></label>
      <label>Cảnh báo dị ứng<input class='input' name='allergyNote' maxlength='160' placeholder='Dị ứng sữa, đậu phộng...'></label>
      <div style='display:flex;gap:10px;align-items:end;flex-wrap:wrap'>
        <label style='flex:1 1 110px'>Số ly<input class='input' name='quantity' type='number' min='1' max='999' value='1' required></label>
        <label style='flex:1 1 120px'>Trạm<select class='input' name='station'><option value='bar'>Bar</option><option value='kitchen'>Bếp</option></select></label>
      </div>
      <div class='dining-total-row dining-total-main'><span>Thành tiền</span><span data-cafe-mod-total data-base='${e(menu.price)}'>${e(money(menu.price))}</span></div>
      ${submitBtn('Thêm vào đơn', true)}
    </form>`;

    S.fn.showModal(product.name, '', body, '');
    const modalForm = S.dom.modal.querySelector("form[data-dining='cafe-add']");
    if (modalForm) updateCafeModalPrice(modalForm);
  }

  function updateCafeModalPrice(f) {
    const out = f.querySelector('[data-cafe-mod-total]');
    if (!out) return;
    const baseRadio = f.querySelector('input[data-base-price]:checked');
    let unit = toBig(baseRadio ? baseRadio.dataset.basePrice : out.dataset.base);
    for (const inp of f.querySelectorAll('input[data-add-price]:checked')) {
      unit += toBig(inp.dataset.addPrice);
    }
    const qty = Math.max(1, Number(f.elements.quantity?.value || 1));
    out.textContent = money(unit * BigInt(qty));
  }

  function openPaymentModal(sid) {
    const s = state(), d = s.data;
    const svc = (d?.services || []).find(v => v.id === sid);
    if (!svc) return;
    const t = serviceTotals(d, svc);
    const model = currentModel();
    const payableTotal = model === 'cafe'
      ? t.pending.reduce((acc, x) => acc + toBig(unitPrice(x)) * BigInt(x.quantity - x.paid_quantity), 0n)
      : t.served.reduce((acc, x) => acc + toBig(unitPrice(x)) * BigInt(x.quantity - x.paid_quantity), 0n);

    if (payableTotal <= 0n && t.pending.length > 0 && model === 'restaurant') {
      S.fn.toast('Chưa có món đã phục vụ', 'Đánh dấu món đã phục vụ ở Bếp/Bar hoặc trên đơn trước khi thu.', 'error');
      return;
    }

    const unservedCount = t.pending.length - t.served.length;
    const body = `<form data-dining='pay' data-service='${e(sid)}' data-pay-total='${e(payableTotal)}' class='dining-inline-form'>
      <input type='hidden' name='version' value='${e(svc.version)}'>
      <input type='hidden' name='payMode' value='cash'>
      <div class='dining-total-row'><span>${e(servicePlaceLabel(d, svc))}</span><strong class='dining-total-main'>${e(money(payableTotal))}</strong></div>
      ${unservedCount > 0 ? `<div class='badge badge-warning'>${model === 'cafe' ? `Tự chốt ${unservedCount} món Bar khi thu tiền` : `Đang thu phần đã phục vụ (còn ${unservedCount} dòng chưa phục vụ)`}</div>` : ''}
      <div class='dining-mode-bar' role='group' aria-label='Phương thức thanh toán'>
        <button type='button' class='dining-mode-btn is-active' data-pay-method='cash'>Tiền mặt</button>
        <button type='button' class='dining-mode-btn' data-pay-method='bank_qr'>QR / CK</button>
        <button type='button' class='dining-mode-btn' data-pay-method='card'>Thẻ</button>
        <button type='button' class='dining-mode-btn' data-pay-method='mixed'>Kết hợp</button>
      </div>
      <div data-pay-cash-box class='dining-inline-form'>
        <label>Tiền khách đưa (₫)<input class='input' name='cashTendered' type='number' min='${e(payableTotal)}' step='1000' value='${e(payableTotal)}'></label>
        <div class='dining-pill-row'>
          ${[payableTotal, 50000n, 100000n, 200000n, 500000n].filter((v, idx, arr) => v >= payableTotal && arr.indexOf(v) === idx).slice(0, 4).map(v =>
            `<button type='button' class='dining-chip' data-quick-cash='${e(v)}'>${v === payableTotal ? 'Vừa đủ' : e(money(v))}</button>`).join('')}
        </div>
        <div class='dining-total-row'><span>Tiền thừa</span><strong data-pay-change class='dining-tabular'>0 ₫</strong></div>
      </div>
      <div data-pay-mixed-box class='dining-inline-form' hidden>
        <label>Tiền mặt (₫)<input class='input' name='cashReceived' type='number' min='0' step='1' value='${e(payableTotal)}'></label>
        <label>Chuyển khoản / QR (₫)<input class='input' name='bankReceived' type='number' min='0' step='1' value='0'></label>
      </div>
      ${submitBtn('Xác nhận thu tiền', true)}
    </form>`;
    S.fn.showModal('Thu tiền', '', body, '');
  }

  function openMoveMergeModal(sid) {
    const s = state(), d = s.data;
    const svc = (d?.services || []).find(v => v.id === sid);
    if (!svc) return;
    const open = new Map((d.services || []).filter(v => v.state === 'open' && v.table_id).map(v => [v.table_id, v]));
    const bills = (d.settlements || []).filter(x => x.service_id === sid);
    const moveTargets = (d.tables || []).filter(x => x.id !== svc.table_id && x.capacity >= svc.party_size && !open.has(x.id));
    const mergeTargets = !bills.length ? (d.tables || []).filter(x => {
      const dest = open.get(x.id);
      return dest && dest.id !== sid && x.capacity >= dest.party_size + svc.party_size && !(d.settlements || []).some(y => y.service_id === dest.id);
    }) : [];

    const moveHtml = moveTargets.length
      ? form('move', sid, `<label>Chuyển sang bàn<select class='input' name='tableId' required>${moveTargets.map(x => `<option value='${e(x.id)}'>${e(x.area)} · ${e(x.label)}</option>`).join('')}</select></label>` + submitBtn('Chuyển bàn', true))
      : "<div class='badge badge-neutral'>Không có bàn trống đủ chỗ</div>";

    const mergeHtml = mergeTargets.length
      ? form('merge', sid, `<input type='hidden' name='sourceVersion' value='${e(svc.version)}'><label>Gộp vào bàn<select class='input' name='targetServiceId' required>${mergeTargets.map(x => {
          const dest = open.get(x.id);
          return `<option value='${e(dest.id)}' data-version='${e(dest.version)}'>${e(x.area)} · ${e(x.label)}</option>`;
        }).join('')}</select></label>` + submitBtn('Gộp bàn'))
      : "<div class='badge badge-neutral'>Không có bàn đang mở phù hợp để gộp</div>";

    S.fn.showModal('Chuyển / Gộp bàn', servicePlaceLabel(d, svc), `<div style='display:grid;gap:14px'>${moveHtml}${mergeHtml}</div>`, '');
  }

  async function openSplitModal(sid) {
    const s = state(), d = s.data;
    const svc = (d?.services || []).find(v => v.id === sid);
    if (!svc) return;
    const t = serviceTotals(d, svc);
    const splitItems = t.served.length
      ? form('pay-split', sid, `<input type='hidden' name='version' value='${e(svc.version)}'>
          ${t.served.map(x => `<label>${e(x.item_name)}${menuText(x) ? ' · ' + e(menuText(x)) : ''} (còn ${e(x.quantity - x.paid_quantity)})<input class='input' type='number' name='portion.${e(x.id)}' data-unit='${e(unitPrice(x))}' min='0' max='${e(x.quantity - x.paid_quantity)}' step='1' value='0' required></label>`).join('')}
          <div class='dining-total-row'><span>Tổng chọn</span><strong data-dining-split-total class='dining-tabular'>0 ₫</strong></div>
          <label>Tiền mặt (₫)<input class='input' name='cashReceived' type='number' min='0' step='1' required value='0'></label>
          <label>Chuyển khoản (₫)<input class='input' name='bankReceived' type='number' min='0' step='1' required value='0'></label>
          ${submitBtn('Thu phần đã chọn', true)}`)
      : "<div class='badge badge-neutral'>Chưa có món đã phục vụ để tách</div>";

    const equalSplit = t.itemsSubtotal > 0n
      ? `<div style='display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--border,#e2e8f0)'>
          <strong>Chia đều</strong>
          <label>Số người<input class='input' type='number' min='2' max='50' value='2' data-equal-split-ways data-total='${e(t.itemsSubtotal)}'></label>
          <div data-equal-split-output class='dining-tabular'>${e('2 người: ' + money(t.itemsSubtotal / 2n) + (t.itemsSubtotal % 2n ? ' (lẻ ' + money(t.itemsSubtotal % 2n) + ')' : ''))}</div>
        </div>`
      : '';

    S.fn.showModal('Tách hóa đơn', servicePlaceLabel(d, svc), `<div style='display:grid;gap:14px'>${splitItems}${equalSplit}<div data-seat-split></div></div>`, '');
    try {
      const preview = await S.fn.apiRequest(base(s) + '/dining/services/' + encodeURIComponent(sid) + '/split-preview?ways=2');
      const box = S.dom.modal.querySelector('[data-seat-split]');
      if (box && preview.bySeat?.length > 1) {
        box.innerHTML = `<div style='display:grid;gap:6px;padding-top:10px;border-top:1px solid var(--border,#e2e8f0)'><strong>Theo ghế</strong>
          ${preview.bySeat.map(g => `<div class='dining-total-row'><span>${e(g.seatLabel)}</span><strong>${e(money(g.totalVnd))}</strong></div>`).join('')}
        </div>`;
      }
    } catch {}
  }

  async function openProformaModal(sid) {
    const s = state(), d = s.data;
    const svc = (d?.services || []).find(v => v.id === sid);
    if (!svc) return;
    S.fn.showModal('Phiếu tạm tính & Phụ thu', servicePlaceLabel(d, svc), "<p role='status'>Đang tải...</p>", '');
    try {
      const res = await S.fn.apiRequest(base(s) + '/dining/services/' + encodeURIComponent(sid) + '/proforma');
      const p = res.proforma;
      if (S.dom.modal.hidden || S.state.page !== 'dining') return;
      const rows = (p.lines || []).map(l => `<div class='dining-total-row'><span>${e(l.itemName)} × ${e(l.quantity)}</span><span>${e(money(l.lineTotalVnd))}</span></div>`).join('');
      const body = `<div style='display:grid;gap:12px'>
        <div style='display:grid;gap:6px;padding:10px;border:1px dashed var(--border,#cbd5e1);border-radius:10px'>
          <strong>${e(p.title)}</strong>
          ${rows || '<span>Chưa có món</span>'}
          <div class='dining-total-row' style='border-top:1px solid var(--border,#e2e8f0);padding-top:6px'><span>Tạm tính món</span><span>${e(money(p.itemsSubtotalVnd))}</span></div>
          <div class='dining-total-row'><span>Phụ thu phục vụ</span><span>${e(money(p.serviceFeeVnd))}</span></div>
          <div class='dining-total-row'><span>Phí bao bì</span><span>${e(money(p.packagingFeeVnd))}</span></div>
          <div class='dining-total-row dining-total-main'><span>Tổng tạm tính</span><span>${e(money(p.totalVnd))}</span></div>
        </div>
        ${form('fees', sid, `<label>Phụ thu phục vụ (₫)<input class='input' name='serviceFeeVnd' type='number' min='0' value='${e(svc.service_fee_vnd || 0)}'></label><label>Phí bao bì (₫)<input class='input' name='packagingFeeVnd' type='number' min='0' value='${e(svc.packaging_fee_vnd || 0)}'></label>` + submitBtn('Lưu phụ thu'))}
        <div class='lodging-form'>
          ${form('reprint-bar', sid, submitBtn('In lại Bar'))}
          ${form('reprint-kitchen', sid, submitBtn('In lại Bếp'))}
          ${form('qr-token', sid, submitBtn('Tạo QR tại bàn'))}
        </div>
        ${svc.qr_token ? `<div class='badge badge-info'>QR: <code>/api/public/dining-qr/${e(svc.qr_token)}</code></div>` : ''}
      </div>`;
      S.fn.showModal('Phiếu tạm tính & Phụ thu', p.place, body, '');
    } catch (err) {
      S.fn.showModal('Phiếu tạm tính', '', `<p role='alert'>${e(err.message)}</p>`, '');
    }
  }

  function openAddTableModal() {
    const body = form('table', '', `
      <label>Khu vực<input class='input' name='area' required maxlength='80' placeholder='Tầng 1'></label>
      <label>Tên bàn<input class='input' name='label' required maxlength='40' placeholder='A1'></label>
      <label>Sức chứa<input class='input' name='capacity' type='number' required min='1' max='100' value='4'></label>
      ` + submitBtn('Thêm bàn', true));
    S.fn.showModal('Thêm bàn', '', body, '');
  }

  function openReservationModal() {
    const d = state().data || { tables: [] };
    const defaultTime = new Date(Date.now() + 3600000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const body = form('res-create', '', `
      <label>Tên khách<input class='input' name='customerName' required maxlength='80'></label>
      <label>SĐT<input class='input' name='customerPhone' maxlength='30'></label>
      <label>Số khách<input class='input' name='partySize' type='number' min='1' max='100' value='2' required></label>
      <label>Giờ hẹn<input class='input' name='reservedFor' type='datetime-local' value='${e(defaultTime)}' required></label>
      <label>Loại<select class='input' name='status'><option value='booked'>Đặt bàn trước</option><option value='waitlist'>Danh sách chờ</option></select></label>
      <label>Bàn dự kiến<select class='input' name='tableId'><option value=''>Chưa xếp bàn</option>${(d.tables || []).map(t => `<option value='${e(t.id)}'>${e(t.area)} · ${e(t.label)} (${e(t.capacity)})</option>`).join('')}</select></label>
      <label>Tiền cọc (₫)<input class='input' name='depositVnd' type='number' min='0' value='0'></label>
      <label>Phương thức cọc<select class='input' name='depositMethod'><option value='cash'>Tiền mặt</option><option value='bank_transfer'>Chuyển khoản</option></select></label>
      <label>Ghi chú<input class='input' name='notes' maxlength='240'></label>
      ` + submitBtn('Tạo lịch đặt bàn', true));
    S.fn.showModal('Đặt bàn mới', '', body, '');
  }

  // ---- Main Render ----
  S.fn.renderDining = function renderDining() {
    injectStyles();
    const s = state(), d = s.data;
    const model = currentModel();
    const subtab = currentSubtab(model);
    const top = renderTopBar(model, subtab);

    if (!d) {
      return `<div class='dining-page'>${top}<section class='panel'><p role='status'>${e(s.error || (s.loading ? 'Đang tải...' : 'Chưa tải dữ liệu.'))}</p>${form('reload', '', submitBtn('Tải lại', true))}</section></div>`;
    }

    let content = '';
    if (subtab === 'kds') content = renderKdsView(s, d, model);
    else if (subtab === 'reservations' && model === 'restaurant') content = renderReservationsView(s, d);
    else if (subtab === 'recipes' && manager()) content = renderRecipesView(s, d);
    else if (model === 'cafe') content = renderCafeQuay(s, d);
    else content = renderRestaurantTables(s, d);

    const errBanner = s.error ? `<div class='badge badge-danger' role='alert'>${e(s.error)}</div>` : '';
    return `<div class='dining-page'>${top}${errBanner}${content}</div>`;
  };

  // ---- Event Listeners ----
  document.addEventListener('click', async ev => {
    if (S.state.page !== 'dining') return;
    const s = state();

    // In-page subtabs
    const subBtn = ev.target?.closest?.('[data-dining-subtab]');
    if (subBtn) {
      S.state.verticalSubtab = subBtn.dataset.diningSubtab || '';
      if (S.state.verticalSubtab === 'reservations' && !s.resData && !s.resLoading) {
        loadReservations();
      }
      S.fn.render();
      return;
    }

    // Pay modal method switcher & quick cash pills
    const payMethodBtn = ev.target?.closest?.('[data-pay-method]');
    if (payMethodBtn) {
      const f = payMethodBtn.closest("form[data-dining='pay']");
      if (!f) return;
      const mode = payMethodBtn.dataset.payMethod;
      f.elements.payMode.value = mode;
      f.querySelectorAll('[data-pay-method]').forEach(b => b.classList.toggle('is-active', b === payMethodBtn));
      const cashBox = f.querySelector('[data-pay-cash-box]');
      const mixedBox = f.querySelector('[data-pay-mixed-box]');
      if (cashBox) cashBox.hidden = mode !== 'cash';
      if (mixedBox) mixedBox.hidden = mode !== 'mixed';
      return;
    }
    const quickCashBtn = ev.target?.closest?.('[data-quick-cash]');
    if (quickCashBtn) {
      const f = quickCashBtn.closest("form[data-dining='pay']");
      if (!f || !f.elements.cashTendered) return;
      f.elements.cashTendered.value = quickCashBtn.dataset.quickCash;
      const total = toBig(f.dataset.payTotal);
      const given = toBig(f.elements.cashTendered.value);
      const ch = f.querySelector('[data-pay-change]');
      if (ch) ch.textContent = money(given > total ? given - total : 0n);
      return;
    }

    // Recipe / Menu / Waste dynamic row buttons
    const recEl = ev.target?.closest?.('[data-recipe-remove],[data-recipe-add],[data-recipe-search]');
    if (recEl) {
      const f = recEl.closest('form'), rows = f.querySelector('[data-recipe-rows]'), msg = f.querySelector('[data-recipe-lookup]');
      if (recEl.hasAttribute('data-recipe-remove')) { recEl.closest('[data-recipe-row]').remove(); return; }
      if (recEl.hasAttribute('data-recipe-add')) {
        if (rows.children.length >= 20) { msg.textContent = 'Tối đa 20 nguyên liệu.'; return; }
        rows.insertAdjacentHTML('beforeend', recipeRow({}, s.recipeStock || []));
        return;
      }
      const query = f.elements.ingredientQuery.value;
      recEl.disabled = true;
      try {
        const d = await S.fn.apiRequest(base(s) + '/products?' + new URLSearchParams({ q: query || '', status: 'active', limit: '35' }));
        if (state() !== s || !f.isConnected) return;
        s.recipeStock = (d.products || []).filter(x => x.inventory_tracked && !x.serial_tracked && !x.batch_tracked);
        s.recipeStockQuery = query;
        for (const select of rows.querySelectorAll('select')) {
          const opt = select.selectedOptions[0];
          const selected = opt.value ? { id: opt.value, name: opt.textContent, unit: '' } : {};
          const known = s.recipeStock.find(x => x.id === selected.id) || s.recipe?.components.find(x => x.id === selected.id);
          const holder = document.createElement('div');
          holder.innerHTML = recipeRow(known || selected, s.recipeStock);
          const next = holder.querySelector('select');
          if (!known && selected.id) next.selectedOptions[0].textContent = selected.name;
          select.replaceWith(next);
        }
        if (!rows.children.length && s.recipeStock.length) rows.insertAdjacentHTML('beforeend', recipeRow({}, s.recipeStock));
        msg.textContent = s.recipeStock.length + ' nguyên liệu phù hợp.';
      } catch (err) { if (f.isConnected) msg.textContent = err.message; }
      finally { recEl.disabled = false; }
      return;
    }

    const wasteEl = ev.target?.closest?.('[data-waste-remove],[data-waste-add],[data-waste-search]');
    if (wasteEl) {
      const f = wasteEl.closest('form'), rows = f.querySelector('[data-waste-rows]'), msg = f.querySelector('[data-waste-lookup]');
      if (wasteEl.hasAttribute('data-waste-remove')) { wasteEl.closest('[data-waste-row]').remove(); return; }
      if (wasteEl.hasAttribute('data-waste-add')) {
        if (rows.children.length >= 20) { msg.textContent = 'Tối đa 20 nguyên liệu.'; return; }
        if (!s.wasteProducts?.length) { msg.textContent = 'Tìm nguyên liệu trước.'; return; }
        rows.insertAdjacentHTML('beforeend', wasteRow(s.wasteProducts));
        return;
      }
      wasteEl.disabled = true;
      try {
        const q = new URLSearchParams({ q: f.elements.wasteQuery.value, status: 'active', limit: '35', warehouseId: s.wasteData.warehouse.id });
        const response = await S.fn.apiRequest(base(s) + '/products?' + q);
        if (state() !== s || !f.isConnected) return;
        s.wasteProducts = (response.products || []).filter(p => p.inventory_tracked && !p.serial_tracked && !p.batch_tracked);
        if (s.wasteProducts.length && !rows.children.length) rows.insertAdjacentHTML('beforeend', wasteRow(s.wasteProducts));
        msg.textContent = s.wasteProducts.length + ' nguyên liệu phù hợp.';
      } catch (err) { if (f.isConnected) msg.textContent = err.message; }
      finally { wasteEl.disabled = false; }
      return;
    }

    const menuEl = ev.target?.closest?.('[data-menu-action]');
    if (menuEl) {
      const f = menuEl.closest('form'), groups = f.querySelector('[data-menu-groups]'), msg = f.querySelector('[data-menu-status]'), act = menuEl.dataset.menuAction;
      if (act === 'remove-group') { menuEl.closest('[data-menu-group]').remove(); return; }
      if (act === 'remove-choice') { menuEl.closest('[data-menu-choice]').remove(); return; }
      if (act === 'group') {
        if (groups.children.length >= 8) { msg.textContent = 'Tối đa 8 nhóm.'; return; }
        groups.insertAdjacentHTML('beforeend', renderMenuGroup({}, s.menuSKUs || []));
        return;
      }
      if (act === 'choice') {
        const list = menuEl.closest('[data-menu-group]').querySelector('[data-menu-choices]');
        if (list.children.length >= 16) { msg.textContent = 'Tối đa 16 lựa chọn.'; return; }
        list.insertAdjacentHTML('beforeend', renderChoice({}, s.menuSKUs || []));
        return;
      }
      if (act === 'search') {
        menuEl.disabled = true;
        try {
          const v = await S.fn.apiRequest(base(s) + '/products?' + new URLSearchParams({ q: f.elements.skuQuery.value || '', status: 'active', limit: '35' }));
          if (state() !== s || !f.isConnected) return;
          const map = new Map((s.menuSKUs || []).map(p => [p.id, p]));
          const matches = (v.products || []).filter(x => !x.serial_tracked);
          for (const p of matches) map.set(p.id, p);
          s.menuSKUs = [...map.values()].slice(-200);
          for (const select of groups.querySelectorAll('[data-choice-product]')) {
            select.innerHTML = menuProductOptions(s.menuSKUs, { productId: select.value, productName: select.selectedOptions[0]?.textContent });
          }
          msg.textContent = matches.length + ' SKU phù hợp.';
        } catch (err) { if (f.isConnected) msg.textContent = err.message; }
        finally { menuEl.disabled = false; }
      }
      return;
    }

    // Dining UI interactive actions
    const actEl = ev.target?.closest?.('[data-dining-action]');
    if (!actEl) return;
    const action = actEl.dataset.diningAction;
    if (!action) return;

    if (action === 'toggle-avail') {
      ev.stopPropagation();
      const pid = actEl.dataset.productId;
      const nextUnavailable = actEl.dataset.unavailable !== 'true';
      actEl.disabled = true;
      try {
        await S.fn.apiRequest(base(s) + '/dining/menu/' + encodeURIComponent(pid) + '/availability', {
          method: 'POST',
          body: { unavailable: nextUnavailable },
        });
        await S.fn.loadDining();
      } catch (err) {
        S.fn.toast('Không cập nhật được', err.message, 'error');
      }
      return;
    }

    if (action === 'cafe-mode') {
      s.cafeMode = actEl.dataset.mode || 'takeaway';
      S.fn.render();
      return;
    }
    if (action === 'cafe-table') {
      s.cafeTableId = actEl.dataset.tableId || '';
      if (s.cafeTableId) {
        const occ = (s.data?.services || []).find(v => v.state === 'open' && v.table_id === s.cafeTableId);
        if (occ) s.activeServiceId = occ.id;
      }
      S.fn.render();
      return;
    }
    if (action === 'cat') {
      s.category = actEl.dataset.cat || '';
      S.fn.render();
      return;
    }
    if (action === 'cafe-pick') {
      const pid = actEl.dataset.productId;
      const prod = s.catalog.find(x => x.id === pid) || s.product.find(x => x.id === pid);
      if (prod) openCafeModifierModal(prod);
      return;
    }
    if (action === 'new-ticket') {
      s.activeServiceId = '';
      S.fn.render();
      return;
    }
    if (action === 'hold-service') {
      const sid = actEl.dataset.serviceId;
      if (sid) s.heldIds.add(sid);
      s.activeServiceId = '';
      S.fn.render();
      return;
    }
    if (action === 'resume-service') {
      const sid = actEl.dataset.serviceId;
      s.heldIds.delete(sid);
      s.activeServiceId = sid;
      S.fn.render();
      return;
    }
    if (action === 'zone') {
      s.zoneFilter = actEl.dataset.zone || '';
      S.fn.render();
      return;
    }
    if (action === 'select-table') {
      s.selectedTableId = actEl.dataset.tableId || '';
      s.activeServiceId = '';
      s.showAddDrawer = false;
      S.fn.render();
      return;
    }
    if (action === 'select-takeaway') {
      s.activeServiceId = actEl.dataset.serviceId || '';
      s.showAddDrawer = false;
      S.fn.render();
      return;
    }
    if (action === 'toggle-add-drawer') {
      s.showAddDrawer = !s.showAddDrawer;
      S.fn.render();
      return;
    }
    if (action === 'kds-station') {
      s.kdsStation = actEl.dataset.station || 'all';
      S.fn.render();
      return;
    }
    if (action === 'res-filter') {
      s.resFilter = actEl.dataset.filter || 'all';
      S.fn.render();
      return;
    }
    if (action === 'recipe-tab') {
      s.recipeTab = actEl.dataset.tab || 'recipes';
      S.fn.render();
      return;
    }
    if (action === 'open-pay-modal') {
      openPaymentModal(actEl.dataset.serviceId);
      return;
    }
    if (action === 'open-move-merge') {
      openMoveMergeModal(actEl.dataset.serviceId);
      return;
    }
    if (action === 'open-split-modal') {
      openSplitModal(actEl.dataset.serviceId);
      return;
    }
    if (action === 'open-proforma-modal') {
      openProformaModal(actEl.dataset.serviceId);
      return;
    }
    if (action === 'open-add-table') {
      openAddTableModal();
      return;
    }
    if (action === 'open-res-modal') {
      openReservationModal();
      return;
    }
    if (action === 'res-seat' || action === 'res-noshow' || action === 'res-cancel') {
      const rid = actEl.dataset.resId;
      const nextStatus = action === 'res-seat' ? 'seated' : action === 'res-noshow' ? 'no_show' : 'cancelled';
      let tableId = actEl.dataset.tableId || '';
      if (nextStatus === 'seated' && !tableId) {
        const sel = document.querySelector(`[data-res-table-for='${CSS.escape(rid)}']`);
        tableId = sel?.value || '';
        if (!tableId) {
          S.fn.toast('Chọn bàn trước', 'Chọn bàn trống để nhận khách vào bàn.', 'error');
          return;
        }
      }
      actEl.disabled = true;
      try {
        await S.fn.apiRequest(base(s) + '/dining/reservations/' + encodeURIComponent(rid), {
          method: 'PATCH',
          body: { status: nextStatus, ...(tableId ? { tableId } : {}) },
        });
        await Promise.all([S.fn.loadDining(), loadReservations(true)]);
        S.fn.toast('Đã cập nhật đặt bàn', RES_STATUS[nextStatus] || nextStatus, 'success');
      } catch (err) {
        S.fn.toast('Lỗi cập nhật đặt bàn', err.message, 'error');
      } finally {
        actEl.disabled = false;
      }
    }
  });

  document.addEventListener('keydown', ev => {
    if (S.state.page !== 'dining') return;
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target?.matches?.("[data-dining-action='cafe-pick']")) {
      ev.preventDefault();
      ev.target.click();
    }
  });

  document.addEventListener('input', ev => {
    if (S.state.page !== 'dining') return;
    const input = ev.target;

    if (input?.matches?.('[data-dining-search]')) {
      const s = state();
      s.query = input.value;
      s.queried = false;
      const pos = input.selectionStart;
      S.fn.render();
      const next = S.dom.root.querySelector('[data-dining-search]');
      if (next) {
        next.focus({ preventScroll: true });
        try { next.setSelectionRange(pos, pos); } catch {}
      }
      return;
    }

    const cafeForm = input?.closest?.("form[data-dining='cafe-add']");
    if (cafeForm) {
      updateCafeModalPrice(cafeForm);
      return;
    }

    const payForm = input?.closest?.("form[data-dining='pay']");
    if (payForm && input.name === 'cashTendered') {
      const total = toBig(payForm.dataset.payTotal);
      const given = toBig(input.value);
      const ch = payForm.querySelector('[data-pay-change]');
      if (ch) ch.textContent = money(given > total ? given - total : 0n);
      return;
    }

    if (input?.matches?.('[data-equal-split-ways]')) {
      const out = input.closest('div')?.querySelector('[data-equal-split-output]');
      const ways = Number(input.value);
      if (out && Number.isInteger(ways) && ways >= 2 && ways <= 50) {
        const total = toBig(input.dataset.total), w = BigInt(ways);
        out.textContent = `${ways} người: ${money(total / w)}` + (total % w ? ` (lẻ ${money(total % w)})` : '');
      }
      return;
    }

    const splitForm = input?.closest?.("form[data-dining='pay-split']");
    if (splitForm && input.name.startsWith('portion.')) {
      let total = 0n;
      for (const field of splitForm.querySelectorAll('input[data-unit]')) {
        if (/^\d+$/.test(field.value)) total += BigInt(field.value) * BigInt(field.dataset.unit);
      }
      const label = splitForm.querySelector('[data-dining-split-total]');
      if (label) label.textContent = money(total);
    }
  });

  function menuPicking(menu) {
    return menu.groups.map(g => {
      const required = g.min > 0 ? ' *' : '';
      if (g.kind === 'multiple') {
        return `<fieldset data-order-group data-min='${g.min}' data-max='${g.max}'>
          <legend>${e(g.name)} (${g.min}–${g.max})</legend>${g.choices.map(o => `<label><input type='checkbox' name='menuChoice' value='${e(o.id)}' data-add-price='${e(o.price)}'${o.available ? '' : ' disabled'}> ${e(o.label)} +${e(money(o.price))}${o.available ? '' : ' (hết)'}</label>`).join('')}</fieldset>`;
      }
      return `<label>${e(g.name + required)}<select name='menuChoice' aria-label='${e(g.name + required)}'${g.min ? ' required' : ''} data-${g.kind === 'size' ? 'base' : 'add'}-group>
       <option value=''>${g.min ? 'Chọn ' + e(g.name) : 'Không chọn'}</option>${g.choices.map(o => `<option value='${e(o.id)}' data-price='${e(o.price)}'${o.available ? '' : ' disabled'}>${e(o.label)}${o.productId ? ' · ' + (g.kind === 'size' ? '' : '+') + e(money(o.price)) : ''}${o.available ? '' : ' (hết)'}</option>`).join('')}</select></label>`;
    }).join('');
  }

  function showMenuEstimate(f) {
    const label = f.querySelector('[data-menu-estimate]');
    if (!label) return;
    const size = f.querySelector('[data-base-group]')?.selectedOptions[0];
    if (size && !size.value) { label.textContent = 'Chọn kích cỡ'; return; }
    let total = toBig(size?.dataset.price || label.dataset.base);
    for (const v of f.querySelectorAll('[data-add-group],input[data-add-price]:checked')) {
      total += toBig(v.dataset.addPrice || v.selectedOptions?.[0]?.dataset.price || 0);
    }
    label.textContent = 'Đơn giá: ' + money(total);
  }

  document.addEventListener('change', async ev => {
    if (S.state.page !== 'dining') return;
    const input = ev.target;

    const cafeForm = input?.closest?.("form[data-dining='cafe-add']");
    if (cafeForm) {
      updateCafeModalPrice(cafeForm);
      return;
    }

    const remedy = input?.closest?.("form[data-dining='remedy']");
    if (remedy && input.name === 'wasteMode') {
      const field = remedy.querySelector('[data-remedy-waste]');
      if (field) field.disabled = field.hidden = input.value !== 'record';
      return;
    }

    const f = input?.closest?.("form[data-dining='line-add']");
    if (!f) return;
    if (input.name !== 'productId') {
      if (input.name === 'menuChoice') showMenuEstimate(f);
      return;
    }
    const box = f.querySelector('[data-menu-picks]'), button = f.querySelector('button[type=submit]'), s = state();
    const seq = String(Number(f.dataset.menuSequence || 0) + 1);
    f.dataset.menuSequence = seq;
    delete f.dataset.menuVersion;
    box.textContent = input.value ? 'Đang tải...' : '';
    button.disabled = Boolean(input.value);
    if (!input.value) return;
    try {
      const { menu } = await S.fn.apiRequest(base(s) + '/dining/menu/' + encodeURIComponent(input.value));
      if (!f.isConnected || state() !== s || f.dataset.menuSequence !== seq) return;
      s.menuCache.set(input.value, menu);
      f.dataset.menuVersion = menu.version;
      box.innerHTML = menuPicking(menu) + (menu.groups.length ? `<p data-menu-estimate data-base='${e(menu.price)}'></p>` : '');
      showMenuEstimate(f);
      button.disabled = false;
    } catch (err) {
      if (f.isConnected && f.dataset.menuSequence === seq) box.textContent = err.message;
    }
  });

  document.addEventListener('submit', async ev => {
    const f = ev.target;
    if (!(f instanceof HTMLFormElement) || !f.dataset.dining || S.state.page !== 'dining') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (f.dataset.pending === 'yes') return;

    const s = state(), k = f.dataset.dining, sid = f.dataset.service;
    const d = Object.fromEntries(new FormData(f));
    if (k === 'reload') return S.fn.loadDining();

    f.dataset.pending = 'yes';
    const button = f.querySelector('button[type=submit]');
    if (button) button.disabled = true;

    function token(data) {
      const a = JSON.stringify(data);
      if (a !== f.dataset.payload) { f.dataset.payload = a; f.dataset.key = crypto.randomUUID(); }
      return f.dataset.key;
    }

    try {
      if (k === 'cafe-add') {
        const productId = f.dataset.product;
        const menuVersion = Number(f.dataset.menuVersion || 0);
        for (const group of f.querySelectorAll('[data-order-group]')) {
          const n = group.querySelectorAll('input:checked').length;
          if (n < Number(group.dataset.min) || n > Number(group.dataset.max)) {
            throw Error('Số lượng topping chưa hợp lệ.');
          }
        }
        const choices = [];
        for (const inp of f.querySelectorAll("input[type='radio'][name^='menuGroup_']:checked, input[type='checkbox'][name='menuChoice']:checked")) {
          if (inp.value) choices.push(inp.value);
        }
        choices.sort();

        const notes = [
          d.quickSugar && d.quickSugar !== 'Mặc định' ? d.quickSugar : '',
          d.quickIce && d.quickIce !== 'Mặc định' ? d.quickIce : '',
          d.quickMilk && d.quickMilk !== 'Mặc định' ? d.quickMilk : '',
          (d.cupNote || '').trim(),
        ].filter(Boolean).join(' · ').slice(0, 240);

        let targetSid = s.activeServiceId;
        const stillOpen = (s.data?.services || []).some(v => v.id === targetSid && v.state === 'open');
        if (!stillOpen) {
          let svcBody;
          if (s.cafeMode === 'dine_in' && s.cafeTableId) {
            const existing = (s.data?.services || []).find(v => v.state === 'open' && v.table_id === s.cafeTableId);
            if (existing) {
              targetSid = existing.id;
            } else {
              svcBody = { tableId: s.cafeTableId, partySize: 1 };
            }
          } else {
            const modeLabel = CAFE_MODES.find(m => m.id === s.cafeMode)?.label || 'Mang đi';
            svcBody = { serviceKind: 'takeaway', counterLabel: modeLabel, partySize: 1 };
          }
          if (svcBody) {
            const created = await S.fn.apiRequest(base(s) + '/dining/services', { method: 'POST', body: svcBody });
            targetSid = created.service.id;
            if (s.data?.services) s.data.services.unshift(created.service);
          }
          s.activeServiceId = targetSid;
          s.heldIds.delete(targetSid);
        }

        const lineBody = {
          productId,
          quantity: Number(d.quantity || 1),
          station: d.station || 'bar',
          courseName: 'drink',
          note: notes,
          allergyNote: (d.allergyNote || '').trim(),
          menuSelection: { version: menuVersion, choices },
        };
        lineBody.submissionId = token({ targetSid, ...lineBody });
        await S.fn.apiRequest(base(s) + '/dining/services/' + encodeURIComponent(targetSid) + '/lines', { method: 'POST', body: lineBody });
        S.fn.closeModal();
        await S.fn.loadDining();
        return;
      }

      if (k === 'remedy-open' || k === 'remedy') {
        const url = base(s) + '/dining/services/' + sid + '/lines/' + f.dataset.line + '/remedy';
        if (k === 'remedy-open') {
          const [info, choices] = await Promise.all([S.fn.apiRequest(url), S.fn.apiRequest(base(s) + '/warehouses?view=picker')]);
          if (!f.isConnected || state() !== s || S.state.page !== 'dining') return;
          f.closest('[data-remedy-panel]').innerHTML = remedyForm(info, (choices.warehouses || []).filter(x => x.status === 'active'), sid, f.dataset.line);
        } else {
          const body = { version: Number(d.version), action: d.action, reason: d.reason, wasteMode: d.wasteMode };
          if (d.wasteMode === 'record') {
            body.warehouseId = d.warehouseId;
            body.items = [...f.querySelectorAll('[data-remedy-item]')].filter(x => Number(x.value) > 0).map(x => ({
              productId: x.name.slice(6), unit: x.dataset.unit, quantity: x.value,
            }));
            if (!body.items.length) throw Error('Nhập ít nhất một lượng đã bỏ hoặc chọn Không hao hụt.');
          }
          const result = await S.fn.apiRequest(url, { method: 'POST', body, headers: { 'idempotency-key': token(body) } });
          if (state() !== s || S.state.page !== 'dining') return;
          f.closest('[data-remedy-panel]').textContent = 'Đã ghi xử lý món.';
          if (s.wasteData?.warehouse.id === result.remedy.warehouseId) s.wasteData = null;
          S.fn.toast(result.remedy.action === 'remake' ? 'Đã gửi làm lại' : 'Đã hủy món', result.remedy.itemName, 'success');
          await S.fn.loadDining();
        }
        return;
      }

      if (k.startsWith('menu-')) {
        if (k === 'menu-find') {
          const result = await S.fn.apiRequest(base(s) + '/products?' + new URLSearchParams({ q: d.query || '', status: 'active', limit: '35' }));
          if (state() !== s || S.state.page !== 'dining') return;
          s.menuRoots = (result.products || []).filter(p => !p.serial_tracked);
          s.menuQuery = d.query;
          s.menuSearched = true;
        } else {
          const menuId = k === 'menu-open' ? d.productId : s.menuEditor.productId;
          const url = base(s) + '/dining/menu/' + encodeURIComponent(menuId);
          const groups = [...f.querySelectorAll('[data-menu-group]')].map(row => ({
            name: row.querySelector('[data-group-label]').value,
            kind: row.querySelector('[data-group-kind]').value,
            min: Number(row.querySelector('[data-group-min]').value),
            max: Number(row.querySelector('[data-group-max]').value),
            choices: [...row.querySelectorAll('[data-menu-choice]')].map(x => ({
              label: x.querySelector('[data-choice-label]').value,
              productId: x.querySelector('[data-choice-product]').value || null,
            })),
          }));
          if (k === 'menu-save' && !groups.length && s.menuEditor.groups.length && !window.confirm('Gỡ cấu hình cho các món gọi sau?')) return;
          const result = await S.fn.apiRequest(url, k === 'menu-save' ? { method: 'PUT', body: { version: s.menuEditor.version, groups } } : undefined);
          if (state() !== s || S.state.page !== 'dining') return;
          s.menuEditor = result.menu;
          s.menuCache.set(result.menu.productId, result.menu);
          if (k === 'menu-save') S.fn.toast('Đã lưu cấu hình', result.menu.name, 'success');
        }
        S.fn.render();
        return;
      }

      if (k.startsWith('waste-')) {
        const endpoint = base(s) + '/dining/waste';
        if (k === 'waste-load') {
          const result = await S.fn.apiRequest(base(s) + '/warehouses?view=picker');
          if (state() !== s || S.state.page !== 'dining') return;
          s.wasteWarehouses = (result.warehouses || []).filter(w => w.status === 'active');
          if (!s.wasteWarehouses.length) throw Error('Chưa có kho đang hoạt động.');
        } else if (k === 'waste-warehouse') {
          const result = await S.fn.apiRequest(endpoint + '?' + new URLSearchParams({ warehouseId: d.warehouseId }));
          if (state() !== s || S.state.page !== 'dining') return;
          s.wasteData = result;
          s.wasteProducts = [];
        } else if (k === 'waste-save') {
          const selected = s.wasteData.warehouse;
          const items = [...f.querySelectorAll('[data-waste-row]')].map(row => {
            const o = row.querySelector('select').selectedOptions[0];
            return { productId: o?.value, unit: o?.dataset.unit, quantity: row.querySelector('[name=quantity]').value };
          });
          if (!items.length) throw Error('Thêm ít nhất một nguyên liệu.');
          const body = { warehouseId: selected.id, reason: d.reason, note: d.note, items };
          const result = await S.fn.apiRequest(endpoint, { method: 'POST', body, headers: { 'idempotency-key': token(body) } });
          if (state() !== s || S.state.page !== 'dining') return;
          s.wasteData = { warehouse: selected, entries: [result.entry, ...s.wasteData.entries.filter(x => x.id !== result.entry.id)].slice(0, 25) };
          s.wasteProducts = [];
          S.fn.toast('Đã ghi hao hụt', selected.name, 'success');
        }
        S.fn.render();
        return;
      }

      if (k === 'recipe-find' || k === 'recipe-open' || k === 'recipe-save') {
        if (k === 'recipe-find') {
          const result = await S.fn.apiRequest(base(s) + '/products?' + new URLSearchParams({ q: d.query || '', status: 'active', limit: '35' }));
          if (state() !== s || S.state.page !== 'dining') return;
          s.recipeProducts = result.products || [];
          s.recipeQuery = d.query;
          s.recipeSearched = true;
        } else {
          const endpoint = base(s) + '/dining/recipes/' + encodeURIComponent(k === 'recipe-open' ? d.productId : s.recipe.productId);
          const components = [...f.querySelectorAll('[data-recipe-row]')].map(row => ({
            productId: row.querySelector('[name=ingredient]').value,
            quantity: row.querySelector('[name=quantity]').value,
          }));
          if (k === 'recipe-save' && !components.length && s.recipe.components.length && !window.confirm('Gỡ công thức cho món này?')) return;
          const result = await S.fn.apiRequest(endpoint, k === 'recipe-save' ? { method: 'PUT', body: { version: s.recipe.version, components } } : undefined);
          if (state() !== s || S.state.page !== 'dining') return;
          s.recipe = result.recipe;
          if (k === 'recipe-save') S.fn.toast('Đã lưu công thức', result.recipe.name, 'success');
        }
        S.fn.render();
        return;
      }

      if (k === 'search') {
        const q = new URLSearchParams({ q: d.query || '', status: 'active', limit: '45' });
        const v = await S.fn.apiRequest(base(s) + '/products?' + q);
        if (state() === s && S.state.page === 'dining') {
          s.product = (v.products || []).filter(x => !x.serial_tracked);
          s.query = d.query || '';
          s.queried = Boolean(d.query);
          S.fn.render();
        }
        return;
      }

      if (k === 'res-create') {
        const reservedIso = d.reservedFor ? new Date(d.reservedFor).toISOString() : undefined;
        await S.fn.apiRequest(base(s) + '/dining/reservations', {
          method: 'POST',
          body: {
            customerName: d.customerName,
            customerPhone: d.customerPhone,
            partySize: Number(d.partySize),
            reservedFor: reservedIso,
            status: d.status || 'booked',
            tableId: d.tableId || undefined,
            depositVnd: d.depositVnd || '0',
            depositMethod: d.depositMethod || 'cash',
            notes: d.notes || '',
          },
        });
        S.fn.closeModal();
        await Promise.all([S.fn.loadDining(), loadReservations(true)]);
        S.fn.toast('Đã tạo lịch đặt bàn', d.customerName, 'success');
        return;
      }

      // Pay / Pay-split
      if (k === 'pay' || k === 'pay-split') {
        const model = currentModel();
        let activeLines = s.data.lines.filter(l => l.service_id === sid && l.state !== 'cancelled' && l.paid_quantity < l.quantity);
        let svcVersion = Number(d.version);

        if (k === 'pay' && model === 'cafe') {
          const hasDraft = activeLines.some(l => l.state === 'draft');
          if (hasDraft) {
            await S.fn.apiRequest(base(s) + '/dining/services/' + sid + '/send', { method: 'POST', body: {} });
          }
          const flowNext = { draft: ['sent', 'preparing', 'ready', 'served'], sent: ['preparing', 'ready', 'served'], preparing: ['ready', 'served'], ready: ['served'], served: [] };
          for (const l of activeLines) {
            for (const step of flowNext[l.state] || []) {
              await S.fn.apiRequest(base(s) + '/dining/services/' + sid + '/lines/' + l.id + '/status', {
                method: 'POST',
                body: { state: step, attempt: Number(l.remake_count || 0) },
              });
            }
          }
          const fresh = await S.fn.apiRequest(base(s) + '/dining');
          s.data = fresh;
          const freshSvc = fresh.services.find(v => v.id === sid);
          if (freshSvc) svcVersion = Number(freshSvc.version);
          activeLines = fresh.lines.filter(l => l.service_id === sid && l.state === 'served' && l.paid_quantity < l.quantity);
        } else {
          activeLines = s.data.lines.filter(l => l.service_id === sid && l.state === 'served' && l.paid_quantity < l.quantity);
        }

        const products = new Map(), selected = [];
        let dueTotal = 0n;
        for (const x of activeLines) {
          const qty = k === 'pay' ? x.quantity - x.paid_quantity : Number(d['portion.' + x.id] || 0);
          if (qty < 1) continue;
          selected.push({ id: x.id, quantity: qty });
          dueTotal += toBig(unitPrice(x)) * BigInt(qty);
          for (const id of [x.product_id, ...(x.add_on_ids || [])]) {
            products.set(id, (products.get(id) || 0) + qty);
          }
        }
        if (!selected.length) throw Error('Chưa có món đã phục vụ để thu.');

        let tenders;
        if (k === 'pay-split' || d.payMode === 'mixed') {
          const cashVal = toBig(d.cashReceived || 0);
          const bankVal = toBig(d.bankReceived || 0);
          if (cashVal + bankVal !== dueTotal) throw Error('Tổng tiền mặt và chuyển khoản phải bằng ' + money(dueTotal) + '.');
          tenders = [
            { method: 'cash', amountReceivedVnd: String(cashVal) },
            { method: 'bank_transfer', amountReceivedVnd: String(bankVal) },
          ];
        } else if (d.payMode === 'cash') {
          if (toBig(d.cashTendered || 0) < dueTotal) throw Error('Tiền khách đưa chưa đủ.');
          tenders = [{ method: 'cash', amountReceivedVnd: String(dueTotal) }];
        } else {
          const m = ['bank_qr', 'bank_transfer', 'card'].includes(d.payMode) ? d.payMode : 'bank_qr';
          tenders = [{ method: m, amountReceivedVnd: String(dueTotal) }];
        }

        const body = {
          items: [...products].map(([productId, quantity]) => ({ productId, quantity })),
          diningServiceId: sid,
          diningAllocation: { version: svcVersion, lines: selected },
          warehouseId: S.state.selectedWarehouseId || undefined,
          tenders,
        };
        const res = await S.fn.apiRequest(base(s) + '/sales', {
          method: 'POST',
          body,
          headers: { 'idempotency-key': token(body) },
        });
        S.fn.closeModal();
        if (state() === s && S.state.page === 'dining') {
          S.fn.toast(res.diningSettlement?.closed ? 'Đã thu tiền' : 'Đã thu phần đã chọn', res.order.number, 'success');
          if (res.diningSettlement?.closed && s.activeServiceId === sid) s.activeServiceId = '';
          await S.fn.loadDining();
        }
        return;
      }

      let url = base(s) + '/dining';
      let body = d;
      if (k === 'table') url += '/tables';
      else if (k === 'open') url += '/services';
      else if (k === 'open-takeaway') {
        url += '/services';
        body = { serviceKind: 'takeaway', counterLabel: d.counterLabel || 'Mang đi', partySize: Number(d.partySize || 1) };
      }
      else if (k === 'refund-paid') { url += '/services/' + sid + '/lines/' + f.dataset.line + '/refund-paid'; body.quantity = Number(d.quantity); }
      else if (k === 'fees') url += '/services/' + sid + '/fees';
      else if (k === 'reprint-bar') { url += '/services/' + sid + '/reprint-ticket'; body = { station: 'bar' }; }
      else if (k === 'reprint-kitchen') { url += '/services/' + sid + '/reprint-ticket'; body = { station: 'kitchen' }; }
      else if (k === 'qr-token') url += '/services/' + sid + '/qr-token';
      else if (k === 'line-add') {
        if (f.dataset.menuVersion === undefined) throw Error('Chờ tải tùy chọn món.');
        for (const group of f.querySelectorAll('[data-order-group]')) {
          const n = group.querySelectorAll('input:checked').length;
          if (n < Number(group.dataset.min) || n > Number(group.dataset.max)) {
            throw Error(group.querySelector('legend').textContent + ': số lựa chọn chưa hợp lệ.');
          }
        }
        body.menuSelection = { version: Number(f.dataset.menuVersion), choices: new FormData(f).getAll('menuChoice').filter(Boolean).sort() };
        delete body.menuChoice;
        url += '/services/' + sid + '/lines';
        body.submissionId = token(body);
      }
      else if (k === 'line') { url += '/services/' + sid + '/lines/' + f.dataset.line + '/status'; body.attempt = Number(d.attempt); }
      else if (k === 'send' || k === 'cancel' || k === 'move' || k === 'merge' || k === 'close-paid') {
        url += '/services/' + sid + '/' + k;
      }
      if (k === 'merge') {
        body.sourceVersion = Number(d.sourceVersion);
        body.targetVersion = Number(f.querySelector('[name=targetServiceId]').selectedOptions[0]?.dataset.version);
      }
      if (k === 'close-paid') body.version = Number(d.version);

      const res = await S.fn.apiRequest(url, { method: 'POST', body });
      if (['table', 'move', 'merge', 'fees'].includes(k)) S.fn.closeModal();
      if (k === 'open-takeaway' && res?.service?.id) s.activeServiceId = res.service.id;
      if (k === 'reprint-bar' || k === 'reprint-kitchen') {
        S.fn.toast('Đã in lại phiếu ' + (k === 'reprint-bar' ? 'Bar' : 'Bếp'), `${res.lines?.length || 0} món`, 'success');
      }
      if (k === 'qr-token') {
        await S.fn.loadDining();
        openProformaModal(sid);
        return;
      }
      if (state() === s && S.state.page === 'dining') {
        await S.fn.loadDining();
      }
    } catch (err) {
      if (state() === s && f.isConnected) {
        let a = f.querySelector('[role=alert]');
        if (!a) { a = document.createElement('p'); a.setAttribute('role', 'alert'); f.append(a); }
        a.textContent = err.message;
      }
    } finally {
      delete f.dataset.pending;
      if (button) button.disabled = false;
    }
  }, true);
})(window.Slink);
