(function (S) {
  'use strict';
  const ROOM = {clean:'Đã dọn',dirty:'Cần dọn',out_of_service:'Khóa kỹ thuật'};
  const STATUS = {reserved:'Đã đặt',in_house:'Đang ở',departed:'Đã rời phòng',cancelled:'Đã hủy',no_show:'Không đến'};
  const TRANSITION = {in_house:'Nhận phòng',departed:'Ghi khách rời phòng',cancelled:'Hủy đặt phòng',no_show:'Khách không đến'};
  const list = Object.entries;
  const e = (v) => S.fn.esc(String(v ?? ''));
  const money = new Intl.NumberFormat('vi-VN');
  const price = (v) => money.format(Number(v))+' ₫';
  let current = {store:'', stamp:0};
  function state() {
    const sessionKey=[S.state.store.id,S.state.store.role,S.state.authSession?.user?.id].join(':');
    if (current.key !== sessionKey) current = {key:sessionKey,store:S.state.store.id, stamp:0};
    return current;
  }
  function path(suffix,store) { return '/api/stores/'+encodeURIComponent(store)+'/lodging'+suffix; }
  const plus = (x,n) => new Date(Date.parse(x+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);

  const isSupervisor=()=>['owner','manager'].includes(S.state.store.role);
  S.fn.loadLodging = async function (from,to) {
    const s=state(), seq=++s.stamp; s.loading=true; s.error='';
    if (S.state.page === 'lodging') S.fn.render();
    try {
      const query=from&&to?'?'+new URLSearchParams({from,to}):'';
      const [house,stay]=await Promise.allSettled([
        S.fn.apiRequest(path('/housekeeping',s.store)),
        isSupervisor()?S.fn.apiRequest(path(query,s.store)):Promise.resolve(null),
      ]);
      if(state()===s && seq===s.stamp){
        if(house.status==='fulfilled'){s.houseData=house.value;s.houseError='';}
        else{s.houseData=null;s.houseError=house.reason.message;}
        if(stay.status==='fulfilled'){s.data=stay.value;s.lastQuery=query;}
        else{s.error=stay.reason.message;}
      }
    } catch(error) {
      if(state()===s && seq===s.stamp) s.error=error.message;
    } finally {
      if(state()===s && seq===s.stamp){s.loading=false;if(S.state.page==='lodging') S.fn.render();}
    }
  };
  const pricePreviewFields=()=>`<input type='hidden' name='pricingSignature'><div data-lodging-price-preview></div>
    <button type='submit' value='price-preview' formnovalidate class='btn btn-secondary'>Xem giá từng đêm</button>`;
  function scheduleRateLabel(b){
    const rates=Object.values(b.nightly_prices||{}).map(BigInt);
    if(!rates.length)return price(b.nightly_vnd)+'/đêm';
    const min=rates.reduce((a,x)=>x<a?x:a),max=rates.reduce((a,x)=>x>a?x:a);
    return min===max?price(min)+'/đêm':price(min)+'–'+price(max)+'/đêm · tổng '+price(rates.reduce((a,x)=>a+x,0n));
  }
  function rateAdmin(d){
    if(S.state.store.role!=='owner'||!d.rooms.length)return '';
    return `<section class='panel lodging-box'><details><summary>Biểu giá phòng theo ngày</summary>
      <p>Áp giá khác cho ngày thường, cuối tuần hoặc từng ngày lễ đã chọn. Không đổi giá của kỳ đã lưu.</p>
      <form data-lodging='rate-calendar' class='lodging-form' data-record=''>
      <label>Phòng<select name='roomId' required>${d.rooms.map(r=>`<option value='${e(r.id)}'>${e(r.room_code)} · mặc định ${e(price(r.nightly_vnd))}</option>`).join('')}</select></label>
      <label>Từ ngày<input type='date' name='from' min='${e(d.today)}' required value='${e(d.today)}'></label>
      <label>Đến trước ngày<input type='date' name='to' required value='${e(plus(d.today,1))}'></label>
      <label>Áp vào<select name='days'><option value='all'>Mọi ngày</option><option value='weekend'>Thứ Bảy và Chủ nhật</option><option value='weekday'>Thứ Hai đến Thứ Sáu</option></select></label>
      <label>Giá mỗi đêm (₫)<input type='number' name='amountVnd' min='0' max='999999999999' step='1' required></label>
      <button type='submit' value='calendar-preview' formnovalidate class='btn btn-secondary'>Xem biểu giá đang áp dụng</button>
      <button type='submit' value='set' class='btn btn-primary'>Lưu giá theo ngày</button>
      <button type='submit' value='clear' formnovalidate class='btn btn-secondary'>Gỡ giá theo ngày</button>
      <div data-lodging-price-preview></div>
      </form></details></section>`;
  }
  function previewValues(f,k,d){
    const kind={'booking-edit':'edit','booking-extend':'extend'}[k]||'booking';
    return k==='rate-calendar'?{kind,roomId:d.roomId,arrival:d.from,departure:d.to}:
      {kind,roomId:d.roomId,arrival:d.arrival,departure:d.departure,
        ...(kind==='booking'?{}:{reservationId:f.dataset.record,version:d.version})};
  }
  function paintRates(f,result){
    const label={locked:'Đã giữ',base:'Giá mặc định',override:'Giá theo ngày'};
    f.querySelector('[data-lodging-price-preview]').innerHTML=
      `<details open><summary>${e(result.roomCode)} · ${e(result.rows.length)} đêm · tổng ${e(price(result.totalVnd))}</summary>
      <ul>${result.rows.map(x=>`<li>${e(x.day)} · ${e(price(x.amountVnd))} · ${e(label[x.source])}</li>`).join('')}</ul></details>`;
  }
  document.addEventListener('change',ev=>{
    const field=ev.target,f=field?.closest?.('form[data-lodging]');
    if(!f||!['roomId','arrival','departure','from','to'].includes(field.name))return;
    const sig=f.elements.pricingSignature; if(sig)sig.value='';
    const display=f.querySelector('[data-lodging-price-preview]');if(display)display.textContent='';
  });
  function stateForm(b,next) {
    const reason = ['cancelled','no_show'].includes(next) ? "<label>Lý do<input name='reason' required maxlength='240'></label>" : '';
    return `<form data-lodging='reservation-status' data-record='${e(b.id)}'>
      <input type='hidden' name='status' value='${e(next)}'><input type='hidden' name='version' value='${e(b.version)}'>${reason}
      <button class='btn btn-secondary' type='submit'>${e(TRANSITION[next])}</button></form>`;
  }

  function editForm(b, rooms, today) {
    return `<details><summary>Sửa đặt phòng</summary><form data-lodging='booking-edit' class='lodging-form' data-record='${e(b.id)}'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Phòng<select name='roomId' required>${rooms.map(r=>`<option value='${e(r.id)}'${r.id===b.room_id?' selected':''}>${e(r.room_code)} · ${e(price(r.nightly_vnd))}/đêm</option>`).join('')}</select></label>
      <label>Tên khách<input name='guestName' required maxlength='120' value='${e(b.guest_name)}'></label>
      <label>Số khách<input name='guestCount' type='number' required min='1' max='50' value='${e(b.guest_count)}'></label>
      <label>Ngày đến<input name='arrival' type='date' required min='${e(today)}' value='${e(b.arrival)}'></label>
      <label>Ngày đi<input name='departure' type='date' required value='${e(b.departure)}'></label>
      ${pricePreviewFields()}<button type='submit' class='btn btn-secondary'>Lưu thay đổi đặt phòng</button></form></details>`;
  }
  function extendForm(b,today){
    const earliest=plus(b.departure>today?b.departure:today,1);
    return `<details><summary>Gia hạn kỳ ở</summary><form data-lodging='booking-extend' class='lodging-form' data-record='${e(b.id)}'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Ngày trả mới<input name='departure' type='date' min='${e(earliest)}' value='${e(earliest)}' required></label>
      ${pricePreviewFields()}<button type='submit' class='btn btn-secondary'>Xác nhận gia hạn</button></form></details>`;
  }
  function moveForm(b,rooms){
    if(!rooms.length)return '<p>Chưa có phòng đích đã dọn và đủ chỗ.</p>';
    return `<details><summary>Chuyển phòng đang ở</summary><form data-lodging='room-move' class='lodging-form' data-record='${e(b.id)}'>
      <input type='hidden' name='version' value='${e(b.version)}'>
      <label>Phòng đích<select name='roomId' required><option value=''>Chọn phòng</option>
        ${rooms.map(r=>`<option value='${e(r.id)}'>${e(r.room_code)} · ${e(r.room_type)} · ${e(r.capacity)} khách</option>`).join('')}</select></label>
      <label>Lý do chuyển phòng<input name='reason' maxlength='240' required></label>
      <p>Chỉ chuyển các đêm từ hôm nay. Giữ sổ và giá từng đêm đã chốt; phòng cũ chuyển sang cần dọn.</p>
      <button type='submit' class='btn btn-secondary'>Xác nhận chuyển phòng</button></form></details>`;
  }
  const HK_STATES={open:'Chưa giao',assigned:'Đã giao · cần dọn',awaiting_check:'Dọn xong · chờ kiểm',verified:'Đã kiểm · bàn giao'};
  const HK_SOURCE={checkout:'Khách trả phòng',move_out:'Khách chuyển phòng',manual:'Ghi nhận thủ công'};
  const hForm=(action,key,version,body)=>
    `<form data-housekeeping='${e(action)}' data-record='${e(key||'')}' class='lodging-form'>
      ${version?`<input type='hidden' name='version' value='${e(version)}'>`:''}${body}</form>`;
  const hButton=text=>`<button type='submit' class='btn btn-secondary'>${e(text)}</button>`;
  function hkDay(value,tz){
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
    return ['year','month','day'].map(k=>parts.find(p=>p.type===k).value).join('-');
  }
  function renderHousekeeping(s){
    const h=s.houseData;
    const filters=s.houseFilters||{};
    const busy=s.loading?'Đang tải…':'Chưa tải được danh sách.';
    if(!h)return `<section class='panel lodging-box'><h2>Công việc buồng phòng</h2><p role='status'>${e(s.houseError||busy)}</p>
      ${hForm('reload','',null,hButton('Tải việc dọn buồng'))}</section>`;
    const team=(h.team||[]).map(x=>[x.id,x.name]);
    const names=new Map(team);
    const options=current=>team.map(([id,name])=>`<option value='${e(id)}'${id===current?' selected':''}>${e(name)}</option>`).join('');
    const visible=h.jobs.filter(x=>(!filters.day||hkDay(x.created_at,h.timezone)===filters.day)&&
      (!filters.assignee||x.assignee_id===filters.assignee));
    const rows=visible.map(x=>{
      const canFinish=x.state==='assigned'&&(h.supervisor||x.assignee_id===h.currentUserId);
      let actions='';
      if(x.state!=='verified'&&x.condition!=='dirty')actions='<p>Buồng đang khóa kỹ thuật hoặc không còn cần dọn. Chưa thể xử lý việc.</p>';
      else{
        if(h.supervisor&&['open','assigned'].includes(x.state)){
          actions+=hForm('assign',x.id,x.version,`<label>Người dọn<select name='assigneeId' required><option value=''>Chọn nhân viên</option>${options(x.assignee_id)}</select></label>`
            +hButton(x.state==='open'?'Giao việc':'Đổi người dọn'));
        }
        if(canFinish)actions+=hForm('finish',x.id,x.version,"<label>Ghi chú dọn<input name='note' maxlength='240'></label>"+hButton('Báo dọn xong'));
        if(h.supervisor&&x.state==='awaiting_check'){
          actions+=hForm('accept',x.id,x.version,"<label>Ghi chú kiểm<input name='note' maxlength='240'></label>"+hButton('Đạt, mở lại buồng'));
          actions+=`<details><summary>Yêu cầu dọn lại</summary>${hForm('reject',x.id,x.version,
            "<label>Lý do dọn lại<input name='note' required maxlength='240'></label>"+hButton('Gửi dọn lại'))}</details>`;
        }
      }
      return `<article class='lodging-room' data-housekeeping-job='${e(x.id)}'><h3>${e(x.room_code)} · ${e(x.room_type)}</h3>
        <p><strong>${e(HK_STATES[x.state])}</strong> · ${e(HK_SOURCE[x.source])} · ${e(hkDay(x.created_at,h.timezone))}</p>
        ${h.supervisor?`<p>Người dọn: ${e(names.get(x.assignee_id)||(x.assignee_id?'Nhân viên không còn hoạt động':'Chưa giao'))}</p>`:''}
        ${x.last_note?`<p>${e(x.last_note)}</p>`:''}${actions}</article>`;
    }).join('');
    return `<section class='panel lodging-box'><h2>Công việc buồng phòng</h2>
      <p>Buồng chờ kiểm vẫn cần dọn trên lịch và chưa thể nhận khách. Chỉ mở lại sau khi quản lý xác nhận đạt.</p>
      <p role='status'>${e(s.houseError||'')}</p>
      ${hForm('reload','',null,hButton('Làm mới việc dọn buồng'))}
      ${h.supervisor?hForm('filter','',null,`<label>Ngày tạo việc<input name='day' type='date' value='${e(filters.day||'')}'></label>
        <label>Người dọn<select name='assignee'><option value=''>Tất cả</option>${options(filters.assignee)}</select></label>`+hButton('Lọc lịch dọn')):''}
      ${h.legacyDirty.map(x=>hForm('queue',x.id,null,`<span>${e(x.room_code)} · Buồng bẩn chưa có việc</span>`+hButton('Đưa vào danh sách dọn'))).join('')}
      <div class='lodging-rooms'>${rows||'<p>Không có việc dọn phù hợp.</p>'}</div></section>`;
  }
  document.addEventListener('submit',async ev=>{
    const f=ev.target;
    if(!(f instanceof HTMLFormElement)||!f.dataset.housekeeping||S.state.page!=='lodging')return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(f.dataset.pending)return;
    const s=state(),k=f.dataset.housekeeping,d=Object.fromEntries(new FormData(f)),rec=encodeURIComponent(f.dataset.record);
    if(k==='filter'){s.houseFilters=d;S.fn.render();return;}
    if(k==='reload')return S.fn.loadLodging(s.data?.from,s.data?.to);
    f.dataset.pending='yes';const button=f.querySelector('button[type=submit]');button.disabled=true;
    try{
      const suffix=k==='queue'?'/housekeeping/rooms/'+rec+'/queue':'/housekeeping/jobs/'+rec;
      await S.fn.apiRequest(path(suffix,s.store),{method:'POST',body:k==='queue'?{}:{...d,action:k}});
      if(state()!==s||S.state.page!=='lodging')return;
      S.fn.toast('Đã cập nhật việc dọn',k==='accept'?'Buồng đã được kiểm và mở lại.':'','success');
      await S.fn.loadLodging(s.data?.from,s.data?.to);
    }catch(err){if(state()===s&&f.isConnected)note(f,err.message);}
    finally{delete f.dataset.pending;button.disabled=false;}
  },true);
  S.fn.renderLodging = function () {
    const s=state(), d=s.data;
    if(!isSupervisor())return "<header class='page-heading'><h1>Việc dọn buồng</h1><p>Chỉ hiển thị việc đã giao cho bạn.</p></header>"+renderHousekeeping(s);
    const heading = "<header class='page-heading'><h1>Lưu trú</h1><p>Phòng, lịch đặt, trạng thái buồng và sổ phòng. Kỳ ở mới trả phòng sau khi tất toán.</p></header>";
    if(s.loading&&!d) return heading+"<section class='panel' role='status'>Đang tải lịch phòng…</section>";
    if(!d) return heading+`<section class='panel'><p role='status'>${e(s.error || 'Chưa tải lịch phòng.')}</p>
      <form data-lodging='reload'><button class='btn btn-primary'>Tải lịch phòng</button></form></section>`;
    const usable=d.rooms.filter(r=>r.condition!=='out_of_service');
    const occupied=new Set(d.reservations.filter(b=>b.status==='in_house').map(b=>b.room_id));
    const rows=d.reservations.map(b=>{
      const r=d.rooms.find(x=>x.id===b.room_id);
      const controls=[];
      if(b.status==='reserved') {
        if(!b.room_id){
          const poolChoices=usable.filter(x=>!b.requested_room_type||x.room_type===b.requested_room_type);
          if(poolChoices.length)controls.push(`<form data-lodging='assign-room' data-record='${e(b.id)}'><input type='hidden' name='version' value='${e(b.version)}'><select name='roomId' required>${poolChoices.map(x=>`<option value='${e(x.id)}'>${e(x.room_code)} (${e(x.room_type)})</option>`).join('')}</select><button class='btn btn-primary' type='submit'>Gán phòng</button></form>`);
        }else{
          controls.push(editForm(b,usable,d.today));
          const dateOk=b.stay_mode==='hourly'?(d.today>=b.arrival&&d.today<=b.departure):(d.today>=b.arrival&&d.today<b.departure);
          if(dateOk&&r?.condition==='clean') controls.push(stateForm(b,'in_house'));
        }
        controls.push(stateForm(b,'cancelled'));
        if(d.today>b.arrival) controls.push(stateForm(b,'no_show'));
      }
      if(['reserved','in_house'].includes(b.status)){
        controls.push(`<form data-lodging='deposit' data-record='${e(b.id)}' class='lodging-form'><input name='amountVnd' type='number' min='1' required placeholder='Cọc (₫)'><select name='method'><option value='cash'>Tiền mặt</option><option value='bank_transfer'>Chuyển khoản</option></select><button type='submit' class='btn btn-secondary'>Thu cọc</button></form>`);
        controls.push(`<form data-lodging='guest-add' data-record='${e(b.id)}' class='lodging-form'><input name='fullName' required maxlength='100' placeholder='Khách đi cùng'><input name='idNumber' maxlength='40' placeholder='CCCD/Hộ chiếu'><button type='submit' class='btn btn-secondary'>Thêm khách</button></form>`);
      }
      if(b.status==='in_house'){
        if(b.checked_in_day){
          controls.push(extendForm(b,d.today));
          if(b.departure>d.today)controls.push(moveForm(b,d.rooms.filter(x=>x.id!==b.room_id&&x.condition==='clean'&&x.capacity>=b.guest_count&&!occupied.has(x.id))));
          controls.push(`<form data-lodging='checkout-debt' data-record='${e(b.id)}' class='lodging-form'><input name='reason' required maxlength='240' value='Trả phòng ghi nợ công ty'><button type='submit' class='btn btn-secondary'>Trả phòng ghi nợ</button></form>`);
        }
        else controls.push(stateForm(b,'departed'));
      }
      return `<tr id="lodging-reservation-${e(b.id)}"><td>${e(r?.room_code || (b.requested_room_type ? `Giữ loại: ${b.requested_room_type}` : '—'))}</td><td>${e(b.guest_name)} · ${e(b.guest_count)} khách${b.group_code?' · Đoàn '+e(b.group_code):''}</td>
        <td>${e(b.arrival)} → ${e(b.departure)}${b.stay_mode==='hourly'?` (${e(b.planned_hours)} giờ)`:''}</td><td>${e(scheduleRateLabel(b))}</td><td>${e(STATUS[b.status])}${b.reason?' · '+e(b.reason):''}</td>
        <td>${S.fn.lodgingFolioButton(b)}${controls.length?`<details><summary>Thao tác</summary><div class='lodging-actions'>${controls.join('')}</div></details>`:'—'}</td></tr>`;
    }).join('');
    const dates=[];for(let day=d.from;day<d.to;day=plus(day,1)) dates.push(day);
    const marks=new Map((d.roomNights||[]).map(n=>[n.room_id+'|'+n.night,n]));
    const cols=dates.map(n=>`<th scope='col'><time datetime='${e(n)}'>${e(n.slice(8)+'/'+n.slice(5,7))}</time></th>`).join('');
    const calendar=d.rooms.map(r=>`<tr><th scope='row'>${e(r.room_code)}</th>${dates.map(n=>{
      const b=marks.get(r.id+'|'+n);
      const mark=n===d.today&&occupied.has(r.id)?'Đang ở':b?
        (n<d.today&&b.checked_in_day&&b.checked_in_day<=n?'Đã ở':b.status==='in_house'?'Giữ cho khách đang ở':'Đã đặt'):
        r.condition==='out_of_service'?'Khóa':n===d.today&&r.condition==='dirty'?'Cần dọn':'Trống';
      return `<td>${e(mark)}</td>`;
    }).join('')}</tr>`).join('');
    return heading+`<p id='lodging-global-message' role='status'>${e(s.error)}</p>
      <section class='panel lodging-box'><h2>Lịch phòng</h2>
        <form data-lodging='range' class='lodging-form'>
          <label>Từ ngày<input type='date' name='from' required value='${e(d.from)}'></label>
          <label>Đến trước ngày<input type='date' name='to' required value='${e(d.to)}'></label>
          <button class='btn btn-secondary' type='submit'>Xem lịch</button>
        </form><p>Ngày nghiệp vụ: ${e(d.today)}. Ngày trả phòng không tính là một đêm đặt thêm.</p>
        ${calendar?`<div class='lodging-scroll'><table class='data-table'><thead><tr><th scope='col'>Phòng</th>${cols}</tr></thead><tbody>${calendar}</tbody></table></div>`:'<p>Chưa có phòng.</p>'}
      </section>
      <section class='panel lodging-box'><h2>Thêm phòng</h2><form data-lodging='room' class='lodging-form'>
        <label>Mã phòng<input name='code' required maxlength='24' placeholder='101'></label>
        <label>Loại phòng<input name='type' required maxlength='80'></label>
        <label>Sức chứa<input name='capacity' type='number' required min='1' max='50' value='2'></label>
        <label>Giá mỗi đêm (₫)<input name='nightlyVnd' type='number' required min='0' max='999999999999' step='1'></label>
        <button class='btn btn-primary' type='submit'>Thêm phòng</button>
      </form></section>
      <section class='panel lodging-box'><h2>Tình trạng buồng</h2>
        ${d.rooms.length ? `<div class='lodging-rooms'>${d.rooms.map(r=>`<form data-lodging='condition' data-record='${e(r.id)}' class='lodging-room'>
          <strong>${e(r.room_code)} · ${e(r.room_type)}</strong><span>${e(r.capacity)} khách · ${e(price(r.nightly_vnd))}/đêm</span>
          <input type='hidden' name='version' value='${e(r.version)}'>
          <label>Tình trạng<select name='condition' required>${list(ROOM).map(([k,v])=>`<option value='${e(k)}'${k===r.condition?' selected':''}>${e(v)}</option>`).join('')}</select></label>
          <button type='submit' class='btn btn-secondary'>Lưu tình trạng</button></form>`).join('')}</div>`:'<p>Thêm phòng để bắt đầu.</p>'}
      </section>
      ${rateAdmin(d)}
      <section class='panel lodging-box'><h2>Đặt phòng trực tiếp</h2>
        ${usable.length ? `<form data-lodging='booking' class='lodging-form'>
          <label>Phòng<select name='roomId'>${usable.map(r=>`<option value='${e(r.id)}'>${e(r.room_code)} · ${e(r.room_type)}</option>`).join('')}<option value=''>— Giữ theo loại phòng (chưa gán) —</option></select></label>
          <label>Loại phòng (khi giữ theo loại)<select name='roomType'>${[...new Set(usable.map(r=>r.room_type))].map(t=>`<option value='${e(t)}'>${e(t)}</option>`).join('')}</select></label>
          <label>Hình thức ở<select name='stayMode'><option value='nightly'>Theo đêm</option><option value='hourly'>Theo giờ</option></select></label>
          <label>Số giờ (nếu theo giờ)<input type='number' name='plannedHours' min='1' max='24' value='2'></label>
          <label>Tên khách<input name='guestName' required maxlength='120' autocomplete='off'></label>
          <label>Số khách<input type='number' name='guestCount' required min='1' max='50' value='1'></label>
          <label>Ngày đến<input type='date' name='arrival' value='${e(d.today)}' min='${e(d.today)}' required></label>
          <label>Ngày đi<input type='date' name='departure' value='${e(plus(d.today,1))}' min='${e(d.today)}' required></label>
          <label>Mã đoàn / Người trả (tùy chọn)<input name='groupCode' maxlength='40' placeholder='VD: DOAN-01'></label>
          ${pricePreviewFields()}<button class='btn btn-primary' type='submit'>Lưu đặt phòng</button>
        </form>` : '<p>Chưa có phòng mở bán.</p>'}</section>
      ${renderHousekeeping(s)}
      ${S.fn.renderLodgingFolioTools(d)}
      <section class='panel lodging-box'><h2>Khách và đặt chỗ</h2>
        ${rows ? `<div class='lodging-scroll'><table class='data-table'><thead><tr><th>Phòng</th><th>Khách</th><th>Kỳ ở</th><th>Giá đã giữ</th><th>Trạng thái</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p>Chưa có kỳ ở trong khoảng này.</p>'}
      </section>
      <section class='panel lodging-box'><details><summary>Quản lý mở rộng (Công suất/ADR · Đoàn · Bảo trì · Lưu trú CA)</summary>
        <div class='lodging-form'>
          <form data-lodging='kpi-load'><button class='btn btn-secondary' type='submit'>Xem KPI &amp; OTA</button></form>
          <form data-lodging='residence-load'><button class='btn btn-secondary' type='submit'>Xuất danh sách lưu trú</button></form>
          <form data-lodging='expire-holds'><button class='btn btn-secondary' type='submit'>Nhả giữ chỗ quá hạn</button></form>
        </div>
        ${s.kpi?`<p>Công suất: ${e((s.kpi.occupancyBps/100).toFixed(1))}% (${e(s.kpi.occupiedRooms)}/${e(s.kpi.roomsTotal)}) · ADR: ${e(price(s.kpi.adrVnd))} · RevPAR: ${e(price(s.kpi.revParVnd))}</p>`:''}
        ${s.residence?`<p>Khách đang lưu trú khai báo: ${e(s.residence.length)} dòng hồ sơ.</p>`:''}
        <form data-lodging='ticket-create' class='lodging-form'>
          <label>Loại phiếu<select name='ticketKind'><option value='maintenance'>Bảo trì phòng</option><option value='lost_found'>Thất lạc đồ</option></select></label>
          <label>Tiêu đề<input name='title' required maxlength='120'></label>
          <label>Phòng<select name='roomId'><option value=''>Chung</option>${d.rooms.map(x=>`<option value='${e(x.id)}'>${e(x.room_code)}</option>`).join('')}</select></label>
          <button class='btn btn-primary' type='submit'>Tạo phiếu</button>
        </form>
      </details></section>`;
  };
  function note(form, message) {
    let p=form.querySelector('[role=alert]');
    if(!p){p=document.createElement('p');p.setAttribute('role','alert');form.append(p);}
    p.textContent=message;
  }
  document.addEventListener('submit',async event=>{
    const form=event.target;
    if(!(form instanceof HTMLFormElement) || !form.dataset.lodging || S.state.page!=='lodging')return;
    event.preventDefault();event.stopImmediatePropagation();
    const s=state(), data=Object.fromEntries(new FormData(form));
    if(form.dataset.pending==='yes')return;
    const kind=form.dataset.lodging;
    if(kind==='range' || kind==='reload')return S.fn.loadLodging(data.from||s.data?.from,data.to||s.data?.to);
    const submitter=event.submitter,mode=submitter?.value;
    if(mode==='price-preview'||mode==='calendar-preview'||kind==='rate-calendar'){
      form.dataset.pending='yes';if(submitter)submitter.disabled=true;
      try{
        if(mode==='price-preview'||mode==='calendar-preview'){
          const body=previewValues(form,kind,data);
          const result=await S.fn.apiRequest(path('/rates/preview',s.store),{method:'POST',body});
          if(state()!==s||!form.isConnected||JSON.stringify(body)!==JSON.stringify(previewValues(form,kind,Object.fromEntries(new FormData(form)))))return;
          const sig=form.elements.pricingSignature;if(sig)sig.value=result.signature;
          form.querySelector('[role=alert]')?.remove();
          paintRates(form,result);
        }else{
          if(mode!=='set'&&mode!=='clear')return;
          if(mode==='clear'&&!window.confirm('Gỡ giá riêng trong khoảng đã chọn? Kỳ đã lưu vẫn giữ nguyên.'))return;
          const r=await S.fn.apiRequest(path('/rooms/'+encodeURIComponent(data.roomId)+'/rates',s.store),{method:'PUT',body:{...data,mode}});
          if(state()!==s||!form.isConnected)return;
          form.querySelector('[role=alert]')?.remove();
          form.querySelector('[data-lodging-price-preview]').textContent='Đã cập nhật '+r.changed+' đêm trong biểu giá.';
          S.fn.toast('Đã cập nhật biểu giá',r.changed+' đêm','success');
        }
      }catch(err){if(state()===s&&form.isConnected)note(form,err.message);}
      finally{delete form.dataset.pending;if(submitter)submitter.disabled=false;}
      return;
    }
    if(kind==='kpi-load'){
      try{s.kpi=await S.fn.apiRequest(path('/kpi',s.store));S.fn.render();}catch(err){note(form,err.message);}
      return;
    }
    if(kind==='residence-load'){
      try{const r=await S.fn.apiRequest(path('/residence-report',s.store));s.residence=r.entries||[];S.fn.render();}catch(err){note(form,err.message);}
      return;
    }
    const suffix={room:'/rooms',condition:'/rooms/'+encodeURIComponent(form.dataset.record)+'/condition',booking:'/reservations','assign-room':'/reservations/'+encodeURIComponent(form.dataset.record)+'/assign-room','booking-edit':'/reservations/'+encodeURIComponent(form.dataset.record)+'/edit','booking-extend':'/reservations/'+encodeURIComponent(form.dataset.record)+'/extend','room-move':'/reservations/'+encodeURIComponent(form.dataset.record)+'/move-room','reservation-status':'/reservations/'+encodeURIComponent(form.dataset.record)+'/status',deposit:'/reservations/'+encodeURIComponent(form.dataset.record)+'/deposit','guest-add':'/reservations/'+encodeURIComponent(form.dataset.record)+'/guests','checkout-debt':'/reservations/'+encodeURIComponent(form.dataset.record)+'/checkout-debt','expire-holds':'/reservations/expire-holds','ticket-create':'/tickets'}[kind];
    if(!suffix)return;
    form.dataset.pending='yes'; const button=event.submitter||form.querySelector('button[type=submit]'); if(button)button.disabled=true;
    if(kind==='booking'||kind==='room-move'){
      const sig=JSON.stringify(data);
      if(form.dataset.lodgingPayload!==sig){form.dataset.lodgingPayload=sig;form.dataset.lodgingSubmission=crypto.randomUUID();}
      data.submissionId=form.dataset.lodgingSubmission;
    }
    try {
      const result=await S.fn.apiRequest(path(suffix,s.store),{method:'POST',body:data});
      if(state()!==s || S.state.page!=='lodging')return;
      S.fn.toast('Đã lưu',kind==='booking'?'Đặt phòng đã được lưu.':kind==='room-move'?('Đã chuyển '+result.move.fromRoomCode+' → '+result.move.toRoomCode+'.'):'Dữ liệu lưu trú đã được cập nhật.','success');
      const newOutOfRange=['booking','booking-edit'].includes(kind) && (data.arrival>=s.data.to || data.departure<=s.data.from);
      if(newOutOfRange)return await S.fn.loadLodging(data.arrival,plus(data.arrival,14));
      if(kind==='room-move')await S.fn.refreshLodgingFolioIfOpen?.(form.dataset.record);
      await S.fn.loadLodging(s.data.from,s.data.to);
    } catch(error) { if(state()===s && form.isConnected) note(form,error.message); }
    finally {delete form.dataset.pending;if(button)button.disabled=false;}
  },true);
})(window.Slink);
