'use strict';

const {bootTempApp}=require('./commercial-responsive');

async function bootWorkflowApp() {
  const connectionString=process.env.SLINK_WORKFLOW_NATIVE_URL;
  if(!connectionString)return bootTempApp();
  const url=new URL(connectionString);
  if(!['postgresql:','postgres:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||
     url.username!=='slink_app'||!/^\/slink_test_[a-z0-9_]+$/.test(url.pathname)||url.search||url.hash)
    throw new Error('Workflow test requires a dedicated loopback database named slink_test_* as slink_app.');
  const {Pool}=require('pg');
  const pool=new Pool({connectionString,max:10});
  const {buildServer}=require('../server');
  const app=await buildServer({pool,logger:false,env:{NODE_ENV:'test',DEMO_DISABLE_EMAIL_VERIFICATION:'true'}});
  try{
    const origin=await app.listen({port:0,host:'127.0.0.1'});
    // NODE_ENV=test uses the request host for origin validation when no public origin is set.
    return {origin,pool,close:()=>app.close()};
  }catch(e){await app.close().catch(()=>{});throw e;}
}
module.exports={bootWorkflowApp};
