#!/usr/bin/env bash
# Copy the MIND nodes and credential into a Flowise checkout.
# Usage: scripts/install.sh /path/to/Flowise
set -euo pipefail

FLOWISE_DIR="${1:-}"
if [ -z "$FLOWISE_DIR" ] || [ ! -d "$FLOWISE_DIR/packages/components" ]; then
    echo "Usage: $0 /path/to/Flowise  (the folder that contains packages/components)" >&2
    exit 1
fi

HERE="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$FLOWISE_DIR/packages/components"

mkdir -p "$DEST/nodes/memory/MIND" "$DEST/nodes/tools/MIND"
cp "$HERE/credentials/MINDApi.credential.ts" "$DEST/credentials/"
cp "$HERE/src/mindUtils.ts" "$DEST/src/"
cp "$HERE"/nodes/memory/MIND/* "$DEST/nodes/memory/MIND/"
cp "$HERE"/nodes/tools/MIND/* "$DEST/nodes/tools/MIND/"

echo "MIND nodes copied into $DEST"
echo "Next: cd $FLOWISE_DIR && pnpm install && pnpm build && pnpm start"
