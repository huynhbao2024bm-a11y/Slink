'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {ApiError}=require('./auth');
const {UUID_PATTERN}=require('./db');
const {hasPermission}=require('./rbac');
const {findAccessibleWarehouse}=require('./warehouse-access');
const {stockMilli,stockQuantity}=require('./dining-recipes');

const LABELS=new Map([
  ['spill','Đổ / vỡ'], ['prep_error','Pha hoặc chế biến sai'],
  ['expired','Hết hạn'], ['staff_meal','Món dùng nội bộ'], ['other','Lý do khác'],
]);
function fail(status,code,message){throw new ApiError(status,code,message);}
function invalid(message){fail(400,'dining_waste_invalid',message);}
function uuid(value){
  if(typeof value!=='string'||!UUID_PATTERN.test(value))invalid('Mã kho hoặc hàng không hợp lệ.');
  return value.toLowerCase();
}
function allow(m){
  if(!['owner','manager'].includes(m.role)||!hasPermission(m,'edit_products'))
    fail(403,'forbidden','Cần quyền quản lý và chỉnh sửa hàng hóa để ghi nhận hao hụt.');
}
async function warehouseFor(c,s,m,id,lock){
  const warehouse=await findAccessibleWarehouse(c,s,m,id,{lock});
  if(!warehouse)fail(404,'warehouse_not_found','Không tìm thấy kho đang hoạt động.');
  return warehouse;
}
async function listWaste(c,s,m,warehouseId){
  allow(m);
  const {id,name}=await warehouseFor(c,s,m,uuid(warehouseId),false);
  const result=await c.query(`SELECT entity_id AS id,occurred_at,metadata FROM audit_events a
    WHERE store_id=$1 AND action='dining.waste_recorded' AND metadata->>'warehouseId'=$2
    ORDER BY a.occurred_at DESC,a.id DESC LIMIT 25`,[s,id]);
  return {warehouse:{id,name},entries:result.rows.map(x=>({...x.metadata,id:x.id,occurredAt:x.occurred_at}))};
}
function readInput(b){
  const warehouseId=uuid(b?.warehouseId);
  if(!LABELS.has(b.reason))invalid('Chọn lý do hao hụt.');
  if(b.note!==undefined&&typeof b.note!=='string')invalid('Ghi chú không hợp lệ.');
  const note=(b.note||'').trim();
  if(note.length>240||/[\x00-\x1f\x7f]/.test(note)||(!note&&b.reason==='other'))
    invalid('Ghi chú tối đa 240 ký tự; phải ghi rõ nếu chọn lý do khác.');
  if(!Array.isArray(b.items)||b.items.length<1||b.items.length>20)invalid('Chọn từ 1 đến 20 dòng nguyên liệu.');
  const seen=new Set();
  const items=b.items.map(x=>{
    const productId=uuid(x?.productId);
    if(seen.has(productId))invalid('Mỗi nguyên liệu chỉ được ghi một dòng trong phiếu.');
    seen.add(productId);
    if(typeof x.quantity!=='string'||!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,3})?$/.test(x.quantity)||stockMilli(x.quantity)===0n)
      invalid('Lượng hao hụt phải lớn hơn 0, tối đa 3 chữ số thập phân.');
    if(typeof x.unit!=='string'||!x.unit||x.unit.length>80)invalid('Đơn vị kho không hợp lệ.');
    return {productId,quantity:stockQuantity(stockMilli(x.quantity)),unit:x.unit};
  }).sort((a,b)=>a.productId.localeCompare(b.productId));
  return {warehouseId,reason:b.reason,note,items};
}
async function reserveRetry(c,s,u,namespace,key,input){

  if(typeof key!=='string'||!UUID_PATTERN.test(key))invalid('Thiếu mã ghi phiếu hợp lệ.');
  const scopedKey=namespace+':'+key.toLowerCase();
  const hash=createHash('sha256').update(JSON.stringify(input)).digest();
  const lockedKey=await c.query(`INSERT INTO idempotency_records(store_id,actor_user_id,idempotency_key,request_hash)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,[s,u,scopedKey,hash]);
  if(!lockedKey.rowCount){
    const {rows:[previous]}=await c.query(`SELECT request_hash,response_body FROM idempotency_records
      WHERE store_id=$1 AND actor_user_id=$2 AND idempotency_key=$3 FOR UPDATE`,[s,u,scopedKey]);
    if(!previous||!Buffer.from(previous.request_hash).equals(hash))
      fail(409,'idempotency_conflict','Mã phiếu đã được dùng cho nội dung khác.');
    if(!previous.response_body)fail(409,'request_in_progress','Phiếu đang xử lý. Hãy kiểm tra lại.');
    return {data:previous.response_body,code:201,replayed:true};
  }
  return {key:scopedKey};
}
async function finishRetry(c,s,u,key,data){
  await c.query(`UPDATE idempotency_records SET response_status=201,response_body=$4::jsonb,completed_at=now()
    WHERE store_id=$1 AND actor_user_id=$2 AND idempotency_key=$3`,[s,u,key,JSON.stringify(data)]);
}
async function recordWaste(c,s,u,m,request){
  allow(m);
  const input=readInput(request.body);
  const retry=await reserveRetry(c,s,u,'dining-waste',request.headers['idempotency-key'],input);
  if(retry.replayed)return retry;
  const entry=await postWaste(c,s,u,m,input);
  const data={entry};
  await finishRetry(c,s,u,retry.key,data);
  return {data,code:201};
}

async function postWaste(c,s,u,m,input,link=null){
  allow(m);
  const warehouse=await warehouseFor(c,s,m,input.warehouseId,true);
  const products=await c.query(`SELECT id,name,unit,status,inventory_tracked,serial_tracked,batch_tracked
    FROM products WHERE store_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,[s,input.items.map(x=>x.productId)]);
  const mapped=new Map(products.rows.map(p=>[p.id,p]));
  const id=randomUUID();
  const reason=LABELS.get(input.reason);
  const explanation='Hao hụt · '+reason+(input.note?' · '+input.note:'');
  const items=[];
  for(const item of input.items){
    const p=mapped.get(item.productId);
    if(!p||p.status!=='active'||!p.inventory_tracked||p.serial_tracked||p.batch_tracked)
      fail(409,'dining_waste_product_unavailable','Chỉ ghi hàng đang hoạt động, có theo dõi tồn và không quản lý lô hoặc serial.');
    if(p.unit!==item.unit)fail(409,'dining_waste_unit_changed',p.name+' đã đổi đơn vị kho. Hãy tìm lại nguyên liệu.');
    const changed=await c.query(`UPDATE inventory_balances SET on_hand=on_hand-$4::numeric,version=version+1,updated_at=now()
      WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3 AND on_hand-reserved >= $4::numeric RETURNING on_hand::text`,
      [s,warehouse.id,p.id,item.quantity]);
    if(!changed.rowCount)fail(409,'insufficient_stock',p.name+' không đủ tồn khả dụng. Chưa ghi dòng nào.');
    const after=changed.rows[0].on_hand;
    await c.query(`INSERT INTO inventory_movements(store_id,warehouse_id,product_id,movement_type,quantity_delta,quantity_after,reason,source_type,source_id,actor_user_id)
      VALUES($1,$2,$3,'adjustment',-$4::numeric,$5::numeric,$6,'dining_waste',$7,$8)`,
      [s,warehouse.id,p.id,item.quantity,after,explanation,id,u]);
    items.push({...item,name:p.name,onHand:after});
  }
  const metadata={id,warehouseId:warehouse.id,warehouseName:warehouse.name,reason:input.reason,reasonLabel:reason,note:input.note,items,...(link?{diningRemedy:link}:{})};
  const {rows:[history]}=await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason,metadata)
    VALUES($1,$2,'dining.waste_recorded','inventory_waste',$3,$4,$5::jsonb) RETURNING occurred_at`,
    [s,u,id,explanation,JSON.stringify(metadata)]);
  return {...metadata,occurredAt:history.occurred_at};
}

module.exports={listWaste,recordWaste,postWaste,readInput,reserveRetry,finishRetry};
