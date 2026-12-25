slint::include_modules!();

use std::sync::Arc;
use arboard::Clipboard;

use crate::network::NetworkManager;
use crate::updater::{EasyTierUpdater, AppUpdater};
use crate::connection::ConnectionController;
use crate::config::{
    AppConfig, InviteData, SavedRoom, decode_invite, encode_invite, load_config, save_config, app_data_dir
};

pub fn run() -> Result<(), slint::PlatformError> {
    let path = app_data_dir()?.join("bin");
    let exe_path = std::env::current_exe()
        .expect("Failed to get current executable path");
    let app_updater = AppUpdater::new(exe_path);

    #[cfg(not(target_os = "windows"))]
    let (core_name, cli_name) = ("easytier-core", "easytier-cli");
    #[cfg(target_os = "windows")]
    let (core_name, cli_name) = ("easytier-core.exe", "easytier-cli.exe");

    let bin_dir = app_data_dir()?.join("bin");
    let updater = EasyTierUpdater::new(bin_dir);

    let runtime = tokio::runtime::Runtime::new()
            .expect("Failed to create Tokio runtime\n");

    match runtime.block_on(app_updater.update_latest()) {
        Ok(true) => {
            println!("Application update scheduled. Exiting...");
            return Ok(());
        }
        Ok(false) => {}
        Err(error) => {
            eprintln!("Application update failed: {error}");
        }
    }

    match runtime.block_on(updater.update_latest()) {
        Ok(version) => {
            println!("current EasyTier version: {version}");
        }
        Err(error) => {
            eprintln!("EasyTier update failed: {error}");
            return Ok(());
        }
    }

    let network = Arc::new(NetworkManager::new(
        path.join(core_name),
        path.join(cli_name),
    ));

    if let Err(error) = runtime.block_on(network.check_permissions()) {
        network.log("ERROR",format!("EasyTier permission setup failed: {error}\n"));
        return Ok(());
    }

    let handle = runtime.handle().clone();

    let app = MainWindow::new()?;
    let tray = GghTray::new()?;

    let current_ip = Arc::new(std::sync::Mutex::new(None::<String>));
    let active_invite = Arc::new(std::sync::Mutex::new(None::<InviteData>));

    //load config
    let config = match load_config() {
        Ok(config) => config,
        Err(error) => {
            network.log("ERROR", format!("Failed to load config: {error}\n"));
            AppConfig::default()
        }
    };

    let config_state = Arc::new(std::sync::Mutex::new(config));

    let saved_rooms_model = std::rc::Rc::new(
        slint::VecModel::<SavedRoomItem>::from(
            config_state
                .lock()
                .unwrap()
                .rooms
                .iter()
                .map(|room| {
                    let invite = decode_invite(&room.invite).ok();

                    SavedRoomItem {
                        username: room.username.clone().into(),
                        network_name: invite
                            .map(|data| data.r)
                            .unwrap_or_default()
                            .into(),
                        invite: room.invite.clone().into(),
                    }
                })
                .collect::<Vec<_>>()
        )
    );

    app.set_saved_rooms(saved_rooms_model.clone().into());

    //logging
    let mut log_rx = network.subscribe_logs();
    let logs_app = app.as_weak();

    handle.spawn(async move {
        let mut buffer: Vec<String> = Vec::new();
        let mut interval = tokio::time::interval(
            std::time::Duration::from_millis(100)
        );

        loop {
            tokio::select! {
                result = log_rx.recv() => {
                    match result {
                        Ok(line) => buffer.push(line),

                        Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                            buffer.push(format!(
                                "[WARN] Skipped {skipped} log messages\n"
                            ));
                        }

                        Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                            append_logs(logs_app.clone(), buffer);
                            break;
                        }
                    }
                }

                _ = interval.tick() => {
                    if !buffer.is_empty() {
                        let batch = std::mem::take(&mut buffer);
                        append_logs(logs_app.clone(), batch);
                    }
                }
            }
        }
    });

    //connection controller
    let controller = ConnectionController::new(
        Arc::clone(&network),
        handle.clone(),
        Arc::clone(&current_ip),
        Arc::clone(&active_invite),
        Arc::clone(&config_state),
        app.as_weak(),
    );

    #[cfg(target_os = "linux")]
    {
        let power_controller = controller.clone();

        handle.spawn(async move {
            if let Err(error) = crate::power::watch(power_controller).await {
                eprintln!("Power event listener stopped: {error}");
            }
        });
    }

    //callbacks
    //
    // connect to the room
    let connect_controller = controller.clone();
    app.on_connect_requested(move |hostname, network_name, secret, ipv4, peers| {
        connect_controller.connect(
            hostname.to_string(),
            network_name.to_string(),
            secret.to_string(),
            ipv4.to_string(),
            peers.to_string(),
        );
    });

    //create the room
    let create_controller = controller.clone();

    app.on_create_room_requested(move |hostname, network_name, secret, ipv4, peers| {
        create_controller.connect(
                hostname.to_string(),
                network_name.to_string(),
                secret.to_string(),
                ipv4.to_string(),
                peers.to_string(),
            );
    });

    //fill in ui with the invite data
    let join_app_weak = app.as_weak();
    let join_network = Arc::clone(&network);

    app.on_join_invite_requested(move || {
        let mut clipboard = match Clipboard::new() {
            Ok(clipboard) => clipboard,
            Err(error) => {
                join_network.log("ERROR", format!("Clipboard error: {error}\n"));
                return;
            }
        };

        let invite = match clipboard.get_text() {
            Ok(invite) => invite,
            Err(error) => {
                join_network.log("ERROR", format!("Failed to read clipboard: {error}\n"));
                return;
            }
        };

        match decode_invite(&invite) {
            Ok(data) => {
                if let Some(app) = join_app_weak.upgrade() {
                    app.set_network_name(data.r.into());
                    app.set_secret(data.s.into());
                    app.set_relays(data.p.join(", ").into());
                    app.set_error_message("".into());

                    join_network.log("INFO", "Invite loaded successfully\n");
                }
            }
            Err(error) => {
                join_network.log("ERROR", format!("Invalid invite: {error}\n"));

                if let Some(app) = join_app_weak.upgrade() {
                    app.set_error_message(error.into());
                }
            }
        }
    });

    //disconnect
    let disconnect_controller = controller.clone();
    app.on_disconnect_requested(move || {
        disconnect_controller.disconnect();
    });


    //copying stuff
    let invite_network = Arc::clone(&network);
    let invite_state = Arc::clone(&active_invite);
    app.on_copy_invite_requested(move |_, _, _| {
        let invite = match invite_state.lock() {
            Ok(state) => state.clone(),
            Err(error) => {
                invite_network.log("ERROR", format!("Failed to lock invite: {error}\n"));
                return;
            }
        };

        let Some(invite) = invite else {
            invite_network.log("ERROR", "No active room to create invite\n");
            return;
        };

        let invite_string = encode_invite(&invite);

        if let Err(error) = copy_to_clipboard(&invite_string) {
            invite_network.log("ERROR", format!("Clipboard error: {error}\n"));
        }
    });

    let copy_ip_network = Arc::clone(&network);
    app.on_copy_ip_requested(move |ip| {
        if let Err(error) = copy_to_clipboard(&ip) {
            copy_ip_network.log("ERROR", format!("Clipboard error: {error}\n"));
        } else {
            copy_ip_network.log("INFO", format!("Copied IP: {ip}\n"));
        }
    });

    let copy_logs_app = app.as_weak();
    let copy_logs_network = Arc::clone(&network);
    app.on_copy_logs_requested(move || {
        if let Some(app) = copy_logs_app.upgrade() {
            let logs = app.get_logs().to_string();

            if let Err(error) = copy_to_clipboard(&logs) {
                copy_logs_network.log("ERROR", format!("Clipboard error: {error}\n"));
            }
        }
    });

    //clear logs in app
    let clear_logs_app = app.as_weak();
    app.on_clear_logs_requested(move || {
        if let Some(app) = clear_logs_app.upgrade() {
            app.set_logs("".into());
        }
    });

    //save room
    let save_app = app.as_weak();
    let save_config_state = Arc::clone(&config_state);
    let save_network = Arc::clone(&network);
    let saved_room_model = std::rc::Rc::clone(&saved_rooms_model);

    app.on_save_room_requested(move |username, network_name, secret, relays| {
        let Some(app) = save_app.upgrade() else {
            return;
        };

        let username = username.to_string();
        let network_name = network_name.to_string();
        let secret = secret.to_string();

        let peers: Vec<String> = relays
            .split(',')
            .map(|peer| peer.trim().to_string())
            .filter(|peer| !peer.is_empty())
            .collect();

        if network_name.trim().is_empty() || secret.trim().is_empty() {
            app.set_error_message("Заполни название комнаты и пароль".into());
            return;
        }

        let invite = encode_invite(&InviteData {
            r: network_name,
            s: secret,
            p: peers,
        });

        let mut config = match save_config_state.lock() {
            Ok(config) => config,
            Err(error) => {
                save_network.log("ERROR", format!("Config lock failed: {error}\n"));
                return;
            }
        };

        let saved_room = SavedRoom {
            username,
            invite,
        };
        let saved_room_item = saved_room.clone();

        config.rooms.push(saved_room);

        if let Err(error) = save_config(&config) {
            save_network.log("ERROR", format!("Failed to save room: {error}\n"));
            return;
        }

        save_network.log("INFO", "Room added to favorites\n");

        let item = SavedRoomItem {
            username: saved_room_item.username.into(),
            network_name: decode_invite(&saved_room_item.invite)
                .map(|data| data.r.into())
                .unwrap_or_default(),
            invite: saved_room_item.invite.into(),
        };

        saved_room_model.push(item);
    });

    //connect to the saved room
    let saved_controller = controller.clone();
    let saved_network = Arc::clone(&network);

    app.on_load_saved_room_requested(move |username, invite| {
        match decode_invite(&invite) {
            Ok(data) => {
                saved_controller.connect(
                    username.to_string(),
                    data.r,
                    data.s,
                    String::new(),
                    data.p.join(", "),
                );
            }
            Err(error) => {
                saved_network.log(
                    "ERROR",
                    format!("Invalid saved invite: {error}\n"),
                );
            }
        }
    });

    //delete saved room
    let delete_config = Arc::clone(&config_state);
    let delete_network = Arc::clone(&network);
    let delete_rooms_model = std::rc::Rc::clone(&saved_rooms_model);

    app.on_delete_saved_room_requested(move |invite| {
        let mut config = match delete_config.lock() {
            Ok(config) => config,
            Err(error) => {
                delete_network.log("ERROR", format!("Config lock failed: {error}\n"));
                return;
            }
        };

        let invite = invite.to_string();

        if let Some(index) = config.rooms.iter()
            .position(|room| room.invite == invite)
        {
            config.rooms.remove(index);

            if let Err(error) = save_config(&config) {
                delete_network.log("ERROR", format!("Failed to save config: {error}\n"));
                return;
            }

            delete_rooms_model.remove(index);
            delete_network.log("INFO", "Room removed from favorites\n");
        }
    });

    //autoconnect to the last room
    let startup_config = {
        let config = config_state
            .lock()
            .expect("Config lock poisoned");

        (config.last_username.clone(), config.last_invite.clone())
    };

    if !startup_config.1.is_empty() {
        match decode_invite(&startup_config.1) {
            Ok(invite) => {
                controller.connect(
                    startup_config.0,
                    invite.r,
                    invite.s,
                    String::new(),
                    invite.p.join(", "),
                );
            }
            Err(error) => {
                network.log(
                    "ERROR",
                    format!("Failed to restore last session: {error}\n"),
                );
            }
        }
    }

    //open the app from the tray
    let app_weak = app.as_weak();
    tray.on_open_requested(move || {
        if let Some(app) = app_weak.upgrade() {
            let _ = app.show();
        }
    });

    //quit the app from the tray
    let quit_network = Arc::clone(&network);
    let quit_handle = handle.clone();
    tray.on_quit_requested(move || {
        let network = Arc::clone(&quit_network);

        quit_handle.spawn(async move {
            if let Err(error) = network.stop().await {
                network.log("ERROR", format!("Failed to stop EasyTier: {error}\n"));
            }

            let _ = slint::invoke_from_event_loop(|| {
                slint::quit_event_loop().unwrap();
            });
        });
    });

    //minimize to tray
    app.window().on_close_requested(|| {
        slint::CloseRequestResponse::HideWindow
    });

    tray.show()?;
    app.show()?;
    slint::run_event_loop()
}

fn copy_to_clipboard(text: &str) -> Result<(), String> {
    let mut clipboard = Clipboard::new()
        .map_err(|error| error.to_string())?;

    clipboard.set_text(text)
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn append_logs(app_weak: slint::Weak<MainWindow>, lines: Vec<String>) {
    if lines.is_empty() {
        return;
    }

    let _ = slint::invoke_from_event_loop(move || {
        let Some(app) = app_weak.upgrade() else {
            return;
        };

        let mut logs = app.get_logs().to_string();

        for line in lines {
            logs.push_str(&line);
            logs.push('\n');
        }

        let mut lines: Vec<&str> = logs.lines().collect();

        if lines.len() > 1000 {
            lines.drain(..lines.len() - 1000);
        }

        app.set_logs(lines.join("\n").into());
    });
}
