'use strict';

async function moveReplay(c,s,submissionId){
  const {rows:[x]}=await c.query(`SELECT metadata,occurred_at FROM audit_events
    WHERE store_id=$1 AND action='lodging.room_moved' AND metadata->>'submissionId'=$2`,[s,submissionId]);
  return x?{...x.metadata,occurredAt:x.occurred_at}:null;
}
async function roomMoveHistory(c,s,stayId){
  const q=await c.query(`SELECT metadata,occurred_at FROM audit_events
    WHERE store_id=$1 AND action='lodging.room_moved' AND entity_type='lodging_reservation' AND entity_id=$2
    ORDER BY occurred_at DESC,id DESC LIMIT 50`,[s,stayId]);
  return q.rows.map(x=>{
    const {reservation,submissionId,requestVersion,...meta}=x.metadata;
    return {...meta,occurredAt:x.occurred_at};
  });
}
module.exports={moveReplay,roomMoveHistory};
