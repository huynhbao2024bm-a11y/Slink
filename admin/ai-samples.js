'use strict';

const $ = id => document.getElementById(id);
const storeId = new URLSearchParams(location.search).get('store');
const endpoint = '/api/ai-samples/' + encodeURIComponent(storeId || '');
const consentVersion = 'slink-ai-sample-v1';
const tasks = { 'ai-order': 'Tin nhắn', 'ai-invoice': 'Phiếu nhập', 'ai-voice': 'Lời nói' };
const states = { pending: 'Chờ duyệt', approved: 'Đã duyệt', withdrawn: 'Đã rút', rejected: 'Đã loại' };
let offset = 0, imageBase64 = '', imageRequest = 0, storageKey = '', restored = false;

function csrf() {
  return decodeURIComponent(document.cookie.split('; ').find(value => value.startsWith('slink_csrf='))?.slice(11) || '');
}

async function api(url, body) {
  const options = { credentials: 'same-origin', cache: 'no-store' };
  if (body) Object.assign(options, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify(body) });
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'Hãy thử lại.');
  return data;
}

function notice(message) { $('sample-message').textContent = message; }

function addRow(item = {}) {
  const row = document.createElement('div');
  row.className = 'sample-row';
  for (const [name, title, mode, max, required] of [
    ['name', 'Mặt hàng', 'text', 130, true], ['quantity', 'Số lượng', 'decimal', 11, true], ['unit', 'Đơn vị', 'text', 30, false],
    ['unitPriceVnd', 'Đơn giá (đ)', 'numeric', 18, false], ['lineTotalVnd', 'Thành tiền (đ)', 'numeric', 18, false],
  ]) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.name = name;
    input.required = required;
    input.maxLength = max;
    input.inputMode = mode;
    input.value = item[name] ?? (name === 'quantity' ? '1' : '');
    label.append(title, input);
    row.append(label);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Bỏ dòng';
  remove.onclick = () => {
    if ($('sample-rows').children.length > 1) row.remove();
    else notice('Mẫu cần ít nhất một mặt hàng.');
  };
  row.append(remove);
  $('sample-rows').append(row);
}

function showImage(encoded) {
  imageBase64 = encoded;
  if (encoded) $('sample-image').src = 'data:image/jpeg;base64,' + encoded;
  else $('sample-image').removeAttribute('src');
  $('sample-preview').hidden = !encoded;
}

function taskChanged() {
  $('sample-photo-fields').hidden = $('sample-task').value !== 'ai-invoice';
  if ($('sample-photo-fields').hidden) clearPhoto();
}

function clearPhoto() {
  ++imageRequest;
  $('sample-photo').value = '';
  $('sample-photo').setCustomValidity('');
  showImage('');
  if ($('sample-message').textContent.startsWith('Chọn ảnh')) notice('');
}

function savedSample() {
  try { return JSON.parse(sessionStorage.getItem(storageKey)); }
  catch { return null; }
}

function restoreSample(data) {
  $('sample-task').value = data.task;
  taskChanged();
  $('sample-text').value = data.text;
  $('sample-total').value = data.totalVnd || '';
  $('sample-consent').checked = data.confirmed === true;
  $('sample-rows').replaceChildren();
  data.items.forEach(addRow);
  if (data.imageBase64) showImage(data.imageBase64);
}

async function reload(clearNotice = true) {
  const result = await api(endpoint + '?offset=' + offset);
  storageKey = 'slink-ai-sample:' + result.userId + ':' + storeId;
  if (!restored) {
    restored = true;
    const previous = savedSample();
    if (previous?.payload) restoreSample(previous.payload);
  }
  $('sample-store').textContent = result.storeName;
  $('sample-form').hidden = !result.accepting;
  if (clearNotice) notice(result.accepting ? '' : 'Slink đang tạm ngừng nhận mẫu mới.');
  $('sample-history').replaceChildren();
  for (const item of result.items) {
    const row = document.createElement('article');
    row.className = 'row';
    const summary = document.createElement('p');
    summary.textContent = `${tasks[item.task]} · ${states[item.state]} · ${new Date(item.created_at).toLocaleDateString('vi-VN')}`;
    row.append(summary);
    if (['pending', 'approved'].includes(item.state)) {
      const withdraw = document.createElement('button');
      withdraw.type = 'button';
      withdraw.textContent = 'Rút mẫu';
      withdraw.onclick = async () => {
        if (!window.confirm('Rút mẫu này khỏi kho Slink?')) return;
        withdraw.disabled = true;
        try { await api(`${endpoint}/${item.id}/withdraw`, {}); await reload(false); notice('Đã rút mẫu.'); }
        catch (error) { notice(error.message); withdraw.disabled = false; }
      };
      row.append(withdraw);
    }
    $('sample-history').append(row);
  }
  if (!result.items.length) $('sample-history').textContent = 'Chưa có mẫu.';
  $('sample-prev').disabled = offset === 0;
  $('sample-next').disabled = !result.hasMore;
}

$('sample-photo').onchange = async () => {
  const field = $('sample-photo');
  const file = field.files[0];
  const current = ++imageRequest;
  showImage('');
  field.setCustomValidity('');
  if (!file) return;
  field.setCustomValidity('Đang đọc ảnh.');
  let source;
  try {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 25 * 1024 * 1024) throw new Error();
    source = await createImageBitmap(file);
    if (current !== imageRequest) return;
    const scale = Math.min(1, 1400 / Math.max(source.width, source.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL('image/jpeg', 0.76).split(',')[1];
    if (!encoded || encoded.length > 400000) throw new Error();
    showImage(encoded);
    field.setCustomValidity('');
    if ($('sample-message').textContent.startsWith('Chọn ảnh')) notice('');
    $('sample-consent').checked = false;
  } catch {
    if (current === imageRequest) {
      field.value = '';
      showImage('');
      field.setCustomValidity('Chọn ảnh JPEG, PNG hoặc WebP rõ hơn hoặc nhỏ hơn.');
      field.reportValidity();
      notice('Chọn ảnh JPEG, PNG hoặc WebP rõ hơn hoặc nhỏ hơn.');
      field.setCustomValidity('');
    }
  } finally { source?.close(); }
};

$('sample-form').onsubmit = async (event) => {
  event.preventDefault();
  const fields = $('sample-fields');
  const money = value => value.trim().replace(/[.\s]/g, '') || null;
  const items = Array.from($('sample-rows').children, row => {
    const read = key => row.querySelector(`[name="${key}"]`).value.trim();
    return { name: read('name'), quantity: read('quantity').replace(',', '.'), unit: read('unit'),
      unitPriceVnd: money(read('unitPriceVnd')), lineTotalVnd: money(read('lineTotalVnd')) };
  });
  const data = { task: $('sample-task').value, text: $('sample-text').value, confirmed: $('sample-consent').checked,
    consentVersion, items, totalVnd: money($('sample-total').value), ...(imageBase64 ? { imageBase64 } : {}) };
  const existing = savedSample();
  const payload = { ...data, key: existing && JSON.stringify(data) === existing.signature ? existing.payload.key : crypto.randomUUID() };
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ signature: JSON.stringify(data), payload }));
    fields.disabled = true;
    notice('Đang gửi mẫu…');
    await api(endpoint, payload);
    sessionStorage.removeItem(storageKey);
    $('sample-form').reset();
    taskChanged();
    $('sample-rows').replaceChildren();
    addRow();
    offset = 0;
    notice('Đã gửi mẫu.');
    await reload(false);
  } catch (error) { notice(error.message); }
  finally { fields.disabled = false; }
};

$('sample-task').onchange = taskChanged;
$('sample-add').onclick = () => { if ($('sample-rows').children.length < 25) addRow(); };
$('sample-remove-photo').onclick = clearPhoto;
$('sample-prev').onclick = () => { offset = Math.max(0, offset - 50); reload().catch(error => notice(error.message)); };
$('sample-next').onclick = () => { offset += 50; reload().catch(error => notice(error.message)); };
addRow();
if (storeId) reload().catch(error => notice(error.message));
else notice('Mở mục này trong Cài đặt của cửa hàng.');
