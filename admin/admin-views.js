'use strict';

(function initAdminViews() {
  const { escapeHtml, formatDateTime, formatNumber, formatShortDate, formatVnd } = window.SlinkAdminApi;
  const { renderPlanDonutSvg, renderQuotaMeterSvg, renderSeriesTrendSvg } = window.SlinkAdminCharts;

  function statusBadge(text, tone = 'neutral') {
    return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
  }

  function storePlanBadge(store) {
    if (store.access_status === 'locked' || store.status !== 'active') return statusBadge('Đã khóa', 'danger');
    if (store.access_status === 'expiring') return statusBadge('Pro sắp hết hạn', 'warn');
    if (store.access_status === 'pro') return statusBadge('Pro đang hoạt động', 'success');
    if (store.access_status === 'trial') return statusBadge('Dùng thử', 'info');
    return statusBadge('Miễn phí', 'neutral');
  }

  function renderExecutiveSummary(overview, traction, state, role) {
    const o = overview || {};
    const t = traction || {};
    const daily = Array.isArray(t.dailySeries) ? t.dailySeries : [];
    const activeMetric = state.chartMetric || 'orders';

    const metricMeta = {
      orders: { label: 'Đơn hàng POS (14 ngày)', color: '#059669' },
      revenueVnd: { label: 'Doanh thu gói VND (14 ngày)', color: '#0284c7' },
      aiCalls: { label: 'Lượt gọi AI (14 ngày)', color: '#d97706' },
      signups: { label: 'Đăng ký mới (14 ngày)', color: '#7c3aed' },
    };
    const meta = metricMeta[activeMetric] || metricMeta.orders;

    const metricsHtml = `
      <section class="kpi-grid" aria-label="Chỉ số điều hành hệ thống">
        <article class="kpi-card">
          <div class="kpi-label">Cửa hàng hoạt động</div>
          <div class="kpi-value">${formatNumber(o.activeStores)} <span class="kpi-sub">/ ${formatNumber(o.stores)}</span></div>
          <div class="kpi-foot">Đăng ký 7 ngày: +${formatNumber(t.signupsWeek)}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Gói Pro đang hoạt động</div>
          <div class="kpi-value text-emerald">${formatNumber(o.proStores)}</div>
          <div class="kpi-foot ${Number(o.expiringStores) > 0 ? 'text-warn' : ''}">Sắp hết hạn (&lt;3 ngày): ${formatNumber(o.expiringStores)}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Doanh thu ròng &amp; MRR</div>
          <div class="kpi-value">${escapeHtml(formatVnd(t.revenueVnd))}</div>
          <div class="kpi-foot">MRR quy đổi: ${escapeHtml(formatVnd(t.monthlyEquivalentVnd))}</div>
        </article>
        <article class="kpi-card ${o.killswitchTripped ? 'kpi-danger' : ''}">
          <div class="kpi-label">AI Hôm nay / Ngưỡng</div>
          <div class="kpi-value">${formatNumber(o.globalAiTodayCalls)} <span class="kpi-sub">/ ${formatNumber(o.globalAiDailyLimit || 1500)}</span></div>
          <div class="kpi-foot ${o.killswitchTripped || Number(o.anomalousAiToday) > 0 ? 'text-danger' : ''}">
            ${o.killswitchTripped ? 'ĐÃ NGẮT KILL-SWITCH' : `Cảnh báo bất thường: ${formatNumber(o.anomalousAiToday)}`}
          </div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Người dùng hệ thống</div>
          <div class="kpi-value">${formatNumber(o.users)}</div>
          <div class="kpi-foot">Đang bị khóa: ${formatNumber(o.disabledUsers)}</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-label">Tuân thủ &amp; Mẫu AI</div>
          <div class="kpi-value">${formatNumber(o.openPrivacyRequests)} <span class="kpi-sub">PDPA</span></div>
          <div class="kpi-foot">Mẫu AI chờ duyệt: ${formatNumber(o.pendingSamples)}</div>
        </article>
      </section>
    `;

    const stores = state.storesCache || [];
    const counts = {
      pro: stores.filter((s) => s.access_status === 'pro' || s.access_status === 'expiring').length || Number(o.proStores || 0),
      trial: stores.filter((s) => s.access_status === 'trial').length,
      free: stores.filter((s) => s.access_status === 'free').length,
      locked: stores.filter((s) => s.access_status === 'locked' || s.status !== 'active').length,
    };
    const donut = renderPlanDonutSvg(counts);
    const trendSvg = renderSeriesTrendSvg({ series: daily, metric: activeMetric, color: meta.color, title: meta.label });

    const alerts = [];
    if (o.killswitchTripped) alerts.push({ tab: 'security', tone: 'danger', text: 'AI Global Kill-Switch đang kích hoạt — vào Trung tâm Bảo mật để kiểm tra.' });
    if (Number(o.anomalousAiToday) > 0) alerts.push({ tab: 'ai-usage', tone: 'warn', text: `Có ${o.anomalousAiToday} dòng sử dụng AI hôm nay vượt ngưỡng cảnh báo.` });
    if (Number(o.expiringStores) > 0) alerts.push({ tab: 'stores', tone: 'warn', text: `${o.expiringStores} cửa hàng Pro sắp hết hạn trong 72 giờ tới.` });
    if (role === 'super' && Number(o.pendingSamples) > 0) alerts.push({ tab: 'ai-samples', tone: 'info', text: `${o.pendingSamples} mẫu huấn luyện AI đang chờ kiểm duyệt.` });
    if (role === 'super' && Number(o.openPrivacyRequests) > 0) alerts.push({ tab: 'privacy-requests', tone: 'info', text: `${o.openPrivacyRequests} yêu cầu quyền riêng tư PDPA đang chờ xử lý.` });

    const analyticsHtml = `
      <section class="analytics-grid">
        <article class="panel-card chart-card">
          <div class="card-head">
            <div>
              <h2>${escapeHtml(meta.label)}</h2>
              <p class="muted-small">Dữ liệu vận hành theo ngày (múi giờ GMT+7)</p>
            </div>
            <div class="chip-group" role="group" aria-label="Chọn chuỗi dữ liệu biểu đồ">
              ${Object.entries(metricMeta).map(([k, m]) => `
                <button type="button" class="chip ${k === activeMetric ? 'active' : ''}" data-chart-metric="${k}">
                  ${escapeHtml(m.label.split(' (')[0])}
                </button>`).join('')}
            </div>
          </div>
          <div class="chart-wrap">${trendSvg}</div>
        </article>

        <article class="panel-card donut-card">
          <div class="card-head">
            <div>
              <h2>Cơ cấu gói &amp; Cảnh báo</h2>
              <p class="muted-small">Tổng quan trạng thái các cửa hàng trong trang hiện tại</p>
            </div>
          </div>
          <div class="donut-layout">
            <div class="donut-figure">${donut.svg}</div>
            <ul class="donut-legend">
              ${donut.segments.map((s) => `
                <li>
                  <span class="dot" style="background:${s.color}"></span>
                  <span>${escapeHtml(s.key)}</span>
                  <strong>${formatNumber(s.count)}</strong>
                </li>`).join('')}
            </ul>
          </div>
          <div class="alerts-stack">
            ${alerts.length ? alerts.map((a) => `
              <button type="button" class="alert-pill alert-pill-${a.tone}" data-jump-tab="${a.tab}">
                ${escapeHtml(a.text)}
              </button>`).join('')
            : '<div class="alert-pill alert-pill-ok">Hệ thống vận hành bình thường, chưa phát hiện cảnh báo khẩn cấp.</div>'}
          </div>
        </article>
      </section>
    `;

    return metricsHtml + analyticsHtml;
  }

  function renderStoreFilterToolbar(state) {
    const filters = [
      { id: '', label: 'Tất cả cửa hàng' },
      { id: 'pro', label: 'Đang dùng Pro' },
      { id: 'expiring', label: 'Pro sắp hết hạn' },
      { id: 'trial', label: 'Đang dùng thử' },
      { id: 'free', label: 'Miễn phí' },
      { id: 'locked', label: 'Đã khóa' },
    ];
    return `
      <div class="toolbar-card">
        <div class="toolbar-title">Danh bạ cửa hàng trực tiếp</div>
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
            <span>Chủ shop: <strong>${escapeHtml(store.owner_email || '—')}</strong></span>
            <span>Đơn: <strong>${formatNumber(store.order_count)}</strong></span>
            <span>Thiết bị: <strong>${formatNumber(store.device_count)}</strong></span>
            <span>AI tháng: <strong>${formatNumber(store.ai_calls_month)}</strong></span>
            <span>AI Bonus: <strong>${formatNumber(store.ai_bonus)}</strong></span>
            ${store.pro_until ? `<span>Hạn Pro: <strong>${escapeHtml(formatShortDate(store.pro_until))}</strong></span>` : ''}
            ${store.trial_until ? `<span>Dùng thử đến: <strong>${escapeHtml(formatShortDate(store.trial_until))}</strong></span>` : ''}
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-inspect="store" data-id="${escapeHtml(store.id)}">Chi tiết</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="trial-extension" data-id="${escapeHtml(store.id)}">Gia hạn dùng thử</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="ai-bonus" data-id="${escapeHtml(store.id)}">Tặng lượt AI</button>
          ${store.is_demo_sandbox ? `<button type="button" class="btn btn-warn btn-sm" data-action="demo-reset" data-id="${escapeHtml(store.id)}">Reset Demo</button>` : ''}
          ${role === 'super' ? `
            <button type="button" class="btn btn-outline btn-sm" data-action="pro-extension" data-id="${escapeHtml(store.id)}">Gia hạn Pro</button>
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
            ${isAdmin ? statusBadge(user.admin_role === 'super' ? 'Super Admin' : 'Ops Admin', 'info') : ''}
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
        <div class="toolbar-title">Lịch sử thanh toán gói Slink Pro</div>
        <form id="payments-export-form" class="inline-form">
          <label>Từ <input type="date" name="from" value="${escapeHtml(fromVal)}" required></label>
          <label>Đến <input type="date" name="to" value="${escapeHtml(toVal)}" required></label>
          <button type="submit" class="btn btn-outline btn-sm">Tải CSV đối soát</button>
        </form>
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
            ${r.status === 'linked' && r.eligible ? `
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

  function renderSettingsView(settings, role) {
    const cfg = settings || {};
    const entry = (k, def) => cfg[k] || { revision: 0, value: def };

    const flags = entry('flags', { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: false });
    const pricing = entry('pricing', {
      plans: [{ months: 1, priceVnd: 99000 }, { months: 6, priceVnd: 500000 }, { months: 12, priceVnd: 900000 }],
      trialDays: 14, enforceAiQuota: true, trialAi: 30, proAi: 300, freeAi: 5,
      aiAnomalyCalls: 100, aiAnomalyCostVnd: 100000,
      enforceGlobalAiKillSwitch: true, globalAiDailyLimit: 1500,
    });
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

      const pv = pricing.value || {};
      cards.push(`
        <form class="row config-card" data-config-key="pricing" data-revision="${escapeHtml(pricing.revision)}">
          <div class="config-head">
            <div>
              <strong>Bảng giá, Hạn mức AI &amp; Global Kill-Switch</strong>
              <span class="muted-small">rev ${escapeHtml(pricing.revision)}</span>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu hạn mức &amp; giá</button>
          </div>
          <div class="form-grid-3">
            <label>Số ngày dùng thử <input type="number" name="trialDays" min="0" max="365" value="${escapeHtml(pv.trialDays ?? 14)}"></label>
            <label>AI dùng thử <input type="number" name="trialAi" min="0" max="10000" value="${escapeHtml(pv.trialAi ?? 30)}"></label>
            <label>AI Pro/tháng <input type="number" name="proAi" min="0" max="100000" value="${escapeHtml(pv.proAi ?? 300)}"></label>
            <label>AI Miễn phí/tháng <input type="number" name="freeAi" min="0" max="10000" value="${escapeHtml(pv.freeAi ?? 5)}"></label>
            <label>Thiết bị tối đa Free <input type="number" name="maxFreeDevices" min="1" max="100" value="${escapeHtml(pv.maxFreeDevices ?? 1)}"></label>
            <label>Thiết bị tối đa Pro <input type="number" name="maxProDevices" min="1" max="500" value="${escapeHtml(pv.maxProDevices ?? 10)}"></label>
            <label>Ngưỡng cảnh báo lượt/ngày <input type="number" name="aiAnomalyCalls" min="1" max="100000" value="${escapeHtml(pv.aiAnomalyCalls ?? 100)}"></label>
            <label>Ngưỡng cảnh báo chi phí AI (VND) <input type="number" name="aiAnomalyCostVnd" min="1" max="1000000000" value="${escapeHtml(pv.aiAnomalyCostVnd ?? 100000)}"></label>
            <label>Ngưỡng Kill-Switch toàn hệ thống/ngày <input type="number" name="globalAiDailyLimit" min="1" max="1000000" value="${escapeHtml(pv.globalAiDailyLimit ?? 1500)}"></label>
          </div>
          <div class="check-grid">
            <label><input type="checkbox" name="enforceAiQuota" ${pv.enforceAiQuota !== false ? 'checked' : ''}> Ép buộc giới hạn lượt AI theo gói</label>
            <label><input type="checkbox" name="enforceAccountingExport" ${pv.enforceAccountingExport ? 'checked' : ''}> Khóa xuất Excel sổ kế toán (chỉ Pro/Trial)</label>
            <label><input type="checkbox" name="enforceDeviceSyncLimit" ${pv.enforceDeviceSyncLimit ? 'checked' : ''}> Giới hạn số thiết bị đồng bộ theo gói</label>
            <label><input type="checkbox" name="enforceGlobalAiKillSwitch" ${pv.enforceGlobalAiKillSwitch !== false ? 'checked' : ''}> Bật Global AI Kill-Switch tự động</label>
          </div>
          <div class="field">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong>Các gói dịch vụ (Pro)</strong>
              <button type="button" class="btn btn-outline btn-sm" data-add-pricing-plan>+ Thêm gói</button>
            </div>
            <div data-pricing-plans-list style="display:grid;gap:8px">
              ${(pv.plans || [{ months: 1, priceVnd: 99000 }, { months: 6, priceVnd: 500000 }, { months: 12, priceVnd: 900000 }]).map((plan) => `
                <div class="form-grid-3" data-pricing-plan-row style="align-items:end;padding:8px;border:1px solid var(--border);border-radius:8px">
                  <label>Số tháng <input type="number" data-plan-field="months" min="1" max="60" required value="${escapeHtml(plan.months ?? 1)}"></label>
                  <label>Giá gốc (VND) <input type="number" data-plan-field="priceVnd" min="0" required value="${escapeHtml(plan.priceVnd ?? 0)}"></label>
                  <label>Giá KM (tùy chọn) <input type="number" data-plan-field="promoVnd" min="1" value="${plan.promoVnd != null ? escapeHtml(plan.promoVnd) : ''}"></label>
                  <label style="grid-column:1 / span 2">Mô tả ngắn <input type="text" data-plan-field="description" maxlength="120" value="${escapeHtml(plan.description || '')}"></label>
                  <button type="button" class="btn btn-danger btn-sm" data-remove-row>Xóa gói</button>
                </div>
              `).join('')}
            </div>
          </div>
        </form>
      `);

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
            ${statusBadge(adm.role === 'super' ? 'Super Admin' : 'Ops Admin', 'info')}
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
    renderSettingsView,
    renderSecurityView,
    renderEventsView,
  };
})();
