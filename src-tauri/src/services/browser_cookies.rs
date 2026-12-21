use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use regex::Regex;
use std::path::{Path, PathBuf};

#[cfg(windows)]
fn dpapi_unprotect(encrypted: &[u8]) -> Result<Vec<u8>, String> {
    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }

    let in_blob = DataBlob {
        cb_data: encrypted.len() as u32,
        pb_data: encrypted.as_ptr() as *mut u8,
    };
    let mut out_blob = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pb_data.is_null() {
        return Err("CryptUnprotectData falló al descifrar la clave maestra".to_string());
    }

    let slice = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) };
    let out = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pb_data as *mut std::ffi::c_void);
    }
    Ok(out)
}

#[cfg(not(windows))]
fn dpapi_unprotect(_encrypted: &[u8]) -> Result<Vec<u8>, String> {
    Err("Descifrado DPAPI solo soportado en Windows".to_string())
}

fn get_chromium_master_key(user_data_path: &Path) -> Result<Vec<u8>, String> {
    let local_state_path = user_data_path.join("Local State");
    if !local_state_path.exists() {
        return Err("No se encontró Local State del navegador".to_string());
    }
    let raw = std::fs::read_to_string(&local_state_path)
        .map_err(|e| format!("Error leyendo Local State: {}", e))?;
    let json: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Local State inválido: {}", e))?;
    let encrypted_key_b64 = json
        .get("os_crypt")
        .and_then(|v| v.get("encrypted_key"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "No se encontró os_crypt.encrypted_key".to_string())?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encrypted_key_b64)
        .map_err(|e| format!("Base64 inválido en encrypted_key: {}", e))?;
    if decoded.len() <= 5 || &decoded[..5] != b"DPAPI" {
        return Err("Formato de clave maestra no reconocido".to_string());
    }
    dpapi_unprotect(&decoded[5..])
}

fn decrypt_v10_v11_cookie(master_key: &[u8], enc_val: &[u8]) -> Result<Vec<u8>, String> {
    if enc_val.len() <= 3 + 12 + 16 {
        return Err("Valor cifrado demasiado corto".to_string());
    }
    let cipher = Aes256Gcm::new_from_slice(master_key)
        .map_err(|e| format!("Clave AES inválida: {}", e))?;
    let nonce = Nonce::from_slice(&enc_val[3..15]);
    cipher
        .decrypt(nonce, &enc_val[15..])
        .map_err(|_| "Fallo al descifrar cookie AES-GCM".to_string())
}

fn extract_auth_token_from_decrypted(plain: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(plain);
    let re = Regex::new(r"[a-z0-9]{30}").ok()?;
    if let Some(m) = re.find(&text) {
        return Some(m.as_str().to_string());
    }
    let trimmed = text.trim();
    if trimmed.len() >= 25 && trimmed.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Some(trimmed.to_string());
    }
    None
}

fn chromium_user_data_dir(browser_name: &str) -> Option<PathBuf> {
    let local_app_data = std::env::var_os("LOCALAPPDATA")?;
    let base = PathBuf::from(local_app_data);
    match browser_name {
        "brave" => Some(base.join("BraveSoftware").join("Brave-Browser").join("User Data")),
        "chrome" => Some(base.join("Google").join("Chrome").join("User Data")),
        "edge" => Some(base.join("Microsoft").join("Edge").join("User Data")),
        "webview" | "twikhub" => Some(base.join("com.devlollirot.twikhub").join("EBWebView")),
        _ => None,
    }
}

pub fn extract_chromium_twitch_token(browser_name: &str) -> Result<String, String> {
    let b = browser_name.trim().to_lowercase();
    let user_data = chromium_user_data_dir(&b)
        .filter(|p| p.exists())
        .ok_or_else(|| format!("Navegador {} no encontrado en el sistema.", b))?;

    let master_key = get_chromium_master_key(&user_data)
        .map_err(|e| format!("Error al obtener clave maestra de {}: {}", b, e))?;

    let mut profiles = vec!["Default".to_string()];
    if let Ok(entries) = std::fs::read_dir(&user_data) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("Profile ") && entry.path().is_dir() {
                profiles.push(name);
            }
        }
    }

    let mut saw_v20 = false;
    let unique_ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    for profile in profiles {
        let cookie_path = user_data.join(&profile).join("Network").join("Cookies");
        if !cookie_path.exists() {
            continue;
        }

        let temp_copy = std::env::temp_dir().join(format!("twikhub_{}_{}.sqlite", b, unique_ts));
        if let Err(e) = std::fs::copy(&cookie_path, &temp_copy) {
            if e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(32) {
                return Err(format!(
                    "{} está actualmente abierto y bloquea la base de datos de cookies. Ciérralo por unos segundos para importar tu sesión o usa 'Iniciar sesión con el navegador interno'.",
                    b
                ));
            }
            return Err(format!("Error al acceder a las cookies de {}: {}", b, e));
        }

        let query_res = (|| -> Result<Option<String>, String> {
            let conn = rusqlite::Connection::open_with_flags(
                &temp_copy,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .map_err(|e| format!("Error abriendo SQLite de {}: {}", b, e))?;
            let mut stmt = conn
                .prepare("SELECT encrypted_value FROM cookies WHERE host_key LIKE '%twitch.tv%' AND name = 'auth-token'")
                .map_err(|e| format!("Error consultando cookies de {}: {}", b, e))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| format!("Error leyendo cookies de {}: {}", b, e))?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let enc_val: Vec<u8> = row.get(0).map_err(|e| e.to_string())?;
                if enc_val.starts_with(b"v20") {
                    saw_v20 = true;
                    continue;
                }
                if enc_val.starts_with(b"v10") || enc_val.starts_with(b"v11") {
                    if let Ok(plain) = decrypt_v10_v11_cookie(&master_key, &enc_val) {
                        if let Some(token) = extract_auth_token_from_decrypted(&plain) {
                            return Ok(Some(token));
                        }
                    }
                }
            }
            Ok(None)
        })();

        let _ = std::fs::remove_file(&temp_copy);
        if let Some(token) = query_res? {
            return Ok(token);
        }
    }

    if saw_v20 {
        return Err(format!(
            "{} usa cifrado moderno ligado a la aplicación (v20) para proteger cookies. Usa 'Iniciar sesión con el navegador interno' o Firefox para vincular tu cuenta.",
            b
        ));
    }

    Err(format!(
        "No se encontró una sesión activa de Twitch en {}. Inicia sesión en Twitch primero o usa el navegador interno.",
        b
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;

    #[test]
    fn decrypts_v10_cookie_and_extracts_30_char_token() {
        let key = [7u8; 32];
        let nonce_bytes = [3u8; 12];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let mut payload = vec![0u8; 32]; // 32-byte Chromium v24+ binary prefix
        payload.extend_from_slice(b"abc123def456ghi789jkl012mno345");
        let ct = cipher.encrypt(Nonce::from_slice(&nonce_bytes), payload.as_slice()).unwrap();

        let mut enc_val = b"v10".to_vec();
        enc_val.extend_from_slice(&nonce_bytes);
        enc_val.extend_from_slice(&ct);

        let plain = decrypt_v10_v11_cookie(&key, &enc_val).unwrap();
        let token = extract_auth_token_from_decrypted(&plain).unwrap();
        assert_eq!(token, "abc123def456ghi789jkl012mno345");
    }
}
