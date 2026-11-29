#!/bin/sh
# Deploy the repo to a Sprite: tar (no node_modules/data/.git), push, unpack to ~/closed-door, npm install.
# Usage: scripts/deploy.sh <sprite-name> [org]
set -eu
SPRITE="${1:?sprite name}"
ORG="${2:-odunayo}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARBALL="$(mktemp -d)/closed-door.tgz"
COPYFILE_DISABLE=1 tar -C "$ROOT" --exclude=node_modules --exclude=data --exclude=.git --exclude='*.sqlite*' --exclude=.DS_Store --exclude='.env*' -czf "$TARBALL" .
sprite file push -p -o "$ORG" -s "$SPRITE" "$TARBALL" /tmp/closed-door.tgz
sprite exec --no-stdin -o "$ORG" -s "$SPRITE" -- sh -c '
  set -e
  mkdir -p ~/closed-door && tar -C ~/closed-door -xzf /tmp/closed-door.tgz && rm /tmp/closed-door.tgz
  cd ~/closed-door && npm install --no-audit --no-fund --loglevel=error >/dev/null && echo "deployed $(node -v) $(date -u +%H:%M:%SZ)"
'
