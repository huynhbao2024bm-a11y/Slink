(function (S) {
  'use strict';
  const ROOM = { clean: 'Sạch', dirty: 'Cần dọn', out_of_service: 'Khóa kỹ thuật' };
  const STATUS = { reserved: 'Đã đặt', in_house: 'Đang ở', departed: 'Đã rời phòng', cancelled: 'Đã hủy', no_show: 'Không đến' };
  const TRANSITION = { in_house: 'Nhận phòng', departed: 'Ghi khách rời phòng', cancelled: 'Hủy đặt phòng', no_show: 'Khách không đến' };
  const CHANNELS = { direct: 'Trực tiếp', booking: 'Booking.com', agoda: 'Agoda', traveloka: 'Traveloka', airbnb: 'Airbnb', group: 'Đoàn', ota: 'OTA khác' };
  const VALID_TABS = new Set(['', 'reservations', 'housekeeping', 'audit']);
  const list = Object.entries;
  const e = v => S.fn.esc(String(v ?? ''));
  const money = new Intl.NumberFormat('vi-VN');
  const price = v => money.format(Number(v)) + ' ₫';
  let current = { store: '', stamp: 0 };
  function state() {
    const sessionKey = [S.state.store.id, S.state.store.role, S.state.authSession?.user?.id].join(':');
    if (current.key !== sessionKey) {
      current = {
        key: sessionKey,
        store: S.state.store.id,
        stamp: 0,
        roomFilter: 'all',
        roomView: 'grid',
        resFilter: 'all',
        selectedRoomId: '',
        guestsByRes: {},
        tickets: null,
        ratePlans: null,
      };
    }
    return current;
  }
  function path(suffix, store) { return '/api/stores/' + encodeURIComponent(store) + '/lodging' + suffix; }
  const plus = (x, n) => new Date(Date.parse(x + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const isSupervisor = () => ['owner', 'manager'].includes(S.state.store.role);
  const activeTab = () => (VALID_TABS.has(S.state.verticalSubtab) ? (S.state.verticalSubtab || '') : '');

  function findRoomStay(d, roomId) {
    if (!d || !roomId) return null;
    return d.reservations.find(b => b.room_id === roomId && b.status === 'in_house')
      || d.reservations.find(b => b.room_id === roomId && b.status === 'reserved' && b.arrival <= d.today)
      || d.reservations.find(b => b.room_id === roomId && b.status === 'reserved')
      || null;
  }

  async function syncSelectedRoom(s) {
    if (!s.data || !isSupervisor()) return;
    const stay = findRoomStay(s.data, s.selectedRoomId);
    if (!stay) return;
    const stayId = stay.id;
    try {
      const [g] = await Promise.all([
        S.fn.apiRequest(path('/reservations/' + encodeURIComponent(stayId) + '/guests', s.store)),
        ['in_house', 'reserved'].includes(stay.status) ? S.fn.openLodgingFolio?.(stayId) : Promise.resolve(),
      ]);
      if (state() !== s) return;
      s.guestsByRes[stayId] = g.guests || [];
      if (S.state.page === 'lodging') S.fn.render();
    } catch (_err) { /* Non-fatal background sync for room drawer */ }
  }

  S.fn.loadLodging = async function (from, to) {
    const s = state(), seq = ++s.stamp; s.loading = true; s.error = '';
    if (S.state.page === 'lodging') S.fn.render();
    try {
      const query = from && to ? '?' + new URLSearchParams({ from, to }) : '';
      const [house, stay] = await Promise.allSettled([
        S.fn.apiRequest(path('/housekeeping', s.store)),
        isSupervisor() ? S.fn.apiRequest(path(query, s.store)) : Promise.resolve(null),
      ]);
      if (state() === s && seq === s.stamp) {
        if (house.status === 'fulfilled') { s.houseData = house.value; s.houseError = ''; }
        else { s.houseData = null; s.houseError = house.reason.message; }
        if (stay.status === 'fulfilled') {
          s.data = stay.value;
          s.lastQuery = query;
          if (s.data?.rooms?.length) {
            const exists = s.data.rooms.some(r => r.id === s.selectedRoomId);
            if (!exists) {
              const occupied = s.data.reservations.find(b => b.status === 'in_house' && b.room_id);
              s.selectedRoomId = occupied?.room_id || s.data.rooms[0].id;
            }
          }
        } else {
          s.error = stay.reason.message;
        }
      }
    } catch (error) {
      if (state() === s && seq === s.stamp) s.error = error.message;
    } finally {
      if (state() === s && seq === s.stamp) {
        s.loading = false;
        if (S.state.page === 'lodging') S.fn.render();
        syncSelectedRoom(s);
      }
    }
  };

  const pricePreviewFields = () => `<input type='hidden' name='pricingSignature'><div data-lodging-price-preview></div>
    <button type='submit' value='price-preview' formnovalidate class='btn btn-secondary'>Xem giá từng đêm</button>`;

  function scheduleRateLabel(b) {
    if (b.stay_mode === 'hourly') return (b.planned_hours || 2) + ' giờ';
    const rates = Object.values(b.nightly_prices || {}).map(BigInt);
    if (!rates.length) return price(b.nightly_vnd) + '/đêm';
    const min = rates.reduce((a, x) => x < a ? x : a), max = rates.reduce((a, x) => x > a ? x : a);
    return min === max ? price(min) + '/đêm' : price(min) + '–' + price(max) + '/đêm · tổng ' + price(rates.reduce((a, x) => a + x, 0n));
  }

  function rateAdmin(d) {
    if (S.state.store.role !== 'owner' || !d.rooms.length) return '';
    return `<section class='panel slink-action-drawer'><details><summary>Biểu giá phòng theo ngày</summary>
      <form data-lodging='rate-calendar' class='lodging-form' data-record='' style='margin-top:8px'>
      <label>Phòng<select name='roomId' required>${d.rooms.map(r => `<option value='${e(r.id)}'>${e(r.room_code)} · ${e(price(r.nightly_vnd))}</option>`).join('')}</select></label>
      <label>Từ ngày<input type='date' name='from' min='${e(d.today)}' required value='${e(d.today)}'></label>
      <label>Đến trước ngày<input type='date' name='to' required value='${e(plus(d.today, 1))}'></label>
      <label>Áp vào<select name='days'><option value='all'>Mọi ngày</option><option value='weekend'>Cuối tuần</option><option value='weekday'>Ngày thường</option></select></label>
      <label>Giá/đêm (₫)<input type='number' name='amountVnd' min='0' max='999999999999' step='1' required></label>
      <button type='submit' value='calendar-preview' formnovalidate class='btn btn-secondary'>Xem biểu giá đang áp dụng</button>
      <button type='submit' value='set' class='btn btn-primary'>Lưu giá theo ngày</button>
      <button type='submit' value='clear' formnovalidate class='btn btn-secondary'>Gỡ giá theo ngày</button>
      <div data-lodging-price-preview></div>
      </form></details></section>`;
  }

  function hourlyRateAdmin(d, selectedRoomId) {
    if (S.state.store.role !== 'owner' || !d.rooms.length) return '';
    const r = d.rooms.find(x => x.id === selectedRoomId) || d.rooms[0];
    return `<section class='panel slink-action-drawer'><details><summary>Giá phòng theo giờ</summary>
      <form data-lodging='hourly-rates' class='lodging-form' data-record='${e(r.id)}' style='margin-top:8px'>
        <label>Phòng<select name='roomId' required>${d.rooms.map(x => `<option value='${e(x.id)}'${x.id === r.id ? ' selected' : ''}>${e(x.room_code)}</option>`).join('')}</select></label>
        <label>Giờ khung đầu<input type='number' name='hourlyBaseHours' min='1' max='12' step='1' value='${e(r.hourly_base_hours || 2)}' required></label>
        <label>Giá khung đầu (₫)<input type='number' name='hourlyBaseVnd' min='0' max='999999999999' step='1' value='${e(r.hourly_base_vnd || 0)}' required></label>
        <label>Giá mỗi giờ thêm (₫)<input type='number' name='hourlyExtraVnd' min='0' max='999999999999' step='1' value='${e(r.hourly_extra_vnd || 0)}' required></label>
        <button type='submit' class='btn btn-primary'>Lưu giá theo giờ</button>
      </form></details></section>`;
  }

  function previewValues(f, k, d) {
    const kind = { 'booking-edit': 'edit', 'booking-extend': 'extend' }[k] || 'booking';
    return k === 'rate-calendar' ? { kind, roomId: d.roomId, arrival: d.from, departure: d.to } :
      {
        kind, roomId: d.roomId, arrival: d.arrival, departure: d.departure,
        ...(kind === 'booking' ? {} : { reservationId: f.dataset.record, version: d.version })
      };
  }

  function paintRates(f, result) {
    const label = { locked: 'Đã giữ', base: 'Mặc định', override: 'Theo ngày' };
    f.querySelector('[data-lodging-price-preview]').innerHTML =
      `<details open><summary class='tabular'>${e(result.roomCode)} · ${e(result.rows.length)} đêm · tổng ${e(price(result.totalVnd))}</summary>
      <ul>${result.rows.map(x => `<li class='tabular'>${e(x.day)} · ${e(price(x.amountVnd))} · ${e(label[x.source])}</li>`).join('')}</ul></details>`;
  }

  document.addEventListener('change', ev => {
    const field = ev.target, f = field?.closest?.('form[data-lodging]');
    if (!f || !['roomId', 'arrival', 'departure', 'from', 'to'].includes(field.name)) return;
    const sig = f.elements.pricingSignature; if (sig) sig.value = '';
    const display = f.querySelector('[data-lodging-price-preview]'); if (display) display.textContent = '';
  });

  function stateForm(b, next, primary = false) {
    const reason = ['cancelled', 'no_show'].includes(next) ? "<label>Lý do<input name='reason' required maxlength='240'></label>" : '';
    return `<form data-lodging='reservation-status' data-record='${e(b.id)}' class='lodging-form'>
      <input type='hidden' name='status' value='${e(next)}'><input type='hidden' name='version' value='${e(b.version)}'>${reason}
      <button class='btn ${primary ? 'btn-primary' : 'btn-secondary'}' type='submit'>${e(TRANSITION[next])}</button></form>`;
  }

  function editForm(b, rooms, today) {
    return `<details><summary>Sửa đặt phòng</summary><form data-lodging='booking-edit' class='lodging-form' data-record='${e(b.id)}' style='margin-top:6px'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Phòng<select name='roomId' required>${rooms.map(r => `<option value='${e(r.id)}'${r.id === b.room_id ? ' selected' : ''}>${e(r.room_code)} · ${e(price(r.nightly_vnd))}/đêm</option>`).join('')}</select></label>
      <label>Tên khách<input name='guestName' required maxlength='120' value='${e(b.guest_name)}'></label>
      <label>Số khách<input name='guestCount' type='number' required min='1' max='50' value='${e(b.guest_count)}'></label>
      <label>Ngày đến<input name='arrival' type='date' required min='${e(today)}' value='${e(b.arrival)}'></label>
      <label>Ngày đi<input name='departure' type='date' required value='${e(b.departure)}'></label>
      ${pricePreviewFields()}<button type='submit' class='btn btn-secondary'>Lưu thay đổi đặt phòng</button></form></details>`;
  }

  function extendForm(b, today) {
    const earliest = plus(b.departure > today ? b.departure : today, 1);
    return `<details><summary>Gia hạn</summary><form data-lodging='booking-extend' class='lodging-form' data-record='${e(b.id)}' style='margin-top:6px'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Ngày trả mới<input name='departure' type='date' min='${e(earliest)}' value='${e(earliest)}' required></label>
      ${pricePreviewFields()}<button type='submit' class='btn btn-secondary'>Xác nhận gia hạn</button></form></details>`;
  }

  function moveForm(b, rooms) {
    if (!rooms.length) return `<details><summary>Đổi phòng</summary><span class='badge badge-neutral'>Không có phòng trống sạch</span></details>`;
    return `<details><summary>Đổi phòng</summary><form data-lodging='room-move' class='lodging-form' data-record='${e(b.id)}' style='margin-top:6px'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Phòng đích<select name='roomId' required><option value=''>Chọn phòng</option>
        ${rooms.map(r => `<option value='${e(r.id)}'>${e(r.room_code)} · ${e(r.room_type)} · ${e(r.capacity)} khách</option>`).join('')}</select></label>
      <label>Lý do<input name='reason' maxlength='240' required></label>
      <button type='submit' class='btn btn-secondary'>Xác nhận chuyển phòng</button></form></details>`;
  }

  const HK_STATES = { open: 'Chưa giao', assigned: 'Đã giao', awaiting_check: 'Chờ kiểm', verified: 'Đã kiểm' };
  const HK_SOURCE = { checkout: 'Trả phòng', move_out: 'Chuyển phòng', manual: 'Thủ công' };
  const hForm = (action, key, version, body) =>
    `<form data-housekeeping='${e(action)}' data-record='${e(key || '')}' class='lodging-form'>
      ${version ? `<input type='hidden' name='version' value='${e(version)}'>` : ''}${body}</form>`;
  const hButton = (text, main = false) => `<button type='submit' class='btn ${main ? 'btn-primary' : 'btn-secondary'}'>${e(text)}</button>`;
  function hkDay(value, tz) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
    return ['year', 'month', 'day'].map(k => parts.find(p => p.type === k).value).join('-');
  }

  function renderHousekeeping(s) {
    const h = s.houseData;
    const filters = s.houseFilters || {};
    const busy = s.loading ? 'Đang tải…' : 'Chưa tải được danh sách.';
    if (!h) {
      return `<section class='panel lodging-box'><h2>Công việc buồng phòng</h2><p role='status'>${e(s.houseError || busy)}</p>
        ${hForm('reload', '', null, hButton('Tải việc dọn buồng'))}</section>`;
    }
    const team = (h.team || []).map(x => [x.id, x.name]);
    const names = new Map(team);
    const options = currentVal => team.map(([id, name]) => `<option value='${e(id)}'${id === currentVal ? ' selected' : ''}>${e(name)}</option>`).join('');
    const visible = h.jobs.filter(x => (!filters.day || hkDay(x.created_at, h.timezone) === filters.day) &&
      (!filters.assignee || x.assignee_id === filters.assignee));
    const rows = visible.map(x => {
      const canFinish = x.state === 'assigned' && (h.supervisor || x.assignee_id === h.currentUserId);
      let actions = '';
      if (x.state !== 'verified' && x.condition !== 'dirty') {
        actions = `<span class='badge badge-neutral'>${e(ROOM[x.condition] || x.condition)}</span>`;
      } else {
        if (h.supervisor && ['open', 'assigned'].includes(x.state)) {
          actions += hForm('assign', x.id, x.version, `<label>Người dọn<select name='assigneeId' required><option value=''>Chọn nhân viên</option>${options(x.assignee_id)}</select></label>`
            + hButton(x.state === 'open' ? 'Giao việc' : 'Đổi người dọn'));
        }
        if (canFinish) actions += hForm('finish', x.id, x.version, "<label>Ghi chú<input name='note' maxlength='240'></label>" + hButton('Báo dọn xong', true));
        if (h.supervisor && x.state === 'awaiting_check') {
          actions += hForm('accept', x.id, x.version, "<label>Ghi chú kiểm<input name='note' maxlength='240'></label>" + hButton('Đạt, mở lại buồng', true));
          actions += `<details><summary>Yêu cầu dọn lại</summary>${hForm('reject', x.id, x.version,
            "<label>Lý do<input name='note' required maxlength='240'></label>" + hButton('Gửi dọn lại'))}</details>`;
        }
      }
      return `<article class='lodging-room' data-housekeeping-job='${e(x.id)}'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px'>
          <strong>${e(x.room_code)} · ${e(x.room_type)}</strong>
          <span class='badge ${x.state === 'verified' ? 'badge-success' : x.state === 'awaiting_check' ? 'badge-info' : 'badge-neutral'}'>${e(HK_STATES[x.state])}</span>
        </div>
        <div class='tabular'>${e(HK_SOURCE[x.source])} · ${e(hkDay(x.created_at, h.timezone))}</div>
        ${h.supervisor ? `<div>Người dọn: <strong>${e(names.get(x.assignee_id) || (x.assignee_id ? 'Đã nghỉ' : 'Chưa giao'))}</strong></div>` : ''}
        ${x.last_note ? `<div>${e(x.last_note)}</div>` : ''}${actions}</article>`;
    }).join('');
    return `<section class='panel lodging-box'>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
        <h2>Công việc buồng phòng</h2>
        ${hForm('reload', '', null, hButton('Làm mới'))}
      </div>
      ${s.houseError ? `<p role='status'>${e(s.houseError)}</p>` : ''}
      ${h.supervisor ? hForm('filter', '', null, `<label>Ngày<input name='day' type='date' value='${e(filters.day || '')}'></label>
        <label>Người dọn<select name='assignee'><option value=''>Tất cả</option>${options(filters.assignee)}</select></label>` + hButton('Lọc')) : ''}
      ${h.legacyDirty.map(x => hForm('queue', x.id, null, `<span>${e(x.room_code)} · Chờ dọn</span>` + hButton('Tạo việc dọn'))).join('')}
      <div class='lodging-rooms' style='margin-top:8px'>${rows || `<div class='empty-state'>Không có việc dọn.</div>`}</div></section>`;
  }

  document.addEventListener('submit', async ev => {
    const f = ev.target;
    if (!(f instanceof HTMLFormElement) || !f.dataset.housekeeping || S.state.page !== 'lodging') return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (f.dataset.pending) return;
    const s = state(), k = f.dataset.housekeeping, d = Object.fromEntries(new FormData(f)), rec = encodeURIComponent(f.dataset.record);
    if (k === 'filter') { s.houseFilters = d; S.fn.render(); return; }
    if (k === 'reload') return S.fn.loadLodging(s.data?.from, s.data?.to);
    f.dataset.pending = 'yes'; const button = f.querySelector('button[type=submit]'); button.disabled = true;
    try {
      const suffix = k === 'queue' ? '/housekeeping/rooms/' + rec + '/queue' : '/housekeeping/jobs/' + rec;
      await S.fn.apiRequest(path(suffix, s.store), { method: 'POST', body: k === 'queue' ? {} : { ...d, action: k } });
      if (state() !== s || S.state.page !== 'lodging') return;
      S.fn.toast('Đã cập nhật việc dọn', k === 'accept' ? 'Buồng đã mở lại.' : '', 'success');
      await S.fn.loadLodging(s.data?.from, s.data?.to);
    } catch (err) { if (state() === s && f.isConnected) note(f, err.message); }
    finally { delete f.dataset.pending; button.disabled = false; }
  }, true);

  document.addEventListener('click', ev => {
    if (S.state.page !== 'lodging') return;
    const tabBtn = ev.target?.closest?.('[data-lodging-tab]');
    if (tabBtn) {
      S.state.verticalSubtab = tabBtn.dataset.lodgingTab || '';
      S.fn.render();
      return;
    }
    const filterBtn = ev.target?.closest?.('[data-lodging-filter]');
    if (filterBtn) {
      state().roomFilter = filterBtn.dataset.lodgingFilter || 'all';
      S.fn.render();
      return;
    }
    const resFilterBtn = ev.target?.closest?.('[data-lodging-res-filter]');
    if (resFilterBtn) {
      state().resFilter = resFilterBtn.dataset.lodgingResFilter || 'all';
      S.fn.render();
      return;
    }
    const viewBtn = ev.target?.closest?.('[data-lodging-view]');
    if (viewBtn) {
      state().roomView = viewBtn.dataset.lodgingView || 'grid';
      S.fn.render();
      return;
    }
    const roomCard = ev.target?.closest?.('[data-lodging-select-room]');
    if (roomCard) {
      const s = state();
      s.selectedRoomId = roomCard.dataset.lodgingSelectRoom || '';
      S.fn.render();
      syncSelectedRoom(s);
    }
  });

  function renderSubtabBar(tab) {
    const tabs = [
      ['', 'Phòng'],
      ['reservations', 'Đặt phòng'],
      ['housekeeping', 'Buồng phòng'],
      ['audit', 'Chốt ngày'],
    ];
    return `<div class='inventory-subtabs slink-desktop-hide-dup-tabs' role='tablist' aria-label='Nghiệp vụ lưu trú'>
      ${tabs.map(([id, label]) => `<button type='button' role='tab' class='inventory-subtab ${tab === id ? 'active' : ''}' aria-selected='${tab === id ? 'true' : 'false'}' data-lodging-tab='${e(id)}'>${e(label)}</button>`).join('')}
    </div>`;
  }

  function bookingFormHtml(d, usable, preselectRoomId = '', showOta = false) {
    if (!usable.length) return `<div class='empty-state'>Chưa có phòng mở bán.</div>`;
    const types = [...new Set(usable.map(r => r.room_type))];
    const plans = state().ratePlans || [];
    return `<form data-lodging='booking' class='lodging-form'>
      <label>Phòng<select name='roomId'>
        ${usable.map(r => `<option value='${e(r.id)}'${r.id === preselectRoomId ? ' selected' : ''}>${e(r.room_code)} · ${e(r.room_type)} · ${e(price(r.nightly_vnd))}</option>`).join('')}
        ${preselectRoomId ? '' : "<option value=''>— Giữ theo loại phòng —</option>"}
      </select></label>
      ${preselectRoomId ? '' : `<label>Loại phòng<select name='roomType'>${types.map(t => `<option value='${e(t)}'>${e(t)}</option>`).join('')}</select></label>`}
      <label>Hình thức<select name='stayMode'><option value='nightly'>Theo đêm</option><option value='hourly'>Theo giờ</option></select></label>
      <label>Số giờ<input type='number' name='plannedHours' min='1' max='24' value='2'></label>
      <label>Tên khách<input name='guestName' required maxlength='120' autocomplete='off'></label>
      <label>Số khách<input name='guestCount' type='number' required min='1' max='50' value='1'></label>
      <label>Ngày đến<input type='date' name='arrival' value='${e(d.today)}' min='${e(d.today)}' required></label>
      <label>Ngày đi<input type='date' name='departure' value='${e(plus(d.today, 1))}' min='${e(d.today)}' required></label>
      ${showOta ? `<label>Nguồn<select name='channelSource'>${list(CHANNELS).map(([k, v]) => `<option value='${e(k)}'>${e(v)}</option>`).join('')}</select></label>
        <label>Hoa hồng OTA (bps)<input name='commissionBps' type='number' min='0' max='10000' value='0'></label>
        ${plans.length ? `<label>Gói giá<select name='ratePlanCode'><option value=''>Mặc định</option>${plans.map(p => `<option value='${e(p.code)}'>${e(p.code)} · ${e(p.name)}</option>`).join('')}</select></label>` : ''}
        <label>Người trả<input name='payerName' maxlength='120'></label>` : ''}
      <label>Mã đoàn<input name='groupCode' maxlength='40'></label>
      ${pricePreviewFields()}<button class='btn btn-primary' type='submit'>Lưu đặt phòng</button>
    </form>`;
  }

  function renderCalendarTable(d, occupied) {
    const dates = []; for (let day = d.from; day < d.to; day = plus(day, 1)) dates.push(day);
    const marks = new Map((d.roomNights || []).map(n => [n.room_id + '|' + n.night, n]));
    const cols = dates.map(n => `<th scope='col'><time datetime='${e(n)}'>${e(n.slice(8) + '/' + n.slice(5, 7))}</time></th>`).join('');
    const rows = d.rooms.map(r => `<tr><th scope='row'>${e(r.room_code)}</th>${dates.map(n => {
      const b = marks.get(r.id + '|' + n);
      const mark = n === d.today && occupied.has(r.id) ? 'Đang ở' : b ?
        (n < d.today && b.checked_in_day && b.checked_in_day <= n ? 'Đã ở' : b.status === 'in_house' ? 'Đang ở' : 'Đã đặt') :
        r.condition === 'out_of_service' ? 'Khóa' : n === d.today && r.condition === 'dirty' ? 'Cần dọn' : 'Trống';
      return `<td>${e(mark)}</td>`;
    }).join('')}</tr>`).join('');
    return `<section class='panel lodging-box'>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px'>
        <h2>Lịch phòng</h2>
        <form data-lodging='range' class='lodging-form'>
          <label>Từ<input type='date' name='from' required value='${e(d.from)}'></label>
          <label>Đến<input type='date' name='to' required value='${e(d.to)}'></label>
          <button class='btn btn-secondary' type='submit'>Xem lịch</button>
        </form>
      </div>
      ${rows ? `<div class='lodging-scroll'><table class='data-table'><thead><tr><th scope='col'>Phòng</th>${cols}</tr></thead><tbody>${rows}</tbody></table></div>` : `<div class='empty-state'>Chưa có phòng.</div>`}
    </section>`;
  }

  function renderRoomsSplit(s, d, usable, occupied) {
    const inspectedToday = new Set((s.houseData?.jobs || []).filter(j => j.state === 'verified').map(j => j.room_id));
    const counts = { all: d.rooms.length, in_house: 0, arriving: 0, departing: 0, vacant: 0, dirty: 0 };
    const enriched = d.rooms.map(r => {
      const stay = findRoomStay(d, r.id);
      const isInHouse = stay?.status === 'in_house';
      const isArriving = stay?.status === 'reserved' && stay.arrival === d.today;
      const isDeparting = isInHouse && stay.departure === d.today;
      const isDirty = r.condition === 'dirty';
      const isVacant = r.condition === 'clean' && !isInHouse && !isArriving;
      if (isInHouse) counts.in_house++;
      if (isArriving) counts.arriving++;
      if (isDeparting) counts.departing++;
      if (isVacant) counts.vacant++;
      if (isDirty) counts.dirty++;
      return { r, stay, isInHouse, isArriving, isDeparting, isVacant, isDirty };
    });
    const filterTabs = [
      ['all', `Tất cả (${counts.all})`],
      ['in_house', `Đang ở (${counts.in_house})`],
      ['arriving', `Đến hôm nay (${counts.arriving})`],
      ['departing', `Đi hôm nay (${counts.departing})`],
      ['vacant', `Trống (${counts.vacant})`],
      ['dirty', `Bẩn (${counts.dirty})`],
    ];
    const visibleRooms = enriched.filter(item => {
      if (s.roomFilter === 'in_house') return item.isInHouse;
      if (s.roomFilter === 'arriving') return item.isArriving;
      if (s.roomFilter === 'departing') return item.isDeparting;
      if (s.roomFilter === 'vacant') return item.isVacant;
      if (s.roomFilter === 'dirty') return item.isDirty;
      return true;
    });
    const selected = d.rooms.find(r => r.id === s.selectedRoomId) || d.rooms[0] || null;
    const stay = selected ? findRoomStay(d, selected.id) : null;
    const folioState = S.fn.getLodgingFolioState?.();
    const otherFolioOpen = folioState?.folio && (!stay || folioState.folio.stay?.id !== stay.id);

    const gridCards = visibleRooms.map(({ r, stay: st, isInHouse, isArriving, isDirty }) => {
      const isSelected = selected && r.id === selected.id;
      const condLabel = r.condition === 'out_of_service' ? 'Khóa' : r.condition === 'dirty' ? 'Bẩn' : inspectedToday.has(r.id) ? 'Đã kiểm' : 'Sạch';
      const condBadge = r.condition === 'out_of_service' ? 'badge-danger' : r.condition === 'dirty' ? 'badge-danger' : 'badge-success';
      const modeTag = st ? (st.stay_mode === 'hourly' ? 'Giờ' : 'Đêm') : 'Đêm';
      const stateCls = r.condition === 'out_of_service' ? 'is-locked'
        : isDirty ? 'is-dirty'
        : isInHouse ? 'is-inhouse'
        : isArriving || (st && st.status === 'reserved') ? 'is-arriving'
        : 'is-vacant';
      return `<button type='button' class='lodging-room ${stateCls}${isSelected ? ' is-selected' : ''}' data-lodging-select-room='${e(r.id)}' style='text-align:left;cursor:pointer'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;width:100%'>
          <strong class='tabular'>${e(r.room_code)}</strong>
          <span class='badge ${condBadge}'>${e(condLabel)}</span>
        </div>
        <div>${e(r.room_type)} · <span class='tabular'>${e(r.capacity)} khách</span></div>
        ${st ? `<div><strong>${e(st.guest_name)}</strong> · <span class='badge badge-info'>${e(STATUS[st.status])} · ${e(modeTag)}</span></div>
          <div class='tabular'>${e(st.arrival)} → ${e(st.departure)} · ${e(scheduleRateLabel(st))}</div>`
          : `<div class='tabular'>Trống · ${e(price(r.nightly_vnd))}/đêm</div>`}
      </button>`;
    }).join('');

    const toolbar = `<div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px'>
      <div style='display:flex;gap:6px;flex-wrap:wrap'>
        ${filterTabs.map(([id, label]) => `<button type='button' class='btn ${s.roomFilter === id ? 'btn-primary' : 'btn-secondary'}' data-lodging-filter='${e(id)}'>${e(label)}</button>`).join('')}
      </div>
      <div style='display:flex;gap:6px'>
        <button type='button' class='btn ${s.roomView === 'grid' ? 'btn-primary' : 'btn-secondary'}' data-lodging-view='grid'>Sơ đồ</button>
        <button type='button' class='btn ${s.roomView === 'calendar' ? 'btn-primary' : 'btn-secondary'}' data-lodging-view='calendar'>Lịch phòng</button>
      </div>
    </div>`;

    const leftPane = `<div class='slink-split-main' style='min-width:0'>
      ${s.roomView === 'calendar' ? renderCalendarTable(d, occupied) : `<section class='panel lodging-box'>
        ${visibleRooms.length ? `<div class='lodging-rooms'>${gridCards}</div>` : `<div class='empty-state'>Không có phòng khớp bộ lọc.</div>`}
      </section>`}
      <div class='slink-drawer-bar'>
        <section class='panel slink-action-drawer'><details${d.rooms.length ? '' : ' open'}><summary>+ Thêm phòng</summary>
          <form data-lodging='room' class='lodging-form' style='margin-top:8px'>
            <label>Mã phòng<input name='code' required maxlength='24' placeholder='101'></label>
            <label>Loại phòng<input name='type' required maxlength='80' placeholder='Đơn / VIP'></label>
            <label>Sức chứa<input name='capacity' type='number' required min='1' max='50' value='2'></label>
            <label>Giá/đêm (₫)<input name='nightlyVnd' type='number' required min='0' max='999999999999' step='1' placeholder='450000'></label>
            <button class='btn btn-primary' type='submit'>Thêm phòng</button>
          </form></details></section>
        ${rateAdmin(d)}
        ${hourlyRateAdmin(d, selected?.id)}
      </div>
    </div>`;

    let sideContent = `<div class='empty-state'>Chọn hoặc thêm phòng để thao tác.</div>`;
    if (selected) {
      const condForm = `<form data-lodging='condition' data-record='${e(selected.id)}' class='lodging-form'>
        <input type='hidden' name='version' value='${e(selected.version)}'>
        <select name='condition' aria-label='Tình trạng buồng' required>${list(ROOM).map(([k, v]) => `<option value='${e(k)}'${k === selected.condition ? ' selected' : ''}>${e(v)}</option>`).join('')}</select>
        <button type='submit' class='btn btn-secondary'>Lưu</button>
      </form>`;
      let stayHtml = '';
      if (stay) {
        const guests = s.guestsByRes[stay.id] || [];
        const dateOk = stay.stay_mode === 'hourly' ? (d.today >= stay.arrival && d.today <= stay.departure) : (d.today >= stay.arrival && d.today < stay.departure);
        const guestBlock = `<details style='margin-top:8px'><summary>Khách lưu trú (${e(guests.length)})</summary>
          ${guests.length ? `<ul style='margin:6px 0'>${guests.map(g => `<li><strong>${e(g.full_name)}</strong>${g.id_number ? ' · ' + e(g.id_number) : ''} · ${e(g.nationality || 'VN')}</li>`).join('')}</ul>` : ''}
          <form data-lodging='guest-add' data-record='${e(stay.id)}' class='lodging-form' style='margin-top:6px'>
            <input name='fullName' required maxlength='100' placeholder='Họ tên khách'>
            <input name='idNumber' maxlength='40' placeholder='CCCD / Hộ chiếu'>
            <input name='nationality' maxlength='40' value='VN' placeholder='Quốc tịch'>
            <input name='permanentAddress' maxlength='200' placeholder='Địa chỉ thường trú'>
            <button type='submit' class='btn btn-secondary'>Thêm khách</button>
          </form></details>`;
        const actionControls = [];
        if (stay.status === 'reserved') {
          if (dateOk && selected.condition === 'clean') actionControls.push(stateForm(stay, 'in_house', true));
          actionControls.push(editForm(stay, usable, d.today));
          actionControls.push(stateForm(stay, 'cancelled'));
          if (d.today > stay.arrival) actionControls.push(stateForm(stay, 'no_show'));
        } else if (stay.status === 'in_house') {
          if (stay.checked_in_day) {
            actionControls.push(extendForm(stay, d.today));
            if (stay.departure > d.today) {
              actionControls.push(moveForm(stay, d.rooms.filter(x => x.id !== stay.room_id && x.condition === 'clean' && x.capacity >= stay.guest_count && !occupied.has(x.id))));
            }
            actionControls.push(`<details><summary>Trả phòng ghi nợ</summary><form data-lodging='checkout-debt' data-record='${e(stay.id)}' class='lodging-form' style='margin-top:6px'>
              <input name='reason' required maxlength='240' value='Trả phòng ghi nợ công ty'>
              <button type='submit' class='btn btn-secondary'>Trả phòng ghi nợ</button></form></details>`);
          } else {
            actionControls.push(stateForm(stay, 'departed', true));
          }
        }
        const folioBlock = (folioState?.folio && folioState.folio.stay?.id === stay.id)
          ? S.fn.renderLodgingStayFolio(d, stay)
          : S.fn.lodgingFolioButton(stay);

        stayHtml = `<div style='border-top:1px solid var(--border);padding-top:10px;margin-top:10px'>
          <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap'>
            <strong>${e(stay.guest_name)} · <span class='tabular'>${e(stay.guest_count)}</span> khách</strong>
            <span class='badge badge-info'>${e(STATUS[stay.status])}</span>
          </div>
          <div class='tabular' style='margin:4px 0'>${e(stay.arrival)} → ${e(stay.departure)} · ${e(scheduleRateLabel(stay))}${stay.channel_source && stay.channel_source !== 'direct' ? ' · ' + e(CHANNELS[stay.channel_source] || stay.channel_source) : ''}</div>
          <div class='lodging-actions' style='margin-top:8px'>${actionControls.join('')}</div>
          ${guestBlock}
          <div style='margin-top:10px'>${folioBlock}</div>
        </div>`;
      } else {
        stayHtml = `<div style='border-top:1px solid var(--border);padding-top:10px;margin-top:10px'>
          ${selected.condition === 'out_of_service'
            ? `<span class='badge badge-danger'>Phòng đang khóa kỹ thuật</span>`
            : `<h3 style='margin-bottom:8px'>Nhận khách / Đặt phòng nhanh</h3>${bookingFormHtml(d, usable, selected.id, false)}`}
        </div>`;
      }
      sideContent = `<section class='panel lodging-box' style='margin-top:0'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
          <div>
            <h2 class='tabular'>Phòng ${e(selected.room_code)}</h2>
            <div class='tabular'>${e(selected.room_type)} · ${e(selected.capacity)} khách · ${e(price(selected.nightly_vnd))}/đêm</div>
          </div>
          ${condForm}
        </div>
        ${stayHtml}
      </section>${otherFolioOpen ? S.fn.renderLodgingStayFolio(d) : ''}`;
    }

    const rightPane = `<aside class='slink-split-side' style='min-width:0'>${sideContent}</aside>`;
    return toolbar + `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  }

  function renderReservationsSplit(s, d, usable, occupied) {
    const resCounts = { all: d.reservations.length, reserved: 0, in_house: 0, departed: 0, closed: 0 };
    d.reservations.forEach(b => {
      if (b.status === 'reserved') resCounts.reserved++;
      else if (b.status === 'in_house') resCounts.in_house++;
      else if (b.status === 'departed') resCounts.departed++;
      else resCounts.closed++;
    });
    const visible = d.reservations.filter(b => {
      if (s.resFilter === 'reserved') return b.status === 'reserved';
      if (s.resFilter === 'in_house') return b.status === 'in_house';
      if (s.resFilter === 'departed') return b.status === 'departed';
      if (s.resFilter === 'closed') return ['cancelled', 'no_show'].includes(b.status);
      return true;
    });
    const rows = visible.map(b => {
      const r = d.rooms.find(x => x.id === b.room_id);
      const controls = [];
      if (b.status === 'reserved') {
        if (!b.room_id) {
          const poolChoices = usable.filter(x => !b.requested_room_type || x.room_type === b.requested_room_type);
          if (poolChoices.length) controls.push(`<form data-lodging='assign-room' data-record='${e(b.id)}' class='lodging-form'><input type='hidden' name='version' value='${e(b.version)}'><select name='roomId' required>${poolChoices.map(x => `<option value='${e(x.id)}'>${e(x.room_code)} (${e(x.room_type)})</option>`).join('')}</select><button class='btn btn-primary' type='submit'>Gán phòng</button></form>`);
        } else {
          controls.push(editForm(b, usable, d.today));
          const dateOk = b.stay_mode === 'hourly' ? (d.today >= b.arrival && d.today <= b.departure) : (d.today >= b.arrival && d.today < b.departure);
          if (dateOk && r?.condition === 'clean') controls.push(stateForm(b, 'in_house'));
        }
        controls.push(stateForm(b, 'cancelled'));
        if (d.today > b.arrival) controls.push(stateForm(b, 'no_show'));
      }
      if (['reserved', 'in_house'].includes(b.status)) {
        controls.push(`<form data-lodging='deposit' data-record='${e(b.id)}' class='lodging-form'><input name='amountVnd' type='number' min='1' required placeholder='Cọc (₫)'><select name='method'><option value='cash'>Tiền mặt</option><option value='bank_transfer'>Chuyển khoản</option></select><button type='submit' class='btn btn-secondary'>Thu cọc</button></form>`);
        controls.push(`<form data-lodging='guest-add' data-record='${e(b.id)}' class='lodging-form'><input name='fullName' required maxlength='100' placeholder='Khách đi cùng'><input name='idNumber' maxlength='40' placeholder='CCCD/Hộ chiếu'><button type='submit' class='btn btn-secondary'>Thêm khách</button></form>`);
      }
      if (b.status === 'in_house') {
        if (b.checked_in_day) {
          controls.push(extendForm(b, d.today));
          if (b.departure > d.today) controls.push(moveForm(b, d.rooms.filter(x => x.id !== b.room_id && x.condition === 'clean' && x.capacity >= b.guest_count && !occupied.has(x.id))));
          controls.push(`<form data-lodging='checkout-debt' data-record='${e(b.id)}' class='lodging-form'><input name='reason' required maxlength='240' value='Trả phòng ghi nợ công ty'><button type='submit' class='btn btn-secondary'>Trả phòng ghi nợ</button></form>`);
        } else controls.push(stateForm(b, 'departed'));
      }
      return `<tr id="lodging-reservation-${e(b.id)}">
        <td class='tabular'>${e(r?.room_code || (b.requested_room_type ? `Loại: ${b.requested_room_type}` : '—'))}</td>
        <td><strong>${e(b.guest_name)}</strong> · <span class='tabular'>${e(b.guest_count)}</span> khách${b.group_code ? ' · Đoàn ' + e(b.group_code) : ''}${b.channel_source && b.channel_source !== 'direct' ? ' · ' + e(CHANNELS[b.channel_source] || b.channel_source) : ''}</td>
        <td class='tabular'>${e(b.arrival)} → ${e(b.departure)}${b.stay_mode === 'hourly' ? ` (${e(b.planned_hours)}h)` : ''}</td>
        <td class='tabular'>${e(scheduleRateLabel(b))}</td>
        <td>${e(STATUS[b.status])}${b.reason ? ' · ' + e(b.reason) : ''}</td>
        <td>${S.fn.lodgingFolioButton(b)}${controls.length ? `<details><summary>Thao tác</summary><div class='lodging-actions'>${controls.join('')}</div></details>` : ''}</td>
      </tr>`;
    }).join('');

    const filterBar = `<div style='display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px'>
      ${[
        ['all', `Tất cả (${resCounts.all})`],
        ['reserved', `Đã đặt (${resCounts.reserved})`],
        ['in_house', `Đang ở (${resCounts.in_house})`],
        ['departed', `Đã rời (${resCounts.departed})`],
        ['closed', `Hủy/No-show (${resCounts.closed})`],
      ].map(([id, label]) => `<button type='button' class='btn ${s.resFilter === id ? 'btn-primary' : 'btn-secondary'}' data-lodging-res-filter='${e(id)}'>${e(label)}</button>`).join('')}
    </div>`;

    const types = [...new Set(usable.map(r => r.room_type))];
    const groupAndPlans = `<section class='panel lodging-box'><details><summary>Đặt đoàn &amp; Gói giá (OTA)</summary>
      <form data-lodging='group-block' class='lodging-form' style='margin-top:8px'>
        <label>Mã đoàn<input name='groupCode' required maxlength='40' placeholder='DOAN-01'></label>
        <label>Trưởng đoàn<input name='guestName' required maxlength='120'></label>
        <label>Loại phòng<select name='roomType' required>${types.map(t => `<option value='${e(t)}'>${e(t)}</option>`).join('')}</select></label>
        <label>Số phòng<input name='roomCount' type='number' min='1' max='50' value='2' required></label>
        <label>Giá/đêm (₫)<input name='nightlyVnd' type='number' min='0' required value='0'></label>
        <label>Đến<input name='arrival' type='date' min='${e(d.today)}' value='${e(d.today)}' required></label>
        <label>Đi<input name='departure' type='date' min='${e(d.today)}' value='${e(plus(d.today, 1))}' required></label>
        <button type='submit' class='btn btn-secondary'>Giữ phòng đoàn</button>
      </form>
      <form data-lodging='rate-plan' class='lodging-form' style='margin-top:10px;border-top:1px solid var(--border);padding-top:10px'>
        <label>Mã gói<input name='code' required maxlength='40' placeholder='OTA-BB'></label>
        <label>Tên gói<input name='name' required maxlength='80' placeholder='Gồm ăn sáng'></label>
        <label>Loại phòng<select name='roomType' required>${types.map(t => `<option value='${e(t)}'>${e(t)}</option>`).join('')}</select></label>
        <label>Giá đêm (₫)<input name='nightlyVnd' type='number' min='0' required></label>
        <button type='submit' class='btn btn-secondary'>Lưu gói giá</button>
      </form>
    </details></section>`;

    const leftPane = `<div class='slink-split-main' style='min-width:0'>
      <section class='panel lodging-box' style='margin-top:0'>
        <h2>Khách và đặt chỗ</h2>
        ${filterBar}
        ${rows ? `<div class='lodging-scroll'><table class='data-table'><thead><tr><th>Phòng</th><th>Khách</th><th>Kỳ ở</th><th>Giá</th><th>Trạng thái</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class='empty-state'>Không có đặt phòng phù hợp.</div>`}
      </section>
      ${renderCalendarTable(d, occupied)}
    </div>`;

    const rightPane = `<aside class='slink-split-side' style='min-width:0'>
      ${S.fn.renderLodgingStayFolio(d)}
      <section class='panel lodging-box' style='margin-top:0'>
        <h2>Đặt phòng trực tiếp / OTA</h2>
        ${bookingFormHtml(d, usable, '', true)}
      </section>
      ${usable.length ? groupAndPlans : ''}
      ${rateAdmin(d)}
    </aside>`;

    return `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  }

  function renderHousekeepingSplit(s, d) {
    const team = (s.houseData?.team || []);
    const roomCards = d.rooms.map(r => {
      const condBadge = r.condition === 'out_of_service' ? 'badge-danger' : r.condition === 'dirty' ? 'badge-neutral' : 'badge-success';
      return `<div class='lodging-room'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px'>
          <strong class='tabular'>${e(r.room_code)} · ${e(r.room_type)}</strong>
          <span class='badge ${condBadge}'>${e(ROOM[r.condition])}</span>
        </div>
        <div class='tabular'>${e(r.capacity)} khách · ${e(price(r.nightly_vnd))}/đêm${r.assigned_housekeeper ? ' · Phụ trách: ' + e(r.assigned_housekeeper) : ''}</div>
        <form data-lodging='condition' data-record='${e(r.id)}' class='lodging-form'>
          <input type='hidden' name='version' value='${e(r.version)}'>
          <select name='condition' required>${list(ROOM).map(([k, v]) => `<option value='${e(k)}'${k === r.condition ? ' selected' : ''}>${e(v)}</option>`).join('')}</select>
          <button type='submit' class='btn btn-secondary'>Lưu tình trạng</button>
        </form>
        ${team.length ? `<form data-lodging='assign-housekeeper' data-record='${e(r.id)}' class='lodging-form'>
          <select name='housekeeper'><option value=''>Chưa gán</option>${team.map(t => `<option value='${e(t.name)}'${t.name === r.assigned_housekeeper ? ' selected' : ''}>${e(t.name)}</option>`).join('')}</select>
          <button type='submit' class='btn btn-secondary'>Gán buồng</button>
        </form>` : ''}
      </div>`;
    }).join('');

    const ticketRows = (s.tickets || []).map(t => `<li style='display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0'>
      <span><strong>${e(t.room_code || 'Chung')}</strong> · ${e(t.ticket_kind === 'lost_found' ? 'Thất lạc' : 'Bảo trì')}: ${e(t.title)} · <span class='badge badge-neutral'>${e(t.status)}</span></span>
      ${['open', 'in_progress'].includes(t.status) ? `<form data-lodging='ticket-resolve' data-record='${e(t.id)}' class='lodging-form'><button type='submit' class='btn btn-secondary'>Xong</button></form>` : ''}
    </li>`).join('');

    const leftPane = `<div class='slink-split-main' style='min-width:0'>
      <section class='panel lodging-box' style='margin-top:0'>
        <h2>Tình trạng buồng</h2>
        ${d.rooms.length ? `<div class='lodging-rooms'>${roomCards}</div>` : `<div class='empty-state'>Chưa có phòng.</div>`}
      </section>
    </div>`;

    const rightPane = `<aside class='slink-split-side' style='min-width:0'>
      ${renderHousekeeping(s)}
      <section class='panel lodging-box'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap'>
          <h2>Bảo trì &amp; Thất lạc</h2>
          <form data-lodging='tickets-load' class='lodging-form'><button class='btn btn-secondary' type='submit'>Tải phiếu</button></form>
        </div>
        <form data-lodging='ticket-create' class='lodging-form' style='margin-top:8px'>
          <label>Loại<select name='ticketKind'><option value='maintenance'>Bảo trì</option><option value='lost_found'>Thất lạc</option></select></label>
          <label>Tiêu đề<input name='title' required maxlength='120'></label>
          <label>Phòng<select name='roomId'><option value=''>Chung</option>${d.rooms.map(x => `<option value='${e(x.id)}'>${e(x.room_code)}</option>`).join('')}</select></label>
          <button class='btn btn-primary' type='submit'>Tạo phiếu</button>
        </form>
        ${ticketRows ? `<ul style='margin-top:8px'>${ticketRows}</ul>` : ''}
      </section>
    </aside>`;

    return `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  }

  function renderAuditSplit(s, d) {
    const kpiHtml = s.kpi ? `<div class='tabular' style='display:grid;gap:6px;margin-top:8px'>
      <div>Công suất: <strong>${e((s.kpi.occupancyBps / 100).toFixed(1))}%</strong> (${e(s.kpi.occupiedRooms)}/${e(s.kpi.roomsTotal)})</div>
      <div>ADR: <strong>${e(price(s.kpi.adrVnd))}</strong> · RevPAR: <strong>${e(price(s.kpi.revParVnd))}</strong> · Doanh thu ngày: <strong>${e(price(s.kpi.roomRevenueTodayVnd))}</strong></div>
      ${s.kpi.byChannel?.length ? `<div class='lodging-scroll'><table class='data-table'><thead><tr><th>Nguồn</th><th>Đơn</th><th>Doanh thu</th><th>Hoa hồng</th></tr></thead><tbody>${s.kpi.byChannel.map(c => `<tr><td>${e(CHANNELS[c.channel_source] || c.channel_source)}</td><td class='tabular'>${e(c.bookings)}</td><td class='tabular'>${e(price(c.gross_vnd))}</td><td class='tabular'>${e(price(c.commission_vnd))}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>` : '';

    const resHtml = s.residence ? (s.residence.length ? `<div class='lodging-scroll' style='margin-top:8px'><table class='data-table'><thead><tr><th>Phòng</th><th>Khách</th><th>CCCD</th><th>Quốc tịch</th></tr></thead><tbody>${s.residence.map(x => `<tr><td class='tabular'>${e(x.room_code || '—')}</td><td>${e(x.full_name || x.booking_guest)}</td><td class='tabular'>${e(x.id_number || '—')}</td><td>${e(x.nationality || 'VN')}</td></tr>`).join('')}</tbody></table></div>` : `<div class='empty-state'>Không có khách đang lưu trú.</div>`) : '';

    const leftPane = `<div class='slink-split-main' style='min-width:0'>${S.fn.renderLodgingAuditPanel(d)}</div>`;
    const rightPane = `<aside class='slink-split-side' style='min-width:0'>
      <section class='panel lodging-box' style='margin-top:0'>
        <h2>KPI &amp; Báo cáo lưu trú</h2>
        <div class='lodging-form' style='margin-top:8px'>
          <form data-lodging='kpi-load'><button class='btn btn-secondary' type='submit'>Xem KPI &amp; OTA</button></form>
          <form data-lodging='residence-load'><button class='btn btn-secondary' type='submit'>Xuất danh sách lưu trú</button></form>
          <form data-lodging='expire-holds'><button class='btn btn-secondary' type='submit'>Nhả giữ chỗ quá hạn</button></form>
        </div>
        ${kpiHtml}
        ${resHtml}
      </section>
      ${S.fn.renderLodgingStayFolio(d)}
    </aside>`;
    return `<div class='slink-split'>${leftPane}${rightPane}</div>`;
  }

  S.fn.renderLodging = function () {
    const s = state(), d = s.data;
    if (!isSupervisor()) return "<header class='page-heading'><h1>Việc dọn buồng</h1></header>" + renderHousekeeping(s);
    const tab = activeTab();
    const heading = `<header class='page-heading'><h1>Lưu trú</h1>${d ? `<span class='badge badge-neutral tabular'>${e(d.today)}</span>` : ''}</header>`;
    if (s.loading && !d) return heading + renderSubtabBar(tab) + "<section class='panel' role='status'>Đang tải lịch phòng…</section>";
    if (!d) {
      return heading + renderSubtabBar(tab) + `<section class='panel'><p role='status'>${e(s.error || 'Chưa tải lịch phòng.')}</p>
        <form data-lodging='reload'><button class='btn btn-primary'>Tải lịch phòng</button></form></section>`;
    }
    const usable = d.rooms.filter(r => r.condition !== 'out_of_service');
    const occupied = new Set(d.reservations.filter(b => b.status === 'in_house').map(b => b.room_id));
    let body = '';
    if (tab === 'reservations') body = renderReservationsSplit(s, d, usable, occupied);
    else if (tab === 'housekeeping') body = renderHousekeepingSplit(s, d);
    else if (tab === 'audit') body = renderAuditSplit(s, d);
    else body = renderRoomsSplit(s, d, usable, occupied);

    return heading + renderSubtabBar(tab) + `<p id='lodging-global-message' role='status'>${e(s.error)}</p>` + body;
  };

  function note(form, message) {
    let p = form.querySelector('[role=alert]');
    if (!p) { p = document.createElement('p'); p.setAttribute('role', 'alert'); form.append(p); }
    p.textContent = message;
  }

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.lodging || S.state.page !== 'lodging') return;
    event.preventDefault(); event.stopImmediatePropagation();
    const s = state(), data = Object.fromEntries(new FormData(form));
    if (form.dataset.pending === 'yes') return;
    const kind = form.dataset.lodging;
    if (kind === 'range' || kind === 'reload') return S.fn.loadLodging(data.from || s.data?.from, data.to || s.data?.to);
    const submitter = event.submitter, mode = submitter?.value;
    if (mode === 'price-preview' || mode === 'calendar-preview' || kind === 'rate-calendar') {
      form.dataset.pending = 'yes'; if (submitter) submitter.disabled = true;
      try {
        if (mode === 'price-preview' || mode === 'calendar-preview') {
          const body = previewValues(form, kind, data);
          const result = await S.fn.apiRequest(path('/rates/preview', s.store), { method: 'POST', body });
          if (state() !== s || !form.isConnected || JSON.stringify(body) !== JSON.stringify(previewValues(form, kind, Object.fromEntries(new FormData(form))))) return;
          const sig = form.elements.pricingSignature; if (sig) sig.value = result.signature;
          form.querySelector('[role=alert]')?.remove();
          paintRates(form, result);
        } else {
          if (mode !== 'set' && mode !== 'clear') return;
          if (mode === 'clear' && !window.confirm('Gỡ giá riêng trong khoảng đã chọn?')) return;
          const r = await S.fn.apiRequest(path('/rooms/' + encodeURIComponent(data.roomId) + '/rates', s.store), { method: 'PUT', body: { ...data, mode } });
          if (state() !== s || !form.isConnected) return;
          form.querySelector('[role=alert]')?.remove();
          form.querySelector('[data-lodging-price-preview]').textContent = 'Đã cập nhật ' + r.changed + ' đêm.';
          S.fn.toast('Đã cập nhật biểu giá', r.changed + ' đêm', 'success');
        }
      } catch (err) { if (state() === s && form.isConnected) note(form, err.message); }
      finally { delete form.dataset.pending; if (submitter) submitter.disabled = false; }
      return;
    }
    if (kind === 'hourly-rates') {
      form.dataset.pending = 'yes'; if (submitter) submitter.disabled = true;
      try {
        await S.fn.apiRequest(path('/rooms/' + encodeURIComponent(data.roomId) + '/hourly-rates', s.store), { method: 'PUT', body: data });
        if (state() !== s) return;
        S.fn.toast('Đã lưu giá theo giờ', '', 'success');
        await S.fn.loadLodging(s.data?.from, s.data?.to);
      } catch (err) { if (state() === s && form.isConnected) note(form, err.message); }
      finally { delete form.dataset.pending; if (submitter) submitter.disabled = false; }
      return;
    }
    if (kind === 'kpi-load') {
      try { s.kpi = await S.fn.apiRequest(path('/kpi', s.store)); S.fn.render(); } catch (err) { note(form, err.message); }
      return;
    }
    if (kind === 'residence-load') {
      try { const r = await S.fn.apiRequest(path('/residence-report', s.store)); s.residence = r.entries || []; S.fn.render(); } catch (err) { note(form, err.message); }
      return;
    }
    if (kind === 'tickets-load') {
      try { const r = await S.fn.apiRequest(path('/tickets', s.store)); s.tickets = r.tickets || []; S.fn.render(); } catch (err) { note(form, err.message); }
      return;
    }
    if (kind === 'ticket-resolve') {
      form.dataset.pending = 'yes';
      try {
        await S.fn.apiRequest(path('/tickets/' + encodeURIComponent(form.dataset.record), s.store), { method: 'PATCH', body: { status: 'resolved' } });
        const r = await S.fn.apiRequest(path('/tickets', s.store)); s.tickets = r.tickets || []; S.fn.render();
      } catch (err) { note(form, err.message); }
      finally { delete form.dataset.pending; }
      return;
    }
    const suffix = {
      room: '/rooms',
      condition: '/rooms/' + encodeURIComponent(form.dataset.record) + '/condition',
      'assign-housekeeper': '/rooms/' + encodeURIComponent(form.dataset.record) + '/assign-housekeeper',
      booking: '/reservations',
      'assign-room': '/reservations/' + encodeURIComponent(form.dataset.record) + '/assign-room',
      'booking-edit': '/reservations/' + encodeURIComponent(form.dataset.record) + '/edit',
      'booking-extend': '/reservations/' + encodeURIComponent(form.dataset.record) + '/extend',
      'room-move': '/reservations/' + encodeURIComponent(form.dataset.record) + '/move-room',
      'reservation-status': '/reservations/' + encodeURIComponent(form.dataset.record) + '/status',
      deposit: '/reservations/' + encodeURIComponent(form.dataset.record) + '/deposit',
      'guest-add': '/reservations/' + encodeURIComponent(form.dataset.record) + '/guests',
      'checkout-debt': '/reservations/' + encodeURIComponent(form.dataset.record) + '/checkout-debt',
      'expire-holds': '/reservations/expire-holds',
      'ticket-create': '/tickets',
      'group-block': '/group-blocks',
      'rate-plan': '/rate-plans',
    }[kind];
    if (!suffix) return;
    form.dataset.pending = 'yes'; const button = event.submitter || form.querySelector('button[type=submit]'); if (button) button.disabled = true;
    if (kind === 'booking' || kind === 'room-move') {
      const sig = JSON.stringify(data);
      if (form.dataset.lodgingPayload !== sig) { form.dataset.lodgingPayload = sig; form.dataset.lodgingSubmission = crypto.randomUUID(); }
      data.submissionId = form.dataset.lodgingSubmission;
    }
    try {
      const result = await S.fn.apiRequest(path(suffix, s.store), { method: 'POST', body: data });
      if (state() !== s || S.state.page !== 'lodging') return;
      S.fn.toast('Đã lưu', kind === 'booking' ? 'Đặt phòng đã được lưu.' : kind === 'room-move' ? ('Đã chuyển ' + result.move.fromRoomCode + ' → ' + result.move.toRoomCode + '.') : 'Đã cập nhật.', 'success');
      if (kind === 'ticket-create') {
        const r = await S.fn.apiRequest(path('/tickets', s.store));
        s.tickets = r.tickets || [];
      }
      if (kind === 'rate-plan') {
        const r = await S.fn.apiRequest(path('/rate-plans', s.store));
        s.ratePlans = r.ratePlans || [];
      }
      if (kind === 'room' && result.room?.id) s.selectedRoomId = result.room.id;
      if (kind === 'booking' && result.reservation?.room_id) s.selectedRoomId = result.reservation.room_id;
      if (kind === 'room-move') await S.fn.refreshLodgingFolioIfOpen?.(form.dataset.record);
      const newOutOfRange = ['booking', 'booking-edit'].includes(kind) && (data.arrival >= s.data.to || data.departure <= s.data.from);
      if (newOutOfRange) return await S.fn.loadLodging(data.arrival, plus(data.arrival, 14));
      await S.fn.loadLodging(s.data.from, s.data.to);
    } catch (error) { if (state() === s && form.isConnected) note(form, error.message); }
    finally { delete form.dataset.pending; if (button) button.disabled = false; }
  }, true);
})(window.Slink);
