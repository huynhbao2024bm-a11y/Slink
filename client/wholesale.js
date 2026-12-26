(function (S) {
  'use strict';
  const e = v => S.fn.esc(String(v ?? ''));
  const fmt = new Intl.NumberFormat('vi-VN');
  const money = x => fmt.format(BigInt(x || 0)) + ' ₫';
  const status = {
    issued: 'Báo giá',
    converted: 'Đã chuyển đơn',
    cancelled: 'Đã hủy',
    superseded: 'Đã thay thế',
    reserved: 'Giữ tồn',
    partial: 'Đang giao',
    delivered: 'Hoàn tất',
  };
  const pickLabel = { pending: 'Chờ soạn', picking: 'Đang soạn', packed: 'Đã đóng gói', handed_over: 'Đã bàn giao' };
  const delLabel = { pending: 'Chờ giao', dispatched: 'Đang giao', delivered: 'Đã ký nhận', failed_retry: 'Giao lại', returned: 'Hoàn về' };
  const VALID_TABS = new Set(['', 'quotes', 'fulfillment']);
  const btn = (label, main = false) => `<button type='submit' class='btn ${main ? 'btn-primary' : 'btn-secondary'}'>${e(label)}</button>`;
  const fm = (k, key, inner, cls = 'lodging-form') => `<form data-ws='${e(k)}' data-key='${e(key || '')}' class='${e(cls)}'>${inner}</form>`;
  let cache;
  const state = () => {
    const store = S.state.store.id;
    if (cache?.store !== store) {
      cache = {
        store,
        seq: 0,
        lines: [],
        metadata: {},
        products: [],
        customers: [],
        warehouses: [],
        customerDetails: {},
        orderFilter: 'all',
        quoteFilter: 'all',
        fulfillFilter: 'all',
        selectedId: '',
        composerOpen: null,
      };
    }
    return cache;
  };
  const base = s => '/api/stores/' + encodeURIComponent(s.store);
  const todayPlus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  const activeTab = () => (VALID_TABS.has(S.state.verticalSubtab) ? (S.state.verticalSubtab || '') : '');

  function saveDraft(s) {
    const f = S.dom.root.querySelector("form[data-ws='quote']");
    if (f) {
      s.metadata = Object.fromEntries(new FormData(f));
      s.lines = s.lines.map(l => ({ ...l, quantity: s.metadata['qty.' + l.id] ?? l.quantity, unit: s.metadata['unit.' + l.id] ?? l.unit }));
    }
  }

  async function ensureCustomerDetail(s, customerId) {
    const details = s.customerDetails;
    if (!customerId || details[customerId]) return;
    details[customerId] = { loading: true };
    try {
      const r = await S.fn.apiRequest(base(s) + '/customers/' + encodeURIComponent(customerId));
      details[customerId] = r.customer?.balance_vnd != null ? r.customer : { error: true };
    } catch (_err) {
      details[customerId] = { error: true };
    }
    // A late response can only update the cache it started with.
    if (state() === s && details === s.customerDetails && S.state.page === 'wholesale') refreshCredit(s);
  }

  S.fn.loadWholesale = async (offset = 0) => {
    const s = state(), seq = ++s.seq; s.error = ''; s.loading = true;
    if (S.state.page === 'wholesale' && !s.data) S.fn.render();
    try {
      const [d, w] = await Promise.all([S.fn.apiRequest(base(s) + '/wholesale?offset=' + offset), S.fn.apiRequest(base(s) + '/warehouses?view=picker')]);
      if (state() === s && seq === s.seq) {
        s.data = d;
        s.warehouses = w.warehouses.filter(x => x.status === 'active');
        if (d.quotes?.length && !d.quotes.some(q => q.id === s.selectedId)) {
          s.selectedId = d.quotes[0].id;
        }
      }
    } catch (err) { if (state() === s && seq === s.seq) s.error = err.message; }
    finally {
      if (state() === s && seq === s.seq) {
        s.loading = false;
        // A delivery, collection or manual refresh can change both visible balances.
        s.customerDetails = {};
        if (S.state.page === 'wholesale') {
          S.fn.render();
          if (s.metadata.customerId) ensureCustomerDetail(s, s.metadata.customerId);
        }
      }
    }
  };

  function opt(row, display, sel) { return `<option value='${e(row.id)}'${row.id === sel ? ' selected' : ''}>${e(display)}</option>`; }

  // Refresh just the balances. Replacing the page here loses input, focus and open drawers.
  function refreshCredit(s) {
    const form = S.dom.root.querySelector("form[data-ws='quote']");
    const draft = form?.querySelector('[data-ws-draft-credit]');
    if (draft) {
      let total = 0n;
      for (const line of s.lines) {
        const qty = form.elements.namedItem('qty.' + line.id)?.value;
        const price = form.elements.namedItem('unit.' + line.id)?.value;
        if (/^\d+$/.test(qty) && /^\d+$/.test(price)) total += BigInt(qty) * BigInt(price);
      }
      draft.innerHTML = creditSummaryHtml(s, form.elements.namedItem('customerId')?.value, total);
    }
    const detail = S.dom.root.querySelector('[data-ws-credit]');
    if (detail) detail.innerHTML = creditSummaryHtml(s, detail.dataset.wsCredit, BigInt(detail.dataset.pendingVnd));
  }

  function creditSummaryHtml(s, customerId, pendingVnd = 0n) {
    const info = s.customerDetails[customerId];
    if (!customerId) return '';
    if (!info || info.loading) return '';
    if (info.error) return "<span role='status'>Chưa tải được công nợ.</span>";
    const bal = BigInt(info.balance_vnd || '0');
    const lim = BigInt(info.credit_limit_vnd || '0');
    const projected = bal + pendingVnd;
    const over = lim > 0n && projected > lim;
    return `<div class='tabular' style='display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0'>
      <span>Công nợ hiện tại: <strong>${e(money(bal))}</strong></span>
      <span>Hạn mức: <strong>${lim > 0n ? e(money(lim)) : 'Không giới hạn'}</strong></span>
      ${over ? `<span class='badge badge-danger'>Vượt hạn mức (${e(money(projected - lim))})</span>` : ''}
    </div>`;
  }

  function approval(q, today) {
    if (q.state !== 'issued') return '';
    const convert = q.valid_until >= today
      ? fm('convert', q.id, btn('Duyệt & giữ tồn', true))
      : `<span class='badge badge-danger'>Báo giá đã hết hạn</span>`;
    return `<div class='lodging-actions' style='margin-top:8px'>
      ${convert}
      ${fm('revise', q.id, btn('Tạo bản sửa đổi'))}
      <details><summary>Hủy báo giá</summary>${fm('quote-cancel', q.id, "<label>Lý do<input required name='reason' maxlength='240'></label>" + btn('Xác nhận hủy'))}</details>
    </div>`;
  }

  function shipment(q) {
    if (!['reserved', 'partial'].includes(q.order_state)) return '';
    const pickForm = fm('picking', q.order_id, `<label>Trạng thái soạn<select name='pickingStatus'>
      ${Object.entries(pickLabel).map(([k, v]) => `<option value='${e(k)}'${k === q.picking_status ? ' selected' : ''}>${e(v)}</option>`).join('')}
    </select></label>` + btn('Lưu lệnh soạn'));
    return `<div style='margin-top:10px;border-top:1px solid var(--border);padding-top:10px'>
      ${pickForm}
      <details open style='margin-top:8px'><summary>Giao đợt &amp; tạo công nợ</summary>
        ${fm('ship', q.order_id, `<label>Mã phiếu giao<input name='reference' required maxlength='40' placeholder='PG-001'></label>
          ${q.lines.filter(l => l.quantity > l.delivered).map(l => `<label>${e(l.product_name)} (còn <span class='tabular'>${e(l.quantity - l.delivered)}</span>)<input type='number' name='deliver.${e(l.product_id)}' min='0' max='${e(l.quantity - l.delivered)}' value='0' step='1' required></label>`).join('')}` + btn('Ghi nhận đã giao & thu nợ', true))}
      </details>
      <details style='margin-top:6px'><summary>Hủy phần còn lại</summary>${fm('cancel', q.order_id, "<label>Lý do<input required name='reason' maxlength='240'></label>" + btn('Giải phóng tồn chưa giao'))}</details>
    </div>`;
  }

  function deliveries(q) {
    if (!q.deliveries.length) return '';
    return `<div style='margin-top:10px;border-top:1px solid var(--border);padding-top:10px'>
      <h4>Phiếu giao &amp; Thu tiền</h4>
      <div style='display:grid;gap:8px;margin-top:6px'>${q.deliveries.map(d => {
        const lines = d.lines.map(l => e(q.lines.find(x => x.product_id === l.product_id)?.product_name) + ' × ' + e(l.quantity)).join(', ');
        const pay = BigInt(d.due_vnd) > 0n ? `<details><summary>Ghi nợ / Thu tiền ${e(d.order_number)}</summary>${fm('pay', d.sale_order_id,
          `<label>Số tiền (₫)<input name='amountVnd' type='number' required min='1' max='${e(d.due_vnd)}' value='${e(d.due_vnd)}' step='1'></label>
          <label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản</option><option value='cash'>Tiền mặt</option></select></label>` + btn('Lưu khoản thu', true))}</details>` : '';
        const ret = d.status !== 'voided' && d.lines.length ? `<details><summary>Trả hàng ${e(d.reference)}</summary>${fm('ws-return', `${q.order_id}|${d.id}`,
          d.lines.map(l => `<label>${e(q.lines.find(x => x.product_id === l.product_id)?.product_name)} (đã giao ${e(l.quantity)})<input type='number' name='ret.${e(l.product_id)}' min='0' max='${e(l.quantity)}' value='0' step='1'></label>`).join('')
          + `<label>Lý do<input name='reason' required minlength='2' maxlength='240'></label>
          <label>Xử lý<select name='refundMethod'><option value='credit'>Cấn trừ công nợ</option><option value='bank_transfer'>Hoàn chuyển khoản</option><option value='cash'>Hoàn tiền mặt</option></select></label>` + btn('Xác nhận trả hàng'))}</details>` : '';
        const delTrack = d.status !== 'voided' ? `<details><summary>Biên nhận giao</summary>${fm('delivery-status', d.id,
          `<label>Trạng thái<select name='deliveryStatus'>${Object.entries(delLabel).filter(([k]) => k !== 'pending').map(([k, v]) => `<option value='${e(k)}'${k === d.delivery_status ? ' selected' : ''}>${e(v)}</option>`).join('')}</select></label>
          <label>Ghi chú / Người ký<input name='failedReason' maxlength='240'></label>` + btn('Cập nhật giao nhận'))}</details>` : '';
        return `<div class='lodging-room'>
          <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap'>
            <strong class='tabular'>${e(d.reference)} · ${e(d.order_number)}</strong>
            ${d.status === 'voided' ? `<span class='badge badge-danger'>Đã hủy</span>` : `<span class='badge badge-neutral'>${e(delLabel[d.delivery_status || 'pending'] || 'Đã xuất')}</span>`}
          </div>
          <div class='tabular'>${e(lines)}</div>
          <div class='tabular'>Giá trị: <strong>${e(money(d.total_vnd))}</strong> · Còn thu: <strong>${e(money(d.due_vnd))}</strong></div>
          <div class='lodging-actions'>${pay}${delTrack}${ret}</div>
        </div>`;
      }).join('')}</div></div>`;
  }

  const groupNames = { agency: 'Đại lý', wholesale: 'Khách sỉ' };
  const optionalPolicy = (l, customer) => (l.pricedAt === String(l.quantity) && l.pricedFor === customer ? l.pricing : null);
  function ruleTier(x = {}) {
    return `<div class='lodging-form' data-ws-tier><label>Từ SL<input data-tier-from type='number' min='1' max='1000000' required step='1' value='${e(x.from ?? '')}'></label>
      <label>Đơn giá bậc (₫)<input data-tier-unit type='number' min='1' max='999999999999' required step='1' value='${e(x.unitVnd ?? '')}'></label>
      <button type='button' class='btn btn-secondary' data-tier-remove>Bỏ bậc</button></div>`;
  }

  function renderPolicy(s) {
    if (S.state.store.role !== 'owner') return '';
    const p = s.policy, group = s.policyGroup || 'agency', rule = p?.rules[group];
    const products = s.products.map(x => opt(x, x.name, p?.productId)).join('');
    return `<section class='panel slink-action-drawer'><details data-ws-pricing${s.policyOpen ? ' open' : ''}><summary>Bảng giá bậc &amp; MOQ theo nhóm khách</summary>
      <div style='margin-top:8px'>
      ${products ? fm('policy-open', '', `<label>Mặt hàng<select name='productId' required>${products}</select></label>` + btn('Mở quy tắc bán sỉ')) : `<span class='badge badge-neutral'>Tìm hàng trước để cấu hình</span>`}
      ${p ? `<h3 style='margin-top:8px'>${e(p.name)} · v${e(p.version)}</h3>` +
        fm('policy-group', '', `<label>Nhóm khách<select name='customerType'>${Object.entries(groupNames).map(([id, name]) => opt({ id }, name, group)).join('')}</select></label>` + btn('Chọn nhóm')) +
        fm('policy-save', '', `<div style='width:100%'><strong>${e(groupNames[group])}</strong></div>
          <label>Đặt tối thiểu (MOQ)<input name='minimum' type='number' required min='1' max='1000000' step='1' value='${e(rule?.minimum ?? 1)}'></label>
          <label>Bội số đóng gói<input name='multiple' type='number' required min='1' max='1000000' step='1' value='${e(rule?.multiple ?? 1)}'></label>
          <div data-ws-tiers style='width:100%;display:grid;gap:6px'>${(rule?.tiers || [{}]).map(ruleTier).join('')}</div>
          <button type='button' class='btn btn-secondary' data-tier-add>Thêm bậc giá</button>${btn('Lưu quy tắc bán sỉ', true)}`) +
        (rule ? fm('policy-clear', '', btn('Gỡ quy tắc nhóm')) : '') : ''}
      </div></details></section>`;
  }

  document.addEventListener('toggle', ev => {
    if (ev.target?.matches?.('[data-ws-composer]') && ev.target.isConnected && S.state.page === 'wholesale') state().composerOpen = ev.target.open;
    if (ev.target?.matches?.('[data-ws-pricing]') && ev.target.isConnected && S.state.page === 'wholesale') state().policyOpen = ev.target.open;
  }, true);

  document.addEventListener('click', ev => {
    if (S.state.page !== 'wholesale') return;
    const tierBtn = ev.target?.closest?.('[data-tier-remove],[data-tier-add]');
    if (tierBtn) {
      if (tierBtn.hasAttribute('data-tier-remove')) { tierBtn.closest('[data-ws-tier]').remove(); return; }
      const div = tierBtn.closest('form').querySelector('[data-ws-tiers]');
      if (div.children.length < 12) div.insertAdjacentHTML('beforeend', ruleTier());
      return;
    }
    const tabBtn = ev.target?.closest?.('[data-ws-tab]');
    if (tabBtn) {
      S.state.verticalSubtab = tabBtn.dataset.wsTab || '';
      S.fn.render();
      return;
    }
    const filterBtn = ev.target?.closest?.('[data-ws-filter]');
    if (filterBtn) {
      const s = state(), tab = activeTab();
      if (tab === 'quotes') s.quoteFilter = filterBtn.dataset.wsFilter || 'all';
      else if (tab === 'fulfillment') s.fulfillFilter = filterBtn.dataset.wsFilter || 'all';
      else s.orderFilter = filterBtn.dataset.wsFilter || 'all';
      S.fn.render();
      return;
    }
    const toggleComposer = ev.target?.closest?.('[data-ws-toggle-composer]');
    if (toggleComposer) {
      const s = state();
      const drawer = S.dom.root.querySelector('[data-ws-composer]');
      if (!drawer) {
        S.state.verticalSubtab = '';
        s.composerOpen = true;
        S.fn.render();
      } else {
        drawer.open = s.composerOpen = true;
      }
      S.dom.root.querySelector("[data-ws-composer] [name='search']")?.focus();
      return;
    }
    const applyDisc = ev.target?.closest?.('[data-ws-apply-discount]');
    if (applyDisc) {
      const form = applyDisc.closest("form[data-ws='quote']");
      if (!form) return;
      const pct = Number(form.querySelector('[data-ws-discount-pct]')?.value || 0);
      if (!Number.isFinite(pct) || pct < 0 || pct > 90) return;
      const s = state();
      s.lines = s.lines.map(l => {
        const pricing = optionalPolicy(l, form.elements.customerId?.value);
        if (pricing?.mode === 'tier') return l;
        const baseUnit = BigInt(l.baseUnit || l.unit || 0);
        const discounted = (baseUnit * BigInt(Math.round((100 - pct) * 100))) / 10000n;
        return { ...l, baseUnit: String(baseUnit), unit: String(discounted) };
      });
      S.fn.render();
      return;
    }
    const selCard = ev.target?.closest?.('[data-ws-select]');
    if (selCard) {
      const s = state();
      s.selectedId = selCard.dataset.wsSelect || '';
      S.fn.render();
      const q = s.data?.quotes?.find(x => x.id === s.selectedId);
      if (q) ensureCustomerDetail(s, q.customer_id);
    }
  });

  document.addEventListener('input', ev => {
    if (S.state.page !== 'wholesale' || !ev.target?.closest?.("form[data-ws='quote']")) return;
    const s = state();
    if (ev.target.name === 'customerId' || /^(qty|unit)\./.test(ev.target.name)) refreshCredit(s);
  });

  document.addEventListener('change', ev => {
    if (S.state.page !== 'wholesale' || !ev.target?.closest?.("form[data-ws='quote']")) return;
    const s = state();
    saveDraft(s);
    if (ev.target.name === 'customerId' && ev.target.value) ensureCustomerDetail(s, ev.target.value);
  });

  function renderSubtabBar(tab) {
    const tabs = [
      ['', 'Đơn sỉ'],
      ['quotes', 'Báo giá'],
      ['fulfillment', 'Giao hàng'],
    ];
    return `<div class='inventory-subtabs slink-desktop-hide-dup-tabs' role='tablist' aria-label='Nghiệp vụ bán sỉ'>
      ${tabs.map(([id, label]) => `<button type='button' role='tab' class='inventory-subtab ${tab === id ? 'active' : ''}' aria-selected='${tab === id ? 'true' : 'false'}' data-ws-tab='${e(id)}'>${e(label)}</button>`).join('')}
    </div>`;
  }

  function renderComposerPanel(s, d, openByDefault = false) {
    const data = s.metadata;
    const isOpen = s.composerOpen ?? openByDefault;
    let draftTotal = 0n;
    for (const l of s.lines) {
      try { draftTotal += BigInt(l.quantity || 0) * BigInt(l.unit || 0); } catch (_err) { /* ignore partial input */ }
    }
    const quote = `${s.revision ? `<div class='badge badge-info'>Sửa bản: ${e(s.revision.reference)}</div>` : ''}
      <label>Mã đơn / báo giá<input name='reference' required maxlength='40' value='${e(data.reference || '')}' placeholder='BG-001'></label>
      <label>Hạn báo giá<input type='date' name='validUntil' min='${e(d.today)}' required value='${e(data.validUntil || todayPlus(d.today, 7))}'></label>
      <label>Khách sỉ / đại lý<select name='customerId' required><option value=''>Chọn khách đã tìm</option>${s.customers.map(c => opt(c, c.name, data.customerId)).join('')}</select></label>
      <label>Kho xuất<select name='warehouseId' required>${s.warehouses.map(x => opt(x, x.name, data.warehouseId)).join('')}</select></label>
      <label>Hạn nợ (ngày)<input type='number' name='paymentTermsDays' min='0' max='365' step='1' value='${e(data.paymentTermsDays ?? 0)}'></label>
      <label>Ghi chú<input name='note' maxlength='240' value='${e(data.note || '')}'></label>
      <div data-ws-draft-credit style='width:100%'>${creditSummaryHtml(s, data.customerId, draftTotal)}</div>
      ${s.lines.length ? `<div style='width:100%;display:flex;gap:8px;align-items:end;flex-wrap:wrap'>
        <label>Chiết khấu (%)<input type='number' data-ws-discount-pct min='0' max='90' step='1' value='0'></label>
        <button type='button' class='btn btn-secondary' data-ws-apply-discount>Áp dụng CK</button>
        <strong class='tabular'>Tạm tính: ${e(money(draftTotal))}</strong>
      </div>` : ''}
      ${s.lines.map(l => {
        const pricing = optionalPolicy(l, data.customerId);
        return `<fieldset><legend>${e(l.name)}</legend><label>Số lượng<input name='qty.${e(l.id)}' min='1' max='1000000' type='number' required step='1' value='${e(l.quantity)}'></label>
          <label>Đơn giá (₫)<input type='number' required min='0' max='999999999999' step='1' name='unit.${e(l.id)}' value='${e(l.unit)}'${pricing?.mode === 'tier' ? ' readonly' : ''}></label>
          ${pricing?.mode === 'tier' ? `<span class='badge badge-info tabular' data-ws-price-note>Giá ${e(groupNames[pricing.customerType])} từ ${e(pricing.from)} · MOQ ${e(pricing.minimum)} · bội ${e(pricing.multiple)}</span>` : ''}</fieldset>`;
      }).join('')}
      ${s.lines.length && s.customers.length && s.warehouses.length ? `<button type='submit' formnovalidate value='preview' class='btn btn-secondary'>Tính giá bán sỉ</button>` + btn('Lưu báo giá', true) : ''}`;

    return `<section class='panel slink-action-drawer'><details data-ws-composer${isOpen ? ' open' : ''}><summary>+ Tạo đơn sỉ / báo giá</summary>
      <div style='margin-top:8px;display:grid;gap:8px'>
        ${fm('customer', '', "<label>Tìm khách sỉ<input name='search' required maxlength='80'></label>" + btn('Tìm khách sỉ'))}
        ${s.customerSearched && !s.customers.length ? `<span class='badge badge-danger'>Chưa có khách sỉ/đại lý</span>` : ''}
        ${fm('product', '', "<label>Tìm mặt hàng<input name='search' required maxlength='80'></label>" + btn('Tìm hàng'))}
        ${s.products.length ? fm('add', '', `<label>Mặt hàng<select name='productId' required>${s.products.map(p => opt(p, p.name)).join('')}</select></label>` + btn('Thêm vào báo giá')) : ''}
        ${s.productSearched && !s.products.length ? `<span class='badge badge-neutral'>Không thấy hàng</span>` : ''}
        ${s.lines.length ? fm('remove', '', `<label>Bỏ hàng<select name='productId'>${s.lines.map(p => opt(p, p.name)).join('')}</select></label>` + btn('Bỏ khỏi đơn')) : ''}
        ${fm('quote', '', quote)}
        ${s.revision ? fm('revision-abort', '', btn('Bỏ bản sửa')) : (s.lines.length || data.reference ? fm('revision-abort', '', btn('Xóa nháp')) : '')}
      </div></details></section>`;
  }

  function renderSelectedPane(s, d, q, tab) {
    if (!q) return `<aside class='slink-split-side' style='min-width:0'><section class='panel lodging-box' style='margin-top:0'><div class='empty-state'>Chọn một đơn sỉ hoặc báo giá để thao tác.</div></section></aside>`;
    let total = 0n, totalQty = 0, totalDel = 0;
    for (const l of q.lines) {
      total += BigInt(l.quantity) * BigInt(l.unit_vnd);
      totalQty += Number(l.quantity || 0);
      totalDel += Number(l.delivered || 0);
    }
    const stateKey = q.order_state || q.state;
    const badgeCls = stateKey === 'delivered' ? 'badge-success' : ['cancelled', 'superseded'].includes(stateKey) ? 'badge-danger' : 'badge-info';
    const daysLeft = daysBetween(d.today, q.valid_until);
    const expBadge = q.state === 'issued'
      ? (daysLeft < 0 ? `<span class='badge badge-danger'>Hết hạn</span>` : daysLeft <= 3 ? `<span class='badge badge-info tabular'>Còn ${e(daysLeft)} ngày</span>` : '')
      : '';
    const lineRows = q.lines.map(l => {
      const sub = BigInt(l.quantity) * BigInt(l.unit_vnd);
      return `<tr>
        <td>${e(l.product_name)}${l.pricing_snapshot?.mode === 'tier' ? ` <span class='badge badge-neutral'>${e(groupNames[l.pricing_snapshot.customerType])} ≥${e(l.pricing_snapshot.from)}</span>` : ''}</td>
        <td class='tabular'>${e(l.quantity)}</td>
        <td class='tabular'>${e(l.delivered)}</td>
        <td class='tabular'>${e(money(l.unit_vnd))}</td>
        <td class='tabular'><strong>${e(money(sub))}</strong></td>
      </tr>`;
    }).join('');

    const pickChecklist = tab === 'fulfillment' && q.order_id ? `<div style='margin:8px 0'>
      <strong>Phiếu soạn hàng (${e(pickLabel[q.picking_status || 'pending'])})</strong>
      <div class='tabular'>Tiến độ: ${e(totalDel)}/${e(totalQty)} đơn vị</div>
    </div>` : '';

    return `<aside class='slink-split-side' style='min-width:0'><section class='panel lodging-box' style='margin-top:0'>
      <div style='display:flex;justify-content:space-between;align-items:start;gap:8px;flex-wrap:wrap'>
        <div>
          <h2 class='tabular'>${e(q.reference)} · ${e(q.customer_name)}</h2>
          <div class='tabular'>${e(q.warehouse_name)} · Hạn ${e(q.valid_until)}${q.due_date ? ' · Hạn nợ ' + e(q.due_date) : ''}</div>
        </div>
        <div style='display:flex;gap:6px;flex-wrap:wrap'>
          <span class='badge ${badgeCls}'>${e(status[stateKey] || stateKey)}</span>
          ${expBadge}
        </div>
      </div>
      ${q.previous_reference ? `<div class='badge badge-neutral' style='margin-top:6px'>Sửa từ ${e(q.previous_reference)}</div>` : ''}
      ${q.cancel_reason ? `<div class='badge badge-danger' style='margin-top:6px'>${e(q.cancel_reason)}</div>` : ''}
      <div data-ws-credit='${e(q.customer_id)}' data-pending-vnd='${q.state === 'issued' ? total : 0n}'>${creditSummaryHtml(s, q.customer_id, q.state === 'issued' ? total : 0n)}</div>
      ${pickChecklist}
      <div class='lodging-scroll' style='margin:8px 0'>
        <table class='data-table'>
          <thead><tr><th>Mặt hàng</th><th>Đặt</th><th>Giao</th><th>Đơn giá</th><th>Thành tiền</th></tr></thead>
          <tbody>${lineRows}</tbody>
        </table>
      </div>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
        <strong class='tabular'>Tổng giá trị: ${e(money(total))}</strong>
        ${fm('export', q.id, btn('Tải thông tin báo giá'))}
      </div>
      ${approval(q, d.today)}
      ${shipment(q)}
      ${deliveries(q)}
    </section></aside>`;
  }

  S.fn.renderWholesale = () => {
    const s = state(), d = s.data, tab = activeTab();
    const h = `<header class='page-heading'><h1>Bán sỉ / đại lý</h1><div class='heading-actions'><button type='button' class='btn btn-primary' data-ws-toggle-composer>+ Tạo đơn sỉ</button></div></header>`;
    if (!d) {
      return h + renderSubtabBar(tab) + `<section class='panel lodging-box'><p role='status'>${e(s.error || (s.loading ? 'Đang tải…' : 'Chưa tải báo giá.'))}</p>${fm('reload', '', btn('Tải lại'))}</section>`;
    }

    const aging = d.aging || { currentVnd: '0', overdue1to30Vnd: '0', overdue31to60Vnd: '0', overdueOver60Vnd: '0' };
    const advances = Array.isArray(d.advances) ? d.advances : [];
    const openDueDeliveries = (d.quotes || []).flatMap(q => (q.deliveries || []).filter(del => del.status !== 'voided' && BigInt(del.due_vnd || '0') > 0n).map(del => ({ id: del.sale_order_id, customerId: q.customer_id, label: `${del.order_number} (${q.customer_name}) · còn ${money(del.due_vnd)}`, due: del.due_vnd })));
    const agingBar = `<div style='display:grid;gap:10px;margin-bottom:12px'>
      <div class='ws-aging-grid'>
        <article class='ws-aging-kpi'><span>Trong hạn</span><strong>${e(money(aging.currentVnd))}</strong></article>
        <article class='ws-aging-kpi is-warn'><span>Quá hạn 1–30 ngày</span><strong>${e(money(aging.overdue1to30Vnd))}</strong></article>
        <article class='ws-aging-kpi is-alert'><span>Quá hạn 31–60 ngày</span><strong>${e(money(aging.overdue31to60Vnd))}</strong></article>
        <article class='ws-aging-kpi is-danger'><span>Quá hạn &gt;60 ngày</span><strong>${e(money(aging.overdueOver60Vnd))}</strong></article>
      </div>
      <div class='slink-drawer-bar'>
        <details class='slink-action-drawer'><summary>Cọc ứng trước (${e(advances.length)}) &amp; Hợp đồng khung B2B</summary>
          <div style='margin-top:8px;display:grid;gap:8px'>
            ${s.customers.length ? fm('advance-create', '',
              `<label>Khách sỉ<select name='customerId' required>${s.customers.map(c => opt(c, c.name, s.metadata.customerId)).join('')}</select></label>
              <label>Số tiền cọc (₫)<input name='amountVnd' type='number' min='1' step='1' required></label>
              <label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản</option><option value='cash'>Tiền mặt</option></select></label>
              <label>Ghi chú<input name='note' maxlength='240'></label>` + btn('Ghi nhận tiền cọc', true)) : ''}
            ${advances.length ? `<ul>${advances.map(a => {
              const rem = BigInt(a.remaining_vnd || '0');
              const targets = openDueDeliveries.filter(x => x.customerId === a.customer_id);
              const applyForm = rem > 0n && targets.length ? fm('advance-apply', a.id, `<label>Đơn nợ<select name='saleOrderId' required>${targets.map(t => `<option value='${e(t.id)}'>${e(t.label)}</option>`).join('')}</select></label><label>Cấn trừ (₫)<input name='amountVnd' type='number' min='1' max='${e(a.remaining_vnd)}' step='1' required></label>` + btn('Cấn trừ cọc')) : '';
              const refundForm = rem > 0n ? `<details><summary>Hoàn cọc</summary>${fm('advance-refund', a.id, `<label>Số tiền hoàn (₫)<input name='amountVnd' type='number' min='1' max='${e(a.remaining_vnd)}' step='1' required></label><label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản</option><option value='cash'>Tiền mặt</option></select></label><label>Lý do<input name='reason' required minlength='2' maxlength='240'></label>` + btn('Hoàn tiền cọc'))}</details>` : '';
              return `<li class='tabular'><strong>${e(a.customer_name)}</strong> · Cọc ${e(money(a.amount_vnd))} · Còn <strong>${e(money(a.remaining_vnd))}</strong>${applyForm}${refundForm}</li>`;
            }).join('')}</ul>` : ''}
            <div class='lodging-form'>${fm('b2b-load', '', btn('Tải hợp đồng & báo cáo đại lý'))}</div>
            ${s.b2b ? `<div class='tabular'>Hợp đồng khung: <strong>${e((s.b2b.contracts || []).length)}</strong> · Đối tác đại lý: <strong>${e((s.b2b.agencies || []).length)}</strong></div>` : ''}
          </div>
        </details>
      </div>
    </div>`;

    let listQuotes = d.quotes || [];
    let filterButtons = [];
    if (tab === 'quotes') {
      filterButtons = [
        ['all', 'Tất cả'],
        ['expiring', 'Sắp hết hạn'],
        ['valid', 'Còn hạn'],
        ['expired', 'Hết hạn'],
      ];
      listQuotes = listQuotes.filter(q => {
        if (s.quoteFilter === 'expiring') return q.state === 'issued' && q.valid_until >= d.today && daysBetween(d.today, q.valid_until) <= 3;
        if (s.quoteFilter === 'valid') return q.state === 'issued' && q.valid_until >= d.today;
        if (s.quoteFilter === 'expired') return q.state === 'issued' && q.valid_until < d.today;
        return q.state === 'issued' || q.state === 'superseded' || q.state === 'cancelled';
      });
    } else if (tab === 'fulfillment') {
      filterButtons = [
        ['all', 'Tất cả'],
        ['reserved', 'Giữ tồn'],
        ['partial', 'Đang giao'],
        ['delivered', 'Hoàn tất'],
      ];
      listQuotes = listQuotes.filter(q => Boolean(q.order_id)).filter(q => s.fulfillFilter === 'all' || q.order_state === s.fulfillFilter);
    } else {
      filterButtons = [
        ['all', 'Tất cả'],
        ['draft', 'Nháp'],
        ['pending', 'Chờ duyệt'],
        ['reserved', 'Giữ tồn'],
        ['partial', 'Đang giao'],
        ['delivered', 'Hoàn tất'],
      ];
      listQuotes = listQuotes.filter(q => {
        if (s.orderFilter === 'draft') return q.state === 'issued' && !q.previous_quote_id;
        if (s.orderFilter === 'pending') return q.state === 'issued' && q.valid_until >= d.today;
        if (s.orderFilter === 'reserved') return q.order_state === 'reserved';
        if (s.orderFilter === 'partial') return q.order_state === 'partial';
        if (s.orderFilter === 'delivered') return q.order_state === 'delivered';
        return true;
      });
    }

    const currentFilter = tab === 'quotes' ? s.quoteFilter : tab === 'fulfillment' ? s.fulfillFilter : s.orderFilter;
    const selected = listQuotes.find(q => q.id === s.selectedId) || listQuotes[0] || null;
    if (selected && !s.customerDetails[selected.customer_id]) {
      queueMicrotask(() => ensureCustomerDetail(s, selected.customer_id));
    }

    const listCards = listQuotes.map(q => {
      let total = 0n, totalQty = 0, totalDel = 0;
      for (const l of q.lines) { total += BigInt(l.quantity) * BigInt(l.unit_vnd); totalQty += Number(l.quantity || 0); totalDel += Number(l.delivered || 0); }
      const stateKey = q.order_state || q.state;
      const isSel = selected && selected.id === q.id;
      const daysLeft = daysBetween(d.today, q.valid_until);
      const expTag = q.state === 'issued' && daysLeft <= 3 && daysLeft >= 0 ? ` · Còn ${daysLeft}d` : '';
      return `<article class='lodging-room ws-order-card is-${e(stateKey)}${isSel ? ' is-selected' : ''}' style='cursor:pointer' data-ws-select='${e(q.id)}'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap'>
          <h3 class='tabular' style='margin:0'>${e(q.reference)} · ${e(q.customer_name)}</h3>
          <span class='badge badge-neutral'>${e(status[stateKey] || stateKey)}${e(expTag)}</span>
        </div>
        <div class='tabular'>${e(q.warehouse_name)} · ${e(money(total))} · Giao ${e(totalDel)}/${e(totalQty)}</div>
        <div class='tabular'>Hạn ${e(q.valid_until)}${q.order_id ? ' · Soạn: ' + e(pickLabel[q.picking_status || 'pending']) : ''}</div>
      </article>`;
    }).join('');

    const leftPane = `<div class='slink-split-main' style='min-width:0'>
      <div style='display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px'>
        ${filterButtons.map(([id, label]) => `<button type='button' class='btn ${currentFilter === id ? 'btn-primary' : 'btn-secondary'}' data-ws-filter='${e(id)}'>${e(label)}</button>`).join('')}
      </div>
      ${tab !== 'fulfillment' ? `<div class='slink-drawer-bar'>${renderComposerPanel(s, d, tab === 'quotes')}${renderPolicy(s)}</div>` : ''}
      <section class='panel lodging-box'>
        <h2>${tab === 'quotes' ? 'Danh sách báo giá' : tab === 'fulfillment' ? 'Đơn chờ soạn &amp; giao hàng' : 'Danh sách đơn sỉ'}</h2>
        <div style='display:grid;gap:8px;margin-top:8px'>${listCards || `<div class='empty-state'>Chưa có dữ liệu phù hợp.</div>`}</div>
        <div class='lodging-form' style='margin-top:10px'>
          ${d.offset > 0 ? fm('page', Math.max(0, d.offset - 25), btn('Trang trước')) : ''}
          ${d.nextOffset === null ? '' : fm('page', d.nextOffset, btn('Trang sau'))}
        </div>
      </section>
    </div>`;

    const rightPane = renderSelectedPane(s, d, selected, tab);
    return h + renderSubtabBar(tab) + `<p role='status'>${e(s.error)}</p>` + (tab === '' ? agingBar : '') + `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  };

  function showError(f, err) {
    if (!f.isConnected) return;
    let p = f.querySelector('[role=alert]'); if (!p) { p = document.createElement('p'); p.setAttribute('role', 'alert'); f.append(p); }
    p.textContent = err.message;
  }

  function download(q) {
    const body = [`BÁO GIÁ ${q.reference}`, `Khách: ${q.customer_name}`, `Hạn: ${q.valid_until}`, '',
      ...q.lines.map(l => `${l.product_name} × ${l.quantity} × ${money(l.unit_vnd)} = ${money(BigInt(l.quantity) * BigInt(l.unit_vnd))}`),
      'Tổng: ' + money(q.lines.reduce((a, l) => a + BigInt(l.quantity) * BigInt(l.unit_vnd), 0n)), q.note || ''].join('\n');
    const href = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = href; a.download = 'Slink-' + q.reference.replace(/[^A-Z0-9._-]/g, '-') + '.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  document.addEventListener('submit', async (ev) => {
    const f = ev.target;
    if (!(f instanceof HTMLFormElement) || !f.dataset.ws || S.state.page !== 'wholesale') return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (f.dataset.pending) return;
    const s = state(), k = f.dataset.ws, key = f.dataset.key, d = Object.fromEntries(new FormData(f));
    saveDraft(s);
    const composer = f.closest('[data-ws-composer]');
    if (composer) s.composerOpen = composer.open;
    if (k === 'reload' || k === 'page') return S.fn.loadWholesale(Number(key) || 0);
    f.dataset.pending = 'yes';
    const button = ev.submitter || f.querySelector('button[type=submit]'); button.disabled = true;
    function token(data) {
      const serialized = JSON.stringify(data);
      if (f.dataset.payload !== serialized) { f.dataset.payload = serialized; f.dataset.token = crypto.randomUUID(); }
      return f.dataset.token;
    }
    try {
      if (k.startsWith('policy-')) {
        s.policyOpen = true;
        const route = base(s) + '/wholesale/pricing/' + encodeURIComponent(d.productId || s.policy.productId);
        if (k === 'policy-open') {
          const r = await S.fn.apiRequest(route);
          if (state() !== s || S.state.page !== 'wholesale') return;
          s.policy = r.policy; s.policyGroup = 'agency';
        } else if (k === 'policy-group') {
          s.policyGroup = d.customerType;
        } else {
          if (k === 'policy-clear' && !window.confirm('Gỡ quy tắc của nhóm khách này?')) return;
          const body = {
            version: s.policy.version, customerType: s.policyGroup, rule: k === 'policy-clear' ? null : {
              minimum: d.minimum, multiple: d.multiple, tiers: Array.from(f.querySelectorAll('[data-ws-tier]')).map(x => ({
                from: x.querySelector('[data-tier-from]').value, unitVnd: x.querySelector('[data-tier-unit]').value,
              })),
            }
          };
          const r = await S.fn.apiRequest(route, { method: 'PUT', body });
          if (state() !== s || S.state.page !== 'wholesale') return;
          s.policy = r.policy;
          s.lines = s.lines.map(l => ({ ...l, pricing: null }));
          S.fn.toast('Đã cập nhật quy tắc bán sỉ', r.policy.name, 'success');
        }
        return S.fn.render();
      }
      if (k === 'quote' && ev.submitter?.value === 'preview') {
        if (!d.customerId || !d.warehouseId) throw Error('Chọn khách sỉ và kho để tính giá.');
        const r = await S.fn.apiRequest(base(s) + '/wholesale/quote-pricing', {
          method: 'POST', body: {
            customerId: d.customerId, warehouseId: d.warehouseId, items: s.lines.map(l => ({ productId: l.id, quantity: l.quantity })),
          }
        });
        if (state() !== s || S.state.page !== 'wholesale' || !f.isConnected) return;
        saveDraft(s);
        if (s.metadata.customerId !== d.customerId || s.metadata.warehouseId !== d.warehouseId ||
          r.lines.some(x => String(x.quantity) !== String(s.lines.find(l => l.id === x.productId)?.quantity)))
          throw Error('Thông tin vừa thay đổi. Bấm tính giá lại.');
        const byId = new Map(r.lines.map(x => [x.productId, x]));
        s.lines = s.lines.map(l => {
          const x = byId.get(l.id); return {
            ...l, unit: x.pricing.unitVnd ?? l.unit, baseUnit: x.pricing.unitVnd ?? l.baseUnit ?? l.unit, pricing: x.pricing,
            pricedAt: String(x.quantity), pricedFor: d.customerId
          };
        });
        return S.fn.render();
      }
      if (['customer', 'product'].includes(k)) {
        const q = new URLSearchParams({ q: d.search, limit: '30', ...(k === 'customer' ? { view: 'picker' } : { status: 'active' }) });
        const r = await S.fn.apiRequest(base(s) + (k === 'customer' ? '/customers' : '/products') + '?' + q);
        if (state() !== s || S.state.page !== 'wholesale') return;
        if (k === 'customer') {
          const incoming = (r.customers || []).filter(c => ['agency', 'wholesale'].includes(c.customer_type));
          const selected = s.customers.find(x => x.id === s.metadata.customerId);
          s.customers = selected && !incoming.some(x => x.id === selected.id) ? [selected, ...incoming] : incoming;
          s.customerSearched = true;
        } else { s.products = (r.products || []).filter(x => x.inventory_tracked && !x.serial_tracked); s.productSearched = true; }
        return S.fn.render();
      }
      if (k === 'add' || k === 'remove') {
        if (k === 'remove') s.lines = s.lines.filter(p => p.id !== d.productId);
        else {
          const p = s.products.find(p => p.id === d.productId);
          if (!p || s.lines.some(l => l.id === p.id) || s.lines.length >= 50) throw Error('Không thể thêm hàng trùng hoặc quá 50 dòng.');
          s.lines.push({ id: p.id, name: p.name, quantity: '1', unit: p.sale_price_vnd, baseUnit: p.sale_price_vnd });
        }
        return S.fn.render();
      }
      if (k === 'revision-abort') { s.revision = null; s.metadata = {}; s.lines = []; s.composerOpen = false; return S.fn.render(); }
      if (k === 'revise') {
        if (s.lines.length || s.metadata.reference) throw Error('Đang có báo giá chưa lưu.');
        const q = s.data.quotes.find(q => q.id === key);
        s.revision = q;
        s.composerOpen = true;
        s.customers = [{ id: q.customer_id, name: q.customer_name }, ...s.customers.filter(c => c.id !== q.customer_id)];
        s.metadata = { customerId: q.customer_id, warehouseId: q.warehouse_id, validUntil: q.valid_until >= s.data.today ? q.valid_until : todayPlus(s.data.today, 7), note: q.note || '' };
        s.lines = q.lines.map(l => ({ id: l.product_id, name: l.product_name, quantity: String(l.quantity), unit: l.unit_vnd, baseUnit: l.unit_vnd }));
        S.fn.render(); S.dom.root.querySelector("form[data-ws='quote'] [name='reference']")?.focus(); return;
      }
      if (k === 'export') return download(s.data.quotes.find(q => q.id === key));
      if (k === 'b2b-load') {
        const [ct, rep] = await Promise.all([S.fn.apiRequest(base(s) + '/wholesale/contracts'), S.fn.apiRequest(base(s) + '/wholesale/reports')]);
        s.b2b = { contracts: ct.contracts || [], agencies: rep.agencies || [] };
        return S.fn.render();
      }
      let url = base(s) + '/wholesale', body = d, headers;
      if (k === 'quote') {
        url += '/quotes'; body = {
          customerId: d.customerId, warehouseId: d.warehouseId, reference: d.reference, validUntil: d.validUntil, paymentTermsDays: d.paymentTermsDays || '0', note: d.note,
          items: s.lines.map(l => {
            const p = optionalPolicy(l, d.customerId);
            return { productId: l.id, quantity: l.quantity, unitVnd: l.unit, ...(p ? { expectedPolicyVersion: p.policyVersion ?? null } : {}) };
          })
        };
        if (s.revision) body.previousQuoteId = s.revision.id;
        body.submissionId = token(body);
      } else if (k === 'advance-create') {
        url += '/advances'; body = { customerId: d.customerId, amountVnd: d.amountVnd, method: d.method, note: d.note }; body.submissionId = token(body);
      } else if (k === 'advance-apply') {
        url += '/advances/' + key + '/apply'; body = { saleOrderId: d.saleOrderId, amountVnd: d.amountVnd }; body.submissionId = token(body);
      } else if (k === 'advance-refund') {
        url += '/advances/' + key + '/refund'; body = { amountVnd: d.amountVnd, method: d.method, reason: d.reason }; body.submissionId = token(body);
      } else if (k === 'ws-return') {
        const [orderId, deliveryId] = String(key || '').split('|');
        const q = s.data.quotes.find(x => x.order_id === orderId);
        const del = q?.deliveries?.find(x => x.id === deliveryId);
        const items = (del?.lines || []).map(l => ({ productId: l.product_id, quantity: Number(d['ret.' + l.product_id] || 0) })).filter(i => i.quantity > 0);
        if (!items.length) throw Error('Nhập số lượng trả cho ít nhất một mặt hàng.');
        url += '/orders/' + orderId + '/return';
        body = { deliveryId, reason: d.reason, refundMethod: d.refundMethod, items }; body.submissionId = token(body);
      } else if (k === 'picking') {
        url += '/orders/' + key + '/picking-status';
      } else if (k === 'delivery-status') {
        url += '/deliveries/' + key + '/status';
      } else if (k === 'convert' || k === 'quote-cancel') {
        url += '/quotes/' + key + (k === 'convert' ? '/convert' : '/cancel');
      } else if (k === 'cancel') {
        url += '/orders/' + key + '/cancel-remainder';
      } else if (k === 'ship') {
        const q = s.data.quotes.find(x => x.order_id === key);
        const items = q.lines.map(l => ({ productId: l.product_id, quantity: Number(d['deliver.' + l.product_id] || 0) })).filter(i => i.quantity > 0);
        if (!items.length) throw Error('Nhập số lượng thực giao cho ít nhất một mặt hàng.');
        body = { customerId: q.customer_id, warehouseId: q.warehouse_id, wholesaleShipment: { orderId: key, reference: d.reference }, tenders: [], items };
        url = base(s) + '/sales'; headers = { 'idempotency-key': token(body) };
      } else if (k === 'pay') {
        url = base(s) + '/orders/' + key + '/payments'; headers = { 'idempotency-key': token(body) };
      } else return;
      const r = await S.fn.apiRequest(url, { method: 'POST', body, headers });
      if (state() !== s || S.state.page !== 'wholesale') return;
      if (k === 'quote') {
        s.lines = []; s.metadata = {}; s.revision = null; s.composerOpen = false;
        if (r.quote?.id) s.selectedId = r.quote.id;
      }
      S.fn.toast('Đã lưu', k === 'ship' ? 'Chứng từ ' + r.order.number : 'Đã cập nhật bán sỉ.', 'success');
      await S.fn.loadWholesale(k === 'quote' ? 0 : s.data.offset);
    } catch (err) { showError(f, err); }
    finally { delete f.dataset.pending; button.disabled = false; }
  }, true);
})(window.Slink);
