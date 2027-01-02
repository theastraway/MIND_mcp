use schemars::JsonSchema;
use serde::Deserialize;
use std::env;
use zed::settings::ContextServerSettings;
use zed_extension_api::{
    self as zed, serde_json, Command, ContextServerConfiguration, ContextServerId, Project, Result,
};

const PACKAGE_NAME: &str = "@astramindapp/mcp-server";
const SERVER_PATH: &str = "node_modules/@astramindapp/mcp-server/dist/cli.js";
const KEY_PLACEHOLDER: &str = "YOUR_MIND_API_KEY";

#[derive(Debug, Default, Deserialize, JsonSchema)]
struct MindSettings {
    /// MIND API key (starts with `mind_`). Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
    #[serde(default)]
    mind_api_key: Option<String>,
    /// Optional MIND API base URL. Leave unset to use the default MIND cloud.
    #[serde(default)]
    mind_base_url: Option<String>,
}

struct MindExtension {
    installed: bool,
}

impl MindExtension {
    fn ensure_server_installed(&mut self) -> Result<()> {
        if self.installed {
            return Ok(());
        }
        let latest = zed::npm_package_latest_version(PACKAGE_NAME)?;
        let current = zed::npm_package_installed_version(PACKAGE_NAME)?;
        if current.as_deref() != Some(latest.as_str()) {
            zed::npm_install_package(PACKAGE_NAME, &latest)?;
        }
        self.installed = true;
        Ok(())
    }
}

impl zed::Extension for MindExtension {
    fn new() -> Self {
        Self { installed: false }
    }

    fn context_server_command(
        &mut self,
        context_server_id: &ContextServerId,
        project: &Project,
    ) -> Result<Command> {
        self.ensure_server_installed()?;

        let settings = ContextServerSettings::for_project(context_server_id.as_ref(), project)?;
        let settings: MindSettings = match settings.settings {
            Some(value) => serde_json::from_value(value).map_err(|e| e.to_string())?,
            None => MindSettings::default(),
        };

        let api_key = settings
            .mind_api_key
            .filter(|key| !key.trim().is_empty() && key != KEY_PLACEHOLDER)
            .ok_or_else(|| {
                "Set context_servers.mind.settings.mind_api_key in your Zed settings. \
                 Create a key at https://m-i-n-d.ai → Settings → Developer → API Keys."
                    .to_string()
            })?;

        let mut env_vars = vec![("MIND_API_KEY".to_string(), api_key)];
        if let Some(base_url) = settings.mind_base_url.filter(|u| !u.trim().is_empty()) {
            env_vars.push(("MIND_BASE_URL".to_string(), base_url));
        }

        let server_path = env::current_dir()
            .map_err(|e| e.to_string())?
            .join(SERVER_PATH)
            .to_string_lossy()
            .to_string();

        Ok(Command {
            command: zed::node_binary_path()?,
            args: vec![server_path],
            env: env_vars,
        })
    }

    fn context_server_configuration(
        &mut self,
        _context_server_id: &ContextServerId,
        _project: &Project,
    ) -> Result<Option<ContextServerConfiguration>> {
        let settings_schema = serde_json::to_string(&schemars::schema_for!(MindSettings))
            .map_err(|e| e.to_string())?;

        Ok(Some(ContextServerConfiguration {
            installation_instructions: include_str!(
                "../configuration/installation_instructions.md"
            )
            .to_string(),
            default_settings: include_str!("../configuration/default_settings.jsonc").to_string(),
            settings_schema,
        }))
    }
}

zed::register_extension!(MindExtension);
