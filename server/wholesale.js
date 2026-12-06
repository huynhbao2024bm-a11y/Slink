'use strict';

const {ApiError,authenticate,requireCsrf}=require('./auth');
const {UUID_PATTERN,withStore}=require('./db');
const {canAccessWarehouse}=require('./warehouse-access');
const {getPosMaxDiscountPct}=require('./rbac');
const {getPolicy,savePolicy,resolvePricing}=require('./wholesale-pricing');
const {createAdvance,applyAdvance,refundAdvance,returnWholesaleDelivery}=require('./wholesale-advances');
const {registerWholesaleB2bRoutes}=require('./wholesale-b2b');
const roles=new Set(['owner','manager']);
const ROOT='/api/stores/:storeId/wholesale';
const qCols='id,customer_id,warehouse_id,reference,valid_until::text,payment_terms_days,submission_id,issued_at,state,note,previous_quote_id';
const oCols='id,quote_id,state,picking_status,billing_basis,dropship_supplier_id,price_override_approved_by,contract_id,sales_route,due_date::text,created_at,cancel_reason';
const pCols='id,name,status,inventory_tracked,serial_tracked,sale_price_vnd::text,cost_vnd::text,wholesale_pricing,wholesale_pricing_version';
function err(s,c,m){throw new ApiError(s,c,m);}
function invalid(m){err(400,'validation_error',m);}
function conflict(c,m){err(409,c,m);}
function id(v){if(typeof v!=='string'||!UUID_PATTERN.test(v))invalid('Mã bản ghi không hợp lệ.');return v.toLowerCase();}
function reference(v){
  const s=typeof v==='string'?v.trim().toUpperCase():'';
  if(!/^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(s))invalid('Mã tham chiếu tối đa 40 ký tự: chữ, số, dấu chấm, gạch hoặc /.'); return s;
}
function number(v,min,max,title){
  if(!['string','number'].includes(typeof v)||!/^(0|[1-9]\d{0,11})$/.test(String(v)))invalid(title+' không hợp lệ.');
  const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)invalid(title+' vượt giới hạn.');
  return n;
}
function text(v,min,max,title){
  const s=typeof v==='string'?v.trim():'';
  if(s.length<min||s.length>max||/[\x00-\x1f\x7f]/.test(s))invalid(title+' không hợp lệ.');
  return s;
}
function date(v){
  if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))invalid('Ngày không hợp lệ.');
  const d=new Date(v+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)invalid('Ngày không tồn tại.');
  return v;
}
async function nowDate(c,timezone){
  return (await c.query('SELECT (now() AT TIME ZONE $1)::date::text AS day',[timezone])).rows[0].day;
}
async function audit(c,s,u,act,kind,rid,reason=''){
  await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason) VALUES($1,$2,$3,$4,$5,$6)`,
    [s,u,'wholesale.'+act,kind,rid,reason]);
}
function checkAccess(m,w){
  if(!roles.has(m.role)||!canAccessWarehouse(m,w))err(403,'forbidden','Không có quyền quản lý đơn sỉ tại kho này.');
}
async function lockWarehouse(c,s,w){
  if(!(await c.query("SELECT id FROM warehouses WHERE store_id=$1 AND id=$2 AND status='active' FOR UPDATE",[s,w])).rowCount)
    conflict('warehouse_unavailable','Kho xuất không hoạt động.');
}
async function lockOrder(c,s,oid){
  const q=await c.query(`SELECT o.id,o.quote_id,o.state,q.customer_id,q.warehouse_id,q.reference
    FROM wholesale_orders o JOIN wholesale_quotes q ON q.store_id=o.store_id AND q.id=o.quote_id
    WHERE o.store_id=$1 AND o.id=$2 FOR UPDATE OF o`,[s,oid]);
  if(!q.rowCount)err(404,'wholesale_order_not_found','Không tìm thấy đơn sỉ.');
  return q.rows[0];
}
async function balances(c,s,o){
  return (await c.query(`SELECT l.product_id,l.product_name,l.quantity,l.unit_vnd::text,
    COALESCE((SELECT sum(dl.quantity) FROM wholesale_deliveries d JOIN wholesale_delivery_lines dl
      ON dl.store_id=d.store_id AND dl.delivery_id=d.id WHERE d.store_id=l.store_id AND d.wholesale_order_id=$3 AND dl.product_id=l.product_id),0)::int AS delivered
    FROM wholesale_quote_lines l WHERE l.store_id=$1 AND l.quote_id=$2 ORDER BY l.product_id`,[s,o.quote_id,o.id])).rows;
}
function readShipment(raw){
  if(raw===undefined)return null;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid('Chứng từ giao sỉ không hợp lệ.');
  return {orderId:id(raw.orderId),reference:reference(raw.reference)};
}
async function prepareWholesaleSale(c,s,m,shipment,sale){
  const o=await lockOrder(c,s,shipment.orderId);
  checkAccess(m,o.warehouse_id);
  if(!['reserved','partial'].includes(o.state))conflict('wholesale_closed','Đơn sỉ không còn phần chờ giao.');
  if(sale.customerId!==o.customer_id||sale.warehouseId!==o.warehouse_id)invalid('Khách hoặc kho không khớp đơn sỉ.');
  const previous=await c.query('SELECT 1 FROM wholesale_deliveries WHERE store_id=$1 AND wholesale_order_id=$2 AND reference=$3',
    [s,o.id,shipment.reference]);
  if(previous.rowCount)conflict('wholesale_delivery_exists','Mã phiếu giao đã được ghi nhận. Không trừ kho lại.');
  const pending=await balances(c,s,o);
  const remaining=new Map(pending.map(l=>[l.product_id,{...l,left:l.quantity-l.delivered}]));
  for(const item of sale.items){
    const line=remaining.get(item.productId), qty=item.quantityMilli/1000;
    if(!line||!Number.isInteger(qty)||qty>line.left||item.batchId||item.serialCodes.length)
      conflict('wholesale_quantity_mismatch','Số lượng giao phải nguyên và không vượt phần còn lại từng mặt hàng.');
    line.left-=qty;
  }
  return {order:o,reference:shipment.reference,remaining,done:[...remaining.values()].every(l=>l.left===0)};
}
async function releaseWholesaleReservation(c,s,warehouse,items){
  for(const item of [...items].sort((a,b)=>a.productId.localeCompare(b.productId))){
    const q=await c.query(`UPDATE inventory_balances SET reserved=reserved-$4::numeric,version=version+1,updated_at=now()
      WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3 AND reserved >= $4::numeric RETURNING product_id`,[s,warehouse,item.productId,item.quantityMilli/1000]);
    if(!q.rowCount)conflict('wholesale_reservation_missing','Tồn đã giữ không khớp. Không xuất hàng; kiểm tra kho trước khi thử lại.');
  }
}
async function closeWholesaleDelivery(c,s,u,ctx,items,saleId){
  const o=ctx.order;
  const d=await c.query('INSERT INTO wholesale_deliveries(store_id,wholesale_order_id,sale_order_id,reference,warehouse_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [s,o.id,saleId,ctx.reference,ctx.order?.warehouse_id||null]);
  for(const i of items)await c.query('INSERT INTO wholesale_delivery_lines(store_id,delivery_id,product_id,quantity) VALUES($1,$2,$3,$4)',[s,d.rows[0].id,i.productId,i.quantityMilli/1000]);
  await c.query('UPDATE wholesale_orders SET state=$3 WHERE store_id=$1 AND id=$2',[s,o.id,ctx.done?'delivered':'partial']);
  await audit(c,s,u,'delivery_confirmed','wholesale_delivery',d.rows[0].id,ctx.reference);
  return {id:d.rows[0].id,reference:ctx.reference,orderId:o.id,status:ctx.done?'delivered':'partial'};
}
function registerWholesaleRoutes(app,{pool,env}){
  function add(method,suffix,handler){
    app.route({method,url:ROOT+suffix,handler:async(req,res)=>{
      const who=await authenticate(pool,req);if(method!=='GET')requireCsrf(req,env);
      res.header('cache-control','no-store');const s=id(req.params.storeId);
      const out=await withStore(pool,who.userId,s,(c,m)=>{
        if(!roles.has(m.role))err(403,'forbidden','Chỉ chủ cửa hàng hoặc quản lý được dùng bán sỉ.');
        return handler(c,s,who.userId,req,m);
      });
      return res.code(out.status||200).send(out.data);
    }});
  }
  add('GET','',async(c,s,u,req,m)=>{
    const offset=req.query?.offset===undefined?0:number(req.query.offset,0,1000000,'Vị trí trang');
    const today=await nowDate(c,m.timezone);
    const r=await c.query(`SELECT q.id,q.reference,q.valid_until::text,q.payment_terms_days,q.issued_at,q.state,q.customer_id,q.warehouse_id,q.note,
     cust.name AS customer_name,w.name AS warehouse_name,o.id AS order_id,o.state AS order_state,o.picking_status,o.billing_basis,o.contract_id,o.sales_route,o.due_date::text,o.cancel_reason,
     previous.reference AS previous_reference
     FROM wholesale_quotes q JOIN customers cust ON cust.store_id=q.store_id AND cust.id=q.customer_id
     JOIN warehouses w ON w.store_id=q.store_id AND w.id=q.warehouse_id
     LEFT JOIN wholesale_orders o ON o.store_id=q.store_id AND o.quote_id=q.id
     LEFT JOIN wholesale_quotes previous ON previous.store_id=q.store_id AND previous.id=q.previous_quote_id
     WHERE q.store_id=$1 AND ($2::uuid[] IS NULL OR q.warehouse_id=ANY($2::uuid[]))
     ORDER BY q.issued_at DESC,q.id LIMIT 26 OFFSET $3`,[s,m.warehouse_scope_mode==='selected'?m.warehouse_scope_ids:null,offset]);
    const list=r.rows.slice(0,25), qs=list.map(q=>q.id), os=list.filter(q=>q.order_id).map(q=>q.order_id);
    const qlines=await c.query(`SELECT l.quote_id,l.product_id,l.product_name,l.quantity,l.unit_vnd::text,l.pricing_snapshot,
      COALESCE((SELECT sum(dl.quantity) FROM wholesale_orders so JOIN wholesale_deliveries d ON d.store_id=so.store_id AND d.wholesale_order_id=so.id
         JOIN wholesale_delivery_lines dl ON dl.store_id=d.store_id AND dl.delivery_id=d.id
         WHERE so.store_id=l.store_id AND so.quote_id=l.quote_id AND dl.product_id=l.product_id),0)::int AS delivered
     FROM wholesale_quote_lines l WHERE l.store_id=$1 AND l.quote_id=ANY($2::uuid[]) ORDER BY l.product_name,l.product_id`,[s,qs]);
    const d=await c.query(`SELECT d.id,d.wholesale_order_id,d.reference,d.delivered_at,o.id AS sale_order_id,o.order_number,o.total_vnd::text,o.status,
      CASE WHEN o.status='voided' THEN '0' ELSE GREATEST(0,o.total_vnd
       - COALESCE((SELECT SUM(p.amount_vnd) FROM payments p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.status='succeeded'),0)
       - COALESCE((SELECT SUM(r.refund_total_vnd) FROM returns r WHERE r.store_id=o.store_id AND r.order_id=o.id AND r.status='completed'),0)
       + COALESCE((SELECT SUM(f.amount_vnd) FROM refunds f JOIN returns r ON r.store_id=f.store_id AND r.id=f.return_id
                   WHERE r.store_id=o.store_id AND r.order_id=o.id AND r.status='completed' AND f.status='succeeded'),0)
       - COALESCE((SELECT SUM(wr.credit_applied_vnd) FROM wholesale_returns wr WHERE wr.store_id=o.store_id AND wr.sale_order_id=o.id),0))::text END AS due_vnd
      FROM wholesale_deliveries d JOIN orders o ON o.store_id=d.store_id AND o.id=d.sale_order_id
      WHERE d.store_id=$1 AND d.wholesale_order_id=ANY($2::uuid[]) ORDER BY d.delivered_at,d.id`,[s,os]);
    const dl=await c.query('SELECT delivery_id,product_id,quantity FROM wholesale_delivery_lines WHERE store_id=$1 AND delivery_id=ANY($2::uuid[]) ORDER BY product_id',[s,d.rows.map(x=>x.id)]);
    const adv=await c.query(`SELECT a.id,a.customer_id,cust.name AS customer_name,a.quote_id,a.amount_vnd::text,a.applied_vnd::text,a.refunded_vnd::text,
      (a.amount_vnd - a.applied_vnd - a.refunded_vnd)::text AS remaining_vnd,a.method,a.note,a.status,a.created_at
      FROM wholesale_customer_advances a JOIN customers cust ON cust.store_id=a.store_id AND cust.id=a.customer_id
      WHERE a.store_id=$1 ORDER BY a.created_at DESC LIMIT 50`,[s]);
    const aging={currentVnd:'0',overdue1to30Vnd:'0',overdue31to60Vnd:'0',overdueOver60Vnd:'0'};
    const quoteByOrder=new Map(list.filter(q=>q.order_id).map(q=>[q.order_id,q]));
    let cur=0n,d30=0n,d60=0n,d60p=0n;
    for(const del of d.rows){
      const due=BigInt(del.due_vnd||'0'); if(due<=0n)continue;
      const q=quoteByOrder.get(del.wholesale_order_id);
      if(!q?.due_date||q.due_date>=today){cur+=due;continue;}
      const daysOver=Math.floor((Date.parse(today+'T00:00:00Z')-Date.parse(q.due_date+'T00:00:00Z'))/86400000);
      if(daysOver<=30)d30+=due; else if(daysOver<=60)d60+=due; else d60p+=due;
    }
    aging.currentVnd=cur.toString(); aging.overdue1to30Vnd=d30.toString(); aging.overdue31to60Vnd=d60.toString(); aging.overdueOver60Vnd=d60p.toString();
    return {data:{today,offset,nextOffset:r.rows.length>25?offset+25:null,advances:adv.rows,aging,
      quotes:list.map(q=>({...q,lines:qlines.rows.filter(l=>l.quote_id===q.id),deliveries:d.rows.filter(x=>x.wholesale_order_id===q.order_id).map(x=>({...x,lines:dl.rows.filter(l=>l.delivery_id===x.id)}))}))}};
  });
  add('GET','/pricing/:id',async(c,s,u,req,m)=>{
    if(m.role!=='owner')err(403,'forbidden','Chỉ chủ cửa hàng được mở cấu hình giá bán sỉ.');
    return {data:{policy:await getPolicy(c,s,id(req.params.id))}};
  });
  add('PUT','/pricing/:id',async(c,s,u,req,m)=>{
    if(m.role!=='owner')err(403,'forbidden','Chỉ chủ cửa hàng được cấu hình giá bán sỉ.');
    const policy=await savePolicy(c,s,id(req.params.id),req.body);
    await audit(c,s,u,'pricing_saved','product',policy.productId,req.body.customerType);
    return {data:{policy}};
  });
  function parseQuoteItems(raw,withPrice){
    if(!Array.isArray(raw)||raw.length<1||raw.length>50)invalid('Báo giá cần 1 đến 50 mặt hàng.');
    const lines=raw.map(x=>({productId:id(x?.productId),quantity:number(x?.quantity,1,1000000,'Số lượng'),
      ...(withPrice?{unit:String(number(x?.unitVnd,0,999999999999,'Đơn giá')),
        expected:x?.expectedPolicyVersion===undefined?undefined:x.expectedPolicyVersion===null?null:number(x.expectedPolicyVersion,1,2147483647,'Phiên bản giá')}:{})})).sort((a,b)=>a.productId.localeCompare(b.productId));
    if(new Set(lines.map(x=>x.productId)).size!==lines.length)invalid('Không lặp mặt hàng trong cùng báo giá.');
    return lines;
  }
  async function activeCustomer(c,s,customer,lock=false){
    const q=await c.query("SELECT customer_type FROM customers WHERE store_id=$1 AND id=$2 AND status='active'"+(lock?' FOR SHARE':''),[s,customer]);
    if(!q.rowCount||!['agency','wholesale'].includes(q.rows[0].customer_type))invalid('Chỉ chọn khách đã phân loại đại lý hoặc khách sỉ.');
    return q.rows[0].customer_type;
  }
  async function priceProducts(c,s,items,lock=false){
    const q=await c.query(`SELECT ${pCols} FROM products WHERE store_id=$1 AND id=ANY($2::uuid[]) ORDER BY id${lock?' FOR UPDATE':''}`,[s,items.map(x=>x.productId)]);
    const map=new Map(q.rows.map(x=>[x.id,x]));
    if(items.some(x=>{const p=map.get(x.productId);return !p||p.status!=='active'||!p.inventory_tracked||p.serial_tracked;}))
      invalid('Chỉ báo giá hàng đang bán, có tồn và không bắt buộc quét serial trong luồng này.');
    return map;
  }
  add('POST','/quote-pricing',async(c,s,u,req,m)=>{
    const b=req.body||{},customer=id(b.customerId),warehouse=id(b.warehouseId);
    checkAccess(m,warehouse);
    const active=await c.query("SELECT 1 FROM warehouses WHERE store_id=$1 AND id=$2 AND status='active'",[s,warehouse]);
    if(!active.rowCount)conflict('warehouse_unavailable','Kho xuất không hoạt động.');
    const customerType=await activeCustomer(c,s,customer),items=parseQuoteItems(b.items,false);
    const products=await priceProducts(c,s,items);
    return {data:{lines:items.map(l=>({productId:l.productId,quantity:l.quantity,
      pricing:resolvePricing(products.get(l.productId),customerType,l.quantity)}))}};
  });
  add('POST','/quotes',async(c,s,u,req,m)=>{
    const b=req.body||{},customer=id(b.customerId), warehouse=id(b.warehouseId), submission=id(b.submissionId),
      ref=reference(b.reference), valid=date(b.validUntil), note=text(b.note,0,240,'Ghi chú'),
      paymentTermsDays=b.paymentTermsDays===undefined?0:number(b.paymentTermsDays,0,365,'Số ngày hạn nợ');
    const previousId=b.previousQuoteId===undefined?null:id(b.previousQuoteId);
    checkAccess(m,warehouse);
    const lines=parseQuoteItems(b.items,true);
    const quotedTotal=lines.reduce((v,l)=>v+BigInt(l.unit)*BigInt(l.quantity),0n);
    if(quotedTotal>9223372036854775807n)invalid('Tổng báo giá vượt giới hạn lưu trữ.');
    async function checkReplay(){
      const r=await c.query(`SELECT ${qCols} FROM wholesale_quotes WHERE store_id=$1 AND submission_id=$2`,[s,submission]);
      if(!r.rowCount)return null;
      const p=r.rows[0];
      const old=(await c.query('SELECT product_id AS "productId",quantity,unit_vnd::text AS unit,pricing_snapshot FROM wholesale_quote_lines WHERE store_id=$1 AND quote_id=$2 ORDER BY product_id',[s,p.id])).rows;
      if(p.customer_id!==customer||p.warehouse_id!==warehouse||p.reference!==ref||p.valid_until!==valid||p.note!==note||p.previous_quote_id!==previousId||
          old.length!==lines.length||old.some((l,i)=>l.productId!==lines[i].productId||l.quantity!==lines[i].quantity||l.unit!==lines[i].unit||lines[i].expected!==undefined&&lines[i].expected!==(l.pricing_snapshot.policyVersion??null)))
        conflict('wholesale_submission_conflict','Mã gửi lại đã dùng cho báo giá khác.');
      return {data:{quote:p,replayed:true}};
    }
    const replay=await checkReplay();if(replay)return replay;
    if(previousId){
      const current=(await c.query('SELECT customer_id,warehouse_id,state FROM wholesale_quotes WHERE store_id=$1 AND id=$2 FOR UPDATE',[s,previousId])).rows[0];
      if(!current)err(404,'wholesale_quote_not_found','Không tìm thấy bản báo giá trước.');
      if(current.state!=='issued'){
        const again=await checkReplay();if(again)return again;
        conflict('wholesale_quote_not_revisable','Chỉ sửa báo giá chưa chuyển đơn, chưa hủy và chưa có bản thay thế.');
      }
      if(current.customer_id!==customer||current.warehouse_id!==warehouse) invalid('Bản chỉnh sửa phải giữ nguyên khách và kho; lập báo giá mới nếu muốn đổi.');
    }
    const today=await nowDate(c,m.timezone);
    if(valid<today||Date.parse(valid)-Date.parse(today)>366*86400000)invalid('Hạn báo giá phải từ hôm nay và không quá 366 ngày.');
    const customerType=await activeCustomer(c,s,customer,true);
    await lockWarehouse(c,s,warehouse);
    // A retry queued behind a first submission must replay that quote, even if rates were edited in between.
    const queuedReplay=await checkReplay();if(queuedReplay)return queuedReplay;
    const map=await priceProducts(c,s,lines,true);
    for(const l of lines){
      const p=map.get(l.productId);
      l.pricing=resolvePricing(p,customerType,l.quantity);
      if(l.expected!==undefined&&l.expected!==(l.pricing.policyVersion??null)||l.pricing.mode==='tier'&&l.unit!==l.pricing.unitVnd)
        conflict('wholesale_quote_reprice',p.name+' có giá theo bậc mới hoặc chưa tính giá. Bấm Tính giá bán sỉ, kiểm lại rồi lưu.');
      const price=BigInt(l.unit),base=BigInt(p.sale_price_vnd);
      if(m.role!=='owner'&&(price<BigInt(p.cost_vnd)||(price<base&&(base-price)*100n>base*BigInt(getPosMaxDiscountPct(m)))))
        err(403,'wholesale_quote_price_not_allowed','Giá báo thấp hơn giá vốn hoặc vượt quyền chiết khấu.');
    }
    const q=await c.query(`INSERT INTO wholesale_quotes(store_id,customer_id,warehouse_id,reference,valid_until,payment_terms_days,submission_id,note,previous_quote_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${qCols}`,[s,customer,warehouse,ref,valid,paymentTermsDays,submission,note,previousId]);
    if(!q.rowCount){const again=await checkReplay();if(again)return again;conflict('wholesale_quote_exists','Trùng mã báo giá hoặc yêu cầu đang được lưu. Tải lại để kiểm tra.');}
    const quote=q.rows[0];
    for(const l of lines)await c.query(`INSERT INTO wholesale_quote_lines(store_id,quote_id,product_id,product_name,quantity,unit_vnd,pricing_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,[s,quote.id,l.productId,map.get(l.productId).name,l.quantity,l.unit,JSON.stringify(l.pricing)]);
    if(previousId) await c.query("UPDATE wholesale_quotes SET state='superseded' WHERE store_id=$1 AND id=$2",[s,previousId]);
    await audit(c,s,u,previousId?'quote_revised':'quote_created','wholesale_quote',quote.id,ref);
    return {status:201,data:{quote}};
  });

  add('POST','/quotes/:id/cancel',async(c,s,u,req,m)=>{
    const qid=id(req.params.id), reason=text(req.body?.reason,1,240,'Lý do');
    const q=(await c.query('SELECT warehouse_id,state FROM wholesale_quotes WHERE store_id=$1 AND id=$2 FOR UPDATE',[s,qid])).rows[0];
    if(!q)err(404,'wholesale_quote_not_found','Không tìm thấy báo giá.');
    checkAccess(m,q.warehouse_id);
    if(q.state!=='issued')conflict('wholesale_quote_unavailable','Chỉ hủy báo giá chưa chuyển đơn.');
    await c.query("UPDATE wholesale_quotes SET state='cancelled' WHERE store_id=$1 AND id=$2",[s,qid]);
    await audit(c,s,u,'quote_cancelled','wholesale_quote',qid,reason);
    return {data:{cancelled:true}};
  });
  add('POST','/quotes/:id/convert',async(c,s,u,req,m)=>{
    const qid=id(req.params.id);
    const result=await c.query(`SELECT ${qCols} FROM wholesale_quotes WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,qid]);
    const q=result.rows[0];if(!q)err(404,'wholesale_quote_not_found','Không tìm thấy báo giá.');
    checkAccess(m,q.warehouse_id);
    if(q.state==='converted'){
      const o=(await c.query(`SELECT ${oCols} FROM wholesale_orders WHERE store_id=$1 AND quote_id=$2`,[s,qid])).rows[0];
      return {data:{order:o,replayed:true}};
    }
    if(q.state!=='issued')conflict('wholesale_quote_unavailable','Báo giá không còn hiệu lực.');
    if(q.valid_until<await nowDate(c,m.timezone))conflict('wholesale_quote_expired','Báo giá đã hết hạn, lập báo giá mới.');
    const active=await c.query("SELECT 1 FROM customers WHERE store_id=$1 AND id=$2 AND status='active' AND customer_type IN ('agency','wholesale')",[s,q.customer_id]);
    if(!active.rowCount)conflict('wholesale_customer_unavailable','Khách sỉ không còn hoạt động.');
    await lockWarehouse(c,s,q.warehouse_id);
    const items=(await c.query('SELECT product_id,quantity,product_name FROM wholesale_quote_lines WHERE store_id=$1 AND quote_id=$2 ORDER BY product_id',[s,qid])).rows;
    for(const l of items){
      const product=(await c.query(`SELECT ${pCols} FROM products WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,l.product_id])).rows[0];
      if(!product||product.status!=='active'||!product.inventory_tracked||product.serial_tracked)conflict('wholesale_product_unavailable','Mặt hàng không còn đủ điều kiện bán.');
    }
    for(const l of items){
      const b=await c.query(`UPDATE inventory_balances SET reserved=reserved+$4::numeric,version=version+1,updated_at=now()
        WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3 AND on_hand-reserved >= $4::numeric RETURNING product_id`,
        [s,q.warehouse_id,l.product_id,l.quantity]);
      if(!b.rowCount)conflict('wholesale_stock_short',l.product_name+' không đủ tồn khả dụng; không giữ một phần báo giá.');
    }
    const today=await nowDate(c,m.timezone);
    const reqDue=req.body?.dueDate?date(req.body.dueDate):null;
    const dueDate=reqDue||(q.payment_terms_days>0?new Date(Date.parse(today+'T00:00:00Z')+q.payment_terms_days*86400000).toISOString().slice(0,10):null);
    const billingBasis=req.body?.billingBasis==='ordered'?'ordered':'delivered';
    const dropshipSupplierId=req.body?.dropshipSupplierId?id(req.body.dropshipSupplierId):null;
    const contractId=req.body?.contractId?id(req.body.contractId):null;
    const salesRoute=req.body?.salesRoute?text(req.body.salesRoute,0,60,'Tuyến bán'):'';
    const o=await c.query(`INSERT INTO wholesale_orders(store_id,quote_id,due_date,billing_basis,dropship_supplier_id,contract_id,sales_route) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${oCols}`,[s,qid,dueDate,billingBasis,dropshipSupplierId,contractId,salesRoute]);
    await c.query("UPDATE wholesale_quotes SET state='converted' WHERE store_id=$1 AND id=$2",[s,qid]);
    await audit(c,s,u,'order_reserved','wholesale_order',o.rows[0].id,q.reference);
    return {status:201,data:{order:o.rows[0]}};
  });
  add('POST','/orders/:id/cancel-remainder',async(c,s,u,req,m)=>{
    const oid=id(req.params.id), why=text(req.body?.reason,1,240,'Lý do');
    const o=await lockOrder(c,s,oid);
    checkAccess(m,o.warehouse_id);
    if(!['reserved','partial'].includes(o.state))conflict('wholesale_closed','Không còn phần chờ giao để hủy.');
    await lockWarehouse(c,s,o.warehouse_id);
    const items=(await balances(c,s,o)).filter(l=>l.quantity>l.delivered)
      .map(l=>({productId:l.product_id,quantityMilli:(l.quantity-l.delivered)*1000}));
    await releaseWholesaleReservation(c,s,o.warehouse_id,items);
    await c.query("UPDATE wholesale_orders SET state='cancelled',cancel_reason=$3 WHERE store_id=$1 AND id=$2",[s,oid,why]);
    await audit(c,s,u,'remainder_cancelled','wholesale_order',oid,why);
    return {data:{cancelled:true}};
  });
  add('POST','/advances',(c,s,u,req)=>createAdvance(c,s,u,req.body));
  add('POST','/advances/:id/apply',(c,s,u,req)=>applyAdvance(c,s,u,req.params.id,req.body));
  add('POST','/advances/:id/refund',(c,s,u,req)=>refundAdvance(c,s,u,req.params.id,req.body));
  add('POST','/orders/:id/return',(c,s,u,req,m)=>returnWholesaleDelivery(c,s,u,m,req.params.id,req.body));
  registerWholesaleB2bRoutes(app,{add,id,text,number,date,audit,err,conflict});
}
module.exports={registerWholesaleRoutes,readShipment,prepareWholesaleSale,closeWholesaleDelivery,releaseWholesaleReservation};
