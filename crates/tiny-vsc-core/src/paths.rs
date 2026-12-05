//! Where Tiny VSC keeps its configuration and state on disk.

use std::path::{Path, PathBuf};

/// Configuration and data directories of the app.
#[derive(Debug, Clone)]
pub struct AppPaths {
    /// User configuration (`settings.json`, `keybindings.json`).
    pub config_dir: PathBuf,
    /// Persistent state (window state, local history).
    pub data_dir: PathBuf,
}

/// Folder name of the app's configuration and state.
pub const APP_NAME: &str = "Tiny VSC";

/// Folder names earlier versions of the app used. The first start under [`APP_NAME`] moves them over.
const PREVIOUS_APP_NAMES: &[&str] = &["Thicket"];

impl AppPaths {
    /// Uses the platform's standard locations under [`APP_NAME`], taking over the folder of an earlier name once.
    ///
    /// macOS: `~/Library/Application Support/<APP_NAME>`, Linux: `$XDG_CONFIG_HOME/<APP_NAME>` and
    /// `$XDG_DATA_HOME/<APP_NAME>`, Windows: `%APPDATA%\<APP_NAME>`.
    #[must_use]
    pub fn standard() -> Self {
        let base_config = dirs::config_dir().unwrap_or_else(std::env::temp_dir);
        let base_data = dirs::data_dir().unwrap_or_else(std::env::temp_dir);
        for base in [&base_config, &base_data] {
            adopt_previous(base, APP_NAME, PREVIOUS_APP_NAMES);
        }
        Self::new(base_config.join(APP_NAME).join("User"), base_data.join(APP_NAME).join("State"))
    }

    /// Uses explicit directories, creating them when missing.
    #[must_use]
    pub fn new(config_dir: PathBuf, data_dir: PathBuf) -> Self {
        for dir in [&config_dir, &data_dir] {
            if let Err(err) = std::fs::create_dir_all(dir) {
                // Reads and writes inside the directory report the real error to the caller later.
                tracing::warn!("cannot create {}: {err}", dir.display());
            }
        }
        Self { config_dir, data_dir }
    }
}

/// Moves the configuration folder of an earlier `previous` name to `name` when `name` has none yet, the way
/// [`AppPaths::standard`] does for the app's own folder. The desktop shell uses it for the folder named after its bundle id.
pub fn adopt_previous_config_dir(name: &str, previous: &[&str]) {
    if let Some(base) = dirs::config_dir() {
        adopt_previous(&base, name, previous);
    }
}

/// Renames the first folder of `previous` found under `base` to `app_name`, unless `app_name` already exists.
fn adopt_previous(base: &Path, app_name: &str, previous: &[&str]) {
    let target = base.join(app_name);
    if target.exists() {
        return;
    }
    let Some(source) = previous.iter().map(|name| base.join(name)).find(|path| path.is_dir()) else { return };
    match std::fs::rename(&source, &target) {
        Ok(()) => tracing::info!("moved {} to {}", source.display(), target.display()),
        // The app still starts with an empty folder, and the old one stays for the user to move by hand.
        Err(err) => tracing::warn!("cannot move {} to {}: {err}", source.display(), target.display()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_the_folder_of_an_earlier_name_once() {
        let base = tempfile::tempdir().expect("temp dir");
        std::fs::create_dir_all(base.path().join("Old").join("User")).expect("old folder");
        std::fs::write(base.path().join("Old").join("User").join("settings.json"), "{}").expect("settings");
        adopt_previous(base.path(), "New", &["Old"]);
        assert!(base.path().join("New").join("User").join("settings.json").is_file());
        assert!(!base.path().join("Old").exists());
    }

    #[test]
    fn leaves_both_folders_alone_when_the_new_one_exists() {
        let base = tempfile::tempdir().expect("temp dir");
        std::fs::create_dir_all(base.path().join("Old")).expect("old folder");
        std::fs::create_dir_all(base.path().join("New")).expect("new folder");
        adopt_previous(base.path(), "New", &["Old"]);
        assert!(base.path().join("Old").is_dir());
    }
}
