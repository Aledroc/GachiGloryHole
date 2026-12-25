# GachiGloryHole Twilight

**GachiGloryHole Twilight** is a lightweight desktop application for creating and joining virtual LAN rooms powered by [EasyTier](https://github.com/EasyTier/EasyTier).

It is a Rust rewrite of the original Electron application, built with [Slint](https://slint.dev/). The goal of the rewrite is to provide the same core room-based networking workflow with a smaller, more resource-efficient desktop application.

> Twilight is currently under development. Features, release availability, and platform support may change.

## Features

- Create a room with a network name, secret, and player name.
- Join an existing room using an invite string.
- Generate and copy an invite for other participants.
- Save frequently used rooms and reconnect to them later.
- View connected peers, their virtual IPv4 addresses, and reported latency.
- Copy a peer's IP address.
- View, copy, and clear EasyTier logs.
- Automatically download and update the application and EasyTier binaries from GitHub Releases.
- Restore the network connection after system sleep on Linux.

## Downloads

Prebuilt binaries are published on the [GitHub Releases page](https://github.com/Aledroc/GachiGloryHole/releases).

Choose the asset matching your operating system and CPU architecture:

| Platform       | Asset                                         |
| -------------- | --------------------------------------------- |
| Linux x86_64   | `GachiGloryHole-twilight-x86_64-VERSION`      |
| Linux ARM64    | `GachiGloryHole-twilight-aarch64-VERSION`     |
| Windows x86_64 | `GachiGloryHole-twilight-x86_64-VERSION.exe`  |
| Windows ARM64  | `GachiGloryHole-twilight-aarch64-VERSION.exe` |

Replace `VERSION` with the release version shown on GitHub. Twilight releases use tags in the format `twilight-vX.Y.Z`.

The application checks GitHub Releases for updates at startup. EasyTier is downloaded and updated separately from the official EasyTier repository.

## Getting started

1. Download the binary for your platform from GitHub Releases.
2. Run the application.
3. Enter a player name and a room name.
4. To create a room, enter a room secret and select **Create**.
5. Share the generated invite with other participants.
6. To join someone else's room, paste their invite and select **Join**.

Participants need to use the same room invite to join the same virtual network. Keep room secrets and invite strings private if the network is intended to be private.

You can save a room to reconnect without entering its invite again.

## Building from source

### Requirements

- Rust toolchain (stable; edition 2024).
- Cargo.
- A C/C++ build toolchain and CMake.
- Linux development libraries required by Slint.

On Ubuntu/Debian, install the Linux build dependencies with:

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential \
  pkg-config \
  cmake \
  libfontconfig1-dev \
  libx11-dev \
  libxcb1-dev \
  libxkbcommon-dev \
  libwayland-dev \
  libegl1-mesa-dev \
  libudev-dev
```

### Build

Clone the repository and switch to the Twilight branch:

```bash
git clone https://github.com/Aledroc/GachiGloryHole.git
cd GachiGloryHole
git switch twilight
```

Build the release binary:

```bash
cargo build --release
```

The executable is written to:

```text
target/release/GachiGloryHole-twilight
```

To build using the lockfile in CI or a reproducible build environment:

```bash
cargo build --locked --release
```

This requires `Cargo.lock` to be present and committed.

## Automatic releases

The GitHub Actions workflow builds the application for Linux and Windows on x86_64 and ARM64.

To publish a new Twilight release:

1. Update the `version` field in `Cargo.toml`.
2. Commit and push the change to the `twilight` branch.
3. GitHub Actions reads the package version, builds the binaries, creates a `twilight-vX.Y.Z` tag, and publishes a GitHub Release.

Do not create the `twilight-vX.Y.Z` tag manually when using this workflow.

## Data and configuration

The application stores its local configuration and downloaded EasyTier binaries in the platform's local application data directory, under:

```text
GachiGloryHole-twilight/
├── config.json
└── bin/
    ├── easytier-core[.exe]
    └── easytier-cli[.exe]
```

The exact parent directory is selected using the operating system's standard local application-data location.

Saved room information is stored in `config.json`. Back up this file if you want to preserve your saved rooms when moving to another system.

## Networking and permissions

The application uses EasyTier to create the virtual network. EasyTier may require additional network permissions depending on the operating system and environment.

On Linux, the application checks and configures the required capabilities for the downloaded `easytier-core` binary. This may require administrator privileges during initial setup.

The application currently uses built-in EasyTier public peer addresses when no custom peers are supplied.

## Technology

- [Rust](https://www.rust-lang.org/)
- [Slint](https://slint.dev/) for the desktop UI
- [Tokio](https://tokio.rs/) for asynchronous process and task management
- [EasyTier](https://github.com/EasyTier/EasyTier) for virtual networking
- [GitHub Actions](https://github.com/features/actions) for cross-platform builds and releases

## License

GachiGloryHole Twilight is licensed under the PolyForm Noncommercial License 1.0.0.

You are free to use, study, modify, and redistribute this software for noncommercial purposes, provided you comply with the license terms.

Commercial use is not permitted without separate permission from the copyright holder.

See the LICENSE file for the full license text.
