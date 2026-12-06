'use strict';

const {authenticate,requireCsrf,ApiError}=require('./auth');
const {withStore,UUID_PATTERN}=require('./db');
const MODELS=new Set(['general','cafe','restaurant','hotel','fashion','wholesale','warehouse']);
const managers=new Set(['owner','manager']);
function registerWorkflowProfileRoutes(app,{pool,env}){
  app.put('/api/stores/:storeId/workflow-profile',async(req,reply)=>{
    const who=await authenticate(pool,req);requireCsrf(req,env);
    const s=req.params.storeId,b=req.body||{};
    if(!UUID_PATTERN.test(s)||!MODELS.has(b.model)||typeof b.dining!=='boolean'||typeof b.lodging!=='boolean'||
       !Number.isInteger(b.version)||b.version<1||b.version>=2147483647)
      throw new ApiError(400,'validation_error','Cấu hình nghiệp vụ không hợp lệ.');
    const out=await withStore(pool,who.userId,s,async(c,m)=>{
      if(!managers.has(m.role))throw new ApiError(403,'forbidden','Chỉ quản lý được đổi chức năng trên menu.');
      const r=await c.query(`UPDATE stores SET workflow_model=$2,workflow_dining=$3,workflow_lodging=$4,workflow_version=workflow_version+1
         WHERE id=$1 AND workflow_version=$5 RETURNING workflow_model,workflow_dining,workflow_lodging,workflow_version`,[s,b.model,b.dining,b.lodging,b.version]);
      if(!r.rowCount)throw new ApiError(409,'stale_record','Cấu hình đã đổi. Tải lại trước khi lưu.');
      await c.query(`INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason)
          VALUES($1,$2,'workflow.profile_updated','store',$1,$3)`,[s,who.userId,b.model]);
      return r.rows[0];
    });
    return reply.header('cache-control','no-store').send({profile:out});
  });
}
module.exports={registerWorkflowProfileRoutes};
