(function(S){
  'use strict';
  const e=v=>S.fn.esc(String(v??''));
  const fmt=new Intl.NumberFormat('vi-VN');
  const money=x=>fmt.format(BigInt(x||0))+' ₫';
  const status={issued:'Đã lập báo giá',converted:'Đã chuyển đơn',cancelled:'Đã hủy',superseded:'Đã có bản thay thế',reserved:'Đã giữ hàng',partial:'Đã giao một phần',delivered:'Đã giao đủ'};
  const btn=(label,main=false)=>`<button type='submit' class='btn ${main?'btn-primary':'btn-secondary'}'>${e(label)}</button>`;
  const fm=(k,key,inner,cls='lodging-form')=>`<form data-ws='${e(k)}' data-key='${e(key||'')}' class='${e(cls)}'>${inner}</form>`;
  let cache;
  const state=()=>{
    const store=S.state.store.id;
    if(cache?.store!==store)cache={store,seq:0, lines:[],metadata:{}, products:[],customers:[],warehouses:[]};
    return cache;
  };
  const base=s=>'/api/stores/'+encodeURIComponent(s.store);
  const todayPlus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  function saveDraft(s){
    const f=S.dom.root.querySelector("form[data-ws='quote']");
    if(f){
      s.metadata=Object.fromEntries(new FormData(f));
      s.lines=s.lines.map(l=>({...l,quantity:s.metadata['qty.'+l.id]??l.quantity,unit:s.metadata['unit.'+l.id]??l.unit}));
    }
  }
  S.fn.loadWholesale=async(offset=0)=>{
    const s=state(),seq=++s.seq;s.error='';s.loading=true;
    if(S.state.page==='wholesale'&&!s.data)S.fn.render();
    try{
      const [d,w]=await Promise.all([S.fn.apiRequest(base(s)+'/wholesale?offset='+offset),S.fn.apiRequest(base(s)+'/warehouses?view=picker')]);
      if(state()===s&&seq===s.seq){s.data=d;s.warehouses=w.warehouses.filter(x=>x.status==='active');}
    }catch(err){if(state()===s&&seq===s.seq)s.error=err.message;}
    finally{if(state()===s&&seq===s.seq){s.loading=false;if(S.state.page==='wholesale')S.fn.render();}}
  };
  function opt(row,display,sel){return `<option value='${e(row.id)}'${row.id===sel?' selected':''}>${e(display)}</option>`;}
  function approval(q,today){
    if(q.state!=='issued')return '';
    const convert=q.valid_until>=today?fm('convert',q.id,btn('Chuyển thành đơn sỉ và giữ hàng',true)):'<p>Báo giá đã hết hạn.</p>';
    return convert+fm('revise',q.id,btn('Tạo bản báo giá sửa đổi'))+`<details><summary>Hủy báo giá</summary>${fm('quote-cancel',q.id,"<label>Lý do<input required name='reason' maxlength='240'></label>"+btn('Xác nhận hủy báo giá'))}</details>`;
  }
  function shipment(q){
    if(!['reserved','partial'].includes(q.order_state))return '';
    const pickForm=fm('picking',q.order_id,`<label>Trạng thái soạn<select name='pickingStatus'><option value='picking'>Đang soạn</option><option value='packed'>Đã đóng gói</option><option value='handed_over'>Đã bàn giao</option></select></label>`+btn('Lưu soạn hàng'));
    return `${pickForm}<details open><summary>Xác nhận giao hàng</summary>${fm('ship',q.order_id,`<label>Mã phiếu giao<input name='reference' required maxlength='40' placeholder='PG-001'></label>
      ${q.lines.filter(l=>l.quantity>l.delivered).map(l=>`<label>Giao ${e(l.product_name)} (còn ${e(l.quantity-l.delivered)})<input type='number' name='deliver.${e(l.product_id)}' min='0' max='${e(l.quantity-l.delivered)}' value='0' step='1' required></label>`).join('')}`+btn('Ghi nhận đã giao và tạo khoản phải thu',true))}
      </details><details><summary>Hủy phần còn lại</summary>${fm('cancel',q.order_id,"<label>Lý do<input required name='reason' maxlength='240'></label>"+btn('Giải phóng tồn chưa giao'))}</details>`;
  }
  function deliveries(q){
    if(!q.deliveries.length)return '';
    return '<h4>Phiếu giao và công nợ</h4><ul>'+q.deliveries.map(d=>{
      const lines=d.lines.map(l=>e(q.lines.find(x=>x.product_id===l.product_id)?.product_name)+' × '+e(l.quantity)).join(', ');
      const pay=BigInt(d.due_vnd)>0n?`<details><summary>Thu nợ ${e(d.order_number)}</summary>${fm('pay',d.sale_order_id,
        `<label>Số tiền đã nhận (₫)<input name='amountVnd' type='number' required min='1' max='${e(d.due_vnd)}' step='1'></label>
        <label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản đã nhận</option><option value='cash'>Tiền mặt đã nhận</option></select></label>`+btn('Lưu khoản thu'))}</details>`:'';
      const ret=d.status!=='voided'&&d.lines.length?`<details><summary>Trả hàng ${e(d.reference)}</summary>${fm('ws-return',`${q.order_id}|${d.id}`,
        d.lines.map(l=>`<label>Trả ${e(q.lines.find(x=>x.product_id===l.product_id)?.product_name)} (đã giao ${e(l.quantity)})<input type='number' name='ret.${e(l.product_id)}' min='0' max='${e(l.quantity)}' value='0' step='1'></label>`).join('')
        +`<label>Lý do trả<input name='reason' required minlength='2' maxlength='240'></label>
        <label>Hình thức xử lý<select name='refundMethod'><option value='credit'>Cấn trừ công nợ đơn</option><option value='bank_transfer'>Hoàn chuyển khoản</option><option value='cash'>Hoàn tiền mặt</option></select></label>`+btn('Xác nhận trả hàng sỉ'))}</details>`:'';
      return `<li><strong>${e(d.reference)} · ${e(d.order_number)}</strong> · ${e(lines)} · Giá trị ${e(money(d.total_vnd))} · Còn thu ${e(money(d.due_vnd))}${d.status==='voided'?' · Đơn bán đã hủy':''}${pay}${ret}</li>`;
    }).join('')+'</ul>';
  }
  const groupNames={agency:'Đại lý',wholesale:'Khách sỉ'};
  const optionalPolicy=(l,customer)=>l.pricedAt===String(l.quantity)&&l.pricedFor===customer?l.pricing:null;
  function ruleTier(x={}){
    return `<div class='lodging-form' data-ws-tier><label>Từ số lượng<input data-tier-from type='number' min='1' max='1000000' required step='1' value='${e(x.from??'')}'></label>
      <label>Đơn giá bậc (₫)<input data-tier-unit type='number' min='1' max='999999999999' required step='1' value='${e(x.unitVnd??'')}'></label>
      <button type='button' class='btn btn-secondary' data-tier-remove>Bỏ bậc</button></div>`;
  }
  function renderPolicy(s){
    if(S.state.store.role!=='owner')return '';
    const p=s.policy, group=s.policyGroup||'agency',rule=p?.rules[group];
    const products=s.products.map(x=>opt(x,x.name,p?.productId)).join('');
    return `<section class='panel lodging-box'><details data-ws-pricing${s.policyOpen?' open':''}><summary>Giá bậc và quy cách theo nhóm khách</summary>
      <p>Tìm SKU bằng mục “Tìm hàng” ở dưới. Cấu hình giá riêng cho đại lý và khách sỉ, không đổi giá bán lẻ hay báo giá đã lưu.</p>
      ${products?fm('policy-open','',`<label>Mặt hàng cấu hình<select name='productId' required>${products}</select></label>`+btn('Mở quy tắc bán sỉ')):''}
      ${p?`<h3>${e(p.name)} · phiên bản ${e(p.version)}</h3>`+
        fm('policy-group','',`<label>Nhóm khách<select name='customerType'>${Object.entries(groupNames).map(([id,name])=>opt({id},name,group)).join('')}</select></label>`+btn('Chọn nhóm khách'))+
        fm('policy-save','',`<p>Đang cấu hình cho: <strong>${e(groupNames[group])}</strong>. Ngưỡng đầu tiên bằng mức đặt tối thiểu.</p>
          <label>Đặt tối thiểu<input name='minimum' type='number' required min='1' max='1000000' step='1' value='${e(rule?.minimum??1)}'></label>
          <label>Bội số đặt<input name='multiple' type='number' required min='1' max='1000000' step='1' value='${e(rule?.multiple??1)}'></label>
          <div data-ws-tiers>${(rule?.tiers||[{}]).map(ruleTier).join('')}</div>
          <button type='button' class='btn btn-secondary' data-tier-add>Thêm bậc giá</button>${btn('Lưu quy tắc bán sỉ',true)}`)+
        (rule?fm('policy-clear','',btn('Gỡ quy tắc của nhóm này')):''):''}</details></section>`;
  }
  document.addEventListener('toggle',ev=>{
    if(ev.target?.matches?.('[data-ws-pricing]')&&ev.target.isConnected&&S.state.page==='wholesale')state().policyOpen=ev.target.open;
  },true);
  document.addEventListener('click',ev=>{
    const el=ev.target?.closest?.('[data-tier-remove],[data-tier-add]');
    if(!el||S.state.page!=='wholesale')return;
    if(el.hasAttribute('data-tier-remove')){el.closest('[data-ws-tier]').remove();return;}
    const div=el.closest('form').querySelector('[data-ws-tiers]');
    if(div.children.length<12)div.insertAdjacentHTML('beforeend',ruleTier());
  });
  S.fn.renderWholesale=()=>{
    const s=state(),d=s.data,h="<header class='page-heading'><h1>Bán sỉ / đại lý</h1><p>Báo giá chưa giữ kho. Chỉ đợt đã xác nhận giao mới tạo đơn bán và khoản phải thu.</p></header>";
    if(!d)return h+`<section class='panel lodging-box'><p role='status'>${e(s.error||(s.loading?'Đang tải…':'Chưa tải báo giá.'))}</p>${fm('reload','',btn('Tải lại'))}</section>`;
    const data=s.metadata;
    const quote=`${s.revision?'<p>Đang tạo bản thay thế cho '+e(s.revision.reference)+'. Giữ nguyên khách và kho; nhập mã báo giá mới.</p>':''}<label>Mã báo giá<input name='reference' required maxlength='40' value='${e(data.reference||'')}' placeholder='BG-001'></label>
      <label>Hạn đến hết ngày<input type='date' name='validUntil' min='${e(d.today)}' required value='${e(data.validUntil||todayPlus(d.today,7))}'></label>
      <label>Khách sỉ / đại lý<select name='customerId' required><option value=''>Chọn khách đã tìm</option>${s.customers.map(c=>opt(c,c.name,data.customerId)).join('')}</select></label>
      <label>Kho xuất<select name='warehouseId' required>${s.warehouses.map(x=>opt(x,x.name,data.warehouseId)).join('')}</select></label>
      <label>Hạn thanh toán (số ngày sau chốt đơn)<input type='number' name='paymentTermsDays' min='0' max='365' step='1' value='${e(data.paymentTermsDays??0)}'></label>
      <label>Ghi chú<input name='note' maxlength='240' value='${e(data.note||'')}'></label>
      ${s.lines.map(l=>{
        const pricing=optionalPolicy(l,data.customerId);
        return `<fieldset><legend>${e(l.name)}</legend><label>Số lượng<input name='qty.${e(l.id)}' min='1' max='1000000' type='number' required step='1' value='${e(l.quantity)}'></label>
        <label>Đơn giá chốt (₫)<input type='number' required min='0' max='999999999999' step='1' name='unit.${e(l.id)}' value='${e(l.unit)}'${pricing?.mode==='tier'?' readonly':''}></label>
        ${pricing?.mode==='tier'?`<p data-ws-price-note>Giá ${e(groupNames[pricing.customerType])} từ ${e(pricing.from)} · tối thiểu ${e(pricing.minimum)} · bội số ${e(pricing.multiple)}</p>`:pricing?`<p data-ws-price-note>Không có bậc giá cho nhóm này; nhập đơn giá thỏa thuận.</p>`:''}</fieldset>`;
      }).join('')}
      ${s.lines.length&&s.customers.length&&s.warehouses.length?`<button type='submit' formnovalidate value='preview' class='btn btn-secondary'>Tính giá bán sỉ</button>`+btn('Lưu báo giá',true):'<p>Tìm khách sỉ và thêm ít nhất một hàng để lập báo giá.</p>'}`;
    const aging=d.aging||{currentVnd:'0',overdue1to30Vnd:'0',overdue31to60Vnd:'0',overdueOver60Vnd:'0'};
    const advances=Array.isArray(d.advances)?d.advances:[];
    const openDueDeliveries=(d.quotes||[]).flatMap(q=>(q.deliveries||[]).filter(del=>del.status!=='voided'&&BigInt(del.due_vnd||'0')>0n).map(del=>({id:del.sale_order_id,customerId:q.customer_id,label:`${del.order_number} (${q.customer_name}) · còn ${money(del.due_vnd)}`,due:del.due_vnd})));
    const agingHtml=`<section class='panel lodging-box'><h2>Tuổi nợ bán sỉ &amp; Tiền cọc ứng trước</h2>
      <p>Trong hạn: <strong>${e(money(aging.currentVnd))}</strong> · Quá hạn 1–30 ngày: <strong>${e(money(aging.overdue1to30Vnd))}</strong> · Quá hạn 31–60 ngày: <strong>${e(money(aging.overdue31to60Vnd))}</strong> · Quá hạn &gt;60 ngày: <strong>${e(money(aging.overdueOver60Vnd))}</strong></p>
      ${s.customers.length?`<details><summary>Nhận tiền ứng trước / cọc khách sỉ</summary>${fm('advance-create','',
        `<label>Khách sỉ / đại lý<select name='customerId' required>${s.customers.map(c=>opt(c,c.name,data.customerId)).join('')}</select></label>
        <label>Số tiền cọc (₫)<input name='amountVnd' type='number' min='1' step='1' required></label>
        <label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản</option><option value='cash'>Tiền mặt</option></select></label>
        <label>Ghi chú<input name='note' maxlength='240'></label>`+btn('Ghi nhận tiền cọc',true))}</details>`:'<p>Tìm khách sỉ ở mục dưới để ghi nhận tiền cọc ứng trước.</p>'}
      ${advances.length?'<ul>'+advances.map(a=>{
        const rem=BigInt(a.remaining_vnd||'0');
        const targets=openDueDeliveries.filter(x=>x.customerId===a.customer_id);
        const applyForm=rem>0n&&targets.length?fm('advance-apply',a.id,`<label>Đơn sỉ còn nợ<select name='saleOrderId' required>${targets.map(t=>`<option value='${e(t.id)}'>${e(t.label)}</option>`).join('')}</select></label><label>Số tiền cấn trừ (₫)<input name='amountVnd' type='number' min='1' max='${e(a.remaining_vnd)}' step='1' required></label>`+btn('Cấn trừ cọc')):'';
        const refundForm=rem>0n?`<details><summary>Hoàn cọc</summary>${fm('advance-refund',a.id,`<label>Số tiền hoàn (₫)<input name='amountVnd' type='number' min='1' max='${e(a.remaining_vnd)}' step='1' required></label><label>Phương thức<select name='method'><option value='bank_transfer'>Chuyển khoản</option><option value='cash'>Tiền mặt</option></select></label><label>Lý do<input name='reason' required minlength='2' maxlength='240'></label>`+btn('Hoàn tiền cọc'))}</details>`:'';
        return `<li><strong>${e(a.customer_name)}</strong> · Cọc ${e(money(a.amount_vnd))} · Đã cấn trừ ${e(money(a.applied_vnd))} · Đã hoàn ${e(money(a.refunded_vnd))} · Còn lại <strong>${e(money(a.remaining_vnd))}</strong>${applyForm}${refundForm}</li>`;
      }).join('')+'</ul>':''}</section>`;
    return h+`<p role='status'>${e(s.error)}</p>${agingHtml}${renderPolicy(s)}<section class='panel lodging-box'><h2>Lập báo giá mới</h2>
      ${fm('customer','',"<label>Tên hoặc mã khách<input name='search' required maxlength='80'></label>"+btn('Tìm khách sỉ'))}
      ${s.customerSearched&&!s.customers.length?'<p>Không thấy khách sỉ/đại lý. Cập nhật phân loại tại Khách hàng.</p>':''}
      ${fm('product','',"<label>Tên hoặc mã mặt hàng<input name='search' required maxlength='80'></label>"+btn('Tìm hàng'))}
      ${s.products.length?fm('add','',`<label>Mặt hàng<select name='productId' required>${s.products.map(p=>opt(p,p.name)).join('')}</select></label>`+btn('Thêm vào báo giá')):''}
      ${s.productSearched&&!s.products.length?'<p>Không thấy hàng có thể báo giá.</p>':''}
      ${s.lines.length?fm('remove','',`<label>Bỏ mặt hàng<select name='productId'>${s.lines.map(p=>opt(p,p.name)).join('')}</select></label>`+btn('Bỏ khỏi báo giá')):''}
      ${fm('quote','',quote)}${s.revision?fm('revision-abort','',btn('Bỏ bản sửa đang nhập')):(s.lines.length||s.metadata.reference?fm('revision-abort','',btn('Xóa nội dung đang nhập')):'')}</section>
      <section class='panel lodging-box'><h2>Báo giá và đơn đã lập</h2>
       ${d.quotes.length?d.quotes.map(q=>{
        let total=0n;
        for(const l of q.lines)total+=BigInt(l.quantity)*BigInt(l.unit_vnd);
        return `<article class='lodging-room'><h3>${e(q.reference)} · ${e(q.customer_name)}</h3><p>${e(q.warehouse_name)} · Hạn báo giá ${e(q.valid_until)}${q.due_date?' · Hạn nợ '+e(q.due_date):''} · ${e(status[q.order_state||q.state])}${q.previous_reference?' · Sửa từ '+e(q.previous_reference):''}${q.cancel_reason?' · '+e(q.cancel_reason):''}</p>
          <p>Tổng báo giá ${e(money(total))}</p><ul>${q.lines.map(l=>`<li>${e(l.product_name)} · Đã đặt ${e(l.quantity)} · Đã giao ${e(l.delivered)} · ${e(money(l.unit_vnd))}/đơn vị${l.pricing_snapshot?.mode==='tier'?' · Giá '+e(groupNames[l.pricing_snapshot.customerType])+' từ '+e(l.pricing_snapshot.from):''}</li>`).join('')}</ul>
          ${fm('export',q.id,btn('Tải thông tin báo giá'))}${approval(q,d.today)}${shipment(q)}${deliveries(q)}</article>`;
       }).join(''):'<p>Chưa có báo giá.</p>'}
       ${d.offset>0?fm('page',Math.max(0,d.offset-25),btn('Trang trước')):''}
       ${d.nextOffset===null?'':fm('page',d.nextOffset,btn('Trang sau'))}</section>
       <section class='panel lodging-box'><details><summary>B2B mở rộng (Hợp đồng khung · Điểm nhận · Thưởng &amp; Công nợ đại lý)</summary>
         <div class='lodging-form'>${fm('b2b-load','',btn('Tải hợp đồng & báo cáo đại lý'))}</div>
         ${s.b2b?`<p>Hợp đồng khung: ${e((s.b2b.contracts||[]).length)} · Báo cáo đại lý: ${e((s.b2b.agencies||[]).length)} đối tác.</p>`:''}
       </details></section>`;
  };
  function showError(f,err){
    if(!f.isConnected)return;
    let p=f.querySelector('[role=alert]');if(!p){p=document.createElement('p');p.setAttribute('role','alert');f.append(p);}
    p.textContent=err.message;
  }
  function download(q){
    const body=[`BÁO GIÁ ${q.reference}`,`Khách: ${q.customer_name}`,`Có hiệu lực đến hết ngày: ${q.valid_until}`,'',
      ...q.lines.map(l=>`${l.product_name} × ${l.quantity} × ${money(l.unit_vnd)} = ${money(BigInt(l.quantity)*BigInt(l.unit_vnd))}`),
      'Tổng: '+money(q.lines.reduce((a,l)=>a+BigInt(l.quantity)*BigInt(l.unit_vnd),0n)),q.note||'', 'Đây là báo giá, không phải hóa đơn.'].join('\n');
    const href=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=href;a.download='Slink-'+q.reference.replace(/[^A-Z0-9._-]/g,'-')+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  document.addEventListener('submit',async(ev)=>{
    const f=ev.target;
    if(!(f instanceof HTMLFormElement)||!f.dataset.ws||S.state.page!=='wholesale')return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(f.dataset.pending)return;
    const s=state(),k=f.dataset.ws,key=f.dataset.key,d=Object.fromEntries(new FormData(f));
    saveDraft(s);
    if(k==='reload'||k==='page')return S.fn.loadWholesale(Number(key)||0);
    f.dataset.pending='yes';
    const button=ev.submitter||f.querySelector('button[type=submit]');button.disabled=true;
    function token(data){
      const serialized=JSON.stringify(data);
      if(f.dataset.payload!==serialized){f.dataset.payload=serialized;f.dataset.token=crypto.randomUUID();}
      return f.dataset.token;
    }
    try{
      if(k.startsWith('policy-')){
        s.policyOpen=true;
        const route=base(s)+'/wholesale/pricing/'+encodeURIComponent(d.productId||s.policy.productId);
        if(k==='policy-open'){
          const r=await S.fn.apiRequest(route);
          if(state()!==s||S.state.page!=='wholesale')return;
          s.policy=r.policy;s.policyGroup='agency';
        }else if(k==='policy-group'){
          s.policyGroup=d.customerType;
        }else{
          if(k==='policy-clear'&&!window.confirm('Gỡ quy tắc của nhóm khách này? Báo giá cũ không đổi.'))return;
          const body={version:s.policy.version,customerType:s.policyGroup,rule:k==='policy-clear'?null:{
            minimum:d.minimum,multiple:d.multiple,tiers:Array.from(f.querySelectorAll('[data-ws-tier]')).map(x=>({
              from:x.querySelector('[data-tier-from]').value,unitVnd:x.querySelector('[data-tier-unit]').value,
            })),
          }};
          const r=await S.fn.apiRequest(route,{method:'PUT',body});
          if(state()!==s||S.state.page!=='wholesale')return;
          s.policy=r.policy;
          s.lines=s.lines.map(l=>({...l,pricing:null}));
          S.fn.toast('Đã cập nhật quy tắc bán sỉ',r.policy.name,'success');
        }
        return S.fn.render();
      }
      if(k==='quote'&&ev.submitter?.value==='preview'){
        if(!d.customerId||!d.warehouseId)throw Error('Chọn khách sỉ và kho để tính giá.');
        const r=await S.fn.apiRequest(base(s)+'/wholesale/quote-pricing',{method:'POST',body:{
          customerId:d.customerId,warehouseId:d.warehouseId,items:s.lines.map(l=>({productId:l.id,quantity:l.quantity})),
        }});
        if(state()!==s||S.state.page!=='wholesale'||!f.isConnected)return;
        saveDraft(s);
        if(s.metadata.customerId!==d.customerId||s.metadata.warehouseId!==d.warehouseId||
          r.lines.some(x=>String(x.quantity)!==String(s.lines.find(l=>l.id===x.productId)?.quantity)))
          throw Error('Thông tin vừa thay đổi. Bấm tính giá lại.');
        const byId=new Map(r.lines.map(x=>[x.productId,x]));
        s.lines=s.lines.map(l=>{const x=byId.get(l.id);return {...l,unit:x.pricing.unitVnd??l.unit,pricing:x.pricing,
          pricedAt:String(x.quantity),pricedFor:d.customerId};});
        return S.fn.render();
      }
      if(['customer','product'].includes(k)){
        const q=new URLSearchParams({q:d.search,limit:'30',...(k==='customer'?{view:'picker'}:{status:'active'})});
        const r=await S.fn.apiRequest(base(s)+(k==='customer'?'/customers':'/products')+'?'+q);
        if(state()!==s||S.state.page!=='wholesale')return;
        if(k==='customer'){
          const incoming=(r.customers||[]).filter(c=>['agency','wholesale'].includes(c.customer_type));
          const selected=s.customers.find(x=>x.id===s.metadata.customerId);
          s.customers=selected&&!incoming.some(x=>x.id===selected.id)?[selected,...incoming]:incoming;
          s.customerSearched=true;
        }else{s.products=(r.products||[]).filter(x=>x.inventory_tracked&&!x.serial_tracked);s.productSearched=true;}
        return S.fn.render();
      }
      if(k==='add'||k==='remove'){
        if(k==='remove')s.lines=s.lines.filter(p=>p.id!==d.productId);
        else{
          const p=s.products.find(p=>p.id===d.productId);
          if(!p||s.lines.some(l=>l.id===p.id)||s.lines.length>=50)throw Error('Không thể thêm hàng trùng hoặc quá 50 dòng.');
          s.lines.push({id:p.id,name:p.name,quantity:'1',unit:p.sale_price_vnd});
        }
        return S.fn.render();
      }
      if(k==='revision-abort'){s.revision=null;s.metadata={};s.lines=[];return S.fn.render();}
      if(k==='revise'){
        if(s.lines.length||s.metadata.reference)throw Error('Đang có báo giá chưa lưu. Hãy lưu, hoặc rời trang và làm mới rồi tạo bản sửa đổi.');
        const q=s.data.quotes.find(q=>q.id===key);
        s.revision=q;
        s.customers=[{id:q.customer_id,name:q.customer_name},...s.customers.filter(c=>c.id!==q.customer_id)];
        s.metadata={customerId:q.customer_id,warehouseId:q.warehouse_id,validUntil:q.valid_until>=s.data.today?q.valid_until:todayPlus(s.data.today,7),note:q.note||''};
        s.lines=q.lines.map(l=>({id:l.product_id,name:l.product_name,quantity:String(l.quantity),unit:l.unit_vnd}));
        S.fn.render();S.dom.root.querySelector("form[data-ws='quote'] [name='reference']")?.focus();return;
      }
      if(k==='export')return download(s.data.quotes.find(q=>q.id===key));
      if(k==='b2b-load'){
        const [ct,rep]=await Promise.all([S.fn.apiRequest(base(s)+'/wholesale/contracts'),S.fn.apiRequest(base(s)+'/wholesale/reports')]);
        s.b2b={contracts:ct.contracts||[],agencies:rep.agencies||[]};
        return S.fn.render();
      }
      let url=base(s)+'/wholesale',body=d,headers;
      if(k==='quote'){
        url+='/quotes';body={customerId:d.customerId,warehouseId:d.warehouseId,reference:d.reference,validUntil:d.validUntil,paymentTermsDays:d.paymentTermsDays||'0',note:d.note,
          items:s.lines.map(l=>{
            const p=optionalPolicy(l,d.customerId);
            return {productId:l.id,quantity:l.quantity,unitVnd:l.unit,...(p?{expectedPolicyVersion:p.policyVersion??null}:{})};
          })};
        if(s.revision)body.previousQuoteId=s.revision.id;
        body.submissionId=token(body);
      }else if(k==='advance-create'){
        url+='/advances';body={customerId:d.customerId,amountVnd:d.amountVnd,method:d.method,note:d.note};body.submissionId=token(body);
      }else if(k==='advance-apply'){
        url+='/advances/'+key+'/apply';body={saleOrderId:d.saleOrderId,amountVnd:d.amountVnd};body.submissionId=token(body);
      }else if(k==='advance-refund'){
        url+='/advances/'+key+'/refund';body={amountVnd:d.amountVnd,method:d.method,reason:d.reason};body.submissionId=token(body);
      }else if(k==='ws-return'){
        const [orderId,deliveryId]=String(key||'').split('|');
        const q=s.data.quotes.find(x=>x.order_id===orderId);
        const del=q?.deliveries?.find(x=>x.id===deliveryId);
        const items=(del?.lines||[]).map(l=>({productId:l.product_id,quantity:Number(d['ret.'+l.product_id]||0)})).filter(i=>i.quantity>0);
        if(!items.length)throw Error('Nhập số lượng trả cho ít nhất một mặt hàng.');
        url+='/orders/'+orderId+'/return';
        body={deliveryId,reason:d.reason,refundMethod:d.refundMethod,items};body.submissionId=token(body);
      }else if(k==='picking'){url+='/orders/'+key+'/picking-status';}
      else if(k==='convert'||k==='quote-cancel'){url+='/quotes/'+key+(k==='convert'?'/convert':'/cancel');}
      else if(k==='cancel')url+='/orders/'+key+'/cancel-remainder';
      else if(k==='ship'){
        const q=s.data.quotes.find(x=>x.order_id===key);
        const items=q.lines.map(l=>({productId:l.product_id,quantity:Number(d['deliver.'+l.product_id]||0)})).filter(i=>i.quantity>0);
        if(!items.length)throw Error('Nhập số lượng thực giao cho ít nhất một mặt hàng.');
        body={customerId:q.customer_id,warehouseId:q.warehouse_id,wholesaleShipment:{orderId:key,reference:d.reference},tenders:[],items};
        url=base(s)+'/sales';headers={'idempotency-key':token(body)};
      }else if(k==='pay'){
        url=base(s)+'/orders/'+key+'/payments';headers={'idempotency-key':token(body)};
      }else return;
      const r=await S.fn.apiRequest(url,{method:'POST',body,headers});
      if(state()!==s||S.state.page!=='wholesale')return;
      if(k==='quote'){s.lines=[];s.metadata={};s.revision=null;}
      S.fn.toast('Đã lưu',k==='ship'?'Chứng từ '+r.order.number:'Đã cập nhật bán sỉ.','success');
      await S.fn.loadWholesale(k==='quote'?0:s.data.offset);
    }catch(err){showError(f,err);}
    finally{delete f.dataset.pending;button.disabled=false;}
  },true);
})(window.Slink);
