use crate::types::{DriverError, TagValue, is_safety_tag, now_ms, valid_tag_key};
use crate::wal::sha256_hex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};

pub const MAX_RECIPES_PER_STORE: usize = 128;
pub const MAX_SETPOINTS_PER_RECIPE: usize = 32;
pub const MAX_LOT_RECORDS: usize = 512;

fn valid_id(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value.chars().enumerate().all(|(idx, ch)| {
            ch.is_ascii_alphanumeric() || (idx > 0 && matches!(ch, '.' | '_' | ':' | '-'))
        })
}

fn tag_value_to_i64(val: &TagValue) -> Option<i64> {
    match val {
        TagValue::Int(i) => Some(*i),
        TagValue::Bool(b) => Some(i64::from(*b)),
        _ => None,
    }
}

fn parse_target_value(raw: &Value) -> Result<TagValue, DriverError> {
    if let Some(b) = raw.as_bool() {
        Ok(TagValue::Bool(b))
    } else if let Some(i) = raw.as_i64() {
        Ok(TagValue::Int(i))
    } else if raw.as_u64().is_some() {
        Err(DriverError::invalid_parameter(
            "Setpoint integer value exceeds i64::MAX",
        ))
    } else if let Some(f) = raw.as_f64() {
        if f.is_finite() {
            Ok(TagValue::Float(f))
        } else {
            Err(DriverError::invalid_parameter(
                "Setpoint float value must be finite",
            ))
        }
    } else if let Some(s) = raw.as_str() {
        if s.len() > 256 {
            return Err(DriverError::invalid_parameter(
                "Setpoint string exceeds 256 bytes",
            ));
        }
        Ok(TagValue::String(s.to_string()))
    } else {
        Err(DriverError::invalid_parameter(
            "Unsupported setpoint value type",
        ))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeSetpoint {
    pub driver_id: String,
    pub tag: String,
    pub target_value: TagValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_value: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_value: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionRecipe {
    pub id: String,
    pub name: String,
    pub product_code: String,
    pub version: u64,
    pub setpoints: Vec<RecipeSetpoint>,
    pub checksum_sha256: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LotGenealogyRecord {
    pub lot_id: String,
    pub recipe_id: String,
    pub recipe_version: u64,
    pub recipe_checksum: String,
    pub actor: String,
    pub dry_run_only: bool,
    pub applied_count: usize,
    pub station_readings: Vec<Value>,
    pub status: String,
    pub occurred_at_ms: u64,
}

#[derive(Debug, Default)]
pub struct RecipeRegistry {
    recipes: BTreeMap<String, ProductionRecipe>,
    lots: VecDeque<LotGenealogyRecord>,
}

impl RecipeRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.recipes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.recipes.is_empty()
    }

    pub fn list_recipes(&self) -> Vec<ProductionRecipe> {
        self.recipes.values().cloned().collect()
    }

    pub fn list_recipe_summaries(&self, limit: usize) -> Vec<Value> {
        let capped = limit.clamp(1, MAX_RECIPES_PER_STORE);
        self.recipes
            .values()
            .take(capped)
            .map(|r| {
                json!({
                    "id": r.id,
                    "name": r.name,
                    "productCode": r.product_code,
                    "version": r.version,
                    "setpointCount": r.setpoints.len(),
                    "updatedAtMs": r.updated_at_ms,
                })
            })
            .collect()
    }

    pub fn get_recipe(&self, recipe_id: &str) -> Option<&ProductionRecipe> {
        self.recipes.get(recipe_id.trim())
    }

    pub fn upsert_recipe(&mut self, spec: &Value) -> Result<ProductionRecipe, DriverError> {
        let obj = spec.as_object().ok_or_else(|| {
            DriverError::invalid_parameter("Recipe payload must be a JSON object")
        })?;
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_id(s, 80))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid recipe 'id'"))?;
        if !self.recipes.contains_key(id) && self.recipes.len() >= MAX_RECIPES_PER_STORE {
            return Err(DriverError::invalid_parameter(format!(
                "Store recipe limit reached (max {MAX_RECIPES_PER_STORE})"
            )));
        }

        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 120)
            .ok_or_else(|| DriverError::invalid_parameter("Recipe 'name' must be 1..=120 chars"))?;
        let product_code = obj
            .get("productCode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_id(s, 64))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid recipe 'productCode'"))?;

        let prev_version = self.recipes.get(id).map(|r| r.version).unwrap_or(0);
        let version = match obj.get("version") {
            None | Some(Value::Null) => prev_version.saturating_add(1),
            Some(v) => v
                .as_u64()
                .filter(|&ver| ver >= 1 && ver > prev_version)
                .ok_or_else(|| {
                    DriverError::invalid_parameter(
                        "Recipe 'version' must strictly exceed previous version",
                    )
                })?,
        };

        let raw_setpoints = obj
            .get("setpoints")
            .and_then(Value::as_array)
            .ok_or_else(|| DriverError::invalid_parameter("Recipe 'setpoints' must be an array"))?;
        if raw_setpoints.is_empty() || raw_setpoints.len() > MAX_SETPOINTS_PER_RECIPE {
            return Err(DriverError::invalid_parameter(format!(
                "Recipe 'setpoints' must have 1..={MAX_SETPOINTS_PER_RECIPE} items"
            )));
        }

        let mut setpoints = Vec::with_capacity(raw_setpoints.len());
        for (idx, item) in raw_setpoints.iter().enumerate() {
            let sp = Self::parse_setpoint(item, idx)?;
            setpoints.push(sp);
        }

        let canonical = json!({
            "id": id,
            "productCode": product_code,
            "version": version,
            "setpoints": &setpoints,
        })
        .to_string();
        let checksum_sha256 = sha256_hex(canonical.as_bytes());
        let recipe = ProductionRecipe {
            id: id.to_string(),
            name: name.to_string(),
            product_code: product_code.to_string(),
            version,
            setpoints,
            checksum_sha256,
            updated_at_ms: now_ms(),
        };
        self.recipes.insert(recipe.id.clone(), recipe.clone());
        Ok(recipe)
    }

    fn parse_setpoint(item: &Value, idx: usize) -> Result<RecipeSetpoint, DriverError> {
        let obj = item.as_object().ok_or_else(|| {
            DriverError::invalid_parameter(format!("setpoints[{idx}] must be a JSON object"))
        })?;
        let driver_id = obj
            .get("driverId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_id(s, 80))
            .ok_or_else(|| {
                DriverError::invalid_parameter(format!("Invalid driverId in setpoints[{idx}]"))
            })?;
        let tag = obj
            .get("tag")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_tag_key(s))
            .ok_or_else(|| {
                DriverError::invalid_parameter(format!("Invalid tag in setpoints[{idx}]"))
            })?;
        if is_safety_tag(tag) {
            return Err(DriverError::interlock_open(format!(
                "Recipes are prohibited from mutating safety tag '{tag}'"
            )));
        }
        let target_val = obj
            .get("targetValue")
            .ok_or_else(|| {
                DriverError::invalid_parameter(format!("Missing targetValue in setpoints[{idx}]"))
            })
            .and_then(parse_target_value)?;

        let min_value = match obj.get("minValue") {
            None | Some(Value::Null) => None,
            Some(v) => Some(v.as_i64().ok_or_else(|| {
                DriverError::invalid_parameter(format!("minValue in setpoints[{idx}] must be i64"))
            })?),
        };
        let max_value = match obj.get("maxValue") {
            None | Some(Value::Null) => None,
            Some(v) => Some(v.as_i64().ok_or_else(|| {
                DriverError::invalid_parameter(format!("maxValue in setpoints[{idx}] must be i64"))
            })?),
        };
        if let (Some(lo), Some(hi)) = (min_value, max_value)
            && lo > hi
        {
            return Err(DriverError::invalid_parameter(format!(
                "minValue > maxValue in setpoints[{idx}]"
            )));
        }
        if let Some(num) = tag_value_to_i64(&target_val) {
            if let Some(lo) = min_value
                && num < lo
            {
                return Err(DriverError::invalid_parameter(format!(
                    "targetValue below minValue in setpoints[{idx}]"
                )));
            }
            if let Some(hi) = max_value
                && num > hi
            {
                return Err(DriverError::invalid_parameter(format!(
                    "targetValue above maxValue in setpoints[{idx}]"
                )));
            }
        } else if let TagValue::Float(f) = target_val {
            if let Some(lo) = min_value
                && f < (lo as f64)
            {
                return Err(DriverError::invalid_parameter(format!(
                    "targetValue below minValue in setpoints[{idx}]"
                )));
            }
            if let Some(hi) = max_value
                && f > (hi as f64)
            {
                return Err(DriverError::invalid_parameter(format!(
                    "targetValue above maxValue in setpoints[{idx}]"
                )));
            }
        }
        let unit = obj
            .get("unit")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 24)
            .map(str::to_string);

        Ok(RecipeSetpoint {
            driver_id: driver_id.to_string(),
            tag: tag.to_string(),
            target_value: target_val,
            min_value,
            max_value,
            unit,
        })
    }

    pub fn validate_lot_id(lot_id: &str) -> Result<&str, DriverError> {
        let trimmed = lot_id.trim();
        if !valid_id(trimmed, 80) {
            return Err(DriverError::invalid_parameter("Invalid batch/lot 'lotId'"));
        }
        Ok(trimmed)
    }

    pub fn validate_actor(actor: &str) -> Result<&str, DriverError> {
        let trimmed = actor.trim();
        if trimmed.is_empty() || trimmed.len() > 80 {
            return Err(DriverError::invalid_parameter(
                "Recipe execution actor must be 1..=80 characters",
            ));
        }
        Ok(trimmed)
    }

    pub fn record_lot(&mut self, record: LotGenealogyRecord) {
        while self.lots.len() >= MAX_LOT_RECORDS {
            self.lots.pop_front();
        }
        self.lots.push_back(record);
    }

    pub fn list_lots(&self, limit: usize) -> Vec<LotGenealogyRecord> {
        let capped = limit.clamp(1, 200);
        self.lots.iter().rev().take(capped).cloned().collect()
    }

    pub fn delete_recipe(&mut self, recipe_id: &str) -> Result<bool, DriverError> {
        let clean = recipe_id.trim();
        if !valid_id(clean, 80) {
            return Err(DriverError::invalid_parameter("Invalid recipe 'id'"));
        }
        Ok(self.recipes.remove(clean).is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recipe_validates_bounds_forbids_safety_tags_and_increments_version() {
        let mut reg = RecipeRegistry::new();
        let saved = reg
            .upsert_recipe(&json!({
                "id": "rcp-paint-ev",
                "name": "Sơn tĩnh điện VF",
                "productCode": "EV-BODY-V1",
                "setpoints": [
                    { "driverId": "sim-warehouse-01", "tag": "temp_c", "targetValue": 185, "minValue": 170, "maxValue": 200, "unit": "C" }
                ]
            }))
            .unwrap();
        assert_eq!(saved.version, 1);
        assert_eq!(saved.checksum_sha256.len(), 64);

        let v2 = reg
            .upsert_recipe(&json!({
                "id": "rcp-paint-ev",
                "name": "Sơn tĩnh điện VF v2",
                "productCode": "EV-BODY-V1",
                "setpoints": [
                    { "driverId": "sim-warehouse-01", "tag": "temp_c", "targetValue": 190, "minValue": 170, "maxValue": 200, "unit": "C" }
                ]
            }))
            .unwrap();
        assert_eq!(v2.version, 2);
        assert_ne!(v2.checksum_sha256, saved.checksum_sha256);

        assert!(
            reg.upsert_recipe(&json!({
                "id": "rcp-bad-safety",
                "name": "Bad",
                "productCode": "P1",
                "setpoints": [
                    { "driverId": "sim-warehouse-01", "tag": "safety.estop_active", "targetValue": false }
                ]
            }))
            .is_err()
        );
        assert!(
            reg.upsert_recipe(&json!({
                "id": "rcp-bad-bounds",
                "name": "Out of Bounds",
                "productCode": "P1",
                "setpoints": [
                    { "driverId": "sim-warehouse-01", "tag": "temp_c", "targetValue": 250, "minValue": 170, "maxValue": 200 }
                ]
            }))
            .is_err()
        );
        assert!(
            reg.upsert_recipe(&json!({
                "id": "rcp-bad-float-bounds",
                "name": "Float Out of Bounds",
                "productCode": "P1",
                "setpoints": [
                    { "driverId": "sim-warehouse-01", "tag": "temp_c", "targetValue": 200.5, "minValue": 170, "maxValue": 200 }
                ]
            }))
            .is_err()
        );
    }
}
