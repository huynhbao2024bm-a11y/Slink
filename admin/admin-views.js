'use strict';

(function initAdminViews() {
  const { escapeHtml, formatDateTime, formatNumber, formatShortDate, formatVnd } = window.SlinkAdminApi;
  const { renderQuotaMeterSvg, renderSeriesTrendSvg } = window.SlinkAdminCharts;

  function statusBadge(text, tone = 'neutral') {
    return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
  }

  function storePlanBadge(store) {
    if (store.access_status === 'locked' || store.status !== 'active') return statusBadge('Đã khóa', 'danger');
    if (store.access_status === 'expiring') return statusBadge('Gói sắp hết hạn', 'warn');
    if (store.access_status === 'pro') return statusBadge('Gói còn hạn', 'success');
    if (store.access_status === 'trial') return statusBadge('Dùng thử', 'info');
    return statusBadge('Miễn phí', 'neutral');
  }

  function renderExecutiveSummary(overview, traction, state, role) {
    const o = overview || {};
    const t = traction || {};
    const amount = (v, currency = false) => v == null || !/^-?\d+$/.test(String(v))
      ? '—' : BigInt(v).toLocaleString('vi-VN') + (currency ? ' ₫' : '');
    const metrics = { orders:'Đơn bán', revenueVnd:'Tiền gói', signups:'Cửa hàng mới', aiCalls:'Lượt AI' };
    const metric = state.chartMetric;
    const daily = Array.isArray(t.dailySeries) ? t.dailySeries : [];
    const values = daily.map(d => d[metric]);
    const complete = daily.length && values.every(v => amount(v) !== '—');
    const total = complete ? values.reduce((a, v) => a + BigInt(v), 0n) : null;
    const low = complete ? Math.min(0, ...values.map(Number)) : 0;
    const high = complete ? Math.max(0, ...values.map(Number)) : 0;
    const y = n => (high - n) * 110 / (high - low || 1) + 6;
    const chart = !complete ? '<p>Chưa có đủ dữ liệu theo ngày.</p>' : `
      <div class="trend-total">${amount(total, metric === 'revenueVnd')} <small>· ${daily.length} ngày</small></div>
      <div class="ops-plot">${high === 0 && low === 0 ? '<span>Chưa có phát sinh trong kỳ</span>' : ''}
      <svg viewBox="0 0 560 122" preserveAspectRatio="none" class="ops-bars" aria-hidden="true">
        <line x1="0" x2="560" y1="${y(0)}" y2="${y(0)}" stroke="#cbdad3"/>
        ${daily.map((d,i) => {
          const step = 560 / daily.length;
          const value = Number(d[metric]);
          return `<rect x="${(i + 0.18) * step}" y="${y(Math.max(value,0))}" width="${step * 0.64}" height="${Math.abs(y(value)-y(0))}" rx="3" fill="${value < 0 ? '#c14a29' : '#138260'}"><title>${escapeHtml(d.day)} · ${amount(value,metric === 'revenueVnd')}</title></rect>`;
        }).join('')}
      </svg></div>
      <div class="ops-dates"><span>${escapeHtml(daily[0].day.split('-').reverse().join('/'))}</span><span>${escapeHtml(daily[daily.length - 1].day.split('-').reverse().join('/'))}</span></div>
      <details><summary>Xem số liệu từng ngày</summary>
        ${daily.slice().reverse().map(d => `<div class="ops-dates"><span>${escapeHtml(d.day)}</span><b>${amount(d[metric],metric === 'revenueVnd')}</b></div>`).join('')}
      </details>`;
    const action = (tab,label,value,filter='') => `<button type="button" class="ops-link" data-jump-tab="${tab}" data-filter="${filter}">
      <span>${label}</span><b>${value === undefined ? '' : amount(value)} →</b></button>`;
    return `<section class="ops-overview">
      <div class="ops-totals">
        <article><span>Tiền gói sau hoàn trả</span><strong data-net-revenue>${amount(t.revenueVnd, true)}</strong>
          <button type="button" data-jump-tab="payments">Lịch sử thanh toán →</button></article>
        <article><span>Cửa hàng hoạt động</span><strong data-stores>${amount(o.activeStores)} <small>/ ${amount(o.stores)}</small></strong>
          <span>${amount(t.dau)} có đơn trong 24 giờ</span></article>
        <article><span>Gói trả phí còn hạn</span><strong>${amount(o.proStores)}</strong><span>${amount(o.expiringStores)} sắp hết hạn trong 3 ngày</span></article>
        <article><span>Tài khoản</span><strong>${amount(o.users)}</strong><span>${amount(o.disabledUsers)} đã khóa</span></article>
      </div>
      <div class="ops-columns">
        <article class="ops-block">
          <div class="ops-plot-heading"><h2>Theo ngày</h2>
            <select aria-label="Chọn số liệu theo ngày" data-chart-select>
              ${Object.entries(metrics).map(([key, label]) => `<option value="${key}" ${key === metric ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
          <div class="chip-group">${Object.entries(metrics).map(([k,v]) =>
            `<button type="button" data-chart-metric="${k}" aria-pressed="${k === metric}" class="chip ${k === metric ? 'active' : ''}">${v}</button>`).join('')}</div>
          ${chart}
        </article>
        <article class="ops-block"><h2>Việc cần xem</h2>
          ${action('vietqr-orders', 'Duyệt chuyển khoản')}
          ${action('stores', 'Gói sắp hết hạn', o.expiringStores, 'expiring')}
          ${role === 'super' ? action('privacy-requests','Yêu cầu dữ liệu',o.openPrivacyRequests) + action('ai-samples','Mẫu AI chờ duyệt',o.pendingSamples) : ''}
          ${action('ai-usage','Cảnh báo AI hôm nay',o.anomalousAiToday)}
          <p class="ops-usage">${o.killswitchTripped ? '<strong>AI đã tạm dừng</strong> · ' : ''}Lượt AI hôm nay · ${amount(o.globalAiTodayCalls)} / ${amount(o.globalAiDailyLimit)}</p>
        </article>
      </div>
    </section>`;
  }

  function renderStoreFilterToolbar(state) {
    const filters = [
      { id: '', label: 'Tất cả cửa hàng' },
      { id: 'pro', label: 'Gói còn hạn' },
      { id: 'expiring', label: 'Pro sắp hết hạn' },
      { id: 'trial', label: 'Đang dùng thử' },
      { id: 'free', label: 'Miễn phí' },
      { id: 'locked', label: 'Đã khóa' },
    ];
    return `
      <div class="toolbar-card">
        <div class="toolbar-title">Danh sách cửa hàng</div>
        <div class="chip-group">
          ${filters.map((f) => `
            <button type="button" class="chip ${(state.storeFilter || '') === f.id ? 'active' : ''}" data-store-filter="${f.id}">
              ${escapeHtml(f.label)}
            </button>`).join('')}
        </div>
      </div>
    `;
  }

  function renderStoreRow(store, role) {
    const isLocked = store.status !== 'active';
    return `
      <article class="row entity-row" data-entity="store" data-id="${escapeHtml(store.id)}">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">${escapeHtml(store.name)}</strong>
            ${storePlanBadge(store)}
            ${store.is_demo_sandbox ? statusBadge('Demo Sandbox', 'warn') : ''}
            ${store.reward ? statusBadge(`Giảm ${store.reward.percent}% (${store.reward.monthsLeft} kỳ)`, 'info') : ''}
          </div>
          <div class="row-meta">
            <span>Chủ cửa hàng: <strong>${escapeHtml(store.owner_email || '—')}</strong></span>
            <span>Đơn: <strong>${formatNumber(store.order_count)}</strong></span>
            <span>Thiết bị: <strong>${formatNumber(store.device_count)}</strong></span>
            <span>AI tháng: <strong>${formatNumber(store.ai_calls_month)}</strong></span>
            <span>AI Bonus: <strong>${formatNumber(store.ai_bonus)}</strong></span>
            ${store.pro_until ? `<span>Hạn gói: <strong>${escapeHtml(formatShortDate(store.pro_until))}</strong></span>` : ''}
            ${store.trial_until ? `<span>Dùng thử đến: <strong>${escapeHtml(formatShortDate(store.trial_until))}</strong></span>` : ''}
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-inspect="store" data-id="${escapeHtml(store.id)}">Chi tiết</button>
          ${role !== 'auditor' ? `<button type="button" class="btn btn-outline btn-sm" data-action="trial-extension" data-id="${escapeHtml(store.id)}">Gia hạn dùng thử</button>` : ''}
          ${role === 'super' ? `<button type="button" class="btn btn-outline btn-sm" data-action="ai-bonus" data-id="${escapeHtml(store.id)}">Tặng lượt AI</button>` : ''}
          ${role !== 'auditor' && store.is_demo_sandbox ? `<button type="button" class="btn btn-warn btn-sm" data-action="demo-reset" data-id="${escapeHtml(store.id)}">Reset Demo</button>` : ''}
          ${role === 'super' ? `
            <button type="button" class="btn btn-outline btn-sm" data-action="pro-extension" data-id="${escapeHtml(store.id)}">Gia hạn gói</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="payment" data-id="${escapeHtml(store.id)}">Ghi thu tiền</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="referral-link" data-id="${escapeHtml(store.id)}">Gán giới thiệu</button>
            <button type="button" class="btn ${isLocked ? 'btn-primary' : 'btn-danger'} btn-sm"
              data-action="store-status" data-status="${isLocked ? 'active' : 'suspended'}"
              data-expected="${escapeHtml(store.status)}" data-id="${escapeHtml(store.id)}">
              ${isLocked ? 'Mở khóa' : 'Tạm khóa'}
            </button>
          ` : ''}
        </div>
      </article>
    `;
  }

  function renderUserRow(user, role) {
    const isDisabled = user.status !== 'active';
    const isAdmin = Boolean(user.is_admin);
    return `
      <article class="row entity-row" data-entity="user" data-id="${escapeHtml(user.id)}">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">${escapeHtml(user.display_name || user.email)}</strong>
            ${statusBadge(isDisabled ? 'Đang khóa' : 'Hoạt động', isDisabled ? 'danger' : 'success')}
            ${user.verified ? statusBadge('Đã xác minh email', 'info') : statusBadge('Chưa xác minh', 'neutral')}
            ${isAdmin ? statusBadge(user.admin_role === 'super' ? 'Super Admin' : user.admin_role === 'auditor' ? 'Đối soát' : 'Vận hành', 'info') : ''}
            ${isAdmin ? statusBadge(user.totp_enabled ? '2FA TOTP Bật' : 'Chưa bật TOTP', user.totp_enabled ? 'success' : 'warn') : ''}
            ${user.is_current_admin ? statusBadge('Phiên hiện tại', 'neutral') : ''}
          </div>
          <div class="row-meta">
            <span>Email: <strong>${escapeHtml(user.email)}</strong></span>
            <span>Token v: <code>v${escapeHtml(user.token_version ?? 1)}</code></span>
            <span>Tạo lúc: <strong>${escapeHtml(formatDateTime(user.created_at))}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-inspect="user" data-id="${escapeHtml(user.id)}">Chi tiết</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="revoke-sessions" data-id="${escapeHtml(user.id)}">Đăng xuất các thiết bị</button>
          ${role === 'super' && !user.is_current_admin ? `
            <button type="button" class="btn ${isDisabled ? 'btn-primary' : 'btn-danger'} btn-sm"
              data-action="user-status" data-status="${isDisabled ? 'active' : 'disabled'}"
              data-expected="${escapeHtml(user.status)}" data-id="${escapeHtml(user.id)}">
              ${isDisabled ? 'Mở khóa tài khoản' : 'Khóa tài khoản'}
            </button>
            ${user.verified && user.status === 'active' ? `
              <button type="button" class="btn btn-outline btn-sm" data-action="admin-role" data-role="ops" data-id="${escapeHtml(user.id)}">Cấp quyền Ops</button>
            ` : ''}
            ${user.can_be_super ? `
              <button type="button" class="btn btn-primary btn-sm" data-action="admin-role" data-role="super" data-id="${escapeHtml(user.id)}">Cấp quyền Super</button>
            ` : ''}
            ${isAdmin ? `
              <button type="button" class="btn btn-danger btn-sm" data-action="admin-role" data-role="revoked" data-id="${escapeHtml(user.id)}">Thu hồi Admin</button>
            ` : ''}
          ` : ''}
        </div>
      </article>
    `;
  }

  function renderTractionView(traction) {
    const t = traction || {};
    const daily = Array.isArray(t.dailySeries) ? t.dailySeries : [];
    const r7 = t.retention7 || {};
    const r30 = t.retention30 || {};
    const tc = t.trialConversion || {};

    const pct = (num, den) => (den > 0 ? `${Math.round((num / den) * 100)}% (${num}/${den})` : '0% (0/0)');

    const summaryHtml = `
      <section class="kpi-grid">
        <article class="kpi-card">
          <div class="kpi-label">Đăng ký (1d / 7d / 30d)</div>
          <div class="kpi-value">${formatNumber(t.signupsDay)} / ${formatNumber(t.signupsWeek)} / ${formatNumber(t.signupsMonth)}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">DAU / WAU</div>
          <div class="kpi-value text-emerald">${formatNumber(t.dau)} / ${formatNumber(t.wau)}</div>
          <div class="kpi-foot">Tổng đơn: ${formatNumber(t.orders)}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Retention D7 / D30</div>
          <div class="kpi-value">${escapeHtml(pct(r7.returned, r7.eligible))}</div>
          <div class="kpi-foot">D30: ${escapeHtml(pct(r30.returned, r30.eligible))}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Chuyển đổi Trial -&gt; Pro</div>
          <div class="kpi-value">${escapeHtml(pct(tc.converted, tc.eligible))}</div>
          <div class="kpi-foot">Cửa hàng trả phí: ${formatNumber(t.payingStores)}</div>
        </article>
      </section>
      <section class="analytics-grid two-col">
        <article class="panel-card chart-card">
          <div class="card-head"><h2>Đơn hàng POS (14 ngày)</h2></div>
          <div class="chart-wrap">${renderSeriesTrendSvg({ series: daily, metric: 'orders', color: '#059669', title: 'Đơn hàng POS 14 ngày' })}</div>
        </article>
        <article class="panel-card chart-card">
          <div class="card-head"><h2>Doanh thu gói VND (14 ngày)</h2></div>
          <div class="chart-wrap">${renderSeriesTrendSvg({ series: daily, metric: 'revenueVnd', color: '#0284c7', title: 'Doanh thu gói VND 14 ngày' })}</div>
        </article>
      </section>
    `;

    const rowsHtml = daily.slice().reverse().map((d) => `
      <article class="row entity-row">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">Ngày ${escapeHtml(d.day)}</strong>
          </div>
          <div class="row-meta">
            <span>Đăng ký: <strong>${formatNumber(d.signups)}</strong></span>
            <span>Đơn hàng: <strong>${formatNumber(d.orders)}</strong></span>
            <span>Lượt AI: <strong>${formatNumber(d.aiCalls)}</strong></span>
            <span>Doanh thu gói: <strong>${escapeHtml(formatVnd(d.revenueVnd))}</strong></span>
          </div>
        </div>
      </article>
    `).join('');

    return { summaryHtml, toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Số liệu chi tiết 14 ngày gần nhất</div></div>', listHtml: rowsHtml };
  }

  function renderPaymentsView(items, state, role) {
    const today = new Date().toISOString().slice(0, 10);
    const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const fromVal = state.exportFrom || monthAgo;
    const toVal = state.exportTo || today;

    const toolbarHtml = `
      <div class="toolbar-card toolbar-wrap">
        <div class="toolbar-title">Lịch sử thanh toán gói</div>
        ${role === 'ops' ? '' : `<form id="payments-export-form" class="inline-form">
          <label>Từ <input type="date" name="from" value="${escapeHtml(fromVal)}" required></label>
          <label>Đến <input type="date" name="to" value="${escapeHtml(toVal)}" required></label>
          <button type="submit" class="btn btn-outline btn-sm">Tải CSV đối soát</button>
        </form>`}
      </div>
    `;

    const listHtml = items.map((p) => {
      const canRefund = Number(p.refundable_vnd || 0) > 0;
      return `
        <article class="row entity-row" data-id="${escapeHtml(p.id)}">
          <div class="row-main">
            <div class="row-head">
              <strong class="row-title">${escapeHtml(p.store_name)}</strong>
              ${statusBadge(p.reference, 'info')}
              ${p.may_revoke ? statusBadge('Có thể thu hồi Pro khi hoàn', 'warn') : ''}
            </div>
            <div class="row-meta">
              <span>Đã thu: <strong>${escapeHtml(formatVnd(p.amount_vnd))}</strong> (${formatNumber(p.months)} tháng)</span>
              <span>Đã hoàn: <strong>${escapeHtml(formatVnd(p.refunded_vnd))}</strong></span>
              <span>Còn hoàn được: <strong>${escapeHtml(formatVnd(p.refundable_vnd))}</strong></span>
              <span>Thời điểm: <strong>${escapeHtml(formatDateTime(p.paid_at))}</strong></span>
            </div>
          </div>
          <div class="row-actions">
            ${role === 'super' && canRefund ? `
              <button type="button" class="btn btn-danger btn-sm"
                data-action="subscription-refund" data-id="${escapeHtml(p.id)}"
                data-max="${escapeHtml(p.refundable_vnd)}" data-may-revoke="${p.may_revoke ? 'true' : 'false'}">
                Hoàn tiền
              </button>` : ''}
          </div>
        </article>
      `;
    }).join('');

    return { toolbarHtml, listHtml };
  }

  function renderCheckoutsView(items, role) {
    const toneMap = { paid: 'success', pending: 'info', partial: 'warn', review: 'danger', refunded: 'neutral', cancelled: 'neutral', expired: 'neutral' };
    const listHtml = items.map((c) => `
      <article class="row entity-row" data-order-code="${escapeHtml(c.order_code)}">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">${escapeHtml(c.store_name)}</strong>
            ${statusBadge('#' + c.order_code, 'info')}
            ${statusBadge(c.status, toneMap[c.status] || 'neutral')}
          </div>
          <div class="row-meta">
            <span>Gói: <strong>${formatNumber(c.months)} tháng — ${escapeHtml(formatVnd(c.amount_vnd))}</strong></span>
            <span>Đã nhận CK: <strong>${escapeHtml(formatVnd(c.received))}</strong></span>
            <span>Đã hoàn: <strong>${escapeHtml(formatVnd(c.refunded))}</strong></span>
            <span>Dư có thể hoàn: <strong>${escapeHtml(formatVnd(c.refundable_vnd))}</strong></span>
            <span>Hết hạn link: <strong>${escapeHtml(formatDateTime(c.expires_at))}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          ${role === 'super' && Number(c.refundable_vnd || 0) > 0 ? `
            <button type="button" class="btn btn-danger btn-sm"
              data-action="checkout-refund" data-order-code="${escapeHtml(c.order_code)}"
              data-max="${escapeHtml(c.refundable_vnd)}">
              Hoàn tiền thừa
            </button>` : ''}
        </div>
      </article>
    `).join('');
    return { toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Đối soát lệnh thanh toán payOS</div></div>', listHtml };
  }

  function renderReferralsView(items, role) {
    const toneMap = { approved: 'success', rejected: 'danger', pending: 'warn', linked: 'info' };
    const listHtml = items.map((r) => {
      const targetId = r.invitee_id || r.id;
      const invitedName = r.name || r.referred_name || '—';
      const createdAt = r.linked_at || r.created_at;
      const paidMonths = r.paid_months ?? r.months ?? 0;
      return `
        <article class="row entity-row" data-id="${escapeHtml(targetId)}">
          <div class="row-main">
            <div class="row-head">
              <strong class="row-title">${escapeHtml(r.referrer_name)} &rarr; ${escapeHtml(invitedName)}</strong>
              ${statusBadge(r.status, toneMap[r.status] || 'neutral')}
              ${r.eligible ? statusBadge('Đủ điều kiện đề xuất', 'success') : ''}
            </div>
            <div class="row-meta">
              <span>Nguồn: <strong>${escapeHtml(r.source || 'link')}</strong></span>
              <span>Tháng đã trả: <strong>${formatNumber(paidMonths)}</strong></span>
              <span>Liên kết lúc: <strong>${escapeHtml(formatDateTime(createdAt))}</strong></span>
            </div>
          </div>
          <div class="row-actions">
            ${role !== 'auditor' && r.status === 'linked' && r.eligible ? `
              <button type="button" class="btn btn-outline btn-sm" data-action="referral-proposal" data-id="${escapeHtml(targetId)}">Đề xuất thưởng</button>
            ` : ''}
            ${role === 'super' && r.status === 'pending' ? `
              <button type="button" class="btn btn-primary btn-sm" data-action="referral-review" data-status="approved" data-id="${escapeHtml(targetId)}">Duyệt thưởng</button>
              <button type="button" class="btn btn-danger btn-sm" data-action="referral-review" data-status="rejected" data-id="${escapeHtml(targetId)}">Từ chối</button>
            ` : ''}
          </div>
        </article>
      `;
    }).join('');
    return { toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Chương trình giới thiệu &amp; hoa hồng gói</div></div>', listHtml };
  }

  function renderAiUsageView(items, overview) {
    const o = overview || {};
    const limit = Number(o.globalAiDailyLimit || 1500);
    const used = Number(o.globalAiTodayCalls || 0);
    const summaryHtml = `
      <section class="panel-card">
        <div class="card-head">
          <div>
            <h2>Hạn mức AI toàn hệ thống hôm nay</h2>
            <p class="muted-small">Tự động kích hoạt AI Global Kill-Switch khi vượt ngưỡng cấu hình</p>
          </div>
          <strong>${formatNumber(used)} / ${formatNumber(limit)} lượt</strong>
        </div>
        <div class="meter-wrap">${renderQuotaMeterSvg({ used, limit, tripped: Boolean(o.killswitchTripped) })}</div>
      </section>
    `;

    const listHtml = items.map((u) => {
      const anom = Boolean(u.is_anomalous ?? u.anomaly);
      return `
        <article class="row entity-row ${anom ? 'anomaly-alert' : ''}">
          <div class="row-main">
            <div class="row-head">
              <strong class="row-title">${escapeHtml(u.store_name)}</strong>
              ${statusBadge(u.task, 'info')}
              ${anom ? '<span class="badge badge-danger anomaly-badge">Cảnh báo bất thường</span>' : ''}
            </div>
            <div class="row-meta">
              <span>Ngày: <strong>${escapeHtml(u.day)}</strong></span>
              <span>Số lượt gọi: <strong>${formatNumber(u.calls)}</strong></span>
              <span>Input tokens: <strong>${formatNumber(u.input_tokens)}</strong></span>
              <span>Output tokens: <strong>${formatNumber(u.output_tokens)}</strong></span>
              <span>Chi phí ước tính: <strong>${u.estimated_cost_vnd != null ? escapeHtml(formatVnd(u.estimated_cost_vnd)) : 'Chưa cấu hình giá token'}</strong></span>
            </div>
          </div>
        </article>
      `;
    }).join('');

    return { summaryHtml, toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Nhật ký tiêu thụ AI theo cửa hàng</div></div>', listHtml };
  }

  function renderAiSamplesView(items, role) {
    const toolbarHtml = `
      <div class="toolbar-card toolbar-wrap">
        <div class="toolbar-title">Mẫu huấn luyện AI từ cửa hàng đồng ý chia sẻ</div>
        ${role === 'super' ? `
          <form id="ai-sample-export-form" class="inline-form">
            <select name="task" aria-label="Loại mẫu xuất">
              <option value="ai-voice">ai-voice (Lên đơn giọng nói)</option>
              <option value="ai-invoice">ai-invoice (Đọc phiếu nhập)</option>
              <option value="ai-order">ai-order (Đơn kênh sàn)</option>
            </select>
            <button type="submit" class="btn btn-outline btn-sm">Xuất JSONL đã duyệt</button>
          </form>
        ` : ''}
      </div>
    `;
    const toneMap = { pending: 'warn', approved: 'success', rejected: 'danger' };
    const listHtml = items.map((s) => `
      <article class="row entity-row" data-id="${escapeHtml(s.id)}">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">Mẫu ${escapeHtml(s.task)}</strong>
            ${statusBadge(s.state, toneMap[s.state] || 'neutral')}
            ${s.has_image ? statusBadge('Có ảnh đã xóa EXIF', 'info') : ''}
          </div>
          <div class="row-meta">
            <span>Mã: <code>${escapeHtml(s.id)}</code></span>
            <span>Gửi lúc: <strong>${escapeHtml(formatDateTime(s.created_at))}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-inspect="sample" data-id="${escapeHtml(s.id)}">Chi tiết</button>
          ${role === 'super' && s.state === 'pending' ? `
            <button type="button" class="btn btn-primary btn-sm" data-action="ai-sample-review" data-status="approved" data-expected="pending" data-id="${escapeHtml(s.id)}">Duyệt mẫu</button>
            <button type="button" class="btn btn-danger btn-sm" data-action="ai-sample-review" data-status="rejected" data-expected="pending" data-id="${escapeHtml(s.id)}">Loại mẫu</button>
          ` : ''}
          ${role === 'super' && s.state === 'approved' ? `
            <button type="button" class="btn btn-danger btn-sm" data-action="ai-sample-review" data-status="rejected" data-expected="approved" data-id="${escapeHtml(s.id)}">Loại mẫu</button>
          ` : ''}
        </div>
      </article>
    `).join('');
    return { toolbarHtml, listHtml };
  }

  function renderPrivacyView(items, role) {
    const toneMap = { received: 'warn', reviewing: 'info', 'awaiting-user': 'info', approved: 'success', fulfilled: 'success', declined: 'danger' };
    const listHtml = items.map((p) => `
      <article class="row entity-row" data-id="${escapeHtml(p.id)}">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">${escapeHtml(p.email)} — ${escapeHtml(p.kind)}</strong>
            ${statusBadge(p.state, toneMap[p.state] || 'neutral')}
            <span class="muted-small">rev ${escapeHtml(p.revision)}</span>
          </div>
          <div class="row-meta">
            <span>Cửa hàng: <strong>${escapeHtml(p.store_name || 'Tài khoản')}</strong></span>
            <span>Hồ sơ: <code>${escapeHtml(p.evidence_ref || 'Chưa có')}</code></span>
            <span>Ghi chú: <strong>${escapeHtml(p.subject_note || '—')}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          ${role === 'super' && !['fulfilled', 'declined'].includes(p.state) ? `
            <button type="button" class="btn btn-outline btn-sm" data-action="privacy-review" data-id="${escapeHtml(p.id)}" data-revision="${escapeHtml(p.revision)}">Cập nhật xử lý</button>
            ${p.state === 'approved' && ['erasure', 'erase-account', 'erase-store'].includes(p.kind) ? `
              <button type="button" class="btn btn-danger btn-sm" data-action="privacy-execute-erasure" data-id="${escapeHtml(p.id)}" data-revision="${escapeHtml(p.revision)}">Thực thi xóa dữ liệu</button>
            ` : ''}
          ` : ''}
        </div>
      </article>
    `).join('');
    return { toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Hồ sơ yêu cầu quyền riêng tư (Nghị định 13 PDPA)</div></div>', listHtml };
  }

  function renderPricingRow(plan = {}) {
    const e = escapeHtml;
    const tier = plan.tier || 'pro';
    const code = plan.code || (plan.months ? tier + '_' + plan.months + 'm' : '');
    const cycle = plan.billingCycle || (plan.months >= 12 ? 'yearly' : 'monthly');
    const title = plan.name || (tier === 'business' ? 'Business' : 'Pro');
    return `<details data-pricing-plan-row ${code ? '' : 'open'}>
      <summary><span data-summary-name>${e(code ? title : 'Gói mới')}</span>
        <span data-summary-term>${e(plan.months || 1)} tháng</span>
        <strong>${code ? e(formatVnd(plan.promoVnd ?? plan.priceVnd)) : '—'}</strong>
        <span class="badge ${plan.hidden ? 'badge-neutral' : 'badge-success'}">${plan.hidden ? 'Đang ẩn' : 'Công khai'}</span>
      </summary>
      <div class="form-grid-3">
        <label>Giá cả kỳ (đ)<input type="number" data-plan-field="priceVnd" min="1" max="1000000000" required value="${e(plan.priceVnd ?? '')}"></label>
        <label>Giá ưu đãi (đ)<input type="number" data-plan-field="promoVnd" min="1" value="${e(plan.promoVnd ?? '')}"></label>
        <label>Hiển thị<select data-plan-field="hidden"><option value="false">Công khai</option><option value="true" ${plan.hidden ? 'selected' : ''}>Ẩn</option></select></label>
      </div>
      <details class="plan-options" ${code ? '' : 'open'}>
        <summary>Thông tin gói và quyền lợi</summary>
        <div class="form-grid-3">
          <label>Tên gói<input data-plan-field="name" maxlength="80" required value="${e(code ? title : '')}"></label>
          <label>Hạng<select data-plan-field="tier"><option value="pro">Pro</option><option value="business" ${tier === 'business' ? 'selected' : ''}>Business</option></select></label>
          <label>Mã gói<input data-plan-field="code" maxlength="40" required pattern="[a-z0-9_\\-]{2,40}" value="${e(code)}"></label>
          <label>Kỳ hiển thị<select data-plan-field="billingCycle"><option value="monthly">Theo tháng</option><option value="yearly" ${cycle === 'yearly' ? 'selected' : ''}>Theo năm</option></select></label>
          <label>Số tháng<input type="number" data-plan-field="months" min="1" max="60" required value="${e(plan.months ?? 1)}"></label>
          <label>Nhãn<input data-plan-field="badge" maxlength="40" value="${e(plan.badge || '')}"></label>
          <label class="wide">Mô tả<input data-plan-field="description" maxlength="500" value="${e(plan.description || '')}"></label>
          <label class="wide">Quyền lợi · mỗi dòng một mục<textarea rows="4" data-plan-field="features">${e((plan.features || []).join('\n'))}</textarea></label>
          <input type="hidden" data-plan-field="savingsLabel" value="${e(plan.savingsLabel || '')}">
          <button type="button" class="btn btn-danger" data-remove-row>Xóa khỏi bảng giá</button>
        </div>
      </details>
    </details>`;
  }

  function renderSettingsView(settings, role, tab) {
    const cfg = settings || {};
    const entry = (k, def) => cfg[k] || { revision: 0, value: def };

    const flags = entry('flags', { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: false });
    const pricing = cfg.pricing;
    const maintenance = entry('maintenance', { enabled: false, message: '' });
    const banner = entry('banner', { enabled: false, message: '', startsAt: '', endsAt: '' });
    const identity = entry('identity', { legalName: '', registrationNumber: '', address: '', phone: '', email: '' });

    const cards = [];
    if (role === 'super') {
      cards.push(`
        <form class="row config-card" data-config-key="flags" data-revision="${escapeHtml(flags.revision)}">
          <div class="config-head">
            <div>
              <strong>Cờ tính năng AI &amp; Mẫu (Feature Flags)</strong>
              <span class="muted-small">rev ${escapeHtml(flags.revision)}</span>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu cờ tính năng</button>
          </div>
          <div class="check-grid">
            <label><input type="checkbox" name="orderAi" ${flags.value?.orderAi ? 'checked' : ''}> Bật AI Lên đơn giọng nói</label>
            <label><input type="checkbox" name="purchaseAi" ${flags.value?.purchaseAi ? 'checked' : ''}> Bật AI Đọc phiếu nhập</label>
            <label><input type="checkbox" name="channelAi" ${flags.value?.channelAi ? 'checked' : ''}> Bật AI Đơn kênh bán</label>
            <label><input type="checkbox" name="trainingSamples" ${flags.value?.trainingSamples ? 'checked' : ''}> Thu thập mẫu cải thiện AI</label>
          </div>
        </form>
      `);

      if (tab === 'pricing') {
        if (!Array.isArray(pricing?.value?.plans)) return { listHtml: 'Chưa tải được bảng giá.' };
        const pv = pricing.value;
        const listHtml = `
        <form class="row config-card price-editor" data-config-key="pricing" data-revision="${escapeHtml(pricing.revision)}">
          <div class="config-head">
            <div><strong>Bảng giá cửa hàng</strong><span class="muted-small">Giá cho cả kỳ</span></div>
            <a class="btn btn-outline" href="/goi-slink" target="_blank" rel="noopener">Xem trang gói ↗</a>
          </div>
          <div data-pricing-plans-list>${pv.plans.map(renderPricingRow).join('')}</div>
          <button type="button" class="btn btn-outline" data-add-pricing-plan>+ Thêm gói</button>
          <details class="limits"><summary>Dùng thử và giới hạn sử dụng</summary>
          <div class="form-grid-3">
            <label>Số ngày dùng thử <input type="number" name="trialDays" min="0" max="365" value="${escapeHtml(pv.trialDays ?? 14)}"></label>
            <label>AI dùng thử <input type="number" name="trialAi" min="0" max="10000" value="${escapeHtml(pv.trialAi ?? 30)}"></label>
            <label>AI Pro/tháng <input type="number" name="proAi" min="0" max="100000" value="${escapeHtml(pv.proAi ?? 200)}"></label>
            <label>AI Miễn phí/tháng <input type="number" name="freeAi" min="0" max="10000" value="${escapeHtml(pv.freeAi ?? 10)}"></label>
            <label>Thiết bị tối đa Free <input type="number" name="maxFreeDevices" min="1" max="100" value="${escapeHtml(pv.maxFreeDevices ?? 1)}"></label>
            <label>Thiết bị tối đa Pro <input type="number" name="maxProDevices" min="1" max="500" value="${escapeHtml(pv.maxProDevices ?? 10)}"></label>
            <label>Ngưỡng cảnh báo lượt/ngày <input type="number" name="aiAnomalyCalls" min="1" max="100000" value="${escapeHtml(pv.aiAnomalyCalls ?? 100)}"></label>
            <label>Ngưỡng cảnh báo chi phí AI (VND) <input type="number" name="aiAnomalyCostVnd" min="1" max="1000000000" value="${escapeHtml(pv.aiAnomalyCostVnd ?? 100000)}"></label>
            <label>Lượt AI toàn hệ thống/ngày <input type="number" name="globalAiDailyLimit" min="1" max="1000000" value="${escapeHtml(pv.globalAiDailyLimit ?? 1500)}"></label>
          </div>
          <div class="check-grid">
            <label><input type="checkbox" name="enforceAiQuota" ${pv.enforceAiQuota ? 'checked' : ''}> Giới hạn AI theo gói</label>
            <label><input type="checkbox" name="enforceAccountingExport" ${pv.enforceAccountingExport ? 'checked' : ''}> Khóa xuất Excel sổ kế toán (chỉ Pro/Trial)</label>
            <label><input type="checkbox" name="enforceDeviceSyncLimit" ${pv.enforceDeviceSyncLimit ? 'checked' : ''}> Giới hạn số thiết bị đồng bộ theo gói</label>
            <label><input type="checkbox" name="enforceGlobalAiKillSwitch" ${pv.enforceGlobalAiKillSwitch ? 'checked' : ''}> Tạm dừng AI khi vượt ngưỡng</label>
          </div>
          </details>
          <div class="price-save">
            <span class="muted-small">Áp dụng cho lần thanh toán tiếp theo.</span>
            <button type="submit" class="btn btn-primary">Lưu bảng giá</button>
          </div>
        </form>`;
        return { toolbarHtml: '', listHtml };
      }

      const referralCfg = entry('referral', { shops: 5, percent: 40, months: 3 });
      cards.push(`
        <form class="row config-card" data-config-key="referral" data-revision="${escapeHtml(referralCfg.revision)}">
          <div class="config-head">
            <div>
              <strong>Cấu hình Chương trình Giới thiệu (Referral)</strong>
              <span class="muted-small">rev ${escapeHtml(referralCfg.revision)}</span>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu Referral</button>
          </div>
          <div class="form-grid-3">
            <label>Số shop cần giới thiệu <input type="number" name="shops" min="1" max="100" value="${escapeHtml(referralCfg.value?.shops ?? 5)}"></label>
            <label>Mức giảm giá (%) <input type="number" name="percent" min="1" max="99" value="${escapeHtml(referralCfg.value?.percent ?? 40)}"></label>
            <label>Số tháng áp dụng <input type="number" name="months" min="1" max="12" value="${escapeHtml(referralCfg.value?.months ?? 3)}"></label>
          </div>
        </form>
      `);

      const aiTaskTitles = {
        'ai-voice': 'Cấu hình AI Lên đơn Giọng nói (ai-voice)',
        'ai-invoice': 'Cấu hình AI Đọc Phiếu nhập (ai-invoice)',
        'ai-order': 'Cấu hình AI Đơn Kênh bán (ai-order)',
      };
      for (const [taskKey, taskLabel] of Object.entries(aiTaskTitles)) {
        const aiTask = entry(taskKey, { enabled: true, prompt: '', model: '', fallback: '', maxTokens: 2048, temperature: 0.2, inputPerMillionVnd: 10000, outputPerMillionVnd: 30000 });
        const tv = aiTask.value || {};
        cards.push(`
          <form class="row config-card" data-config-key="${escapeHtml(taskKey)}" data-revision="${escapeHtml(aiTask.revision)}">
            <div class="config-head">
              <div>
                <strong>${escapeHtml(taskLabel)}</strong>
                <span class="muted-small">rev ${escapeHtml(aiTask.revision)}</span>
              </div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu ${escapeHtml(taskKey)}</button>
            </div>
            <label class="check-inline"><input type="checkbox" name="enabled" ${tv.enabled !== false ? 'checked' : ''}> Bật tác vụ ${escapeHtml(taskKey)}</label>
            <div class="form-grid-3">
              <label>Model chính <input type="text" name="model" value="${escapeHtml(tv.model || '')}" placeholder="gemini-2.5-flash-lite"></label>
              <label>Model dự phòng (Fallback) <input type="text" name="fallback" value="${escapeHtml(tv.fallback || '')}" placeholder="gemini-2.5-flash"></label>
              <label>Max Tokens <input type="number" name="maxTokens" min="256" max="16384" value="${escapeHtml(tv.maxTokens ?? 2048)}"></label>
              <label>Temperature (0–2) <input type="text" name="temperature" value="${escapeHtml(tv.temperature ?? '')}" placeholder="0.2"></label>
              <label>Giá Input / 1M token (VND) <input type="number" name="inputPerMillionVnd" min="0" max="1000000000" value="${escapeHtml(tv.inputPerMillionVnd ?? '')}"></label>
              <label>Giá Output / 1M token (VND) <input type="number" name="outputPerMillionVnd" min="0" max="1000000000" value="${escapeHtml(tv.outputPerMillionVnd ?? '')}"></label>
            </div>
            <label class="field">System Prompt bổ sung
              <textarea name="prompt" rows="2" placeholder="Hướng dẫn hệ thống bổ sung...">${escapeHtml(tv.prompt || '')}</textarea>
            </label>
          </form>
        `);
      }

      const sikCfg = entry('ai-sik', {
        enabled: true,
        provider: 'gemini',
        model: 'gemini-3-flash-preview',
        fallbackModel: 'gemini-2.5-flash',
        openaiBaseUrl: '',
        openaiModel: '',
        prompt: '',
        maxTokens: 1536,
        temperature: 0.2,
        circuitBreakerDailyLimit: 1500,
        circuitBreakerSpikeFactor: 3,
        circuitBreakerMinBaseline: 20,
        circuitBreakerManualOpen: false,
      });
      const sv = sikCfg.value || {};
      cards.push(`
        <form class="row config-card" data-config-key="ai-sik" data-revision="${escapeHtml(sikCfg.revision)}">
          <div class="config-head">
            <div>
              <strong>Cấu hình Trợ lý điều hành SIK &amp; Cầu dao AI (ai-sik)</strong>
              <span class="muted-small">rev ${escapeHtml(sikCfg.revision)}</span>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu ai-sik</button>
          </div>
          <label class="check-inline"><input type="checkbox" name="enabled" ${sv.enabled !== false ? 'checked' : ''}> Bật Trợ lý SIK</label>
          <label class="check-inline"><input type="checkbox" name="circuitBreakerManualOpen" ${sv.circuitBreakerManualOpen ? 'checked' : ''}> Mở cầu dao AI thủ công (tạm dừng SIK)</label>
          <div class="form-grid-3">
            <label>Nhà cung cấp
              <select name="provider">
                <option value="gemini" ${sv.provider !== 'openai_compatible' ? 'selected' : ''}>Gemini</option>
                <option value="openai_compatible" ${sv.provider === 'openai_compatible' ? 'selected' : ''}>OpenAI-compatible</option>
              </select>
            </label>
            <label>Model Gemini chính <input type="text" name="model" value="${escapeHtml(sv.model || 'gemini-3-flash-preview')}" placeholder="gemini-3-flash-preview"></label>
            <label>Model dự phòng (Fallback) <input type="text" name="fallbackModel" value="${escapeHtml(sv.fallbackModel || '')}" placeholder="gemini-2.5-flash"></label>
            <label>OpenAI Base URL (HTTPS) <input type="text" name="openaiBaseUrl" value="${escapeHtml(sv.openaiBaseUrl || '')}" placeholder="https://api.openai.com/v1"></label>
            <label>OpenAI Model <input type="text" name="openaiModel" value="${escapeHtml(sv.openaiModel || '')}" placeholder="gpt-4o-mini"></label>
            <label>Max Tokens <input type="number" name="maxTokens" min="256" max="8192" value="${escapeHtml(sv.maxTokens ?? 1536)}"></label>
            <label>Temperature (0–2) <input type="text" name="temperature" value="${escapeHtml(sv.temperature ?? 0.2)}" placeholder="0.2"></label>
            <label>Giới hạn lượt/ngày <input type="number" name="circuitBreakerDailyLimit" min="10" max="1000000" value="${escapeHtml(sv.circuitBreakerDailyLimit ?? 1500)}"></label>
            <label>Hệ số tăng đột biến <input type="number" name="circuitBreakerSpikeFactor" min="2" max="20" value="${escapeHtml(sv.circuitBreakerSpikeFactor ?? 3)}"></label>
            <label>Ngưỡng nền tối thiểu <input type="number" name="circuitBreakerMinBaseline" min="5" max="10000" value="${escapeHtml(sv.circuitBreakerMinBaseline ?? 20)}"></label>
          </div>
          <label class="field">System Prompt bổ sung
            <textarea name="prompt" rows="2" placeholder="Hướng dẫn bổ sung cho SIK...">${escapeHtml(sv.prompt || '')}</textarea>
          </label>
        </form>
      `);

      cards.push(`
        <form class="row config-card" data-config-key="maintenance" data-revision="${escapeHtml(maintenance.revision)}">
          <div class="config-head">
            <div>
              <strong>Chế độ Bảo trì Hệ thống</strong>
              <span class="muted-small">rev ${escapeHtml(maintenance.revision)}</span>
            </div>
            <button type="submit" class="btn btn-warn btn-sm">Lưu bảo trì</button>
          </div>
          <label class="check-inline"><input type="checkbox" name="enabled" ${maintenance.value?.enabled ? 'checked' : ''}> Bật chế độ bảo trì (chặn thao tác ghi tại /api/stores/*)</label>
          <label class="field">Thông báo bảo trì
            <input type="text" name="message" value="${escapeHtml(maintenance.value?.message || '')}" placeholder="Hệ thống đang bảo trì định kỳ...">
          </label>
        </form>
      `);
    }

    cards.push(`
      <form class="row config-card" data-config-key="banner" data-revision="${escapeHtml(banner.revision)}">
        <div class="config-head">
          <div>
            <strong>Banner Thông báo Toàn hệ thống</strong>
            <span class="muted-small">rev ${escapeHtml(banner.revision)}</span>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Lưu Banner</button>
        </div>
        <label class="check-inline"><input type="checkbox" name="enabled" ${banner.value?.enabled ? 'checked' : ''}> Hiển thị banner trên ứng dụng Slink</label>
        <label class="field">Nội dung thông báo
          <input type="text" name="message" value="${escapeHtml(banner.value?.message || '')}" placeholder="Thông báo cập nhật mới...">
        </label>
        <div class="form-grid-3">
          <label>Hẹn giờ bắt đầu (ISO/UTC) <input type="text" name="startsAt" value="${escapeHtml(banner.value?.startsAt || '')}" placeholder="2026-12-01T00:00:00Z"></label>
          <label>Hẹn giờ kết thúc (ISO/UTC) <input type="text" name="endsAt" value="${escapeHtml(banner.value?.endsAt || '')}" placeholder="2026-12-31T23:59:59Z"></label>
        </div>
      </form>
    `);

    cards.push(`
      <form class="row config-card" data-config-key="identity" data-revision="${escapeHtml(identity.revision)}">
        <div class="config-head">
          <div>
            <strong>Pháp nhân &amp; Thông tin Liên hệ Công khai</strong>
            <span class="muted-small">rev ${escapeHtml(identity.revision)}</span>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Lưu Pháp nhân</button>
        </div>
        <div class="form-grid-3">
          <label>Tên pháp nhân <input type="text" name="legalName" value="${escapeHtml(identity.value?.legalName || '')}"></label>
          <label>Mã số ĐKHKD / MST <input type="text" name="registrationNumber" value="${escapeHtml(identity.value?.registrationNumber || '')}"></label>
          <label>Ngày cấp <input type="text" name="issuedOn" value="${escapeHtml(identity.value?.issuedOn || '')}"></label>
          <label>Nơi cấp <input type="text" name="issuedBy" value="${escapeHtml(identity.value?.issuedBy || '')}"></label>
          <label>Email hỗ trợ <input type="text" name="email" value="${escapeHtml(identity.value?.email || '')}"></label>
          <label>Hotline <input type="text" name="phone" value="${escapeHtml(identity.value?.phone || '')}"></label>
          <label>Địa chỉ <input type="text" name="address" value="${escapeHtml(identity.value?.address || '')}"></label>
          <label>Fanpage (HTTPS) <input type="text" name="fanpage" value="${escapeHtml(identity.value?.fanpage || '')}"></label>
          <label>Zalo OA (HTTPS) <input type="text" name="zalo" value="${escapeHtml(identity.value?.zalo || '')}"></label>
          <label>Link xác thực Bộ Công Thương (online.gov.vn) <input type="text" name="ministryUrl" value="${escapeHtml(identity.value?.ministryUrl || '')}"></label>
          <label>Ảnh Logo BCT (data:image/png;base64,...) <input type="text" name="ministryImage" value="${escapeHtml(identity.value?.ministryImage || '')}"></label>
        </div>
      </form>
    `);

    const docTitles = {
      terms: 'Điều khoản sử dụng (Markdown)',
      privacy: 'Chính sách bảo vệ dữ liệu cá nhân (Markdown)',
      'payment-policy': 'Chính sách thanh toán & hoàn tiền (Markdown)',
      'service-policy': 'Chính sách cung cấp dịch vụ (Markdown)',
    };
    for (const [key, label] of Object.entries(docTitles)) {
      const doc = entry(key, { format: 'markdown', body: '' });
      cards.push(`
        <form class="row config-card" data-config-key="${escapeHtml(key)}" data-revision="${escapeHtml(doc.revision)}">
          <div class="config-head">
            <div>
              <strong>${escapeHtml(label)}</strong>
              <span class="muted-small">rev ${escapeHtml(doc.revision)}</span>
            </div>
            <button type="submit" class="btn btn-outline btn-sm">Xuất bản văn bản</button>
          </div>
          <textarea name="body" rows="4" placeholder="# Nội dung markdown...">${escapeHtml(doc.value?.body || '')}</textarea>
        </form>
      `);
    }

    return {
      toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Cấu hình vận hành &amp; Nội dung pháp lý</div></div>',
      listHtml: cards.join(''),
    };
  }

  function renderSecurityView(summary, session, role) {
    const s = summary || {};
    const limit = Number(s.globalAiDailyLimit || 1500);
    const used = Number(s.globalAiTodayCalls || 0);
    const trippedAt = s.killswitchTrippedAt;
    const admins = Array.isArray(s.admins) ? s.admins : [];

    const summaryHtml = `
      <section class="kpi-grid">
        <article class="kpi-card">
          <div class="kpi-label">Phiên Admin đang hoạt động</div>
          <div class="kpi-value text-emerald">${formatNumber(s.activeAdminSessions)}</div>
          <div class="kpi-foot">Cookie slink_admin_session (Strict)</div>
        </article>
        <article class="kpi-card ${Number(s.failedLogins24h) >= 5 ? 'kpi-danger' : ''}">
          <div class="kpi-label">Đăng nhập sai (24h qua)</div>
          <div class="kpi-value">${formatNumber(s.failedLogins24h)}</div>
          <div class="kpi-foot">Cảnh báo Telegram tự động khi tăng đột biến</div>
        </article>
        <article class="kpi-card ${trippedAt ? 'kpi-danger' : ''}">
          <div class="kpi-label">Global AI Kill-Switch</div>
          <div class="kpi-value">${trippedAt ? 'ĐÃ NGẮT' : 'AN TOÀN'}</div>
          <div class="kpi-foot">${s.enforceGlobalAiKillSwitch ? `Ngưỡng ${formatNumber(limit)}/ngày` : 'Đang tắt bảo vệ tự động'}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">2FA Phiên của bạn</div>
          <div class="kpi-value">${session?.totpEnabled ? 'TOTP BẬT' : 'CHƯA BẬT'}</div>
          <div class="kpi-foot">${escapeHtml(session?.email || '')}</div>
        </article>
      </section>

      <section class="panel-card ${trippedAt ? 'panel-danger' : ''}">
        <div class="card-head">
          <div>
            <h2>Điều khiển AI Global Kill-Switch</h2>
            <p class="muted-small">
              Đã dùng hôm nay: <strong>${formatNumber(used)} / ${formatNumber(limit)}</strong>
              ${trippedAt ? `— Đã ngắt lúc ${escapeHtml(formatDateTime(trippedAt))}` : ''}
            </p>
          </div>
          ${role === 'super' ? `
            <button type="button" class="btn btn-primary btn-sm" id="reset-killswitch-btn" data-action="ai-killswitch-reset">
              Reset AI Kill-Switch
            </button>
          ` : ''}
        </div>
        <div class="meter-wrap">${renderQuotaMeterSvg({ used, limit, tripped: Boolean(trippedAt) })}</div>
      </section>
    `;

    const listHtml = admins.map((adm) => `
      <article class="row entity-row">
        <div class="row-main">
          <div class="row-head">
            <strong class="row-title">${escapeHtml(adm.displayName || adm.email)}</strong>
            ${statusBadge(adm.role === 'super' ? 'Super Admin' : adm.role === 'auditor' ? 'Đối soát' : 'Vận hành', 'info')}
            ${statusBadge(adm.enabled ? 'Đang kích hoạt' : 'Đã thu hồi', adm.enabled ? 'success' : 'danger')}
            ${statusBadge(adm.totpEnabled ? 'Google Authenticator Bật' : 'Chưa cài 2FA TOTP', adm.totpEnabled ? 'success' : 'warn')}
          </div>
          <div class="row-meta">
            <span>Email: <strong>${escapeHtml(adm.email)}</strong></span>
            <span>Xác thực TOTP gần nhất: <strong>${escapeHtml(formatDateTime(adm.totpVerifiedAt))}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          ${adm.id === session?.userId && !adm.totpEnabled ? `
            <button type="button" class="btn btn-primary btn-sm" data-open-totp-enroll="true">Cài đặt Google Authenticator</button>
          ` : ''}
        </div>
      </article>
    `).join('');

    return {
      summaryHtml,
      toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Trạng thái bảo mật tài khoản Quản trị viên</div></div>',
      listHtml,
    };
  }

  function renderEventsView(items, state) {
    const toolbarHtml = `
      <div class="toolbar-card toolbar-wrap">
        <div class="toolbar-title">Nhật ký thao tác bất biến (Audit Trail GMT+7)</div>
        <form id="events-filter-form" class="inline-form">
          <label>Từ <input type="date" name="from" value="${escapeHtml(state.eventFrom || '')}"></label>
          <label>Đến <input type="date" name="to" value="${escapeHtml(state.eventTo || '')}"></label>
          <button type="submit" class="btn btn-outline btn-sm">Lọc ngày</button>
        </form>
      </div>
    `;

    const listHtml = items.map((ev) => `
      <article class="row entity-row" data-id="${escapeHtml(ev.id)}">
        <div class="row-main">
          <div class="row-head">
            ${statusBadge(ev.action, 'info')}
            <strong class="row-title">${escapeHtml(ev.reason)}</strong>
          </div>
          <div class="row-meta">
            <span>Thực hiện: <strong>${escapeHtml(ev.actor_email)}</strong></span>
            <span>Đối tượng: <code>${escapeHtml(ev.target_id || 'Toàn hệ thống')}</code></span>
            <span>Thời điểm: <strong>${escapeHtml(formatDateTime(ev.created_at))}</strong></span>
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-inspect="event" data-id="${escapeHtml(ev.id)}">Xem diff</button>
        </div>
      </article>
    `).join('');

    return { toolbarHtml, listHtml };
  }

  window.SlinkAdminViews = {
    renderExecutiveSummary,
    renderStoreFilterToolbar,
    renderStoreRow,
    renderUserRow,
    renderTractionView,
    renderPaymentsView,
    renderCheckoutsView,
    renderReferralsView,
    renderAiUsageView,
    renderAiSamplesView,
    renderPrivacyView,
    renderPricingRow,
    renderSettingsView,
    renderSecurityView,
    renderEventsView,
  };
})();
