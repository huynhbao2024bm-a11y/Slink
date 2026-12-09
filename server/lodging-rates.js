'use strict';

const {createHash}=require('node:crypto');
const {ApiError}=require('./auth');
const DAY=86400000;
function fail(s,c,m){throw new ApiError(s,c,m);}
function offset(d,n){return new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);}
function date(value){
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))
    fail(400,'lodging_rate_date','Ngày tính giá không hợp lệ.');
  const d=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)
    fail(400,'lodging_rate_date','Ngày tính giá không tồn tại.');
  return value;
}
function dates(from,to){
  const a=date(from),b=date(to),n=Math.round((Date.parse(b)-Date.parse(a))/DAY);
  if(n<1||n>90)fail(400,'lodging_rate_range','Chọn từ 1 đến 90 đêm; ngày cuối không tính.');
  return Array.from({length:n},(_,i)=>offset(a,i));
}
function readAmount(v){
  if(!['string','number'].includes(typeof v)||!/^(0|[1-9]\d{0,11})$/.test(String(v)))
    fail(400,'lodging_rate_amount','Đơn giá phải là VND nguyên không âm.');
  return String(v);
}
function priceOf(r,d){return r.nightly_prices?.[d]??r.nightly_vnd;}
async function overrides(c,s,roomId,from,to){
  const q=await c.query(`SELECT business_day::text,amount_vnd::text FROM lodging_rate_dates
   WHERE store_id=$1 AND room_id=$2 AND business_day >= $3::date AND business_day < $4::date ORDER BY business_day`,[s,roomId,from,to]);
  return new Map(q.rows.map(x=>[x.business_day,x.amount_vnd]));
}
async function buildRatePlan(c,s,room,{arrival,departure,kind='booking',existing=null}){
  const list=dates(arrival,departure);
  const byDay=await overrides(c,s,room.id,arrival,departure);
  const same=existing&&existing.room_id===room.id;
  const rows=list.map(d=>{
    const preserve=existing&&(kind==='extend'||same)&&d>=existing.arrival&&d<existing.departure;
    if(preserve)return {day:d,amountVnd:priceOf(existing,d),source:'locked'};
    const custom=byDay.get(d);
    return {day:d,amountVnd:custom??room.nightly_vnd,source:custom===undefined?'base':'override'};
  });
  const digest=createHash('sha256').update(JSON.stringify({roomId:room.id,kind,reservationId:existing?.id||null,
    version:existing?.version||null,arrival,departure,rows})).digest('hex');
  const totalVnd=rows.reduce((a,r)=>a+BigInt(r.amountVnd),0n).toString();
  const needsConfirmation=rows.some(r=>r.source==='override'||kind==='extend'&&r.source!=='locked'&&r.amountVnd!==existing.nightly_vnd);
  return {rows,totalVnd,needsConfirmation,signature:digest,nightlyPrices:Object.fromEntries(rows.map(x=>[x.day,x.amountVnd]))};
}
function confirmRates(plan,value){
  if(value!==undefined&&value!==''&&value!==plan.signature||plan.needsConfirmation&&value!==plan.signature)
    fail(409,'lodging_rate_confirmation','Giá từng đêm cần được xem và xác nhận lại trước khi lưu.');
}
async function configureRates(c,s,u,roomId,body,today){
  const {from,to,days='all',mode}=body||{};
  const valid=dates(from,to);
  if(from<today)fail(409,'lodging_rate_past','Không thay biểu giá ngày đã qua.');
  if(!['all','weekend','weekday'].includes(days)||!['set','clear'].includes(mode))
    fail(400,'lodging_rate_mode','Chọn phạm vi ngày và thao tác hợp lệ.');
  const picked=valid.filter(d=>{
    const weekend=[0,6].includes(new Date(d+'T00:00:00Z').getUTCDay());
    return days==='all'||(days==='weekend'?weekend:!weekend);
  });
  if(!picked.length)fail(400,'lodging_rate_no_days','Khoảng đã chọn không có ngày phù hợp.');
  let q,amountVnd=null;
  if(mode==='clear'){
    q=await c.query('DELETE FROM lodging_rate_dates WHERE store_id=$1 AND room_id=$2 AND business_day=ANY($3::date[]) RETURNING business_day',[s,roomId,picked]);
  }else{
    amountVnd=readAmount(body.amountVnd);
    q=await c.query(`INSERT INTO lodging_rate_dates(store_id,room_id,business_day,amount_vnd)
      SELECT $1,$2,d,$4 FROM unnest($3::date[]) x(d)
      ON CONFLICT(store_id,room_id,business_day) DO UPDATE SET amount_vnd=EXCLUDED.amount_vnd RETURNING business_day`,[s,roomId,picked,amountVnd]);
  }
  await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,metadata)
    VALUES($1,$2,'lodging.rate_calendar_changed','lodging_room',$3,$4::jsonb)`,
  [s,u,roomId,JSON.stringify({from,to,days,mode,amountVnd,changed:q.rowCount})]);
  return {changed:q.rowCount,from,to,mode};
}

module.exports={buildRatePlan,configureRates,confirmRates,priceOf};
