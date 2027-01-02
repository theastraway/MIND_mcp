#!/usr/bin/env bash
# Lints components/mind exactly as PipedreamHQ/pipedream's pull-request-checks workflow does:
# their eslint config and plugin, findBadKeys, checkComponentAppProp and findDuplicateKeys.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UP="$ROOT/.upstream"
REF="${PIPEDREAM_REF:-master}"

if [ ! -d "$UP/.git" ]; then
  git clone --filter=blob:none --sparse --depth 1 --branch "$REF" \
    https://github.com/PipedreamHQ/pipedream.git "$UP"
  git -C "$UP" sparse-checkout set scripts .github
fi

cd "$UP"
# Install before copying the component in, so upstream's frozen lockfile still matches the workspace.
# Root dev dependencies only (eslint, the Pipedream plugin); the full monorepo is not needed.
rm -rf "$UP/components/mind"
pnpm install --frozen-lockfile --filter "." --ignore-scripts

# Fresh copy of the component into the upstream tree.
mkdir -p "$UP/components"
cp -R "$ROOT/components/mind" "$UP/components/mind"
rm -rf "$UP/components/mind/node_modules"

# The sparse clone leaves every other app as an empty dir (pnpm creates node_modules stubs),
# which findBadKeys/findDuplicateKeys report as errors. Only components/mind is under test.
find "$UP/components" -mindepth 1 -maxdepth 1 ! -name mind -exec rm -rf {} +

FILES=$(cd "$UP" && find components/mind -type f \( -name '*.mjs' -o -name 'package.json' \) | sort)
LIST=$(echo "$FILES" | paste -sd, -)

echo "== eslint (upstream config)"
# shellcheck disable=SC2086
pnpm exec eslint --max-warnings 0 $FILES

echo "== findBadKeys"
node scripts/findBadKeys.js "$LIST"

echo "== checkComponentAppProp"
node --no-warnings --experimental-loader ./scripts/version-strip-loader.mjs scripts/checkComponentAppProp.js "$LIST"

echo "== findDuplicateKeys"
node scripts/findDuplicateKeys.js

echo "upstream checks passed"
