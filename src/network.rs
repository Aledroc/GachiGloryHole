use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{broadcast, Mutex};
use tokio::time::{sleep, Duration, Instant};
use tokio::process::{Child, Command};
use serde::Deserialize;
use serde::de::DeserializeOwned;

const DEFAULT_PEERS: [&str; 3] = [
    "tcp://225284.xyz:11010",
    "tcp://easytier.weiai.org.cn:11010",
    "tcp://et1.fuis.top:11010",
];

#[derive(Debug, Deserialize)]
pub struct NodeInfo {
    pub hostname: String,
    pub ipv4_addr: String,
}

#[derive(Debug, Deserialize)]
pub struct PeerInfo {
    pub hostname: String,
    pub ipv4: String,
    pub lat_ms: String,
}

pub struct NetworkManager {
    core_path: PathBuf,
    cli_path: PathBuf,
    process: Mutex<Option<Child>>,
    log_tx: broadcast::Sender<String>,
}

pub struct NetworkConfig {
    pub network_name: String,
    pub network_secret: String,
    pub hostname: String,
    pub ipv4: String,
    pub peers: Vec<String>,
}

impl NetworkManager {
    pub fn new(core_path: PathBuf, cli_path: PathBuf) -> Self {
        let (log_tx, _) = broadcast::channel(256);
        Self {
            core_path,
            cli_path,
            process: Mutex::new(None),
            log_tx,
        }
    }

    pub fn subscribe_logs(&self) -> broadcast::Receiver<String> {
        self.log_tx.subscribe()
    }

    pub async fn start(&self, config: NetworkConfig) -> Result<(), String> {
        let mut process = self.process.lock().await;

        if Self::check_process(&mut *process)? {
            return Err("EasyTier is already running\n".into());
        }

        let mut command = Command::new(&self.core_path);
        command
            .args(["--network-name", config.network_name.as_str()])
            .args(["--network-secret", config.network_secret.as_str()])
            .args(["--hostname", config.hostname.as_str()])
            .args(["--rpc-portal", "127.0.0.1:15888"])
            .arg("--latency-first")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if config.ipv4.is_empty() {
            command.arg("--dhcp");
        } else {
            command.args(["--ipv4", config.ipv4.as_str()]);
        }
        if config.peers.is_empty() {
            for peer in DEFAULT_PEERS {
                command.args(["--peers", peer]);
            }
        } else {
            for peer in &config.peers {
                command.args(["--peers", peer.as_str()]);
            }
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("Failed to start EasyTier: {e}\n"))?;

        if let Some(stdout) = child.stdout.take() {
            let tx = self.log_tx.clone();

            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();

                while let Ok(Some(line)) = lines.next_line().await {
                    let _ = tx.send(line);
                }
            });
        }

        if let Some(stderr) = child.stderr.take() {
            let tx = self.log_tx.clone();

            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();

                while let Ok(Some(line)) = lines.next_line().await {
                    let _ = tx.send(line);
                }
            });
        }

        *process = Some(child);

        Ok(())
    }

    pub async fn stop(&self) -> Result<(), String> {
        let mut process = self.process.lock().await;

        if let Some(mut child) = process.take() {
            child
                .kill()
                .await
                .map_err(|e| format!("Failed to stop EasyTier: {e}\n"))?;
        }

        Ok(())
    }

    fn check_process(process: &mut Option<Child>) -> Result<bool, String> {
        let status = match process.as_mut() {
            Some(child) => child
                .try_wait()
                .map_err(|e| format!("Failed to get status: {e}\n"))?,
            None => return Ok(false),
        };

        match status {
            None => Ok(true),
            Some(_) => {
                *process = None;
                Ok(false)
            }
        }
    }

    pub async fn is_running(&self) -> Result<bool, String> {
        let mut process = self.process.lock().await;
        Self::check_process(&mut *process)
    }

    pub async fn get_info<T: DeserializeOwned>(&self, command: &str) -> Result<T, String> {
        let output = tokio::time::timeout(
            Duration::from_secs(3),
            Command::new(&self.cli_path)
                .args(["-o", "json", command])
                .output(),
        )
        .await
        .map_err(|_| format!("EasyTier CLI timed out: {command}\n"))?
        .map_err(|e| format!("Failed to execute EasyTier CLI: {e}\n"))?;

        if output.status.success() {
            serde_json::from_slice(&output.stdout)
                .map_err(|e| format!("Failed to deserialize EasyTier info: {e}\n"))
        } else {
            Err(format!(
                "EasyTier CLI exited with {}: {}\n",
                output.status,
                String::from_utf8_lossy(&output.stderr)
            ))
        }
    }

    pub async fn wait_until_ready(&self) -> Result<NodeInfo, String> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match self.get_info::<NodeInfo>("node").await {
                Ok(node) if !node.ipv4_addr.is_empty() => {
                     return Ok(node);
                }
                Ok(_) => {}
                Err(error) => {
                    if Instant::now() >= deadline {
                        return Err(error);
                    }
                }
            }
            if Instant::now() >= deadline {
                return Err("Timed out waiting for EasyTier IP address\n".into());
            }
            sleep(Duration::from_millis(100)).await;
        }
    }

    pub async fn check_permissions(&self) -> Result<(), String> {
        println!("Checking capabilities");
        let core_path = std::fs::canonicalize(&self.core_path)
            .map_err(|e| format!("Failed to resolve EasyTier path: {e}\n"))?;

        let output = Command::new("getcap")
            .arg(&core_path)
            .output()
            .await
            .map_err(|e| format!("Failed to execute getcap: {e}\n"))?;

        let capabilities = String::from_utf8_lossy(&output.stdout);

        if output.status.success() && capabilities.contains("cap_net_admin=ep") {
            println!("EasyTier capabilities already configured");
            return Ok(());
        }

        println!("EasyTier capabilities not configured");
        let output = Command::new("pkexec")
            .args(["setcap", "cap_net_admin+ep"])
            .arg(&core_path)
            .output()
            .await
            .map_err(|e| format!("Failed to execute pkexec: {e}\n"))?;

        if !output.status.success() {
            return Err(format!(
                "Failed to set EasyTier capabilities ({}): {}\n",
                output.status,
                String::from_utf8_lossy(&output.stderr)
            ));
        }

        println!("EasyTier capabilities configured");
        Ok(())
    }

    pub fn log(&self, level: &str, message: impl AsRef<str>) {
        let _ = self.log_tx.send(format!(
            "[{level}] {}",
            message.as_ref()
        ));
    }

    pub async fn get_peers(&self) -> Result<Vec<PeerInfo>, String> {
        self.get_info("peer").await
    }
}
