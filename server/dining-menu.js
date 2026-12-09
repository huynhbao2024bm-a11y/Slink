'use strict';

const {ApiError}=require('./auth');
const {UUID_PATTERN}=require('./db');
const {randomUUID}=require('node:crypto');
const FIELDS='id,name,status,serial_tracked,sale_price_vnd::text AS vnd,dining_recipe,dining_recipe_version,dining_menu,dining_menu_version';
const uuid=x=>typeof x==='string'&&UUID_PATTERN.test(x);
function error(code,message,status=409){throw new ApiError(status,code,message);}
const invalid=message=>error('dining_menu_invalid',message,400);
function label(value){
  const x=typeof value==='string'?value.trim():'';
  if(!x||x.length>60||/[\x00-\x1f\x7f]/.test(x))invalid('Tên nhóm và lựa chọn cần từ 1 đến 60 ký tự.');
  return x;
}
function picks(raw){
  if(raw===undefined)return null;
  if(!raw||!Number.isInteger(raw.version)||raw.version<0||!Array.isArray(raw.choices)||raw.choices.length>64||!raw.choices.every(uuid))
    invalid('Dữ liệu kích cỡ hoặc tùy chọn không hợp lệ.');
  const choices=raw.choices.map(x=>x.toLowerCase()).sort();
  if(new Set(choices).size!==choices.length)invalid('Không được chọn trùng một tùy chọn.');
  return {version:raw.version,choices};
}
async function rows(c,s,ids,lock=false){
  const q=await c.query(`SELECT ${FIELDS} FROM products WHERE store_id=$1 AND id=ANY($2::uuid[]) ORDER BY id${lock==='share'?' FOR SHARE':lock?' FOR UPDATE':''}`,[s,ids]);
  return new Map(q.rows.map(p=>[p.id,p]));
}
const linked=groups=>groups.flatMap(g=>g.choices).map(o=>o.productId).filter(Boolean);
const available=p=>p?.status==='active'&&!p.serial_tracked;
function view(p,products){
  return {productId:p.id,name:p.name,price:p.vnd,version:p.dining_menu_version,groups:p.dining_menu.map(g=>({...g,choices:g.choices.map(o=>{
    const x=products.get(o.productId);
    const selectable=available(x)&&(x.id===p.id||!x.dining_menu.length);
    return {...o,available:!o.productId||selectable,price:o.productId&&selectable?x.vnd:'0',productName:x?.name||null};
  })}))};
}
async function getMenu(c,s,id){
  const p=(await rows(c,s,[id])).get(id);
  if(!available(p))error('dining_menu_not_found','Món không hoạt động hoặc không tồn tại.',404);
  return view(p,await rows(c,s,linked(p.dining_menu)));
}
function normalizeGroups(raw,root){
  if(!Array.isArray(raw)||raw.length>8)invalid('Tối đa 8 nhóm tùy chọn cho một món.');
  const names=new Set(),usedAddOns=new Set(),sizes=new Set();
  let hasSize=false;
  const groups=raw.map(x=>{
    const name=label(x?.name),key=name.toLocaleLowerCase('vi'),kind=x.kind;
    if(names.has(key)||!['size','single','multiple'].includes(kind))invalid('Tên nhóm trùng hoặc loại nhóm không hợp lệ.');
    names.add(key);
    if(kind==='size'&&hasSize)invalid('Chỉ được có một nhóm kích cỡ.');
    if(kind==='size')hasSize=true;
    const min=x.min,max=x.max;
    if(!Array.isArray(x.choices)||x.choices.length<1||x.choices.length>16||
      !Number.isInteger(min)||!Number.isInteger(max)||min<0||max<1||min>max||max>x.choices.length||
      (kind==='size'&&(min!==1||max!==1))||(kind==='single'&&max!==1)||(kind==='multiple'&&max>8))
      invalid('Kiểm tra số lựa chọn tối thiểu/tối đa và các dòng trong nhóm.');
    const unique=new Set();
    const choices=x.choices.map(o=>{
      const text=label(o?.label),code=text.toLocaleLowerCase('vi');
      if(unique.has(code))invalid('Tên lựa chọn không được trùng trong một nhóm.');
      unique.add(code);
      if(o.productId&&!uuid(o.productId))invalid('Mã hàng liên kết không hợp lệ.');
      const productId=o.productId?o.productId.toLowerCase():null;
      if(kind==='size'){
        if(!productId||sizes.has(productId))invalid('Mỗi kích cỡ cần một SKU riêng, không được trùng.');
        sizes.add(productId);
      }else if(productId){
        if(productId===root||usedAddOns.has(productId))invalid('Không dùng SKU món chính hoặc lặp SKU cộng thêm.');
        usedAddOns.add(productId);
      }else if(kind==='multiple')invalid('Mỗi topping cần một SKU liên kết.');
      return {id:randomUUID(),label:text,productId};
    });
    return {id:randomUUID(),name,kind,min,max,choices};
  });
  if([...sizes].some(id=>usedAddOns.has(id)))invalid('SKU kích cỡ không đồng thời là SKU topping.');
  return groups;
}
async function saveMenu(c,s,root,body){
  if(!Number.isInteger(body?.version)||body.version<0)invalid('Thiếu phiên bản nhóm tùy chọn.');
  const groups=normalizeGroups(body.groups,root);
  const products=await rows(c,s,[...new Set([root,...linked(groups)])],true);
  const p=products.get(root);
  if(!available(p))error('dining_menu_not_found','Món không hoạt động hoặc không tồn tại.',404);
  if(p.dining_menu_version!==body.version)error('dining_menu_stale','Cấu hình món đã đổi. Mở lại trước khi lưu.');
  if(linked(groups).some(id=>!available(products.get(id))||(id!==root&&products.get(id).dining_menu.length)))
    invalid('Chỉ liên kết SKU đang bán, không quản lý serial và không có nhóm tùy chọn riêng.');
  if(groups.length){
    const inUse=await c.query(`SELECT 1 FROM products p CROSS JOIN LATERAL jsonb_array_elements(p.dining_menu) g
      CROSS JOIN LATERAL jsonb_array_elements(g->'choices') o
      WHERE p.store_id=$1 AND p.id<>$2 AND o->>'productId'=$2::text LIMIT 1`,[s,root]);
    if(inUse.rowCount)error('dining_menu_nested','SKU đang được dùng trong cấu hình món khác. Gỡ liên kết đó trước.');
  }
  const q=await c.query(`UPDATE products SET dining_menu=$3::jsonb,dining_menu_version=dining_menu_version+1
    WHERE store_id=$1 AND id=$2 RETURNING ${FIELDS}`,[s,root,JSON.stringify(groups)]);
  return view(q.rows[0],products);
}
async function snapshotMenu(c,s,root,selection,prices){
  const p=(await rows(c,s,[root],'share')).get(root);
  if(!available(p))invalid('Không hỗ trợ sản phẩm không hoạt động hoặc hàng bắt buộc serial.');
  if((p.dining_menu.length&&!selection)||(selection&&selection.version!==p.dining_menu_version))
    error('dining_menu_stale','Mở lại tùy chọn món để chọn theo cấu hình hiện tại.');
  const ids=new Set(selection?.choices||[]);
  const detail=[],addons=[];
  let baseId=root;
  for(const group of p.dining_menu){
    const result=group.choices.filter(x=>ids.delete(x.id));
    if(result.length<group.min||result.length>group.max)
      invalid(`Nhóm “${group.name}”: chọn từ ${group.min} đến ${group.max} mục.`);
    if(group.kind==='size')baseId=result[0].productId;
    else addons.push(...result.filter(x=>x.productId));
    if(result.length)detail.push({group:group.name,choices:result.map(x=>x.label)});
  }
  if(ids.size)invalid('Có tùy chọn không thuộc món này.');
  const relevant=[...new Set([baseId,...addons.map(x=>x.productId)])];
  const products=await rows(c,s,relevant);
  if(relevant.some(id=>!available(products.get(id))||(id!==root&&products.get(id).dining_menu.length)))
    error('dining_menu_product_unavailable','Kích cỡ hoặc topping đã ngừng bán hay đổi cấu hình; hãy chọn lại.');
  const base=products.get(baseId);
  const price=prices.get(base.id)||base.vnd;
  return {base,price,snapshot:{productId:root,selection,detail,addOns:addons.map(o=>{
    const x=products.get(o.productId);
    return {productId:x.id,price:prices.get(x.id)||x.vnd,recipe:x.dining_recipe,recipeVersion:x.dining_recipe_version};
  })}};
}
function billProducts(l){
  return [{productId:l.product_id,price:l.unit_vnd,recipe:l.recipe_snapshot||[]},...(l.menu_snapshot?.addOns||[])];
}
function unitTotal(l){
  return billProducts(l).reduce((n,x)=>n+BigInt(x.price),0n).toString();
}
function publicLine(l){
  const {menu_snapshot,...rest}=l;
  return {...rest,unit_total_vnd:unitTotal(l),menu_detail:menu_snapshot?.detail||[],
    add_on_ids:(menu_snapshot?.addOns||[]).map(x=>x.productId)};
}
module.exports={getMenu,saveMenu,snapshotMenu,picks,billProducts,publicLine};
