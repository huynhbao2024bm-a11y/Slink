'use strict';

const {authenticate,requireCsrf,ApiError}=require('./auth');
const {UUID_PATTERN,withStore}=require('./db');
const {lockLodging}=require('./lodging-night-close');
const supervisors=new Set(['owner','manager']);
const workers=new Set(['owner','manager','cashier','stockkeeper']);
const FIELDS='id,room_id,source,state,assignee_id,version,created_at,completed_at,completed_by,inspected_at,inspected_by,last_note';
function fail(s,c,m){throw new ApiError(s,c,m);}
function id(value){
  if(typeof value!=='string'||!UUID_PATTERN.test(value))fail(400,'validation_error','Mã buồng, việc hoặc nhân viên không hợp lệ.');
  return value.toLowerCase();
}
function version(v){
  const n=Number(v);
  if(!['string','number'].includes(typeof v)||!/^[1-9]\d{0,9}$/.test(String(v))||!Number.isInteger(n)||n>2147483647)
    fail(400,'validation_error','Phiên bản việc dọn không hợp lệ.');
  return n;
}
function note(v,required=false){
  const s=typeof v==='string'?v.trim():'';
  if((required&&!s)||s.length>240||/[\x00-\x1f\x7f]/.test(s))fail(400,'validation_error','Ghi chú kiểm buồng không hợp lệ.');
  return s;
}
async function activeJob(c,s,roomId){
  return (await c.query(`SELECT ${FIELDS} FROM lodging_housekeeping_jobs
    WHERE store_id=$1 AND room_id=$2 AND state<>'verified'`,[s,roomId])).rows[0]||null;
}
async function log(c,s,u,job,event,details={}){
  await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason,metadata)
    VALUES($1,$2,$3,'lodging_housekeeping_job',$4,$5,$6::jsonb)`,
  [s,u,'lodging.housekeeping_'+event,job.id,details.note||'',JSON.stringify({roomId:job.room_id,assigneeId:job.assignee_id,state:job.state,...details})]);
}
async function queueRoom(c,s,u,roomId,source){
  const existing=await activeJob(c,s,roomId);
  if(existing)return existing;
  const q=await c.query(`INSERT INTO lodging_housekeeping_jobs(store_id,room_id,source)
    VALUES($1,$2,$3) RETURNING ${FIELDS}`,[s,roomId,source]);
  const job=q.rows[0];
  await log(c,s,u,job,'queued',{source});
  return job;
}
async function room(c,s,roomId,lock=false){
  const q=await c.query(`SELECT id,condition,room_code FROM lodging_rooms WHERE store_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[s,roomId]);
  if(!q.rowCount)fail(404,'room_not_found','Không tìm thấy buồng.');
  return q.rows[0];
}
async function findJob(c,s,id,lock=false){
  const q=await c.query(`SELECT ${FIELDS} FROM lodging_housekeeping_jobs WHERE store_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[s,id]);
  if(!q.rowCount)fail(404,'housekeeping_job_not_found','Không tìm thấy việc dọn buồng.');
  return q.rows[0];
}
async function team(c,s){
  return (await c.query(`SELECT m.user_id AS id,COALESCE(m.store_display_name,u.display_name) AS name
    FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.store_id=$1 AND m.status='active' AND m.role=ANY($2::text[]) AND u.status='active'
    ORDER BY name,m.user_id`,[s,[...workers]])).rows;
}
function registerHousekeepingRoutes(app,{pool,env}){
  function route(method,path,work){
    app.route({method,url:'/api/stores/:storeId/lodging/housekeeping'+path,handler:async(req,reply)=>{
      const auth=await authenticate(pool,req),s=id(req.params.storeId);
      if(method!=='GET')requireCsrf(req,env);
      reply.header('cache-control','no-store');
      const result=await withStore(pool,auth.userId,s,async(c,m)=>{
        if(!workers.has(m.role))fail(403,'forbidden','Không có quyền xem công việc buồng.');
        if(method!=='GET')await lockLodging(c,s);
        return work(c,s,auth.userId,supervisors.has(m.role),req,m);
      });
      return reply.send(result);
    }});
  }
  route('GET','',async(c,s,u,supervisor,req,m)=>{
    const q=await c.query(`SELECT j.*,r.room_code,r.room_type,r.condition
      FROM lodging_housekeeping_jobs j JOIN lodging_rooms r ON r.store_id=j.store_id AND r.id=j.room_id
      WHERE j.store_id=$1 AND ($2::boolean OR j.assignee_id=$3)
      AND (j.state<>'verified' OR j.inspected_at>now()-interval '24 hours')
      ORDER BY (j.state='verified'),j.created_at,j.id`,[s,supervisor,u]);
    const eligible=supervisor?await team(c,s):[];
    const missing=supervisor?(await c.query(`SELECT r.id,r.room_code FROM lodging_rooms r
       WHERE r.store_id=$1 AND r.condition='dirty' AND NOT EXISTS(SELECT 1 FROM lodging_housekeeping_jobs j
         WHERE j.store_id=r.store_id AND j.room_id=r.id AND j.state<>'verified') ORDER BY r.room_code`,[s])).rows:[];
    return {jobs:q.rows,team:eligible,legacyDirty:missing,supervisor,currentUserId:u,timezone:m.timezone};
  });
  route('POST','/rooms/:id/queue',async(c,s,u,supervisor,req)=>{
    if(!supervisor)fail(403,'forbidden','Chỉ quản lý được tạo việc cho buồng.');
    const r=await room(c,s,id(req.params.id),true);
    if(r.condition!=='dirty')fail(409,'housekeeping_room_not_dirty','Chỉ tạo việc cho buồng cần dọn.');
    return {job:await queueRoom(c,s,u,r.id,'manual')};
  });
  route('POST','/jobs/:id',async(c,s,u,supervisor,req)=>{
    const job=await findJob(c,s,id(req.params.id),true);
    const b=req.body||{},act=b.action,v=version(b.version);
    if(!['assign','finish','accept','reject'].includes(act))fail(400,'validation_error','Thao tác buồng không hợp lệ.');
    if(act==='finish'?!(supervisor||job.assignee_id===u):!supervisor)
      fail(403,'forbidden','Không được xử lý bước này.');
    if(job.version!==v)fail(409,'housekeeping_stale','Việc dọn đã đổi. Tải lại trước khi thao tác.');
    const r=await room(c,s,job.room_id,true);
    if(r.condition!=='dirty')fail(409,'housekeeping_room_not_dirty','Buồng đang khóa hoặc không còn ở trạng thái cần dọn.');
    const text=note(b.note,act==='reject');
    let saved;
    if(act==='assign'){
      if(!['open','assigned'].includes(job.state))fail(409,'housekeeping_state','Chỉ giao lại trước khi báo dọn xong.');
      const assignee=id(b.assigneeId);
      if(!(await team(c,s)).some(x=>x.id===assignee))fail(400,'housekeeping_staff_invalid','Hãy chọn nhân viên đang hoạt động trong cơ sở.');
      saved=await c.query(`UPDATE lodging_housekeeping_jobs SET state='assigned',assignee_id=$3,version=version+1,last_note=$4
        WHERE store_id=$1 AND id=$2 RETURNING ${FIELDS}`,[s,job.id,assignee,text]);
    }else if(act==='finish'){
      if(job.state!=='assigned')fail(409,'housekeeping_state','Phải giao việc trước và chỉ báo dọn xong một lần.');
      saved=await c.query(`UPDATE lodging_housekeeping_jobs SET state='awaiting_check',completed_at=now(),completed_by=$3,version=version+1,last_note=$4
        WHERE store_id=$1 AND id=$2 RETURNING ${FIELDS}`,[s,job.id,u,text]);
    }else if(act==='reject'){
      if(job.state!=='awaiting_check')fail(409,'housekeeping_state','Chỉ yêu cầu dọn lại sau khi báo xong.');
      saved=await c.query(`UPDATE lodging_housekeeping_jobs SET state='assigned',completed_at=NULL,completed_by=NULL,version=version+1,last_note=$3
        WHERE store_id=$1 AND id=$2 RETURNING ${FIELDS}`,[s,job.id,text]);
    }else{
      if(job.state!=='awaiting_check')fail(409,'housekeeping_state','Cần báo dọn xong trước khi kiểm buồng.');
      saved=await c.query(`UPDATE lodging_housekeeping_jobs SET state='verified',inspected_at=now(),inspected_by=$3,version=version+1,last_note=$4
        WHERE store_id=$1 AND id=$2 RETURNING ${FIELDS}`,[s,job.id,u,text]);
      await c.query("UPDATE lodging_rooms SET condition='clean',version=version+1 WHERE store_id=$1 AND id=$2",[s,r.id]);
    }
    const changed=saved.rows[0];
    await log(c,s,u,changed,act,{note:text});
    return {job:changed};
  });
}
module.exports={registerHousekeepingRoutes,queueRoom,activeJob};
