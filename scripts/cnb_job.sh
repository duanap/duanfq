#!/bin/bash
set -eu
umask 077
channel="${PORTAL_CHANNEL_KEY:-}"
token="${CNB_TOKEN:-}"
unset CNB_TOKEN PORTAL_CHANNEL_KEY
TOOLS="$(mktemp -d)"
BUNDLE=node-v22.23.4-linux-x64
curl -fsSL "https://nodejs.org/dist/v22.23.4/$BUNDLE.tar.xz" -o "$TOOLS/$BUNDLE.tar.xz"
curl -fsSL https://nodejs.org/dist/v22.23.4/SHASUMS256.txt -o "$TOOLS/checksums"
(cd "$TOOLS" && grep -F "  $BUNDLE.tar.xz" checksums | sha256sum -c)
tar -xJf "$TOOLS/$BUNDLE.tar.xz" -C "$TOOLS"
export PATH="$TOOLS/$BUNDLE/bin:$PATH"
python -m pip install --disable-pip-version-check cryptography==46.0.3
git worktree add --detach "$TOOLS/source" "$(git rev-parse HEAD)"
cd "$TOOLS/source"
corepack pnpm install --frozen-lockfile
export CNB_TOKEN="$token"
if [ "$1" = probe ]; then
  python -B tests/cnb_probe.py
else
  PORTAL_CHANNEL_KEY="$channel" python -B scripts/cnb_assets.py
fi
