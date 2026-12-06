'use strict';

const {ApiError}=require('./auth');
const types=new Set(['agency','wholesale']);
function fail(s,c,m){throw new ApiError(s,c,m);}
function invalid(m){fail(400,'wholesale_pricing_invalid',m);}
function integer(raw,min,max,label){
  if(!['string','number'].includes(typeof raw)||!/^(0|[1-9]\d{0,11})$/.test(String(raw)))invalid(label+' không hợp lệ.');
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<min||n>max)invalid(label+' ngoài giới hạn.');
  return n;
}
function rule(body){
  if(body===null)return null;
  if(!body||typeof body!=='object'||!Array.isArray(body.tiers)||!body.tiers.length||body.tiers.length>12)
    invalid('Mỗi nhóm cần từ 1 đến 12 bậc giá.');
  const minimum=integer(body.minimum,1,1e6,'Số đặt tối thiểu');
  const multiple=integer(body.multiple,1,1e6,'Bội số đặt');
  if(minimum%multiple)invalid('Số đặt tối thiểu phải là bội số của quy cách đặt.');
  const tiers=body.tiers.map(x=>{
    const from=integer(x?.from,minimum,1e6,'Số lượng bắt đầu bậc giá');
    const unitVnd=String(integer(x?.unitVnd,1,999999999999,'Đơn giá bậc'));
    if(from%multiple)invalid('Ngưỡng bậc giá phải theo đúng bội số đặt.');
    return {from,unitVnd};
  }).sort((a,b)=>a.from-b.from);
  if(tiers[0].from!==minimum)invalid('Bậc giá đầu tiên phải bắt đầu đúng số đặt tối thiểu.');
  for(let i=1;i<tiers.length;i++){
    if(tiers[i].from===tiers[i-1].from)invalid('Không dùng trùng ngưỡng bậc giá.');
    if(BigInt(tiers[i].unitVnd)>BigInt(tiers[i-1].unitVnd))invalid('Đơn giá bậc sau không được cao hơn bậc trước.');
  }
  return {minimum,multiple,tiers};
}
const eligible=p=>p?.status==='active'&&p.inventory_tracked&&!p.serial_tracked;
async function readProduct(c,s,id,lock=false){
  const q=await c.query(`SELECT id,name,status,inventory_tracked,serial_tracked,wholesale_pricing,wholesale_pricing_version
    FROM products WHERE store_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[s,id]);
  if(!eligible(q.rows[0]))fail(404,'wholesale_pricing_product_not_found','Mặt hàng không hoạt động hoặc không thuộc luồng bán sỉ theo tồn.');
  return q.rows[0];
}
const asPolicy=p=>({productId:p.id,name:p.name,version:p.wholesale_pricing_version,rules:p.wholesale_pricing});
async function getPolicy(c,s,id){return asPolicy(await readProduct(c,s,id));}
async function savePolicy(c,s,id,b){
  if(!types.has(b?.customerType)||!Number.isInteger(b.version)||b.version<0)invalid('Thiếu nhóm khách hoặc phiên bản cấu hình.');
  const next=rule(b.rule);
  const p=await readProduct(c,s,id,true);
  if(p.wholesale_pricing_version!==b.version)fail(409,'wholesale_pricing_stale','Quy tắc đã đổi. Mở lại trước khi chỉnh sửa.');
  const value={...p.wholesale_pricing};
  if(next===null)delete value[b.customerType];else value[b.customerType]=next;
  const result=await c.query(`UPDATE products SET wholesale_pricing=$3::jsonb,wholesale_pricing_version=wholesale_pricing_version+1
    WHERE store_id=$1 AND id=$2 RETURNING id,name,wholesale_pricing,wholesale_pricing_version`,[s,id,JSON.stringify(value)]);
  return asPolicy(result.rows[0]);
}
function resolvePricing(product,customerType,quantity){
  const policy=product.wholesale_pricing[customerType];
  if(!policy)return {mode:'manual',customerType};
  if(quantity<policy.minimum)fail(409,'wholesale_below_minimum',product.name+' cần đặt ít nhất '+policy.minimum+' đơn vị.');
  if(quantity%policy.multiple)fail(409,'wholesale_pack_multiple',product.name+' phải đặt theo bội số '+policy.multiple+' đơn vị.');
  const tier=policy.tiers.findLast(x=>x.from<=quantity);
  return {mode:'tier',customerType,policyVersion:product.wholesale_pricing_version,minimum:policy.minimum,multiple:policy.multiple,from:tier.from,unitVnd:tier.unitVnd};
}
module.exports={getPolicy,savePolicy,resolvePricing};
