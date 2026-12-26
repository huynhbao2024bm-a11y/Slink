(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.SlinkIntegrationsUI = factory(root);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMoneyVnd(value) {
    const raw = String(value ?? '0').replace(/\s+/g, '').trim() || '0';
    if (!/^-?\d+$/.test(raw)) return '0 đ';
    return new Intl.NumberFormat('vi-VN').format(BigInt(raw)) + ' đ';
  }

  function getVietQrApi() {
    return root.SlinkVietQrTools || null;
  }

  function getBanksApi() {
    return root.SlinkBanksVn || null;
  }

  function renderVietQrCard({ bankBin, bankAccountNumber, bankAccountName, bankName, amountVnd, orderNumber, note, subtitle } = {}) {
    const qrApi = getVietQrApi();
    if (!qrApi || !bankBin || !bankAccountNumber) return '';
    const amountStr = String(amountVnd ?? '0').replace(/\D/g, '') || '0';
    const memo = note || (orderNumber ? `SLINK ${orderNumber}` : 'SLINK THANH TOAN');
    let svg = '';
    try {
      const payload = qrApi.buildVietQrPayload({
        bankBin,
        accountNumber: bankAccountNumber,
        amountVnd: amountStr,
        description: memo,
      });
      svg = qrApi.renderQrSvg(payload, {
        label: `VietQR ${bankName || bankBin} ${bankAccountNumber}`,
        quiet: 3,
        modulePx: 4,
      });
    } catch {
      return '';
    }
    const foundBank = getBanksApi()?.findBankByBin?.(bankBin);
    const resolvedBankName = bankName || foundBank?.shortName || `BIN ${bankBin}`;
    return `<div class='vietqr-card'>
      <div class='vietqr-svg-wrap'>${svg}</div>
      <div class='vietqr-meta'>
        <span class='eyebrow'>VIETQR CHUYỂN KHOẢN</span>
        <strong>${esc(resolvedBankName)} · ${esc(bankAccountNumber)}</strong>
        ${bankAccountName ? `<small>Chủ TK: ${esc(bankAccountName)}</small>` : ''}
        ${Number(amountStr) > 0 ? `<small class='vietqr-amount'>Số tiền: <strong>${esc(formatMoneyVnd(amountStr))}</strong></small>` : ''}
        <small>Nội dung CK: <code>${esc(qrApi.asciiClean(memo, 50))}</code></small>
        ${subtitle ? `<small class='muted'>${esc(subtitle)}</small>` : ''}
      </div>
    </div>`;
  }

  function renderPrinterHardwareSection({ escposCaps } = {}) {
    const caps = escposCaps || root.SlinkEscPosPrinter?.capabilities?.() || { serialSupported: false, connected: false };
    const printerSupported = Boolean(caps.serialSupported || caps.btSupported);
    if (!printerSupported) {
      return `<section class='panel settings-panel settings-card'>
        <div class='settings-card-head'><h2>Máy in hóa đơn &amp; Két tiền</h2></div>
        <div class='settings-partner-row'>
          <div class='settings-partner-info'>
            <span class='settings-partner-badge'>IN</span>
            <div>
              <strong>In trực tiếp qua trình duyệt</strong>
              <small class='muted'>Dùng ứng dụng Slink Android để kết nối máy in nhiệt Bluetooth.</small>
            </div>
          </div>
          <span class='partner-status-pill is-ready'>Sẵn sàng</span>
        </div>
      </section>`;
    }
    const printerTitle = caps.btSupported ? 'Máy in nhiệt Bluetooth (58mm / 80mm)' : 'Máy in nhiệt USB';
    const printerSubtitle = caps.btSupported
      ? (caps.btDeviceName ? `Đã chọn: ${caps.btDeviceName}` : 'Chưa chọn máy in Bluetooth')
      : (caps.connected ? 'Đã kết nối' : 'Chưa kết nối máy in');
    return `<section class='panel settings-panel settings-card'>
      <div class='settings-card-head'><h2>Máy in hóa đơn &amp; Két tiền</h2></div>
      <div class='settings-partner-row'>
        <div class='settings-partner-info'>
          <span class='settings-partner-badge'>IN</span>
          <div>
            <strong>${esc(printerTitle)}</strong>
            <small class='muted'>${esc(printerSubtitle)}</small>
          </div>
        </div>
        <div class='integration-hardware-actions'>
          <button class='btn btn-secondary btn-sm' type='button' data-action='escpos-connect'>${caps.connected ? 'Đổi máy in' : 'Chọn máy in'}</button>
          <button class='btn btn-secondary btn-sm' type='button' data-action='escpos-test-print'>In thử</button>
          <button class='btn btn-secondary btn-sm' type='button' data-action='escpos-kick-drawer'>Mở két</button>
        </div>
      </div>
    </section>`;
  }

  function renderPartnerRowsHtml(groups, settings, connectors) {
    const connectorMap = new Map((connectors || []).map((item) => [item.id, item]));
    return `<div class='settings-partner-groups'>
      ${groups.map((group) => `<div class='settings-partner-group'>
        <h3>${esc(group.title)}</h3>
        <div class='settings-partner-list'>
          ${group.items.map((item) => {
            const c = connectorMap.get(item.id);
            const active = item.isConnected ? item.isConnected(settings, c) : Boolean(c?.status === 'configured');
            const statusHtml = active
              ? `<span class='partner-status-pill is-ok'>Đã kết nối</span>`
              : `<span class='partner-status-pill'>Chưa kết nối</span>`;
            const actionHtml = active
              ? ''
              : `<button class='btn btn-secondary btn-sm' type='button' data-action='partner-connect' data-partner-name='${esc(item.name)}'>Kết nối</button>`;
            return `<div class='settings-partner-row'>
              <div class='settings-partner-info'>
                <span class='settings-partner-badge'>${esc(item.code)}</span>
                <strong>${esc(item.name)}</strong>
              </div>
              <div class='settings-partner-actions'>${statusHtml}${actionHtml}</div>
            </div>`;
          }).join('')}
        </div>
      </div>`).join('')}
    </div>`;
  }

  function renderIntegrationSettingsSection({ data, loading, error, canEdit } = {}) {
    const settings = data?.settings || {};
    const credentials = data?.credentials || {};
    const banks = getBanksApi()?.VN_BANKS || [];
    const formReady = !loading && Boolean(data);
    const disabled = (canEdit && formReady) ? '' : 'disabled';

    const bankOptions = `<option value=''>— Chọn ngân hàng —</option>` + banks.map((b) =>
      `<option value='${esc(b.bin)}' ${settings.bankBin === b.bin ? 'selected' : ''}>${esc(b.shortName)} (${esc(b.code)})</option>`
    ).join('');

    const previewHtml = settings.bankBin && settings.bankAccountNumber
      ? renderVietQrCard({
        bankBin: settings.bankBin,
        bankAccountNumber: settings.bankAccountNumber,
        bankAccountName: settings.bankAccountName,
        bankName: settings.bankName,
        amountVnd: '50000',
        note: 'SLINK THU CHUYEN KHOAN',
      })
      : `<div class='empty-state'><strong>Chưa có tài khoản nhận VietQR</strong><span>Điền ngân hàng và số tài khoản để xem trước mã VietQR.</span></div>`;
    const ghnTokenStatus = credentials.GHN_TOKEN?.set
      ? `<span class='partner-status-pill is-ok'>Đã lưu ${esc(credentials.GHN_TOKEN.masked || '')}</span>`
      : `<span class='partner-status-pill'>Chưa kết nối</span>`;
    const savedMode = credentials.GHN_SANDBOX?.sandbox;
    const ghnEnvironment = typeof savedMode === 'boolean' ? String(savedMode)
      : credentials.GHN_TOKEN?.set || credentials.GHN_SANDBOX?.set ? '' : 'true';

    return `<section class='panel settings-panel settings-card integrations-panel' id='integrations-panel'>
      <div class='settings-card-head'>
        <div>
          <h2>Tài khoản ngân hàng VietQR &amp; Mã số thuế</h2>
          <small class='muted'>Sinh mã VietQR động theo từng đơn hàng; thu ngân kiểm tra giao dịch và xác nhận thu.</small>
        </div>
        <span class='badge ${settings.bankBin && settings.bankAccountNumber ? 'badge-success' : 'badge-neutral'}'>${settings.bankBin && settings.bankAccountNumber ? 'Đã cấu hình VietQR' : 'Chưa gắn tài khoản'}</span>
      </div>
      ${loading ? `<div class='install-hint' role='status'>Đang tải…</div>` : ''}
      ${error ? `<div class='auth-message error' role='alert'>${esc(error)}</div>` : ''}
      <form id='integration-settings-form' data-form='integration-settings'>
        <div class='settings-bank-grid'>
          <div class='form-field'>
            <label class='input-label' for='int-bank-bin'>Ngân hàng</label>
            <div class='select-wrap'><select class='input' id='int-bank-bin' name='bankBin' ${disabled}>${bankOptions}</select></div>
          </div>
          <div class='form-field'>
            <label class='input-label' for='int-bank-account'>Số tài khoản</label>
            <input class='input' id='int-bank-account' name='bankAccountNumber' value='${esc(settings.bankAccountNumber || '')}' maxlength='32' autocomplete='off' placeholder='Nhập số tài khoản' ${disabled}/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='int-bank-owner'>Chủ tài khoản</label>
            <input class='input' id='int-bank-owner' name='bankAccountName' value='${esc(settings.bankAccountName || '')}' maxlength='120' placeholder='VD: NGUYEN VAN A' ${disabled}/>
          </div>
          <div class='form-field'>
            <label class='input-label' for='int-tax-code'>Mã số thuế hộ / doanh nghiệp</label>
            <input class='input' id='int-tax-code' name='taxCode' value='${esc(settings.taxCode || '')}' maxlength='32' autocomplete='off' placeholder='VD: 0123456789' ${disabled}/>
          </div>
        </div>
        <div id='int-vietqr-preview' class='settings-vietqr-preview'>${previewHtml}</div>
        <div class='settings-partner-group' style='margin-top:20px'>
          <h3>Giao Hàng Nhanh (GHN)</h3>
          <p class='muted'>Khóa được mã hóa và lưu riêng cho cửa hàng. Dùng staging để thử; chỉ chọn môi trường thật khi đã sẵn sàng gửi vận đơn thật.</p>
          <div class='settings-bank-grid'>
            <div class='form-field'>
              <label class='input-label' for='int-ghn-token'>Token GHN</label>
              <input class='input' id='int-ghn-token' name='cred:GHN_TOKEN' type='password' autocomplete='new-password' maxlength='512' placeholder='${esc(credentials.GHN_TOKEN?.masked || 'Dán Token GHN tại đây')}' ${disabled}/>
              <small>${ghnTokenStatus}</small>
            </div>
            <div class='form-field'>
              <label class='input-label' for='int-ghn-shop-id'>Shop ID</label>
              <input class='input' id='int-ghn-shop-id' name='cred:GHN_SHOP_ID' inputmode='numeric' pattern='[0-9]+' maxlength='12' value='${esc(data?.ghnShopId || '')}' placeholder='Mã cửa hàng GHN' ${disabled}/>
            </div>
            <div class='form-field'>
              <label class='input-label' for='int-ghn-environment'>Môi trường GHN</label>
              <div class='select-wrap'><select class='input' id='int-ghn-environment' name='cred:GHN_SANDBOX' ${disabled}>
                <option value='' disabled ${ghnEnvironment === '' ? 'selected' : ''}>Chọn môi trường GHN</option>
                <option value='true' ${ghnEnvironment === 'true' ? 'selected' : ''}>Thử nghiệm (staging)</option>
                <option value='false' ${ghnEnvironment === 'false' ? 'selected' : ''}>Thật (production)</option>
              </select></div>
            </div>
            <div class='form-field'>
              <label class='input-label' for='int-ghn-webhook'>Khóa nhận trạng thái GHN</label>
              <input class='input' id='int-ghn-webhook' type='password' autocomplete='new-password' name='cred:GHN_WEBHOOK_SECRET' maxlength='512' placeholder='${credentials.GHN_WEBHOOK_SECRET?.set ? 'Đã lưu' : 'Dùng khi nhận trạng thái'}' ${disabled}/>
            </div>
            <div class='form-field'>
              <label class='input-label' for='int-shipping-provider'>Đơn vị giao hàng mặc định</label>
              <div class='select-wrap'><select class='input' id='int-shipping-provider' name='shippingProvider' ${disabled}>
                <option value='none' ${(settings.shippingProvider || 'none') === 'none' ? 'selected' : ''}>Chưa chọn</option>
                <option value='ghn' ${settings.shippingProvider === 'ghn' ? 'selected' : ''}>Giao Hàng Nhanh (GHN)</option>
              </select></div>
            </div>
          </div>
          ${canEdit && credentials.GHN_TOKEN?.set ? `<div class='integration-hardware-actions'><button class='btn btn-secondary btn-sm' type='button' data-action='verify-ghn-token'>Kiểm tra kết nối</button><button class='btn btn-secondary btn-sm' type='button' data-action='clear-integration-cred' data-cred-key='GHN_TOKEN'>Xóa Token GHN</button></div>` : ''}
        </div>
        ${canEdit ? `<div class='modal-footer settings-form-footer'><button class='btn btn-primary' type='submit' ${formReady ? '' : 'disabled'}>Lưu cấu hình kết nối</button></div>` : ''}
      </form>
    </section>`;
  }

  function renderOrderIntegrationSection({ order, settings, role, canOperate: canOperateOpt } = {}) {
    if (!order) return '';
    const canOperate = canOperateOpt !== undefined
      ? Boolean(canOperateOpt)
      : ['owner', 'manager', 'cashier', 'accountant'].includes(role);

    const hasBank = Boolean(settings?.bankBin && settings?.bankAccountNumber);
    const vietqrBtn = (hasBank && canOperate && order.due > 0 && order.rawStatus !== 'voided')
      ? `<button class='btn btn-secondary' type='button' data-action='open-order-vietqr' data-id='${esc(order.id)}'>Mã VietQR (${esc(formatMoneyVnd(order.due))})</button>`
      : '';

    const caps = root.SlinkEscPosPrinter?.capabilities?.() || {};
    const serialSupported = Boolean(caps.serialSupported || caps.btSupported);
    const escposBtn = serialSupported
      ? `<button class='btn btn-secondary' type='button' data-action='escpos-print-order' data-id='${esc(order.id)}'>In bill nhiệt</button>`
      : '';

    if (!vietqrBtn && !escposBtn) return '';

    return `<div class='order-integration-bar'>${vietqrBtn}${escposBtn}</div>`;
  }

  return {
    renderVietQrCard,
    renderPrinterHardwareSection,
    renderIntegrationSettingsSection,
    renderOrderIntegrationSection,
  };
}));
