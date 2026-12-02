'use strict';

(function initControlPlaneUI() {
  const { api, escapeHtml, formatDateTime, formatVnd } = window.SlinkAdminApi;

  const TAB_META = {
    'vietqr-orders': 'Duyệt Chuyển khoản VietQR',
    promos: 'Mã Khuyến mãi & Ưu đãi',
    'feature-flags': 'Feature Flags 3 Cấp & Kill-Switch',
    cms: 'CMS Trang chủ, Hướng dẫn & Thông báo',
    'tax-compliance': 'Thuế suất TT152, HĐĐT & Remote Config',
    'ops-inspector': 'Data, Webhook & Audit Rollback',
  };

  function isControlPlaneTab(tab) {
    return Object.hasOwn(TAB_META, tab);
  }

  async function loadTabData(tab) {
    if (tab === 'vietqr-orders') return api('/api/platform/vietqr-orders');
    if (tab === 'promos') return api('/api/platform/promos');
    if (tab === 'ops-inspector') return api('/api/platform/ops/inspector');
    if (['feature-flags', 'cms', 'tax-compliance'].includes(tab)) {
      const [settings, announcements] = await Promise.all([
        api('/api/platform/settings'),
        tab === 'cms' ? api('/api/platform/announcements').catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      ]);
      return { settings, announcements: announcements.items || [] };
    }
    return {};
  }

  function renderTab(tab, data, role) {
    if (tab === 'vietqr-orders') {
      const items = data.items || [];
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Hàng chờ duyệt chuyển khoản VietQR thủ công</div></div>',
        listHtml: items.length ? items.map((v) => `
          <article class="row">
            <div class="row-main">
              <div class="row-head">
                <strong class="row-title">${escapeHtml(v.store_name)} · ${escapeHtml(v.transfer_ref)}</strong>
                <span class="badge ${v.status === 'approved' ? 'badge-success' : v.status === 'rejected' ? 'badge-danger' : 'badge-warn'}">${escapeHtml(v.status)}</span>
              </div>
              <div class="row-meta">
                <span>Gói: <strong>${escapeHtml(v.plan_months)} tháng</strong></span>
                <span>Số tiền: <strong>${escapeHtml(formatVnd(v.amount_vnd))}</strong></span>
                <span>Mã KM: <strong>${escapeHtml(v.promo_code || '—')}</strong></span>
                <span>Ghi chú: <strong>${escapeHtml(v.sender_note || '—')}</strong></span>
                <span>Lúc: <strong>${escapeHtml(formatDateTime(v.created_at))}</strong></span>
              </div>
            </div>
            <div class="row-actions">
              ${v.status === 'pending' && ['super', 'ops'].includes(role) ? `
                <button type="button" class="btn btn-primary btn-sm" data-cp-action="vietqr-approve" data-id="${escapeHtml(v.id)}">Duyệt 1 chạm</button>
                <button type="button" class="btn btn-danger btn-sm" data-cp-action="vietqr-reject" data-id="${escapeHtml(v.id)}">Từ chối</button>
              ` : ''}
            </div>
          </article>`).join('') : '<div class="row">Chưa có yêu cầu chuyển khoản VietQR nào.</div>',
      };
    }

    if (tab === 'promos') {
      const items = data.items || [];
      return {
        toolbarHtml: `
          <form class="card cp-form" data-cp-form="promo-upsert">
            <h3>Tạo / Cập nhật Mã khuyến mãi</h3>
            <div class="form-grid-3">
              <div class="field"><label>Mã (VD: SLINK20)</label><input name="code" required pattern="[A-Za-z0-9_-]{3,32}" placeholder="SLINK20" /></div>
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
              <button type="button" class="btn btn-outline btn-sm" data-cp-action="promo-toggle" data-id="${escapeHtml(p.code)}">${p.enabled ? 'Tắt mã' : 'Bật lại'}</button>
            </div>
          </article>`).join('') : '<div class="row">Chưa có mã khuyến mãi nào.</div>',
      };
    }

    if (tab === 'feature-flags') {
      const entry = data.settings?.['feature-flags'] || { revision: 0, value: {} };
      const flagsJson = JSON.stringify(entry.value && Object.keys(entry.value).length ? entry.value : {
        ai_voice_order: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Lên đơn nhanh bằng giọng nói' },
        ai_invoice_scan: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Đọc ảnh hóa đơn AI' },
        ai_channel_order: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Điền đơn kênh sàn TMĐT bằng AI' },
        auto_tax_report: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['trial', 'pro'], allowedStoreIds: [], description: 'Xuất sổ kế toán TT152' },
        offline_pos_sync: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Bán hàng ngoại tuyến & Outbox' },
        e_invoice_beta: { enabled: false, killSwitch: false, rolloutPercent: 0, allowedPlans: ['pro'], allowedStoreIds: [], description: 'Hóa đơn điện tử Beta' },
      }, null, 2);
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Điều khiển Feature Flags 3 cấp (Global / Gói / Danh sách Shop &amp; % Rollout) + Kill-Switch</div></div>',
        listHtml: `
          <form class="card cp-form" data-cp-form="config-extended" data-config-key="feature-flags" data-revision="${escapeHtml(entry.revision || 0)}">
            <div class="field">
              <label>Cấu hình JSON Feature Flags (rev ${escapeHtml(entry.revision || 0)})</label>
              <textarea name="jsonValue" rows="16" style="font-family:monospace">${escapeHtml(flagsJson)}</textarea>
            </div>
            <div class="field"><label>Lý do thay đổi</label><input name="reason" required minlength="3" value="Cập nhật Feature Flags 3 cấp" /></div>
            <button type="submit" class="btn btn-primary btn-sm">Lưu &amp; Phát hành ngay (Zero-Downtime)</button>
          </form>`,
      };
    }

    if (tab === 'cms') {
      const cfg = data.settings || {};
      const vietqr = cfg.vietqr || { revision: 0, value: { enabled: false, bankBin: '', bankName: '', accountNo: '', accountName: '', transferPrefix: 'SLK', note: '' } };
      const cmsHome = cfg['cms-home'] || { revision: 0, value: {} };
      const guides = cfg.guides || { revision: 0, value: {} };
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
              <h3>Phát thông báo tới các cửa hàng (In-App / Banner)</h3>
              <div class="form-grid-3">
                <div class="field"><label>Tiêu đề</label><input name="title" required maxlength="160" placeholder="Thông báo bảo trì / tính năng mới..." /></div>
                <div class="field"><label>Kênh</label><select name="channel"><option value="in_app">In-App</option><option value="banner">Banner</option></select></div>
                <div class="field"><label>Phân khúc</label><select name="targetSegment"><option value="all">Tất cả cửa hàng</option><option value="trial">Đang dùng thử</option><option value="pro">Đang gói Pro</option><option value="expiring_soon">Sắp hết hạn (<=3 ngày)</option></select></div>
              </div>
              <div class="field"><label>Nội dung</label><textarea name="body" rows="2" required maxlength="2000"></textarea></div>
              <button type="submit" class="btn btn-primary btn-sm" style="margin-top:8px">Phát thông báo ngay</button>
              <div class="muted-small" style="margin-top:8px">Đã phát ${anns.length} thông báo gần đây.</div>
            </form>

            <form class="card cp-form" data-cp-form="config-extended" data-config-key="cms-home" data-revision="${escapeHtml(cmsHome.revision || 0)}">
              <h3>Nội dung Trang chủ &amp; Link APK (rev ${escapeHtml(cmsHome.revision || 0)})</h3>
              <div class="field"><textarea name="jsonValue" rows="10" style="font-family:monospace">${escapeHtml(JSON.stringify(cmsHome.value || {}, null, 2))}</textarea></div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật CMS Trang chủ" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu CMS Trang chủ</button>
            </form>

            <form class="card cp-form" data-cp-form="config-extended" data-config-key="guides" data-revision="${escapeHtml(guides.revision || 0)}">
              <h3>Bài viết Hướng dẫn (/huong-dan) (rev ${escapeHtml(guides.revision || 0)})</h3>
              <div class="field"><textarea name="jsonValue" rows="12" style="font-family:monospace">${escapeHtml(JSON.stringify(guides.value || {}, null, 2))}</textarea></div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật Hướng dẫn sử dụng" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Xuất bản Hướng dẫn</button>
            </form>
          </div>`,
      };
    }

    if (tab === 'tax-compliance') {
      const cfg = data.settings || {};
      const tax = cfg['tax-rules'] || { revision: 0, value: {} };
      const remote = cfg['remote-config'] || { revision: 0, value: {} };
      return {
        toolbarHtml: '<div class="toolbar-card"><div class="toolbar-title">Bảng Thuế suất động (TT152/TT40), Đối tác HĐĐT &amp; Remote Config</div></div>',
        listHtml: `
          <div style="display:grid;gap:14px">
            <form class="card cp-form" data-cp-form="config-extended" data-config-key="tax-rules" data-revision="${escapeHtml(tax.revision || 0)}">
              <h3>Biểu thuế GTGT/TNCN &amp; Cổng Hóa đơn điện tử (rev ${escapeHtml(tax.revision || 0)})</h3>
              <div class="field"><textarea name="jsonValue" rows="12" style="font-family:monospace">${escapeHtml(JSON.stringify(tax.value || {}, null, 2))}</textarea></div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật biểu thuế / HĐĐT" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu quy tắc Thuế</button>
            </form>
            <form class="card cp-form" data-cp-form="config-extended" data-config-key="remote-config" data-revision="${escapeHtml(remote.revision || 0)}">
              <h3>Tham số hệ thống Remote Config (rev ${escapeHtml(remote.revision || 0)})</h3>
              <div class="field"><textarea name="jsonValue" rows="7" style="font-family:monospace">${escapeHtml(JSON.stringify(remote.value || {}, null, 2))}</textarea></div>
              <div class="field"><label>Lý do</label><input name="reason" required value="Cập nhật Remote Config" /></div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu Remote Config</button>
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

  async function openStoreDeepDrawer(storeId, openDrawer, toast, reload) {
    const detail = await api(`/api/platform/stores/${storeId}/detail`);
    const s = detail.store;
    const ov = detail.override || { tags: [], crm_note: '', feature_overrides: {} };
    openDrawer(`Hồ sơ Shop: ${s.name}`, `
      <div class="drawer-kv"><span>Store ID</span><code>${escapeHtml(s.id)}</code></div>
      <div class="drawer-kv"><span>Sản phẩm / Đơn / Nhân viên</span><strong>${detail.counts.products} / ${detail.counts.orders} / ${detail.counts.staff}</strong></div>
      <div class="drawer-kv"><span>Dùng thử đến</span><strong>${detail.access?.trial_until ? escapeHtml(formatDateTime(detail.access.trial_until)) : '—'}</strong></div>
      <div class="drawer-kv"><span>Pro đến</span><strong>${detail.access?.pro_until ? escapeHtml(formatDateTime(detail.access.pro_until)) : '—'}</strong></div>
      <form id="cp-store-override-form" data-store-id="${escapeHtml(s.id)}" style="margin-top:12px;display:grid;gap:8px">
        <div class="field"><label>Nhãn phân loại (cách nhau dấu phẩy, VD: VIP, Cafe, Beta)</label><input name="tags" value="${escapeHtml((ov.tags || []).join(', '))}" /></div>
        <div class="field"><label>Ghi chú CSKH nội bộ</label><textarea name="crmNote" rows="2">${escapeHtml(ov.crm_note || '')}</textarea></div>
        <div class="field"><label>Override tính năng riêng (JSON)</label><textarea name="featureOverrides" rows="3" style="font-family:monospace">${escapeHtml(JSON.stringify(ov.feature_overrides || {}, null, 2))}</textarea></div>
        <button type="submit" class="btn btn-primary btn-sm">Lưu hồ sơ CRM &amp; Override</button>
      </form>
      <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-outline btn-sm" id="cp-impersonate-btn" data-store-id="${escapeHtml(s.id)}">Xem như chủ shop (Chỉ đọc)</button>
      </div>
    `);
    const form = document.getElementById('cp-store-override-form');
    if (form) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const tags = form.elements.tags.value.split(',').map((t) => t.trim()).filter(Boolean);
          const featureOverrides = JSON.parse(form.elements.featureOverrides.value || '{}');
          await api(`/api/platform/stores/${s.id}/override`, { method: 'POST', body: { tags, crmNote: form.elements.crmNote.value, featureOverrides } });
          toast('Đã lưu hồ sơ CRM cửa hàng.');
          reload();
        } catch (err) { toast(err.message || 'Lỗi lưu CRM', true); }
      });
    }
    const impBtn = document.getElementById('cp-impersonate-btn');
    if (impBtn) {
      impBtn.addEventListener('click', async () => {
        const reason = window.prompt('Nhập lý do hỗ trợ (lưu Audit Log, khóa toàn bộ thao tác ghi):');
        if (!reason || reason.trim().length < 3) return;
        try {
          await api(`/api/platform/stores/${s.id}/impersonate`, { method: 'POST', body: { reason: reason.trim() } });
          toast(`Đang bật chế độ xem chỉ đọc cho ${s.name}. Mở / để xem giao diện shop.`);
        } catch (err) { toast(err.message, true); }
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
        .filter((b) => !q || b.textContent.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 6)
        .map((b) => `<button type="button" class="cmdk-item" data-cmdk-tab="${escapeHtml(b.dataset.tab)}"><span>${escapeHtml(b.textContent)}</span><small>Phân hệ</small></button>`);
      const remoteHtml = remoteItems.map((it) => `<button type="button" class="cmdk-item" data-cmdk-kind="${escapeHtml(it.kind)}" data-cmdk-id="${escapeHtml(it.id)}"><span>${escapeHtml(it.title)}</span><small>${escapeHtml(it.subtitle)}</small></button>`);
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
            if (!modal.classList.contains('hidden')) renderQuick(q, res.items || []);
          } catch {}
        }, 220);
      }
    });

    results.addEventListener('click', (e) => {
      const btn = e.target.closest('.cmdk-item');
      if (!btn) return;
      close();
      if (btn.dataset.cmdkTab) return onSelectTab(btn.dataset.cmdkTab);
      if (btn.dataset.cmdkKind === 'store') return onOpenStore(btn.dataset.cmdkId);
      if (btn.dataset.cmdkKind === 'promo') return onSelectTab('promos');
      if (btn.dataset.cmdkKind === 'user') return onSelectTab('users');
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
    isControlPlaneTab,
    loadTabData,
    renderTab,
    openStoreDeepDrawer,
    initCmdK,
  };
})();
