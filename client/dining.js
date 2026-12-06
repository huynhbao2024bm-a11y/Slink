(function (S) {
  'use strict';
  const status={draft:'Chưa gửi',sent:'Đã gửi',preparing:'Đang làm',ready:'Món đã xong',served:'Đã phục vụ',cancelled:'Đã hủy'};
  const action={preparing:'Bắt đầu',ready:'Báo xong',served:'Đã phục vụ'};
  const stations={kitchen:'Bếp',bar:'Bar'};
  const e=v=>S.fn.esc(String(v??''));
  const money=n=>new Intl.NumberFormat('vi-VN').format(BigInt(n||0))+' ₫';
  let stateCache={};
  function state(){
    if(stateCache.store!==S.state.store.id)stateCache={store:S.state.store.id,seq:0, focus:'all',product:[]};
    return stateCache;
  }
  const base=s=>'/api/stores/'+encodeURIComponent(s.store);
  const manager=()=>['owner','manager'].includes(S.state.store.role);
  S.fn.loadDining=async function(){
    const s=state(),tag=++s.seq; s.loading=true; s.error='';
    if(!s.data&&S.state.page==='dining')S.fn.render();
    try{
      const d=await S.fn.apiRequest(base(s)+'/dining');
      if(state()===s&&tag===s.seq) s.data=d;
    }catch(err){if(state()===s&&tag===s.seq)s.error=err.message;}
    finally{if(state()===s&&tag===s.seq){s.loading=false;if(S.state.page==='dining')S.fn.render();}}
  };
  function form(kind, sid, content, lid=''){
    return `<form data-dining='${e(kind)}' data-service='${e(sid)}' data-line='${e(lid)}' class='lodging-form'>${content}</form>`;
  }
  const btn=(label,main=false)=>`<button type='submit' class='btn ${main?'btn-primary':'btn-secondary'}'>${e(label)}</button>`;
  function lineControls(x,sid){
    const target={sent:'preparing',preparing:'ready',ready:'served'}[x.state];
    const attempt=`<input type='hidden' name='attempt' value='${e(x.remake_count||0)}'>`;
    const next=target?form('line',sid,attempt+`<input type='hidden' name='state' value='${target}'>`+btn(action[target]),x.id):'';
    const canVoid=manager()&&S.state.store.effectivePermissions?.void_or_return_order;
    const cancel=!x.paid_quantity&&(x.state==='draft'||(x.state==='sent'&&canVoid))?
      `<details><summary>Hủy món</summary>${form('line',sid,attempt+`<input type='hidden' name='state' value='cancelled'><label>Lý do<input name='reason' required maxlength='240'></label>`+btn('Xác nhận hủy món'),x.id)}</details>`:'';
    const remedy=!x.paid_quantity&&canVoid&&['preparing','ready','served'].includes(x.state)?
      `<details><summary>Xử lý món đã chế biến</summary><div data-remedy-panel>${form('remedy-open',sid,btn('Mở xử lý làm lại / hủy'),x.id)}</div></details>`:'';
    const refundable=Number(x.paid_quantity||0)-Number(x.refunded_quantity||0);
    const refund=refundable>0&&canVoid?
      `<details><summary>Hoàn tiền món đã thu</summary>${form('refund-paid',sid,`<label>Số phần hoàn<input name='quantity' type='number' min='1' max='${e(refundable)}' value='1' required></label><label>Phương thức<select name='method'><option value='cash'>Tiền mặt</option><option value='bank_transfer'>Chuyển khoản</option></select></label><label>Lý do<input name='reason' required maxlength='240'></label>`+btn('Xác nhận hoàn tiền'),x.id)}</details>`:'';
    return next+cancel+remedy+refund;
  }
  function remedyForm(info,warehouses,sid,lid){
    const canRecord=info.items.length>0&&warehouses.length>0;
    const options=warehouses.map(w=>`<option value='${e(w.id)}'>${e(w.name)}</option>`).join('');
    const itemFields=info.items.map((item,i)=>`<label>${e(item.name)} (${e(item.unit)}) · tối đa ${e(item.quantity)}
      <input aria-label='${e(item.name)}' data-remedy-item='${i}' name='waste.${e(item.productId)}' data-unit='${e(item.unit)}'
        type='number' min='0' max='${e(item.quantity)}' step='0.001' required value='${info.items.length<=20?e(item.quantity):'0'}'></label>`).join('');
    return form('remedy',sid,`<input type='hidden' name='version' value='${e(info.version)}'>
      <p>Xử lý cả ${e(info.quantity)} phần của dòng chưa thu tiền.</p>
      <label>Cách xử lý<select name='action' required><option value=''>Chọn cách xử lý</option><option value='remake'>Làm lại, không thu thêm</option><option value='cancel'>Hủy món, bỏ khỏi số phải thu</option></select></label>
      <label>Lý do<input name='reason' required maxlength='240'></label>
      <label>Hao hụt thực tế<select name='wasteMode' required><option value=''>Xác nhận hao hụt</option><option value='none'>Không phát sinh hao hụt</option>${canRecord?"<option value='record'>Ghi lượng thực tế đã bỏ</option>":''}</select></label>
      ${canRecord?`<fieldset data-remedy-waste hidden disabled><legend>Đối chiếu lượng bỏ với định lượng đã giữ</legend>
        <label>Kho xuất hao hụt<select name='warehouseId' required><option value=''>Chọn kho</option>${options}</select></label>
        <p>Điền lượng thực tế. Đặt 0 cho nguyên liệu còn dùng được. Tối đa 20 dòng có số lượng khác 0.</p>${itemFields}</fieldset>`:
        '<p>Không có định lượng gắn với dòng hoặc không có quyền ghi kho. Nếu có hao hụt, quản lý có thể ghi phiếu riêng trong mục nguyên liệu.</p>'}
      ${btn('Xác nhận xử lý món',true)}`,lid);
  }
  function recipeRow(x={},list=[]){
    const found=new Map(list.map(p=>[p.id,p]));
    if(x.id&&!found.has(x.id))found.set(x.id,x);
    const options=[...found.values()].map(p=>`<option value='${e(p.id)}'${p.id===x.id?' selected':''}>${e(p.name)} · ${e(p.unit)}</option>`).join('');
    const q=x.milli?String(BigInt(x.milli)/1000n)+'.'+String(BigInt(x.milli)%1000n).padStart(3,'0'):'';
    return `<div class='lodging-form' data-recipe-row><label>Nguyên liệu (đơn vị kho)<select name='ingredient' required><option value=''>Chọn nguyên liệu</option>${options}</select></label>
      <label>Lượng cho 1 phần<input name='quantity' required type='number' min='0.001' step='0.001' max='9999999.999' value='${e(q)}'></label>
      <button type='button' class='btn btn-secondary' data-recipe-remove>Bỏ dòng</button></div>`;
  }
  function renderRecipes(s){
    if(!manager())return '';
    const open=s.recipeOpen?' open':'';
    const dishOptions=(s.recipeProducts||[]).filter(p=>!p.inventory_tracked&&!p.serial_tracked&&!p.batch_tracked||p.id===s.recipe?.productId)
      .map(p=>`<option value='${e(p.id)}'>${e(p.name)}</option>`).join('');
    const r=s.recipe,list=s.recipeStock||[];
    return `<section class='panel lodging-box'><details data-recipe-panel${open}><summary>Định lượng nguyên liệu</summary>
      <p>Chọn món không theo dõi tồn thành phẩm. Tồn nguyên liệu trừ theo số phần đã thu tại kho đang chọn, không trừ khi gửi món.</p>
      ${form('recipe-find','',`<label>Tìm món pha chế<input name='query' maxlength='80' value='${e(s.recipeQuery||'')}'></label>`+btn('Tìm món pha chế'))}
      ${dishOptions?form('recipe-open','',`<label>Món cần định lượng<select name='productId' required>${dishOptions}</select></label>`+btn('Mở công thức')):(s.recipeSearched?'<p>Chưa tìm thấy món đang bán không theo dõi tồn thành phẩm.</p>':'')}
      ${r?`<h3>${e(r.name)} · phiên bản ${e(r.version)}</h3>`+form('recipe-save','',
        `<p>Nhập lượng theo đơn vị kho của từng nguyên liệu (ví dụ kg hoặc lít). Món đã ghi vào bàn giữ phiên bản cũ.</p>
        <div class='lodging-form'><label>Tìm nguyên liệu trong kho<input name='ingredientQuery' maxlength='80' value='${e(s.recipeStockQuery||'')}'></label>
        <button type='button' class='btn btn-secondary' data-recipe-search>Tìm nguyên liệu</button></div>
        <p data-recipe-lookup role='status'></p>
        <div data-recipe-rows>${r.components.map(x=>recipeRow(x,list)).join('')}</div>
        <button type='button' class='btn btn-secondary' data-recipe-add>Thêm dòng nguyên liệu</button>
        ${btn('Lưu công thức',true)}`):''}
      </details></section>`;
  }
  const fetchRecipeProducts=(s,query)=>{
    const q=new URLSearchParams({q:query||'',status:'active',limit:'35'});
    return S.fn.apiRequest(base(s)+'/products?'+q);
  };
  document.addEventListener('click',async ev=>{
    const el=ev.target?.closest?.('[data-recipe-remove],[data-recipe-add],[data-recipe-search]');
    if(!el||S.state.page!=='dining')return;
    const f=el.closest('form'),s=state(),rows=f.querySelector('[data-recipe-rows]'),msg=f.querySelector('[data-recipe-lookup]');
    if(el.hasAttribute('data-recipe-remove')){el.closest('[data-recipe-row]').remove();return;}
    if(el.hasAttribute('data-recipe-add')){
      if(rows.children.length>=20){msg.textContent='Tối đa 20 nguyên liệu.';return;}
      rows.insertAdjacentHTML('beforeend',recipeRow({},s.recipeStock||[]));
      return;
    }
    const query=f.elements.ingredientQuery.value;
    el.disabled=true;
    try{
      const d=await fetchRecipeProducts(s,query);
      if(state()!==s||!f.isConnected)return;
      s.recipeStock=(d.products||[]).filter(x=>x.inventory_tracked&&!x.serial_tracked&&!x.batch_tracked);
      s.recipeStockQuery=query;
      for(const select of rows.querySelectorAll('select')){
        const option=select.selectedOptions[0];
        const selected=option.value?{id:option.value,name:option.textContent,unit:''}:{};
        const known=s.recipeStock.find(x=>x.id===selected.id)||s.recipe?.components.find(x=>x.id===selected.id);
        const holder=document.createElement('div');
        holder.innerHTML=recipeRow(known||selected,s.recipeStock);
        const next=holder.querySelector('select');
        if(!known&&selected.id)next.selectedOptions[0].textContent=selected.name;
        select.replaceWith(next);
      }
      if(!rows.children.length&&s.recipeStock.length)rows.insertAdjacentHTML('beforeend',recipeRow({},s.recipeStock));
      msg.textContent=s.recipeStock.length?s.recipeStock.length+' nguyên liệu phù hợp.':'Không tìm thấy nguyên liệu theo dõi tồn thông thường.';
    }catch(err){if(f.isConnected)msg.textContent=err.message;}
    finally{el.disabled=false;}
  });
  const wasteReasons=[['spill','Đổ / vỡ'],['prep_error','Pha hoặc chế biến sai'],['expired','Hết hạn'],['staff_meal','Món dùng nội bộ'],['other','Lý do khác']];
  function wasteRow(products){
    return `<div class='lodging-form' data-waste-row><label>Nguyên liệu<select name='ingredient' required>
        <option value=''>Chọn nguyên liệu</option>${products.map(p=>`<option value='${e(p.id)}' data-unit='${e(p.unit)}'>${e(p.name)} · ${e(p.unit)}</option>`).join('')}</select></label>
      <label>Lượng bỏ theo đơn vị kho<input name='quantity' type='number' min='0.001' step='0.001' required></label>
      <button type='button' class='btn btn-secondary' data-waste-remove>Bỏ dòng</button></div>`;
  }
  function renderWaste(s){
    if(!manager()||!S.state.store.effectivePermissions?.edit_products)return '';
    const current=s.wasteData?.warehouse;
    const warehouses=(s.wasteWarehouses||[]).map(w=>`<option value='${e(w.id)}'${current?.id===w.id?' selected':''}>${e(w.name)}</option>`).join('');
    const list=s.wasteData?.entries.map(entry=>`<li><strong>${e(entry.reasonLabel)}</strong> · ${e(S.fn.humanDate(entry.occurredAt,true))}
      · Phiếu ${e(entry.id.slice(0,8))}${entry.note?' · '+e(entry.note):''}<ul>${entry.items.map(x=>`<li>${e(x.name)}: −${e(x.quantity)} ${e(x.unit)} · còn ${e(x.onHand)}</li>`).join('')}</ul></li>`).join('');
    return `<section class='panel lodging-box'><details data-waste-panel${s.wasteOpen?' open':''}><summary>Ghi hao hụt nguyên liệu</summary>
      <p>Ghi số lượng thực tế đã bỏ. Chỉ trừ kho, không tạo đơn bán hay phiếu thu chi.</p>
      ${warehouses?form('waste-warehouse','',`<label>Kho<select name='warehouseId' required>${warehouses}</select></label>`+btn('Chọn kho / xem lịch sử')):
        form('waste-load','',btn('Tải danh sách kho'))}
      ${current?`<h3>Ghi tại ${e(current.name)}</h3>`+form('waste-save','',`
        <label>Lý do<select name='reason' required><option value=''>Chọn lý do</option>
          ${wasteReasons.map(([id,label])=>`<option value='${id}'>${e(label)}</option>`).join('')}</select></label>
        <label>Ghi chú<input name='note' maxlength='240'></label>
        <div class='lodging-form'><label>Tìm hàng trong kho<input name='wasteQuery' maxlength='80'></label><button type='button' class='btn btn-secondary' data-waste-search>Tìm nguyên liệu hao hụt</button></div>
        <p data-waste-lookup role='status'></p><div data-waste-rows></div>
        <button type='button' class='btn btn-secondary' data-waste-add>Thêm dòng hao hụt</button>
        ${btn('Ghi phiếu hao hụt',true)}`)+`<h3>25 phiếu gần nhất tại ${e(current.name)}</h3>${list?'<ul>'+list+'</ul>':'<p>Kho chưa có phiếu hao hụt.</p>'}`:''}
      </details></section>`;
  }
  document.addEventListener('click',async ev=>{
    const el=ev.target?.closest?.('[data-waste-remove],[data-waste-add],[data-waste-search]');
    if(!el||S.state.page!=='dining')return;
    const f=el.closest('form'),s=state(),rows=f.querySelector('[data-waste-rows]'),msg=f.querySelector('[data-waste-lookup]');
    if(el.hasAttribute('data-waste-remove')){el.closest('[data-waste-row]').remove();return;}
    if(el.hasAttribute('data-waste-add')){
      if(rows.children.length>=20){msg.textContent='Tối đa 20 nguyên liệu.';return;}
      if(!s.wasteProducts?.length){msg.textContent='Tìm nguyên liệu trước khi thêm dòng.';return;}
      rows.insertAdjacentHTML('beforeend',wasteRow(s.wasteProducts));return;
    }
    el.disabled=true;
    try{
      const q=new URLSearchParams({q:f.elements.wasteQuery.value,status:'active',limit:'35',warehouseId:s.wasteData.warehouse.id});
      const response=await S.fn.apiRequest(base(s)+'/products?'+q);
      if(state()!==s||!f.isConnected)return;
      s.wasteProducts=(response.products||[]).filter(p=>p.inventory_tracked&&!p.serial_tracked&&!p.batch_tracked);
      if(s.wasteProducts.length){
        if(!rows.children.length)rows.insertAdjacentHTML('beforeend',wasteRow(s.wasteProducts));
        else for(const select of rows.querySelectorAll('select[name=ingredient]')){
          const selected=select.selectedOptions[0];
          const temp=document.createElement('div');temp.innerHTML=wasteRow(s.wasteProducts);
          const newSelect=temp.querySelector('select');
          if(selected?.value&&![...newSelect.options].some(o=>o.value===selected.value))newSelect.append(selected.cloneNode(true));
          newSelect.value=selected?.value||'';
          select.replaceWith(newSelect);
        }
      }
      msg.textContent=s.wasteProducts.length?s.wasteProducts.length+' nguyên liệu phù hợp.':'Không tìm thấy hàng phù hợp.';
    }catch(err){if(f.isConnected)msg.textContent=err.message;}
    finally{el.disabled=false;}
  });
  function menuProductOptions(list,chosen={}){
    const found=new Map(list.map(p=>[p.id,p.name]));
    if(chosen.productId&&!found.has(chosen.productId))found.set(chosen.productId,chosen.productName||'SKU không khả dụng');
    return "<option value=''>Không liên kết SKU</option>"+[...found].map(([id,name])=>
      `<option value='${e(id)}'${id===chosen.productId?' selected':''}>${e(name)}</option>`).join('');
  }
  function renderChoice(choice,list){
    return `<div class='lodging-form' data-menu-choice><label>Tên lựa chọn<input data-choice-label maxlength='60' required value='${e(choice.label||'')}'></label>
      <label>SKU liên kết<select data-choice-product>${menuProductOptions(list,choice)}</select></label>
      <button type='button' class='btn btn-secondary' data-menu-action='remove-choice'>Bỏ lựa chọn</button></div>`;
  }
  function renderMenuGroup(group,list){
    const kinds=[['size','Kích cỡ'],['single','Chọn một (ví dụ đường, đá)'],['multiple','Chọn nhiều topping']];
    return `<fieldset data-menu-group><legend>Nhóm tùy chọn</legend><div class='lodging-form'>
      <label>Tên nhóm<input data-group-label maxlength='60' required value='${e(group.name||'')}'></label>
      <label>Loại nhóm<select data-group-kind>${kinds.map(([k,n])=>`<option value='${k}'${(group.kind||'single')===k?' selected':''}>${n}</option>`).join('')}</select></label>
      <label>Tối thiểu<input data-group-min type='number' min='0' max='8' required value='${e(group.min??1)}'></label>
      <label>Tối đa<input data-group-max type='number' min='1' max='8' required value='${e(group.max??1)}'></label></div>
      <div data-menu-choices>${(group.choices||[{}]).map(x=>renderChoice(x,list)).join('')}</div>
      <button type='button' class='btn btn-secondary' data-menu-action='choice'>Thêm lựa chọn</button>
      <button type='button' class='btn btn-secondary' data-menu-action='remove-group'>Bỏ nhóm</button>
      </fieldset>`;
  }
  function renderMenus(s){
    if(!manager()||!S.state.store.effectivePermissions?.edit_products)return '';
    const m=s.menuEditor,options=(s.menuRoots||[]).map(x=>`<option value='${e(x.id)}'${x.id===m?.productId?' selected':''}>${e(x.name)}</option>`).join('');
    return `<section class='panel lodging-box'><details data-menu-panel${s.menuOpen?' open':''}><summary>Cấu hình kích cỡ, đường/đá và topping</summary>
      <p>Kích cỡ dùng SKU món thực tế. Topping dùng SKU cộng thêm, lấy giá và định lượng từ SKU. Đường/đá có thể là lựa chọn chỉ ghi cho bếp.</p>
      ${form('menu-find','',`<label>Tìm món gốc<input name='query' maxlength='80' value='${e(s.menuQuery||'')}'></label>`+btn('Tìm món gốc'))}
      ${options?form('menu-open','',`<label>Món gốc<select name='productId' required>${options}</select></label>`+btn('Mở cấu hình món')):s.menuSearched?'<p>Không tìm thấy món đang bán.</p>':''}
      ${m?`<h3>${e(m.name)} · cấu hình v${e(m.version)}</h3>`+form('menu-save','',`
        <div class='lodging-form'><label>Tìm SKU kích cỡ/topping<input name='skuQuery' maxlength='80'></label>
        <button type='button' class='btn btn-secondary' data-menu-action='search'>Tìm SKU liên kết</button></div>
        <p data-menu-status role='status'></p>
        <div data-menu-groups>${m.groups.map(g=>renderMenuGroup(g,s.menuSKUs||[])).join('')}</div>
        <button type='button' class='btn btn-secondary' data-menu-action='group'>Thêm nhóm tùy chọn</button>${btn('Lưu cấu hình món',true)}`):''}
      </details></section>`;
  }
  document.addEventListener('click',async ev=>{
    const el=ev.target?.closest?.('[data-menu-action]');
    if(!el||S.state.page!=='dining')return;
    const s=state(),f=el.closest('form'),groups=f.querySelector('[data-menu-groups]'),msg=f.querySelector('[data-menu-status]'),action=el.dataset.menuAction;
    if(action==='remove-group'){el.closest('[data-menu-group]').remove();return;}
    if(action==='remove-choice'){el.closest('[data-menu-choice]').remove();return;}
    if(action==='group'){
      if(groups.children.length>=8){msg.textContent='Tối đa 8 nhóm.';return;}
      groups.insertAdjacentHTML('beforeend',renderMenuGroup({},s.menuSKUs||[]));return;
    }
    if(action==='choice'){
      const list=el.closest('[data-menu-group]').querySelector('[data-menu-choices]');
      if(list.children.length>=16){msg.textContent='Tối đa 16 lựa chọn.';return;}
      list.insertAdjacentHTML('beforeend',renderChoice({},s.menuSKUs||[]));return;
    }
    if(action!=='search')return;
    el.disabled=true;
    try{
      const v=await fetchRecipeProducts(s,f.elements.skuQuery.value);
      if(state()!==s||!f.isConnected)return;
      const map=new Map((s.menuSKUs||[]).map(p=>[p.id,p]));
      const matches=(v.products||[]).filter(x=>!x.serial_tracked);
      for(const p of matches)map.set(p.id,p);
      s.menuSKUs=[...map.values()].slice(-200);
      for(const select of groups.querySelectorAll('[data-choice-product]')){
        select.innerHTML=menuProductOptions(s.menuSKUs,{productId:select.value,productName:select.selectedOptions[0]?.textContent});
      }
      msg.textContent=matches.length?matches.length+' SKU phù hợp.':'Không tìm thấy SKU phù hợp.';
    }catch(err){if(f.isConnected)msg.textContent=err.message;}
    finally{el.disabled=false;}
  });
  const menuText=x=>(x.menu_detail||[]).map(g=>g.group+': '+g.choices.join(', ')).join(' · ');
  const unitPrice=x=>x.unit_total_vnd??x.unit_vnd;
  function menuPicking(menu){
    return menu.groups.map(g=>{
      const required=g.min>0?' · bắt buộc':'';
      if(g.kind==='multiple')return `<fieldset data-order-group data-min='${g.min}' data-max='${g.max}'>
        <legend>${e(g.name)} (chọn ${g.min}–${g.max})</legend>${g.choices.map(o=>`<label><input type='checkbox' name='menuChoice' value='${e(o.id)}' data-add-price='${e(o.price)}'${o.available?'':' disabled'}> ${e(o.label)} · +${e(money(o.price))}${o.available?'':' · hết bán'}</label>`).join('')}</fieldset>`;
      return `<label>${e(g.name+required)}<select name='menuChoice' aria-label='${e(g.name+required)}'${g.min?' required':''} data-${g.kind==='size'?'base':'add'}-group>
       <option value=''>${g.min?'Chọn '+e(g.name):'Không chọn'}</option>${g.choices.map(o=>`<option value='${e(o.id)}' data-price='${e(o.price)}'${o.available?'':' disabled'}>${e(o.label)}${o.productId?' · '+(g.kind==='size'?'':'+')+e(money(o.price)):''}${o.available?'':' · hết bán'}</option>`).join('')}</select></label>`;
    }).join('');
  }
  function showMenuEstimate(f){
    const label=f.querySelector('[data-menu-estimate]');
    if(!label)return;
    const size=f.querySelector('[data-base-group]')?.selectedOptions[0];
    if(size&&!size.value){label.textContent='Chọn kích cỡ để xem giá.';return;}
    let total=BigInt(size?.dataset.price||label.dataset.base);
    for(const v of f.querySelectorAll('[data-add-group],input[data-add-price]:checked'))total+=BigInt(v.dataset.addPrice||v.selectedOptions?.[0]?.dataset.price||0);
    label.textContent='Giá dự kiến mỗi phần: '+money(total);
  }
  document.addEventListener('change',async ev=>{
    const input=ev.target,f=input?.closest?.("form[data-dining='line-add']");
    const remedy=input?.closest?.("form[data-dining='remedy']");
    if(remedy&&input.name==='wasteMode'){
      const field=remedy.querySelector('[data-remedy-waste]');
      if(field)field.disabled=field.hidden=input.value!=='record';
      return;
    }
    if(!f||S.state.page!=='dining')return;
    if(input.name!=='productId'){
      if(input.name==='menuChoice')showMenuEstimate(f);
      return;
    }
    const box=f.querySelector('[data-menu-picks]'),button=f.querySelector('button[type=submit]'),s=state();
    const seq=String(Number(f.dataset.menuSequence||0)+1);
    f.dataset.menuSequence=seq;delete f.dataset.menuVersion;
    box.textContent=input.value?'Đang tải tùy chọn món…':'';
    button.disabled=Boolean(input.value);
    if(!input.value)return;
    try{
      const {menu}=await S.fn.apiRequest(base(s)+'/dining/menu/'+encodeURIComponent(input.value));
      if(!f.isConnected||state()!==s||f.dataset.menuSequence!==seq)return;
      f.dataset.menuVersion=menu.version;
      box.innerHTML=menuPicking(menu)+(menu.groups.length?`<p data-menu-estimate data-base='${e(menu.price)}'></p>`:'');
      showMenuEstimate(f);
      button.disabled=false;
    }catch(err){if(f.isConnected&&f.dataset.menuSequence===seq)box.textContent=err.message+' Chọn lại món để thử lại.';}
  });
  document.addEventListener('toggle',ev=>{
    if(ev.target?.matches?.('[data-menu-panel]')&&ev.target.isConnected&&S.state.page==='dining')state().menuOpen=ev.target.open;
    if(ev.target?.matches?.('[data-waste-panel]')&&ev.target.isConnected&&S.state.page==='dining')state().wasteOpen=ev.target.open;
    if(ev.target?.matches?.('[data-recipe-panel]')&&ev.target.isConnected&&S.state.page==='dining')state().recipeOpen=ev.target.open;
  },true);
  S.fn.renderDining=function(){
    const s=state(),d=s.data;
    const head="<header class='page-heading'><h1>Phục vụ bàn</h1><p>Quản lý bàn và chuyển món đến bar hoặc bếp. Chốt phiên khi mọi món tính tiền đã phục vụ.</p></header>";
    if(!d)return head+`<section class='panel'><p role='status'>${e(s.error||(s.loading?'Đang tải bàn…':'Chưa tải bàn.'))}</p>${form('reload','',btn('Tải lại'))}</section>`;
    const areas=manager()?`<section class='panel lodging-box'><h2>Thêm bàn</h2>${form('table','',"<label>Khu vực<input name='area' required maxlength='80'></label><label>Tên bàn<input name='label' required maxlength='40'></label><label>Sức chứa<input name='capacity' type='number' required min='1' max='100' value='4'></label>"+btn('Thêm bàn',true))}</section>`:'';
    const open=new Map(d.services.filter(v=>v.state==='open'&&v.table_id).map(v=>[v.table_id,v]));
    const tableView=new Map(d.tables.map(t=>[t.id,t]));
    const unavailable=new Set(d.unavailableProductIds||[]);
    const options=s.product.map(p=>`<option value='${e(p.id)}'>${e(p.name)} · ${e(money(p.sale_price_vnd))}${unavailable.has(p.id)?' · [Hết món]':''}</option>`).join('');
    const tenderFields=(cash)=>`<label>Tiền mặt đã nhận (₫)<input name='cashReceived' type='number' min='0' step='1' required value='${e(cash)}'></label>
      <label>Chuyển khoản đã nhận (₫)<input name='bankReceived' type='number' min='0' step='1' required value='0'></label>`;
    const renderServiceCard=(a,title,move,merge)=>{
      const lines=d.lines.filter(l=>l.service_id===a.id);
      const sell=lines.filter(l=>l.state!=='cancelled');
      const pending=sell.filter(l=>l.quantity-l.paid_quantity>0);
      const served=pending.filter(l=>l.state==='served');
      const bills=(d.settlements||[]).filter(x=>x.service_id===a.id);
      let subtotal=0n;
      for(const x of pending)subtotal+=BigInt(unitPrice(x))*BigInt(x.quantity-x.paid_quantity);
      const ready=pending.length&&pending.every(x=>x.state==='served');
      const split=served.length?`<details><summary>Tách hóa đơn theo món</summary>${form('pay-split',a.id,
        `<input type='hidden' name='version' value='${e(a.version)}'>
        ${served.map(x=>`<label>${e(x.item_name)}${menuText(x)?' · '+e(menuText(x)):''} (còn ${e(x.quantity-x.paid_quantity)} phần)<input type='number' name='portion.${e(x.id)}' data-unit='${e(unitPrice(x))}' min='0' max='${e(x.quantity-x.paid_quantity)}' step='1' value='0' required></label>`).join('')}
        <p data-dining-split-total>Tổng phần chọn: 0 ₫</p>`+tenderFields(0)+btn('Thu phần món đã chọn',true))}</details>`:'';
      const equalSplit=subtotal>0n?`<details><summary>Chia đều tiền bàn</summary><div class='lodging-form'><label>Số người chia<input type='number' min='2' max='50' value='2' data-equal-split-ways data-total='${e(subtotal)}'></label><p data-equal-split-output>${e('2 người: '+money(subtotal/2n)+(subtotal%2n?' (lẻ '+money(subtotal%2n)+')':''))}</p></div></details>`:'';
      const extraTools=`<details><summary>Tạm tính · Phụ thu · In bar · QR</summary>
        ${form('fees',a.id,`<label>Phụ thu phục vụ/phòng (₫)<input name='serviceFeeVnd' type='number' min='0' value='${e(a.service_fee_vnd||0)}'></label><label>Phí bao bì/cốc (₫)<input name='packagingFeeVnd' type='number' min='0' value='${e(a.packaging_fee_vnd||0)}'></label>`+btn('Lưu phụ thu'))}
        <div class='lodging-form'>${form('proforma',a.id,btn('Xem phiếu tạm tính'))}${form('reprint-bar',a.id,btn('In lại phiếu bar'))}${form('qr-token',a.id,btn('Tạo link QR gọi món'))}</div>
        ${a.qr_token?`<p class='muted'>QR khách: <code>/api/public/dining-qr/${e(a.qr_token)}</code></p>`:''}
      </details>`;
      return `<article class='lodging-room'>${title}<p>${e(a.party_size)} khách · Đang phục vụ${a.queue_number?' · Số thứ tự #'+e(a.queue_number):''}</p>${move}${merge}
      ${form('search',a.id,`<label>Tìm món đã có trong danh mục<input name='query' value='${e(s.query||'')}' maxlength='80'></label>`+btn('Tìm món'))}
      ${options?form('line-add',a.id,`<label>Món<select name='productId' required><option value=''>Chọn món</option>${options}</select></label><div data-menu-picks></div><label>Số phần<input type='number' name='quantity' value='1' required min='1' max='999'></label><label>Trạm<select name='station'><option value='kitchen'>Bếp</option><option value='bar'>Bar</option></select></label><label>Đợt món<select name='courseName'><option value='main'>Món chính</option><option value='starter'>Khai vị</option><option value='dessert'>Tráng miệng</option><option value='drink'>Đồ uống</option></select></label><label>Ghế / vị trí (tùy chọn)<input name='seatLabel' maxlength='40'></label><label>Dị ứng / lưu ý (tùy chọn)<input name='allergyNote' maxlength='160'></label><label>Trọng lượng gram (nếu bán theo cân)<input name='weightGrams' type='number' min='1' max='500000'></label><label>Ghi chú (tùy chọn)<input name='note' maxlength='240'></label>`+btn('Thêm món',true)):(s.queried?"<p>Không tìm thấy món phù hợp.</p>":"")}
      <ul>${lines.map(x=>`<li><strong>${e(x.item_name)} × ${x.quantity}</strong> · ${e(stations[x.station])} · ${e(status[x.state])}${x.course_name&&x.course_name!=='main'?' · '+e(x.course_name):''}${x.seat_label?' · Ghế '+e(x.seat_label):''}${x.allergy_note?' · Dị ứng: '+e(x.allergy_note):''}${x.weight_grams?' · '+e(x.weight_grams)+'g':''}${x.remake_count?' · Làm lại lần '+e(x.remake_count):''}${x.has_recipe?' · Định lượng v'+e(x.recipe_version):''}${menuText(x)?' · '+e(menuText(x)):''}${x.note?' · '+e(x.note):''}${x.cancel_reason?' · '+e(x.cancel_reason):''}${x.paid_quantity?' · Đã thu '+e(x.paid_quantity)+'/'+e(x.quantity):''}${x.refunded_quantity?' · Đã hoàn '+e(x.refunded_quantity):''}
        ${lineControls(x,a.id)}</li>`).join('')}</ul>
      ${sell.some(x=>x.state==='draft')?form('send',a.id,btn('Gửi món mới',true)):''}
      ${!sell.some(x=>x.state!=='draft')?form('cancel',a.id,btn('Hủy phiên bàn')):''}
      <p><strong>Còn phải thu: ${e(money(subtotal))}</strong></p>
      ${ready?form('pay',a.id,`<input type='hidden' name='version' value='${e(a.version)}'>`+tenderFields(subtotal)+btn('Thu tiền và đóng bàn',true)):
        (!pending.length&&bills.length?form('close-paid',a.id,`<input type='hidden' name='version' value='${e(a.version)}'>`+btn('Đóng bàn không thu thêm',true)):'<p>Phục vụ xong món để đóng bàn.</p>')}
      ${equalSplit}${split}${extraTools}
      </article>`;
    };
    const cards=d.tables.map(t=>{
      const a=open.get(t.id);
      const title=`<h3>${e(t.area)} · ${e(t.label)}</h3>`;
      if(!a)return `<article class='lodging-room'>${title}<p>Bàn trống · ${e(t.capacity)} khách</p>${form('open','',`<input type='hidden' name='tableId' value='${e(t.id)}'><label>Số khách<input name='partySize' type='number' min='1' max='${e(t.capacity)}' value='1' required></label>`+btn('Mở bàn',true))}</article>`;
      const bills=(d.settlements||[]).filter(x=>x.service_id===a.id);
      const moveTargets=d.tables.filter(x=>x.id!==t.id&&x.capacity>=a.party_size&&!open.has(x.id));
      const move=moveTargets.length?form('move',a.id,`<label>Chuyển sang bàn<select name='tableId' required>${moveTargets.map(x=>`<option value='${e(x.id)}'>${e(x.area)} · ${e(x.label)}</option>`).join('')}</select></label>`+btn('Chuyển bàn')):'';
      const mergeTargets=!bills.length?d.tables.filter(x=>{
        const dest=open.get(x.id);
        return dest&&dest.id!==a.id&&x.capacity>=dest.party_size+a.party_size&&!(d.settlements||[]).some(y=>y.service_id===dest.id);
      }):[];
      const merge=mergeTargets.length?form('merge',a.id,`<input type='hidden' name='sourceVersion' value='${e(a.version)}'>
        <label>Gộp vào bàn<select name='targetServiceId' required>${mergeTargets.map(x=>{
          const dest=open.get(x.id);return `<option value='${e(dest.id)}' data-version='${e(dest.version)}'>${e(x.area)} · ${e(x.label)}</option>`;
        }).join('')}</select></label>`+btn('Gộp bàn')):'';
      return renderServiceCard(a,title,move,merge);
    }).join('');
    const takeawayOpen=d.services.filter(v=>v.state==='open'&&v.service_kind==='takeaway');
    const takeawayBox=`<section class='panel lodging-box'><h2>Mang đi / Quầy</h2>${form('open-takeaway','',"<label>Tên quầy / khách<input name='counterLabel' required maxlength='60' value='Mang đi'></label><label>Số khách<input name='partySize' type='number' min='1' max='20' value='1' required></label>"+btn('Mở đơn mang đi',true))}<div class='lodging-rooms'>${takeawayOpen.map(a=>renderServiceCard(a,`<h3>Mang đi${a.queue_number?' #'+e(a.queue_number):''} · ${e(a.counter_label||'Quầy')}</h3>`,'','')).join('')}</div></section>`;
    const resPanel=`<section class='panel lodging-box'><details><summary>Đặt bàn theo giờ · Danh sách chờ · Cọc bàn</summary>
      ${form('res-create','',`<label>Tên khách<input name='customerName' required maxlength='80'></label><label>SĐT<input name='customerPhone' maxlength='30'></label><label>Số khách<input name='partySize' type='number' min='1' max='100' value='2' required></label><label>Bàn dự kiến<select name='tableId'><option value=''>Chờ / chưa chọn bàn</option>${d.tables.map(t=>`<option value='${e(t.id)}'>${e(t.area)} · ${e(t.label)}</option>`).join('')}</select></label><label>Cọc (₫)<input name='depositVnd' type='number' min='0' value='0'></label>`+btn('Tạo lịch đặt bàn',true))}
      ${form('res-load','',btn('Tải danh sách đặt bàn'))}
      ${s.resData?`<ul>${(s.resData.reservations||[]).map(r=>`<li><strong>${e(r.customer_name)}</strong> (${e(r.party_size)} khách) · ${e(r.status)}${r.deposit_vnd&&r.deposit_vnd!=='0'?' · Cọc '+e(money(r.deposit_vnd)):''}</li>`).join('')}</ul>`:''}
    </details></section>`;
    const queues=Object.keys(stations).map(k=>`<section class='lodging-room'><h3>${e(stations[k])}</h3><ul>${
      d.lines.filter(l=>l.station===k&&['sent','preparing','ready'].includes(l.state)).map(x=>{
        const svc=d.services.find(v=>v.id===x.service_id);
        const tab=tableView.get(svc?.table_id);
        const place=tab?.label||svc?.counter_label||'Mang đi';
        return `<li><strong>${e(place)} · ${e(x.item_name)} × ${x.quantity}</strong> · ${e(status[x.state])}${x.seat_label?' · Ghế '+e(x.seat_label):''}${x.remake_count?' · Làm lại lần '+e(x.remake_count):''}${menuText(x)?' · '+e(menuText(x)):''}${x.note?' · '+e(x.note):''}${lineControls(x,x.service_id)}</li>`;
      }).join('')}</ul></section>`).join('');
    const settled=new Set((d.settlements||[]).map(v=>v.service_id));
    const serviceById=new Map(d.services.map(v=>[v.id,v]));
    const recent=(d.settlements||[]).map(v=>{
      const text=v.lines.map(x=>e(x.item_name)+' × '+e(x.quantity)+(menuText(x)?' · '+e(menuText(x)):'')).join(', ');
      const svc=serviceById.get(v.service_id);
      const place=tableView.get(svc?.table_id)?.label||svc?.counter_label||'Mang đi';
      return `<li><strong>${e(place)} · ${e(v.order_number)}</strong> · ${e(money(v.total_vnd))} · ${text}${v.status==='voided'?' · Đơn đã hủy':''}</li>`;
    }).join('')+d.services.filter(v=>v.state==='closed'&&!settled.has(v.id)).map(v=>`<li>${e(tableView.get(v.table_id)?.label||v.counter_label||'Mang đi')} · ${e(v.order_number)}</li>`).join('');
    const remedyHistory=(d.remedies||[]).map(x=>`<li><strong>${x.action==='remake'?'Làm lại':'Hủy'} · ${e(x.itemName)} × ${e(x.quantity)}</strong> · ${e(x.reason)} · ${x.wasteId?'Phiếu hao hụt '+e(x.wasteId.slice(0,8)):'Không ghi hao hụt'} · ${e(S.fn.humanDate(x.occurredAt,true))}</li>`).join('');
    return head+`<p role='status'>${e(s.error)}</p>${form('reload','',btn('Làm mới bàn và trạm'))}${areas}${resPanel}${takeawayBox}${renderRecipes(s)}${renderMenus(s)}${renderWaste(s)}
      <section class='panel lodging-box'><h2>Bàn theo khu vực</h2><div class='lodging-rooms'>${cards||'<p>Chưa có bàn. Quản lý có thể thêm bàn.</p>'}</div></section>
      <section class='panel lodging-box'><h2>Hàng đợi chế biến</h2><div class='lodging-rooms'>${queues}</div></section>
      ${remedyHistory?`<section class='panel lodging-box'><h2>Xử lý món gần đây</h2><ul>${remedyHistory}</ul></section>`:''}
      ${recent?`<section class='panel lodging-box'><h2>Đơn bàn đã lưu trong 24 giờ</h2><ul>${recent}</ul></section>`:''}`;
  };
  document.addEventListener('input',ev=>{
    const input=ev.target;
    if(input?.matches?.('[data-equal-split-ways]')){
      const out=input.closest('div')?.querySelector('[data-equal-split-output]');
      const ways=Number(input.value);
      if(out&&Number.isInteger(ways)&&ways>=2&&ways<=50){
        const total=BigInt(input.dataset.total||0),w=BigInt(ways);
        out.textContent=`${ways} người: ${money(total/w)}`+(total%w?` (lẻ ${money(total%w)})`:'');
      }
      return;
    }
    const f=input?.closest?.("form[data-dining='pay-split']");
    if(!f||!input.name.startsWith('portion.'))return;
    let total=0n;
    for(const field of f.querySelectorAll('input[data-unit]')) if(/^\d+$/.test(field.value))total+=BigInt(field.value)*BigInt(field.dataset.unit);
    const label=f.querySelector('[data-dining-split-total]');
    if(label)label.textContent='Tổng phần chọn: '+money(total);
  });
  document.addEventListener('submit',async ev=>{
    const f=ev.target;if(!(f instanceof HTMLFormElement)||!f.dataset.dining||S.state.page!=='dining')return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(f.dataset.pending==='yes')return;
    const s=state(),k=f.dataset.dining,sid=f.dataset.service,d=Object.fromEntries(new FormData(f));
    if(k==='reload')return S.fn.loadDining();
    f.dataset.pending='yes';const button=f.querySelector('button[type=submit]');if(button)button.disabled=true;
    function token(data){
      const a=JSON.stringify(data);
      if(a!==f.dataset.payload){f.dataset.payload=a;f.dataset.key=crypto.randomUUID();}
      return f.dataset.key;
    }
    try{
      if(k==='remedy-open'||k==='remedy'){
        const url=base(s)+'/dining/services/'+sid+'/lines/'+f.dataset.line+'/remedy';
        if(k==='remedy-open'){
          const [info,choices]=await Promise.all([S.fn.apiRequest(url),S.fn.apiRequest(base(s)+'/warehouses?view=picker')]);
          if(!f.isConnected||state()!==s||S.state.page!=='dining')return;
          f.closest('[data-remedy-panel]').innerHTML=remedyForm(info,(choices.warehouses||[]).filter(x=>x.status==='active'),sid,f.dataset.line);
        }else{
          const body={version:Number(d.version),action:d.action,reason:d.reason,wasteMode:d.wasteMode};
          if(d.wasteMode==='record'){
            body.warehouseId=d.warehouseId;
            body.items=[...f.querySelectorAll('[data-remedy-item]')].filter(x=>Number(x.value)>0).map(x=>({
              productId:x.name.slice(6),unit:x.dataset.unit,quantity:x.value,
            }));
            if(!body.items.length)throw Error('Nhập ít nhất một lượng đã bỏ hoặc xác nhận không phát sinh hao hụt.');
          }
          const result=await S.fn.apiRequest(url,{method:'POST',body,headers:{'idempotency-key':token(body)}});
          if(state()!==s||S.state.page!=='dining')return;
          f.closest('[data-remedy-panel]').textContent='Đã ghi xử lý món.';
          if(s.wasteData?.warehouse.id===result.remedy.warehouseId)s.wasteData=null;
          S.fn.toast(result.remedy.action==='remake'?'Đã gửi làm lại':'Đã hủy món',result.remedy.itemName,'success');
          await S.fn.loadDining();
        }
        return;
      }
      if(k.startsWith('menu-')){
        s.menuOpen=true;
        if(k==='menu-find'){
          const result=await fetchRecipeProducts(s,d.query);
          if(state()!==s||S.state.page!=='dining')return;
          s.menuRoots=(result.products||[]).filter(p=>!p.serial_tracked);s.menuQuery=d.query;s.menuSearched=true;
        }else{
          const menuId=k==='menu-open'?d.productId:s.menuEditor.productId;
          const url=base(s)+'/dining/menu/'+encodeURIComponent(menuId);
          const groups=[...f.querySelectorAll('[data-menu-group]')].map(row=>({
            name:row.querySelector('[data-group-label]').value,kind:row.querySelector('[data-group-kind]').value,
            min:Number(row.querySelector('[data-group-min]').value),max:Number(row.querySelector('[data-group-max]').value),
            choices:[...row.querySelectorAll('[data-menu-choice]')].map(x=>({label:x.querySelector('[data-choice-label]').value,
              productId:x.querySelector('[data-choice-product]').value||null})),
          }));
          if(k==='menu-save'&&!groups.length&&s.menuEditor.groups.length&&!window.confirm('Gỡ cấu hình cho các món gọi sau lần lưu này?'))return;
          const result=await S.fn.apiRequest(url,k==='menu-save'?{method:'PUT',body:{version:s.menuEditor.version,groups}}:undefined);
          if(state()!==s||S.state.page!=='dining')return;
          s.menuEditor=result.menu;
          if(k==='menu-save')S.fn.toast('Đã lưu cấu hình món',result.menu.name,'success');
        }
        S.fn.render();return;
      }
      if(k.startsWith('waste-')){
        s.wasteOpen=true;
        const endpoint=base(s)+'/dining/waste';
        const get=(id)=>S.fn.apiRequest(endpoint+'?'+new URLSearchParams({warehouseId:id}));
        if(k==='waste-load'){
          const result=await S.fn.apiRequest(base(s)+'/warehouses?view=picker');
          if(state()!==s||S.state.page!=='dining')return;
          s.wasteWarehouses=(result.warehouses||[]).filter(w=>w.status==='active');
          if(!s.wasteWarehouses.length)throw Error('Chưa có kho đang hoạt động.');
        }else if(k==='waste-warehouse'){
          const result=await get(d.warehouseId);
          if(state()!==s||S.state.page!=='dining')return;
          s.wasteData=result;s.wasteProducts=[];
        }else if(k==='waste-save'){
          const selected=s.wasteData.warehouse;
          const items=[...f.querySelectorAll('[data-waste-row]')].map(row=>{
            const o=row.querySelector('select').selectedOptions[0];
            return {productId:o?.value,unit:o?.dataset.unit,quantity:row.querySelector('[name=quantity]').value};
          });
          if(!items.length)throw Error('Thêm ít nhất một nguyên liệu.');
          const body={warehouseId:selected.id,reason:d.reason,note:d.note,items};
          const result=await S.fn.apiRequest(endpoint,{method:'POST',body,headers:{'idempotency-key':token(body)}});
          if(state()!==s||S.state.page!=='dining')return;
          // Do not resubmit a confirmed write if refreshing the history fails.
          s.wasteData={warehouse:selected,entries:[result.entry,...s.wasteData.entries.filter(x=>x.id!==result.entry.id)].slice(0,25)};
          s.wasteProducts=[];
          S.fn.toast('Đã ghi phiếu hao hụt',selected.name,'success');
        }
        S.fn.render();return;
      }
      if(k==='recipe-find'||k==='recipe-open'||k==='recipe-save'){
        s.recipeOpen=true;
        if(k==='recipe-find'){
          const result=await fetchRecipeProducts(s,d.query);
          if(state()!==s||S.state.page!=='dining')return;
          s.recipeProducts=result.products||[];s.recipeQuery=d.query;s.recipeSearched=true;
        }else{
          const endpoint=base(s)+'/dining/recipes/'+encodeURIComponent(k==='recipe-open'?d.productId:s.recipe.productId);
          const components=[...f.querySelectorAll('[data-recipe-row]')].map(row=>({
            productId:row.querySelector('[name=ingredient]').value,quantity:row.querySelector('[name=quantity]').value,
          }));
          if(k==='recipe-save'&&!components.length&&s.recipe.components.length&&
             !window.confirm('Gỡ công thức cho các món được gọi sau lần lưu này?'))return;
          const result=await S.fn.apiRequest(endpoint,k==='recipe-save'?{method:'PUT',body:{version:s.recipe.version,components}}:undefined);
          if(state()!==s||S.state.page!=='dining')return;
          s.recipe=result.recipe;
          if(k==='recipe-save')S.fn.toast('Đã lưu công thức',result.recipe.name,'success');
        }
        S.fn.render();return;
      }
      if(k==='search'){
        const q=new URLSearchParams({q:d.query||'',status:'active',limit:'35'});
        const v=await S.fn.apiRequest(base(s)+'/products?'+q);
        if(state()===s&&S.state.page==='dining'){s.product=(v.products||[]).filter(x=>!x.serial_tracked);s.query=d.query;s.queried=true;S.fn.render();}
        return;
      }
      if(k==='proforma'){
        const p=await S.fn.apiRequest(base(s)+'/dining/services/'+sid+'/proforma');
        S.fn.toast('Phiếu tạm tính',p.proforma.place+' · '+money(p.proforma.totalVnd),'info');
        return;
      }
      if(k==='res-load'){
        s.resData=await S.fn.apiRequest(base(s)+'/dining/reservations');
        S.fn.render();return;
      }
      if(k==='res-create'){
        await S.fn.apiRequest(base(s)+'/dining/reservations',{method:'POST',body:{customerName:d.customerName,customerPhone:d.customerPhone,partySize:Number(d.partySize),tableId:d.tableId||undefined,depositVnd:d.depositVnd||'0'}});
        s.resData=await S.fn.apiRequest(base(s)+'/dining/reservations');
        S.fn.toast('Đã tạo lịch đặt bàn',d.customerName,'success');S.fn.render();return;
      }
      let url=base(s)+'/dining';
      let headers;
      if(k==='table')url+='/tables';
      else if(k==='open')url+='/services';
      else if(k==='open-takeaway'){url+='/services';d.serviceKind='takeaway';d.partySize=Number(d.partySize||1);}
      else if(k==='refund-paid'){url+='/services/'+sid+'/lines/'+f.dataset.line+'/refund-paid';d.quantity=Number(d.quantity);}
      else if(k==='fees'){url+='/services/'+sid+'/fees';}
      else if(k==='reprint-bar'){url+='/services/'+sid+'/reprint-ticket';d.station='bar';}
      else if(k==='qr-token'){url+='/services/'+sid+'/qr-token';}
      else if(k==='line-add'){
        if(f.dataset.menuVersion===undefined)throw Error('Chờ tải tùy chọn của món.');
        for(const group of f.querySelectorAll('[data-order-group]')){
          const n=group.querySelectorAll('input:checked').length;
          if(n<Number(group.dataset.min)||n>Number(group.dataset.max))throw Error(group.querySelector('legend').textContent+': số lựa chọn chưa hợp lệ.');
        }
        d.menuSelection={version:Number(f.dataset.menuVersion),choices:new FormData(f).getAll('menuChoice').filter(Boolean).sort()};
        delete d.menuChoice;
        url+='/services/'+sid+'/lines';d.submissionId=token(d);
      }
      else if(k==='line'){url+='/services/'+sid+'/lines/'+f.dataset.line+'/status';d.attempt=Number(d.attempt);}
      else if(k==='send'||k==='cancel'||k==='move'||k==='merge'||k==='close-paid')url+='/services/'+sid+'/'+k;
      if(k==='merge'){
        d.sourceVersion=Number(d.sourceVersion);
        d.targetVersion=Number(f.querySelector('[name=targetServiceId]').selectedOptions[0]?.dataset.version);
      }
      if(k==='close-paid')d.version=Number(d.version);
      let body=d;
      if(k==='pay'||k==='pay-split'){
        url=base(s)+'/sales';
        const products=new Map(),selected=[];
        for(const x of s.data.lines.filter(l=>l.service_id===sid&&l.state==='served'&&l.paid_quantity<l.quantity)){
          const qty=k==='pay'?x.quantity-x.paid_quantity:Number(d['portion.'+x.id]||0);
          if(qty<1)continue;
          selected.push({id:x.id,quantity:qty});
          for(const id of [x.product_id,...(x.add_on_ids||[])])products.set(id,(products.get(id)||0)+qty);
        }
        if(!selected.length)throw Error('Chọn số phần món cần thu trong lần này.');
        body={items:[...products].map(([productId,quantity])=>({productId,quantity})),diningServiceId:sid,
          diningAllocation:{version:Number(d.version),lines:selected},warehouseId:S.state.selectedWarehouseId||undefined,
          tenders:[{method:'cash',amountReceivedVnd:d.cashReceived},{method:'bank_transfer',amountReceivedVnd:d.bankReceived}]};
        headers={'idempotency-key':token(body)};
      }
      const res=await S.fn.apiRequest(url,{method:'POST',body,headers});
      if(state()===s&&S.state.page==='dining'){
        if(k==='pay'||k==='pay-split')S.fn.toast(res.diningSettlement?.closed?'Đã chốt bàn':'Đã thu phần đã chọn',res.order.number,'success');
        await S.fn.loadDining();
      }
    }catch(err){
      if(state()===s&&f.isConnected){let a=f.querySelector('[role=alert]');if(!a){a=document.createElement('p');a.setAttribute('role','alert');f.append(a);}a.textContent=err.message;}
    }finally{delete f.dataset.pending;if(button)button.disabled=false;}
  },true);
})(window.Slink);
