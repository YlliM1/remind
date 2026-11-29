#!/usr/bin/env bash
# remind installer for Linux/macOS without the Claude Code plugin.
# Builds, then runs `remind setup` (timer, command, skills). Safe to re-run; never deletes reminders.
# Windows: npm ci && npm run build && node dist/src/cli/main.js setup
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
[[ $EUID -ne 0 ]] || { echo "do not run as root; remind installs per user" >&2; exit 1; }
command -v node >/dev/null || { echo "node not found (need Node.js 22.13+)" >&2; exit 1; }
if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules ]]; then
  npm ci --no-audit --no-fund --loglevel=error
fi
npm run --silent build
node dist/src/cli/main.js setup
"$HOME/.local/bin/remind" doctor ${REMIND_INSTALL_NO_NOTIFY:+--no-notify} || true
