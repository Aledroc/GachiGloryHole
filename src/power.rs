use futures_util::StreamExt;
use zbus::{Connection, Proxy};

use crate::connection::ConnectionController;

pub async fn watch(controller: ConnectionController) -> Result<(), String> {
    let connection = Connection::system()
        .await
        .map_err(|e| format!("Failed to connect to system D-Bus: {e}"))?;

    let proxy = Proxy::new(
        &connection,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await
    .map_err(|e| format!("Failed to create logind proxy: {e}"))?;

    let mut signals = proxy
        .receive_signal("PrepareForSleep")
        .await
        .map_err(|e| format!("Failed to subscribe to PrepareForSleep: {e}"))?;

    while let Some(message) = signals.next().await {
        let going_to_sleep = match message.body().deserialize::<bool>() {
            Ok(value) => value,
            Err(error) => {
                eprintln!("Failed to read power event: {error}");
                continue;
            }
        };

        if going_to_sleep {
            if let Err(error) = controller.suspend().await {
                eprintln!("Failed to suspend connection: {error}");
            }
        } else {
            // Небольшая пауза, чтобы сетевые интерфейсы успели восстановиться.
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;

            if let Err(error) = controller.resume().await {
                eprintln!("Failed to resume connection: {error}");
            }
        }
    }

    Ok(())
}