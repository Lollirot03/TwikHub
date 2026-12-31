use chrono::{DateTime, Local, Utc};
use std::collections::HashMap;

/// Generator of dynamic file names based on customizable templates
pub struct FileNameGenerator;

impl FileNameGenerator {
    /// Sanitizes a string to be a safe file name across Windows, macOS and Linux
    pub fn sanitize_filename(name: &str) -> String {
        let invalid_chars = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
        let clean: String = name
            .chars()
            .map(|c| if invalid_chars.contains(&c) || c.is_control() { '_' } else { c })
            .collect();

        // Limit length (char-safe for UTF-8) and trim trailing dots/spaces first
        let trimmed = clean.trim().trim_end_matches('.');
        let limited: String = trimmed.chars().take(180).collect();
        let mut final_name = limited.trim().trim_end_matches('.').to_string();

        // Avoid reserved Windows device names on the final base stem
        let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"];
        let upper = final_name.to_uppercase();
        let stem = upper.split('.').next().unwrap_or("");
        if reserved.contains(&stem) {
            final_name = format!("_{}", final_name);
        }

        if final_name.is_empty() {
            "archivo".to_string()
        } else {
            final_name
        }
    }

    /// Generates a final file name using a template string and contextual variables
    pub fn generate(
        template: &str,
        vars: &HashMap<&str, String>,
        extension: &str,
    ) -> String {
        let mut result = template.to_string();

        // Strip known template placeholders that were not provided before substituting values (preserves literal `{}` in titles)
        for known in ["channel", "title", "resolution", "type", "date", "year", "month", "day", "time", "hour", "minute", "second"] {
            if !vars.contains_key(known) {
                result = result.replace(&format!("{{{}}}", known), "");
            }
        }
        for (key, val) in vars {
            let token = format!("{{{}}}", key);
            result = result.replace(&token, val);
        }

        let clean_base = Self::sanitize_filename(&result);
        let ext = extension.trim().trim_start_matches('.');
        if ext.is_empty() {
            clean_base
        } else {
            format!("{}.{}", clean_base, ext)
        }
    }

    /// Parses an RFC3339 / ISO-8601 timestamp string into UTC.
    pub fn parse_rfc3339_utc(raw: Option<&str>) -> Option<DateTime<Utc>> {
        let s = raw?.trim();
        if s.is_empty() {
            return None;
        }
        DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.with_timezone(&Utc))
    }

    /// Helper to populate common date and time variables converted to the user's local timezone.
    pub fn create_date_vars(dt: Option<DateTime<Utc>>) -> HashMap<&'static str, String> {
        let mut map = HashMap::new();
        let local_dt: DateTime<Local> = match dt {
            Some(utc) => utc.with_timezone(&Local),
            None => Local::now(),
        };

        map.insert("date", local_dt.format("%Y-%m-%d").to_string());
        map.insert("year", local_dt.format("%Y").to_string());
        map.insert("month", local_dt.format("%m").to_string());
        map.insert("day", local_dt.format("%d").to_string());
        map.insert("time", local_dt.format("%H-%M-%S").to_string());
        map.insert("hour", local_dt.format("%H").to_string());
        map.insert("minute", local_dt.format("%M").to_string());
        map.insert("second", local_dt.format("%S").to_string());

        map
    }

    /// Ensures an output file path does not collide with an existing file on disk.
    /// If `desired` already exists, appends ` (1)`, ` (2)`, etc. before the extension.
    pub fn resolve_unique_path(desired: &std::path::Path) -> std::path::PathBuf {
        if !desired.exists() {
            return desired.to_path_buf();
        }
        let parent = desired.parent().unwrap_or_else(|| std::path::Path::new(""));
        let stem = desired
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("archivo");
        let ext = desired.extension().and_then(|e| e.to_str()).unwrap_or("");
        for idx in 1..=9999 {
            let candidate_name = if ext.is_empty() {
                format!("{} ({})", stem, idx)
            } else {
                format!("{} ({}).{}", stem, idx, ext)
            };
            let candidate = parent.join(candidate_name);
            if !candidate.exists() {
                return candidate;
            }
        }
        desired.to_path_buf()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_filename_template() {
        let mut vars = FileNameGenerator::create_date_vars(None);
        vars.insert("channel", "ibai".to_string());
        vars.insert("title", "Velada del Año IV: Combates".to_string());
        vars.insert("resolution", "1080p60".to_string());
        vars.insert("type", "stream".to_string());

        let template = "[{channel}] {date} - {title} [{resolution}]";
        let filename = FileNameGenerator::generate(template, &vars, "mp4");

        assert!(filename.contains("[ibai]"));
        assert!(filename.contains("1080p60"));
        assert!(!filename.contains(':')); // Colon must be sanitized to _
        assert!(filename.ends_with(".mp4"));
    }

    #[test]
    fn test_create_date_vars_converts_utc_to_local() {
        let utc = FileNameGenerator::parse_rfc3339_utc(Some("2026-12-31T03:17:00Z")).unwrap();
        let vars = FileNameGenerator::create_date_vars(Some(utc));
        let expected_local = utc.with_timezone(&Local);
        assert_eq!(vars.get("date").map(String::as_str), Some(expected_local.format("%Y-%m-%d").to_string().as_str()));
        assert_eq!(vars.get("time").map(String::as_str), Some(expected_local.format("%H-%M-%S").to_string().as_str()));
        assert!(FileNameGenerator::parse_rfc3339_utc(Some("not-a-date")).is_none());
    }

    #[test]
    fn test_sanitize_utf8_multibyte_truncation() {
        let long_title = format!("{}🔥áéíóúñ", "á".repeat(179));
        let sanitized = FileNameGenerator::sanitize_filename(&long_title);
        assert!(sanitized.chars().count() <= 180);
        assert!(!sanitized.is_empty());
        assert_eq!(FileNameGenerator::sanitize_filename("..."), "archivo");
    }

    #[test]
    fn test_resolve_unique_path_avoids_overwrite() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_naming_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.join("stream.mp4");
        assert_eq!(FileNameGenerator::resolve_unique_path(&base), base);
        std::fs::write(&base, b"first").unwrap();
        let second = FileNameGenerator::resolve_unique_path(&base);
        assert_eq!(second, dir.join("stream (1).mp4"));
        std::fs::write(&second, b"second").unwrap();
        let third = FileNameGenerator::resolve_unique_path(&base);
        assert_eq!(third, dir.join("stream (2).mp4"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
