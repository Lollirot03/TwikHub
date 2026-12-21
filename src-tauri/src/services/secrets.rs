use crate::services::StorageManager;

const SERVICE_NAME: &str = "TwikHub";
const TWITCH_TOKEN_USER: &str = "twitch_auth_token";
const GEMINI_KEY_USER: &str = "gemini_api_key";
const GROQ_KEY_USER: &str = "groq_api_key";

pub fn get_named_secret(account: &str) -> Option<String> {
    #[cfg(windows)]
    {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account) {
            if let Ok(secret) = entry.get_password() {
                let trimmed = secret.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
    }
    None
}

pub fn set_named_secret(account: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        delete_named_secret(account);
        return Ok(());
    }
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new(SERVICE_NAME, account)
            .map_err(|e| format!("No se pudo inicializar el almacén de credenciales: {}", e))?;
        entry
            .set_password(trimmed)
            .map_err(|e| format!("No se pudo guardar la clave en Windows Credential Manager: {}", e))?;
    }
    Ok(())
}

pub fn delete_named_secret(account: &str) {
    #[cfg(windows)]
    {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account) {
            let _ = entry.delete_credential();
        }
    }
}

pub fn get_ai_api_keys() -> (Option<String>, Option<String>) {
    (get_named_secret(GEMINI_KEY_USER), get_named_secret(GROQ_KEY_USER))
}

pub fn set_ai_api_key(provider: &str, value: &str) -> Result<(), String> {
    let account = match provider.trim().to_lowercase().as_str() {
        "gemini" => GEMINI_KEY_USER,
        "groq" => GROQ_KEY_USER,
        _ => return Err("Proveedor de API no soportado".to_string()),
    };
    set_named_secret(account, value)
}

/// Retrieves the Twitch OAuth token from the Windows Credential Manager.
pub fn get_twitch_token() -> Option<String> {
    #[cfg(windows)]
    {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, TWITCH_TOKEN_USER) {
            if let Ok(secret) = entry.get_password() {
                let trimmed = secret.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
    }
    None
}

/// Stores the Twitch OAuth token securely in the Windows Credential Manager.
pub fn set_twitch_token(token: &str) -> Result<(), String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Token vacío".to_string());
    }
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new(SERVICE_NAME, TWITCH_TOKEN_USER)
            .map_err(|e| format!("No se pudo inicializar el almacén de credenciales: {}", e))?;
        entry
            .set_password(trimmed)
            .map_err(|e| format!("No se pudo guardar el token en Windows Credential Manager: {}", e))?;
    }
    Ok(())
}

/// Removes the Twitch OAuth token from the Windows Credential Manager.
pub fn delete_twitch_token() {
    #[cfg(windows)]
    {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, TWITCH_TOKEN_USER) {
            let _ = entry.delete_credential();
        }
    }
}

/// Resolves the active Twitch token from the OS credential store.
/// If a legacy plaintext `twitch_token` exists in `config.json`, migrates it to the
/// Windows Credential Manager and scrubs it from `config.json`.
pub fn resolve_and_migrate_twitch_token(storage: &StorageManager) -> Option<String> {
    let cfg = storage.load_config();
    if let Some(legacy) = cfg.twitch_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if set_twitch_token(legacy).is_ok() {
            let legacy_owned = legacy.to_string();
            let _ = storage.update_config(|c| {
                c.twitch_token = None;
            });
            return Some(legacy_owned);
        }
    }
    get_twitch_token()
}
