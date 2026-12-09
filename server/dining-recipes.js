'use strict';

const {ApiError}=require('./auth');
const {UUID_PATTERN}=require('./db');

function fail(status,code,message){throw new ApiError(status,code,message);}
function invalid(message){fail(400,'dining_recipe_invalid',message);}
const simpleStock=p=>p?.status==='active'&&p.inventory_tracked&&!p.serial_tracked&&!p.batch_tracked;
const prepared=p=>p?.status==='active'&&!p.inventory_tracked&&!p.serial_tracked&&!p.batch_tracked;
const fields='id,name,unit,status,inventory_tracked,serial_tracked,batch_tracked,dining_recipe,dining_recipe_version';
const MAX_RECIPE_LINES=20;

// Persist base inventory units as integer thousandths, never JS floating-point quantities.
function parseMilli(text){
  if(typeof text!=='string'||!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,3})?$/.test(text))
    invalid('Nhập lượng nguyên liệu lớn hơn 0, tối đa 3 chữ số thập phân.');
  return stockMilli(text);
}
function stockMilli(text){
  const [whole,fraction='']=text.split('.');
  return BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));
}
function stockQuantity(milli){
  return (milli/1000n)+'.'+String(milli%1000n).padStart(3,'0');
}
async function recipeProduct(c,storeId,id){
  const q=await c.query(`SELECT ${fields} FROM products WHERE store_id=$1 AND id=$2`,[storeId,id]);
  return q.rows[0];
}
async function saveRecipe(c,storeId,productId,body){
  if(!Number.isInteger(body?.version)||body.version<0||!Array.isArray(body?.components)||body.components.length>MAX_RECIPE_LINES)
    invalid('Thiếu phiên bản công thức hoặc vượt quá 20 nguyên liệu.');
  const components=new Map();
  for(const x of body.components){
    if(typeof x?.productId!=='string'||!UUID_PATTERN.test(x.productId))invalid('Chọn nguyên liệu hợp lệ.');
    const id=x.productId.toLowerCase(),milli=parseMilli(x.quantity);
    if(id===productId||components.has(id)||milli===0n)invalid('Không lặp nguyên liệu, không dùng chính món và không nhập lượng bằng 0.');
    components.set(id,milli);
  }
  const q=await c.query(`SELECT ${fields} FROM products WHERE store_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
    [storeId,[productId,...components.keys()]]);
  const byId=new Map(q.rows.map(p=>[p.id,p]));
  const dish=byId.get(productId);
  if(!dish)fail(404,'dining_recipe_not_found','Không tìm thấy món trong cửa hàng.');
  if(dish.dining_recipe_version!==body.version)fail(409,'dining_recipe_stale','Công thức đã đổi. Mở lại công thức trước khi lưu.');
  if(components.size&&!prepared(dish))invalid('Món pha chế phải đang bán và không theo dõi tồn thành phẩm, lô hoặc serial.');
  const recipe=Array.from(components,([id,milli])=>{
    const p=byId.get(id);
    if(!simpleStock(p)||p.dining_recipe.length)invalid('Nguyên liệu phải theo dõi tồn, đang hoạt động và không quản lý theo lô, serial hoặc công thức con.');
    return {id,name:p.name,unit:p.unit,milli:String(milli)};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const result=await c.query(`UPDATE products SET dining_recipe=$3::jsonb,dining_recipe_version=dining_recipe_version+1
    WHERE store_id=$1 AND id=$2 RETURNING ${fields}`,[storeId,productId,JSON.stringify(recipe)]);
  return result.rows[0];
}
function collectRecipe(usage,snapshot,quantity){
  for(const x of snapshot){
    const entry=usage.get(x.id);
    if(entry&&entry.unit!==x.unit)fail(409,'dining_recipe_component_changed','Một nguyên liệu có nhiều đơn vị kho trong các món được chọn. Kiểm tra lại trước khi thu tiền.');
    usage.set(x.id,{unit:x.unit,milli:(entry?.milli||0n)+BigInt(x.milli)*BigInt(quantity)});
  }
}
function validateRecipeSale(sold,all,part){
  if(!part&&sold.some(p=>p.dining_menu.length))
    fail(409,'dining_menu_requires_table','Món có tùy chọn phải chọn qua Phục vụ bàn.');
  if(!part&&sold.some(p=>p.dining_recipe.length))
    fail(409,'dining_recipe_requires_table','Món có công thức phải thu qua Phục vụ bàn để ghi xuất nguyên liệu.');
  if(!part)return;
  for(const p of sold){
    if(part.preparedProducts.has(p.id)&&!prepared(p))
      fail(409,'dining_recipe_dish_changed',p.name+' đã đổi kiểu quản lý kho; chưa thể thu và xuất nguyên liệu.');
  }
  for(const [id,x] of part.ingredients){
    const p=all.get(id);
    if(!simpleStock(p)||p.dining_recipe.length||p.unit!==x.unit)
      fail(409,'dining_recipe_component_changed',(p?.name||'Nguyên liệu')+' đã đổi đơn vị hoặc cách quản lý kho; chưa thể thu tiền.');
  }
}
async function postRecipeUsage(c,{storeId,warehouseId,ingredients,orderId,orderNumber,userId}){
  for(const id of [...ingredients.keys()].sort()){
    const delta=stockQuantity(ingredients.get(id).milli);
    const updated=await c.query(`UPDATE inventory_balances SET on_hand=on_hand-$4::numeric,version=version+1,updated_at=now()
      WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3 AND on_hand-reserved >= $4::numeric RETURNING on_hand::text`,
    [storeId,warehouseId,id,delta]);
    if(updated.rowCount!==1)fail(409,'insufficient_stock','Không đủ tồn khả dụng cho công thức; chưa ghi hóa đơn.');
    await c.query(`INSERT INTO inventory_movements(store_id,warehouse_id,product_id,movement_type,quantity_delta,quantity_after,reason,source_type,source_id,actor_user_id)
      VALUES($1,$2,$3,'sale',-$4::numeric,$5::numeric,$6,'dining_recipe_order',$7,$8)`,
    [storeId,warehouseId,id,delta,updated.rows[0].on_hand,'Xuất nguyên liệu theo hóa đơn '+orderNumber,orderId,userId]);
  }
}

module.exports={recipeProduct,saveRecipe,collectRecipe,validateRecipeSale,postRecipeUsage,stockMilli,stockQuantity};
