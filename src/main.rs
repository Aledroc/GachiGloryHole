mod app;
mod config;
mod network;
mod updater;
mod connection;
#[cfg(target_os = "linux")]
mod power;

fn main() -> Result<(), slint::PlatformError> {
    app::run()
}
