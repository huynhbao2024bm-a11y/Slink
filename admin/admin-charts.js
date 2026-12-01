'use strict';

(function initAdminCharts() {
  const { escapeHtml, formatNumber, formatVnd } = window.SlinkAdminApi;

  function renderSeriesTrendSvg({ series = [], metric = 'orders', color = '#059669', title = '', height = 168 }) {
    const rows = Array.isArray(series) ? series : [];
    const width = 520;
    const padL = 48;
    const padR = 14;
    const padT = 18;
    const padB = 28;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const values = rows.map((r) => Math.max(0, Number(r?.[metric] || 0)));
    const maxVal = Math.max(1, ...values);
    const niceMax = maxVal <= 5 ? 5 : Math.ceil(maxVal * 1.15);

    const points = rows.map((row, idx) => {
      const x = rows.length <= 1 ? padL + plotW / 2 : padL + (idx / (rows.length - 1)) * plotW;
      const val = values[idx];
      const y = padT + plotH - (val / niceMax) * plotH;
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), val, day: String(row?.day || '') };
    });

    const linePts = points.map((p) => `${p.x},${p.y}`).join(' ');
    const areaPath = points.length
      ? `M ${points[0].x},${padT + plotH} L ${points.map((p) => `${p.x},${p.y}`).join(' L ')} L ${points[points.length - 1].x},${padT + plotH} Z`
      : '';

    const fmtVal = (v) => (metric === 'revenueVnd' ? formatVnd(v) : formatNumber(v));
    const fmtAxis = (v) => {
      if (v >= 1_000_000) return (v / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (v >= 1_000) return (v / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
      return String(Math.round(v));
    };

    const gridLines = [0, 0.5, 1].map((ratio) => {
      const y = (padT + plotH - ratio * plotH).toFixed(1);
      const label = fmtAxis(niceMax * ratio);
      return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3 3" stroke-width="1"/>
        <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="#64748b">${escapeHtml(label)}</text>`;
    }).join('');

    const xLabels = points.filter((_, idx) => idx === 0 || idx === Math.floor(points.length / 2) || idx === points.length - 1)
      .map((p) => {
        const shortDay = p.day ? p.day.slice(5).split('-').reverse().join('/') : '';
        return `<text x="${p.x}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#64748b">${escapeHtml(shortDay)}</text>`;
      }).join('');

    const dots = points.map((p) => `
      <circle cx="${p.x}" cy="${p.y}" r="3.2" fill="#ffffff" stroke="${color}" stroke-width="2">
        <title>${escapeHtml(p.day)}: ${escapeHtml(fmtVal(p.val))}</title>
      </circle>`).join('');

    const gradId = 'grad_' + metric + '_' + Math.random().toString(36).slice(2, 7);

    return `<svg class="ops-svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      ${gridLines}
      ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})"/>` : ''}
      ${linePts ? `<polyline fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" points="${linePts}"/>` : ''}
      ${dots}
      ${xLabels}
    </svg>`;
  }

  function renderPlanDonutSvg({ pro = 0, trial = 0, free = 0, locked = 0 }) {
    const segments = [
      { key: 'Pro', count: Number(pro || 0), color: '#059669' },
      { key: 'Dùng thử', count: Number(trial || 0), color: '#0284c7' },
      { key: 'Miễn phí', count: Number(free || 0), color: '#94a3b8' },
      { key: 'Đã khóa', count: Number(locked || 0), color: '#ef4444' },
    ];
    const total = segments.reduce((sum, s) => sum + s.count, 0);
    const radius = 46;
    const circum = 2 * Math.PI * radius;
    let offset = 0;

    const arcs = total > 0
      ? segments.filter((s) => s.count > 0).map((s) => {
        const dash = (s.count / total) * circum;
        const arc = `<circle cx="64" cy="64" r="${radius}" fill="transparent" stroke="${s.color}" stroke-width="14"
          stroke-dasharray="${dash.toFixed(2)} ${circum.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"
          transform="rotate(-90 64 64)"><title>${escapeHtml(s.key)}: ${s.count}</title></circle>`;
        offset += dash;
        return arc;
      }).join('')
      : `<circle cx="64" cy="64" r="${radius}" fill="transparent" stroke="#e2e8f0" stroke-width="14"/>`;

    const svg = `<svg class="donut-svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="Tỉ lệ gói cửa hàng">
      <circle cx="64" cy="64" r="${radius}" fill="transparent" stroke="#f1f5f9" stroke-width="14"/>
      ${arcs}
      <text x="64" y="60" text-anchor="middle" font-size="18" font-weight="700" fill="#0f172a">${total}</text>
      <text x="64" y="76" text-anchor="middle" font-size="10" fill="#64748b">Cửa hàng</text>
    </svg>`;

    return { svg, segments, total };
  }

  function renderQuotaMeterSvg({ used = 0, limit = 1500, tripped = false }) {
    const safeLimit = Math.max(1, Number(limit || 1));
    const safeUsed = Math.max(0, Number(used || 0));
    const pct = Math.min(100, Math.round((safeUsed / safeLimit) * 100));
    const fill = tripped ? '#dc2626' : pct >= 85 ? '#d97706' : '#059669';
    return `<svg viewBox="0 0 320 14" width="100%" height="14" role="img" aria-label="Hạn mức AI toàn hệ thống ${pct}%">
      <rect x="0" y="2" width="320" height="10" rx="5" fill="#e2e8f0"/>
      <rect x="0" y="2" width="${Math.max(pct > 0 ? 6 : 0, Math.round((pct / 100) * 320))}" height="10" rx="5" fill="${fill}"/>
    </svg>`;
  }

  window.SlinkAdminCharts = {
    renderSeriesTrendSvg,
    renderPlanDonutSvg,
    renderQuotaMeterSvg,
  };
})();
