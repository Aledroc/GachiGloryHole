use tokio::time::Duration;
use std::sync::{Arc, Mutex};
use rand::{rng, distr::Alphanumeric, Rng};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::config::{AppConfig, InviteData, encode_invite, decode_invite, save_config};
use crate::network::{NetworkConfig, NetworkManager};
use crate::app::{MainWindow, Peer};

#[derive(Clone)]
pub struct ConnectionController {
    network: Arc<NetworkManager>,
    runtime: tokio::runtime::Handle,
    current_ip: Arc<Mutex<Option<String>>>,
    active_invite: Arc<Mutex<Option<InviteData>>>,
    config: Arc<Mutex<AppConfig>>,
    app: slint::Weak<MainWindow>,
    resume_after_sleep: Arc<AtomicBool>,
    operation_lock: Arc<tokio::sync::Mutex<()>>,
    peer_monitor_generation: Arc<AtomicU64>,
}

impl ConnectionController {
    pub fn new(
        network: Arc<NetworkManager>,
        runtime: tokio::runtime::Handle,
        current_ip: Arc<Mutex<Option<String>>>,
        active_invite: Arc<Mutex<Option<InviteData>>>,
        config: Arc<Mutex<AppConfig>>,
        app: slint::Weak<MainWindow>,
    ) -> Self {
        Self {
            network,
            runtime,
            current_ip,
            active_invite,
            config,
            app,
            resume_after_sleep: Arc::new(AtomicBool::new(false)),
            operation_lock: Arc::new(tokio::sync::Mutex::new(())),
            peer_monitor_generation: Arc::new(AtomicU64::new(0)),        }
    }

    pub fn connect(
        &self,
        hostname: String,
        network_name: String,
        secret: String,
        ipv4: String,
        peers: String,
    ) {
        let controller = self.clone();
        let runtime = self.runtime.clone();

        runtime.spawn(async move {
            let _guard = controller.operation_lock.lock().await;
            match controller.stop_current().await {
                Ok(()) => {
                    controller.network.log("INFO", "EasyTier stopped\n");
                    update_disconnected_ui(controller.app.clone());
                }
                Err(error) => {
                    controller.network.log(
                        "ERROR",
                        format!("Failed to stop previous session: {error}\n"),
                    );
                }
            }

            let network_name = if network_name.trim().is_empty() {
                let id: String = rng()
                    .sample_iter(&Alphanumeric)
                    .take(8)
                    .map(char::from)
                    .collect();

                format!("Dungeon-{id}")
            } else {
                network_name
            };

            let secret = if secret.trim().is_empty() {
                rng()
                    .sample_iter(&Alphanumeric)
                    .take(8)
                    .map(char::from)
                    .collect()
            } else {
                secret
            };

            let hostname = if hostname.trim().is_empty() {
                let id: String = rng()
                    .sample_iter(&Alphanumeric)
                    .take(6)
                    .map(char::from)
                    .collect();

                format!("Van-{id}")
            } else {
                hostname
            };

            let ui_app = controller.app.clone();
            let ui_hostname = hostname.clone();
            let ui_network = network_name.clone();
            let ui_secret = secret.clone();

            let _ = slint::invoke_from_event_loop(move || {
                if let Some(app) = ui_app.upgrade() {
                    app.set_nickname(ui_hostname.into());
                    app.set_network_name(ui_network.into());
                    app.set_secret(ui_secret.into());
                    app.set_connected(false);
                    app.set_status("Подключение...".into());
                }
            });

            let config = NetworkConfig {
                network_name,
                network_secret: secret,
                hostname,
                ipv4,
                peers: peers
                    .split(',')
                    .map(|peer| peer.trim().to_string())
                    .filter(|peer| !peer.is_empty())
                    .collect(),
            };

            match connect_to_network(
                Arc::clone(&controller.network),
                config,
                controller.app.clone(),
                Arc::clone(&controller.current_ip),
                Arc::clone(&controller.active_invite),
                Arc::clone(&controller.config),
            ).await {
                Ok(()) => {
                    let generation = controller.peer_monitor_generation
                        .load(Ordering::SeqCst);

                    let generation_counter = Arc::clone(
                        &controller.peer_monitor_generation
                    );

                    let network = Arc::clone(&controller.network);
                    let app = controller.app.clone();
                    let runtime = controller.runtime.clone();

                    runtime.spawn(async move {
                        watch_peers(
                            network,
                            app,
                            generation,
                            generation_counter,
                        ).await;
                    });
                }
                Err(error) => {
                    controller.network.log(
                        "ERROR",
                        format!("Connection failed: {error}\n"),
                    );

                    let _ = controller.stop_current().await;
                    update_disconnected_ui(controller.app.clone());
                }
            }
        });
    }

    pub async fn stop_current(&self) -> Result<(), String> {
        self.peer_monitor_generation.fetch_add(1, Ordering::SeqCst);

        if self.network.is_running().await? {
            self.network.stop().await?;
        }

        *self.current_ip.lock()
            .map_err(|e| format!("Failed to lock IP: {e}\n"))? = None;

        *self.active_invite.lock()
            .map_err(|e| format!("Failed to lock invite: {e}\n"))? = None;

        Ok(())
    }

    pub fn disconnect(&self) {
        let controller = self.clone();
        let runtime = self.runtime.clone();

        runtime.spawn(async move {
            let _guard = controller.operation_lock.lock().await;

            match controller.stop_current().await {
                Ok(()) => {
                    controller.network.log("INFO", "EasyTier stopped\n");
                    update_disconnected_ui(controller.app.clone());
                }
                Err(error) => {
                    controller.network.log(
                        "ERROR",
                        format!("Failed to disconnect: {error}\n"),
                    );
                }
            }
        });
    }

    pub async fn suspend(&self) -> Result<(), String> {
        let _guard = self.operation_lock.lock().await;

        if !self.resume_after_sleep.load(Ordering::SeqCst) {
            let was_running = self.network.is_running().await?;
            self.resume_after_sleep.store(was_running, Ordering::SeqCst);
        }

        if let Err(error) = self.stop_current().await {
            self.resume_after_sleep.store(false, Ordering::SeqCst);
            return Err(error);
        }

        update_disconnected_ui(self.app.clone());

        Ok(())
    }

    pub async fn resume(&self) -> Result<(), String> {
        if !self.resume_after_sleep.swap(false, Ordering::SeqCst) {
            return Ok(());
        }

        let (username, invite_string) = {
            let config = self.config
                .lock()
                .map_err(|e| format!("Failed to lock config: {e}\n"))?;

            (config.last_username.clone(), config.last_invite.clone())
        };

        if invite_string.is_empty() {
            return Ok(());
        }

        let invite = decode_invite(&invite_string)?;

        self.connect(
            username,
            invite.r,
            invite.s,
            String::new(),
            invite.p.join(", "),
        );

        Ok(())
    }
}

fn update_disconnected_ui(app_weak: slint::Weak<MainWindow>) {
    let _ = slint::invoke_from_event_loop(move || {
        if let Some(app) = app_weak.upgrade() {
            app.set_local_ip("—".into());
            app.set_active_room("".into());
            app.set_connected(false);
            app.set_status("В раздевалке".into());
            app.set_peers(slint::ModelRc::default());
            app.set_peer_count("0".into());
        }
    });
}

async fn connect_to_network(
    network: Arc<NetworkManager>,
    config: NetworkConfig,
    app_weak: slint::Weak<MainWindow>,
    current_ip: Arc<std::sync::Mutex<Option<String>>>,
    active_invite: Arc<std::sync::Mutex<Option<InviteData>>>,
    config_state: Arc<Mutex<AppConfig>>,
) -> Result<(), String> {
    let room = config.network_name.clone();
    let hostname = config.hostname.clone();
    let invite = InviteData {
        r: config.network_name.clone(),
        s: config.network_secret.clone(),
        p: config.peers.clone(),
    };
    let plain_invite = invite.clone();
    network.start(config).await?;

    network.log("INFO", "EasyTier started\n");

    network.log("INFO", "Waiting for EasyTier node info...\n");
    let node = network.wait_until_ready().await?;
    network.log(
        "INFO",
        format!("Connected: {} ({})\n", node.hostname, node.ipv4_addr)
    );

    *active_invite
        .lock()
        .map_err(|e| format!("Failed to lock active invite: {e}\n"))? = Some(invite);

    let ipv4 = node.ipv4_addr
        .split('/')
        .next()
        .unwrap_or(&node.ipv4_addr)
        .to_string();

    let peers = tokio::time::timeout(
        Duration::from_secs(5),
        network.get_peers(),
    )
    .await
    .map_err(|_| "Timed out waiting for peer list\n".to_string())??;

    let ui_peers: Vec<Peer> = peers
        .into_iter()
        .filter(|peer| {
                let peer_ip = peer.ipv4.split('/').next().unwrap_or(&peer.ipv4);
                !peer_ip.trim().is_empty() && !peer.hostname.starts_with("PublicServer_")
            })
        .map(|peer| Peer {
            hostname: peer.hostname.into(),
            ipv4: peer.ipv4.split('/').next().unwrap_or(&peer.ipv4).into(),
            lat_ms: peer.lat_ms.into(),
        })
        .collect();

    update_connected_ui(app_weak, ipv4.clone(), room, ui_peers);

    *current_ip.lock()
        .map_err(|e| format!("Failed to lock current IP: {e}\n"))? = Some(ipv4);

    let invite_string = encode_invite(&plain_invite);

    {
        let mut saved_config = config_state
            .lock()
            .map_err(|e| format!("Failed to lock config: {e}\n"))?;

        saved_config.last_username = hostname;
        saved_config.last_invite = invite_string;

        save_config(&saved_config)?;
    }

    Ok(())
}

fn update_connected_ui(
    app_weak: slint::Weak<MainWindow>,
    ipv4: String,
    room: String,
    ui_peers: Vec<Peer>,
) {
    let _ = slint::invoke_from_event_loop(move || {
        if let Some(app) = app_weak.upgrade() {
            app.set_local_ip(ipv4.into());
            app.set_active_room(room.into());
            app.set_connected(true);
            app.set_status("В качалке".into());
            app.set_peers(
                slint::ModelRc::new(slint::VecModel::from(ui_peers.clone()))
            );
            app.set_peer_count(ui_peers.len().to_string().into());
        }
    });
}

async fn watch_peers(
    network: Arc<NetworkManager>,
    app_weak: slint::Weak<MainWindow>,
    generation: u64,
    generation_counter: Arc<AtomicU64>,
) {
    use tokio::time::MissedTickBehavior;

    let mut interval = tokio::time::interval(
        Duration::from_millis(500)
    );

    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);

    interval.tick().await;

    let mut last_signature: Option<Vec<(String, String, String)>> = None;
    let mut had_error = false;

    loop {
        interval.tick().await;

        if generation_counter.load(Ordering::SeqCst) != generation {
            break;
        }

        match network.is_running().await {
            Ok(true) => {}
            _ => break,
        }

        let peers = match network.get_peers().await {
            Ok(peers) => {
                had_error = false;
                peers
            }
            Err(error) => {
                if !had_error {
                    network.log(
                        "WARN",
                        format!("Failed to update peer list: {error}\n"),
                    );
                    had_error = true;
                }

                continue;
            }
        };

        let ui_peers: Vec<Peer> = peers
            .into_iter()
            .filter(|peer| {
                let peer_ip = peer.ipv4.split('/')
                    .next()
                    .unwrap_or(&peer.ipv4);

                !peer_ip.trim().is_empty()
                    && !peer.hostname.starts_with("PublicServer_")
            })
            .map(|peer| Peer {
                hostname: peer.hostname.into(),
                ipv4: peer.ipv4
                    .split('/')
                    .next()
                    .unwrap_or(&peer.ipv4)
                    .into(),
                lat_ms: peer.lat_ms.into(),
            })
            .collect();

        let signature: Vec<(String, String, String)> = ui_peers
            .iter()
            .map(|peer| (
                peer.hostname.to_string(),
                peer.ipv4.to_string(),
                peer.lat_ms.to_string(),
            ))
            .collect();

        if last_signature.as_ref() == Some(&signature) {
            continue;
        }

        last_signature = Some(signature);

        let app = app_weak.clone();

        let _ = slint::invoke_from_event_loop(move || {
            if let Some(app) = app.upgrade() {
                app.set_peer_count(ui_peers.len().to_string().into());
                app.set_peers(
                    slint::ModelRc::new(
                        slint::VecModel::from(ui_peers)
                    )
                );
            }
        });
    }
}
