(function(S){
  'use strict';
  const e=v=>S.fn.esc(String(v??''));
  const f=new Intl.NumberFormat('vi-VN');
  const money=x=>f.format(BigInt(x||0))+' ₫';
  const K={night:'Tiền phòng',service:'Dịch vụ',deposit:'Cọc',settlement:'Thu tiền',refund:'Hoàn tiền'};
  let cache;
  function state(){
    if(cache?.store!==S.state.store.id)cache={store:S.state.store.id,seq:0};
    return cache;
  }
  const root=s=>'/api/stores/'+encodeURIComponent(s.store)+'/lodging';
  const btn=(t,main=false)=>`<button type='submit' class='btn ${main?'btn-primary':'btn-secondary'}'>${e(t)}</button>`;
  const form=(k,record,fields)=>`<form data-folio='${e(k)}' data-record='${e(record||'')}' class='lodging-form'>${fields}</form>`;
  const amt=(label,value='',min=1)=>`<label>${e(label)}<input name='amountVnd' type='number' required min='${e(min)}' max='999999999999' step='1' value='${e(value)}'></label>`;
  const options="<label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản đã xác nhận</option><option value='cash'>Tiền mặt</option></select></label>";
  function note(required=false){return "<label>Nội dung<input name='description' maxlength='160' "+(required?'required':'')+"></label>";}
  function entry(kind,rid,fields,label){
    return form('entry',rid,`<input name='kind' type='hidden' value='${e(kind)}'>`+fields+btn(label));
  }
  S.fn.lodgingFolioButton=b=>form('open',b.id,btn('Mở sổ phòng'));
  const priorDay=d=>new Date(Date.parse(d+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const blockers={
    arrival_pending:'Chưa xử lý khách đến hoặc không đến. Kiểm tra đặt phòng rồi nhận khách, đổi lịch hoặc đánh dấu không đến.',
    departure_pending:'Quá ngày trả, khách vẫn đang ở. Xác nhận gia hạn hoặc tất toán và trả phòng.',
    check_in_unknown:'Kỳ ở cũ thiếu ngày nhận phòng. Đối soát trước khi chốt.',
    departed_night_missing:'Khách đã trả phòng nhưng thiếu bút ghi đêm. Không tự bổ sung vào sổ đã tất toán.',
  };
  function summary(x){
    return `<p><strong>${e(x.businessDay)} · ${e(x.room_count)} đêm phòng · ${e(money(x.room_vnd))}</strong>
      · Ghi mới ${e(x.newlyPosted)}, đã ghi trước ${e(x.alreadyPosted)} · Dịch vụ ${e(money(x.service_vnd))}
      · Két ròng ${e(money(x.cash_net))} · Ngân hàng ròng ${e(money(x.bank_net))}</p>`;
  }
  function nightPanel(s,d){
    const n=s.night,latest=n?.latest;
    const chosen=n?.businessDay||priorDay(d.today);
    const cannot=n&&!n.closed&&!n.canClose&&!n.blockers.length;
    return `<section class='panel lodging-box'><h2>Chốt ngày lưu trú</h2>
      <p>Mỗi ngày chỉ chốt một lần. Ghi phí phòng vào sổ, không tự thu tiền. Kiểm tra khách đến/về đang treo trước khi chốt.</p>
      ${form('close-preview','',`<label>Ngày chốt<input type='date' name='day' required value='${e(chosen)}' max='${e(priorDay(d.today))}'></label>`+btn('Kiểm tra chốt ngày'))}
      ${form('close-next','',btn('Xem ngày cần chốt tiếp'))}
      ${latest?`<p>Đã chốt tới ${e(latest)}. Ngày kế tiếp: ${e(n.next)}.</p>`:''}
      ${n?.closed?`<h3>Ngày đã chốt</h3>${summary(n.closed)}`:''}
      ${cannot?`<p>${e(n.businessDay>=n.today?'Ngày này chưa kết thúc.':'Chỉ chốt ngày kế tiếp trong kỳ hoặc ngày mở đầu trong 366 ngày gần đây.')}</p>`:''}
      ${n?.blockers.length?`<h3>Phải xử lý trước khi chốt</h3><ul>${n.blockers.map(x=>`<li><strong>${e(x.roomCode)} · ${e(x.guestName)}</strong> · ${e(blockers[x.kind])}
        ${form('close-locate',x.reservationId,btn('Tìm kỳ ở'))}</li>`).join('')}</ul>`:''}
      ${n?.canClose||n?.charges.length?`<p>Phí phòng dự kiến cho ngày này: <strong>${e(money(n.expectedRoomVnd))}</strong>, ${e(n.charges.length)} đêm.
        ${e(n.charges.filter(x=>x.entryId).length)} đêm đã ghi trước.</p>`:''}
      ${n?.canClose?form('close-commit','',`<input type='hidden' name='day' value='${e(chosen)}'>`+btn('Chốt ngày lưu trú',true)):''}
      ${n?.history.length?`<details><summary>Lịch sử 10 ngày đã chốt gần nhất</summary>${n.history.map(summary).join('')}</details>`:''}
      </section>`;
  }
  S.fn.renderLodgingFolioTools=function(d){
    const s=state(),x=s.folio,daily=s.daily,r=d.reservations.find(i=>i.id===s.res);
    const stateNote=s.message?`<p role='status'>${e(s.message)}</p>`:'';
    const dayReport=nightPanel(s,d)+`<section class='panel lodging-box'><h2>Ghi đêm và đối soát lưu trú</h2>
     ${form('nights','',`<label>Ghi các đêm trước ngày<input type='date' name='cutoff' required value='${e(d.today)}' max='${e(d.today)}'></label>`+btn('Ghi tiền đêm đã qua'))}
     ${form('daily','',`<label>Xem ngày nghiệp vụ<input type='date' name='day' required value='${e(daily?.day||d.today)}'></label>`+btn('Xem đối soát ngày'))}
     ${daily?`<p>Tiền phòng ${e(money(daily.room))} · dịch vụ ${e(money(daily.service))} · cọc ${e(money(daily.deposit))} · thu sổ phòng ${e(money(daily.settlement))} · hoàn ${e(money(daily.refund))}</p>
       <p>Tiền mặt ròng ${e(money(daily.cash_net))} · ngân hàng ròng ${e(money(daily.bank_net))}</p>`:''}
     <p>Ghi các đêm đã qua là bút ghi trước, không thay cho chốt ngày lưu trú.</p>${stateNote}</section>`;
    if(!x)return dayReport;
    const rid=x.stay.id, t=x.totals, due=BigInt(x.checkoutPreview.due), net=BigInt(t.netReceived);
    const active=x.stay.status==='in_house'&&!!x.stay.checked_in_day;
    const refundable=x.stay.status==='in_house'?-due:net-BigInt(t.charged);
    const forms=[];
    if(x.stay.status==='reserved')forms.push(entry('deposit',rid,amt('Cọc đã nhận (₫)')+options+`<label>Người trả<input name='payerLabel' maxlength='80' placeholder='Chính / Công ty'></label>`+note(),'Lưu tiền cọc'));
    if(active){
      forms.push(entry('service',rid,amt('Giá dịch vụ (₫)')+`<label>Người trả<input name='payerLabel' maxlength='80' placeholder='Chính / Công ty'></label>`+note(true),'Ghi phí dịch vụ'));
      if(BigInt(t.due)>0n)forms.push(entry('settlement',rid,amt('Thu bớt phần đã ghi sổ (₫)')+options+`<label>Người trả<input name='payerLabel' maxlength='80' placeholder='Chính / Công ty'></label>`+note(),'Lưu khoản thu'));
      if(due>=0n)forms.push(form('out',rid,`<p>Dự kiến bổ sung ${e(x.checkoutPreview.nightsPending)} đêm khi trả phòng.</p>`+
        `<label>Phụ thu trả muộn (₫, tùy chọn)<input name='lateCheckoutFeeVnd' type='number' min='0' step='1' value='0'></label>`+
        (due?amt('Số thu tất toán (₫)',String(due))+options:"<input type='hidden' name='amountVnd' value='0'>")+btn('Tất toán và trả phòng',true)));
    }
    if(refundable>0n&&['reserved','in_house','cancelled','no_show'].includes(x.stay.status))
      forms.push(entry('refund',rid,amt('Khoản hoàn (₫)')+options+note(true),'Lưu hoàn tiền'));
    const history=x.roomMoves?.length?`<details open><summary>Lịch sử chuyển phòng</summary><ul>${x.roomMoves.map(m=>
      `<li><strong>${e(m.fromRoomCode)} → ${e(m.toRoomCode)}</strong> · ${e(S.fn.humanDate(m.occurredAt,true))} · ${e(m.nightCount)} đêm chuyển · ${e(m.reason)} · ${m.variableRate?'Tổng giá các đêm chuyển '+e(money(m.remainingRoomVnd)):'Giá giữ '+e(money(m.nightlyVnd))+'/đêm'}</li>`).join('')}</ul></details>`:'';
    const rows=x.entries.map(j=>`<tr><td>${e(j.business_day)}</td><td>${e(K[j.kind])}${j.payer_label?' ('+e(j.payer_label)+')':''}</td><td>${e(j.description)}</td><td>${e(money(j.amount_vnd))}</td><td>${e(j.voucher_number||'—')}</td></tr>`).join('');
    const payerHtml=(x.byPayer&&x.byPayer.length>1)?`<p>Theo người trả: ${x.byPayer.map(p=>`${e(p.payerLabel)}: phí ${e(money(p.charged))} · đã thu ${e(money(p.netReceived))} · còn ${e(money(p.due))}`).join(' | ')}</p>`:'';
    return dayReport+`<section id='stay-folio' class='panel lodging-box'><h2>Sổ phòng${r?' · '+e(r.guest_name):''}</h2>
      ${form('hide',rid,btn('Đóng sổ chi tiết'))}${history}
      <p>Phí đã ghi ${e(money(t.charged))} · cọc ${e(money(t.deposit))} · thu thêm ${e(money(t.settlement))} · hoàn ${e(money(t.refund))}</p>
      <p>Đã nhận ròng <strong>${e(money(t.netReceived))}</strong> · Số dư theo bút ghi <strong>${e(money(t.due))}</strong></p>${payerHtml}
      ${active?`<p>Dự kiến khi trả phòng: <strong>${e(due<0n?'Hoàn '+money(-due):'Còn thu '+money(due))}</strong>. Kỳ nhận và trả cùng ngày tính một đêm.</p>`:''}
      ${rows?`<div class='lodging-scroll'><table class='data-table'><thead><tr><th>Ngày</th><th>Loại</th><th>Nội dung</th><th>Số tiền</th><th>Số phiếu</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p>Chưa có bút ghi.</p>'}
      <div class='lodging-actions'>${forms.join('')}</div></section>`;
  };
  async function open(s,rid){
    const stamp=++s.seq;
    const response=await S.fn.apiRequest(root(s)+'/reservations/'+rid+'/folio');
    if(state()===s&&stamp===s.seq){s.folio=response;s.res=rid;}
  }
  S.fn.refreshLodgingFolioIfOpen=async function(rid){
    const s=state();
    if(s.res!==rid)return;
    try{await open(s,rid);}catch(err){s.message='Đã chuyển phòng, chưa làm mới được sổ: '+err.message;}
  };
  function error(f,message){
    if(!f.isConnected)return;
    let p=f.querySelector('[role=alert]');if(!p){p=document.createElement('p');p.setAttribute('role','alert');f.append(p);}
    p.textContent=message;
  }
  document.addEventListener('submit',async ev=>{
    const f=ev.target;
    if(!(f instanceof HTMLFormElement)||!f.dataset.folio||S.state.page!=='lodging')return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(f.dataset.pending)return;
    const s=state(),k=f.dataset.folio,rid=f.dataset.record,b=Object.fromEntries(new FormData(f));
    if(k==='hide'){s.seq++;s.folio=null;s.res=null;return S.fn.render();}
    f.dataset.pending='yes';const button=f.querySelector('button[type=submit]');button.disabled=true;
    try{
      if(k==='close-locate'){
        const row=document.getElementById('lodging-reservation-'+rid);
        if(!row)throw Error('Kỳ ở không có trong lịch đang xem, hãy đổi khoảng ngày hoặc tìm trong sổ phòng.');
        row.querySelector('details')?.setAttribute('open','');
        row.scrollIntoView({block:'center'});return;
      }
      if(k==='close-preview'||k==='close-next'||k==='close-commit'){
        const url=root(s)+'/folio/night-close';
        const query=k==='close-next'?'':'?'+new URLSearchParams({day:b.day});
        if(k==='close-commit'){
          const saved=await S.fn.apiRequest(url,{method:'POST',body:{day:b.day}});
          if(state()!==s||S.state.page!=='lodging')return;
          s.night={...s.night,closed:saved.closure,canClose:false,charges:[],blockers:[]};
          S.fn.toast('Đã chốt ngày lưu trú',b.day,'success');
          try{
            s.night=await S.fn.apiRequest(url+query);
            if(s.res)await open(s,s.res);
            if(s.daily)s.daily=await S.fn.apiRequest(root(s)+'/folio/daily?'+new URLSearchParams({day:s.daily.day}));
          }catch(err){s.message='Ngày đã chốt, chưa làm mới được báo cáo phụ: '+err.message;}
        }else{
          s.night=await S.fn.apiRequest(url+query);
        }
        if(state()===s&&S.state.page==='lodging')S.fn.render();return;
      }
      if(k==='open'){
        await open(s,rid);
        if(state()===s&&S.state.page==='lodging'){S.fn.render();document.getElementById('stay-folio')?.scrollIntoView({block:'nearest'});}
        return;
      }
      if(k==='daily'){
        const d=await S.fn.apiRequest(root(s)+'/folio/daily?'+new URLSearchParams({day:b.day}));
        if(state()===s&&S.state.page==='lodging'){s.daily=d;S.fn.render();}return;
      }
      if(k==='nights'){
        const r=await S.fn.apiRequest(root(s)+'/folio/night-audit',{method:'POST',body:b});
        if(state()!==s)return;
        s.message='Đã ghi '+r.posted+' đêm mới.'+(r.skippedMissingCheckIn?' Bỏ qua '+r.skippedMissingCheckIn+' kỳ ở cũ chưa có ngày nhận.':'');
        if(s.res)await open(s,s.res);
        if(s.daily)s.daily=await S.fn.apiRequest(root(s)+'/folio/daily?'+new URLSearchParams({day:s.daily.day}));
        if(state()===s&&S.state.page==='lodging')S.fn.render();return;
      }
      if(!['entry','out'].includes(k))return;
      const signature=JSON.stringify(b);
      if(f.dataset.pastBody!==signature){f.dataset.pastBody=signature;f.dataset.requestId=crypto.randomUUID();}
      b.submissionId=f.dataset.requestId;
      const r=await S.fn.apiRequest(root(s)+'/reservations/'+rid+'/folio/'+(k==='out'?'checkout':'entries'),{method:'POST',body:b});
      if(state()!==s)return;
      s.message=k==='out'?'Đã tất toán và trả phòng.':'Đã lưu bút ghi.'+(r.entry?.voucherNumber?' Phiếu '+r.entry.voucherNumber+'.':'');
      await open(s,rid);
      if(s.daily)s.daily=await S.fn.apiRequest(root(s)+'/folio/daily?'+new URLSearchParams({day:s.daily.day}));
      if(state()===s&&S.state.page==='lodging'){
        if(k==='out')await S.fn.loadLodging();
        else S.fn.render();
      }
    }catch(err){if(state()===s)error(f,err.message);}
    finally{delete f.dataset.pending;button.disabled=false;}
  },true);
})(window.Slink);
