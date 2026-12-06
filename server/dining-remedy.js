'use strict';

const {randomUUID}=require('node:crypto');
const {ApiError}=require('./auth');
const {hasPermission}=require('./rbac');
const {billProducts}=require('./dining-menu');
const {stockMilli,stockQuantity}=require('./dining-recipes');
const {postWaste,readInput,reserveRetry,finishRetry}=require('./dining-waste');

const remedyStates=new Set(['preparing','ready','served']);
function fail(status,code,message){throw new ApiError(status,code,message);}
function permit(m){
  if(!['owner','manager'].includes(m.role)||!hasPermission(m,'void_or_return_order'))
    fail(403,'forbidden','Cần quyền quản lý hủy/trả đơn để xử lý món đã chế biến.');
}
async function getLine(c,s,sid,lid){
  const {rows:[line]}=await c.query(`SELECT l.id,l.item_name,l.state,l.paid_quantity,l.quantity,l.product_id,l.unit_vnd::text,
      l.recipe_snapshot,l.menu_snapshot,l.remake_count,d.version,d.state AS service_state
    FROM dining_service_lines l JOIN dining_services d ON l.store_id=d.store_id AND l.service_id=d.id
    WHERE l.store_id=$1 AND l.service_id=$2 AND l.id=$3`,[s,sid,lid]);
  if(!line)fail(404,'dining_line_not_found','Không tìm thấy món.');
  if(line.service_state!=='open')fail(409,'dining_service_closed','Phiên bàn đã kết thúc.');
  if(line.paid_quantity>0)
    fail(409,'dining_item_paid','Món đã thu một phần hoặc toàn bộ. Xử lý chứng từ bán, không hủy tại bàn.');
  if(!remedyStates.has(line.state))
    fail(409,'dining_remedy_state','Chỉ dùng xử lý này cho món đang làm, đã xong hoặc đã phục vụ.');
  return line;
}
function suggested(line){
  const ingredients=new Map();
  for(const x of billProducts(line))for(const i of x.recipe){
    const p=ingredients.get(i.id);
    if(p&&p.unit!==i.unit)
      fail(409,'dining_remedy_recipe_conflict','Đơn vị nguyên liệu trên công thức đã giữ không còn đồng nhất.');
    ingredients.set(i.id,{productId:i.id,name:i.name,unit:i.unit,milli:(p?.milli||0n)+BigInt(i.milli)*BigInt(line.quantity)});
  }
  return [...ingredients.values()].sort((a,b)=>a.name.localeCompare(b.name,'vi')).map(({milli,...i})=>({...i,quantity:stockQuantity(milli)}));
}
async function previewRemedy(c,s,sid,lid,m){
  permit(m);
  const line=await getLine(c,s,sid,lid);
  return {lineId:lid,state:line.state,version:line.version,quantity:line.quantity,
    items:hasPermission(m,'edit_products')?suggested(line):[]};
}
async function applyRemedy(c,s,u,m,req,{sid,lid,lockService,bump}){
  permit(m);
  const b=req.body||{}, action=b.action, version=b.version;
  const reason=typeof b.reason==='string'?b.reason.trim():'';
  if(!['remake','cancel'].includes(action)||!Number.isInteger(version)||version<1||version>2147483647||
    !reason||reason.length>240||/[\x00-\x1f\x7f]/.test(reason)||!['none','record'].includes(b.wasteMode))
    fail(400,'dining_remedy_invalid','Chọn cách xử lý, xác nhận hao hụt và nhập lý do.');
  if(b.wasteMode==='record'&&!hasPermission(m,'edit_products'))
    fail(403,'forbidden','Cần quyền chỉnh sửa hàng hóa để ghi hao hụt.');
  const waste=b.wasteMode==='record'?readInput({warehouseId:b.warehouseId,reason:'prep_error',note:reason,items:b.items}):null;
  const retry=await reserveRetry(c,s,u,'dining-remedy',req.headers['idempotency-key'],{sid,lid,action,version,reason,waste});
  if(retry.replayed)return retry;
  const service=await lockService(c,s,sid);
  if(service.version!==version)fail(409,'dining_remedy_stale','Phiên bàn vừa thay đổi. Tải lại trước khi xử lý.');
  const line=await getLine(c,s,sid,lid);
  const id=randomUUID();
  let wasteEntry=null;
  if(waste){
    const allowed=new Map(suggested(line).map(x=>[x.productId,x]));
    if(waste.items.some(x=>{
      const orig=allowed.get(x.productId);
      return !orig||x.unit!==orig.unit||stockMilli(x.quantity)>stockMilli(orig.quantity);
    }))fail(400,'dining_remedy_waste_range','Hao hụt phải thuộc nguyên liệu của món và không vượt định lượng đã giữ.');
    wasteEntry=await postWaste(c,s,u,m,waste,{id,serviceId:sid,lineId:lid,action});
  }
  const newState=action==='remake'?'sent':'cancelled';
  const {rows:[updated]}=await c.query(`UPDATE dining_service_lines SET state=$4,cancel_reason=$5,
    remake_count=remake_count+$6 WHERE store_id=$1 AND service_id=$2 AND id=$3 RETURNING remake_count`,
    [s,sid,lid,newState,action==='cancel'?reason:'',action==='remake'?1:0]);
  await bump(c,s,sid);
  const result={id,serviceId:sid,lineId:lid,itemName:line.item_name,quantity:line.quantity,reason,action,fromState:line.state,
    state:newState,remakeCount:updated.remake_count,wasteId:wasteEntry?.id||null,warehouseId:wasteEntry?.warehouseId||null};
  const {rows:[history]}=await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason,metadata)
    VALUES($1,$2,'dining.line_remedy','dining_line',$3,$4,$5::jsonb) RETURNING occurred_at`,
    [s,u,lid,reason,JSON.stringify(result)]);
  const data={remedy:{...result,occurredAt:history.occurred_at}};
  await finishRetry(c,s,u,retry.key,data);
  return {code:201,data};
}
async function listRemedies(c,s){
  const q=await c.query(`SELECT metadata,occurred_at FROM audit_events
    WHERE store_id=$1 AND action='dining.line_remedy' AND occurred_at>=now()-interval '24 hours'
    ORDER BY occurred_at DESC,id DESC LIMIT 50`,[s]);
  return q.rows.map(x=>({...x.metadata,occurredAt:x.occurred_at}));
}
module.exports={remedyStates,previewRemedy,applyRemedy,listRemedies};
