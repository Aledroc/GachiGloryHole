use serde::{Deserialize, Serialize};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InviteData {
    pub r: String,
    pub s: String,
    pub p: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SavedRoom {
    pub username: String,
    pub invite: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    pub last_username: String,
    pub last_invite: String,
    pub rooms: Vec<SavedRoom>,
}

pub fn encode_invite(data: &InviteData) -> String {
    let json = serde_json::to_vec(data)
        .expect("Failed to serialize invite");
    let encoded = STANDARD.encode(json);
    format!("GGH2:{encoded}")
}

pub fn decode_invite(invite: &str) -> Result<InviteData, String> {
    if let Some(encoded) = invite.strip_prefix("GGH2:") {
        let decoded = STANDARD
            .decode(encoded)
            .map_err(|e| format!("Invalid invite encoding: {e}"))?;

        let data: InviteData = serde_json::from_slice(&decoded)
            .map_err(|e| format!("Invalid invite data: {e}"))?;

        return Ok(data);
    }

    if let Some(legacy) = invite.strip_prefix("GGH:") {
        let (room, secret) = legacy
            .split_once(':')
            .ok_or("Invalid legacy invite format")?;

        return Ok(InviteData {
            r: room.to_string(),
            s: secret.to_string(),
            p: Vec::new(),
        });
    }

    Err("Unknown invite format".to_string())
}

pub fn save_config(config: &AppConfig) -> Result<(), String> {
    let path = app_data_dir()?.join("config.json");

    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize config: {e}"))?;

    fs::write(path, json)
        .map_err(|e| format!("Failed to save config: {e}"))
}

pub fn load_config() -> Result<AppConfig, String> {
    let path = app_data_dir()?.join("config.json");

    if !path.exists() {
        return Ok(AppConfig::default());
    }

    let json = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read config: {e}"))?;

    serde_json::from_str(&json)
        .map_err(|e| format!("Failed to parse config: {e}"))
}

pub fn app_data_dir() -> Result<PathBuf, String> {
    let dir = dirs::data_local_dir()
            .ok_or("Could not find local data directory")?
            .join("GachiGloryHole-twilight");

    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create local data directory: {e}"))?;

    let easytier_dir = dir.join("bin");
    fs::create_dir_all(&easytier_dir)
        .map_err(|e| format!("Failed to create easytier directory: {e}"))?;

    Ok(dir)
}
