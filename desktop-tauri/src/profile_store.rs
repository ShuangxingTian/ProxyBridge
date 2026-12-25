use crate::models::{AppSettings, ProfileSnapshot};
use std::fs;
use std::path::PathBuf;

pub struct ProfileStore {
    root: PathBuf,
    profiles_dir: PathBuf,
}

impl ProfileStore {
    pub fn open() -> Self {
        let base = dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ProxyBridge");
        let profiles_dir = base.join("profiles");
        let _ = fs::create_dir_all(&profiles_dir);
        let store = Self {
            root: base,
            profiles_dir,
        };
        if store.list_profiles().is_empty() {
            let _ = store.save_profile(&ProfileSnapshot::empty("Default"));
        }
        store
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn sanitize_name(name: &str) -> String {
        name.chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                _ => c,
            })
            .collect::<String>()
            .trim()
            .to_string()
    }

    fn profile_path(&self, name: &str) -> PathBuf {
        self.profiles_dir
            .join(format!("{}.json", Self::sanitize_name(name)))
    }

    pub fn load_settings(&self) -> AppSettings {
        let Ok(raw) = fs::read_to_string(self.settings_path()) else {
            return AppSettings::default();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        fs::write(self.settings_path(), json).map_err(|e| e.to_string())
    }

    pub fn list_profiles(&self) -> Vec<String> {
        let mut names = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.profiles_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(raw) = fs::read_to_string(&path) {
                        if let Ok(p) = serde_json::from_str::<ProfileSnapshot>(&raw) {
                            names.push(p.name);
                            continue;
                        }
                    }
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        names.push(stem.to_string());
                    }
                }
            }
        }
        names.sort();
        names
    }

    pub fn load_profile(&self, name: &str) -> ProfileSnapshot {
        let path = self.profile_path(name);
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(mut snap) = serde_json::from_str::<ProfileSnapshot>(&raw) {
                snap.name = name.to_string();
                return snap;
            }
        }
        ProfileSnapshot::empty(name)
    }

    pub fn save_profile(&self, snap: &ProfileSnapshot) -> Result<(), String> {
        let json = serde_json::to_string_pretty(snap).map_err(|e| e.to_string())?;
        fs::write(self.profile_path(&snap.name), json).map_err(|e| e.to_string())
    }

    pub fn create_profile(&self, raw_name: &str, duplicate_from: Option<&str>) -> Option<ProfileSnapshot> {
        let name = raw_name.trim();
        if name.is_empty() || self.list_profiles().iter().any(|n| n == name) {
            return None;
        }
        let mut snap = match duplicate_from {
            Some(src) if !src.trim().is_empty() => self.load_profile(src),
            _ => ProfileSnapshot::empty(name),
        };
        snap.name = name.to_string();
        self.save_profile(&snap).ok()?;
        Some(snap)
    }

    pub fn rename_profile(&self, old_name: &str, new_raw: &str) -> Option<Vec<String>> {
        let new_name = new_raw.trim();
        if new_name.is_empty() || old_name == new_name {
            return None;
        }
        let list = self.list_profiles();
        if !list.iter().any(|n| n == old_name) || list.iter().any(|n| n == new_name) {
            return None;
        }
        let mut snap = self.load_profile(old_name);
        snap.name = new_name.to_string();
        self.save_profile(&snap).ok()?;
        let _ = fs::remove_file(self.profile_path(old_name));
        Some(self.list_profiles())
    }

    pub fn delete_profile(&self, name: &str) -> Option<Vec<String>> {
        let list = self.list_profiles();
        if list.len() <= 1 || !list.iter().any(|n| n == name) {
            return None;
        }
        let _ = fs::remove_file(self.profile_path(name));
        Some(self.list_profiles())
    }

    pub fn import_profile_json(&self, json_str: &str) -> Option<ProfileSnapshot> {
        let mut snap: ProfileSnapshot = serde_json::from_str(json_str).ok()?;
        let base = if snap.name.trim().is_empty() {
            "Imported".to_string()
        } else {
            snap.name.trim().to_string()
        };
        let existing = self.list_profiles();
        let mut candidate = base.clone();
        let mut idx = 2;
        while existing.iter().any(|n| n == &candidate) {
            candidate = format!("{} ({})", base, idx);
            idx += 1;
        }
        snap.name = candidate;
        self.save_profile(&snap).ok()?;
        Some(snap)
    }
}
