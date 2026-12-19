'use strict';

// Keep an integer invoice value and a quantity, rather than repeatedly multiplying
// a rounded unit cost. Product cost is shared across warehouses of one store.
const stockValueSql = 'ROUND(COALESCE(b.on_hand * p.cost_basis_vnd / p.cost_basis_qty, b.on_hand * p.cost_vnd))';
const costRateSql = 'ROUND(COALESCE(p.cost_basis_vnd / p.cost_basis_qty, p.cost_vnd) * 1000000000000)::text';

// Both callers hold the product row lock and have not posted this receipt yet.
async function applyReceiptCost(client, {storeId, productId, quantity, totalVnd, pack = null}) {
  await client.query(
    `WITH locked AS (
       SELECT on_hand FROM inventory_balances
       WHERE store_id = $1 AND product_id = $2 ORDER BY warehouse_id FOR UPDATE
     ), prior AS (
       SELECT GREATEST(0, COALESCE(SUM(on_hand), 0)) AS on_hand FROM locked
     ), basis AS (
       SELECT ${stockValueSql} + $4::numeric AS value, b.on_hand + $3::numeric AS qty
       FROM products p CROSS JOIN prior b WHERE p.store_id = $1 AND p.id = $2
     )
     UPDATE products SET cost_basis_vnd = basis.value, cost_basis_qty = basis.qty,
       cost_vnd = ROUND(basis.value / basis.qty), purchase_pack = COALESCE($5::jsonb, purchase_pack),
       version = version + 1, updated_at = now()
     FROM basis WHERE store_id = $1 AND id = $2`,
    [storeId, productId, quantity, String(totalVnd), pack ? JSON.stringify(pack) : null]
  );
}

module.exports = { applyReceiptCost, stockValueSql, costRateSql };
