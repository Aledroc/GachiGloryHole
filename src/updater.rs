use std::path::PathBuf;
use serde::Deserialize;
use std::fs;
use std::io::{Cursor, Read};
use tempfile::Builder;
use zip::ZipArchive;

// GitHub release structures

#[derive(Deserialize)]
pub struct GithubRelease {
    pub tag_name: String,
    pub assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
pub struct ReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    pub digest: Option<String>,
}

// Shared GitHub release client

pub struct ReleaseClient {
    client: reqwest::Client,
    repository: String,
}

impl ReleaseClient {
    pub fn new(repository: &str) -> Self {
        Self {
            client: reqwest::Client::new(),
            repository: repository.to_string(),
        }
    }

    async fn get_latest_release(&self) -> Result<GithubRelease, String> {
        let url = format!(
            "https://api.github.com/repos/{}/releases/latest",
            self.repository
        );

        let response = self.client
            .get(url)
            .header("User-Agent", "GachiGloryHole")
            .send()
            .await
            .map_err(|e| format!("GitHub request failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("GitHub returned an error: {e}"))?;

        let release = response
            .json::<GithubRelease>()
            .await
            .map_err(|e| format!("Failed to parse GitHub response: {e}"))?;

        Ok(release)
    }

    async fn download_asset(
        &self,
        asset: &ReleaseAsset,
    ) -> Result<Vec<u8>, String> {
        const MAX_SIZE: u64 = 100 * 1024 * 1024;

        let response = self.client
            .get(&asset.browser_download_url)
            .send()
            .await
            .map_err(|e| format!("Download failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("Download returned an error: {e}"))?;

        if let Some(size) = response.content_length() {
            if size > MAX_SIZE {
                return Err("Downloaded file is too large".to_string());
            }
        }

        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("Failed to read downloaded file: {e}"))?;

        if bytes.len() as u64 > MAX_SIZE {
            return Err("Downloaded file is too large".to_string());
        }

        // Verify SHA-256
        let expected = asset.digest
            .as_deref()
            .and_then(|digest| digest.strip_prefix("sha256:"))
            .ok_or("GitHub release does not provide SHA-256 digest")?;

        use sha2::{Digest, Sha256};

        let actual = format!("{:x}", Sha256::digest(&bytes));

        if actual != expected {
            return Err("SHA-256 checksum mismatch".to_string());
        }

        Ok(bytes.to_vec())
    }

    async fn get_latest_release_with_prefix(
        &self,
        prefix: &str,
    ) -> Result<GithubRelease, String> {
        let url = format!(
            "https://api.github.com/repos/{}/releases",
            self.repository
        );

        let response = self.client
            .get(url)
            .header("User-Agent", "GachiGloryHole")
            .send()
            .await
            .map_err(|e| format!("GitHub request failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("GitHub returned an error: {e}"))?;

        let releases = response
            .json::<Vec<GithubRelease>>()
            .await
            .map_err(|e| format!("Failed to parse GitHub response: {e}"))?;

        releases
            .into_iter()
            .find(|release| release.tag_name.starts_with(prefix))
            .ok_or_else(|| format!("No release found with tag prefix: {prefix}"))
    }
}

//update easytier
pub struct EasyTierUpdater {
    release_client: ReleaseClient,
    bin_dir: PathBuf,
}

impl EasyTierUpdater {
    pub fn new(bin_dir: PathBuf) -> Self {
        Self {
            release_client: ReleaseClient::new("EasyTier/EasyTier"),
            bin_dir,
        }
    }

    fn get_asset_name(&self, version: &str) -> Result<String, String> {
        let os = match std::env::consts::OS {
            "linux" => "linux",
            "windows" => "windows",
            os => return Err(format!("Unsupported operating system: {os}\n")),
        };

        let arch = match std::env::consts::ARCH {
            "x86_64" => "x86_64",
            "aarch64" => "aarch64",
            arch => return Err(format!("Unsupported architecture: {arch}\n")),
        };
        Ok(format!("easytier-{os}-{arch}-{version}.zip"))
    }

    fn find_asset<'a>(
        &self,
        release: &'a GithubRelease,
    ) -> Result<&'a ReleaseAsset, String> {
        let expected_name = self.get_asset_name(&release.tag_name)?;

        release.assets
            .iter()
            .find(|asset| asset.name == expected_name)
            .ok_or_else(|| {
                format!("Asset not found: {expected_name}\n")
            })
    }

    fn install_archive(&self, bytes: &[u8]) -> Result<(), String> {
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|e| format!("Failed to open ZIP archive: {e}\n"))?;

        fs::create_dir_all(&self.bin_dir)
            .map_err(|e| format!("Failed to create bin directory: {e}\n"))?;

        #[cfg(target_os = "windows")]
        let binaries = ["easytier-core.exe", "easytier-cli.exe"];

        #[cfg(target_os = "linux")]
        let binaries = ["easytier-core", "easytier-cli"];

        #[cfg(not(any(target_os = "windows", target_os = "linux")))]
        return Err("Unsupported operating system\n".to_string());

        // creating temp dir in bin_dir.
        let staging = Builder::new()
            .prefix(".easytier-update-")
            .tempdir_in(&self.bin_dir)
            .map_err(|e| format!("Failed to create staging directory: {e}\n"))?;

        // stage 1: unzip and check both files.
        for binary in binaries {
            let mut found = false;

            for index in 0..archive.len() {
                let mut file = archive.by_index(index)
                    .map_err(|e| format!("Failed to read ZIP entry: {e}\n"))?;

                let Some(path) = file.enclosed_name() else {
                    continue;
                };

                if path.components().count() != 2
                    || path.file_name().and_then(|n| n.to_str()) != Some(binary)
                    || !file.is_file()
                {
                    continue;
                }

                if found {
                    return Err(format!("Duplicate binary in archive: {binary}\n"));
                }

                const MAX_BINARY_SIZE: u64 = 100 * 1024 * 1024;

                let expected_size = file.size();

                if expected_size == 0 || expected_size > MAX_BINARY_SIZE {
                    return Err(format!("Invalid size for {binary}\n"));
                }

                let mut contents = Vec::new();

                file.read_to_end(&mut contents)
                    .map_err(|e| format!("Failed to extract {binary}: {e}\n"))?;

                if contents.len() as u64 != expected_size {
                    return Err(format!("Invalid extracted size for {binary}\n"));
                }

                let staged_path = staging.path().join(binary);

                fs::write(&staged_path, contents)
                    .map_err(|e| format!("Failed to write {binary}: {e}\n"))?;

                println!("Extracted {binary}");

                #[cfg(target_os = "linux")]
                {
                    use std::os::unix::fs::PermissionsExt;

                    fs::set_permissions(
                        &staged_path,
                        fs::Permissions::from_mode(0o755),
                    )
                    .map_err(|e| format!("Failed to set permissions for {binary}: {e}\n"))?;
                    println!("Set permissions for {binary}");
                }

                found = true;
            }

            if !found {
                return Err(format!("{binary} not found in archive\n"));
            }
        }

        // stage 2: save existing binaries.
        let mut backed_up: Vec<&str> = Vec::new();

        for binary in binaries {
            let destination = self.bin_dir.join(binary);
            let backup = staging.path().join(format!("{binary}.backup"));

            if destination.exists() {
                if let Err(error) = fs::rename(&destination, &backup) {
                    for previous in &backed_up {
                        let old = staging.path().join(format!("{previous}.backup"));
                        let new = self.bin_dir.join(previous);
                        let _ = fs::rename(old, new);
                    }

                    return Err(format!("Failed to back up {binary}: {error}\n"));
                }

                backed_up.push(binary);
            }
        }

        // stage 3: installing new binaries.
        let mut installed: Vec<&str> = Vec::new();

        for binary in binaries {
            let source = staging.path().join(binary);
            let destination = self.bin_dir.join(binary);

            if let Err(error) = fs::rename(&source, &destination) {
                // deleting previous files.
                for previous in &installed {
                    let path = self.bin_dir.join(previous);
                    let _ = fs::remove_file(path);
                }

                // restoring old files.
                for previous in &backed_up {
                    let backup = staging.path().join(format!("{previous}.backup"));
                    let destination = self.bin_dir.join(previous);
                    let _ = fs::rename(backup, destination);
                }

                return Err(format!("Failed to install {binary}: {error}\n"));
            }

            println!("Successfully installed {binary}");

            installed.push(binary);
        }

        // success.
        Ok(())
    }

    async fn get_installed_version(&self) -> Result<Option<String>, String> {
        let core_path = self.bin_dir.join(
            if cfg!(target_os = "windows") {
                "easytier-core.exe"
            } else {
                "easytier-core"
            }
        );

        if !core_path.is_file() {
            println!("easytier-core not found");
            return Ok(None);
        }

        let output = tokio::process::Command::new(&core_path)
            .arg("--version")
            .output()
            .await
            .map_err(|e| format!("Failed to check EasyTier version: {e}\n"))?;

        if !output.status.success() {
            return Err("Failed to execute easytier-core --version\n".to_string());
        }

        let version_output = String::from_utf8_lossy(&output.stdout);

        let version = version_output
            .split_whitespace()
            .last()
            .ok_or("Could not parse EasyTier version\n")?;
        let trimmed = version.split('-').next().unwrap_or(version);

        println!("easytier-core {trimmed} is installed");

        Ok(Some(trimmed.trim_start_matches('v').to_string()))
    }

    fn binaries_exist(&self) -> bool {
        #[cfg(target_os = "windows")]
        let binaries = ["easytier-core.exe", "easytier-cli.exe"];

        #[cfg(target_os = "linux")]
        let binaries = ["easytier-core", "easytier-cli"];

        #[cfg(not(any(target_os = "windows", target_os = "linux")))]
        return false;

        binaries.iter().all(|binary| {
            self.bin_dir.join(binary).is_file()
        })
    }

    pub async fn update_latest(&self) -> Result<String, String> {
        let installed_version = self.get_installed_version().await?;

        // if GitHub is unavailable use installed files
        let release = match self.release_client.get_latest_release().await {
            Ok(release) => release,

            Err(error) => {
                if let Some(version) = installed_version {
                    if self.binaries_exist() {
                        eprintln!(
                            "GitHub unavailable: {error}. \
                             Using installed EasyTier {version}\n"
                        );

                        return Ok(version);
                    }
                }

                return Err(format!(
                    "Cannot download EasyTier and no usable installation exists: {error}\n"
                ));
            }
        };

        let latest_version = release.tag_name
            .trim_start_matches('v')
            .to_string();

        if let Some(installed) = installed_version {
            if installed == latest_version && self.binaries_exist() {
                println!("EasyTier is already up to date");
                return Ok(latest_version);
            }
        }

        println!("easytier-core version {latest_version} is available");
        println!("Updating...");

        let asset = self.find_asset(&release)?;
        let archive = self.release_client.download_asset(asset).await?;

        self.install_archive(&archive)?;

        Ok(latest_version)
    }
}


//update ggh
pub struct AppUpdater {
    release_client: ReleaseClient,
    exe_path: PathBuf,
}

impl AppUpdater {
    pub fn new(exe_path: PathBuf) -> Self {
        Self {
            release_client: ReleaseClient::new("Aledroc/GachiGloryHole"),
            exe_path,
        }
    }

    fn get_asset_name(&self, version: &str) -> Result<String, String> {
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x86_64",
            "aarch64" => "aarch64",
            arch => return Err(format!("Unsupported architecture: {arch}")),
        };

        let extension = if cfg!(target_os = "windows") {
            ".exe"
        } else {
            ""
        };

        Ok(format!(
            "GachiGloryHole-twilight-{arch}-{version}{extension}"
        ))
    }

    fn find_asset<'a>(
        &self,
        release: &'a GithubRelease,
    ) -> Result<&'a ReleaseAsset, String> {
        let version = release.tag_name
            .strip_prefix("twilight-v")
            .ok_or_else(|| format!(
                "Invalid release tag: {}",
                release.tag_name
            ))?;
        let expected_name = self.get_asset_name(version)?;

        release.assets
            .iter()
            .find(|asset| asset.name == expected_name)
            .ok_or_else(|| format!("Asset not found: {expected_name}"))
    }

    fn get_installed_version(&self) -> Result<semver::Version, String> {
        semver::Version::parse(env!("CARGO_PKG_VERSION"))
            .map_err(|e| format!("Invalid installed version: {e}"))
    }

    fn install_binary(&self, bytes: &[u8]) -> Result<bool, String> {
        let parent = self.exe_path
            .parent()
            .ok_or("Executable path has no parent directory")?;

        let staging = Builder::new()
            .prefix(".app-update-")
            .tempdir_in(parent)
            .map_err(|e| format!("Failed to create staging directory: {e}"))?;

        let staged_path = staging.path().join(
            if cfg!(target_os = "windows") {
                "new-executable.exe"
            } else {
                "new-executable"
            }
        );

        fs::write(&staged_path, bytes)
            .map_err(|e| format!("Failed to write new executable: {e}"))?;

        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;

            fs::set_permissions(
                &staged_path,
                fs::Permissions::from_mode(0o755),
            )
            .map_err(|e| format!("Failed to set executable permissions: {e}"))?;

            fs::rename(&staged_path, &self.exe_path)
                .map_err(|e| format!("Failed to replace application: {e}"))?;

            return Ok(false);
        }

        #[cfg(target_os = "windows")]
        {
            // Keep the staging directory alive after this function returns.
            let staging_dir = staging.keep();

            if let Err(error) = self.schedule_windows_update(
                &staging_dir.join("new-executable.exe"),
                &staging_dir,
            ) {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(error);
            }

            return Ok(true);
        }

        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        {
            Err("Unsupported operating system".to_string())
        }
    }


    pub async fn update_latest(&self) -> Result<bool, String> {
        if self.release_client.repository == "OWNER/REPOSITORY" {
            println!("App updater is not configured; skipping");
            return Ok(false);
        }

        let installed = self.get_installed_version()?;

        let release = self.release_client
            .get_latest_release_with_prefix("twilight-v")
            .await?;

        let latest = release.tag_name
            .strip_prefix("twilight-v")
            .ok_or_else(|| format!(
                "Invalid release tag: {}",
                release.tag_name
            ))?;

        let latest = semver::Version::parse(latest)
            .map_err(|e| format!("Invalid release version: {e}"))?;

        if latest <= installed {
            println!("Application is already up to date");
            return Ok(false);
        }

        println!(
            "Application update available: {installed} -> {latest}"
        );

        let asset = self.find_asset(&release)?;
        let bytes = self.release_client
            .download_asset(asset)
            .await?;

        let restart_required = self.install_binary(&bytes)?;

        println!("Application update scheduled: {latest}");

        Ok(restart_required)
    }


    #[cfg(target_os = "windows")]
    fn schedule_windows_update(
        &self,
        staged_path: &std::path::Path,
        staging_dir: &std::path::Path,
    ) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // Escape paths for PowerShell single-quoted strings.
        let escape = |path: &std::path::Path| {
            path.to_string_lossy().replace('\'', "''")
        };

        let target = escape(&self.exe_path);
        let staged = escape(staged_path);
        let staging = escape(staging_dir);

        let pid = std::process::id();

        let script = format!(
            r#"
    $ErrorActionPreference = 'Stop'
    $pidToWait = {pid}
    $target = '{target}'
    $staged = '{staged}'
    $staging = '{staging}'
    $log = "$target.update.log"

    try {{
        Wait-Process -Id $pidToWait -ErrorAction SilentlyContinue

        Move-Item -LiteralPath $staged -Destination $target -Force

        Start-Process -FilePath $target

        Remove-Item -LiteralPath $staging -Recurse -Force
    }}
    catch {{
        $_ | Out-File -FilePath $log -Append

        if (Test-Path -LiteralPath $target) {{
            Start-Process -FilePath $target
        }}
    }}
    "#
        );

        // PowerShell -EncodedCommand expects UTF-16LE Base64.
        let encoded: Vec<u8> = script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();

        let encoded = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            encoded,
        );

        Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to start update helper: {e}"))?;

        Ok(())
    }
}
