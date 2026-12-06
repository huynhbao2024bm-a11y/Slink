'use strict';

const {randomUUID}=require('node:crypto');
const {ApiError}=require('./auth');
function fail(s,c,m){throw new ApiError(s,c,m);}
function date(value){
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))
    fail(400,'lodging_close_date','Chọn ngày nghiệp vụ hợp lệ.');
  const time=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(time.getTime())||time.toISOString().slice(0,10)!==value)
    fail(400,'lodging_close_date','Ngày nghiệp vụ không tồn tại.');
  return value;
}
function offset(d,n){return new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);}
async function lockLodging(c,s){
  // Every mutation in lodging, including per-stay checkout and old night posting,
  // takes this property transaction lock before any room/reservation locks.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('slink-lodging'),hashtext($1))",[s]);
}
const action='lodging.business_day_closed';
async function closures(c,s){
  const q=await c.query(`SELECT entity_id,metadata,occurred_at FROM audit_events
    WHERE store_id=$1 AND action='lodging.business_day_closed'
    ORDER BY metadata->>'businessDay' DESC LIMIT 10`,[s]);
  return q.rows.map(x=>({...x.metadata,id:x.entity_id,closedAt:x.occurred_at}));
}
async function byDay(c,s,day){
  const q=await c.query(`SELECT entity_id,metadata,occurred_at FROM audit_events
    WHERE store_id=$1 AND action='lodging.business_day_closed' AND metadata->>'businessDay'=$2`,[s,day]);
  const x=q.rows[0];
  return x?{...x.metadata,id:x.entity_id,closedAt:x.occurred_at}:null;
}
async function validateUnalteredClosedNights(c,s,r,from,to){
  const result=await c.query(`SELECT a.metadata->>'businessDay' AS day FROM audit_events a
    WHERE a.store_id=$1 AND a.action='lodging.business_day_closed'
      AND a.metadata->>'businessDay' >= $2 AND a.metadata->>'businessDay' < $3
      AND NOT EXISTS(SELECT 1 FROM lodging_folio_entries e
        WHERE e.store_id=$1 AND e.reservation_id=$4 AND e.kind='night' AND e.business_day=(a.metadata->>'businessDay')::date)
    LIMIT 1`,[s,from,to,r]);
  if(result.rowCount)fail(409,'lodging_closed_night_missing','Sổ kỳ ở thiếu bút ghi vào ngày đã chốt. Cần đối soát; không tự sửa ngày đã chốt.');
}
async function localDay(c,timezone){
  return (await c.query('SELECT (now() AT TIME ZONE $1)::date::text AS d',[timezone])).rows[0].d;
}
async function plan(c,s,d){
  const {rows}=await c.query(`SELECT r.id,r.guest_name,r.status,r.arrival::text,r.departure::text,r.checked_in_day::text,
      r.checked_out_day::text,COALESCE((r.nightly_prices->>(($2::date)::text))::bigint,r.nightly_vnd)::text AS nightly_vnd,COALESCE(nightRoom.room_code,room.room_code,r.requested_room_type,'Chưa gán phòng') AS room_code,e.id AS entry_id,e.amount_vnd::text AS existing_vnd
    FROM lodging_reservations r LEFT JOIN lodging_rooms room ON room.store_id=r.store_id AND room.id=r.room_id
    LEFT JOIN lodging_room_nights n ON n.store_id=r.store_id AND n.reservation_id=r.id AND n.night=$2::date
    LEFT JOIN lodging_rooms nightRoom ON nightRoom.store_id=n.store_id AND nightRoom.id=n.room_id
    LEFT JOIN lodging_folio_entries e ON e.store_id=r.store_id AND e.reservation_id=r.id AND e.kind='night' AND e.business_day=$2::date
    WHERE r.store_id=$1 AND r.stay_mode <> 'hourly' AND ((r.status='reserved' AND r.arrival <= $2::date)
     OR (r.status='in_house' AND (r.checked_in_day IS NULL OR r.checked_in_day <= $2::date))
     OR (r.status='departed' AND r.checked_in_day <= $2::date AND r.checked_out_day >= $2::date))
    ORDER BY COALESCE(nightRoom.room_code,room.room_code,r.requested_room_type,''),r.id`,[s,d]);
  const blockers=[],charges=[];
  for(const r of rows){
    const item={reservationId:r.id,roomCode:r.room_code,guestName:r.guest_name,arrival:r.arrival,departure:r.departure};
    if(r.status==='reserved')blockers.push({...item,kind:'arrival_pending'});
    else if(r.status==='in_house'&&!r.checked_in_day)blockers.push({...item,kind:'check_in_unknown'});
    else if(r.status==='in_house'&&r.departure<=d)blockers.push({...item,kind:'departure_pending'});
    else if(r.status==='in_house'||r.checked_out_day>d||r.checked_in_day===d&&r.checked_out_day===d){
      if(r.status==='departed'&&!r.entry_id)blockers.push({...item,kind:'departed_night_missing'});
      else charges.push({...item,entryId:r.entry_id,amountVnd:r.existing_vnd??r.nightly_vnd});
    }
  }
  return {blockers,charges,expectedRoomVnd:charges.reduce((sum,r)=>sum+BigInt(r.amountVnd),0n).toString()};
}
async function previewNight(c,s,timezone,value){
  const d=await localDay(c,timezone),history=await closures(c,s),latest=history[0]?.businessDay||null;
  const next=latest?offset(latest,1):offset(d,-1);
  const businessDay=value===undefined?next:date(value);
  const previous=businessDay<=d?await byDay(c,s,businessDay):null;
  const ready=businessDay<d&&businessDay>=offset(d,-366)&&(!latest||businessDay===next)&&!previous;
  const context={today:d,businessDay,next,latest,firstDay:!latest,history,closed:previous,canClose:false};
  if(!ready)return {...context,blockers:[],charges:[],expectedRoomVnd:'0'};
  const p=await plan(c,s,businessDay);
  return {...context,...p,canClose:p.blockers.length===0};
}
async function closeNight(c,s,u,timezone,value){
  const businessDay=date(value);
  const existing=await byDay(c,s,businessDay);
  if(existing)return {status:200,data:{closure:existing},replayed:true};
  const p=await previewNight(c,s,timezone,businessDay);
  if(p.businessDay>=p.today||p.businessDay<offset(p.today,-366))
    fail(409,'lodging_close_date','Chỉ chốt ngày đã kết thúc, trong 366 ngày gần đây.');
  if(p.latest&&businessDay!==p.next)
    fail(409,'lodging_close_sequence','Phải chốt lần lượt. Ngày tiếp theo: '+p.next+'.');
  if(p.blockers.length)
    fail(409,'lodging_close_blocked','Còn '+p.blockers.length+' lượt đến/về hoặc sổ phòng chưa xử lý. Chưa ghi tiền cho ngày này.');
  let newlyPosted=0,newlyPostedVnd=0n;
  for(const line of p.charges){
    if(line.entryId)continue;
    const written=await c.query(`INSERT INTO lodging_folio_entries(store_id,reservation_id,kind,business_day,amount_vnd,description,actor_user_id)
      VALUES($1,$2,'night',$3,$4,'Tiền phòng chốt ngày',$5) RETURNING id`,[s,line.reservationId,businessDay,line.amountVnd,u]);
    line.entryId=written.rows[0].id;
    newlyPosted+=1;
    newlyPostedVnd+=BigInt(line.amountVnd);
  }
  // Sum every room-night recorded on the date but keep cash separate.
  const {rows:[ledger]}=await c.query(`SELECT
    count(*) FILTER(WHERE kind='night')::int AS room_count,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind='night'),0)::text AS room_vnd,
    COALESCE(SUM(amount_vnd) FILTER(WHERE kind='service'),0)::text AS service_vnd,
    COALESCE(SUM(CASE WHEN kind='refund' THEN -amount_vnd ELSE amount_vnd END) FILTER(WHERE method='cash'),0)::text AS cash_net,
    COALESCE(SUM(CASE WHEN kind='refund' THEN -amount_vnd ELSE amount_vnd END) FILTER(WHERE method='bank_transfer'),0)::text AS bank_net
    FROM lodging_folio_entries WHERE store_id=$1 AND business_day=$2::date`,[s,businessDay]);
  const closure={businessDay,timezone,newlyPosted,newlyPostedVnd:newlyPostedVnd.toString(),alreadyPosted:p.charges.length-newlyPosted,
    ...ledger};
  const id=randomUUID();
  const q=await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,metadata)
    VALUES($1,$2,$3,'lodging_business_day',$4,$5::jsonb) RETURNING occurred_at`,[s,u,action,id,JSON.stringify(closure)]);
  return {status:201,data:{closure:{...closure,id,closedAt:q.rows[0].occurred_at}}};
}
module.exports={lockLodging,previewNight,closeNight,validateUnalteredClosedNights};
