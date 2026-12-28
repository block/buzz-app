//! Plugin permissions the user writes for Buzz's embedded Mesh, as ordinary mesh-llm
//! `[[plugin]]` entries. Buzz names no plugin and writes no grant of its own.

use anyhow::Context;
use mesh_llm_host_runtime::plugin::{load_config, resolve_plugins, PluginHostMode};
use std::{io::Write, path::Path};

/// Settings file, kept next to the sharing preferences in app data.
pub const FILE_NAME: &str = "mesh-plugins.toml";

/// The embedded Mesh's private config, plus the user's entries. Buzz never reads
/// the user's standalone Mesh config.
pub(crate) fn private_config(entries: &str) -> anyhow::Result<tempfile::NamedTempFile> {
    let mut file = tempfile::NamedTempFile::new()?;
    file.write_all(b"[[plugin]]\nname = \"telemetry\"\nenabled = false\n\n[[plugin]]\nname = \"blobstore\"\nenabled = false\n\n")?;
    file.write_all(entries.as_bytes())?;
    Ok(file)
}

/// Mesh's own checks of the grant and the named plugin, run before a node exists
/// so the user can correct the file and start again. Mesh skips a disabled
/// plugin or one with no executable; a granted one must not go unasked.
fn check(entries: &str) -> anyhow::Result<()> {
    let file = private_config(entries)?;
    let config = load_config(Some(file.path()))?;
    let mode = PluginHostMode {
        mesh_visibility: mesh_llm_plugin::MeshVisibility::Private,
    };
    let resolved = resolve_plugins(&config, mode)?;
    for plugin in &config.plugins {
        if plugin.openai_exchange_grant.is_some()
            && !resolved
                .externals
                .iter()
                .any(|spec| spec.name == plugin.name && spec.openai_exchange_grant.is_some())
        {
            anyhow::bail!(
                "plugin `{}` cannot be granted: it is disabled, missing its executable, or built into Mesh",
                plugin.name
            );
        }
    }
    Ok(())
}

/// Returns the user's entries as TOML to append to the private Mesh config, or
/// nothing when there is no file. Only `name` and `openai_exchange_grant` are
/// accepted, so the file can grant an installed plugin and change nothing else.
pub fn read(path: &Path) -> anyhow::Result<String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => {
            return Err(error).with_context(|| format!("Could not read {}", path.display()))
        }
    };
    parse(&text)
        .and_then(|entries| {
            if !entries.is_empty() {
                check(&entries)?;
            }
            Ok(entries)
        })
        .with_context(|| format!("Invalid {}", path.display()))
}

fn parse(text: &str) -> anyhow::Result<String> {
    let table: toml::Table = toml::from_str(text)?;
    if let Some(key) = table.keys().find(|key| *key != "plugin") {
        anyhow::bail!("only [[plugin]] entries are allowed, found `{key}`");
    }
    let Some(entries) = table.get("plugin") else {
        return Ok(String::new());
    };
    let entries = entries
        .as_array()
        .context("`plugin` must be written as [[plugin]]")?;
    for entry in entries {
        let entry = entry
            .as_table()
            .context("`plugin` must be written as [[plugin]]")?;
        if let Some(key) = entry
            .keys()
            .find(|key| !matches!(key.as_str(), "name" | "openai_exchange_grant"))
        {
            anyhow::bail!(
                "a plugin entry takes only `name` and `openai_exchange_grant`, found `{key}`"
            );
        }
        if !entry.contains_key("name") || !entry.contains_key("openai_exchange_grant") {
            anyhow::bail!("each plugin entry needs `name` and `openai_exchange_grant`");
        }
    }
    Ok(toml::to_string(&table)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GRANT: &str = "[[plugin]]\nname = \"buzz-test-absent\"\n[plugin.openai_exchange_grant]\n\
        endpoints = [\"chat_completions\"]\nphases = [\"backend_selected\"]\nadmission = true\n\
        failure_policy = \"required\"\ndeadline_ms = 1000\nmax_body_bytes = 1048576\n\
        max_queue_bytes = 4194304\nmax_in_flight = 8\n";

    #[test]
    fn accepts_grants_and_rejects_anything_that_changes_more() {
        let accepted: toml::Table = toml::from_str(&parse(GRANT).unwrap()).unwrap();
        assert_eq!(accepted, toml::from_str(GRANT).unwrap());

        let entry = "[[plugin]]\nname = \"example\"\n";
        for rejected in [
            "not toml".into(),
            "[owner_control]\nenabled = true".into(),
            "plugin = \"example\"".into(),
            entry.into(),
            format!("{entry}command = \"/bin/sh\"\n[plugin.openai_exchange_grant]"),
            format!("{entry}path = \"/tmp/plugin\"\n[plugin.openai_exchange_grant]"),
            format!("{entry}url = \"https://example.org\"\n[plugin.openai_exchange_grant]"),
            format!("{entry}[plugin.startup]\noptional = true\n[plugin.openai_exchange_grant]"),
        ] {
            assert!(parse(&rejected).is_err(), "{rejected}");
        }
    }

    #[test]
    fn a_bad_file_fails_with_its_path_and_no_file_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        assert_eq!(read(&path).unwrap(), "");
        std::fs::write(&path, "").unwrap();
        assert_eq!(read(&path).unwrap(), "");
        // An installed plugin that is disabled: Mesh alone would skip it silently.
        // No other test sets or depends on the plugin store.
        let store = dir.path().join("store");
        let installed = store.join("buzz-test-disabled");
        std::fs::create_dir_all(&installed).unwrap();
        let record = serde_json::json!({
            "name": "buzz-test-disabled", "source_repository": "example-org/example",
            "installed_version": "1.0.0", "target_triple": "", "downloaded_asset_name": "",
            "install_path": installed, "enabled": false,
        });
        std::fs::write(installed.join("plugin-install.json"), record.to_string()).unwrap();
        std::env::set_var("MESH_LLM_PLUGIN_DIR", &store);
        std::fs::write(
            &path,
            GRANT.replace("buzz-test-absent", "buzz-test-disabled"),
        )
        .unwrap();
        let error = format!("{:#}", read(&path).unwrap_err());
        assert!(error.contains("it is disabled"), "{error}");
        // A built-in resolves, but Mesh drops the grant.
        std::fs::write(&path, GRANT.replace("buzz-test-absent", "mesh-moa")).unwrap();
        let error = format!("{:#}", read(&path).unwrap_err());
        assert!(error.contains("built into Mesh"), "{error}");
        std::env::remove_var("MESH_LLM_PLUGIN_DIR");

        // Mesh refuses both: an incomplete grant, and a plugin that is not installed.
        let incomplete = "[[plugin]]\nname = \"buzz-test-absent\"\n[plugin.openai_exchange_grant]\nadmission = true\n";
        for text in [incomplete, GRANT] {
            std::fs::write(&path, text).unwrap();
            let error = format!("{:#}", read(&path).unwrap_err());
            assert!(error.contains(path.to_str().unwrap()), "{error}");
        }
    }

    #[test]
    fn private_config_carries_the_users_grant_through_meshs_parser() {
        let file = private_config(&parse(GRANT).unwrap()).unwrap();
        let config = load_config(Some(file.path())).unwrap();
        let granted: Vec<_> = config
            .plugins
            .iter()
            .map(|plugin| (plugin.name.as_str(), plugin.openai_exchange_grant.is_some()))
            .collect();
        assert_eq!(
            granted,
            [
                ("telemetry", false),
                ("blobstore", false),
                ("buzz-test-absent", true)
            ]
        );
    }
}
