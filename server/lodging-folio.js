'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {authenticate,requireCsrf,ApiError}=require('./auth');
const {UUID_PATTERN,withStore}=require('./db');
const {insertCashMovement}=require('./cashbook-ledger');
const {lockActiveCashSession}=require('./cash-register');
const {priceOf}=require('./lodging-rates');
const {queueRoom}=require('./lodging-housekeeping');
const {roomMoveHistory}=require('./lodging-room-history');
const {lockLodging,previewNight,closeNight,validateUnalteredClosedNights}=require('./lodging-night-close');

const ROOT='/api/stores/:storeId/lodging';
const roles=new Set(['owner','manager']);
const moneyKinds={deposit:'Cọc lưu trú',settlement:'Thu sổ phòng',refund:'Hoàn tiền lưu trú'};
const methods=new Set(['cash','bank_transfer']);
const bookingCols='id,room_id,status,version,checked_in_day::text,checked_out_day::text,nightly_vnd::text,nightly_prices,stay_mode,planned_hours,group_code,payer_name';
const DAY_MS=86400000;
function fail(s,c,m){throw new ApiError(s,c,m);}
function bad(m){fail(400,'validation_error',m);}
function conflict(c,m){fail(409,c,m);}
function uuid(v){
  if(typeof v!=='string'||!UUID_PATTERN.test(v))bad('Mã lưu trú hoặc mã thao tác không hợp lệ.');
  return v.toLowerCase();
}
function day(v){
  if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))bad('Ngày nghiệp vụ không hợp lệ.');
  const d=new Date(v+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)bad('Ngày nghiệp vụ không tồn tại.');
  return v;
}
function addDays(v,n){return new Date(Date.parse(v+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);}
function amount(v,allowZero=false){
  if(!['number','string'].includes(typeof v)||!/^(0|[1-9]\d{0,11})$/.test(String(v)))bad('Số tiền phải nguyên VND, tối đa 999.999.999.999.');
  const n=BigInt(v);
  if(!allowZero&&n===0n)bad('Số tiền phải lớn hơn 0.');
  return n;
}
function desc(v,min=1){
  const x=typeof v==='string'?v.trim():'';
  if(x.length<min||x.length>160||/[\x00-\x1f\x7f]/.test(x))bad('Nội dung ghi sổ không hợp lệ.');
  return x;
}
async function today(c,timezone){
  return (await c.query('SELECT (now() AT TIME ZONE $1)::date::text AS d',[timezone])).rows[0].d;
}
async function findStay(c,s,id,lock=false){
  const q=await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[s,id]);
  if(!q.rowCount)fail(404,'reservation_not_found','Không tìm thấy kỳ ở.');
  return q.rows[0];
}
async function audit(c,s,u,action,rid){
  await c.query("INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,'lodging_reservation',$4)",[s,u,'lodging.'+action,rid]);
}
async function once(c,s,u,key,canonical,op){
  const hash=createHash('sha256').update(JSON.stringify(canonical)).digest();
  const result=await c.query(`INSERT INTO idempotency_records(store_id,actor_user_id,idempotency_key,request_hash)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,[s,u,key,hash]);
  if(!result.rowCount){
    const prior=(await c.query(`SELECT request_hash,response_status,response_body FROM idempotency_records
       WHERE store_id=$1 AND actor_user_id=$2 AND idempotency_key=$3 FOR UPDATE`,[s,u,key])).rows[0];
    if(!prior||!Buffer.from(prior.request_hash).equals(hash))conflict('idempotency_conflict','Mã thao tác đã dùng cho nội dung khác.');
    if(!prior.response_body)conflict('request_in_progress','Thao tác còn đang giữ; kiểm tra lại.');
    return {status:prior.response_status,data:prior.response_body,replayed:true};
  }
  const out=await op();
  await c.query(`UPDATE idempotency_records SET response_status=$4,response_body=$5::jsonb,completed_at=now()
     WHERE store_id=$1 AND actor_user_id=$2 AND idempotency_key=$3`,[s,u,key,out.status||200,JSON.stringify(out.data)]);
  return out;
}
async function totals(c,s,r){
  const q=await c.query(`SELECT
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind IN ('night','service')),0)::text AS charged,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind='deposit'),0)::text AS deposit,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind='settlement'),0)::text AS settlement,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind='refund'),0)::text AS refund
    FROM lodging_folio_entries WHERE store_id=$1 AND reservation_id=$2`,[s,r]);
  const t=q.rows[0];
  return {...t,netReceived:(BigInt(t.deposit)+BigInt(t.settlement)-BigInt(t.refund)).toString(),
    due:(BigInt(t.charged)-BigInt(t.deposit)-BigInt(t.settlement)+BigInt(t.refund)).toString()};
}
async function payerTotals(c,s,r){
  const byPayerRes=await c.query(`SELECT COALESCE(NULLIF(btrim(payer_label),''),'Chính') AS payer_label,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind IN ('night','service')),0)::text AS charged,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind IN ('deposit','settlement')),0) - COALESCE(SUM(amount_vnd) FILTER(WHERE kind='refund'),0) AS net_received
    FROM lodging_folio_entries WHERE store_id=$1 AND reservation_id=$2
    GROUP BY COALESCE(NULLIF(btrim(payer_label),''),'Chính') ORDER BY 1`,[s,r]);
  return byPayerRes.rows.map(p=>({payerLabel:p.payer_label,charged:p.charged,netReceived:String(p.net_received),due:(BigInt(p.charged)-BigInt(p.net_received)).toString()}));
}
function endExclusive(r,d,isCheckout){
  return isCheckout&&d===r.checked_in_day?addDays(d,1):d;
}
function billableRange(r,d,isCheckout){
  if(!r.checked_in_day)conflict('lodging_stay_start_missing','Kỳ ở cũ chưa có ngày nhận phòng đã xác nhận; không tự suy ngày tính tiền.');
  if(d<r.checked_in_day)conflict('invalid_lodging_date','Ngày nghiệp vụ sớm hơn ngày nhận phòng.');
  const till=endExclusive(r,d,isCheckout);
  const expected=Math.round((Date.parse(till)-Date.parse(r.checked_in_day))/DAY_MS);
  if(expected>366)conflict('lodging_stay_too_long','Kỳ ở vượt phạm vi 366 đêm của sổ hiện tại.');
  return {till,expected};
}
async function pendingNights(c,s,r,d,isCheckout){
  if(r.stay_mode==='hourly')return {nights:0,amount:0n};
  const {till,expected}=billableRange(r,d,isCheckout);
  const existing=await c.query(`SELECT business_day::text FROM lodging_folio_entries
    WHERE store_id=$1 AND reservation_id=$2 AND kind='night' AND business_day >= $3::date AND business_day < $4::date`,
    [s,r.id,r.checked_in_day,till]);
  const written=new Set(existing.rows.map(x=>x.business_day));
  let nights=0,amount=0n;
  for(let i=0;i<expected;i++){
    const businessDay=addDays(r.checked_in_day,i);
    if(!written.has(businessDay)){nights++;amount+=BigInt(priceOf(r,businessDay));}
  }
  return {nights,amount};
}
async function postNights(c,s,u,r,d,isCheckout){
  if(r.stay_mode==='hourly')return 0;
  const {till,expected}=billableRange(r,d,isCheckout);
  if(expected<=0)return 0;
  await validateUnalteredClosedNights(c,s,r.id,r.checked_in_day,till);
  const q=await c.query(`INSERT INTO lodging_folio_entries (store_id,reservation_id,kind,business_day,amount_vnd,description,actor_user_id)
    SELECT $1,$2,'night',a::date,COALESCE(($7::jsonb->>to_char(a,'YYYY-MM-DD'))::bigint,$5::bigint),'Tiền phòng theo đêm',$6
    FROM generate_series($3::date::timestamp,$4::date::timestamp-interval '1 day', interval '1 day') a
    ON CONFLICT DO NOTHING RETURNING id`,[s,r.id,r.checked_in_day,till,r.nightly_vnd,u,JSON.stringify(r.nightly_prices)]);
  return q.rowCount;
}
async function addMoney(c,s,u,r,d,kind,n,method,note,payerLabel=''){
  const eid=randomUUID(),refund=kind==='refund';
  const cashSessionId=method==='cash'?await lockActiveCashSession(c,s,{cashOutVnd:refund?n:0n}):null;
  const movement=await insertCashMovement(c,{
    storeId:s,direction:refund?'out':'in',category:moneyKinds[kind],amountVnd:n,method,sourceType:'lodging_folio',sourceId:eid,
    note:note||moneyKinds[kind],actorUserId:u,cashSessionId,includeInPnl:false,
  });
  await c.query(`INSERT INTO lodging_folio_entries(id,store_id,reservation_id,kind,business_day,amount_vnd,description,method,cash_movement_id,payer_label,actor_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[eid,s,r.id,kind,d,n.toString(),note||moneyKinds[kind],method,movement.id,payerLabel,u]);
  return {id:eid,voucherNumber:movement.voucher_number};
}
function registerLodgingFolioRoutes(app,{pool,env}){
  function add(method,suffix,handler){
    app.route({method,url:ROOT+suffix,handler:async(req,res)=>{
      const who=await authenticate(pool,req);if(method!=='GET')requireCsrf(req,env);
      const s=uuid(req.params.storeId);res.header('cache-control','no-store');
      const out=await withStore(pool,who.userId,s,async(c,m)=>{
        if(!roles.has(m.role))fail(403,'forbidden','Chỉ chủ cửa hàng và quản lý được xử lý sổ phòng.');
        if(method!=='GET')await lockLodging(c,s);
        return handler(c,s,who.userId,req,m);
      });
      if(out.replayed)res.header('idempotent-replayed','true');
      return res.code(out.status||200).send(out.data);
    }});
  }
  add('GET','/folio/night-close',async(c,s,u,req,m)=>({data:await previewNight(c,s,m.timezone,req.query?.day)}));
  add('POST','/folio/night-close',(c,s,u,req,m)=>closeNight(c,s,u,m.timezone,req.body?.day));
  add('GET','/reservations/:id/folio',async(c,s,u,req,m)=>{
    const id=uuid(req.params.id), r=await findStay(c,s,id,true),d=await today(c,m.timezone);
    const q=await c.query(`SELECT e.id,e.kind,e.business_day::text,e.amount_vnd::text,e.description,e.method,e.payer_label,e.created_at,v.voucher_number
     FROM lodging_folio_entries e LEFT JOIN cash_movements v ON v.store_id=e.store_id AND v.id=e.cash_movement_id
     WHERE e.store_id=$1 AND e.reservation_id=$2 ORDER BY e.business_day,e.created_at,e.id`,[s,id]);
    const t=await totals(c,s,id);
    const pending=r.status==='in_house'&&r.checked_in_day?await pendingNights(c,s,r,d,true):{nights:0,amount:0n};
    let hourlyPending=0n;
    if(r.status==='in_house'&&r.stay_mode==='hourly'&&r.room_id){
      const rm=(await c.query('SELECT hourly_base_vnd::text,hourly_extra_vnd::text,hourly_base_hours FROM lodging_rooms WHERE store_id=$1 AND id=$2',[s,r.room_id])).rows[0];
      if(rm){
        const extraH=Math.max(0,(r.planned_hours||2)-(rm.hourly_base_hours||2));
        hourlyPending=BigInt(rm.hourly_base_vnd)+BigInt(extraH)*BigInt(rm.hourly_extra_vnd);
      }
    }
    return {data:{stay:r,today:d,entries:q.rows,roomMoves:await roomMoveHistory(c,s,id),totals:t,byPayer:await payerTotals(c,s,id),checkoutPreview:{
      nightsPending:pending.nights,roomPendingVnd:(pending.amount+hourlyPending).toString(),due:(BigInt(t.due)+pending.amount+hourlyPending).toString()}}};
  });
  add('POST','/reservations/:id/folio/entries',async(c,s,u,req,m)=>{
    const id=uuid(req.params.id),b=req.body||{},key=uuid(b.submissionId),kind=b.kind,n=amount(b.amountVnd);
    if(!['deposit','settlement','refund','service'].includes(kind))bad('Loại bút ghi không hợp lệ.');
    const method=kind==='service'?null:b.method;
    if(kind!=='service'&&!methods.has(method))bad('Chỉ dùng tiền mặt hoặc chuyển khoản đã được xác nhận.');
    const note=desc(b.description,kind==='service'||kind==='refund'?1:0);
    const payerLabel=typeof b.payerLabel==='string'?b.payerLabel.trim().slice(0,80):'';
    return once(c,s,u,key,{op:'lodging.folio.entry',id,kind,method,n:n.toString(),note,payerLabel},async()=>{
      const r=await findStay(c,s,id,true),d=await today(c,m.timezone);
      let entry;
      if(kind==='service'){
        if(r.status!=='in_house'||!r.checked_in_day)conflict('folio_not_in_house','Chỉ ghi dịch vụ cho kỳ ở đang mở có ngày nhận phòng.');
        const q=await c.query(`INSERT INTO lodging_folio_entries(store_id,reservation_id,kind,business_day,amount_vnd,description,payer_label,actor_user_id)
          VALUES($1,$2,'service',$3,$4,$5,$6,$7) RETURNING id`,[s,id,d,n.toString(),note,payerLabel,u]);
        entry=q.rows[0];
      }else{
        const t=await totals(c,s,id);
        if(kind==='deposit'&&r.status!=='reserved')conflict('folio_deposit_closed','Chỉ ghi tiền cọc trước khi khách nhận phòng.');
        if(kind==='settlement'&&(r.status!=='in_house'||n>BigInt(t.due)))conflict('folio_overpayment','Chỉ thu khoản đã lên sổ, không vượt số còn thiếu.');
        if(kind==='refund'){
          if(!['reserved','in_house','cancelled','no_show'].includes(r.status))conflict('folio_closed','Không hoàn trực tiếp trên sổ đã tất toán.');
          const potentialCharge=r.status==='in_house'&&r.checked_in_day?
            (await pendingNights(c,s,r,d,true)).amount:0n;
          if(n>BigInt(t.netReceived)-BigInt(t.charged)-potentialCharge)conflict('folio_refund_exceeds_credit','Tiền hoàn vượt phần thừa sau các phí phải tính.');
        }
        entry=await addMoney(c,s,u,r,d,kind,n,method,note,payerLabel);
        if(kind==='deposit'){
          await c.query('UPDATE lodging_reservations SET deposit_vnd=COALESCE(deposit_vnd,0)+$3::bigint WHERE store_id=$1 AND id=$2',[s,id,n.toString()]);
        }
      }
      await audit(c,s,u,'folio_'+kind,id);
      return {status:201,data:{entry,totals:await totals(c,s,id)}};
    });
  });
  add('POST','/folio/night-audit',async(c,s,u,req,m)=>{
    const cutoff=day(req.body?.cutoff),d=await today(c,m.timezone);
    if(cutoff>d)bad('Không ghi tiền cho đêm chưa kết thúc.');
    if(cutoff<addDays(d,-366))bad('Mốc ghi sổ tối đa 366 ngày trước.');
    const bookings=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND status='in_house'
      AND stay_mode <> 'hourly' AND checked_in_day IS NOT NULL AND checked_in_day<$2::date ORDER BY id FOR UPDATE`,[s,cutoff])).rows;
    let posted=0;
    for(const r of bookings){const n=await postNights(c,s,u,r,cutoff,false);posted+=n;if(n)await audit(c,s,u,'folio_nights_posted',r.id);}
    const skipped=(await c.query("SELECT count(*)::int AS n FROM lodging_reservations WHERE store_id=$1 AND status='in_house' AND stay_mode <> 'hourly' AND checked_in_day IS NULL",[s])).rows[0].n;
    return {data:{cutoff,posted,stays:bookings.length,skippedMissingCheckIn:skipped}};
  });
  add('POST','/reservations/:id/folio/checkout',async(c,s,u,req,m)=>{
    const id=uuid(req.params.id),b=req.body||{},key=uuid(b.submissionId),n=amount(b.amountVnd??0,true);
    const lateFee=b.lateCheckoutFeeVnd===undefined?0n:amount(b.lateCheckoutFeeVnd,true);
    const actualHours=b.actualHours===undefined?null:Number(b.actualHours);
    if(actualHours!==null&&(!Number.isInteger(actualHours)||actualHours<1||actualHours>48))bad('Số giờ thực tế phải nguyên từ 1 đến 48.');
    const method=n===0n?null:b.method;
    if(n>0n&&!methods.has(method))bad('Cần chọn phương thức đã nhận tiền.');
    return once(c,s,u,key,{op:'lodging.folio.checkout',id,n:n.toString(),method,lateFee:lateFee.toString(),actualHours},async()=>{
      const initial=await findStay(c,s,id);
      const rm=(await c.query('SELECT id,hourly_base_vnd::text,hourly_extra_vnd::text,hourly_base_hours FROM lodging_rooms WHERE store_id=$1 AND id=$2 FOR UPDATE',[s,initial.room_id])).rows[0];
      const r=await findStay(c,s,id,true);
      if(r.room_id!==initial.room_id||r.status!=='in_house')conflict('folio_closed','Kỳ ở đã thay đổi hoặc đã đóng.');
      const d=await today(c,m.timezone);
      const posted=await postNights(c,s,u,r,d,true);
      if(r.stay_mode==='hourly'&&rm){
        const hrs=actualHours??r.planned_hours??2;
        const extraH=Math.max(0,hrs-(rm.hourly_base_hours||2));
        const hCharge=BigInt(rm.hourly_base_vnd)+BigInt(extraH)*BigInt(rm.hourly_extra_vnd);
        if(hCharge>0n){
          await c.query(`INSERT INTO lodging_folio_entries(store_id,reservation_id,kind,business_day,amount_vnd,description,actor_user_id)
            VALUES($1,$2,'service',$3,$4,$5,$6)`,[s,id,d,hCharge.toString(),`Tiền phòng theo giờ (${hrs} giờ)`,u]);
        }
      }
      if(lateFee>0n){
        await c.query(`INSERT INTO lodging_folio_entries(store_id,reservation_id,kind,business_day,amount_vnd,description,actor_user_id)
          VALUES($1,$2,'service',$3,$4,'Phụ thu trả phòng muộn',$5)`,[s,id,d,lateFee.toString(),u]);
      }
      const t=await totals(c,s,id),due=BigInt(t.due);
      if(due<0n)conflict('folio_refund_required','Còn khoản thu thừa. Ghi hoàn tiền trước khi tất toán.');
      if(n!==due)conflict('folio_payment_mismatch','Số thu cuối phải khớp số còn thiếu sau khi ghi đủ các đêm; tải sổ để đối chiếu.');
      const settlement=n>0n?await addMoney(c,s,u,r,d,'settlement',n,method,'Thu tất toán sổ phòng'):null;
      await c.query(`UPDATE lodging_reservations SET status='departed',checked_out_day=$3,version=version+1
       WHERE store_id=$1 AND id=$2`,[s,id,d]);
      await c.query("UPDATE lodging_rooms SET condition='dirty',version=version+1 WHERE store_id=$1 AND id=$2",[s,r.room_id]);
      await queueRoom(c,s,u,r.room_id,'checkout');
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2 AND night >= $3::date',[s,id,d]);
      await audit(c,s,u,'folio_checked_out',id);
      return {data:{status:'departed',posted,settlement,totals:await totals(c,s,id)}};
    });
  });
  add('GET','/folio/daily',async(c,s,u,req,m)=>{
    const d=req.query?.day===undefined?await today(c,m.timezone):day(req.query.day);
    const q=await c.query(`SELECT
      COALESCE(SUM(amount_vnd) FILTER(WHERE kind='night'),0)::text AS room,
      COALESCE(SUM(amount_vnd) FILTER(WHERE kind='service'),0)::text AS service,
      COALESCE(SUM(amount_vnd) FILTER(WHERE kind='deposit'),0)::text AS deposit,
      COALESCE(SUM(amount_vnd) FILTER(WHERE kind='settlement'),0)::text AS settlement,
      COALESCE(SUM(amount_vnd) FILTER(WHERE kind='refund'),0)::text AS refund,
      COALESCE(SUM(CASE WHEN kind='refund' THEN -amount_vnd ELSE amount_vnd END) FILTER(WHERE method='cash'),0)::text AS cash_net,
      COALESCE(SUM(CASE WHEN kind='refund' THEN -amount_vnd ELSE amount_vnd END) FILTER(WHERE method='bank_transfer'),0)::text AS bank_net
      FROM lodging_folio_entries WHERE store_id=$1 AND business_day=$2::date`,[s,d]);
    return {data:{day:d,...q.rows[0]}};
  });
}
module.exports={registerLodgingFolioRoutes};
