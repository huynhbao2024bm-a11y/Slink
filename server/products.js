'use strict';
const { costRateSql } = require('./stock-cost');

const { createHash, randomUUID } = require('node:crypto');
const { ApiError, authenticate, requireCsrf } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const { prepareProductImage, writeProductImage } = require('./product-images');
const { allowedWarehouseIds, findAccessibleWarehouse } = require('./warehouse-access');
const { fromPack, isPackName } = require('../client/data/purchase-units');
const { normalizeSerialCodeList } = require('./serials');
const { hasPermission, requirePermission } = require('./rbac');

const MAX_VND = Number.MAX_SAFE_INTEGER;
const MAX_BIGINT = 9223372036854775807n;
const PACK_NAME_MESSAGE = 'Ghi tên đơn vị nhập, ví dụ Thùng, Hộp hoặc Ram.';

function canonicalQuantityText(value) {
  const match = /^(\d{1,11})(?:\.(\d{1,3}))?$/.exec(String(value));
  if (!match) return String(value);
  const whole = BigInt(match[1]).toString();
  const fraction = (match[2] || '').replace(/0+$/, '');
  return whole + (fraction ? `.${fraction}` : '');
}

function requireEditor(membership) {
  requirePermission(membership, 'edit_products', 'Tài khoản này không có quyền quản lý sản phẩm.');
}

function maskProductCost(row, canViewCost) {
  if (!row || canViewCost) return row;
  const masked = { ...row, cost_vnd: null };
  if (Object.hasOwn(masked, 'purchase_pack')) masked.purchase_pack = null;
  return masked;
}

function validateProduct(input, { partial = false } = {}) {
  const source = input || {};
  const values = {};
  if (source.purchasePack !== undefined) {
    if (source.purchasePack === null) values.purchasePack = null;
    else {
      try { values.purchasePack = fromPack({ ...source.purchasePack, quantity: '1' }).pack; }
      catch (error) { throw new ApiError(400, error.code, error.message); }
      if (!partial && !isPackName(values.purchasePack.name)) throw new ApiError(400, 'purchase_pack_invalid', PACK_NAME_MESSAGE);
    }
  }
  const textFields = [
    ['sku', 1, 80], ['name', 1, 240], ['category', 1, 120], ['unit', 1, 40],
  ];
  for (const [key, min, max] of textFields) {
    if (partial && source[key] === undefined) continue;
    const defaultValue = key === 'category' ? 'Chưa phân loại' : key === 'unit' ? 'cái' : '';
    const value = typeof source[key] === 'string' ? source[key].trim() : (!partial ? defaultValue : '');
    if (value.length < min || value.length > max) throw new ApiError(400, 'validation_error', 'Hãy kiểm tra mã, tên, danh mục và đơn vị sản phẩm.');
    values[key] = value;
  }
  for (const key of ['salePriceVnd', 'costVnd']) {
    if (partial && source[key] === undefined) continue;
    const value = source[key] === undefined && !partial ? 0 : source[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_VND) throw new ApiError(400, 'validation_error', 'Giá bán và giá vốn phải là số VND nguyên không âm.');
    values[key] = value;
  }
  if (!partial || source.lowStockThreshold !== undefined) {
    const thresholdText = String(source.lowStockThreshold ?? 0);
    const thresholdMatch = /^(\d{1,11})(?:\.(\d{1,3}))?$/.exec(thresholdText);
    const threshold = Number(thresholdText);
    if (!thresholdMatch || !Number.isFinite(threshold) || threshold < 0) {
      throw new ApiError(400, 'validation_error', 'Ngưỡng tồn kho phải là số lượng không âm, tối đa 3 chữ số thập phân.');
    }
    values.lowStockThreshold = threshold;
  }
  if (!partial || source.barcode !== undefined) {
    const barcode = source.barcode === undefined || source.barcode === null || source.barcode === '' ? null : String(source.barcode).trim();
    if (barcode !== null && (barcode.length < 1 || barcode.length > 120 || /[\x00-\x1f\x7f]/.test(barcode))) throw new ApiError(400, 'validation_error', 'Mã vạch phải có từ 1 đến 120 ký tự.');
    values.barcode = barcode;
  }
  if (!partial || source.extraBarcodes !== undefined) {
    const rawList = Array.isArray(source.extraBarcodes)
      ? source.extraBarcodes
      : typeof source.extraBarcodes === 'string' && source.extraBarcodes.trim()
        ? source.extraBarcodes.split(/[\n,;]+/)
        : [];
    const seen = new Set();
    const cleaned = [];
    for (const entry of rawList) {
      const code = String(entry ?? '').trim();
      if (!code) continue;
      if (code.length < 1 || code.length > 120 || /[\x00-\x1f\x7f]/.test(code)) throw new ApiError(400, 'validation_error', 'Mã vạch phụ phải có từ 1 đến 120 ký tự.');
      if (code === values.barcode || seen.has(code)) continue;
      if (cleaned.length >= 20) throw new ApiError(400, 'validation_error', 'Mỗi sản phẩm hỗ trợ tối đa 20 mã vạch phụ.');
      seen.add(code);
      cleaned.push(code);
    }
    values.extraBarcodes = cleaned;
  }
  if (!partial || source.inventoryTracked !== undefined) {
    const tracked = source.inventoryTracked ?? true;
    if (typeof tracked !== 'boolean') throw new ApiError(400, 'validation_error', 'Cấu hình theo dõi tồn kho không hợp lệ.');
    values.inventoryTracked = tracked;
  }
  if (!partial || source.serialTracked !== undefined) {
    const serialTracked = source.serialTracked ?? false;
    if (typeof serialTracked !== 'boolean') throw new ApiError(400, 'validation_error', 'Cấu hình quản lý theo mã riêng không hợp lệ.');
    values.serialTracked = serialTracked;
  }
  if (!partial || source.batchTracked !== undefined) {
    const batchTracked = source.batchTracked ?? false;
    if (typeof batchTracked !== 'boolean') throw new ApiError(400, 'validation_error', 'Cấu hình theo dõi lô và hạn sử dụng không hợp lệ.');
    values.batchTracked = batchTracked;
  }
  if (!partial || source.warrantyMonths !== undefined) {
    const rawWarranty = source.warrantyMonths === undefined || source.warrantyMonths === null || source.warrantyMonths === ''
      ? 0
      : source.warrantyMonths;
    const warrantyMonths = typeof rawWarranty === 'number'
      ? rawWarranty
      : (typeof rawWarranty === 'string' && /^\d{1,4}$/.test(rawWarranty.trim()) ? Number(rawWarranty.trim()) : NaN);
    if (!Number.isSafeInteger(warrantyMonths) || warrantyMonths < 0 || warrantyMonths > 1200) {
      throw new ApiError(400, 'validation_error', 'Thời gian bảo hành phải là số nguyên từ 0 đến 1.200 tháng.');
    }
    values.warrantyMonths = warrantyMonths;
  }
  if (source.variantAttributes !== undefined) {
    if (!source.variantAttributes || typeof source.variantAttributes !== 'object' || Array.isArray(source.variantAttributes)) {
      throw new ApiError(400, 'validation_error', 'Thuộc tính biến thể không hợp lệ.');
    }
    const normalized = normalizeVariantAttributes(
      Object.entries(source.variantAttributes).map(([name, value]) => ({ name, value })), 1
    );
    values.variantAttributes = normalized.attributes;
  }
  return values;
}

function conflict(error) {
  if (error.code === '23505' && error.constraint === 'products_variant_group_attributes_idx') {
    throw new ApiError(409, 'duplicate_variant_attributes', 'Tổ hợp thuộc tính này đã có trong nhóm biến thể.');
  }
  if (error.code === '23505') throw new ApiError(409, 'product_conflict', 'Mã sản phẩm hoặc mã vạch đã được sử dụng trong cửa hàng này.');
  throw error;
}

function validateImportRows(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    throw new ApiError(400, 'validation_error', 'Tệp nhập cần có từ 1 đến 200 dòng sản phẩm.');
  }
  const seenSkus = new Map();
  const seenBarcodes = new Map();
  const groups = new Map();
  const products = input.map((row, index) => {
    const line = Number.isSafeInteger(row?.sourceLine) && row.sourceLine >= 2 && row.sourceLine <= 1_000_000
      ? row.sourceLine
      : index + 2;
    if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, 'salePriceVnd')) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: cần khai báo giá bán VND nguyên không âm.`);
    }
    let product;
    try {
      product = validateProduct(row);
    } catch (error) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: ${error.message}`);
    }
    let rawSerialCodes = [];
    try {
      rawSerialCodes = row?.serialCodes !== undefined ? normalizeSerialCodeList(row.serialCodes, { maxCount: 500 }) : [];
    } catch (error) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: ${error.message}`);
    }
    const hasSerials = rawSerialCodes.length > 0;
    if (hasSerials || product.serialTracked) {
      product.serialTracked = true;
      product.inventoryTracked = true;
    }
    const rawOpeningQuantity = hasSerials
      ? String(rawSerialCodes.length)
      : (row?.openingQuantity === undefined || row.openingQuantity === '' ? '0' : String(row.openingQuantity).trim());
    const quantityMatch = /^(\d{1,10})(?:\.(\d{1,3}))?$/.exec(rawOpeningQuantity);
    const openingQuantity = Number(rawOpeningQuantity);
    if (!quantityMatch || !Number.isFinite(openingQuantity) || openingQuantity < 0 || openingQuantity > 9_999_999_999.999) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: tồn đầu kỳ phải không âm và có tối đa 3 chữ số thập phân.`);
    }
    if (product.serialTracked && !hasSerials && openingQuantity > 0) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: hàng quản lý theo từng mã riêng cần nhập danh sách mã tương ứng hoặc để tồn đầu kỳ bằng 0.`);
    }
    if (!product.inventoryTracked && openingQuantity !== 0) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: sản phẩm không theo dõi tồn kho phải có tồn đầu kỳ bằng 0.`);
    }
    const groupNameInput = row.variantGroupName;
    const rawAttributes = row.variantAttributes;
    let variantGroupName = null;
    let variantAttributes = null;
    let groupKey = null;
    if (groupNameInput !== undefined || rawAttributes !== undefined) {
      if (typeof groupNameInput !== 'string' || !groupNameInput.trim() || groupNameInput.trim().length > 200 || !rawAttributes || typeof rawAttributes !== 'object' || Array.isArray(rawAttributes)) {
        throw new ApiError(400, 'validation_error', `Dòng ${line}: cần khai báo đồng thời tên nhóm và thuộc tính biến thể.`);
      }
      variantGroupName = groupNameInput.trim();
      const normalized = normalizeVariantAttributes(Object.entries(rawAttributes).map(([name, value]) => ({ name, value })), line);
      variantAttributes = normalized.attributes;
      groupKey = variantGroupName.toLocaleLowerCase('vi');
      const group = groups.get(groupKey) || { name: variantGroupName, category: product.category, unit: product.unit, attributeKeys: null, signatures: new Set(), count: 0 };
      if (group.category !== product.category || group.unit !== product.unit) {
        throw new ApiError(400, 'variant_group_inconsistent', `Dòng ${line}: danh mục và đơn vị phải giống nhau trong cùng nhóm biến thể.`);
      }
      const attributeKeys = Object.keys(variantAttributes).map((key) => key.toLocaleLowerCase('vi')).sort();
      const attributeKeySignature = JSON.stringify(attributeKeys);
      if (group.attributeKeys !== null && group.attributeKeys !== attributeKeySignature) {
        throw new ApiError(400, 'variant_attribute_shape', `Dòng ${line}: tên thuộc tính phải giống các dòng khác trong nhóm.`);
      }
      if (group.signatures.has(normalized.signature)) throw new ApiError(400, 'duplicate_variant_attributes', `Dòng ${line}: tổ hợp thuộc tính bị trùng trong nhóm.`);
      group.attributeKeys = attributeKeySignature;
      group.signatures.add(normalized.signature);
      group.count += 1;
      groups.set(groupKey, group);
      product.name = `${variantGroupName} · ${Object.values(variantAttributes).join(' · ')}`;
      if (product.name.length > 240) throw new ApiError(400, 'validation_error', `Dòng ${line}: tên hiển thị được ghép từ nhóm và thuộc tính vượt quá 240 ký tự.`);
    }
    const normalizedSku = product.sku.toLocaleLowerCase('vi');
    if (seenSkus.has(normalizedSku)) throw new ApiError(400, 'duplicate_import_sku', `Dòng ${line}: mã SKU bị trùng với dòng ${seenSkus.get(normalizedSku)} trong tệp.`);
    seenSkus.set(normalizedSku, line);
    if (product.barcode !== null) {
      if (seenBarcodes.has(product.barcode)) throw new ApiError(400, 'duplicate_import_barcode', `Dòng ${line}: mã vạch bị trùng với dòng ${seenBarcodes.get(product.barcode)} trong tệp.`);
      seenBarcodes.set(product.barcode, line);
    }
    const wholeQuantity = quantityMatch[1].replace(/^0+(?=\d)/, '');
    const fractionQuantity = (quantityMatch[2] || '').replace(/0+$/, '');
    const openingQuantityText = wholeQuantity + (fractionQuantity ? `.${fractionQuantity}` : '');
    return { ...product, serialCodes: rawSerialCodes, variantGroupName, variantAttributes, groupKey, openingQuantity, openingQuantityText, sourceLine: line };
  });
  for (const group of groups.values()) {
    if (group.count < 2) throw new ApiError(400, 'variant_group_too_small', `Nhóm “${group.name}” cần ít nhất 2 SKU trong cùng tệp.`);
  }
  return products;
}

function describeImportConflict(products, existingRows) {
  if (!existingRows.length) return null;
  const skuConflicts = new Map(existingRows.map((product) => [product.sku_normalized, product.sku]));
  const barcodeConflicts = new Set(existingRows.map((product) => product.barcode).filter(Boolean));
  const conflictProduct = products.find((product) => skuConflicts.has(product.sku.toLocaleLowerCase('vi')) || (product.barcode && barcodeConflicts.has(product.barcode)));
  if (!conflictProduct) return null;
  const normalizedSku = conflictProduct.sku.toLocaleLowerCase('vi');
  const conflictingValue = skuConflicts.has(normalizedSku)
    ? `SKU ${skuConflicts.get(normalizedSku)}`
    : `mã vạch ${conflictProduct.barcode}`;
  return `Dòng ${conflictProduct.sourceLine}: ${conflictingValue} đã có trong cửa hàng. Không có dòng nào được nhập.`;
}

function validateBulkUpdateRows(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    throw new ApiError(400, 'validation_error', 'Mỗi lần cập nhật cần có từ 1 đến 200 dòng sản phẩm.');
  }
  const seenIds = new Map();
  return input.map((row, index) => {
    const line = Number.isSafeInteger(row?.sourceLine) && row.sourceLine >= 2 && row.sourceLine <= 1_000_000
      ? row.sourceLine
      : index + 2;
    if (!row || typeof row !== 'object' || Array.isArray(row) || !UUID_PATTERN.test(String(row.productId || ''))) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: mã sản phẩm không hợp lệ.`);
    }
    const allowedFields = new Set(['productId', 'version', 'sourceLine', 'sku', 'barcode', 'clearBarcode', 'name', 'category', 'unit', 'salePriceVnd', 'costVnd', 'lowStockThreshold']);
    const unsupportedField = Object.keys(row).find((key) => !allowedFields.has(key));
    if (unsupportedField) throw new ApiError(400, 'validation_error', `Dòng ${line}: trường ${unsupportedField} chưa được hỗ trợ trong cập nhật CSV.`);
    const productId = String(row.productId).toLowerCase();
    if (seenIds.has(productId)) throw new ApiError(400, 'duplicate_product_update', `Dòng ${line}: sản phẩm đã xuất hiện ở dòng ${seenIds.get(productId)}.`);
    seenIds.set(productId, line);
    if (!Number.isSafeInteger(row.version) || row.version < 1) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: thiếu phiên bản dữ liệu hợp lệ. Hãy tải lại CSV sản phẩm trước khi sửa.`);
    }

    const update = { productId, version: row.version, sourceLine: line };
    for (const [key, min, max] of [['sku', 1, 80], ['name', 1, 240], ['category', 1, 120], ['unit', 1, 40]]) {
      if (row[key] === undefined || row[key] === null || row[key] === '') continue;
      if (typeof row[key] !== 'string') throw new ApiError(400, 'validation_error', `Dòng ${line}: ${key} không hợp lệ.`);
      const value = row[key].trim();
      if (value.length < min || value.length > max) throw new ApiError(400, 'validation_error', `Dòng ${line}: ${key} có độ dài không hợp lệ.`);
      update[key] = value;
    }
    if (row.barcode !== undefined && row.barcode !== null && row.barcode !== '') {
      if (typeof row.barcode !== 'string') throw new ApiError(400, 'validation_error', `Dòng ${line}: mã vạch không hợp lệ.`);
      const barcode = row.barcode.trim();
      if (barcode.length < 3 || barcode.length > 80) throw new ApiError(400, 'validation_error', `Dòng ${line}: mã vạch phải có từ 3 đến 80 ký tự.`);
      update.barcode = barcode;
    }
    if (row.clearBarcode !== undefined) {
      if (row.clearBarcode !== true || update.barcode !== undefined) {
        throw new ApiError(400, 'validation_error', `Dòng ${line}: chỉ được cập nhật hoặc xóa mã vạch, không thể dùng cả hai.`);
      }
      update.clearBarcode = true;
    }
    for (const key of ['salePriceVnd', 'costVnd']) {
      if (row[key] === undefined || row[key] === null || row[key] === '') continue;
      if (!Number.isSafeInteger(row[key]) || row[key] < 0 || row[key] > MAX_VND) {
        throw new ApiError(400, 'validation_error', `Dòng ${line}: giá phải là số VND nguyên không âm.`);
      }
      update[key] = row[key];
    }
    if (row.lowStockThreshold !== undefined && row.lowStockThreshold !== null && row.lowStockThreshold !== '') {
      const thresholdText = String(row.lowStockThreshold).trim();
      if (!/^\d{1,11}(?:\.\d{1,3})?$/.test(thresholdText)) {
        throw new ApiError(400, 'validation_error', `Dòng ${line}: ngưỡng tồn phải không âm và có tối đa 3 chữ số thập phân.`);
      }
      update.lowStockThreshold = canonicalQuantityText(thresholdText);
    }
    if (!['sku', 'name', 'category', 'unit', 'barcode', 'clearBarcode', 'salePriceVnd', 'costVnd', 'lowStockThreshold'].some((key) => Object.hasOwn(update, key))) {
      throw new ApiError(400, 'validation_error', `Dòng ${line}: cần có ít nhất một giá trị muốn cập nhật.`);
    }
    return update;
  });
}

function describeBulkUpdateConflict(items, existingRows) {
  const byId = new Map(items.map((item) => [item.productId, item]));
  const nextSkus = new Map();
  const nextBarcodes = new Map();
  for (const row of existingRows) {
    const item = byId.get(row.id);
    const sku = item?.sku ? item.sku.toLocaleLowerCase('vi') : row.sku_normalized;
    const barcode = item?.clearBarcode ? null : (item?.barcode !== undefined ? item.barcode : row.barcode);
    if (nextSkus.has(sku) && nextSkus.get(sku) !== row.id) {
      const duplicate = byId.get(row.id) || byId.get(nextSkus.get(sku));
      return `Dòng ${duplicate?.sourceLine || '?'}: SKU sau cập nhật bị trùng trong tệp. Không có dòng nào được cập nhật.`;
    }
    nextSkus.set(sku, row.id);
    if (barcode) {
      if (nextBarcodes.has(barcode) && nextBarcodes.get(barcode) !== row.id) {
        const duplicate = byId.get(row.id) || byId.get(nextBarcodes.get(barcode));
        return `Dòng ${duplicate?.sourceLine || '?'}: mã vạch sau cập nhật bị trùng trong tệp. Không có dòng nào được cập nhật.`;
      }
      nextBarcodes.set(barcode, row.id);
    }
  }
  return null;
}

function normalizeVariantAttributes(entries, line = 1) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8) {
    throw new ApiError(400, 'validation_error', `Biến thể ${line}: cần có từ 1 đến 8 thuộc tính.`);
  }
  const byNormalizedName = new Map();
  const attributes = Object.create(null);
  for (const entry of entries) {
    const key = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const value = typeof entry?.value === 'string' ? entry.value.trim() : '';
    const normalizedKey = key.toLocaleLowerCase('vi');
    if (!key || key.length > 32 || key.includes('=') || key.includes(';') || !value || value.length > 80 || value.includes(';') || byNormalizedName.has(normalizedKey)) {
      throw new ApiError(400, 'validation_error', `Biến thể ${line}: tên thuộc tính cần duy nhất (tối đa 32 ký tự), giá trị tối đa 80 ký tự; không để trống hoặc chứa dấu “;” (tên cũng không chứa “=”).`);
    }
    byNormalizedName.set(normalizedKey, value.toLocaleLowerCase('vi'));
    attributes[key] = value;
  }
  const canonicalAttributes = Object.fromEntries(Object.entries(attributes).sort(([a], [b]) => a.toLocaleLowerCase('vi').localeCompare(b.toLocaleLowerCase('vi'), 'vi')));
  const signature = JSON.stringify(Object.entries(canonicalAttributes).map(([key, value]) => [key.toLocaleLowerCase('vi'), value.toLocaleLowerCase('vi')]));
  return { attributes: canonicalAttributes, signature };
}

function validateVariantGroup(input, { minVariants = 2 } = {}) {
  const source = input || {};
  const extraField = Object.keys(source).find((key) => !['name', 'category', 'unit', 'warehouseId', 'variants'].includes(key));
  if (extraField) throw new ApiError(400, 'validation_error', `Trường ${extraField} chưa được hỗ trợ khi tạo nhóm biến thể.`);
  const warehouseId = source.warehouseId === undefined || source.warehouseId === null || source.warehouseId === ''
    ? null
    : String(source.warehouseId).trim();
  if (warehouseId !== null && !UUID_PATTERN.test(warehouseId)) {
    throw new ApiError(400, 'validation_error', 'Kho nhận tồn đầu không hợp lệ.');
  }
  const groupName = typeof source.name === 'string' ? source.name.trim() : '';
  if ((source.category !== undefined && typeof source.category !== 'string') || (source.unit !== undefined && typeof source.unit !== 'string')) {
    throw new ApiError(400, 'validation_error', 'Danh mục hoặc đơn vị không hợp lệ.');
  }
  const category = typeof source.category === 'string' && source.category.trim() ? source.category.trim() : 'Chưa phân loại';
  const unit = typeof source.unit === 'string' && source.unit.trim() ? source.unit.trim() : 'cái';
  if (groupName.length < 1 || groupName.length > 200 || category.length > 120 || unit.length > 40) {
    throw new ApiError(400, 'validation_error', 'Tên nhóm, danh mục hoặc đơn vị không hợp lệ.');
  }
  if (!Array.isArray(source.variants) || source.variants.length < minVariants || source.variants.length > 50) {
    throw new ApiError(400, 'validation_error', minVariants === 1 ? 'Cần từ 1 đến 50 biến thể mới.' : 'Một nhóm cần từ 2 đến 50 biến thể.');
  }
  const seenSkus = new Map();
  const seenBarcodes = new Map();
  const seenAttributes = new Set();
  return {
    name: groupName,
    category,
    unit,
    warehouseId,
    variants: source.variants.map((row, index) => {
      const line = index + 1;
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new ApiError(400, 'validation_error', `Biến thể ${line}: cần có từ 1 đến 8 thuộc tính.`);
      }
      const extraVariantField = Object.keys(row).find((key) => !['sku', 'barcode', 'attributes', 'salePriceVnd', 'costVnd', 'lowStockThreshold', 'inventoryTracked', 'warrantyMonths', 'openingQuantity'].includes(key));
      if (extraVariantField) throw new ApiError(400, 'validation_error', `Biến thể ${line}: trường ${extraVariantField} chưa được hỗ trợ.`);
      const { attributes: canonicalAttributes, signature: canonicalKey } = normalizeVariantAttributes(row.attributes, line);
      if (seenAttributes.has(canonicalKey)) throw new ApiError(400, 'duplicate_variant_attributes', `Biến thể ${line}: tổ hợp thuộc tính bị trùng.`);
      seenAttributes.add(canonicalKey);
      const displayName = `${groupName} · ${Object.values(canonicalAttributes).join(' · ')}`;
      let product;
      try {
        product = validateProduct({ ...row, name: displayName, category, unit });
      } catch (error) {
        throw new ApiError(400, 'validation_error', `Biến thể ${line}: ${error.message}`);
      }
      const rawOpening = row.openingQuantity === undefined || row.openingQuantity === null || row.openingQuantity === ''
        ? '0'
        : String(row.openingQuantity).trim();
      const qtyMatch = /^(\d{1,10})(?:\.(\d{1,3}))?$/.exec(rawOpening);
      const openingQuantity = Number(rawOpening);
      if (!qtyMatch || !Number.isFinite(openingQuantity) || openingQuantity < 0 || openingQuantity > 9999999999) {
        throw new ApiError(400, 'validation_error', `Biến thể ${line}: tồn đầu kỳ phải là số không âm tối đa 3 chữ số thập phân.`);
      }
      if (!product.inventoryTracked && openingQuantity !== 0) {
        throw new ApiError(400, 'validation_error', `Biến thể ${line}: không theo dõi tồn kho nên tồn đầu phải bằng 0.`);
      }
      const wholeQty = qtyMatch[1].replace(/^0+(?=\d)/, '') || '0';
      const fracQty = (qtyMatch[2] || '').replace(/0+$/, '');
      const openingQuantityText = wholeQty + (fracQty ? `.${fracQty}` : '');
      const normalizedSku = product.sku.toLocaleLowerCase('vi');
      if (seenSkus.has(normalizedSku)) throw new ApiError(400, 'duplicate_import_sku', `Biến thể ${line}: SKU bị trùng với biến thể ${seenSkus.get(normalizedSku)}.`);
      seenSkus.set(normalizedSku, line);
      if (product.barcode !== null) {
        if (seenBarcodes.has(product.barcode)) throw new ApiError(400, 'duplicate_import_barcode', `Biến thể ${line}: mã vạch bị trùng với biến thể ${seenBarcodes.get(product.barcode)}.`);
        seenBarcodes.set(product.barcode, line);
      }
      return { ...product, variantAttributes: canonicalAttributes, openingQuantity, openingQuantityText };
    }),
  };
}

function registerProductRoutes(app, { pool, env }) {
  app.get('/api/stores/:storeId/products', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const limit = Math.min(Math.max(Number.parseInt(request.query?.limit || '50', 10) || 50, 1), 100);
    const offset = Math.min(Math.max(Number.parseInt(request.query?.offset || '0', 10) || 0, 0), 10000);
    const search = typeof request.query?.q === 'string' ? request.query.q.trim().slice(0, 120) : '';
    const searchFolded = search.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
    const viFrom = 'áàảãạăắằẳẵặâấầẩẫậđéèẻẽẹêếềểễệíìỉĩịóòỏõọôốồổỗộơớờởỡợúùủũụưứừửữựýỳỷỹỵ';
    const viTo = 'aaaaaaaaaaaaaaaaadeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyy';
    const viFold = (expr) => `translate(lower(${expr}), '${viFrom}', '${viTo}')`;
    const status = request.query?.status === 'archived' ? 'archived' : 'active';
    const requestedWarehouseId = request.query?.warehouseId;
    if (requestedWarehouseId !== undefined && (typeof requestedWarehouseId !== 'string' || !UUID_PATTERN.test(requestedWarehouseId))) throw new ApiError(400, 'validation_error', 'Kho không hợp lệ.');
    const requestedProductId = request.query?.productId;
    if (requestedProductId !== undefined && (typeof requestedProductId !== 'string' || !UUID_PATTERN.test(requestedProductId))) throw new ApiError(400, 'validation_error', 'Sản phẩm không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      const canViewCost = hasPermission(membership, 'view_cost_price');
      if (requestedWarehouseId && !await findAccessibleWarehouse(client, storeId, membership, requestedWarehouseId)) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho đang hoạt động.');
      const warehouseIds = allowedWarehouseIds(membership);
      const result = await client.query(
        `SELECT p.id, p.sku, p.barcode, COALESCE(p.extra_barcodes, '{}'::text[]) AS extra_barcodes, p.name, p.category, p.unit,
                p.sale_price_vnd::text AS sale_price_vnd,
                CASE WHEN $5::boolean THEN p.cost_vnd::text ELSE NULL END AS cost_vnd,
                CASE WHEN $5::boolean THEN ${costRateSql} END AS cost_rate_e12,
                p.low_stock_threshold::text AS low_stock_threshold, p.inventory_tracked, p.serial_tracked, p.batch_tracked, p.warranty_months,
                p.variant_group_id, p.variant_group_name, p.variant_attributes, p.image_version, p.image_content_type,
                CASE WHEN $5::boolean THEN p.purchase_pack ELSE NULL END AS purchase_pack,
                p.status, p.version, COALESCE(i.on_hand, 0)::text AS on_hand,
                COALESCE(i.reserved, 0)::text AS reserved, COALESCE(i.version, 1)::int AS inventory_version,
                p.updated_at, COUNT(*) OVER()::int AS total_count
         FROM products p
         LEFT JOIN LATERAL (
           SELECT SUM(b.on_hand) FILTER (WHERE ($6::uuid IS NULL OR b.warehouse_id = $6) AND ($7::uuid[] IS NULL OR b.warehouse_id = ANY($7))) AS on_hand,
                  SUM(b.reserved) FILTER (WHERE ($6::uuid IS NULL OR b.warehouse_id = $6) AND ($7::uuid[] IS NULL OR b.warehouse_id = ANY($7))) AS reserved,
                  MAX(b.version) FILTER (WHERE ($6::uuid IS NULL OR b.warehouse_id = $6) AND ($7::uuid[] IS NULL OR b.warehouse_id = ANY($7))) AS version
           FROM inventory_balances b WHERE b.store_id = p.store_id AND b.product_id = p.id
         ) i ON true
         WHERE p.store_id = $9 AND p.status = $1 AND ($8::uuid IS NULL OR p.id = $8) AND ($2 = '' OR p.name ILIKE '%' || $2 || '%' OR ${viFold('p.name')} LIKE '%' || $10 || '%' OR p.category ILIKE '%' || $2 || '%' OR ${viFold("COALESCE(p.category, '')")} LIKE '%' || $10 || '%' OR p.variant_group_name ILIKE '%' || $2 || '%' OR ${viFold("COALESCE(p.variant_group_name, '')")} LIKE '%' || $10 || '%'
           OR p.variant_attributes::text ILIKE '%' || $2 || '%' OR ${viFold('p.variant_attributes::text')} LIKE '%' || $10 || '%' OR p.sku_normalized LIKE '%' || lower($2) || '%' OR p.barcode = $2 OR $2 = ANY(p.extra_barcodes)
           OR EXISTS (SELECT 1 FROM product_serial_codes sc WHERE sc.store_id = p.store_id AND sc.product_id = p.id AND (sc.code = $2 OR lower(sc.code) = lower($2))))
         ORDER BY p.name, p.id LIMIT $3 OFFSET $4`,
        [status, search, limit + 1, offset, canViewCost, requestedWarehouseId || null, warehouseIds, requestedProductId || null, storeId, searchFolded]
      );
      const hasMore = result.rows.length > limit;
      return { products: result.rows.slice(0, limit), total: Number(result.rows[0]?.total_count || 0), nextOffset: hasMore ? offset + limit : null, productPackDefaultsSupported: true, purchasePacksSupported: true };
    });
  });

  app.get('/api/stores/:storeId/products/categories', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const result = await client.query("SELECT DISTINCT category FROM products WHERE store_id = $1 AND status = 'active' ORDER BY category", [storeId]);
      return { categories: result.rows.map(row => row.category) };
    });
  });

  app.get('/api/stores/:storeId/products/:productId/price-history', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId, productId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(productId)) throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc sản phẩm không hợp lệ.');
    const rawLimit = request.query?.limit === undefined ? '30' : request.query.limit;
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) throw new ApiError(400, 'validation_error', 'Số dòng lịch sử không hợp lệ.');
    const limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new ApiError(400, 'validation_error', 'Mỗi trang lịch sử chỉ được từ 1 đến 50 dòng.');
    const rawBefore = request.query?.before;
    let before = null;
    if (rawBefore !== undefined) {
      if (typeof rawBefore !== 'string' || !/^[1-9]\d{0,18}$/.test(rawBefore) || BigInt(rawBefore) > MAX_BIGINT) {
        throw new ApiError(400, 'validation_error', 'Mốc trang lịch sử không hợp lệ.');
      }
      before = rawBefore;
    }
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'edit_products') && !hasPermission(membership, 'view_reports')) {
        throw new ApiError(403, 'forbidden', 'Vai trò của bạn không được xem lịch sử giá sản phẩm.');
      }
      const product = await client.query(
        `SELECT p.id, p.sku, p.name, p.sale_price_vnd::text AS current_price_vnd,
                EXISTS (SELECT 1 FROM product_sale_price_history h
                        WHERE h.store_id = p.store_id AND h.product_id = p.id
                          AND h.source_type = 'migration_baseline') AS has_migration_baseline
         FROM products p WHERE p.store_id = $1 AND p.id = $2`,
        [storeId, productId]
      );
      if (!product.rowCount) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm trong cửa hàng này.');
      const result = await client.query(
        `SELECT h.id::text AS id, h.previous_price_vnd::text AS previous_price_vnd,
                h.new_price_vnd::text AS new_price_vnd, h.source_type, h.source_id,
                h.created_at, u.display_name AS actor_name
         FROM product_sale_price_history h
         LEFT JOIN users u ON u.id = h.actor_user_id
         WHERE h.store_id = $1 AND h.product_id = $2 AND ($3::bigint IS NULL OR h.id < $3::bigint)
         ORDER BY h.id DESC LIMIT $4`,
        [storeId, productId, before, limit + 1]
      );
      const hasMore = result.rows.length > limit;
      const history = result.rows.slice(0, limit);
      return {
        product: product.rows[0],
        history,
        nextCursor: hasMore ? history[history.length - 1].id : null,
        historyStartsAtMigrationBaseline: product.rows[0].has_migration_baseline,
      };
    });
  });

  app.post('/api/stores/:storeId/products/import/preview', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const products = validateImportRows(request.body?.items);
    const skuValues = products.map((product) => product.sku.toLocaleLowerCase('vi'));
    const barcodeValues = products.map((product) => product.barcode).filter(Boolean);
    const requestedWarehouseId = request.body?.warehouseId;
    if (requestedWarehouseId !== undefined && (typeof requestedWarehouseId !== 'string' || !UUID_PATTERN.test(requestedWarehouseId))) throw new ApiError(400, 'validation_error', 'Kho nhận tồn đầu kỳ không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const warehouse = await findAccessibleWarehouse(client, storeId, membership, requestedWarehouseId?.toLowerCase() || null);
      if (!warehouse) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho nhận tồn đầu kỳ đang hoạt động.');
      const existing = await client.query(
        `SELECT sku, sku_normalized, barcode FROM products
         WHERE store_id = $1 AND (sku_normalized = ANY($2::text[]) OR barcode = ANY($3::text[]))`,
        [storeId, skuValues, barcodeValues]
      );
      const conflictMessage = describeImportConflict(products, existing.rows);
      return {
        valid: !conflictMessage,
        count: products.length,
        variantGroupCount: new Set(products.map((product) => product.groupKey).filter(Boolean)).size,
        conflict: conflictMessage,
        warehouseId: warehouse.id,
        warehouseName: warehouse.name
      };
    });
  });

  app.post('/api/stores/:storeId/products/import', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn. Hãy thử lại.');
    }
    const products = validateImportRows(request.body?.items);
    if (products.length > 50 && request.body.items.some(item => item.image !== undefined)) throw new ApiError(400, 'validation_error', 'Thêm ảnh riêng cho từng mặt hàng sau khi nhập danh sách.');
    const firstRawImage = request.body.items[0]?.image;
    const sharedImage = firstRawImage !== undefined ? await prepareProductImage(firstRawImage) : undefined;
    for (let idx = 0; idx < products.length; idx++) {
      const rawImg = request.body.items[idx]?.image;
      if (rawImg !== undefined) {
        products[idx].image = (idx === 0 || rawImg === firstRawImage) ? sharedImage : await prepareProductImage(rawImg);
      }
    }
    const warehouseInput = request.body?.warehouseId;
    if (warehouseInput !== undefined && (typeof warehouseInput !== 'string' || !UUID_PATTERN.test(warehouseInput))) throw new ApiError(400, 'validation_error', 'Kho nhận tồn đầu kỳ không hợp lệ.');
    const requestedWarehouseId = warehouseInput?.toLowerCase() || null;
    const importId = randomUUID();
    const skuValues = products.map((product) => product.sku.toLocaleLowerCase('vi'));
    const barcodeValues = products.map((product) => product.barcode).filter(Boolean);
    try {
      const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
        requireEditor(membership);
        const canViewCost = hasPermission(membership, 'view_cost_price');
        const warehouse = await findAccessibleWarehouse(client, storeId, membership, requestedWarehouseId, { lock: true });
        if (!warehouse) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho nhận tồn đầu kỳ đang hoạt động.');
        const requestHash = createHash('sha256').update(JSON.stringify(
          requestedWarehouseId ? { items: products, warehouseId: requestedWarehouseId } : products
        )).digest();
        const reserved = await client.query(
          `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
          [storeId, auth.userId, idempotencyKey, requestHash]
        );
        if (!reserved.rowCount) {
          const previous = await client.query(
            `SELECT request_hash, response_status, response_body FROM idempotency_records
             WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
            [storeId, auth.userId, idempotencyKey]
          );
          const record = previous.rows[0];
          if (!record || !Buffer.from(record.request_hash).equals(requestHash)) throw new ApiError(409, 'idempotency_conflict', 'Mã nhập đã được dùng cho bộ dữ liệu khác.');
          if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Tệp nhập đang được xử lý. Hãy thử lại sau.');
          return { status: record.response_status, body: record.response_body, replayed: true };
        }

        const existing = await client.query(
          `SELECT sku, sku_normalized, barcode FROM products
           WHERE store_id = $1 AND (sku_normalized = ANY($2::text[]) OR barcode = ANY($3::text[]))`,
          [storeId, skuValues, barcodeValues]
        );
        const conflictMessage = describeImportConflict(products, existing.rows);
        if (conflictMessage) throw new ApiError(409, 'product_conflict', conflictMessage);

        const allImportSerials = products.flatMap((p) => (p.serialCodes || []).map((code) => ({ code, line: p.sourceLine })));
        if (allImportSerials.length) {
          const seenImportSerial = new Map();
          for (const entry of allImportSerials) {
            const key = entry.code.toLocaleLowerCase('vi');
            if (seenImportSerial.has(key)) {
              throw new ApiError(400, 'duplicate_serial_code', `Dòng ${entry.line}: mã riêng “${entry.code}” bị trùng với dòng ${seenImportSerial.get(key)}.`);
            }
            seenImportSerial.set(key, entry.line);
          }
          const existingSerials = await client.query(
            `SELECT code FROM product_serial_codes WHERE store_id = $1 AND lower(code) = ANY($2::text[]) LIMIT 1`,
            [storeId, allImportSerials.map((e) => e.code.toLocaleLowerCase('vi'))]
          );
          if (existingSerials.rowCount) {
            throw new ApiError(409, 'serial_code_exists', `Mã riêng “${existingSerials.rows[0].code}” đã tồn tại trong cửa hàng. Không có dòng nào được nhập.`);
          }
        }

        const variantGroupIds = new Map();
        for (const product of products) {
          if (product.groupKey && !variantGroupIds.has(product.groupKey)) variantGroupIds.set(product.groupKey, randomUUID());
        }
        const createdProducts = [];
        for (const product of products) {
          const variantGroupId = product.groupKey ? variantGroupIds.get(product.groupKey) : null;
          const inserted = await client.query(
            `INSERT INTO products (
               store_id, sku, sku_normalized, barcode, extra_barcodes, name, category, unit,
               sale_price_vnd, cost_vnd, low_stock_threshold, inventory_tracked, serial_tracked, warranty_months, created_by,
               variant_group_id, variant_group_name, variant_attributes, purchase_pack
             ) VALUES ($1, $2, $3, $4, $17::text[], $5, $6, $7, $8, $9, $10, $11, $18, $19, $12, $13, $14, $15::jsonb, $16::jsonb)
             RETURNING id, sku, barcode, COALESCE(extra_barcodes, '{}'::text[]) AS extra_barcodes, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                       cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                       inventory_tracked, serial_tracked, warranty_months, status, version, purchase_pack, variant_group_id, variant_group_name, variant_attributes, created_at`,
            [storeId, product.sku, product.sku.toLocaleLowerCase('vi'), product.barcode, product.name,
              product.category, product.unit, product.salePriceVnd, product.costVnd,
              product.lowStockThreshold, product.inventoryTracked, auth.userId, variantGroupId,
              product.variantGroupName, JSON.stringify(product.variantAttributes || {}), product.purchasePack ? JSON.stringify(product.purchasePack) : null,
              product.extraBarcodes || [], Boolean(product.serialTracked), product.warrantyMonths ?? 0]
          );
          const created = inserted.rows[0];
          if (Array.isArray(product.serialCodes) && product.serialCodes.length) {
            await client.query(
              `INSERT INTO product_serial_codes (store_id, product_id, warehouse_id, code, status, created_by)
               SELECT $1, $2, $3, c, 'in_stock', $4 FROM unnest($5::text[]) AS c`,
              [storeId, created.id, warehouse.id, auth.userId, product.serialCodes]
            );
          }
          Object.assign(created, await writeProductImage(client, storeId, created.id, product.image, auth.userId));
          await client.query(
            `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, source_id, actor_user_id)
             VALUES ($1, $2, NULL, $3, 'csv_import', $4, $5)`,
            [storeId, created.id, product.salePriceVnd, importId, auth.userId]
          );
          const openingQuantity = product.openingQuantityText;
          await client.query(
            `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand)
             SELECT $1, w.id, $2, CASE WHEN w.id = $3 THEN $4::numeric ELSE 0 END
             FROM warehouses w WHERE w.store_id = $1 AND w.status = 'active'`,
            [storeId, created.id, warehouse.id, openingQuantity]
          );
          if (product.costVnd > 0) {
            await client.query(
              `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, source_id, actor_user_id)
               VALUES ($1, $2, $3, 'opening_balance', $4, $5)`,
              [storeId, created.id, product.costVnd, importId, auth.userId]
            );
          }
          if (product.openingQuantity > 0) {
            await client.query(
              `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, quantity_after,
                                                 reason, source_type, source_id, actor_user_id, warehouse_id)
               VALUES ($1, $2, 'opening', $3::numeric, $3::numeric, 'Tồn đầu kỳ khi nhập danh mục', 'opening_import', $4, $5, $6)`,
              [storeId, created.id, openingQuantity, importId, auth.userId, warehouse.id]
            );
          }
          await client.query(
            `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
             VALUES ($1, $2, $3, 'product', $4,
               jsonb_build_object('sku', $5::text, 'openingQuantity', $6::text, 'importId', $7::text,
                 'warehouseId', $8::text, 'groupId', $9::text, 'attributes', $10::jsonb))`,
            [storeId, auth.userId, variantGroupId ? 'product.variant_created' : 'product.created', created.id,
              created.sku, openingQuantity, importId, warehouse.id, variantGroupId, JSON.stringify(product.variantAttributes || {})]
          );
          createdProducts.push({ ...maskProductCost(created, canViewCost), on_hand: openingQuantity, reserved: '0', import_id: importId, warehouse_id: warehouse.id, warehouse_name: warehouse.name });
        }
        for (const [groupKey, groupId] of variantGroupIds) {
          const group = products.find((product) => product.groupKey === groupKey);
          const count = products.filter((product) => product.groupKey === groupKey).length;
          await client.query(
            `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
             VALUES ($1, $2, 'product.variant_group_created', 'product_variant_group', $3,
               jsonb_build_object('name', $4::text, 'count', $5::integer, 'importId', $6::text))`,
            [storeId, auth.userId, groupId, group.variantGroupName, count, importId]
          );
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'products.imported', 'product_import', $3, jsonb_build_object('count', $4::integer))`,
          [storeId, auth.userId, importId, createdProducts.length]
        );
        const body = { importId, count: createdProducts.length, warehouseId: warehouse.id, warehouseName: warehouse.name, products: createdProducts };
        await client.query(
          `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
          [storeId, auth.userId, idempotencyKey, JSON.stringify(body)]
        );
        return { status: 201, body, replayed: false };
      });
      if (outcome.replayed) reply.header('idempotent-replayed', 'true');
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      if (error.code === '23505') {
        const conflictMessage = await withStore(pool, auth.userId, storeId, async (client, membership) => {
          requireEditor(membership);
          const existing = await client.query(
            `SELECT sku, sku_normalized, barcode FROM products
             WHERE store_id = $1 AND (sku_normalized = ANY($2::text[]) OR barcode = ANY($3::text[]))`,
            [storeId, skuValues, barcodeValues]
          );
          return describeImportConflict(products, existing.rows);
        });
        if (conflictMessage) throw new ApiError(409, 'product_conflict', conflictMessage);
      }
      return conflict(error);
    }
  });

  app.post('/api/stores/:storeId/products/bulk-update/preview', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const items = validateBulkUpdateRows(request.body?.items);
    const productIds = items.map((item) => item.productId);
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const canViewCost = hasPermission(membership, 'view_cost_price');
      if (!canViewCost && items.some((item) => item.costVnd !== undefined)) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền xem hoặc sửa giá vốn.');
      }
      const selected = await client.query(
        `SELECT id, sku, sku_normalized, barcode, name, category, unit,
                sale_price_vnd::text AS sale_price_vnd, cost_vnd::text AS cost_vnd,
                low_stock_threshold::text AS low_stock_threshold, status, version
         FROM products WHERE store_id = $1 AND id = ANY($2::uuid[]) ORDER BY id`,
        [storeId, productIds]
      );
      const selectedById = new Map(selected.rows.map((row) => [row.id, row]));
      for (const item of items) {
        const current = selectedById.get(item.productId);
        if (!current || current.status !== 'active') {
          return { valid: false, count: items.length, conflict: `Dòng ${item.sourceLine}: không tìm thấy sản phẩm đang hoạt động. Tệp chưa được cập nhật.`, items: [] };
        }
        if (current.version !== item.version) {
          return { valid: false, count: items.length, conflict: `Dòng ${item.sourceLine}: sản phẩm đã thay đổi sau khi tải CSV. Hãy xuất lại danh sách rồi áp dụng thay đổi.`, items: [] };
        }
      }
      const requestedSkus = items.filter((item) => item.sku).map((item) => item.sku.toLocaleLowerCase('vi'));
      const requestedBarcodes = items.filter((item) => item.barcode).map((item) => item.barcode);
      const external = await client.query(
        `SELECT id, sku, sku_normalized, barcode FROM products
         WHERE store_id = $1 AND NOT (id = ANY($2::uuid[]))
           AND (sku_normalized = ANY($3::text[]) OR barcode = ANY($4::text[]))`,
        [storeId, productIds, requestedSkus, requestedBarcodes]
      );
      const conflictMessage = describeBulkUpdateConflict(items, [...selected.rows, ...external.rows]);
      if (conflictMessage) return { valid: false, count: items.length, conflict: conflictMessage, items: [] };

      const previewItems = items.map((item) => {
        const current = selectedById.get(item.productId);
        const before = {
          sku: current.sku,
          barcode: current.barcode,
          name: current.name,
          category: current.category,
          unit: current.unit,
          salePriceVnd: current.sale_price_vnd,
          costVnd: canViewCost ? current.cost_vnd : null,
          lowStockThreshold: current.low_stock_threshold,
        };
        const next = {
          sku: item.sku ?? current.sku,
          barcode: item.clearBarcode ? null : (item.barcode ?? current.barcode),
          name: item.name ?? current.name,
          category: item.category ?? current.category,
          unit: item.unit ?? current.unit,
          salePriceVnd: item.salePriceVnd ?? Number(current.sale_price_vnd),
          costVnd: item.costVnd ?? Number(current.cost_vnd),
          lowStockThreshold: item.lowStockThreshold ?? current.low_stock_threshold,
        };
        const unchanged = current.sku === next.sku
          && (current.barcode ?? null) === (next.barcode ?? null)
          && current.name === next.name
          && current.category === next.category
          && current.unit === next.unit
          && String(current.sale_price_vnd) === String(next.salePriceVnd)
          && String(current.cost_vnd) === String(next.costVnd)
          && canonicalQuantityText(current.low_stock_threshold) === canonicalQuantityText(next.lowStockThreshold);
        return { ...item, before, unchanged };
      });
      return {
        valid: true,
        count: items.length,
        changedCount: previewItems.filter((item) => !item.unchanged).length,
        unchangedCount: previewItems.filter((item) => item.unchanged).length,
        conflict: null,
        items: previewItems,
      };
    });
  });

  app.post('/api/stores/:storeId/products/bulk-update', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn. Hãy thử lại.');
    }
    const items = validateBulkUpdateRows(request.body?.items);
    const requestHash = createHash('sha256').update(JSON.stringify(items)).digest();
    const bulkUpdateId = randomUUID();
    let outcome;
    try {
      outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const canViewCost = hasPermission(membership, 'view_cost_price');
      if (!canViewCost && items.some((item) => item.costVnd !== undefined)) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền xem hoặc sửa giá vốn.');
      }
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, requestHash]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const record = previous.rows[0];
        if (!record || !Buffer.from(record.request_hash).equals(requestHash)) throw new ApiError(409, 'idempotency_conflict', 'Mã cập nhật đã được dùng cho bộ dữ liệu khác.');
        if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Tệp đang được xử lý. Hãy thử lại sau.');
        return { status: record.response_status, body: record.response_body, replayed: true };
      }

      const productIds = items.map((item) => item.productId);
      const locked = await client.query(
        `SELECT id, sku, sku_normalized, barcode, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                inventory_tracked, status, version
         FROM products WHERE store_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
        [storeId, productIds]
      );
      const currentById = new Map(locked.rows.map((row) => [row.id, row]));
      for (const item of items) {
        const current = currentById.get(item.productId);
        if (!current || current.status !== 'active') throw new ApiError(409, 'product_not_found', `Dòng ${item.sourceLine}: không tìm thấy sản phẩm đang hoạt động. Không có dòng nào được cập nhật.`);
        if (current.version !== item.version) throw new ApiError(409, 'version_conflict', `Dòng ${item.sourceLine}: sản phẩm đã được thay đổi sau khi tải CSV. Không có dòng nào được cập nhật; hãy tải lại tệp rồi áp dụng thay đổi.`);
      }
      const requestedSkus = items.filter((item) => item.sku).map((item) => item.sku.toLocaleLowerCase('vi'));
      const requestedBarcodes = items.filter((item) => item.barcode).map((item) => item.barcode);
      const externalConflicts = await client.query(
        `SELECT id, sku_normalized, barcode FROM products
         WHERE store_id = $1 AND NOT (id = ANY($2::uuid[]))
           AND (sku_normalized = ANY($3::text[]) OR barcode = ANY($4::text[]))`,
        [storeId, productIds, requestedSkus, requestedBarcodes]
      );
      const conflictMessage = describeBulkUpdateConflict(items, [...locked.rows, ...externalConflicts.rows]);
      if (conflictMessage) throw new ApiError(409, 'product_conflict', conflictMessage);

      const nextById = new Map();
      const stagedRows = [];
      items.forEach((item, index) => {
        const old = currentById.get(item.productId);
        const next = {
          sku: item.sku ?? old.sku,
          barcode: item.clearBarcode ? null : (item.barcode ?? old.barcode),
          name: item.name ?? old.name,
          category: item.category ?? old.category,
          unit: item.unit ?? old.unit,
          salePriceVnd: item.salePriceVnd ?? Number(old.sale_price_vnd),
          costVnd: item.costVnd ?? Number(old.cost_vnd),
          lowStockThreshold: item.lowStockThreshold ?? old.low_stock_threshold,
        };
        nextById.set(item.productId, next);
        const changeSku = old.sku_normalized !== next.sku.toLocaleLowerCase('vi');
        const changeBarcode = (old.barcode ?? null) !== (next.barcode ?? null);
        if (changeSku || changeBarcode) {
          const temporarySku = `slink-tmp-${bulkUpdateId}-${index}`;
          stagedRows.push({ id: item.productId, temporarySku, temporarySkuNormalized: temporarySku.toLocaleLowerCase('vi'), changeSku, changeBarcode, version: item.version });
        }
      });
      if (stagedRows.length) {
        const staged = await client.query(
          `UPDATE products AS p
           SET sku = CASE WHEN stage.change_sku THEN stage.temporary_sku ELSE p.sku END,
               sku_normalized = CASE WHEN stage.change_sku THEN stage.temporary_sku_normalized ELSE p.sku_normalized END,
               barcode = CASE WHEN stage.change_barcode THEN NULL ELSE p.barcode END
           FROM unnest($2::uuid[], $3::text[], $4::text[], $5::boolean[], $6::boolean[], $7::integer[])
             AS stage(id, temporary_sku, temporary_sku_normalized, change_sku, change_barcode, version)
           WHERE p.store_id = $1 AND p.id = stage.id AND p.version = stage.version`,
          [storeId, stagedRows.map((row) => row.id), stagedRows.map((row) => row.temporarySku),
            stagedRows.map((row) => row.temporarySkuNormalized), stagedRows.map((row) => row.changeSku),
            stagedRows.map((row) => row.changeBarcode), stagedRows.map((row) => row.version)]
        );
        if (staged.rowCount !== stagedRows.length) throw new ApiError(409, 'version_conflict', 'Một sản phẩm vừa được thay đổi. Không có dòng nào được cập nhật; hãy tải CSV mới rồi thử lại.');
      }

      const updatedProducts = [];
      for (const item of items) {
        const old = currentById.get(item.productId);
        const next = nextById.get(item.productId);
        const changes = {};
        for (const [key, before, after] of [
          ['sku', old.sku, next.sku], ['barcode', old.barcode, next.barcode], ['name', old.name, next.name],
          ['category', old.category, next.category], ['unit', old.unit, next.unit],
          ['salePriceVnd', String(old.sale_price_vnd), String(next.salePriceVnd)],
          ['costVnd', String(old.cost_vnd), String(next.costVnd)],
          ['lowStockThreshold', String(old.low_stock_threshold), String(next.lowStockThreshold)],
        ]) {
          const previousValue = key === 'lowStockThreshold' ? canonicalQuantityText(before) : String(before ?? '');
          const nextValue = key === 'lowStockThreshold' ? canonicalQuantityText(after) : String(after ?? '');
          if (previousValue !== nextValue) changes[key] = { before: before ?? null, after };
        }
        if (Object.keys(changes).length === 0) {
          updatedProducts.push({ id: old.id, sku: old.sku, version: old.version, unchanged: true });
          continue;
        }
        const updated = await client.query(
          `UPDATE products SET sku = $3, sku_normalized = $4, barcode = $5, name = $6, category = $7, unit = $8,
               sale_price_vnd = $9, cost_vnd = $10, low_stock_threshold = $11,
               cost_basis_vnd = CASE WHEN cost_vnd = $10 AND unit = $8 THEN cost_basis_vnd END,
               cost_basis_qty = CASE WHEN cost_vnd = $10 AND unit = $8 THEN cost_basis_qty END,
               version = version + 1, updated_at = now()
           WHERE store_id = $1 AND id = $2 AND version = $12
           RETURNING id, sku, barcode, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                     cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                     inventory_tracked, status, version, updated_at`,
          [storeId, item.productId, next.sku, next.sku.toLocaleLowerCase('vi'), next.barcode, next.name, next.category,
            next.unit, next.salePriceVnd, next.costVnd, next.lowStockThreshold, item.version]
        );
        if (!updated.rowCount) throw new ApiError(409, 'version_conflict', `Dòng ${item.sourceLine}: sản phẩm vừa được thay đổi. Không có dòng nào được cập nhật.`);
        if (next.costVnd !== Number(old.cost_vnd)) {
          await client.query(
            `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, actor_user_id)
             VALUES ($1, $2, $3, 'manual_adjustment', $4)`,
            [storeId, item.productId, next.costVnd, auth.userId]
          );
        }
        if (next.salePriceVnd !== Number(old.sale_price_vnd)) {
          await client.query(
            `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, source_id, actor_user_id)
             VALUES ($1, $2, $3, $4, 'bulk_update', $5, $6)`,
            [storeId, item.productId, old.sale_price_vnd, next.salePriceVnd, bulkUpdateId, auth.userId]
          );
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'product.bulk_updated', 'product', $3, $4::jsonb)`,
          [storeId, auth.userId, item.productId, JSON.stringify({ bulkUpdateId, sourceLine: item.sourceLine, changes })]
        );
        updatedProducts.push(maskProductCost(updated.rows[0], canViewCost));
      }
      const changedCount = updatedProducts.filter((product) => !product.unchanged).length;
      const unchangedCount = updatedProducts.length - changedCount;
      const body = { bulkUpdateId, count: updatedProducts.length, changedCount, unchangedCount, products: updatedProducts };
      await client.query(
        `UPDATE idempotency_records SET response_status = 200, response_body = $4::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, JSON.stringify(body)]
      );
      return { status: 200, body, replayed: false };
      });
    } catch (error) {
      return conflict(error);
    }
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

async function getStoreBarcodePolicy(client, storeId) {
  const res = await client.query(
    `SELECT COALESCE(allow_duplicate_barcodes, false) AS allow_duplicate_barcodes,
            COALESCE(auto_generate_barcode, false) AS auto_generate_barcode
     FROM stores WHERE id = $1`,
    [storeId]
  );
  return res.rows[0] || { allow_duplicate_barcodes: false, auto_generate_barcode: false };
}

function buildRandomEan13() {
  const digits = ['2', '0'];
  for (let i = 0; i < 10; i += 1) digits.push(String(Math.floor(Math.random() * 10)));
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  const check = (10 - (sum % 10)) % 10;
  return digits.join('') + String(check);
}

async function generateUniqueEan13ForStore(client, storeId) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const candidate = buildRandomEan13();
    const hit = await client.query(
      'SELECT 1 FROM products WHERE store_id = $1 AND barcode = $2 LIMIT 1',
      [storeId, candidate]
    );
    if (!hit.rowCount) return candidate;
  }
  return buildRandomEan13();
}

async function assertBarcodeAllowed(client, storeId, barcode, excludeProductId = null, policy = null) {
  if (!barcode) return;
  const cfg = policy || await getStoreBarcodePolicy(client, storeId);
  if (cfg.allow_duplicate_barcodes) return;
  const dup = await client.query(
    `SELECT 1 FROM products
     WHERE store_id = $1 AND status <> 'archived' AND barcode = $2
       AND ($3::uuid IS NULL OR id <> $3::uuid)
     LIMIT 1`,
    [storeId, barcode, excludeProductId]
  );
  if (dup.rowCount) {
    throw new ApiError(409, 'duplicate_barcode', 'Mã vạch này đã tồn tại trên một sản phẩm khác.');
  }
}

  app.post('/api/stores/:storeId/products', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const product = validateProduct(request.body);
    const image = await prepareProductImage(request.body?.image);
    try {
      return await withStore(pool, auth.userId, storeId, async (client, membership) => {
        requireEditor(membership);
        const canViewCost = hasPermission(membership, 'view_cost_price');
        const barcodePolicy = await getStoreBarcodePolicy(client, storeId);
        let finalBarcode = product.barcode;
        if (!finalBarcode && barcodePolicy.auto_generate_barcode) {
          finalBarcode = await generateUniqueEan13ForStore(client, storeId);
        }
        await assertBarcodeAllowed(client, storeId, finalBarcode, null, barcodePolicy);
        const serialTracked = Boolean(product.serialTracked);
        const batchTracked = Boolean(product.batchTracked);
        const inventoryTracked = (serialTracked || batchTracked) ? true : product.inventoryTracked;
        const inserted = await client.query(
          `INSERT INTO products (
             store_id, sku, sku_normalized, barcode, extra_barcodes, name, category, unit,
             sale_price_vnd, cost_vnd, low_stock_threshold, inventory_tracked, serial_tracked, batch_tracked, warranty_months, created_by, purchase_pack
           ) VALUES ($1, $2, $3, $4, $14::text[], $5, $6, $7, $8, $9, $10, $11, $15, $17, $16, $12, $13::jsonb)
           RETURNING id, sku, barcode, COALESCE(extra_barcodes, '{}'::text[]) AS extra_barcodes, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                     cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                     inventory_tracked, serial_tracked, batch_tracked, warranty_months, status, version, purchase_pack, created_at`,
          [storeId, product.sku, product.sku.toLocaleLowerCase('vi'), finalBarcode, product.name,
            product.category, product.unit, product.salePriceVnd, product.costVnd,
            product.lowStockThreshold, inventoryTracked, auth.userId, product.purchasePack ? JSON.stringify(product.purchasePack) : null,
            product.extraBarcodes || [], serialTracked, product.warrantyMonths ?? 0, batchTracked]
        );
        const created = inserted.rows[0];
        Object.assign(created, await writeProductImage(client, storeId, created.id, image, auth.userId));
        await client.query(
          `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, actor_user_id)
           VALUES ($1, $2, NULL, $3, 'created', $4)`,
          [storeId, created.id, product.salePriceVnd, auth.userId]
        );
        await client.query(
          `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand)
           SELECT $1, w.id, $2, 0 FROM warehouses w WHERE w.store_id = $1 AND w.status = 'active'`,
          [storeId, created.id]
        );
        if (product.costVnd > 0) {
          await client.query(
            `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, actor_user_id)
             VALUES ($1, $2, $3, 'manual_adjustment', $4)`,
            [storeId, created.id, product.costVnd, auth.userId]
          );
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'product.created', 'product', $3, jsonb_build_object('sku', $4::text))`,
          [storeId, auth.userId, created.id, created.sku]
        );
        return { product: { ...maskProductCost(created, canViewCost), on_hand: '0', reserved: '0' } };
      });
    } catch (error) {
      return conflict(error);
    }
  });

  app.post('/api/stores/:storeId/products/variants', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn. Hãy thử lại.');
    }
    const group = validateVariantGroup(request.body);
    const requestHash = createHash('sha256').update(JSON.stringify(group)).digest();
    const groupId = randomUUID();
    let outcome;
    try {
      outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const canViewCost = hasPermission(membership, 'view_cost_price');
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, requestHash]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const record = previous.rows[0];
        if (!record || !Buffer.from(record.request_hash).equals(requestHash)) throw new ApiError(409, 'idempotency_conflict', 'Mã tạo nhóm đã được dùng cho dữ liệu khác.');
        if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Nhóm biến thể đang được xử lý. Hãy thử lại sau.');
        return { status: record.response_status, body: record.response_body, replayed: true };
      }

      const skuValues = group.variants.map((item) => item.sku.toLocaleLowerCase('vi'));
      const barcodeValues = group.variants.map((item) => item.barcode).filter(Boolean);
      const existing = await client.query(
        `SELECT sku, sku_normalized, barcode FROM products
         WHERE store_id = $1 AND (sku_normalized = ANY($2::text[]) OR barcode = ANY($3::text[]))`,
        [storeId, skuValues, barcodeValues]
      );
      if (existing.rowCount) {
        const bySku = new Map(existing.rows.map((row) => [row.sku_normalized, row.sku]));
        const byBarcode = new Set(existing.rows.map((row) => row.barcode).filter(Boolean));
        const conflictVariant = group.variants.find((item) => bySku.has(item.sku.toLocaleLowerCase('vi')) || (item.barcode && byBarcode.has(item.barcode)));
        if (conflictVariant) throw new ApiError(409, 'product_conflict', `SKU ${conflictVariant.sku} hoặc mã vạch đã có trong cửa hàng. Không có biến thể nào được tạo.`);
      }

      let openingWarehouse = null;
      if (group.variants.some((item) => item.openingQuantity > 0)) {
        if (group.warehouseId) {
          openingWarehouse = await findAccessibleWarehouse(client, storeId, membership, group.warehouseId);
          if (!openingWarehouse) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho nhận tồn đầu đang hoạt động.');
        } else {
          const whRes = await client.query(
            `SELECT id, name FROM warehouses WHERE store_id = $1 AND status = 'active' ORDER BY is_default DESC, created_at ASC LIMIT 1`,
            [storeId]
          );
          openingWarehouse = whRes.rows[0] || null;
          if (!openingWarehouse) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho nhận tồn đầu đang hoạt động.');
          if (!await findAccessibleWarehouse(client, storeId, membership, openingWarehouse.id)) {
            throw new ApiError(403, 'forbidden', 'Tài khoản không có quyền nhập tồn đầu vào kho mặc định.');
          }
        }
      }

      const products = [];
      for (const variant of group.variants) {
        const inserted = await client.query(
          `INSERT INTO products (
             store_id, sku, sku_normalized, barcode, name, category, unit,
             sale_price_vnd, cost_vnd, low_stock_threshold, inventory_tracked, warranty_months, created_by,
             variant_group_id, variant_group_name, variant_attributes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $16, $12, $13, $14, $15::jsonb)
           RETURNING id, sku, barcode, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                     cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                     inventory_tracked, warranty_months, version, variant_group_id, variant_group_name, variant_attributes, created_at`,
          [storeId, variant.sku, variant.sku.toLocaleLowerCase('vi'), variant.barcode, variant.name, group.category, group.unit,
            variant.salePriceVnd, variant.costVnd, variant.lowStockThreshold, variant.inventoryTracked, auth.userId,
            groupId, group.name, JSON.stringify(variant.variantAttributes), variant.warrantyMonths ?? 0]
        );
        const product = inserted.rows[0];
        await client.query(
          `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, actor_user_id)
           VALUES ($1, $2, NULL, $3, 'created', $4)`,
          [storeId, product.id, variant.salePriceVnd, auth.userId]
        );
        const openingQtyText = variant.openingQuantity > 0 && openingWarehouse ? variant.openingQuantityText : '0';
        await client.query(
          `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand)
           SELECT $1, w.id, $2, CASE WHEN $3::uuid IS NOT NULL AND w.id = $3 THEN $4::numeric ELSE 0 END
           FROM warehouses w WHERE w.store_id = $1 AND w.status = 'active'`,
          [storeId, product.id, openingWarehouse?.id || null, openingQtyText]
        );
        if (variant.openingQuantity > 0 && openingWarehouse) {
          await client.query(
            `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, quantity_after,
                                               reason, source_type, source_id, actor_user_id, warehouse_id)
             VALUES ($1, $2, 'opening', $3::numeric, $3::numeric, 'Tồn đầu kỳ khi tạo nhóm biến thể', 'opening_import', $4, $5, $6)`,
            [storeId, product.id, openingQtyText, groupId, auth.userId, openingWarehouse.id]
          );
        }
        if (variant.costVnd > 0) {
          await client.query(
            `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, actor_user_id)
             VALUES ($1, $2, $3, 'manual_adjustment', $4)`,
            [storeId, product.id, variant.costVnd, auth.userId]
          );
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'product.variant_created', 'product', $3, jsonb_build_object('groupId', $4::text, 'sku', $5::text, 'openingQuantity', $6::text, 'warehouseId', $7::text, 'attributes', $8::jsonb))`,
          [storeId, auth.userId, product.id, groupId, product.sku, openingQtyText, openingWarehouse?.id || null, JSON.stringify(variant.variantAttributes)]
        );
        products.push({ ...maskProductCost(product, canViewCost), on_hand: openingQtyText, reserved: '0' });
      }
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'product.variant_group_created', 'product_variant_group', $3, jsonb_build_object('name', $4::text, 'count', $5::integer))`,
        [storeId, auth.userId, groupId, group.name, products.length]
      );
      const body = { groupId, name: group.name, count: products.length, products };
      await client.query(
        `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, JSON.stringify(body)]
      );
      return { status: 201, body, replayed: false };
      });
    } catch (error) {
      return conflict(error);
    }
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

  app.post('/api/stores/:storeId/products/:productId/variants', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, productId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(productId)) throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc sản phẩm không hợp lệ.');
    const source = request.body || {};
    if (Object.keys(source).some((key) => key !== 'variants')) throw new ApiError(400, 'validation_error', 'Chỉ nhận danh sách biến thể mới.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn. Hãy thử lại.');
    }
    try {
      const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
        requireEditor(membership);
        const canViewCost = hasPermission(membership, 'view_cost_price');
        const anchorResult = await client.query(
          'SELECT * FROM products WHERE store_id = $1 AND id = $2',
          [storeId, productId]
        );
        let anchor = anchorResult.rows[0];
        if (!anchor || anchor.status !== 'active') throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm đang hoạt động.');
        if (!anchor.variant_group_id) throw new ApiError(409, 'variant_group_required', 'Sản phẩm này chưa thuộc nhóm biến thể.');
        const siblingResult = await client.query(
          `SELECT *
           FROM products WHERE store_id = $1 AND variant_group_id = $2
           ORDER BY id FOR UPDATE`,
          [storeId, anchor.variant_group_id]
        );
        if (!siblingResult.rowCount) throw new ApiError(409, 'variant_group_unavailable', 'Nhóm biến thể không còn sản phẩm hoạt động.');
        anchor = siblingResult.rows.find((row) => String(row.id).toLowerCase() === productId.toLowerCase());
        if (!anchor || anchor.status !== 'active') throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm đang hoạt động.');
        const group = validateVariantGroup({
          name: anchor.variant_group_name, category: anchor.category, unit: anchor.unit, variants: source.variants,
        }, { minVariants: 1 });
        const expectedAttributeKeys = Object.keys(siblingResult.rows[0].variant_attributes || {}).sort((a, b) => a.localeCompare(b, 'vi'));
        const existingAttributeKeys = new Set(siblingResult.rows.map((row) => {
          const attributes = row.variant_attributes || {};
          return JSON.stringify(Object.keys(attributes).sort((a, b) => a.localeCompare(b, 'vi')));
        }));
        if (existingAttributeKeys.size !== 1) throw new ApiError(409, 'variant_group_inconsistent', 'Nhóm biến thể đang có cấu trúc thuộc tính không đồng nhất; cần xử lý trước khi thêm SKU.');
        const existingAttributes = new Set(siblingResult.rows.map((row) => normalizeVariantAttributes(
          Object.entries(row.variant_attributes || {}).map(([name, value]) => ({ name, value: String(value) })), 1
        ).signature));
        const requestHash = createHash('sha256').update(JSON.stringify({ groupId: anchor.variant_group_id, group })).digest();
        const reserved = await client.query(
          `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
          [storeId, auth.userId, idempotencyKey, requestHash]
        );
        if (!reserved.rowCount) {
          const previous = await client.query(
            `SELECT request_hash, response_status, response_body FROM idempotency_records
             WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
            [storeId, auth.userId, idempotencyKey]
          );
          const record = previous.rows[0];
          if (!record || !Buffer.from(record.request_hash).equals(requestHash)) throw new ApiError(409, 'idempotency_conflict', 'Mã thêm biến thể đã được dùng cho dữ liệu khác.');
          if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Biến thể đang được xử lý. Hãy thử lại sau.');
          return { status: record.response_status, body: record.response_body, replayed: true };
        }
        const skuValues = group.variants.map((item) => item.sku.toLocaleLowerCase('vi'));
        const barcodeValues = group.variants.map((item) => item.barcode).filter(Boolean);
        const existingCodes = await client.query(
          `SELECT sku, sku_normalized, barcode FROM products
           WHERE store_id = $1 AND (sku_normalized = ANY($2::text[]) OR barcode = ANY($3::text[]))`,
          [storeId, skuValues, barcodeValues]
        );
        if (existingCodes.rowCount) {
          const bySku = new Map(existingCodes.rows.map((row) => [row.sku_normalized, row.sku]));
          const byBarcode = new Set(existingCodes.rows.map((row) => row.barcode).filter(Boolean));
          const conflictVariant = group.variants.find((item) => bySku.has(item.sku.toLocaleLowerCase('vi')) || (item.barcode && byBarcode.has(item.barcode)));
          if (conflictVariant) throw new ApiError(409, 'product_conflict', `SKU ${conflictVariant.sku} hoặc mã vạch đã có trong cửa hàng. Không có biến thể nào được thêm.`);
        }
        const duplicatesInGroup = group.variants.find((item) => existingAttributes.has(normalizeVariantAttributes(
          Object.entries(item.variantAttributes).map(([name, value]) => ({ name, value })), 1
        ).signature) || JSON.stringify(expectedAttributeKeys) !== JSON.stringify(Object.keys(item.variantAttributes).sort((a, b) => a.localeCompare(b, 'vi'))));
        if (duplicatesInGroup) throw new ApiError(409, 'duplicate_variant_attributes', 'Tổ hợp thuộc tính đã có trong nhóm hoặc cấu trúc thuộc tính không khớp với các biến thể hiện tại.');
        const products = [];
        for (const variant of group.variants) {
          const inserted = await client.query(
            `INSERT INTO products (
               store_id, sku, sku_normalized, barcode, name, category, unit,
               sale_price_vnd, cost_vnd, low_stock_threshold, inventory_tracked, warranty_months, created_by,
               variant_group_id, variant_group_name, variant_attributes
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $16, $12, $13, $14, $15::jsonb)
             RETURNING id, sku, barcode, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                       cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                       inventory_tracked, warranty_months, status, version, variant_group_id, variant_group_name, variant_attributes, created_at`,
            [storeId, variant.sku, variant.sku.toLocaleLowerCase('vi'), variant.barcode, variant.name, group.category, group.unit,
              variant.salePriceVnd, variant.costVnd, variant.lowStockThreshold, variant.inventoryTracked, auth.userId,
              anchor.variant_group_id, anchor.variant_group_name, JSON.stringify(variant.variantAttributes), variant.warrantyMonths ?? 0]
          );
          const product = inserted.rows[0];
          await client.query(
            `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, actor_user_id)
             VALUES ($1, $2, NULL, $3, 'created', $4)`,
            [storeId, product.id, variant.salePriceVnd, auth.userId]
          );
          await client.query(
            `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand)
             SELECT $1, w.id, $2, 0 FROM warehouses w WHERE w.store_id = $1 AND w.status = 'active'`,
            [storeId, product.id]
          );
          if (variant.costVnd > 0) {
            await client.query(
              `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, actor_user_id)
               VALUES ($1, $2, $3, 'manual_adjustment', $4)`,
              [storeId, product.id, variant.costVnd, auth.userId]
            );
          }
          await client.query(
            `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
             VALUES ($1, $2, 'product.variant_created', 'product', $3, jsonb_build_object('groupId', $4::text, 'sku', $5::text, 'attributes', $6::jsonb))`,
            [storeId, auth.userId, product.id, anchor.variant_group_id, product.sku, JSON.stringify(variant.variantAttributes)]
          );
          products.push({ ...maskProductCost(product, canViewCost), on_hand: '0', reserved: '0' });
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'product.variant_group_extended', 'product_variant_group', $3, jsonb_build_object('name', $4::text, 'count', $5::integer))`,
          [storeId, auth.userId, anchor.variant_group_id, anchor.variant_group_name, products.length]
        );
        const body = { groupId: anchor.variant_group_id, name: anchor.variant_group_name, count: products.length, products };
        await client.query(
          `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
          [storeId, auth.userId, idempotencyKey, JSON.stringify(body)]
        );
        return { status: 201, body, replayed: false };
      });
      if (outcome.replayed) reply.header('idempotent-replayed', 'true');
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      return conflict(error);
    }
  });

  app.post('/api/stores/:storeId/products/generate-barcodes', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const rawIds = Array.isArray(request.body?.productIds) ? request.body.productIds : [];
    const productIds = Array.from(new Set(rawIds.filter((id) => typeof id === 'string' && UUID_PATTERN.test(id)))).slice(0, 100);
    if (!productIds.length) {
      throw new ApiError(400, 'validation_error', 'Hãy chọn ít nhất 1 sản phẩm chưa có mã vạch.');
    }
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const rows = await client.query(
        `SELECT id, sku, name, barcode FROM products
         WHERE store_id = $1 AND id = ANY($2::uuid[]) AND status = 'active' AND (barcode IS NULL OR barcode = '')
         FOR UPDATE`,
        [storeId, productIds]
      );
      const updated = [];
      for (const row of rows.rows) {
        const barcode = await generateUniqueEan13ForStore(client, storeId);
        const res = await client.query(
          `UPDATE products SET barcode = $3, version = version + 1, updated_at = now()
           WHERE store_id = $1 AND id = $2
           RETURNING id, sku, barcode, name, version`,
          [storeId, row.id, barcode]
        );
        if (res.rowCount) updated.push(res.rows[0]);
      }
      if (updated.length) {
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'product.barcodes_generated', 'store', $1, jsonb_build_object('count', $3::int))`,
          [storeId, auth.userId, updated.length]
        );
      }
      return { count: updated.length, products: updated };
    });
  });

  app.put('/api/stores/:storeId/products/:productId', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, productId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(productId)) throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc sản phẩm không hợp lệ.');
    const expectedVersion = request.body?.version;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new ApiError(400, 'validation_error', 'Phiên bản sản phẩm không hợp lệ. Hãy tải lại danh sách.');
    const product = validateProduct(request.body, { partial: true });
    const image = await prepareProductImage(request.body?.image);
    try {
      return await withStore(pool, auth.userId, storeId, async (client, membership) => {
        requireEditor(membership);
        const canViewCost = hasPermission(membership, 'view_cost_price');
        if (!canViewCost && (product.costVnd !== undefined || product.purchasePack !== undefined)) {
          throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền xem hoặc sửa giá vốn.');
        }
        const current = await client.query('SELECT * FROM products WHERE store_id = $1 AND id = $2 FOR UPDATE', [storeId, productId]);
        if (!current.rowCount || current.rows[0].status === 'archived') throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm đang hoạt động.');
        if (current.rows[0].version !== expectedVersion) throw new ApiError(409, 'version_conflict', 'Sản phẩm đã được thay đổi trên thiết bị khác. Hãy tải lại rồi thử lại.');
        const old = current.rows[0];
        if (old.variant_group_id && product.name !== undefined && product.name !== old.name) {
          throw new ApiError(400, 'variant_name_managed', 'Tên hiển thị của biến thể được tạo từ tên nhóm và thuộc tính. Hãy sửa thuộc tính bên dưới.');
        }
        if (old.variant_group_id && ((product.category !== undefined && product.category !== old.category) || (product.unit !== undefined && product.unit !== old.unit))) {
          throw new ApiError(400, 'variant_group_fields_managed', 'Danh mục và đơn vị hiện được dùng chung trong nhóm, chưa thể sửa riêng cho một SKU.');
        }
        if (!old.variant_group_id && product.variantAttributes !== undefined) {
          throw new ApiError(400, 'variant_group_required', 'Chỉ sản phẩm trong nhóm biến thể mới có thuộc tính nhóm.');
        }
        let nextVariantAttributes = old.variant_attributes || {};
        if (old.variant_group_id && product.variantAttributes !== undefined) {
          const siblings = await client.query(
          `SELECT id, variant_attributes FROM products
             WHERE store_id = $1 AND variant_group_id = $2
             ORDER BY id`,
            [storeId, old.variant_group_id]
          );
          const keySets = new Set(siblings.rows.map((row) => JSON.stringify(Object.keys(row.variant_attributes || {}).sort((a, b) => a.localeCompare(b, 'vi')))));
          if (keySets.size !== 1) throw new ApiError(409, 'variant_group_inconsistent', 'Nhóm biến thể đang có cấu trúc thuộc tính không đồng nhất; không thể sửa thuộc tính an toàn.');
          const expectedKeys = JSON.parse([...keySets][0]);
          const nextKeys = Object.keys(product.variantAttributes).sort((a, b) => a.localeCompare(b, 'vi'));
          if (JSON.stringify(nextKeys) !== JSON.stringify(expectedKeys)) {
            throw new ApiError(400, 'variant_attribute_shape', 'Tên thuộc tính phải giữ nguyên cấu trúc chung của nhóm. Chỉ sửa giá trị như màu hoặc kích cỡ.');
          }
          nextVariantAttributes = product.variantAttributes;
        }
        let requestedPack = product.purchasePack;
        if (requestedPack && !isPackName(requestedPack.name)) {
          const saved = old.purchase_pack;
          const matchesSaved = saved && ['name', 'size', 'unitCostVnd'].every(key => String(saved[key]) === requestedPack[key]);
          if (!matchesSaved || (product.unit !== undefined && product.unit !== old.unit)) throw new ApiError(400, 'purchase_pack_invalid', PACK_NAME_MESSAGE);
          requestedPack = undefined;
        }
        const next = {
          sku: product.sku ?? old.sku,
          barcode: product.barcode !== undefined ? product.barcode : old.barcode,
          extraBarcodes: product.extraBarcodes !== undefined ? product.extraBarcodes : (old.extra_barcodes || []),
          name: product.name ?? old.name,
          category: product.category ?? old.category,
          unit: product.unit ?? old.unit,
          salePriceVnd: product.salePriceVnd ?? Number(old.sale_price_vnd),
          costVnd: product.costVnd ?? Number(old.cost_vnd),
          lowStockThreshold: product.lowStockThreshold ?? Number(old.low_stock_threshold),
          inventoryTracked: product.inventoryTracked ?? old.inventory_tracked,
          batchTracked: product.batchTracked ?? old.batch_tracked,
          warrantyMonths: product.warrantyMonths !== undefined ? product.warrantyMonths : Number(old.warranty_months || 0),
          variantAttributes: nextVariantAttributes,
          purchasePack: requestedPack !== undefined ? requestedPack : (product.unit !== undefined && product.unit !== old.unit ? null : old.purchase_pack),
        };
        if (old.variant_group_id && product.variantAttributes !== undefined) {
          next.name = `${old.variant_group_name} · ${Object.values(nextVariantAttributes).join(' · ')}`;
          if (next.name.length > 240) throw new ApiError(400, 'validation_error', 'Tên hiển thị được ghép từ nhóm và thuộc tính vượt quá 240 ký tự.');
        }
        if (next.batchTracked && !next.inventoryTracked) {
          throw new ApiError(409, 'batch_requires_inventory', 'Cần theo dõi tồn kho khi quản lý theo lô.');
        }
        if (old.batch_tracked && !next.batchTracked) {
          if (allowedWarehouseIds(membership) !== null) {
            throw new ApiError(403, 'warehouse_forbidden', 'Cần quyền kiểm tra toàn bộ kho để tắt theo dõi lô.');
          }
          const lots = await client.query(
            'SELECT 1 FROM product_batches WHERE store_id = $1 AND product_id = $2 AND quantity > 0 LIMIT 1',
            [storeId, productId]
          );
          if (lots.rowCount) throw new ApiError(409, 'batches_in_stock', 'Còn hàng trong lô. Hãy kiểm tra tồn trước khi tắt theo dõi lô.');
        }
        if (old.inventory_tracked && !next.inventoryTracked) {
          if (old.serial_tracked) {
            throw new ApiError(409, 'serial_tracking_requires_inventory', 'Sản phẩm quản lý theo từng mã riêng bắt buộc bật theo dõi tồn kho.');
          }
          const balance = await client.query(
            `SELECT on_hand > 0 AS has_on_hand, reserved > 0 AS has_reserved
             FROM inventory_balances WHERE store_id = $1 AND product_id = $2 ORDER BY warehouse_id FOR UPDATE`,
            [storeId, productId]
          );
          if (!balance.rowCount || balance.rows.some((row) => row.has_on_hand || row.has_reserved)) {
            throw new ApiError(409, 'inventory_tracking_change_requires_zero', 'Hãy điều chỉnh tồn thực tế và số lượng đang giữ về 0 trước khi tắt theo dõi tồn kho.');
          }
          const outstandingPurchaseOrder = await client.query(
            `SELECT 1 FROM purchase_order_lines l
             JOIN purchase_orders po ON po.store_id = l.store_id AND po.id = l.purchase_order_id
             WHERE l.store_id = $1 AND l.product_id = $2
               AND po.status IN ('draft', 'ordered', 'partially_received')
               AND l.quantity_received < l.quantity_ordered
             LIMIT 1`,
            [storeId, productId]
          );
          if (outstandingPurchaseOrder.rowCount) {
            throw new ApiError(409, 'inventory_tracking_change_requires_open_purchase_order', 'Hãy nhận đủ hoặc hủy các đơn đặt hàng còn mở trước khi tắt theo dõi tồn kho.');
          }
        }
        await assertBarcodeAllowed(client, storeId, next.barcode, productId);
        const updated = await client.query(
          `UPDATE products SET sku = $3, sku_normalized = $4, barcode = $5, extra_barcodes = $16::text[], name = $6, category = $7, unit = $8,
               sale_price_vnd = $9, cost_vnd = $10, low_stock_threshold = $11,
               cost_basis_vnd = CASE WHEN cost_vnd = $10 AND unit = $8 THEN cost_basis_vnd END,
               cost_basis_qty = CASE WHEN cost_vnd = $10 AND unit = $8 THEN cost_basis_qty END, inventory_tracked = $12, batch_tracked = $18, warranty_months = $17,
               variant_attributes = $14::jsonb, purchase_pack = $15::jsonb, version = version + 1, updated_at = now()
           WHERE store_id = $1 AND id = $2 AND version = $13
           RETURNING id, sku, barcode, COALESCE(extra_barcodes, '{}'::text[]) AS extra_barcodes, name, category, unit, sale_price_vnd::text AS sale_price_vnd,
                     cost_vnd::text AS cost_vnd, low_stock_threshold::text AS low_stock_threshold,
                     inventory_tracked, serial_tracked, batch_tracked, warranty_months, status, version, purchase_pack, variant_group_id, variant_group_name, variant_attributes, updated_at`,
          [storeId, productId, next.sku, next.sku.toLocaleLowerCase('vi'), next.barcode, next.name, next.category,
            next.unit, next.salePriceVnd, next.costVnd, next.lowStockThreshold, next.inventoryTracked, expectedVersion,
            JSON.stringify(next.variantAttributes), next.purchasePack ? JSON.stringify(next.purchasePack) : null,
            (next.extraBarcodes || []).filter((code) => code !== next.barcode), next.warrantyMonths, Boolean(next.batchTracked)]
        );
        if (next.inventoryTracked && !old.inventory_tracked) {
          await client.query(
            `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand, reserved)
             SELECT $1, w.id, $2, 0, 0
             FROM warehouses w
             WHERE w.store_id = $1 AND w.status = 'active'
             ON CONFLICT (store_id, warehouse_id, product_id) DO NOTHING`,
            [storeId, productId]
          );
        }
        if (next.costVnd !== Number(old.cost_vnd)) {
          await client.query(
            `INSERT INTO product_cost_history (store_id, product_id, unit_cost_vnd, source_type, actor_user_id)
             VALUES ($1, $2, $3, 'manual_adjustment', $4)`,
            [storeId, productId, next.costVnd, auth.userId]
          );
        }
        if (next.salePriceVnd !== Number(old.sale_price_vnd)) {
          await client.query(
            `INSERT INTO product_sale_price_history (store_id, product_id, previous_price_vnd, new_price_vnd, source_type, actor_user_id)
             VALUES ($1, $2, $3, $4, 'manual_adjustment', $5)`,
            [storeId, productId, old.sale_price_vnd, next.salePriceVnd, auth.userId]
          );
        }
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, $3, 'product', $4,
             jsonb_build_object('version', $5::integer, 'oldVariantAttributes', $6::jsonb, 'newVariantAttributes', $7::jsonb))`,
          [storeId, auth.userId, old.variant_group_id && product.variantAttributes !== undefined ? 'product.variant_attributes_updated' : 'product.updated',
            productId, updated.rows[0].version, JSON.stringify(old.variant_attributes || {}), JSON.stringify(next.variantAttributes)]
        );
        Object.assign(updated.rows[0], await writeProductImage(client, storeId, productId, image, auth.userId));
        return { product: maskProductCost(updated.rows[0], canViewCost) };
      });
    } catch (error) {
      return conflict(error);
    }
  });

  app.post('/api/stores/:storeId/products/bulk-archive', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const rawIds = Array.isArray(request.body?.productIds) ? request.body.productIds : [];
    const productIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && UUID_PATTERN.test(id)))];
    if (!productIds.length || productIds.length > 100) {
      throw new ApiError(400, 'validation_error', 'Chọn từ 1 đến 100 sản phẩm để lưu trữ.');
    }
    const result = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const updated = await client.query(
        `UPDATE products SET status = 'archived', version = version + 1, updated_at = now()
         WHERE store_id = $1 AND id = ANY($2::uuid[]) AND status = 'active'
         RETURNING id, sku, name`,
        [storeId, productIds]
      );
      for (const row of updated.rows) {
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id)
           VALUES ($1, $2, 'product.archived', 'product', $3)`,
          [storeId, auth.userId, row.id]
        );
      }
      return { archivedCount: updated.rowCount, products: updated.rows };
    });
    reply.code(200);
    return result;
  });

  app.post('/api/stores/:storeId/products/:productId/archive', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, productId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(productId)) throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc sản phẩm không hợp lệ.');
    const result = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requireEditor(membership);
      const updated = await client.query(
        `UPDATE products SET status = 'archived', version = version + 1, updated_at = now()
         WHERE store_id = $1 AND id = $2 AND status = 'active' RETURNING id, sku, name, status, version`,
        [storeId, productId]
      );
      if (!updated.rowCount) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm đang hoạt động.');
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id)
         VALUES ($1, $2, 'product.archived', 'product', $3)`,
        [storeId, auth.userId, productId]
      );
      return { product: updated.rows[0] };
    });
    reply.code(200);
    return result;
  });
}

module.exports = { registerProductRoutes, validateBulkUpdateRows, validateProduct };
