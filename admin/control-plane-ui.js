'use strict';

(function initControlPlaneUI() {
  const { api, escapeHtml, formatDateTime, formatVnd } = window.SlinkAdminApi;

  const featureLabels = {
    ai_voice_order: 'Lên đơn bằng giọng nói',
    ai_invoice_scan: 'Đọc ảnh phiếu nhập',
    ai_channel_order: 'Đọc đơn bán online',
    auto_tax_report: 'Xuất sổ kế toán TT152',
  };
  const normalize = text => String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const TAB_META = {
    'saas-finance': 'Doanh thu gói',
    'vietqr-orders': 'Duyệt VietQR',
    'support-tickets': 'Hỗ trợ Khách hàng (Tickets & SLA)',
    promos: 'Mã Khuyến mãi & Ưu đãi',
    'feature-flags': 'Phạm vi sử dụng tính năng',
    cms: 'CMS Trang chủ, Hướng dẫn & Thông báo',
    'tax-compliance': 'Báo cáo và giới hạn',
    'ops-inspector': 'Data, Webhook & Audit Rollback',
  };

  function storePicker(ids = [], single = false) {
    return `<div class="field store-picker" data-store-picker ${single ? 'hidden' : ''}>
      <label>${single ? 'Cửa hàng nhận' : 'Cửa hàng ưu tiên'}</label>
      <input type="search" autocomplete="off" placeholder="Tìm tên hoặc mã cửa hàng" data-find-store>
      <div data-store-matches aria-live="polite"></div>
      <div data-picked-stores>${ids.map(id => storeChip(id, id)).join('')}</div>
      <input type="hidden" ${single ? 'name="storeId"' : 'data-flag-field="allowedStoreIds"'} value="${escapeHtml(ids.join(','))}">
    </div>`;
  }

  function storeChip(id, name) {
    return `<button type="button" class="btn btn-outline" data-remove-store="${escapeHtml(id)}" aria-label="Bỏ ${escapeHtml(name)}">${escapeHtml(name)} ×</button>`;
  }

  const timers = new WeakMap();
  document.addEventListener('change', event => {
    if (event.target.matches('[data-cp-form=announcement-create] [name=targetSegment]')) {
      event.target.form.querySelector('[data-store-picker]').hidden = event.target.value !== 'store';
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('[data-find-store]')) {
      event.preventDefault();
      event.target.closest('[data-store-picker]').querySelector('[data-add-store]')?.focus();
    }
  });
  document.addEventListener('input', event => {
    const input = event.target;
    if (!input.matches('[data-find-store]')) return;
    const results = input.closest('[data-store-picker]').querySelector('[data-store-matches]');
    const q = input.value.trim();
    clearTimeout(timers.get(input));
    results.textContent = '';
    if (!q) return;
    const current = () => input.isConnected && input.value.trim() === q;
    timers.set(input, setTimeout(async () => {
      try {
        const response = await api('/api/platform/search?q=' + encodeURIComponent(q));
        if (!current()) return;
        results.innerHTML = response.items.filter(item => item.kind === 'store').map(item =>
          `<button type="button" data-add-store="${escapeHtml(item.id)}" data-name="${escapeHtml(item.title)}">${escapeHtml(item.title)} · ${escapeHtml(item.id.slice(0,8))}</button>`
        ).join('') || 'Không tìm thấy cửa hàng.';
      } catch {
        if (current()) results.textContent = 'Chưa tìm được. Hãy thử lại.';
      }
    }, 200));
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-add-store],[data-remove-store]');
    if (!button) return;
    const picker = button.closest('[data-store-picker]');
    const picked = picker.querySelector('[data-picked-stores]');
    const hidden = picker.querySelector('input[type=hidden]');
    if (button.dataset.addStore) {
      if (hidden.name === 'storeId') picked.replaceChildren();
      if (!hidden.value.split(',').includes(button.dataset.addStore) || hidden.name === 'storeId') {
        picked.insertAdjacentHTML('beforeend', storeChip(button.dataset.addStore, button.dataset.name));
      }
    } else button.remove();
    hidden.value = [...picked.children].map(node => node.dataset.removeStore).join(',');
    picker.querySelector('[data-store-matches]').replaceChildren();
    const input = picker.querySelector('[data-find-store]');
    input.value = '';
    input.focus();
    hidden.dispatchEvent(new Event('change', { bubbles:true }));
  });

  function isControlPlaneTab(tab) {
    return Object.hasOwn(TAB_META, tab);
  }

  async function loadTabData(tab) {
    if (tab === 'saas-finance') return api('/api/platform/saas-finance');
    if (tab === 'vietqr-orders') return api('/api/platform/vietqr-orders');
    if (tab === 'support-tickets') return api('/api/platform/support-tickets');
    if (tab === 'promos') return api('/api/platform/promos');
    if (tab === 'ops-inspector') return api('/api/platform/ops/inspector');
    if (['feature-flags', 'cms', 'tax-compliance'].includes(tab)) {
      const [settings, announcements] = await Promise.all([
        api('/api/platform/settings'),
        tab === 'cms' ? api('/api/platform/announcements') : Promise.resolve({ items: [] }),
      ]);
      return { settings, announcements: announcements.items || [] };
    }
    return {};
  }

  function renderTab(tab, data, role, search = '') {
    const empty = fallback => '<div class="row" role="status">' + (search ? 'Không tìm thấy trong danh sách. Xóa từ khóa để xem tất cả.' : fallback) + '</div>';
    const filterRows = rows => !search ? rows : rows.filter(row => [row.code, row.note, row.transfer_ref,
      row.store_name, row.promo_code, row.sender_note, row.review_note, row.subject, row.ticket_code,
      row.assigned_to, row.user_email, ...(row.messages || []).flatMap(m => [m.sender_name, m.body])]
      .some(field => normalize(field).includes(normalize(search))));
    if (search && Array.isArray(data.items)) data = { ...data, items: filterRows(data.items) };
    if (tab === 'saas-finance') {
      const amount = n => n == null ? '—' : escapeHtml(formatVnd(n));
      const f = data || {};
      const costs = f.costs || [];
      const catLabels = { domain: 'Tên miền', cloud: 'Cloud', database: 'Database', hosting: 'Hosting', email: 'Email', tools: 'Công cụ', marketing: 'Marketing', other: 'Khác' };
      const cycleLabels = { monthly: 'Hàng tháng', yearly: 'Hàng năm', one_time: 'Một lần' };
      return {
        toolbarHtml: '',
        listHtml: `
          <div class="ops-finance">
            <section class="ops-totals">
              <article><span>Tiền gói tháng này</span><strong data-month-revenue>${amount(f.revenueThisMonthVnd)}</strong><span>Trước hoàn tiền · Giờ Việt Nam</span></article>
              <article><span>Hoàn tiền gói</span><strong>${amount(f.refundedThisMonthVnd)}</strong><span>Trong tháng này</span></article>
              <article><span>Hạ tầng định kỳ</span><strong>${amount(f.monthlyInfraCostVnd)}</strong><span>Quy đổi mỗi tháng</span></article>
              <article><span>Còn lại sau hạ tầng</span><strong>${amount(f.netProfitThisMonthVnd)}</strong><span>Chưa trừ các chi phí khác</span></article>
            </section>
            <section class="ops-block">
              <h2>Chờ đối soát VietQR</h2>
              <span>${escapeHtml(f.pendingVietqrCount ?? '—')} yêu cầu · ${amount(f.pendingVietqrVnd)}</span>
            </section>
            <details class="ops-block"><summary>Gói đang dùng và số liệu ước tính</summary>
              <div class="ops-dates">Đang còn hạn <b>${escapeHtml(f.activeProStores ?? '—')}</b></div>
              <div class="ops-dates">Dùng thử / Gia hạn tạm <b>${escapeHtml(f.trialStores ?? '—')} / ${escapeHtml(f.graceStores ?? '—')}</b></div>
              <div class="ops-dates">Quy đổi tháng / năm <b>${amount(f.mrrVnd)} / ${amount(f.arrVnd)}</b></div>
              <div class="ops-dates">Bình quân mỗi cửa hàng <b>${amount(f.arpuVnd)}</b></div>
              <div class="ops-dates">Hết hạn trong 30 ngày <b>${escapeHtml(f.churned30d ?? '—')}</b></div>
            </details>
            ${role === 'super' ? `
              <form class="card cp-form" data-cp-form="infra-cost-add">
                <h3>Thêm khoản chi hạ tầng định kỳ</h3>
                <div class="form-grid-3">
                  <div class="field"><label>Nhà cung cấp *</label><input name="vendor" required placeholder="Supabase / Render / Resend..." /></div>
                  <div class="field"><label>Nhóm chi</label><select name="category"><option value="database">Database</option><option value="hosting">Hosting</option><option value="cloud">Cloud</option><option value="email">Email</option><option value="domain">Tên miền</option><option value="tools">Công cụ</option><option value="marketing">Marketing</option><option value="other">Khác</option></select></div>
                  <div class="field"><label>Chu kỳ</label><select name="cycle"><option value="monthly">Hàng tháng</option><option value="yearly">Hàng năm</option><option value="one_time">Một lần</option></select></div>
                  <div class="field"><label>Số tiền (VND) *</label><input name="amountVnd" type="number" min="0" required value="0" /></div>
                  <div class="field"><label>Ngày gia hạn (1-31)</label><input name="billingDay" type="number" min="1" max="31" /></div>
                  <div class="field"><label>Email quản trị TK</label><input name="ownerEmail" type="email" placeholder="admin@example.com" /></div>
                </div>
                <div class="field"><label>Ghi chú</label><input name="note" placeholder="Gói Pro / Thẻ thanh toán / Phương án bàn giao..." /></div>
                <button type="submit" class="btn btn-primary btn-sm" style="margin-top:8px">Lưu khoản chi</button>
              </form>` : ''}
            <div class="card">
              <h3>Danh mục nhà cung cấp &amp; chi phí định kỳ (${costs.length})</h3>
              ${costs.length ? costs.map((c) => `
                <div class="drawer-kv" style="align-items:center">
                  <span><strong>${escapeHtml(c.vendor)}</strong> (${escapeHtml(catLabels[c.category] || c.category)}) · ${escapeHtml(cycleLabels[c.cycle] || c.cycle)}${c.billing_day ? ' · Ngày ' + escapeHtml(c.billing_day) : ''}${c.owner_email ? ' · ' + escapeHtml(c.owner_email) : ''}${c.note ? ' — ' + escapeHtml(c.note) : ''}</span>
                  <span style="display:flex;gap:8px;align-items:center"><strong>${escapeHtml(formatVnd(c.amount_vnd))}</strong>${role === 'super' ? `<button type="button" class="btn btn-danger btn-sm" data-cp-action="infra-cost-delete" data-id="${escapeHtml(c.id)}">Xóa</button>` : ''}</span>
                </div>`).join('') : '<p class="muted-small">Chưa có khoản chi hạ tầng nào được ghi nhận.</p>'}
            </div>
          </div>`,
      };
    }

    if (tab === 'support-tickets') {
      const items = data.items || [];
      const stLabels = { open: 'Mới', in_progress: 'Đang xử lý', waiting_user: 'Chờ khách', closed: 'Đã đóng' };
      const stBadge = { open: 'badge-warn', in_progress: 'badge-info', waiting_user: 'badge-neutral', closed: 'badge-success' };
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Hàng chờ Ticket Hỗ trợ (SLA: phản hồi ≤ 4h · thanh toán/hệ thống ≤ 1h)</div></div>',
        listHtml: items.length ? items.map((t) => {
          const msgsHtml = (t.messages || []).map((m) => `<div style="padding:6px 8px;border:1px solid var(--border);border-radius:6px;font-size:13px"><strong>${escapeHtml(m.sender_name)}</strong> <small class="muted-small">(${escapeHtml(m.sender_type)} · ${escapeHtml(formatDateTime(m.created_at))})</small><div>${escapeHtml(m.body)}</div></div>`).join('');
          const canAct = ['super', 'ops'].includes(role);
          return `
            <article class="row" style="display:grid;gap:8px">
              <div class="row-head">
                <strong class="row-title"><code>${escapeHtml(t.ticket_code)}</code> · ${escapeHtml(t.subject)}</strong>
                <span class="badge ${stBadge[t.status] || 'badge-neutral'}">${escapeHtml(stLabels[t.status] || t.status)}</span>
              </div>
              <div class="row-meta">
                <span>Cửa hàng: <strong>${escapeHtml(t.store_name)}</strong></span>
                <span>Email: <strong>${escapeHtml(t.user_email)}</strong></span>
                <span>Loại: <strong>${escapeHtml(t.category)}</strong></span>
                <span>Phụ trách: <strong>${escapeHtml(t.assigned_to || 'Chưa gán')}</strong></span>
                <span>Cập nhật: <strong>${escapeHtml(formatDateTime(t.updated_at))}</strong></span>
              </div>
              <div style="display:grid;gap:6px">${msgsHtml}</div>
              ${canAct ? `
                <form data-cp-form="ticket-reply" data-id="${escapeHtml(t.id)}" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                  <input name="assignedTo" class="input-sm" value="${escapeHtml(t.assigned_to || '')}" placeholder="Phụ trách (CEO/COO/Ops)" style="width:160px" />
                  <input name="body" class="input-sm" required placeholder="Nhập câu trả lời cho khách..." style="flex:1;min-width:220px" />
                  <select name="nextStatus" class="input-sm"><option value="waiting_user">Chờ khách phản hồi</option><option value="in_progress">Đang xử lý</option><option value="closed">Trả lời &amp; Đóng</option></select>
                  <button type="submit" class="btn btn-primary btn-sm">Gửi phản hồi</button>
                  ${t.status !== 'closed' ? `<button type="button" class="btn btn-outline btn-sm" data-cp-action="ticket-close" data-id="${escapeHtml(t.id)}">Đóng Ticket</button>` : ''}
                </form>` : ''}
            </article>`;
        }).join('') : empty('Chưa có yêu cầu hỗ trợ nào.'),
      };
    }

    if (tab === 'vietqr-orders') {
      const items = data.items || [];
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Chuyển khoản VietQR · Tối đa 100 yêu cầu, ưu tiên chờ duyệt</div></div>',
        listHtml: items.length ? items.map(v => {
          const tier = v.plan_tier === 'business' ? 'Business' : 'Pro';
          const status = { approved:'Đã duyệt', pending:'Chờ duyệt', rejected:'Từ chối' }[v.status] || v.status;
          return `<article class="row transfer-review">
            <div class="row-main">
              <div class="row-head"><strong class="row-title">${escapeHtml(v.store_name)}</strong>
                <span class="badge ${v.status === 'approved' ? 'badge-success' : v.status === 'rejected' ? 'badge-danger' : 'badge-warn'}">${escapeHtml(status)}</span>
              </div>
              <div class="transfer-code">${escapeHtml(v.transfer_ref)}</div>
              <div class="row-meta">
                <span>${tier} · ${escapeHtml(v.plan_months)} tháng</span>
                <span>${escapeHtml(formatDateTime(v.created_at))}</span>
                ${v.promo_code ? '<span>Mã ' + escapeHtml(v.promo_code) + '</span>' : ''}
                ${v.sender_note ? '<span>' + escapeHtml(v.sender_note) + '</span>' : ''}
                ${v.review_note ? '<span>Đối soát · ' + escapeHtml(v.review_note) + '</span>' : ''}
              </div>
            </div>
            <div class="transfer-actions">
              <strong>${escapeHtml(formatVnd(v.amount_vnd))}</strong>
              ${v.status === 'pending' && ['super', 'ops'].includes(role) ? `
                <button type="button" class="btn btn-primary" data-cp-action="vietqr-approve" data-id="${escapeHtml(v.id)}">Đối soát</button>
                <button type="button" class="btn btn-outline" data-cp-action="vietqr-reject" data-id="${escapeHtml(v.id)}">Từ chối</button>
              ` : ''}
            </div>
          </article>`;
        }).join('') : empty('Chưa có yêu cầu chuyển khoản VietQR.'),
      };
    }

    if (tab === 'promos') {
      const items = data.items || [];
      return {
        toolbarHtml: role === 'auditor' ? '' : `
          <form class="card cp-form" data-cp-form="promo-upsert">
            <h3>Tạo / Cập nhật Mã khuyến mãi</h3>
            <div class="form-grid-3">
              <div class="field"><label>Mã (VD: SLINK20)</label><input name="code" required pattern="[A-Za-z0-9_\\-]{3,32}" placeholder="SLINK20" /></div>
              <div class="field"><label>Loại giảm</label><select name="discountType"><option value="percent">Phần trăm (%)</option><option value="fixed">Số tiền VND</option></select></div>
              <div class="field"><label>Giá trị giảm</label><input name="discountValue" type="number" min="1" required value="20" /></div>
              <div class="field"><label>Giới hạn lượt (trống = không giới hạn)</label><input name="maxUses" type="number" min="1" /></div>
              <div class="field"><label>Hết hạn (tùy chọn)</label><input name="validUntil" type="date" /></div>
              <div class="field"><label>Ghi chú</label><input name="note" maxlength="240" placeholder="Ưu đãi khai trương..." /></div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" style="margin-top:10px">Lưu mã khuyến mãi</button>
          </form>`,
        listHtml: items.length ? items.map((p) => `
          <article class="row">
            <div class="row-main">
              <div class="row-head">
                <strong class="row-title"><code>${escapeHtml(p.code)}</code></strong>
                <span class="badge ${p.enabled ? 'badge-success' : 'badge-neutral'}">${p.enabled ? 'Đang bật' : 'Đã tắt'}</span>
              </div>
              <div class="row-meta">
                <span>Mức giảm: <strong>${p.discount_type === 'percent' ? escapeHtml(p.discount_value) + '%' : escapeHtml(formatVnd(p.discount_value))}</strong></span>
                <span>Đã dùng: <strong>${escapeHtml(p.used_count)}${p.max_uses ? ' / ' + escapeHtml(p.max_uses) : ''}</strong></span>
                <span>Hết hạn: <strong>${p.valid_until ? escapeHtml(formatDateTime(p.valid_until)) : 'Không giới hạn'}</strong></span>
              </div>
            </div>
            <div class="row-actions">
              ${role === 'auditor' ? '' : `<button type="button" class="btn btn-outline btn-sm" data-cp-action="promo-edit" data-id="${escapeHtml(p.code)}">Sửa</button>
              <button type="button" class="btn btn-outline btn-sm" data-cp-action="promo-toggle" data-id="${escapeHtml(p.code)}">${p.enabled ? 'Tắt mã' : 'Bật lại'}</button>`}
            </div>
          </article>`).join('') : empty('Chưa có mã khuyến mãi nào.'),
      };
    }

    if (tab === 'feature-flags') {
      const entry = data.settings?.['feature-flags'] || { revision: 0, value: {} };
      const flagCards = Object.entries(featureLabels).map(([flagKey, label]) => {
        const c = entry.value?.[flagKey] || {};
        const plans = c.allowedPlans?.length || c.explicitPlans ? [...c.allowedPlans] : ['free','trial','pro','business'];
        if (!c.explicitPlans && plans.includes('pro')) plans.push('business');
        const stores = Array.isArray(c.allowedStoreIds) ? c.allowedStoreIds : [];
        return `
          <div class="flag-policy" data-flag-card data-flag-key="${escapeHtml(flagKey)}">
            <div class="field">
              <label class="flag-name">${escapeHtml(label)}</label>
              <select data-flag-field="status">
                <option value="enabled" ${!c.killSwitch && c.enabled !== false ? 'selected' : ''}>Bật theo phạm vi</option>
                <option value="disabled" ${!c.killSwitch && c.enabled === false ? 'selected' : ''}>Tắt, trừ cửa hàng bật riêng</option>
                <option value="stopped" ${c.killSwitch ? 'selected' : ''}>Dừng cho tất cả cửa hàng</option>
              </select>
            </div>
            <div class="form-grid-3">
              <div class="field"><label>Ghi chú nội bộ</label><input type="text" maxlength="240" data-flag-field="description" value="${escapeHtml(c.description || '')}" /></div>
              <div class="field"><label>Tỷ lệ áp dụng (%)</label><input required type="number" min="0" max="100" data-flag-field="rolloutPercent" value="${escapeHtml(c.rolloutPercent ?? 100)}" /></div>
              ${storePicker(stores)}
            </div>
            <div class="check-grid">
              <span class="muted-small">Gói được phép:</span>
              <label><input type="checkbox" data-flag-plan="free" ${plans.includes('free') ? 'checked' : ''} /> Free</label>
              <label><input type="checkbox" data-flag-plan="trial" ${plans.includes('trial') ? 'checked' : ''} /> Trial</label>
              <label><input type="checkbox" data-flag-plan="pro" ${plans.includes('pro') ? 'checked' : ''} /> Pro</label>
              <label><input type="checkbox" data-flag-plan="business" ${plans.includes('business') ? 'checked' : ''} /> Business</label>
            </div>
          </div>`;
      }).join('');
      return {
        toolbarHtml: '',
        listHtml: `
          <form class="card cp-form" data-cp-form="config-flags" data-config-key="feature-flags" data-revision="${escapeHtml(entry.revision || 0)}" style="display:grid;gap:12px">

            <div data-flags-list style="display:grid;gap:10px">${flagCards}</div>
            <div class="field"><label>Lý do thay đổi</label><input name="reason" required minlength="3" value="Đổi phạm vi sử dụng tính năng" /></div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu phạm vi áp dụng</button>
          </form>`,
      };
    }

    if (tab === 'cms') {
      const cfg = data.settings || {};
      const vietqr = cfg.vietqr || { revision: 0, value: { enabled: false, bankBin: '', bankName: '', accountNo: '', accountName: '', transferPrefix: 'SLK', note: '' } };
      const cmsHome = cfg['cms-home'] || { revision: 0, value: {} };
      const ch = cmsHome.value || {};
      const guides = cfg.guides || { revision: 0, value: {} };
      const gv = guides.value || {};
      const anns = data.announcements || [];
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">CMS Trang chủ, Tài khoản VietQR, Hướng dẫn (/huong-dan) &amp; Phát Thông báo</div></div>',
        listHtml: `
          <div style="display:grid;gap:14px">
            <form class="card cp-form" data-cp-form="config-vietqr" data-config-key="vietqr" data-revision="${escapeHtml(vietqr.revision || 0)}">
              <h3>Ngân hàng nhận tiền VietQR trên /goi-slink (rev ${escapeHtml(vietqr.revision || 0)})</h3>
              <div class="form-grid-3">
                <label class="toggle-item"><input type="checkbox" name="enabled" ${vietqr.value?.enabled ? 'checked' : ''} /><span>Bật chuyển khoản VietQR thủ công</span></label>
                <div class="field"><label>Mã BIN ngân hàng (VD: 970422 MB, 970436 VCB)</label><input name="bankBin" value="${escapeHtml(vietqr.value?.bankBin || '')}" /></div>
                <div class="field"><label>Tên ngân hàng</label><input name="bankName" value="${escapeHtml(vietqr.value?.bankName || '')}" /></div>
                <div class="field"><label>Số tài khoản</label><input name="accountNo" value="${escapeHtml(vietqr.value?.accountNo || '')}" /></div>
                <div class="field"><label>Tên chủ tài khoản</label><input name="accountName" value="${escapeHtml(vietqr.value?.accountName || '')}" /></div>
                <div class="field"><label>Tiền tố nội dung CK</label><input name="transferPrefix" value="${escapeHtml(vietqr.value?.transferPrefix || 'SLK')}" /></div>
              </div>
              <div class="field"><label>Hướng dẫn hiển thị dưới mã QR</label><input name="note" value="${escapeHtml(vietqr.value?.note || '')}" /></div>
              <button type="submit" class="btn btn-primary btn-sm" style="margin-top:8px">Lưu thông tin VietQR</button>
            </form>

            <form class="card cp-form" data-cp-form="announcement-create">
              <h3>Gửi thông báo trong ứng dụng</h3>
              <div class="form-grid-3">
                <div class="field"><label>Tiêu đề</label><input name="title" required maxlength="160" placeholder="Thông báo bảo trì / tính năng mới..." /></div>
                <div class="field"><label>Kênh</label><select name="channel"><option value="in_app">Trong ứng dụng</option></select></div>
                <div class="field"><label>Phân khúc</label><select name="targetSegment"><option value="all">Tất cả cửa hàng</option><option value="trial">Đang dùng thử</option><option value="pro">Đang gói Pro</option><option value="expiring_soon">Sắp hết hạn (&lt;=3 ngày)</option><option value="store">Một cửa hàng</option></select></div>
              </div>
              ${storePicker([], true)}
              <div class="field"><label>Nội dung</label><textarea name="body" rows="2" required maxlength="2000"></textarea></div>
              <button type="submit" class="btn btn-primary btn-sm" style="margin-top:8px">Phát thông báo ngay</button>
              <div class="muted-small" style="margin-top:8px">Đã phát ${anns.length} thông báo gần đây${anns.length ? ': ' + anns.slice(0, 3).map((a) => escapeHtml(a.title)).join(' · ') : ''}.</div>
            </form>

            <form class="card cp-form" data-cp-form="config-cms-home" data-config-key="cms-home" data-revision="${escapeHtml(cmsHome.revision || 0)}" style="display:grid;gap:10px">
              <h3>Nội dung trang chủ (rev ${escapeHtml(cmsHome.revision || 0)})</h3>
              <div class="form-grid-3">
                <div class="field"><label>Tiêu đề Hero</label><input name="heroTitle" value="${escapeHtml(ch.heroTitle || '')}" /></div>
                <div class="field"><label>Nút CTA chính</label><input name="heroCtaPrimary" value="${escapeHtml(ch.heroCtaPrimary || '')}" /></div>
                <div class="field"><label>Nút CTA phụ</label><input name="heroCtaSecondary" value="${escapeHtml(ch.heroCtaSecondary || '')}" /></div>
                <div class="field"><label>Thông báo nổi (tùy chọn)</label><input name="noticeText" value="${escapeHtml(ch.noticeText || '')}" /></div>
              </div>
              <div class="field"><label>Mô tả Hero</label><textarea name="heroSubtitle" rows="2">${escapeHtml(ch.heroSubtitle || '')}</textarea></div>
              <div style="display:flex;justify-content:space-between;align-items:center"><strong>Câu hỏi thường gặp (FAQs)</strong><button type="button" class="btn btn-outline btn-sm" data-add-cms-faq>+ Thêm FAQ</button></div>
              <div data-cms-faqs-list style="display:grid;gap:8px">
                ${(ch.faqs || []).map((f) => `<div class="form-grid-3" data-cms-faq-row style="align-items:end;padding:8px;border:1px solid var(--border);border-radius:8px"><div class="field"><label>Câu hỏi</label><input data-faq-field="q" value="${escapeHtml(f.q || '')}" /></div><div class="field"><label>Trả lời</label><input data-faq-field="a" value="${escapeHtml(f.a || '')}" /></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa</button></div>`).join('')}
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center"><strong>Danh sách Onboarding</strong><button type="button" class="btn btn-outline btn-sm" data-add-cms-check>+ Thêm bước</button></div>
              <div data-cms-checks-list style="display:grid;gap:8px">
                ${(ch.onboardingChecklist || []).map((item) => `<div class="form-grid-3" data-cms-check-row style="align-items:end;padding:8px;border:1px solid var(--border);border-radius:8px"><div class="field"><label>Key</label><input data-check-field="key" value="${escapeHtml(item.key || '')}" /></div><div class="field"><label>Tiêu đề</label><input data-check-field="label" value="${escapeHtml(item.label || '')}" /></div><div class="field"><label>Mô tả</label><input data-check-field="description" value="${escapeHtml(item.description || '')}" /></div><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa</button></div>`).join('')}
              </div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật CMS Trang chủ" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu CMS Trang chủ</button>
            </form>

            <form class="card cp-form" data-cp-form="config-guides" data-config-key="guides" data-revision="${escapeHtml(guides.revision || 0)}" style="display:grid;gap:10px">
              <h3>Bài viết Hướng dẫn (/huong-dan) (rev ${escapeHtml(guides.revision || 0)})</h3>
              <div class="form-grid-3">
                <div class="field"><label>Tiêu đề trang</label><input name="title" value="${escapeHtml(gv.title || '')}" /></div>
                <div class="field" style="grid-column:span 2"><label>Mô tả ngắn</label><input name="subtitle" value="${escapeHtml(gv.subtitle || '')}" /></div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center"><strong>Danh mục &amp; Bài viết</strong><button type="button" class="btn btn-outline btn-sm" data-add-guide-cat>+ Thêm danh mục</button></div>
              <div data-guide-cats-list style="display:grid;gap:12px">
                ${(gv.categories || []).map((cat) => `
                  <div class="card" data-guide-cat style="padding:10px;border:1px solid var(--border);border-radius:8px;display:grid;gap:8px">
                    <div class="form-grid-3" style="align-items:end">
                      <div class="field"><label>Mã danh mục</label><input data-cat-field="id" value="${escapeHtml(cat.id || '')}" /></div>
                      <div class="field"><label>Tên danh mục</label><input data-cat-field="name" value="${escapeHtml(cat.name || '')}" /></div>
                      <div style="display:flex;gap:6px"><button type="button" class="btn btn-outline btn-sm" data-add-guide-article>+ Thêm bài</button><button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa mục</button></div>
                    </div>
                    <div data-guide-articles-list style="display:grid;gap:8px">
                      ${(cat.articles || []).map((a) => `
                        <div class="form-grid-3" data-guide-article style="padding:8px;background:var(--bg);border-radius:6px;align-items:end">
                          <div class="field"><label>ID bài</label><input data-art-field="id" value="${escapeHtml(a.id || '')}" /></div>
                          <div class="field"><label>Tiêu đề</label><input data-art-field="title" value="${escapeHtml(a.title || '')}" /></div>
                          <div class="field"><label>Phím tắt (tùy chọn)</label><input data-art-field="shortcut" value="${escapeHtml(a.shortcut || '')}" /></div>
                          <div class="field" style="grid-column:span 3"><label>Tóm tắt</label><input data-art-field="summary" value="${escapeHtml(a.summary || '')}" /></div>
                          <div class="field" style="grid-column:span 2"><label>Nội dung chi tiết</label><textarea data-art-field="body" rows="2">${escapeHtml(a.body || '')}</textarea></div>
                          <button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa bài</button>
                        </div>`).join('')}
                    </div>
                  </div>`).join('')}
              </div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật Hướng dẫn sử dụng" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Xuất bản Hướng dẫn</button>
            </form>
          </div>`,
      };
    }

    if (tab === 'tax-compliance') {
      const cfg = data.settings || {};
      const tax = cfg['tax-rules'] || { revision: 0, value: {} };
      const tv = tax.value || {};
      const remote = cfg['remote-config'] || { revision: 0, value: {} };
      const rv = remote.value || {};
      const limits = cfg.limits || { idleMinutes:180, loginAttempts:5, productImageMb:8 };
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Báo cáo và giới hạn hệ thống</div></div>',
        listHtml: `
          <div style="display:grid;gap:14px">
            <form class="card cp-form" data-cp-form="config-tax-rules" data-config-key="tax-rules" data-revision="${escapeHtml(tax.revision || 0)}" style="display:grid;gap:10px">
              <h3>Ghi chú và mức thuế tham khảo trong sổ Excel (rev ${escapeHtml(tax.revision || 0)})</h3>
              <div class="field"><label>Ghi chú đầu trang báo cáo thuế</label><input name="reportHeaderNote" value="${escapeHtml(tv.reportHeaderNote || '')}" /></div>
              <div style="display:flex;justify-content:space-between;align-items:center"><strong>Biểu thuế theo ngành</strong><button type="button" class="btn btn-outline btn-sm" data-add-tax-rule>+ Thêm biểu thuế</button></div>
              <div data-tax-rules-list style="display:grid;gap:8px">
                ${(tv.rules || []).map((r) => `
                  <div class="form-grid-3" data-tax-rule style="padding:8px;border:1px solid var(--border);border-radius:8px;align-items:end">
                    <div class="field"><label>Mã</label><input data-tax-field="code" value="${escapeHtml(r.code || '')}" /></div>
                    <div class="field"><label>Tên nhóm ngành</label><input data-tax-field="name" value="${escapeHtml(r.name || '')}" /></div>
                    <div class="field"><label>Ngành</label><select data-tax-field="industry"><option value="retail" ${r.industry === 'retail' ? 'selected' : ''}>Bán lẻ</option><option value="fnb" ${r.industry === 'fnb' ? 'selected' : ''}>F&amp;B</option><option value="service" ${r.industry === 'service' ? 'selected' : ''}>Dịch vụ</option><option value="other" ${r.industry === 'other' ? 'selected' : ''}>Khác</option></select></div>
                    <div class="field"><label>Thông tư</label><input data-tax-field="circularRef" value="${escapeHtml(r.circularRef || '')}" /></div>
                    <div class="field"><label>Thuế GTGT (%)</label><input data-tax-field="vatRatePct" value="${escapeHtml(r.vatRatePct || '1.0')}" /></div>
                    <div class="field"><label>Thuế TNCN (%)</label><input data-tax-field="pitRatePct" value="${escapeHtml(r.pitRatePct || '0.5')}" /></div>
                    <div class="field"><label>Ngưỡng DT (VND)</label><input type="number" data-tax-field="revenueThresholdVnd" value="${escapeHtml(r.revenueThresholdVnd ?? 100000000)}" /></div>
                    <div class="field"><label>Hiệu lực từ</label><input data-tax-field="effectiveFrom" value="${escapeHtml(r.effectiveFrom || '2026-01-01')}" /></div>
                    <div class="field"><label>Ghi chú</label><input data-tax-field="note" value="${escapeHtml(r.note || '')}" /></div>
                    <button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa biểu thuế</button>
                  </div>`).join('')}
              </div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật mức thuế tham khảo" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu nội dung báo cáo</button>
            </form>
            <form class="card cp-form" data-cp-form="config-remote" data-config-key="remote-config" data-revision="${escapeHtml(remote.revision || 0)}">
              <h3>Giới hạn và ghi chú (rev ${escapeHtml(remote.revision || 0)})</h3>
              <div class="form-grid-3">
                <div class="field"><label>Ảnh sản phẩm trước khi nén (MB)</label><input type="number" name="maxImageUploadMb" min="1" max="8" required value="${Math.min(limits.productImageMb,rv.maxImageUploadMb ?? limits.productImageMb)}" /></div>
                <div class="field"><label>Tự thoát quản trị sau (phút)</label><input type="number" name="sessionIdleMinutes" min="5" required max="${limits.idleMinutes}" value="${Math.min(limits.idleMinutes,rv.sessionIdleMinutes ?? limits.idleMinutes)}" /></div>
                <div class="field"><label>Mật khẩu cửa hàng sai trong 5 phút</label><input type="number" name="loginMaxAttempts" min="3" required max="5" value="${Math.min(limits.loginAttempts,rv.loginMaxAttempts ?? limits.loginAttempts)}" /></div>
                <div class="field" style="grid-column:span 2"><label>Ghi chú cuối trang chủ</label><input name="pwaVersionNote" value="${escapeHtml(rv.pwaVersionNote || '')}" /></div>
              </div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật Remote Config" /></div>
              <button type="submit" class="btn btn-primary btn-sm" style="margin-top:8px">Lưu giới hạn</button>
            </form>
          </div>`,
      };
    }

    if (tab === 'ops-inspector') {
      const events = data.events || [];
      const checkouts = data.checkouts || [];
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Thanh tra Dữ liệu Webhook, Giao dịch &amp; Khôi phục Cấu hình 1 chạm</div></div>',
        listHtml: `
          <div style="display:grid;gap:12px">
            <div class="card"><h3>Lệnh payOS gần đây (${checkouts.length})</h3>${checkouts.map((c) => `<div class="drawer-kv"><span><code>${escapeHtml(c.order_code)}</code> · ${escapeHtml(c.status)}</span><strong>${escapeHtml(formatVnd(c.amount_vnd))}</strong></div>`).join('') || '<p class="muted-small">Chưa có.</p>'}</div>
            <div class="card"><h3>Nhật ký thay đổi cấu hình (hỗ trợ Rollback 1 chạm)</h3>
              ${events.map((e) => `
                <div class="drawer-kv" style="align-items:center">
                  <span><strong>${escapeHtml(e.action)}</strong> — ${escapeHtml(e.reason)} <small class="muted-small">(${escapeHtml(formatDateTime(e.created_at))})</small></span>
                  ${e.action === 'config' && e.before_value?.value != null && role === 'super' ? `<button type="button" class="btn btn-outline btn-sm" data-cp-action="rollback-config" data-id="${escapeHtml(e.id)}">Khôi phục bản trước</button>` : ''}
                </div>`).join('')}
            </div>
          </div>`,
      };
    }
    return { toolbarHtml: '', listHtml: '' };
  }

  async function openStoreDeepDrawer(storeId, openDrawer, toast, reload, role) {
    const detail = await api(`/api/platform/stores/${storeId}/detail`);
    const s = detail.store;
    const ov = detail.override || { tags: [], crm_note: '', feature_overrides: {} };
    openDrawer(`Hồ sơ cửa hàng ${s.name}`, `
      <div class="drawer-kv"><span>Store ID</span><code>${escapeHtml(s.id)}</code></div>
      <div class="drawer-kv"><span>Sản phẩm / Đơn / Nhân viên</span><strong>${detail.counts.products} / ${detail.counts.orders} / ${detail.counts.staff}</strong></div>
      <div class="drawer-kv"><span>Dùng thử đến</span><strong>${detail.access?.trial_until ? escapeHtml(formatDateTime(detail.access.trial_until)) : '—'}</strong></div>
      <div class="drawer-kv"><span>Gói trả phí đến</span><strong>${detail.access?.pro_until ? escapeHtml(formatDateTime(detail.access.pro_until)) : '—'}</strong></div>
      <form id="cp-store-override-form" data-store-id="${escapeHtml(s.id)}" style="margin-top:12px;display:grid;gap:8px">
        <div class="field"><label>Nhãn phân loại (cách nhau dấu phẩy, VD: VIP, Cafe, Beta)</label><input name="tags" value="${escapeHtml((ov.tags || []).join(', '))}" /></div>
        <div class="field"><label>Ghi chú CSKH nội bộ</label><textarea name="crmNote" rows="2">${escapeHtml(ov.crm_note || '')}</textarea></div>
        <div class="field">
          <label>Tính năng riêng của cửa hàng</label>
          <div style="display:grid;gap:6px">
            ${Object.entries(featureLabels).map(([fk, label]) => {
              const cur = ov.feature_overrides && Object.hasOwn(ov.feature_overrides, fk) ? String(Boolean(ov.feature_overrides[fk])) : '';
              return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="muted-small">${escapeHtml(label)}</span><select aria-label="${escapeHtml(label)}" data-override-flag="${escapeHtml(fk)}" class="input-sm"><option value="" ${cur === '' ? 'selected' : ''}>Mặc định hệ thống</option><option value="true" ${cur === 'true' ? 'selected' : ''}>Bắt buộc Bật</option><option value="false" ${cur === 'false' ? 'selected' : ''}>Bắt buộc Tắt</option></select></div>`;
            }).join('')}
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Lưu hồ sơ và quyền sử dụng</button>
      </form>
    `);
    const form = document.getElementById('cp-store-override-form');
    if (form && !['super','ops'].includes(role)) {
      for (const input of form.elements) input.disabled = true;
      form.querySelector('button[type=submit]').hidden = true;
      return;
    }
    if (form) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const save = form.querySelector('button[type=submit]');
        if (save.disabled) return;
        save.disabled = true;
        try {
          const tags = form.elements.tags.value.split(',').map((t) => t.trim()).filter(Boolean);
          const featureOverrides = { ...ov.feature_overrides };
          form.querySelectorAll('[data-override-flag]').forEach((sel) => {
            if (!sel.value) delete featureOverrides[sel.dataset.overrideFlag];
            else if (sel.value === 'true') featureOverrides[sel.dataset.overrideFlag] = true;
            else if (sel.value === 'false') featureOverrides[sel.dataset.overrideFlag] = false;
          });
          await api(`/api/platform/stores/${s.id}/override`, { method: 'POST', body: { tags, crmNote: form.elements.crmNote.value, featureOverrides } });
          toast('Đã lưu hồ sơ CRM cửa hàng.');
          reload();
        } catch (err) { toast(err.message || 'Lỗi lưu hồ sơ', true); }
        finally { save.disabled = false; }
      });
    }
  }

  function initCmdK(onSelectTab, onOpenStore, toast) {
    const modal = document.getElementById('cmdk-modal');
    const trigger = document.getElementById('cmdk-trigger');
    const input = document.getElementById('cmdk-input');
    const results = document.getElementById('cmdk-results');
    const closeBtn = document.getElementById('cmdk-close');
    if (!modal || !input || !results) return;

    const open = () => { modal.classList.remove('hidden'); input.value = ''; renderQuick(''); input.focus(); };
    const close = () => { modal.classList.add('hidden'); };

    function renderQuick(q, remoteItems = []) {
      const navBtns = Array.from(document.querySelectorAll('#sidebar-nav .nav-item[data-tab]'))
        .filter((b) => !b.closest('[hidden],.hidden') && (!q || normalize(b.textContent).includes(normalize(q))))
        .slice(0, 6)
        .map((b) => `<button type="button" class="cmdk-item" data-cmdk-tab="${escapeHtml(b.dataset.tab)}"><span>${escapeHtml(b.textContent)}</span><small>Phân hệ</small></button>`);
      const remoteHtml = remoteItems.filter(it => it.kind !== 'user' || document.querySelector('[data-tab="users"].nav-item:not(.hidden)'))
        .map((it) => `<button type="button" class="cmdk-item" data-title="${escapeHtml(it.title)}" data-cmdk-kind="${escapeHtml(it.kind)}" data-cmdk-id="${escapeHtml(it.id)}"><span>${escapeHtml(it.title)}</span><small>${escapeHtml(it.subtitle)}</small></button>`);
      results.innerHTML = [...remoteHtml, ...navBtns].join('') || '<div class="muted-small" style="padding:12px">Không có kết quả phù hợp.</div>';
    }

    let timer = null;
    input.addEventListener('input', () => {
      const q = input.value.trim();
      renderQuick(q);
      clearTimeout(timer);
      if (q.length >= 2) {
        timer = setTimeout(async () => {
          try {
            const res = await api(`/api/platform/search?q=${encodeURIComponent(q)}`);
            if (q === input.value.trim() && !modal.classList.contains('hidden')) renderQuick(q, res.items || []);
          } catch (error) {
            if (q === input.value.trim() && !modal.classList.contains('hidden')) toast(error.message || 'Chưa tìm được dữ liệu.', true);
          }
        }, 220);
      }
    });

    results.addEventListener('click', (e) => {
      const btn = e.target.closest('.cmdk-item');
      if (!btn) return;
      close();
      if (btn.dataset.cmdkTab) return onSelectTab(btn.dataset.cmdkTab);
      if (btn.dataset.cmdkKind === 'store') return onOpenStore(btn.dataset.cmdkId);
      if (btn.dataset.cmdkKind === 'promo') return onSelectTab('promos', btn.dataset.cmdkId);
      if (btn.dataset.cmdkKind === 'user') return onSelectTab('users', btn.dataset.title);
      toast('Đã chọn mục');
    });

    trigger?.addEventListener('click', open);
    closeBtn?.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
    });
  }

  window.SlinkControlPlane = {
    TAB_META,
    normalize,
    isControlPlaneTab,
    loadTabData,
    renderTab,
    openStoreDeepDrawer,
    initCmdK,
  };
})();
