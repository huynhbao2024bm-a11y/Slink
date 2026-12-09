'use strict';

const endpoint = '/api/privacy/requests';
const $ = id => document.getElementById(id);
const storeId = new URL(location.href).searchParams.get('store');
const kinds = {
  access:'Nhận dữ liệu cá nhân', 'erase-account':'Xóa dữ liệu tài khoản', 'erase-store':'Xóa dữ liệu cửa hàng',
};
const states = {
  received:'Đã tiếp nhận', reviewing:'Đang xem xét', 'awaiting-user':'Cần bạn bổ sung', approved:'Đã duyệt',
  fulfilled:'Đã xử lý', declined:'Không được duyệt', cancelled:'Đã rút',
};
let busy = false;
let pending = null;
let savedKey;

async function request(path, data) {
  const options = {cache:'no-store',credentials:'same-origin'};
  if (data) {
    const token = document.cookie.split('; ').find(part => part.startsWith('slink_csrf='))?.slice('slink_csrf='.length);
    Object.assign(options,{method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':decodeURIComponent(token || '')},body:JSON.stringify(data)});
  }
  const response = await fetch(path,options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error?.message || result.message || 'Chưa xử lý được yêu cầu.');
    error.status = response.status;
    throw error;
  }
  return result;
}
const node = (tag,text) => Object.assign(document.createElement(tag),{textContent:text || ''});
async function refresh() {
  const {items} = await request(endpoint);
  const rows = items.map(item => {
    const row = node('article');
    row.append(node('h2',kinds[item.kind] + (item.store_name ? ' · ' + item.store_name : '')),
      node('p',states[item.state] + ' · ' + new Date(item.updated_at).toLocaleString('vi-VN')));
    if (item.public_reply) row.append(node('p',item.public_reply));
    if (item.kind==='access' && ['approved','fulfilled'].includes(item.state)) {
      const download = node('a','Tải hồ sơ tài khoản');
      download.href=endpoint + '/' + item.id + '/profile.json';
      row.append(download);
    }
    if (['received','reviewing','awaiting-user'].includes(item.state)) {
      const cancel = node('button','Rút yêu cầu');
      cancel.onclick = () => update(item,'cancel');
      row.append(cancel);
    }
    if (item.state === 'awaiting-user') {
      const form = node('form');
      const label = node('label','Thông tin bổ sung');
      const input = node('textarea');
      input.maxLength=500;
      input.required=true;
      label.append(input);
      form.append(label,node('button','Gửi bổ sung'));
      form.onsubmit = event => { event.preventDefault(); update(item,'respond',input.value.trim()); };
      row.append(form);
    }
    return row;
  });
  $('privacy-list').replaceChildren(...(rows.length ? rows : [node('p','Chưa có yêu cầu.')]));
}
async function update(item,action,note) {
  if (busy || (action === 'cancel' && !window.confirm('Rút yêu cầu này?'))) return;
  busy=true;
  try { await request(endpoint + '/' + item.id + '/' + action,{revision:item.revision,note}); await refresh(); }
  catch (error) { $('privacy-message').textContent=error.message; }
  finally { busy=false; }
}
$('privacy-form').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const kind = $('privacy-kind').value;
  const note = $('privacy-note').value.trim();
  const shop = kind==='erase-store' ? storeId : null;
  try {
    if (!pending) pending = JSON.parse(sessionStorage.getItem(savedKey) || 'null');
    if (pending && (pending.kind!==kind || pending.note!==note || pending.storeId!==shop)) {
      $('privacy-message').textContent='Bạn còn một yêu cầu chưa có phản hồi. Vui lòng kiểm tra danh sách rồi tải lại trang.';
      return;
    }
    if (kind!=='access' && !pending && !window.confirm('Gửi yêu cầu xem xét xóa dữ liệu?')) return;
    pending ||= {kind,storeId:shop,note,key:crypto.randomUUID()};
    sessionStorage.setItem(savedKey,JSON.stringify(pending));
    busy=true;
    await request(endpoint,pending);
    pending=null;
    sessionStorage.removeItem(savedKey);
    $('privacy-note').value='';
    $('privacy-message').textContent='Đã gửi yêu cầu.';
    await refresh();
  } catch (error) {
    if ([400,403,409].includes(error.status)) { pending=null; sessionStorage.removeItem(savedKey); }
    $('privacy-message').textContent=error.message;
  } finally { busy=false; }
};
(async () => {
  try {
    const me = await request('/api/auth/me');
    if (!me.user?.id) throw Object.assign(new Error('Vui lòng đăng nhập Slink để quản lý yêu cầu dữ liệu cá nhân.'), { status: 401 });
    savedKey = 'slink.privacy.pending.' + me.user.id + '.' + (storeId || 'account');
    await refresh();
    const owned = me.stores?.find(store => store.id===storeId && store.role==='owner');
    if (owned) $('privacy-kind').querySelector('[value="erase-store"]').hidden=false;
    pending = JSON.parse(sessionStorage.getItem(savedKey) || 'null');
    if (pending && (pending.kind!=='erase-store' || owned)) {
      $('privacy-kind').value=pending.kind;
      $('privacy-note').value=pending.note;
      $('privacy-message').textContent='Có yêu cầu chưa xác nhận kết quả. Bấm Gửi yêu cầu để kiểm tra lại cùng nội dung.';
    }
    $('privacy-form').hidden=false;
  } catch (error) {
    if (error.status === 401) {
      const msgEl = $('privacy-message');
      msgEl.replaceChildren(
        node('span', 'Vui lòng đăng nhập tài khoản Slink để gửi hoặc theo dõi yêu cầu dữ liệu cá nhân. '),
        Object.assign(node('a', 'Đăng nhập Slink →'), { href: '/', className: 'btn btn-primary btn-sm', style: 'margin-left:8px' })
      );
      $('privacy-list').hidden = true;
    } else {
      $('privacy-message').textContent = error.message;
    }
  }
})();
