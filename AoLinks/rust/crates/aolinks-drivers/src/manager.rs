use crate::types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
use std::collections::BTreeMap;

pub struct DriverManager {
    drivers: BTreeMap<String, Box<dyn DeviceDriver>>,
}

impl Default for DriverManager {
    fn default() -> Self {
        Self::new()
    }
}

impl DriverManager {
    pub fn new() -> Self {
        Self {
            drivers: BTreeMap::new(),
        }
    }

    pub fn register(&mut self, driver: Box<dyn DeviceDriver>) {
        self.drivers.insert(driver.id().to_string(), driver);
    }

    pub fn get_status(&self, driver_id: &str) -> Option<DriverStatus> {
        self.drivers.get(driver_id).map(|d| d.status())
    }

    pub fn has_emergency_stop(&self) -> bool {
        self.drivers
            .values()
            .any(|d| d.status() == DriverStatus::EmergencyStopped)
    }

    pub fn list_drivers(&self) -> Vec<(String, String, DriverStatus, serde_json::Value)> {
        self.drivers
            .values()
            .map(|d| (d.id().to_string(), d.protocol().to_string(), d.status(), d.snapshot_tags()))
            .collect()
    }

    pub fn read_tag(&self, driver_id: &str, tag: &str) -> Result<TagValue, DriverError> {
        let driver = self
            .drivers
            .get(driver_id)
            .ok_or_else(|| DriverError::new("driver_not_found", format!("Driver '{driver_id}' not found")))?;
        driver.read_tag(tag)
    }

    pub fn write_tag(
        &mut self,
        driver_id: &str,
        tag: &str,
        value: &TagValue,
    ) -> Result<(), DriverError> {
        let driver = self
            .drivers
            .get_mut(driver_id)
            .ok_or_else(|| DriverError::new("driver_not_found", format!("Driver '{driver_id}' not found")))?;
        driver.write_tag(tag, value)
    }

    pub fn execute_command(
        &mut self,
        driver_id: &str,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        let driver = self
            .drivers
            .get_mut(driver_id)
            .ok_or_else(|| DriverError::new("driver_not_found", format!("Driver '{driver_id}' not found")))?;
        driver.execute_command(command, params)
    }

    pub fn poll_all_events(&mut self) -> Vec<DeviceEvent> {
        let mut all_events = Vec::new();
        for driver in self.drivers.values_mut() {
            all_events.extend(driver.poll_events());
        }
        all_events
    }
}
