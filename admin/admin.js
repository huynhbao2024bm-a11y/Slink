'use strict';
const $ = id => document.getElementById(id);
const labels = { active: 'Đang hoạt động', pending: 'Chưa xác minh', disabled: 'Đã khóa', suspended: 'Tạm ngừng', closed: 'Đã đóng' };
let storageKey = '', isSuper = false, getActionFields = () => ({});
let tab = 'stores', offset = 0, search = '', pending = null, requestNumber = 0;
function node(tag, text, className) { const el = document.createElement(tag); if (text != null) el.textContent = text; if (className) el.className = className; return el; }
async function api(url, body) {
  const headers = {};
  if (body) { headers['content-type'] = 'application/json'; headers['x-csrf-token'] = decodeURIComponent(document.cookie.split('; ').find(x => x.startsWith('slink_csrf='))?.slice(11) || ''); }
  const res = await fetch(url, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(res.status === 401 ? 'Hãy đăng nhập Slink bằng tài khoản quản trị rồi mở lại trang này.' : data.error?.message || data.message || 'Chưa thực hiện được. Hãy thử lại.');
    error.status = res.status;
    throw error;
  }
  return data;
}
function actionButton(text, item, route, status, buildFields) {
  const button = node('button', text);
  button.onclick = () => {
    pending = { route, title: item.email || item.name, body: { expectedStatus: item.status, ...(status ? { status } : {}) } };
    $('action-title').textContent = text;
    $('action-target').textContent = item.email || item.name;
    $('effect').textContent = route.includes('revoke') ? 'Tài khoản phải đăng nhập lại trên các thiết bị.' :
      status === 'active' ? 'Khôi phục quyền sử dụng.' : ['disabled','suspended'].includes(status) ?
        'Ngừng quyền truy cập máy chủ. Dữ liệu đã tải xuống thiết bị không thể bị thu hồi từ xa.' : '';
    $('action-fields').replaceChildren();
    getActionFields = buildFields ? buildFields($('action-fields')) : () => ({});
    if (!/\/(trial|ai-bonus)$/.test(route)) {
      const read = field($('action-fields'), 'Gõ XAC NHAN để tiếp tục', '', 'text', true);
      const collect = getActionFields;
      getActionFields = () => ({ ...collect(), confirmation: read() });
    }
    $('reason').readOnly = false; $('reason').value = ''; $('action-error').textContent = ''; $('confirm').showModal(); $('reason').focus();
  };
  return button;
}
async function load() {
  const sequence = ++requestNumber; $('message').textContent = 'Đang tải…'; $('prev').disabled = true; $('next').disabled = true;
  try {
    $('export-form').hidden = true;
    if (tab === 'settings' || tab === 'traction') {
      const data = await api('/api/platform/' + tab);
      if (sequence !== requestNumber) return;
      $('list').replaceChildren();
      if (tab === 'settings') renderSettings(data); else renderTraction(data);
      $('page').textContent = ''; $('message').textContent = ''; return;
    }
    const params = new URLSearchParams({ offset, search });
    if (tab === 'stores') params.set('filter',$('store-filter').value);
    if (tab === 'events') { params.set('from',$('from').value); params.set('to',$('to').value); }
    const data = await api('/api/platform/' + tab + '?' + params);
    const exportForm = $('export-form');
    exportForm.hidden = tab !== 'payments' || !isSuper;
    if (sequence !== requestNumber) return;
    const list = $('list'); list.replaceChildren();
    for (const item of data.items) {
      const row = node('article', null, 'row'), identity = node('div', null, 'identity');
      if (tab === 'referrals') {
        identity.append(node('strong',item.referrer_name + ' → ' + item.name),
          node('p', (item.invoice_paid ? 'Đã trả gói' : 'Chưa đủ tiền gói') + ' · ' + (item.operating_days ? 'Đủ 7 ngày' : 'Chưa đủ 7 ngày') + ' · ' + (item.has_orders ? 'Có đơn' : 'Chưa có đơn')),
          node('p',item.same_contact || item.same_address ? 'Cảnh báo trùng chủ, số điện thoại hoặc địa chỉ' : 'Chưa phát hiện trùng thông tin liên hệ','muted'),
          node('span',({recorded:'Chờ xem',proposed:'Đã đề xuất',approved:'Đã duyệt',rejected:'Đã từ chối'})[item.status],'badge'));
        identity.append(node('p',item.source==='signup' ? 'Từ liên kết đăng ký' : 'Gắn bởi quản trị','muted'));
        const actions = node('div',null,'actions');
        const eligible = item.invoice_paid && item.operating_days && item.has_orders && !item.same_contact && !item.same_address;
        if (['recorded','proposed'].includes(item.status)) {
          if (isSuper) {
            if (eligible) actions.append(actionButton('Duyệt cửa hàng',item,'referrals/' + item.invitee_id + '/review','approved'));
            actions.append(actionButton('Từ chối',item,'referrals/' + item.invitee_id + '/review','rejected'));
          } else if (eligible && item.status === 'recorded') {
            actions.append(actionButton('Đề xuất duyệt',item,'referrals/' + item.invitee_id + '/propose'));
          }
        }
        row.append(identity,actions); list.append(row); continue;
      } else if (tab === 'privacy-requests') {
        const kinds = {access:'Nhận dữ liệu cá nhân','erase-account':'Xóa tài khoản','erase-store':'Xóa dữ liệu cửa hàng'};
        const states = {received:'Đã nhận',reviewing:'Đang xem xét','awaiting-user':'Cần bổ sung',approved:'Đã duyệt',fulfilled:'Đã xử lý',declined:'Từ chối',cancelled:'Đã rút'};
        identity.append(node('strong',kinds[item.kind]), node('p',item.email + (item.store_name ? ' · ' + item.store_name : ''),'muted'),
          node('span',states[item.state],'badge'),node('p','Mã: ' + item.id,'muted'));
        if (item.subject_note) identity.append(node('p',item.subject_note));
        if (item.public_reply) identity.append(node('p','Phản hồi: ' + item.public_reply,'muted'));
        if (item.evidence_ref) identity.append(node('p','Hồ sơ: ' + item.evidence_ref,'muted'));
        const actions = node('div',null,'actions');
        if (item.state==='received') actions.append(privacyAction(item,'Bắt đầu xem xét','reviewing'));
        if (item.state==='reviewing') {
          actions.append(privacyAction(item,'Yêu cầu bổ sung','awaiting-user'),privacyAction(item,'Duyệt xử lý','approved'),privacyAction(item,'Từ chối','declined'));
        }
        if (item.state==='approved') actions.append(privacyAction(item,'Ghi nhận đã xử lý','fulfilled'),privacyAction(item,'Xem xét lại','reviewing'));
        row.append(identity,actions); list.append(row); continue;
      } else if (tab === 'subscription-checkouts') {
        const status = {pending:'Đang chờ',partial:'Nhận một phần',paid:'Đã xác nhận',expired:'Hết hạn',review:'Cần đối soát',refunded:'Đã trả lại tiền'};
        identity.append(node('strong',item.store_name + ' · Mã ' + item.order_code),
          node('p','Đã nhận ' + money(item.received) + ' / ' + money(item.amount_vnd) + ' · ' + item.months + ' tháng'),
          node('span',status[item.status],'badge'));
        if (item.refunded) identity.append(node('p','Đã trả lại ' + money(item.refunded),'muted'));
        if (isSuper && BigInt(item.refundable_vnd || 0)>0n) {
          const actions = node('div',null,'actions');
          actions.append(refundAction(item,true));
          row.append(identity,actions); list.append(row); continue;
        }
      } else if (tab === 'payments') {
        identity.append(node('strong',item.store_name),node('p',item.reference + ' · ' + money(item.amount_vnd) + ' · ' + item.months + ' tháng'),
          node('p',new Date(item.paid_at).toLocaleString('vi-VN'),'muted'));
        if (BigInt(item.refunded_vnd || 0)>0n) identity.append(node('p','Đã hoàn ' + money(item.refunded_vnd),'muted'));
        if (isSuper && BigInt(item.refundable_vnd || 0)>0n) {
          const actions = node('div',null,'actions');
          actions.append(refundAction(item,false));
          row.append(identity,actions); list.append(row); continue;
        }
      } else if (tab === 'ai-usage') {
        identity.append(node('strong', item.store_name), node('p', item.day + ' · ' + (configLabels[item.task] || item.task)), node('p', item.calls + ' lượt · ' + item.input_tokens + ' token vào · ' + item.output_tokens + ' token ra', 'muted'));
        if (item.estimated_cost_vnd != null) identity.append(node('p','Ước tính theo đơn giá hiện tại: ' + money(item.estimated_cost_vnd),'muted'));
      } else if (tab === 'events') {
        const names = { 'user-status': 'Đổi trạng thái tài khoản', 'store-status': 'Đổi trạng thái cửa hàng', 'revoke-sessions': 'Thu hồi phiên đăng nhập', bootstrap: 'Khởi tạo quản trị', 'subscription-refund': 'Ghi hoàn tiền gói', 'checkout-refund': 'Ghi trả khoản chưa tính doanh thu' };
        identity.append(node('strong', names[item.action] || item.action), node('p', `${item.actor_email} · ${new Date(item.created_at).toLocaleString('vi-VN')}`, 'muted'), node('p', item.reason), ...(item.target_id ? [node('p','Mã: ' + item.target_id,'muted')] : []));
        if (item.before_value || item.after_value) {
          const detail = node('details'); detail.append(node('summary','Xem thay đổi'));
          const safe = value => JSON.stringify(value, (key,data) => key === 'ministryImage' && data ? '[Ảnh PNG]' : data, 2);
          detail.append(node('pre','Trước\n' + safe(item.before_value) + '\nSau\n' + safe(item.after_value)));
          identity.append(detail);
        }
      } else {
        identity.append(node('strong', item.name || item.display_name), node('p', item.email || item.owner_email || 'Chưa có chủ cửa hàng', 'muted'), node('span', item.is_admin ? 'Quản trị hệ thống' : labels[item.status] || item.status, 'badge'));
        const actions = node('div', null, 'actions');
        if (tab === 'stores') {
          identity.append(node('p',({trial:'Dùng thử',pro:'Pro',expiring:'Sắp hết hạn',free:'Miễn phí',locked:'Tạm khóa'})[item.access_status],'muted'));
          identity.append(node('p', 'Đơn: ' + item.order_count + ' · AI tháng này: ' + item.ai_calls_month, 'muted'));
          if (item.pro_until) identity.append(node('p', 'Pro đến ' + new Date(item.pro_until).toLocaleDateString('vi-VN'), 'muted'));
          if (item.trial_until) identity.append(node('p', 'Dùng thử đến ' + new Date(item.trial_until).toLocaleDateString('vi-VN'), 'muted'));
          if (item.last_sale_at) identity.append(node('p', 'Bán gần nhất ' + new Date(item.last_sale_at).toLocaleString('vi-VN'), 'muted'));
          if (item.approved_referrals) identity.append(node('p','Giới thiệu đã duyệt: ' + item.approved_referrals,'muted'));
          if (item.reward) identity.append(node('p','Ưu đãi ' + item.reward.percent + '% · còn ' + item.reward.monthsLeft + ' tháng','muted'));
          if (isSuper) {
            const details = node('details'); details.append(node('summary','Mã giới thiệu'),node('p',item.id)); identity.append(details);
            actions.append(actionButton('Ghi nhận giới thiệu',item,'stores/' + item.id + '/referral',null,parent => {
              const read = field(parent,'Mã cửa hàng giới thiệu','', 'text', true);
              return () => ({ referrerId: read() });
            }));
          }
          if (item.status !== 'closed') {
            actions.append(durationAction('Tặng ngày dùng thử',item,'trial','Số ngày',isSuper ? 365 : 7));
            if (isSuper) actions.append(durationAction('Gia hạn Pro',item,'pro','Số ngày',730),durationAction('Tặng lượt AI',item,'ai-bonus','Số lượt',10000),paymentAction(item));
          }
        }
        if (tab === 'users' && isSuper && !item.is_current_admin) {
          const changeRole = (label, role) => actionButton(label, item, 'users/' + item.id + '/admin-role', null, () => () => ({ role }));
          if (item.verified && item.status === 'active') {
            if (!item.is_admin || item.admin_role !== 'ops') actions.append(changeRole('Cấp quyền hỗ trợ', 'ops'));
            if (item.can_be_super && (!item.is_admin || item.admin_role !== 'super')) {
              actions.append(changeRole('Cấp quyền Super Admin', 'super'));
            }
          }
          if (item.is_admin) actions.append(changeRole('Thu hồi quyền quản trị', 'revoked'));
        }
        if (isSuper && !item.is_admin && ['active', 'disabled', 'suspended'].includes(item.status)) {
          const nextStatus = item.status === 'active' ? (tab === 'users' ? 'disabled' : 'suspended') : 'active';
          actions.append(actionButton(nextStatus === 'active' ? 'Mở lại' : 'Tạm khóa', item, `${tab}/${item.id}/status`, nextStatus));
        }
        if (tab === 'users' && !item.is_admin) actions.append(actionButton('Đăng xuất các thiết bị', item, `users/${item.id}/revoke-sessions`));
        row.append(identity, actions); list.append(row); continue;
      }
      row.append(identity); list.append(row);
    }
    if (!data.items.length) list.append(node('p', 'Không có kết quả.'));
    $('message').textContent = ''; $('page').textContent = `Trang ${offset / 50 + 1}`;
    $('prev').disabled = offset === 0; $('next').disabled = !data.hasMore;
  } catch (error) { if (sequence === requestNumber) { $('message').textContent = error.message; $('list').replaceChildren(); } }
}
async function start() {
  try {
    const session = await api('/api/platform/session');
    isSuper = session.role === 'super';
    storageKey = 'slink-platform-pending:' + session.userId;
    document.querySelector('[data-tab="users"]').hidden = !isSuper;
    document.querySelector('[data-tab="privacy-requests"]').hidden = !isSuper;
    $('otp').hidden = session.verified;
    if (!session.verified) {
      $('summary').replaceChildren(); $('workspace').hidden = true; $('message').textContent = ''; return;
    }
    const data = await api('/api/platform/overview'); $('summary').replaceChildren();
    for (const [key, title] of [['stores','Cửa hàng'],['activeStores','Đang hoạt động'],['users','Tài khoản'],['disabledUsers','Tài khoản đã khóa']]) { const card = node('div', title, 'metric'); card.append(node('strong', Number(data[key]).toLocaleString('vi-VN'))); $('summary').append(card); }
    $('workspace').hidden = false; await load();
    const saved = sessionStorage.getItem(storageKey);
    if (saved) {
      const retry = node('button', 'Xem thao tác chưa xác nhận kết quả');
      retry.onclick = () => {
        const operation = JSON.parse(saved);
        pending = { route: operation.route, title: operation.title, body: operation.body };
        $('action-title').textContent = 'Kiểm tra và gửi lại';
        $('action-target').textContent = operation.title || 'Thao tác đã lưu';
        $('effect').textContent = 'Gửi lại cùng nội dung sẽ không ghi thêm lần nữa.';
        $('action-fields').replaceChildren();
        getActionFields = () => operation.body;
        $('reason').value = operation.body.reason;
        $('reason').readOnly = true;
        $('action-error').textContent = ''; $('confirm').showModal();
      };
      $('message').append(retry);
    }
  } catch (error) { $('workspace').hidden = true; $('summary').replaceChildren(); $('message').replaceChildren(node('span', error.message + ' ')); const link = node('a', 'Mở Slink'); link.href = '/'; $('message').append(link); }
}
document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => { tab = button.dataset.tab; offset = 0; document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', String(b === button))); $('search-form').hidden = !['stores','users','events','referrals','subscription-checkouts','privacy-requests'].includes(tab); $('event-date').hidden = tab !== 'events'; $('store-filter-label').hidden = tab !== 'stores'; load(); });
$('store-filter').onchange = () => { offset = 0; load(); };
$('search-form').onsubmit = e => { e.preventDefault(); search = $('search').value.trim(); offset = 0; load(); };
$('prev').onclick = () => { offset = Math.max(0, offset - 50); load(); }; $('next').onclick = () => { offset += 50; load(); };
$('export-form').onsubmit = event => {
  event.preventDefault();
  const params = new URLSearchParams({ from: $('export-from').value, to: $('export-to').value });
  window.location.assign('/api/platform/payments.csv?' + params);
};
$('reload').onclick = start; $('cancel').onclick = () => $('confirm').close();
$('confirm').onclose = () => { if (sessionStorage.getItem(storageKey)) start(); };
$('confirm').oncancel = event => { if ($('submit').disabled) event.preventDefault(); };
$('action-form').onsubmit = async event => {
  event.preventDefault();
  if (!pending || $('submit').disabled) return;
  $('submit').disabled = true;
  $('cancel').disabled = true;
  const { route, title } = pending;
  let persisted = false;
  try {
    const body = { ...pending.body, ...getActionFields(), reason: $('reason').value.trim() };
    delete body.requestId;
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (saved) {
      const previous = { ...saved.body };
      delete previous.requestId;
      if (route !== saved.route || JSON.stringify(previous) !== JSON.stringify(body)) {
        throw new Error('Còn thao tác chưa rõ kết quả. Hãy đóng hộp thoại và mở lại thao tác đã lưu.');
      }
    }
    body.requestId = saved?.body.requestId || crypto.randomUUID();
    sessionStorage.setItem(storageKey, JSON.stringify({ route, title, body }));
    persisted = true;
    await api('/api/platform/' + route, body);
    sessionStorage.removeItem(storageKey);
    $('confirm').close();
    pending = null;
    await start();
  } catch (error) {
    if (persisted && [400,404,409,422].includes(error.status)) sessionStorage.removeItem(storageKey);
    $('action-error').textContent = error.message;
  } finally {
    $('submit').disabled = false;
    $('cancel').disabled = false;
  }
};
$('send-code').onclick = async () => {
  $('send-code').disabled = true;
  try { await api('/api/platform/session/request', {}); $('message').textContent = 'Mã đã gửi. Kiểm tra hộp thư của bạn.'; $('otp-code').focus(); }
  catch (error) { $('message').textContent = error.message; }
  finally { $('send-code').disabled = false; }
};
$('otp-form').onsubmit = async event => {
  event.preventDefault();
  try { await api('/api/platform/session/verify', { code: $('otp-code').value }); $('otp-code').value = ''; await start(); }
  catch (error) { $('message').textContent = error.message; }
};
function money(value) {
  return BigInt(value || 0).toLocaleString('vi-VN') + ' đ';
}
function field(parent, label, value, type = 'text', required = false, max = null) {
  const wrapper = node('label', label);
  const input = node(type === 'textarea' ? 'textarea' : 'input');
  input.required = required;
  if (type === 'textarea') input.rows = 6; else input.type = type;
  if (type === 'number') { if (label === 'Temperature') input.step = '0.01'; input.min = '0'; if (max != null) input.max = String(max); }
  if (type === 'checkbox') input.checked = Boolean(value);
  else if (type === 'datetime-local') input.value = value ? new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
  else input.value = value ?? '';
  wrapper.append(input); parent.append(wrapper);
  return () => {
    if (type === 'checkbox') return input.checked;
    if (type === 'number') return input.value === '' ? null : Number(input.value);
    if (type === 'datetime-local') return input.value ? new Date(input.value).toISOString() : null;
    return input.value.trim();
  };
}
function durationAction(title, item, action, label, max) {
  return actionButton(title,item,'stores/' + item.id + '/' + action,null,parent => {
    const read = field(parent,label,1,'number',true,max);
    return () => ({ duration: read() });
  });
}
function paymentAction(item) {
  return actionButton('Ghi nhận tiền gói',item,'stores/' + item.id + '/payment',null,parent => {
    const reference = field(parent,'Mã giao dịch ngân hàng','', 'text',true);
    const amount = field(parent,'Số tiền đã nhận (đ)','', 'number',true,1000000000);
    const label = node('label','Chu kỳ gói');
    const select = node('select');
    for (const months of [1,6,12]) { const option = node('option',months + ' tháng'); option.value = String(months); select.append(option); }
    label.append(select); parent.append(label);
    return () => ({ reference: reference(), amountVnd: String(amount()), duration: Number(select.value) });
  });
}
function privacyAction(item,label,status) {
  return actionButton(label,item,'privacy-requests/' + item.id + '/review',status,parent => {
    const reply = field(parent,'Phản hồi cho người gửi','', 'textarea',['awaiting-user','declined','fulfilled'].includes(status));
    if (status==='fulfilled') parent.append(node('p','Chỉ đánh dấu sau khi công việc đã thực hiện và có hồ sơ đối chiếu.'));
    const proof = status==='fulfilled' ? field(parent,'Mã hồ sơ đối chiếu','', 'text',true) : () => undefined;
    return () => ({ revision:item.revision,reply:reply(),evidenceRef:proof() });
  });
}
function refundAction(item, checkout) {
  const route = checkout ? 'subscription-checkouts/refund' : 'payments/' + item.id + '/refund';
  return actionButton('Ghi khoản đã hoàn', { ...item, name:item.store_name }, route, null, parent => {
    parent.append(node('p','Chỉ ghi sau khi đã chuyển trả tiền và kiểm tra sao kê. Slink không thực hiện chuyển tiền.'));
    const reference = field(parent,'Mã giao dịch hoàn ngân hàng','', 'text',true);
    const amount = field(parent,'Số tiền đã hoàn (đ)',item.refundable_vnd,'number',true,Number(item.refundable_vnd));
    const revoke = item.may_revoke && !checkout
      ? field(parent,'Khôi phục hạn gói trước lần thu này khi hoàn đủ',false,'checkbox')
      : () => false;
    return () => ({ reference:reference(),amountVnd:String(amount()),revokeEntitlement:revoke(),
      ...(checkout ? {orderCode:item.order_code} : {}) });
  });
}
const configLabels = {
  identity:'Thông tin pháp lý và liên hệ',terms:'Điều khoản sử dụng',privacy:'Bảo vệ thông tin cá nhân',
  'payment-policy':'Thanh toán, gia hạn và hoàn tiền','service-policy':'Cung cấp dịch vụ',
  banner:'Thông báo toàn hệ thống',maintenance:'Chế độ bảo trì', pricing:'Giá gói và hạn mức',
  referral:'Chương trình giới thiệu',flags:'Bật/tắt tính năng','ai-order':'Đọc tin nhắn đặt hàng','ai-invoice':'Đọc ảnh phiếu nhập','ai-voice':'Lên đơn từ lời nói',
};
const schemas = {
  identity: [['legalName','Tên pháp lý'],['registrationNumber','Mã đăng ký / mã số thuế'],['issuedOn','Ngày cấp','date'],
    ['issuedBy','Nơi cấp'],['address','Địa chỉ'],['phone','Hotline','tel'],['email','Email hỗ trợ','email'],
    ['fanpage','Đường dẫn Fanpage','url'],['zalo','Đường dẫn Zalo','url'],['ministryUrl','Trang xác thực Bộ Công Thương','url']],
  banner: [['enabled','Hiển thị','checkbox',false],['message','Nội dung','textarea'],['startsAt','Bắt đầu','datetime-local'],['endsAt','Kết thúc','datetime-local']],
  maintenance: [['enabled','Tạm dừng thao tác ghi dữ liệu cửa hàng','checkbox',false],['message','Thông báo','textarea']],
  flags: [['orderAi','Lên đơn từ lời nói','checkbox',true],['purchaseAi','Đọc ảnh phiếu nhập','checkbox',true],['channelAi','Đọc đơn online','checkbox',true]],
  referral: [['shops','Số cửa hàng cần giới thiệu','number',5],['percent','Giảm giá (%)','number',40],['months','Số tháng được giảm','number',3]],
  pricing: [['trialDays','Ngày dùng thử','number',14],['enforceAiQuota','Áp dụng hạn mức AI','checkbox',false],
    ['enforceAccountingExport','Chỉ cho xuất sổ kế toán theo mẫu khi dùng thử hoặc Pro','checkbox',false],
    ['trialAi','Lượt AI dùng thử','number',30],['proAi','Lượt AI Pro mỗi tháng','number',300],['freeAi','Lượt AI miễn phí mỗi tháng','number',0]],
};
const aiFields = [['enabled','Đang bật','checkbox',true],['prompt','Hướng dẫn bổ sung','textarea'],['model','Model chính'],['fallback','Model dự phòng'],['maxTokens','Số token đầu ra tối đa','number',2048],['temperature','Temperature','number'],['inputPerMillionVnd','Giá 1 triệu token đầu vào (đ)','number'],['outputPerMillionVnd','Giá 1 triệu token đầu ra (đ)','number']];
function configFields(parent, key, existing) {
  const schema = schemas[key] || (key.startsWith('ai-') ? aiFields : [['body','Nội dung công bố','textarea']]);
  const readers = schema.map(([name,label,type,fallback]) => [name,field(parent,label,existing[name] ?? fallback,type)]);
  if (['terms','privacy','payment-policy','service-policy'].includes(key)) {
    const useMarkdown = field(parent,'Định dạng Markdown',existing.format==='markdown','checkbox');
    readers.push(['format',() => useMarkdown() ? 'markdown' : 'text']);
    parent.append(node('p','Dùng # cho tiêu đề, - cho danh sách và **chữ** để in đậm. Liên kết dùng HTTPS.','muted'));
  }
  if (key === 'identity' && isSuper) {
    let logo = existing.ministryImage || '';
    const label = node('label','Biểu trưng Bộ Công Thương (PNG, tối đa 64 KB)');
    const file = node('input'); file.type = 'file'; file.accept = 'image/png';
    file.onchange = () => {
      file.setCustomValidity('');
      const selected = file.files[0];
      if (!selected) return;
      if (selected.size > 64 * 1024 || selected.type !== 'image/png') { file.setCustomValidity('Chọn một ảnh PNG tối đa 64 KB.'); file.reportValidity(); return; }
      file.setCustomValidity('Đang đọc ảnh.');
      const reader = new FileReader();
      reader.onload = () => { logo = String(reader.result); file.setCustomValidity(''); };
      reader.onerror = () => file.setCustomValidity('Không đọc được ảnh.');
      reader.readAsDataURL(selected);
    };
    label.append(file); parent.append(label);
    const removeLogo = field(parent,'Gỡ biểu trưng hiện tại',false,'checkbox');
    readers.push(['ministryImage',() => removeLogo() ? '' : logo]);
  }
  const plans = [];
  if (key === 'pricing') {
    for (const months of [1,6,12]) {
      const previous = existing.plans?.find(plan => plan.months === months);
      parent.append(node('h3','Gói ' + months + ' tháng'));
      const price = field(parent,'Giá niêm yết (đ)',previous?.priceVnd ?? (months === 1 ? 99000 : null),'number',true,1000000000);
      const promo = field(parent,'Giá khuyến mãi (đ)',previous?.promoVnd,'number',false,1000000000);
      const description = field(parent,'Quyền lợi hiển thị',previous?.description);
      plans.push(() => ({ months, priceVnd: price(), promoVnd: promo(), description: description() }));
    }
  }
  return () => ({ ...Object.fromEntries(readers.map(([name,read]) => [name,read()])), ...(plans.length ? { plans: plans.map(read => read()) } : {}) });
}
function renderSettings(data) {
  for (const [key,title] of Object.entries(configLabels)) {
    if (!isSuper && ['flags','maintenance','ai-order','ai-invoice','ai-voice'].includes(key)) continue;
    const current = data[key], row = node('article',null,'row'), identity = node('div',null,'identity');
    identity.append(node('strong',title),node('p',current ? 'Phiên bản ' + current.revision : 'Chưa cấu hình','muted'));
    if (!isSuper && current) {
      const details = node('details'); details.append(node('summary','Xem cấu hình'));
      const fields = node('div'); configFields(fields,key,current.value); fields.querySelectorAll('input, textarea').forEach(input => input.disabled = true);
      details.append(fields); identity.append(details);
    }
    row.append(identity);
    if (isSuper) row.append(actionButton('Chỉnh sửa', { name: title }, 'settings', null, parent => {
      const read = configFields(parent, key, current?.value || {});
      return () => ({ key, revision: current?.revision || 0, value: read() });
    }));
    $('list').append(row);
  }
}
function renderTraction(data) {
  const ratio = ({ eligible, returned } = {}) => eligible ? (returned * 100 / eligible).toLocaleString('vi-VN',{ maximumFractionDigits:1 }) + '%' : 'Chưa đủ dữ liệu';
  const metrics = [
    ['Đăng ký 24 giờ / 7 ngày / 30 ngày',[data.signupsDay,data.signupsWeek,data.signupsMonth].join(' / ')],
    ['Cửa hàng có đơn trong 24 giờ / 7 ngày',data.dau + ' / ' + data.wau],
    ['Có đơn vào ngày thứ 7',ratio(data.retention7)],['Có đơn vào ngày thứ 30',ratio(data.retention30)],
    ['Tỷ lệ chuyển từ thử sang trả phí',(() => { const c = data.trialConversion; return c?.eligible ? ratio({eligible:c.eligible,returned:c.converted}) : 'Chưa đủ dữ liệu'; })()],
    ['Cửa hàng đã trả tiền gói',data.payingStores],['Tiền gói sau hoàn',money(data.revenueVnd)],
    ['Tiền gói quy đổi tháng đang hiệu lực',money(data.monthlyEquivalentVnd)],['Đơn hàng đã ghi',data.orders],
  ];
  for (const [label,value] of metrics) { const row = node('article',null,'row'); row.append(node('span',label,'identity'),node('strong',value)); $('list').append(row); }
}

start();
