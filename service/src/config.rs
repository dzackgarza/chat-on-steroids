use anyhow::{Context, Result, bail, ensure};
use cap_fs_ext::DirExt;
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, ReadDir},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{self, ErrorKind},
    path::{Component, Path, PathBuf},
};

const FILE_AND_DESKTOP: [&str; 13] = [
    "browse",
    "search",
    "read",
    "metadata",
    "create",
    "edit",
    "move",
    "deleteFile",
    "command",
    "screen",
    "control",
    "clipboardRead",
    "clipboardWrite",
];

const OUTSIDE: &str = "The path is outside the approved folders.";
const UNAVAILABLE: &str = "The approved folder is unavailable.";

pub(crate) fn capabilities() -> impl Iterator<Item = &'static str> {
    FILE_AND_DESKTOP.into_iter().chain(["agents"])
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct MultiAgent {
    enabled: bool,
    #[serde(flatten)]
    settings: Map<String, Value>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Root {
    name: String,
    path: PathBuf,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(crate) struct Tunnel {
    pub(crate) kind: String,
    pub(crate) tunnel_id: String,
    pub(crate) desktop_tunnel_id: String,
    pub(crate) connector_name: String,
    pub(crate) binary_path: String,
}

impl Default for Tunnel {
    fn default() -> Self {
        Self {
            kind: "openai".into(),
            tunnel_id: String::new(),
            desktop_tunnel_id: String::new(),
            connector_name: String::new(),
            binary_path: String::new(),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(crate) struct SessionSettings {
    record: bool,
    pub(crate) retain_days: u16,
    pub(crate) advisory_tokens: u32,
    pub(crate) limit_tokens: u32,
}

impl Default for SessionSettings {
    fn default() -> Self {
        Self {
            record: true,
            retain_days: 30,
            advisory_tokens: 400000,
            limit_tokens: 533333,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct UiSettings {
    minimize_to_tray: bool,
    auto_connect: bool,
    privacy_screenshots: bool,
    theme: String,
}

impl Default for UiSettings {
    fn default() -> Self {
        Self {
            minimize_to_tray: true,
            auto_connect: false,
            privacy_screenshots: false,
            theme: "dark".into(),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Config {
    roots: Vec<Root>,
    capabilities: BTreeMap<String, bool>,
    read_only: bool,
    #[serde(default)]
    pub(crate) tunnel: Tunnel,
    #[serde(default)]
    pub(crate) sessions: SessionSettings,
    #[serde(default)]
    multi_agent: MultiAgent,
    #[serde(default)]
    ui: UiSettings,
    #[serde(default)]
    auto_continue: bool,
    #[serde(default)]
    pub(crate) require_pre_provisioned_workstreams: bool,
    #[serde(skip)]
    pub(crate) isolated: Option<PathBuf>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

pub(crate) struct Target {
    pub(crate) path: PathBuf,
    directory: Dir,
    relative: PathBuf,
}

impl Target {
    pub(crate) fn metadata(&self) -> io::Result<Metadata> {
        self.directory.metadata(&self.relative)
    }

    pub(crate) fn entry_metadata(&self, name: &str) -> io::Result<Metadata> {
        self.directory.symlink_metadata(self.relative.join(name))
    }

    pub(crate) fn open(&self) -> io::Result<File> {
        self.directory.open(&self.relative)
    }

    pub(crate) fn read_dir(&self) -> io::Result<ReadDir> {
        self.directory.read_dir(&self.relative)
    }
}

fn open_folder(path: &Path) -> Result<Dir> {
    let anchor = path.ancestors().last().context("invalid approved root")?;
    let start = Dir::open_ambient_dir(anchor, ambient_authority())?;
    Ok(path
        .strip_prefix(anchor)?
        .components()
        .try_fold(start, |folder, name| folder.open_dir_nofollow(name))?)
}

fn valid_name(name: &str) -> bool {
    let valid = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    name != "skills"
        && name.len() <= 32
        && name.bytes().next().is_some_and(valid)
        && name.bytes().all(|c| valid(c) || b"._-".contains(&c))
}

impl Config {
    pub(crate) fn recording(&self) -> bool {
        self.sessions.record
    }

    pub(crate) fn privacy_screenshots(&self) -> bool {
        self.ui.privacy_screenshots
    }

    pub(crate) fn load(profile: &Path) -> Result<Self> {
        let file = profile.join("config.json");
        let mut config: Self = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).context("invalid config.json")?,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let mut new = Self {
                    roots: Vec::new(),
                    capabilities: FILE_AND_DESKTOP
                        .iter()
                        .map(|&cap| (cap.to_owned(), true))
                        .collect(),
                    read_only: false,
                    tunnel: Tunnel {
                        kind: "cloudflared".into(),
                        ..Tunnel::default()
                    },
                    sessions: SessionSettings::default(),
                    multi_agent: MultiAgent {
                        enabled: true,
                        ..Default::default()
                    },
                    ui: UiSettings::default(),
                    auto_continue: false,
                    require_pre_provisioned_workstreams: false,
                    isolated: None,
                    other: Map::new(),
                };
                let path = env::var_os("COS_ROOT")
                    .map(PathBuf::from)
                    .or_else(dirs::home_dir)
                    .context("no default workspace directory")?;
                new.add_root("home", &path)?;
                new.persist(profile)?;
                new
            }
            Err(error) => return Err(error.into()),
        };
        for name in FILE_AND_DESKTOP {
            config
                .capabilities
                .entry(name.to_owned())
                .or_insert(matches!(name, "browse" | "search" | "read" | "metadata"));
        }
        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> Result<()> {
        ensure!(self.roots.len() <= 32, "too many approved roots");
        for (i, root) in self.roots.iter().enumerate() {
            ensure!(
                valid_name(&root.name) && root.path.is_absolute() && root.path.parent().is_some(),
                "invalid approved root"
            );
            ensure!(
                !self.roots[..i].iter().any(|other| other.name == root.name),
                "duplicate root name"
            );
        }
        ensure!(
            self.capabilities
                .keys()
                .all(|cap| FILE_AND_DESKTOP.contains(&cap.as_str())),
            "unknown capability"
        );
        ensure!(
            matches!(
                self.tunnel.kind.as_str(),
                "openai" | "cloudflared" | "manual"
            ),
            "invalid tunnel kind"
        );
        for id in [&self.tunnel.tunnel_id, &self.tunnel.desktop_tunnel_id] {
            ensure!(
                id.is_empty()
                    || id
                        .strip_prefix("tunnel_")
                        .is_some_and(|s| s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit())),
                "invalid tunnel id"
            );
        }
        ensure!(
            self.tunnel.binary_path.len() <= 4096 && self.tunnel.connector_name.len() <= 64,
            "invalid tunnel settings"
        );
        ensure!(
            matches!(self.ui.theme.as_str(), "light" | "dark"),
            "invalid theme"
        );
        ensure!(
            self.sessions.retain_days <= 3650
                && (10000..=4000000).contains(&self.sessions.advisory_tokens)
                && (10000..=4000000).contains(&self.sessions.limit_tokens),
            "invalid session settings"
        );
        Ok(())
    }

    pub(crate) fn persist(&self, profile: &Path) -> Result<()> {
        self.validate()?;
        crate::write_private(
            &profile.join("config.json"),
            &serde_json::to_vec_pretty(self)?,
        )
    }

    pub(crate) fn view(&self) -> Value {
        json!({"roots":self.roots,"capabilities":self.capabilities,"readOnly":self.read_only,
            "tunnel":self.tunnel,"sessions":self.sessions,"multiAgent":self.multi_agent,"ui":self.ui,"autoContinue":self.auto_continue})
    }

    pub(crate) fn patch(
        &mut self,
        base: &Map<String, Value>,
        patch: &Map<String, Value>,
    ) -> Result<()> {
        let mut config = serde_json::to_value(&*self)?;
        for (key, value) in patch {
            if base.get(key) == Some(value) {
                continue;
            }
            ensure!(
                matches!(
                    key.as_str(),
                    "capabilities"
                        | "readOnly"
                        | "tunnel"
                        | "sessions"
                        | "multiAgent"
                        | "ui"
                        | "autoContinue"
                ),
                "unknown or non-editable setting"
            );
            if let Some(fields) = value.as_object() {
                let target = config[key]
                    .as_object_mut()
                    .context("expected scalar setting")?;
                for (field, wanted) in fields {
                    if base.get(key).and_then(|b| b.get(field)) != Some(wanted) {
                        ensure!(target.contains_key(field), "unknown setting field");
                        target.insert(field.clone(), wanted.clone());
                    }
                }
            } else {
                config[key] = value.clone();
            }
        }
        let new: Self = serde_json::from_value(config)?;
        new.validate()?;
        *self = new;
        Ok(())
    }

    pub(crate) fn allows(&self, capability: &str) -> bool {
        if capability == "agents" {
            return self.multi_agent.enabled;
        }
        self.capabilities.get(capability).copied().unwrap_or(false)
            && (cfg!(windows)
                || !matches!(
                    capability,
                    "screen" | "control" | "clipboardRead" | "clipboardWrite"
                ))
            && !(self.read_only
                && matches!(
                    capability,
                    "create"
                        | "edit"
                        | "move"
                        | "deleteFile"
                        | "command"
                        | "control"
                        | "clipboardWrite"
                ))
    }

    pub(crate) fn roots(&self) -> Vec<String> {
        self.roots
            .iter()
            .map(|root| format!("/{}", root.name))
            .collect()
    }

    pub(crate) fn confined(&self, directory: PathBuf, folders: Vec<(String, PathBuf)>) -> Self {
        Self {
            roots: folders
                .into_iter()
                .map(|(name, path)| Root { name, path })
                .collect(),
            isolated: Some(directory),
            ..self.clone()
        }
    }

    pub(crate) fn locate(&self, path: &str, base: Option<&Path>) -> Result<PathBuf> {
        ensure!(
            !path.is_empty() && path.len() <= 4096 && !path.chars().any(|c| c.is_control()),
            "invalid path"
        );
        let input = Path::new(path);
        ensure!(
            !input.components().any(|c| c == Component::ParentDir),
            "path traversal refused"
        );
        let mut parts = input.components();
        let named = (parts.next() == Some(Component::RootDir))
            .then(|| parts.next())
            .flatten()
            .and_then(|name| {
                self.roots
                    .iter()
                    .find(|root| root.name.as_str() == name.as_os_str())
            });
        let native = if self.roots.iter().any(|root| input.starts_with(&root.path)) {
            input.to_owned()
        } else if let Some(root) = named {
            root.path.join(parts.as_path())
        } else if input.is_absolute() {
            input.to_owned()
        } else {
            ensure!(
                !input.has_root()
                    && !matches!(input.components().next(), Some(Component::Prefix(_))),
                "unapproved path"
            );
            base.context("relative path needs a workspace")?.join(input)
        };
        Ok(native.components().collect())
    }

    pub(crate) fn resolve(&self, path: &str, base: Option<&Path>) -> Result<Target> {
        let native = self.locate(path, base)?;
        let Ok(path) = dunce::canonicalize(&native) else {
            bail!(self.refusal(native));
        };
        let root = self.grant(&path).context(OUTSIDE)?;
        let directory = open_folder(&root.path).context(UNAVAILABLE)?;
        let relative = Path::new(".").join(path.strip_prefix(&root.path)?);
        Ok(Target {
            path,
            directory,
            relative,
        })
    }

    pub(crate) fn workspace(&self, claimed: &Path) -> Result<Target> {
        let target = self.resolve(".", Some(claimed))?;
        ensure!(
            target.metadata()?.is_dir(),
            "The workspace is not a directory."
        );
        Ok(target)
    }

    fn grant(&self, real: &Path) -> Option<&Root> {
        self.roots.iter().find(|root| real.starts_with(&root.path))
    }

    fn refusal(&self, mut path: PathBuf) -> &'static str {
        loop {
            match dunce::canonicalize(&path) {
                Ok(real) if self.grant(&real).is_some() => {
                    return "No accessible file or directory exists at this path.";
                }
                Ok(_) => return OUTSIDE,
                Err(error)
                    if !matches!(
                        error.kind(),
                        ErrorKind::NotFound
                            | ErrorKind::NotADirectory
                            | ErrorKind::PermissionDenied
                    ) =>
                {
                    return "The path cannot be resolved.";
                }
                Err(_) if self.roots.iter().any(|root| root.path == path) => return UNAVAILABLE,
                Err(_) => {
                    let link = fs::read_link(&path);
                    if !path.pop() {
                        return OUTSIDE;
                    }
                    if let Ok(target) = link {
                        path.push(target);
                    }
                }
            }
        }
    }

    pub(crate) fn add_root(&mut self, name: &str, selected: &Path) -> Result<()> {
        ensure!(
            valid_name(name) && !self.roots.iter().any(|r| r.name == name),
            "invalid or duplicate root name"
        );
        ensure!(selected.is_absolute(), "root must be absolute");
        #[cfg(windows)]
        ensure!(
            !selected.to_string_lossy().starts_with(r"\\"),
            "network roots are unsupported"
        );
        let path = dunce::canonicalize(selected)?;
        ensure!(
            path.is_dir() && path.parent().is_some(),
            "select a directory below the filesystem root"
        );
        ensure!(
            !self.roots.iter().any(|root| root.path == path),
            "folder already approved"
        );
        ensure!(self.roots.len() < 32, "too many roots");
        self.roots.push(Root {
            name: name.into(),
            path,
        });
        Ok(())
    }

    pub(crate) fn rename_root(&mut self, name: &str, new_name: &str) -> Result<()> {
        ensure!(
            valid_name(new_name) && !self.roots.iter().any(|r| r.name == new_name),
            "invalid or duplicate root name"
        );
        self.roots
            .iter_mut()
            .find(|r| r.name == name)
            .context("unknown root")?
            .name = new_name.into();
        Ok(())
    }

    pub(crate) fn remove_root(&mut self, name: &str) -> Result<()> {
        let index = self
            .roots
            .iter()
            .position(|r| r.name == name)
            .context("unknown root")?;
        self.roots.remove(index);
        Ok(())
    }
}

fn secrets(profile: &Path) -> Result<BTreeMap<String, String>> {
    match fs::read(profile.join("secrets.bin.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| anyhow::anyhow!("invalid headless secret store")),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            if profile.join("secrets.bin").exists() {
                bail!("encrypted desktop credential store requires a supported credential provider")
            }
            Ok(BTreeMap::new())
        }
        Err(error) => Err(error.into()),
    }
}

pub(crate) fn secret(profile: &Path) -> Result<Option<String>> {
    Ok(secrets(profile)?
        .remove("openaiApiKey")
        .filter(|key| !key.is_empty()))
}

pub(crate) fn set_secret(profile: &Path, value: &str) -> Result<()> {
    ensure!(value.len() <= 500, "credential is too long");
    let mut values = secrets(profile)?;
    let key = value.trim();
    if key.is_empty() {
        values.remove("openaiApiKey");
    } else {
        values.insert("openaiApiKey".into(), key.into());
    }
    crate::write_private(
        &profile.join("secrets.bin.json"),
        &serde_json::to_vec_pretty(&values)?,
    )
}
