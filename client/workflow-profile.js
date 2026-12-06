(function(S){
  'use strict';
  const models={general:'Dùng chung',cafe:'Cà phê',restaurant:'Nhà hàng',hotel:'Khách sạn',fashion:'Thời trang',wholesale:'Đại lý / bán sỉ',warehouse:'Kho độc lập'};
  const e=v=>S.fn.esc(String(v??''));
  const role=()=>['owner','manager'].includes(S.state.store.role);
  S.fn.applyWorkflowProfile=function(profile){
    const model=profile?.workflow_model;
    S.state.store.workspaceWorkflow={model:Object.hasOwn(models,model)?model:'general',dining:profile?.workflow_dining===true,
      lodging:profile?.workflow_lodging===true,version:Number(profile?.workflow_version)||1};
  };
  S.fn.renderWorkflowProfile=function(){
    if(!role()||!S.state.store.id)return '';
    const p=S.state.store.workspaceWorkflow||{model:'general',version:1};
    return `<section class='panel settings-panel settings-card'><h2>Nghiệp vụ chuyên ngành</h2>
      <p>Chọn mô hình để gợi ý mục trên menu. Có thể bật cả hai cho cơ sở kết hợp. Tắt khỏi menu không xóa dữ liệu hay thay quyền truy cập.</p>
      <form data-workflow-profile class='lodging-form'>
      <label>Mô hình vận hành<select name='model'>${Object.entries(models).map(([k,v])=>`<option value='${e(k)}'${p.model===k?' selected':''}>${e(v)}</option>`).join('')}</select></label>
      <label><input type='checkbox' name='dining'${p.dining?' checked':''}> Hiện Phục vụ bàn</label>
      <label><input type='checkbox' name='lodging'${p.lodging?' checked':''}> Hiện Lưu trú</label>
      <button type='submit' class='btn btn-primary'>Lưu nghiệp vụ chuyên ngành</button>
      </form></section>`;
  };
  document.addEventListener('change',ev=>{
    const x=ev.target,f=x?.closest?.('[data-workflow-profile]');
    if(!f||x.name!=='model')return;
    f.elements.namedItem('dining').checked=['cafe','restaurant'].includes(x.value);
    f.elements.namedItem('lodging').checked=x.value==='hotel';
  });
  document.addEventListener('submit',async ev=>{
    const f=ev.target;
    if(!(f instanceof HTMLFormElement)||!f.hasAttribute('data-workflow-profile'))return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(f.dataset.pending||!role())return;
    f.dataset.pending='yes';
    const store=S.state.store.id,d=new FormData(f);
    const button=f.querySelector('button[type=submit]');
    button.disabled=true;
    try{
      const r=await S.fn.apiRequest('/api/stores/'+encodeURIComponent(store)+'/workflow-profile',{method:'PUT',body:{
        model:d.get('model'),dining:d.has('dining'),lodging:d.has('lodging'),version:S.state.store.workspaceWorkflow?.version||1}});
      if(S.state.store.id!==store)return;
      S.fn.applyWorkflowProfile(r.profile);
      delete f.dataset.dirty;
      if(S.state.authSession)S.state.authSession.stores=S.state.authSession.stores.map(x=>x.id===store?{...x,...r.profile}:x);
      S.fn.toast('Đã lưu nghiệp vụ chuyên ngành','Menu đã cập nhật.','success');
      if(S.state.page==='settings')S.fn.render();
    }catch(err){if(f.isConnected){let p=f.querySelector('[role=alert]');if(!p){p=document.createElement('p');p.setAttribute('role','alert');f.append(p);}p.textContent=err.message;}}
    finally{delete f.dataset.pending;button.disabled=false;}
  },true);
})(window.Slink);
