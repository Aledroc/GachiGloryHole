#!/usr/bin/env bash
set -e

PORT="${PORT:-10178}"
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

if [ ! -f "./easytier-core" ]; then
  echo "Downloading latest EasyTier for Linux x86_64..."
  URL=$(curl -fsSL https://api.github.com/repos/EasyTier/EasyTier/releases/latest \
    | grep -oE 'https://[^"]+easytier-linux-x86_64-[^"]+\.zip' | head -n 1)
  if [ -z "$URL" ]; then
    echo "Failed to find EasyTier release URL"
    exit 1
  fi
  curl -fL "$URL" -o easytier.zip
  unzip -o -j easytier.zip "*/easytier-core" -d "$DIR"
  rm -f easytier.zip
  chmod +x ./easytier-core
fi

echo "Starting GachiGloryHole EasyTier relay on tcp/udp port $PORT..."
exec ./easytier-core \
  -l "tcp://0.0.0.0:$PORT" \
  -l "udp://0.0.0.0:$PORT" \
  --multi-thread \
  --no-tun
