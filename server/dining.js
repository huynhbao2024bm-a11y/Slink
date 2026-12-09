'use strict';
const {authenticate,requireCsrf,ApiError}=require('./auth');
const {UUID_PATTERN,withStore}=require('./db');
const {hasPermission}=require('./rbac');
const {getMenu,saveMenu,snapshotMenu,picks,billProducts,publicLine}=require('./dining-menu');
const {remedyStates,previewRemedy,applyRemedy,listRemedies}=require('./dining-remedy');
const {listWaste,recordWaste}=require('./dining-waste');
const {recipeProduct,saveRecipe,collectRecipe}=require('./dining-recipes');
const {registerDiningExtraRoutes}=require('./dining-extra');
const roles=new Set(['owner','manager','cashier']);
const manager=new Set(['owner','manager']);
const ROOT='/api/stores/:storeId/dining';
const trim=(v)=>typeof v==='string'?v.trim():'';
function fail(s,c,m){throw new ApiError(s,c,m);}
function bad(m){fail(400,'validation_error',m);}
function conflict(c,m){fail(409,c,m);}
function id(v){if(typeof v!=='string'||!UUID_PATTERN.test(v))bad('Mã không hợp lệ.');return v.toLowerCase();}
function txt(v,min,max,title){const s=trim(v);if(s.length<min||s.length>max||/[\x00-\x1f\x7f]/.test(s))bad(title+' không hợp lệ.');return s;}
function count(v,max,title){const s=String(v??'');if(!/^[1-9]\d{0,2}$/.test(s)||Number(s)>max)bad(title+' không hợp lệ.');return Number(s);}
async function audit(c,s,u,action,entity,rid){
  await c.query('INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[s,u,'dining.'+action,entity,rid]);
}
async function lockService(c,s,sid){
  const q=await c.query('SELECT id,state,table_id,party_size,order_id,version,merged_into_id FROM dining_services WHERE store_id=$1 AND id=$2 FOR UPDATE',[s,sid]);
  if(!q.rowCount)fail(404,'dining_service_not_found','Không tìm thấy phiên bàn.');
  const a=q.rows[0];
  if(a.state!=='open')conflict('dining_service_closed','Phiên bàn đã kết thúc.');
  return a;
}

function readDiningAllocation(raw,diningId){
  if(raw===undefined)return null;
  if(!diningId||!raw||typeof raw!=='object'||Array.isArray(raw)||
    !Number.isInteger(raw.version)||raw.version<1||raw.version>2147483647||
    !Array.isArray(raw.lines)||raw.lines.length<1||raw.lines.length>100)
    bad('Thiếu phiên bản bàn hoặc danh sách món được chọn.');
  const lines=raw.lines.map(x=>({id:id(x?.id),quantity:count(x?.quantity,999,'Số phần tính tiền')})).sort((a,b)=>a.id.localeCompare(b.id));
  if(new Set(lines.map(x=>x.id)).size!==lines.length)bad('Không lặp món trong hóa đơn tách.');
  return {version:raw.version,lines};
}
async function bump(c,s,sid){
  await c.query('UPDATE dining_services SET version=version+1 WHERE store_id=$1 AND id=$2',[s,sid]);
}
async function checkDiningSale(c,s,sid,sale,allocation){
  const service=await lockService(c,s,sid);
  const q=await c.query(`SELECT id,product_id,quantity,paid_quantity,unit_vnd::text,state,recipe_snapshot,menu_snapshot FROM dining_service_lines
    WHERE store_id=$1 AND service_id=$2 AND state<>'cancelled' ORDER BY id`,[s,sid]);
  if(allocation&&allocation.version!==service.version)conflict('dining_stale_bill','Bàn đã thay đổi. Làm mới và kiểm tra món trước khi thu.');
  const remain=q.rows.filter(l=>l.quantity>l.paid_quantity);
  if(!remain.length)conflict('dining_no_balance','Bàn không còn món chưa thu.');
  if(!allocation&&q.rows.some(l=>l.paid_quantity>0))conflict('dining_allocation_required','Bàn đã tách bill; chọn món còn lại theo phiên bản hiện tại.');
  if(!allocation&&remain.some(l=>l.state!=='served'))conflict('dining_unserved','Chỉ chốt khi mọi món còn tính tiền đã phục vụ.');
  const selected=allocation?.lines||remain.map(l=>({id:l.id,quantity:l.quantity-l.paid_quantity}));
  const map=new Map(remain.map(l=>[l.id,l]));
  const byProduct=new Map(), prices=new Map(),ingredients=new Map(),preparedProducts=new Set();
  let subtotal=0n, totalRemaining=0, paidNow=0;
  for(const l of remain)totalRemaining+=l.quantity-l.paid_quantity;
  for(const a of selected){
    const l=map.get(a.id);
    if(!l||a.quantity>l.quantity-l.paid_quantity)conflict('dining_quantity_unavailable','Món không còn hoặc số phần vượt phần chưa thu.');
    if(l.state!=='served')conflict('dining_unserved','Chỉ thu tiền món đã phục vụ.');
    for(const part of billProducts(l)){
      const price=BigInt(part.price),productId=part.productId;
      if(prices.has(productId)&&prices.get(productId)!==price)conflict('dining_price_mismatch','Các dòng cùng SKU phải có cùng giá đã giữ.');
      prices.set(productId,price);
      byProduct.set(productId,(byProduct.get(productId)||0)+a.quantity*1000);
      subtotal+=price*BigInt(a.quantity);
      if(part.recipe.length){
        preparedProducts.add(productId);
        collectRecipe(ingredients,part.recipe,a.quantity);
      }
    }
    paidNow+=a.quantity;
  }
  if(byProduct.size!==sale.items.length||sale.items.some(l=>byProduct.get(l.productId)!==l.quantityMilli))
    conflict('dining_mismatch','Sản phẩm và số lượng tính tiền phải khớp với phần món đã chọn.');
  return {subtotal,prices,selected,ingredients,preparedProducts,finished:paidNow===totalRemaining};
}
async function closeDiningSale(c,s,u,sid,orderId,part){
  const settlement=(await c.query(`INSERT INTO dining_settlements(store_id,service_id,order_id) VALUES($1,$2,$3) RETURNING id`,[s,sid,orderId])).rows[0].id;
  for(const {id,quantity} of part.selected){
    const changed=await c.query(`UPDATE dining_service_lines SET paid_quantity=paid_quantity+$4
     WHERE store_id=$1 AND service_id=$2 AND id=$3 AND paid_quantity <= quantity-$4 AND state='served'`,[s,sid,id,quantity]);
    if(changed.rowCount!==1)conflict('dining_quantity_unavailable','Món đã thay đổi; chưa tạo chứng từ.');
    await c.query(`INSERT INTO dining_settlement_lines(store_id,settlement_id,service_line_id,quantity) VALUES($1,$2,$3,$4)`,[s,settlement,id,quantity]);
  }
  if(part.finished){
    const result=await c.query("UPDATE dining_services SET state='closed',order_id=$3,closed_at=now(),version=version+1 WHERE store_id=$1 AND id=$2 AND state='open'",[s,sid,orderId]);
    if(result.rowCount!==1)conflict('dining_service_closed','Phiên bàn đã kết thúc.');
  }else await bump(c,s,sid);
  await audit(c,s,u,part.finished?'closed':'partial_bill_paid','dining_service',sid);
  return {id:settlement,closed:part.finished};
}

function registerDiningRoutes(app,{pool,env}){
  function add(method,suffix,handle){
    app.route({method,url:ROOT+suffix,handler:async(req,res)=>{
      const user=await authenticate(pool,req);
      res.header('cache-control','no-store');
      if(method!=='GET')requireCsrf(req,env);
      const s=id(req.params.storeId);
      const output=await withStore(pool,user.userId,s,(c,m)=>{
        if(!roles.has(m.role))fail(403,'forbidden','Không có quyền phục vụ bàn.');
        return handle(c,s,user.userId,req,m);
      });
      if(output.replayed)res.header('idempotent-replayed','true');
      return res.code(output.code||200).send(output.data);
    }});
  }
  add('GET','/waste',async(c,s,u,req,m)=>({data:await listWaste(c,s,m,req.query?.warehouseId)}));
  add('POST','/waste',(c,s,u,req,m)=>recordWaste(c,s,u,m,req));
  add('GET','',async(c,s)=>{
    const tables=await c.query("SELECT id,area,label,capacity FROM dining_tables WHERE store_id=$1 ORDER BY area,label",[s]);
    const services=await c.query(`SELECT ds.id,ds.table_id,ds.service_kind,ds.counter_label,ds.queue_number,ds.service_fee_vnd::text,ds.packaging_fee_vnd::text,ds.qr_token,ds.party_size,ds.state,ds.opened_at,ds.order_id,o.order_number,ds.version,ds.merged_into_id
      FROM dining_services ds LEFT JOIN orders o ON o.store_id=ds.store_id AND o.id=ds.order_id
      WHERE ds.store_id=$1 AND (ds.state='open' OR ds.closed_at>now()-interval '24 hours') ORDER BY ds.opened_at DESC`,[s]);
    const lines=await c.query(`SELECT l.id,l.service_id,l.product_id,l.item_name,l.quantity,l.unit_vnd::text,l.station,l.note,l.seat_label,l.allergy_note,l.course_name,l.weight_grams,l.state,l.cancel_reason,l.paid_quantity,l.refunded_quantity,l.original_service_id,l.recipe_version,l.menu_snapshot,l.remake_count, jsonb_array_length(l.recipe_snapshot)>0 AS has_recipe
      FROM dining_service_lines l JOIN dining_services a ON a.store_id=l.store_id AND a.id=l.service_id
      WHERE a.store_id=$1 AND a.state='open' ORDER BY l.created_at,l.id`,[s]);
    const settlements=await c.query(`SELECT x.id,x.service_id,x.order_id,x.settled_at,o.order_number,o.total_vnd::text,o.status
      FROM dining_settlements x JOIN dining_services d ON d.store_id=x.store_id AND d.id=x.service_id
      JOIN orders o ON o.store_id=x.store_id AND o.id=x.order_id
      WHERE x.store_id=$1 AND (d.state='open' OR x.settled_at>now()-interval '24 hours')
      ORDER BY x.settled_at DESC,x.id`,[s]);
    const byBill=new Map();
    const entries=await c.query(`SELECT sl.settlement_id,sl.service_line_id,sl.quantity,l.item_name,l.menu_snapshot->'detail' AS menu_detail
      FROM dining_settlement_lines sl JOIN dining_service_lines l ON l.store_id=sl.store_id AND l.id=sl.service_line_id
      WHERE sl.store_id=$1 AND sl.settlement_id=ANY($2::uuid[]) ORDER BY l.item_name,l.id`,[s,settlements.rows.map(x=>x.id)]);
    for(const line of entries.rows){
      if(!byBill.has(line.settlement_id))byBill.set(line.settlement_id,[]);
      byBill.get(line.settlement_id).push(line);
    }
    const unavailable=(await c.query(`SELECT id FROM products WHERE store_id=$1 AND status='active' AND dining_unavailable=true`,[s])).rows.map(x=>x.id);
    return {data:{tables:tables.rows,services:services.rows,lines:lines.rows.map(publicLine),
       unavailableProductIds:unavailable,
       remedies:await listRemedies(c,s),
       settlements:settlements.rows.map(x=>({...x,lines:byBill.get(x.id)||[]}))}};
  });
  add('POST','/menu/:id/availability',async(c,s,u,req,m)=>{
    if(!manager.has(m.role)||!hasPermission(m,'edit_products'))fail(403,'forbidden','Cần quyền chỉnh sửa hàng hóa để bật/tắt món.');
    const pid=id(req.params.id), unavailable=Boolean(req.body?.unavailable);
    const q=await c.query("UPDATE products SET dining_unavailable=$3 WHERE store_id=$1 AND id=$2 AND status='active' RETURNING id,dining_unavailable",[s,pid,unavailable]);
    if(!q.rowCount)fail(404,'product_not_found','Không tìm thấy món.');
    await audit(c,s,u,unavailable?'menu_86ed':'menu_restored','product',pid);
    return {data:{productId:pid,unavailable:q.rows[0].dining_unavailable}};
  });
  add('GET','/menu/:id',async(c,s,u,req)=>({data:{menu:await getMenu(c,s,id(req.params.id))}}));
  add('PUT','/menu/:id',async(c,s,u,req,m)=>{
    if(!manager.has(m.role)||!hasPermission(m,'edit_products'))fail(403,'forbidden','Cần quyền chỉnh sửa hàng hóa để cấu hình món.');
    const menu=await saveMenu(c,s,id(req.params.id),req.body);
    await audit(c,s,u,'menu_saved','product',menu.productId);
    return {data:{menu}};
  });
  function recipeView(p){return {productId:p.id,name:p.name,unit:p.unit,version:p.dining_recipe_version,components:p.dining_recipe};}
  add('GET','/recipes/:id',async(c,s,u,req,m)=>{
    if(!manager.has(m.role))fail(403,'forbidden','Chỉ quản lý được xem và cập nhật định lượng.');
    const p=await recipeProduct(c,s,id(req.params.id));
    if(!p)fail(404,'dining_recipe_not_found','Không tìm thấy món trong cửa hàng.');
    return {data:{recipe:recipeView(p)}};
  });
  add('PUT','/recipes/:id',async(c,s,u,req,m)=>{
    if(!manager.has(m.role)||!hasPermission(m,'edit_products'))fail(403,'forbidden','Cần quyền chỉnh sửa hàng hóa để cập nhật định lượng.');
    const p=await saveRecipe(c,s,id(req.params.id),req.body);
    await audit(c,s,u,'recipe_saved','product',p.id);
    return {data:{recipe:recipeView(p)}};
  });
  add('POST','/tables',async(c,s,u,req,m)=>{
    if(!manager.has(m.role))fail(403,'forbidden','Chỉ quản lý được thêm bàn.');
    const b=req.body||{},area=txt(b.area,1,80,'Khu vực'),label=txt(b.label,1,40,'Tên bàn'),capacity=count(b.capacity,100,'Sức chứa');
    const q=await c.query('INSERT INTO dining_tables(store_id,area,label,capacity) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id,area,label,capacity',[s,area,label,capacity]);
    if(!q.rowCount)conflict('dining_table_exists','Tên bàn đã có trong khu vực này.');
    await audit(c,s,u,'table_created','dining_table',q.rows[0].id);
    return {code:201,data:{table:q.rows[0]}};
  });
  add('POST','/services',async(c,s,u,req)=>{
    const b=req.body||{};
    if(b.serviceKind==='takeaway'){
      const counterLabel=txt(b.counterLabel||'Mang đi',1,40,'Nhãn mang đi'), party=count(b.partySize??1,100,'Số khách');
      const nextQ=(await c.query("SELECT COALESCE(MAX(queue_number),0)+1 AS q FROM dining_services WHERE store_id=$1 AND opened_at>=date_trunc('day',now())",[s])).rows[0].q;
      const q=await c.query("INSERT INTO dining_services(store_id,table_id,service_kind,counter_label,queue_number,party_size) VALUES($1,NULL,'takeaway',$2,$3,$4) RETURNING id,table_id,service_kind,counter_label,queue_number,party_size,state",[s,counterLabel,nextQ,party]);
      await audit(c,s,u,'opened_takeaway','dining_service',q.rows[0].id,counterLabel);
      return {code:201,data:{service:q.rows[0]}};
    }
    const table=id(b.tableId), party=count(b.partySize,100,'Số khách');
    const info=await c.query('SELECT capacity FROM dining_tables WHERE store_id=$1 AND id=$2',[s,table]);
    if(!info.rowCount)fail(404,'dining_table_not_found','Không tìm thấy bàn.');
    if(party>info.rows[0].capacity)bad('Số khách vượt sức chứa bàn.');
    const q=await c.query("INSERT INTO dining_services(store_id,table_id,service_kind,party_size) VALUES($1,$2,'dine_in',$3) ON CONFLICT DO NOTHING RETURNING id,table_id,service_kind,counter_label,party_size,state",[s,table,party]);
    if(!q.rowCount)conflict('dining_table_busy','Bàn đã có phiên đang mở.');
    await audit(c,s,u,'opened','dining_service',q.rows[0].id);
    return {code:201,data:{service:q.rows[0]}};
  });
  add('GET','/services/:id/split-preview',async(c,s,u,req)=>{
    const sid=id(req.params.id), waysRaw=req.query?.ways===undefined?2:Number(req.query.ways);
    if(!Number.isInteger(waysRaw)||waysRaw<1||waysRaw>20)bad('Số phần chia phải từ 1 đến 20.');
    const lines=(await c.query(`SELECT id,item_name,quantity,paid_quantity,unit_vnd::text,seat_label,menu_snapshot
      FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND state<>'cancelled' ORDER BY created_at,id`,[s,sid])).rows;
    let total=0n;
    const bySeatMap=new Map();
    for(const l of lines){
      const unpaid=Math.max(0,l.quantity-l.paid_quantity);
      if(unpaid<=0)continue;
      const lineTotal=BigInt(unpaid)*BigInt(l.unit_vnd);
      total+=lineTotal;
      const seat=l.seat_label||'Chung';
      if(!bySeatMap.has(seat))bySeatMap.set(seat,{seatLabel:seat,totalVnd:0n,items:[]});
      const entry=bySeatMap.get(seat);
      entry.totalVnd+=lineTotal;
      entry.items.push({lineId:l.id,itemName:l.item_name,unpaidQuantity:unpaid,lineTotalVnd:lineTotal.toString()});
    }
    const baseShare=total/BigInt(waysRaw), rem=Number(total%BigInt(waysRaw));
    const equalShares=Array.from({length:waysRaw},(_,i)=>(baseShare+(i<rem?1n:0n)).toString());
    return {data:{serviceId:sid,unpaidTotalVnd:total.toString(),ways:waysRaw,equalShares,
      bySeat:[...bySeatMap.values()].map(x=>({...x,totalVnd:x.totalVnd.toString()}))}};
  });

  add('POST','/services/:id/move',async(c,s,u,req)=>{
    const sid=id(req.params.id), target=id(req.body?.tableId);
    const a=await lockService(c,s,sid);
    if(a.table_id===target) return {data:{service:a}};
    const info=await c.query('SELECT capacity FROM dining_tables WHERE store_id=$1 AND id=$2',[s,target]);
    if(!info.rowCount)fail(404,'dining_table_not_found','Không tìm thấy bàn đích.');
    if(a.party_size>info.rows[0].capacity)bad('Bàn đích không đủ sức chứa.');
    try{
      const moved=await c.query('UPDATE dining_services SET table_id=$3,version=version+1 WHERE store_id=$1 AND id=$2 RETURNING id,table_id,party_size,state',[s,sid,target]);
      await audit(c,s,u,'moved','dining_service',sid);
      return {data:{service:moved.rows[0]}};
    }catch(err){
      if(err.code==='23505')conflict('dining_table_busy','Bàn đích đã có phiên đang mở.');
      throw err;
    }
  });

  add('POST','/services/:id/merge',async(c,s,u,req)=>{
    const sourceId=id(req.params.id),targetId=id(req.body?.targetServiceId);
    if(sourceId===targetId)bad('Phải chọn hai bàn khác nhau.');
    const locks=new Map();
    for(const sid of [sourceId,targetId].sort())locks.set(sid,await lockService(c,s,sid));
    const source=locks.get(sourceId),target=locks.get(targetId);
    if(source.version!==req.body?.sourceVersion||target.version!==req.body?.targetVersion)
      conflict('dining_merge_stale','Hai bàn đã thay đổi; làm mới trước khi gộp.');
    const cap=(await c.query('SELECT capacity FROM dining_tables WHERE store_id=$1 AND id=$2',[s,target.table_id])).rows[0];
    if(source.party_size+target.party_size>cap.capacity)bad('Tổng khách vượt sức chứa bàn đích.');
    const rows=(await c.query(`SELECT product_id,unit_vnd::text,paid_quantity,menu_snapshot FROM dining_service_lines
      WHERE store_id=$1 AND service_id=ANY($2::uuid[]) AND state<>'cancelled'`,[s,[sourceId,targetId]])).rows;
    if(rows.some(x=>x.paid_quantity>0))conflict('dining_merge_paid','Chưa hỗ trợ gộp bàn đã thu một phần.');
    if(rows.length>100)conflict('dining_merge_limit','Tối đa 100 dòng món sau khi gộp.');
    const p=new Map();
    for(const row of rows)for(const x of billProducts(row)){
      if(p.has(x.productId)&&p.get(x.productId)!==x.price)conflict('dining_merge_price','Cùng SKU nhưng khác giá đã giữ; tách riêng để đối soát.');
      p.set(x.productId,x.price);
    }
    if(p.size>100)conflict('dining_merge_limit','Tối đa 100 SKU tính tiền sau khi gộp.');
    await c.query(`UPDATE dining_service_lines SET original_service_id=COALESCE(original_service_id,service_id),service_id=$3
       WHERE store_id=$1 AND service_id=$2 AND state<>'cancelled'`,[s,sourceId,targetId]);
    await c.query("UPDATE dining_services SET state='cancelled',merged_into_id=$3,closed_at=now(),version=version+1 WHERE store_id=$1 AND id=$2",[s,sourceId,targetId]);
    await c.query('UPDATE dining_services SET party_size=party_size+$3,version=version+1 WHERE store_id=$1 AND id=$2',[s,targetId,source.party_size]);
    await audit(c,s,u,'merged_source','dining_service',sourceId);
    await audit(c,s,u,'merged_target','dining_service',targetId);
    return {data:{merged:true,sourceId,targetId}};
  });
  add('POST','/services/:id/lines',async(c,s,u,req)=>{
    const sid=id(req.params.id), b=req.body||{}, product=id(b.productId), submission=id(b.submissionId);
    const selection=picks(b.menuSelection);
    const qty=count(b.quantity,999,'Số lượng'),note=txt(b.note,0,240,'Ghi chú'),seatLabel=txt(b.seatLabel||'',0,30,'Ghế'),station=b.station;
    const allergyNote=txt(b.allergyNote||'',0,160,'Ghi chú dị ứng');
    const courseName=['starter','main','dessert','drink'].includes(b.courseName)?b.courseName:'main';
    let weightGrams=null;
    if(b.weightGrams!==undefined&&b.weightGrams!==null&&String(b.weightGrams).trim()!==''){
      const ws=String(b.weightGrams).trim();
      if(!/^[1-9]\d{0,5}$/.test(ws)||Number(ws)>500000)bad('Trọng lượng (gram) không hợp lệ.');
      weightGrams=Number(ws);
    }
    if(!['bar','kitchen'].includes(station))bad('Trạm chế biến không hợp lệ.');
    await lockService(c,s,sid);
    const existing=await c.query('SELECT id,service_id,product_id,quantity,station,note,menu_snapshot FROM dining_service_lines WHERE store_id=$1 AND submission_id=$2',[s,submission]);
    if(existing.rowCount){
      const l=existing.rows[0];
      if(l.service_id!==sid||(l.menu_snapshot.productId||l.product_id)!==product||(l.menu_snapshot.selection?.version??null)!==(selection?.version??null)||JSON.stringify(l.menu_snapshot.selection?.choices||[])!==JSON.stringify(selection?.choices||[])||l.quantity!==qty||l.station!==station||l.note!==note)
        conflict('dining_submission_conflict','Mã lưu lại thuộc món khác.');
      return {data:{line:{id:l.id},replayed:true}};
    }
    const prodStatus=(await c.query('SELECT dining_unavailable FROM products WHERE store_id=$1 AND id=$2',[s,product])).rows[0];
    if(prodStatus?.dining_unavailable) conflict('dining_item_unavailable','Món đang tạm ngưng bán (hết nguyên liệu).');
    const live=(await c.query(`SELECT product_id,unit_vnd::text,menu_snapshot FROM dining_service_lines
      WHERE store_id=$1 AND service_id=$2 AND state<>'cancelled' ORDER BY created_at,id`,[s,sid])).rows;
    if(live.length>=100)bad('Tối đa 100 dòng món đang tính trong một phiên.');
    const prices=new Map();
    for(const row of live)for(const x of billProducts(row))prices.set(x.productId,x.price);
    const {base,price,snapshot}=await snapshotMenu(c,s,product,selection,prices);
    if(Array.isArray(base.dining_recipe)&&base.dining_recipe.length){
      const ingIds=base.dining_recipe.map(r=>r.id).filter(Boolean);
      if(ingIds.length){
        const inv=(await c.query(`SELECT b.product_id, COALESCE(SUM(b.on_hand - b.reserved), 0)::text AS avail
          FROM inventory_balances b WHERE b.store_id=$1 AND b.product_id=ANY($2::uuid[]) GROUP BY b.product_id`,[s,ingIds])).rows;
        const availMap=new Map(inv.map(x=>[x.product_id,BigInt(Math.round(Number(x.avail)*1000))]));
        for(const comp of base.dining_recipe){
          if((availMap.get(comp.id)??0n)<=0n){
            conflict('dining_item_unavailable',`${base.name} đã hết nguyên liệu tồn kho.`);
          }
        }
      }
    }
    if(new Set([...prices.keys(),base.id,...snapshot.addOns.map(x=>x.productId)]).size>100)
      bad('Tối đa 100 SKU tính tiền trong một phiên.');
    const effectivePrice=weightGrams?((BigInt(price)*BigInt(weightGrams)+500n)/1000n).toString():price;
    const q=await c.query(`INSERT INTO dining_service_lines
      (store_id,service_id,product_id,submission_id,item_name,quantity,unit_vnd,station,note,seat_label,allergy_note,course_name,weight_grams,recipe_snapshot,recipe_version,menu_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
      [s,sid,base.id,submission,base.name,qty,effectivePrice,station,note,seatLabel,allergyNote,courseName,weightGrams,JSON.stringify(base.dining_recipe),base.dining_recipe_version,JSON.stringify(snapshot)]);
    if(!q.rowCount)conflict('dining_submission_conflict','Mã lưu món đã được sử dụng.');
    await bump(c,s,sid);
    return {code:201,data:{line:q.rows[0]}};
  });
  add('POST','/services/:id/send',async(c,s,u,req)=>{
    const sid=id(req.params.id);await lockService(c,s,sid);
    const q=await c.query("UPDATE dining_service_lines SET state='sent' WHERE store_id=$1 AND service_id=$2 AND state='draft' RETURNING id",[s,sid]);
    if(q.rowCount){await bump(c,s,sid);await audit(c,s,u,'sent','dining_service',sid);}
    return {data:{sent:q.rowCount}};
  });

  add('POST','/services/:id/close-paid',async(c,s,u,req)=>{
    const sid=id(req.params.id),service=await lockService(c,s,sid);
    if(service.version!==req.body?.version)conflict('dining_stale_bill','Bàn đã thay đổi; kiểm tra lại.');
    const pending=await c.query("SELECT 1 FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND state<>'cancelled' AND paid_quantity<quantity LIMIT 1",[s,sid]);
    if(pending.rowCount)conflict('dining_balance_due','Bàn vẫn còn món chưa thu.');
    const previous=(await c.query('SELECT order_id FROM dining_settlements WHERE store_id=$1 AND service_id=$2 ORDER BY settled_at DESC,id DESC LIMIT 1',[s,sid])).rows[0];
    if(!previous)conflict('dining_no_settlement','Chưa có hóa đơn đã thu để đóng bàn.');
    await c.query("UPDATE dining_services SET state='closed',order_id=$3,closed_at=now(),version=version+1 WHERE store_id=$1 AND id=$2",[s,sid,previous.order_id]);
    await audit(c,s,u,'closed_no_additional_charge','dining_service',sid);
    return {data:{closed:true}};
  });
  add('POST','/services/:id/cancel',async(c,s,u,req)=>{
    const sid=id(req.params.id);await lockService(c,s,sid);
    if((await c.query("SELECT 1 FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND state NOT IN('draft','cancelled') LIMIT 1",[s,sid])).rowCount)
      conflict('dining_active_items','Huỷ món đã gửi theo từng dòng trước khi huỷ phiên.');
    await c.query("UPDATE dining_services SET state='cancelled',closed_at=now() WHERE store_id=$1 AND id=$2",[s,sid]);
    await audit(c,s,u,'cancelled','dining_service',sid);
    return {data:{cancelled:true}};
  });
  add('GET','/services/:id/lines/:lineId/remedy',async(c,s,u,req,m)=>({data:await previewRemedy(c,s,id(req.params.id),id(req.params.lineId),m)}));
  add('POST','/services/:id/lines/:lineId/remedy',(c,s,u,req,m)=>applyRemedy(c,s,u,m,req,
    {sid:id(req.params.id),lid:id(req.params.lineId),lockService,bump}));
  add('POST','/services/:id/lines/:lineId/refund-paid',async(c,s,u,req,m)=>{
    if(!manager.has(m.role)||!hasPermission(m,'void_or_return_order'))fail(403,'forbidden','Quản lý phải duyệt hoàn tiền món đã thu.');
    const sid=id(req.params.id), lid=id(req.params.lineId), b=req.body||{};
    const qty=count(b.quantity,999,'Số suất hoàn'), reason=txt(b.reason,2,240,'Lý do hoàn món');
    const method=['cash','bank_transfer'].includes(b.method)?b.method:'cash';
    const svc=await c.query('SELECT state FROM dining_services WHERE store_id=$1 AND id=$2 FOR UPDATE',[s,sid]);
    if(!svc.rowCount)fail(404,'dining_service_not_found','Không tìm thấy phiên bàn.');
    if(svc.rows[0].state==='cancelled')conflict('dining_service_cancelled','Phiên bàn đã hủy.');
    const q=await c.query('SELECT item_name,paid_quantity,refunded_quantity,unit_vnd::text FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND id=$3 FOR UPDATE',[s,sid,lid]);
    if(!q.rowCount)fail(404,'dining_line_not_found','Không tìm thấy món.');
    const line=q.rows[0], maxRefund=line.paid_quantity-line.refunded_quantity;
    if(qty>maxRefund)conflict('dining_refund_exceeds_paid','Số suất hoàn vượt quá số suất đã thu chưa hoàn.');
    const refundVnd=(BigInt(qty)*BigInt(line.unit_vnd)).toString();
    let cashSessionId=null;
    if(method==='cash'){
      const bal=await c.query(`SELECT COALESCE(SUM(CASE WHEN COALESCE(orig.direction,cm.direction)='in' THEN (CASE WHEN cm.movement_kind='reversal' THEN -cm.amount_vnd ELSE cm.amount_vnd END)
        ELSE -(CASE WHEN cm.movement_kind='reversal' THEN -cm.amount_vnd ELSE cm.amount_vnd END) END),0)::text AS cash_balance
        FROM cash_movements cm LEFT JOIN cash_movements orig ON orig.store_id=cm.store_id AND orig.id=cm.reverses_movement_id
        WHERE cm.store_id=$1 AND COALESCE(orig.method,cm.method)='cash'`,[s]);
      if(BigInt(bal.rows[0].cash_balance)<BigInt(refundVnd))conflict('insufficient_cash_drawer','Quỹ tiền mặt không đủ để hoàn tiền món.');
      const shift=await c.query("SELECT id FROM cash_register_sessions WHERE store_id=$1 AND status='open' FOR UPDATE",[s]);
      if(shift.rowCount)cashSessionId=shift.rows[0].id;
    }
    await c.query('UPDATE dining_service_lines SET refunded_quantity=refunded_quantity+$4 WHERE store_id=$1 AND service_id=$2 AND id=$3',[s,sid,lid,qty]);
    await c.query(`INSERT INTO cash_movements(store_id,direction,category,amount_vnd,method,source_type,source_id,note,actor_user_id,cash_session_id)
      VALUES($1,'out','Hoàn món F&B đã thu',$2::bigint,$3,'dining_paid_refund',$4,$5,$6,$7)`,[s,refundVnd,method,lid,`${line.item_name} × ${qty}: ${reason}`,u,cashSessionId]);
    await bump(c,s,sid);
    await audit(c,s,u,'line_paid_refunded','dining_line',lid,reason);
    return {data:{refunded:true,refundVnd,refundedQuantity:line.refunded_quantity+qty}};
  });
  add('POST','/services/:id/lines/:lineId/status',async(c,s,u,req,m)=>{
    const sid=id(req.params.id), lid=id(req.params.lineId), b=req.body||{};
    await lockService(c,s,sid);
    const q=await c.query('SELECT state,paid_quantity,remake_count FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND id=$3',[s,sid,lid]);
    if(!q.rowCount)fail(404,'dining_line_not_found','Không tìm thấy món.');
    if(q.rows[0].remake_count>0&&b.attempt!==q.rows[0].remake_count)
      conflict('dining_stale_attempt','Đây là lượt chế biến cũ. Tải lại trước khi cập nhật.');
    const flow={draft:['cancelled'],sent:['preparing','cancelled'],preparing:['ready','cancelled'],ready:['served','cancelled'],served:['cancelled']};
    const available=flow[q.rows[0].state];
    if(!available?.includes(b.state))conflict('dining_invalid_transition','Không thể chuyển trạng thái món; tải lại.');
    if(b.state==='cancelled'&&q.rows[0].state!=='draft'&&(!manager.has(m.role)||!hasPermission(m,'void_or_return_order')))fail(403,'forbidden','Quản lý phải duyệt hủy món đã gửi.');
    if(b.state==='cancelled'&&q.rows[0].paid_quantity>0)conflict('dining_item_paid','Món đã thu một phần hoặc toàn bộ; xử lý chứng từ bán thay vì hủy món tại bàn.');
    if(b.state==='cancelled'&&remedyStates.has(q.rows[0].state))
      conflict('dining_remedy_required','Dùng Xử lý món đã chế biến để xác nhận hao hụt trước khi hủy.');
    const reason=b.state==='cancelled'?txt(b.reason,1,240,'Lý do'):'';
    await c.query('UPDATE dining_service_lines SET state=$4,cancel_reason=$5 WHERE store_id=$1 AND service_id=$2 AND id=$3',[s,sid,lid,b.state,reason]);
    await bump(c,s,sid);
    await audit(c,s,u,'line_'+b.state,'dining_line',lid);
    return {data:{state:b.state}};
  });
  registerDiningExtraRoutes(app,{pool,add,lockService,bump,audit});
}
module.exports={registerDiningRoutes,readDiningAllocation,checkDiningSale,closeDiningSale};
