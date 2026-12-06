'use strict';

const { authenticate, requireCsrf, ApiError } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const {lockLodging}=require('./lodging-night-close');
const {buildRatePlan,configureRates,confirmRates,priceOf}=require('./lodging-rates');
const {queueRoom,activeJob}=require('./lodging-housekeeping');
const {moveReplay}=require('./lodging-room-history');
const {registerLodgingExtraRoutes}=require('./lodging-extra');
const DAY = 86400000;
const roles = new Set(['owner', 'manager']);
const ROOT = '/api/stores/:storeId/lodging';
const bookingCols = 'id,room_id,requested_room_type,stay_mode,planned_hours,group_code,payer_name,guest_name,guest_count,arrival::text,departure::text,nightly_vnd::text,status,reason,version,checked_in_day::text,checked_out_day::text,nightly_prices,deposit_vnd::text,card_auth_vnd::text,card_auth_ref,rate_plan_code,channel_source,commission_bps,checkout_debt_vnd::text,hold_expires_at';
const roomCols = 'id,room_code,room_type,capacity,nightly_vnd::text,hourly_base_vnd::text,hourly_extra_vnd::text,hourly_base_hours,condition,assigned_housekeeper,version';

function fail(status, code, message) { throw new ApiError(status, code, message); }
function invalid(message) { fail(400,'validation_error',message); }
function conflict(code,message) { fail(409,code,message); }
function id(value) { if (typeof value !== 'string' || !UUID_PATTERN.test(value)) invalid('Mã bản ghi không hợp lệ.'); return value.toLowerCase(); }
function text(v, max, title, min = 1) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max || /[\x00-\x1f\x7f]/.test(s)) invalid(title + ' không hợp lệ.');
  return s;
}
function num(v, lo, hi, title) {
  if ((typeof v !== 'number' && typeof v !== 'string') || !/^(0|[1-9]\d{0,11})$/.test(String(v))) invalid(title + ' không hợp lệ.');
  const n=Number(v);
  if (!Number.isSafeInteger(n) || n < lo || n > hi) invalid(title + ' không hợp lệ.');
  return n;
}
function date(v) {
  if (typeof v !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(v)) invalid('Ngày phải có dạng YYYY-MM-DD.');
  const d = new Date(v+'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== v) invalid('Ngày không tồn tại.');
  return v;
}
function plus(v,n) { return new Date(Date.parse(v+'T00:00:00Z') + n*DAY).toISOString().slice(0,10); }
function nights(a,b,max) {
  const count = (Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/DAY;
  if (!(count>0 && count<=max)) invalid('Ngày kết thúc phải sau ngày bắt đầu, tối đa '+max+' đêm.');
  return Array.from({length:count},(_,i)=>plus(a,i));
}
async function today(client, timezone) {
  const q=await client.query('SELECT (now() AT TIME ZONE $1)::date::text AS d',[timezone]);
  return q.rows[0].d;
}
async function audit(c,s,u,action,entity,rid,reason='') {
  await c.query(`INSERT INTO audit_events (store_id,actor_user_id,action,entity_type,entity_id,reason)
                 VALUES ($1,$2,$3,$4,$5,$6)`,[s,u,action,entity,rid,reason]);
}
async function lockRoom(c,s,rid) {
  const r=await c.query(`SELECT ${roomCols} FROM lodging_rooms WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,rid]);
  if(!r.rowCount) fail(404,'room_not_found','Không tìm thấy phòng.');
  return r.rows[0];
}
function registerLodgingRoutes(app,{pool,env}) {
  function add(method, suffix, handler) {
    app.route({method,url:ROOT+suffix,handler:async(request,reply)=>{
      reply.header('cache-control','no-store');
      const auth=await authenticate(pool,request);
      if(method!=='GET') requireCsrf(request,env);
      const storeId=id(request.params.storeId);
      const result=await withStore(pool,auth.userId,storeId,async(c,m)=>{
        if(!roles.has(m.role)) fail(403,'forbidden','Lưu trú chỉ mở cho chủ cửa hàng và quản lý.');
        if(method!=='GET')await lockLodging(c,storeId);
        return handler(c,storeId,auth.userId,request,m);
      });
      return reply.code(result.code||200).send(result.data);
    }});
  }
  add('GET','',async(c,s,u,req,m)=>{
    const d=await today(c,m.timezone);
    const from=req.query?.from===undefined?d:date(req.query.from);
    const to=req.query?.to===undefined?plus(from,14):date(req.query.to);
    nights(from,to,45);
    const rooms=await c.query(`SELECT ${roomCols} FROM lodging_rooms WHERE store_id=$1 ORDER BY room_code`,[s]);
    const reservations=await c.query(`SELECT ${bookingCols} FROM lodging_reservations
       WHERE store_id=$1 AND ((arrival < $3::date AND departure > $2::date) OR status='in_house' OR (status='reserved' AND arrival <= $4::date)
           OR (checked_out_day >= $2::date AND checked_out_day < $3::date))
       ORDER BY arrival,room_id,id`,[s,from,to,d]);
    const roomNights=await c.query(`SELECT n.room_id,n.reservation_id,n.night::text,b.status,b.checked_in_day::text
      FROM lodging_room_nights n JOIN lodging_reservations b ON b.store_id=n.store_id AND b.id=n.reservation_id
      WHERE n.store_id=$1 AND n.night >= $2::date AND n.night < $3::date
      ORDER BY n.night,n.room_id`,[s,from,to]);
    return {data:{today:d,from,to,rooms:rooms.rows,reservations:reservations.rows,roomNights:roomNights.rows}};
  });
  add('POST','/rooms',async(c,s,u,req)=>{
    const b=req.body||{};
    const code=text(b.code,24,'Mã phòng').toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9._-]{0,23}$/.test(code)) invalid('Mã phòng chỉ gồm chữ ASCII, số, dấu chấm, gạch dưới hoặc gạch nối.');
    const type=text(b.type,80,'Loại phòng');
    const capacity=num(b.capacity,1,50,'Sức chứa');
    const price=num(b.nightlyVnd,0,999999999999,'Giá phòng');
    const q=await c.query(`INSERT INTO lodging_rooms(store_id,room_code,room_type,capacity,nightly_vnd)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(store_id,room_code) DO NOTHING RETURNING ${roomCols}`,[s,code,type,capacity,price]);
    if(!q.rowCount) conflict('room_code_exists','Mã phòng đã tồn tại.');
    await audit(c,s,u,'lodging.room_created','lodging_room',q.rows[0].id);
    return {code:201,data:{room:q.rows[0]}};
  });
  add('POST','/rooms/:id/condition',async(c,s,u,req,m)=>{
    const rid=id(req.params.id), b=req.body||{};
    const condition=b.condition;
    if(!['clean','dirty','out_of_service'].includes(condition)) invalid('Tình trạng phòng không hợp lệ.');
    const room=await lockRoom(c,s,rid);
    if(room.version!==num(b.version,1,2147483647,'Phiên bản')) conflict('stale_record','Phòng đã đổi trạng thái; hãy tải lại.');
    if(condition==='clean'&&(room.condition==='dirty'||await activeJob(c,s,rid)))conflict('housekeeping_verification_required','Buồng còn việc dọn; cần kiểm buồng trước khi mở lại.');
    if(room.condition===condition) return {data:{room}};
    if(condition==='dirty'&&(await c.query("SELECT 1 FROM lodging_reservations WHERE store_id=$1 AND room_id=$2 AND status='in_house' LIMIT 1",[s,rid])).rowCount)
      conflict('room_in_use','Buồng còn khách. Luồng này chỉ giao dọn buồng đã bàn giao.');
    if(condition==='out_of_service'){
      const active=await c.query(`SELECT 1 FROM lodging_reservations
        WHERE store_id=$1 AND room_id=$2 AND (status='in_house' OR (status='reserved' AND departure>$3::date)) LIMIT 1`,[s,rid,await today(c,m.timezone)]);
      if(active.rowCount) conflict('room_in_use','Phòng có khách hoặc đặt chỗ hiệu lực; không thể khóa.');
    }
    const q=await c.query(`UPDATE lodging_rooms SET condition=$3,version=version+1 WHERE store_id=$1 AND id=$2 RETURNING ${roomCols}`,[s,rid,condition]);
    if(condition==='dirty'||(condition==='out_of_service'&&room.condition==='dirty'))await queueRoom(c,s,u,rid,'manual');
    await audit(c,s,u,'lodging.room_condition','lodging_room',rid,condition);
    return {data:{room:q.rows[0]}};
  });
  add('POST','/rates/preview',async(c,s,u,req)=>{
    const b=req.body||{},kind=b.kind;
    if(!['booking','edit','extend'].includes(kind))invalid('Loại xác nhận giá không hợp lệ.');
    const existing=kind==='booking'?null:(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2`,
      [s,id(b.reservationId)])).rows[0];
    if(kind!=='booking'&&!existing)fail(404,'reservation_not_found','Không tìm thấy kỳ ở.');
    if(existing&&existing.version!==num(b.version,1,2147483647,'Phiên bản'))conflict('stale_record','Kỳ ở đã thay đổi; hãy làm mới.');
    if(kind==='edit'&&existing.status!=='reserved'||kind==='extend'&&existing.status!=='in_house')
      conflict('invalid_transition','Kỳ ở không còn ở trạng thái tương ứng.');
    const rid=kind==='extend'?existing.room_id:id(b.roomId);
    const r=(await c.query(`SELECT ${roomCols} FROM lodging_rooms WHERE store_id=$1 AND id=$2`,[s,rid])).rows[0];
    if(!r)fail(404,'room_not_found','Không tìm thấy phòng.');
    const arrival=kind==='extend'?existing.arrival:date(b.arrival);
    const departure=date(b.departure);
    const p=await buildRatePlan(c,s,r,{kind,existing,arrival,departure});
    return {data:{roomId:rid,roomCode:r.room_code,...p}};
  });
  add('PUT','/rooms/:id/rates',async(c,s,u,req,m)=>{
    if(m.role!=='owner')fail(403,'forbidden','Chỉ chủ cơ sở được sửa biểu giá phòng.');
    const r=await lockRoom(c,s,id(req.params.id));
    return {data:await configureRates(c,s,u,r.id,req.body,await today(c,m.timezone))};
  });
  add('PUT','/rooms/:id/hourly-rates',async(c,s,u,req,m)=>{
    if(m.role!=='owner')fail(403,'forbidden','Chỉ chủ cơ sở được sửa giá theo giờ.');
    const r=await lockRoom(c,s,id(req.params.id)), b=req.body||{};
    const baseVnd=num(b.hourlyBaseVnd??0,0,999999999999,'Giá giờ đầu');
    const extraVnd=num(b.hourlyExtraVnd??0,0,999999999999,'Giá mỗi giờ thêm');
    const baseHours=num(b.hourlyBaseHours??2,1,12,'Số giờ khung đầu');
    const updated=(await c.query(`UPDATE lodging_rooms SET hourly_base_vnd=$3,hourly_extra_vnd=$4,hourly_base_hours=$5,version=version+1
      WHERE store_id=$1 AND id=$2 RETURNING ${roomCols}`,[s,r.id,baseVnd,extraVnd,baseHours])).rows[0];
    await audit(c,s,u,'lodging.hourly_rates_saved','lodging_room',r.id,`${baseVnd}/${baseHours}h + ${extraVnd}/h`);
    return {data:{room:updated}};
  });
  add('POST','/reservations',async(c,s,u,req,m)=>{
    const b=req.body||{};
    const stayMode=b.stayMode==='hourly'?'hourly':'nightly';
    const plannedHours=stayMode==='hourly'?num(b.plannedHours??2,1,24,'Số giờ dự kiến'):2;
    const rid=b.roomId?id(b.roomId):null;
    const requestedType=!rid?text(b.roomType,80,'Loại phòng'):null;
    const groupCode=b.groupCode!==undefined?text(b.groupCode,40,'Mã đoàn',0):'';
    const payerName=b.payerName!==undefined?text(b.payerName,120,'Người thanh toán',0):'';
    const channelSource=text(b.channelSource||'direct',40,'Nguồn đặt');
    const commissionBps=num(b.commissionBps??0,0,10000,'Hoa hồng OTA (bps)');
    const ratePlanCode=b.ratePlanCode!==undefined?text(b.ratePlanCode,40,'Mã gói giá',0):'';
    const holdExpiresAt=b.holdExpiresAt?text(b.holdExpiresAt,40,'Hạn giữ chỗ'):null;
    if(holdExpiresAt&&Number.isNaN(Date.parse(holdExpiresAt))) invalid('Hạn giữ chỗ không hợp lệ.');
    const submission=id(b.submissionId), arrival=date(b.arrival), departure=date(b.departure);
    const dates=stayMode==='hourly'&&arrival===departure?[]:nights(arrival,departure,stayMode==='hourly'?2:90);
    const guest=text(b.guestName,120,'Tên khách'), count=num(b.guestCount,1,50,'Số khách');
    const existing=await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND submission_id=$2`,[s,submission]);
    function replay(f){
      if(f.room_id!==rid || f.requested_room_type!==requestedType || f.stay_mode!==stayMode || f.arrival!==arrival || f.departure!==departure || f.guest_name!==guest || f.guest_count!==count)
        conflict('submission_conflict','Mã gửi lại thuộc yêu cầu khác.');
      return {data:{reservation:f,replayed:true}};
    }
    if(existing.rowCount) return replay(existing.rows[0]);
    if(arrival<await today(c,m.timezone)) invalid('Không thể đặt ngày đến trong quá khứ.');
    let nightlyVnd='0', nightlyPrices={};
    if(rid){
      const room=await lockRoom(c,s,rid);
      if(room.condition==='out_of_service') conflict('room_unavailable','Phòng đang bị khóa kỹ thuật.');
      if(count>room.capacity) invalid('Số khách vượt sức chứa phòng.');
      if(stayMode==='nightly'){
        const plan=await buildRatePlan(c,s,room,{arrival,departure});
        confirmRates(plan,b.pricingSignature);
        nightlyPrices=plan.nightlyPrices;
      }
      nightlyVnd=room.nightly_vnd;
    }else{
      if(stayMode==='hourly') invalid('Đặt theo giờ cần chọn phòng cụ thể.');
      const poolRooms=(await c.query(`SELECT ${roomCols} FROM lodging_rooms WHERE store_id=$1 AND room_type=$2 AND condition<>'out_of_service' AND capacity>=$3 ORDER BY room_code FOR UPDATE`,[s,requestedType,count])).rows;
      if(!poolRooms.length) conflict('room_type_unavailable','Không có phòng hoạt động thuộc loại và sức chứa này.');
      const poolIds=poolRooms.map(x=>x.id);
      for(const nightDate of dates){
        const usedAssigned=(await c.query(`SELECT count(*)::int AS n FROM lodging_room_nights WHERE store_id=$1 AND room_id=ANY($2::uuid[]) AND night=$3::date`,[s,poolIds,nightDate])).rows[0].n;
        const usedUnassigned=(await c.query(`SELECT count(*)::int AS n FROM lodging_reservations WHERE store_id=$1 AND room_id IS NULL AND requested_room_type=$2 AND status IN ('reserved','in_house') AND arrival<=$3::date AND departure>$3::date`,[s,requestedType,nightDate])).rows[0].n;
        if(poolRooms.length - usedAssigned - usedUnassigned <= 0){
          conflict('room_type_unavailable',`Loại phòng ${requestedType} đã hết quỹ phòng trống đêm ${nightDate}.`);
        }
      }
      nightlyVnd=poolRooms[0].nightly_vnd;
    }
    const q=await c.query(`INSERT INTO lodging_reservations(store_id,room_id,requested_room_type,stay_mode,planned_hours,group_code,payer_name,channel_source,commission_bps,rate_plan_code,hold_expires_at,submission_id,guest_name,guest_count,arrival,departure,nightly_vnd,nightly_prices)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12,$13,$14,$15,$16,$17,$18::jsonb) ON CONFLICT(store_id,submission_id) DO NOTHING RETURNING ${bookingCols}`,
      [s,rid,requestedType,stayMode,plannedHours,groupCode,payerName,channelSource,commissionBps,ratePlanCode,holdExpiresAt,submission,guest,count,arrival,departure,nightlyVnd,JSON.stringify(nightlyPrices)]);
    if(!q.rowCount) {
      const again=await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND submission_id=$2`,[s,submission]);
      if(!again.rowCount) conflict('submission_conflict','Không thể đối chiếu yêu cầu; hãy tải lại.');
      return replay(again.rows[0]);
    }
    const r=q.rows[0];
    if(rid&&dates.length){
      const placed=await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
        SELECT $1,$2,night,$3 FROM unnest($4::date[]) AS x(night) ON CONFLICT DO NOTHING RETURNING night`,[s,rid,r.id,dates]);
      if(placed.rowCount!==dates.length) conflict('room_already_reserved','Một hoặc nhiều đêm đã được đặt. Chọn phòng hoặc ngày khác.');
    }
    await audit(c,s,u,'lodging.reservation_created','lodging_reservation',r.id);
    return {code:201,data:{reservation:r}};
  });
  add('POST','/reservations/:id/assign-room',async(c,s,u,req)=>{
    const bookingId=id(req.params.id), b=req.body||{}, rid=id(b.roomId), ver=num(b.version,1,2147483647,'Phiên bản');
    const room=await lockRoom(c,s,rid);
    const booking=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,bookingId])).rows[0];
    if(!booking) fail(404,'reservation_not_found','Không tìm thấy đặt phòng.');
    if(booking.version!==ver) conflict('stale_record','Đặt phòng đã thay đổi; hãy tải lại.');
    if(booking.status!=='reserved'||booking.room_id) conflict('invalid_transition','Chỉ gán phòng cho đặt phòng giữ theo loại chưa có phòng.');
    if(booking.requested_room_type&&room.room_type!==booking.requested_room_type&&!b.allowDifferentType) invalid('Phòng được chọn không đúng loại phòng đã giữ.');
    if(room.condition==='out_of_service') conflict('room_unavailable','Phòng đang bị khóa kỹ thuật.');
    if(booking.guest_count>room.capacity) invalid('Số khách vượt sức chứa phòng.');
    const dates=nights(booking.arrival,booking.departure,90);
    const plan=await buildRatePlan(c,s,room,{arrival:booking.arrival,departure:booking.departure});
    const placed=await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
      SELECT $1,$2,night,$3 FROM unnest($4::date[]) AS x(night) ON CONFLICT DO NOTHING RETURNING night`,[s,rid,bookingId,dates]);
    if(placed.rowCount!==dates.length) conflict('room_already_reserved','Phòng được chọn đã có khách trong các đêm này.');
    const updated=(await c.query(`UPDATE lodging_reservations SET room_id=$3,nightly_vnd=$4,nightly_prices=$5::jsonb,version=version+1
      WHERE store_id=$1 AND id=$2 RETURNING ${bookingCols}`,[s,bookingId,rid,room.nightly_vnd,JSON.stringify(plan.nightlyPrices)])).rows[0];
    await audit(c,s,u,'lodging.room_assigned','lodging_reservation',bookingId,room.room_code);
    return {data:{reservation:updated}};
  });

  add('POST','/reservations/:id/edit',async(c,s,u,req,m)=>{
    const bookingId=id(req.params.id), b=req.body||{}, toRoom=id(b.roomId);
    const arrival=date(b.arrival), departure=date(b.departure), dates=nights(arrival,departure,90);
    const guest=text(b.guestName,120,'Tên khách'), count=num(b.guestCount,1,50,'Số khách');
    const providedVersion=num(b.version,1,2147483647,'Phiên bản');
    const before=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2`,[s,bookingId])).rows[0];
    if(!before) fail(404,'reservation_not_found','Không tìm thấy đặt phòng.');
    const roomMap=new Map();
    for(const r of [...new Set([before.room_id,toRoom].filter(Boolean))].sort()) roomMap.set(r,await lockRoom(c,s,r));
    const booking=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,bookingId])).rows[0];
    if(booking.version!==providedVersion || booking.room_id!==before.room_id) conflict('stale_record','Đặt phòng đã thay đổi; hãy tải lại.');
    if(booking.status!=='reserved') conflict('invalid_transition','Chỉ sửa đặt phòng chưa nhận khách.');
    if(arrival<await today(c,m.timezone)) invalid('Không thể chuyển ngày đến vào quá khứ.');
    const room=roomMap.get(toRoom);
    if(room.condition==='out_of_service') conflict('room_unavailable','Phòng đang bị khóa kỹ thuật.');
    if(count>room.capacity) invalid('Số khách vượt sức chứa phòng.');
    const nextPrice=booking.room_id===toRoom?booking.nightly_vnd:room.nightly_vnd;
    const plan=await buildRatePlan(c,s,room,{kind:'edit',existing:booking,arrival,departure});
    confirmRates(plan,b.pricingSignature);
    await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2',[s,bookingId]);
    const updated=await c.query(`UPDATE lodging_reservations SET room_id=$3,guest_name=$4,guest_count=$5,
        arrival=$6,departure=$7,nightly_vnd=$8,nightly_prices=$9::jsonb,version=version+1
        WHERE store_id=$1 AND id=$2 RETURNING ${bookingCols}`,[s,bookingId,toRoom,guest,count,arrival,departure,nextPrice,JSON.stringify(plan.nightlyPrices)]);
    const placed=await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
      SELECT $1,$2,night,$3 FROM unnest($4::date[]) AS x(night) ON CONFLICT DO NOTHING RETURNING night`,[s,toRoom,bookingId,dates]);
    if(placed.rowCount!==dates.length) conflict('room_already_reserved','Một hoặc nhiều đêm đã được đặt. Không thay đổi đặt phòng cũ.');
    const fromCode=booking.room_id?roomMap.get(booking.room_id).room_code:'Chưa gán phòng';
    await audit(c,s,u,'lodging.reservation_edited','lodging_reservation',bookingId,
       fromCode+' '+booking.arrival+' → '+booking.departure+' | '+room.room_code+' '+arrival+' → '+departure);
    return {data:{reservation:updated.rows[0]}};
  });
  add('POST','/reservations/:id/extend',async(c,s,u,req,m)=>{
    const bookingId=id(req.params.id),b=req.body||{},departure=date(b.departure),version=num(b.version,1,2147483647,'Phiên bản');
    const initial=(await c.query('SELECT room_id FROM lodging_reservations WHERE store_id=$1 AND id=$2',[s,bookingId])).rows[0];
    if(!initial)fail(404,'reservation_not_found','Không tìm thấy kỳ ở.');
    const room=await lockRoom(c,s,initial.room_id);
    const r=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,bookingId])).rows[0];
    if(r.version!==version||r.room_id!==room.id)conflict('stale_record','Kỳ ở đã thay đổi; hãy tải lại.');
    if(r.status!=='in_house'||!r.checked_in_day)conflict('lodging_extend_unavailable','Chỉ gia hạn khách đang ở và có ngày nhận phòng.');
    if(departure<=r.departure||departure<=await today(c,m.timezone))invalid('Ngày trả mới phải sau ngày cũ và sau hôm nay.');
    nights(r.arrival,departure,90);
    const extra=nights(r.departure,departure,90);
    const plan=await buildRatePlan(c,s,room,{kind:'extend',existing:r,arrival:r.arrival,departure});
    confirmRates(plan,b.pricingSignature);
    const added=await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
      SELECT $1,$2,night,$3 FROM unnest($4::date[]) AS x(night) ON CONFLICT DO NOTHING RETURNING night`,[s,room.id,bookingId,extra]);
    if(added.rowCount!==extra.length)conflict('room_already_reserved','Kỳ gia hạn trùng một đặt phòng khác; chưa đổi ngày trả.');
    const updated=await c.query(`UPDATE lodging_reservations SET departure=$3,nightly_prices=$4::jsonb,version=version+1
      WHERE store_id=$1 AND id=$2 RETURNING ${bookingCols}`,[s,bookingId,departure,JSON.stringify(plan.nightlyPrices)]);
    await audit(c,s,u,'lodging.stay_extended','lodging_reservation',bookingId,r.departure+' → '+departure);
    return {data:{reservation:updated.rows[0]}};
  });
  add('POST','/reservations/:id/move-room',async(c,s,u,req,m)=>{
    const stayId=id(req.params.id),b=req.body||{},dest=id(b.roomId),submissionId=id(b.submissionId);
    const version=num(b.version,1,2147483647,'Phiên bản'),reason=text(b.reason,240,'Lý do chuyển phòng');
    const replay=await moveReplay(c,s,submissionId);
    if(replay){
      if(replay.stayId!==stayId||replay.toRoomId!==dest||replay.reason!==reason||replay.requestVersion!==version)
        conflict('submission_conflict','Mã gửi lại đã dùng cho lượt chuyển khác.');
      const {reservation,submissionId:ignore,requestVersion,...move}=replay;
      return {data:{reservation,move,replayed:true}};
    }
    const initial=(await c.query('SELECT room_id FROM lodging_reservations WHERE store_id=$1 AND id=$2',[s,stayId])).rows[0];
    if(!initial)fail(404,'reservation_not_found','Không tìm thấy kỳ ở.');
    if(initial.room_id===dest)invalid('Chọn phòng khác phòng hiện tại.');
    const rooms=new Map();
    for(const rid of [initial.room_id,dest].sort())rooms.set(rid,await lockRoom(c,s,rid));
    const {rows:[r]}=await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,stayId]);
    if(r.version!==version||r.room_id!==initial.room_id)conflict('stale_record','Kỳ ở đã thay đổi; hãy tải lại.');
    if(r.status!=='in_house'||!r.checked_in_day)conflict('lodging_move_not_in_house','Chỉ chuyển phòng khách đang ở có ngày nhận phòng.');
    const d=await today(c,m.timezone);
    if(d<r.checked_in_day||d>=r.departure)
      conflict('lodging_move_dates','Không còn đêm đặt trong kỳ hiện tại. Xác nhận gia hạn trước khi chuyển phòng.');
    const from=rooms.get(r.room_id),to=rooms.get(dest);
    if(to.condition!=='clean')conflict('room_not_clean','Phòng đích chưa dọn hoặc đang khóa kỹ thuật.');
    if(r.guest_count>to.capacity)conflict('room_capacity_short','Phòng đích không đủ sức chứa.');
    const busy=await c.query("SELECT 1 FROM lodging_reservations WHERE store_id=$1 AND room_id=$2 AND status='in_house' LIMIT 1",[s,dest]);
    if(busy.rowCount)conflict('room_occupied','Phòng đích còn khách đang ở.');
    const left=nights(d,r.departure,90);
    const released=await c.query(`DELETE FROM lodging_room_nights
      WHERE store_id=$1 AND reservation_id=$2 AND room_id=$3 AND night >= $4::date AND night < $5::date RETURNING night`,
      [s,stayId,from.id,d,r.departure]);
    if(released.rowCount!==left.length)conflict('lodging_move_inconsistent_hold','Lịch phòng và kỳ ở hiện tại không khớp; chưa chuyển phòng.');
    const placed=await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
      SELECT $1,$2,night,$3 FROM unnest($4::date[]) AS x(night) ON CONFLICT DO NOTHING RETURNING night`,[s,dest,stayId,left]);
    if(placed.rowCount!==left.length)conflict('room_already_reserved','Phòng đích trùng một hoặc nhiều đêm đã đặt. Chưa chuyển đêm nào.');
    const {rows:[reservation]}=await c.query(`UPDATE lodging_reservations SET room_id=$3,version=version+1
      WHERE store_id=$1 AND id=$2 RETURNING id,room_id,status,version,arrival::text,departure::text,nightly_vnd::text`,[s,stayId,dest]);
    await c.query("UPDATE lodging_rooms SET condition='dirty',version=version+1 WHERE store_id=$1 AND id=$2",[s,from.id]);
    await queueRoom(c,s,u,from.id,'move_out');
    const move={stayId,fromRoomId:from.id,toRoomId:to.id,fromRoomCode:from.room_code,toRoomCode:to.room_code,
      businessDay:d,nightCount:left.length,reason,nightlyVnd:r.nightly_vnd,
      variableRate:left.some(x=>priceOf(r,x)!==r.nightly_vnd),
      remainingRoomVnd:left.reduce((sum,x)=>sum+BigInt(priceOf(r,x)),0n).toString()};
    const {rows:[record]}=await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason,metadata)
      VALUES($1,$2,'lodging.room_moved','lodging_reservation',$3,$4,$5::jsonb) RETURNING occurred_at`,
      [s,u,stayId,reason,JSON.stringify({...move,submissionId,requestVersion:version,reservation})]);
    return {code:201,data:{reservation,move:{...move,occurredAt:record.occurred_at}}};
  });
  add('POST','/reservations/:id/status',async(c,s,u,req,m)=>{
    const bookingId=id(req.params.id), b=req.body||{}, next=b.status;
    if(!['in_house','departed','cancelled','no_show'].includes(next)) invalid('Trạng thái đặt phòng không hợp lệ.');
    const initial=await c.query('SELECT room_id,stay_mode FROM lodging_reservations WHERE store_id=$1 AND id=$2',[s,bookingId]);
    if(!initial.rowCount) fail(404,'reservation_not_found','Không tìm thấy đặt phòng.');
    const targetRoomId=initial.rows[0].room_id;
    const room=targetRoomId?await lockRoom(c,s,targetRoomId):null;
    const booking=(await c.query(`SELECT ${bookingCols} FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE`,[s,bookingId])).rows[0];
    if(booking.room_id!==targetRoomId || booking.version!==num(b.version,1,2147483647,'Phiên bản')) conflict('stale_record','Đặt phòng đã thay đổi; hãy tải lại.');
    const d=await today(c,m.timezone);
    const valid={reserved:['in_house','cancelled','no_show'],in_house:['departed']};
    if(!valid[booking.status]?.includes(next)) conflict('invalid_transition','Không thể chuyển sang trạng thái này.');
    const reason=['cancelled','no_show'].includes(next)?text(b.reason,240,'Lý do'): '';
    if(next==='in_house'){
      if(!room) conflict('room_assignment_required','Cần gán phòng cụ thể trước khi nhận khách.');
      const dateOk=booking.stay_mode==='hourly'?(d>=booking.arrival&&d<=booking.departure):(d>=booking.arrival&&d<booking.departure);
      if(!dateOk) conflict('outside_stay_dates','Hôm nay không nằm trong kỳ đặt phòng.');
      if(room.condition!=='clean') conflict('room_not_clean','Chỉ nhận khách khi phòng đã dọn và không bị khóa.');
      const occupied=await c.query(`SELECT 1 FROM lodging_reservations WHERE store_id=$1 AND room_id=$2 AND status='in_house' LIMIT 1`,[s,room.id]);
      if(occupied.rowCount) conflict('room_occupied','Phòng vẫn có khách chưa rời đi.');
    }
    if(next==='no_show'&&d<=booking.arrival) conflict('too_early_no_show','Chỉ đánh dấu không đến sau ngày nhận dự kiến.');
    if(['cancelled','no_show'].includes(next)) await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2',[s,bookingId]);
    if(next==='departed'){
      if(booking.checked_in_day) conflict('folio_checkout_required','Kỳ ở có sổ phòng; tất toán trong sổ trước khi ghi khách rời.');
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2 AND night >= $3::date',[s,bookingId,d]);
      await c.query("UPDATE lodging_rooms SET condition='dirty',version=version+1 WHERE store_id=$1 AND id=$2",[s,room.id]);
      await queueRoom(c,s,u,room.id,'checkout');
    }
    const updated=await c.query(`UPDATE lodging_reservations SET status=$3,reason=$4,version=version+1,
      checked_in_day=CASE WHEN $3='in_house' THEN $5::date ELSE checked_in_day END
      WHERE store_id=$1 AND id=$2 RETURNING ${bookingCols}`,[s,bookingId,next,reason,d]);
    await audit(c,s,u,'lodging.'+next,'lodging_reservation',bookingId); // Reasons stay in the authorized lodging record.
    return {data:{reservation:updated.rows[0]}};
  });
  registerLodgingExtraRoutes(app,{add,lockRoom,audit,today,nights});
}
module.exports={registerLodgingRoutes};
