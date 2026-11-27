#!/usr/bin/env bash
# remind installer — no sudo, idempotent, safe to re-run for upgrades.
# Never touches the database (~/.local/share/remind) except to let migrations run.
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB_DIR="${REMIND_LIB_DIR:-$HOME/.local/lib/remind}"
BIN_DIR="$HOME/.local/bin"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
CLAUDE_SKILL_DIR="$HOME/.claude/skills/remind"
CODEX_SKILL_DIR="$HOME/.codex/skills/remind"
MARKER="remind-managed-skill"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -ne 0 ]] || die "do not run as root; remind installs per-user"

# --- Node ------------------------------------------------------------------
resolve_node() {
  local n="${REMIND_NODE:-}"
  [[ -n $n ]] || n="$(command -v node || true)"
  [[ -n $n ]] || die "node not found on PATH (need Node >= 22.13 with node:sqlite)"
  # mise shims depend on cwd config; resolve to the real binary.
  if [[ $n == */mise/shims/node ]] && command -v mise >/dev/null; then
    n="$(mise which node 2>/dev/null || echo "$n")"
  fi
  # Prefer mise's stable "latest" symlink over a pinned version dir so upgrades don't break us.
  if [[ $n =~ ^(.*/mise/installs/node)/[^/]+/bin/node$ ]] && [[ -x "${BASH_REMATCH[1]}/latest/bin/node" ]]; then
    n="${BASH_REMATCH[1]}/latest/bin/node"
  fi
  echo "$n"
}
NODE="$(resolve_node)"
"$NODE" -e 'require("node:sqlite")' 2>/dev/null || die "$NODE lacks node:sqlite (need Node >= 22.13)"
say "Using node $("$NODE" --version) at $NODE"

# --- Build -----------------------------------------------------------------
cd "$SRC_DIR"
export PATH="$(dirname "$NODE"):$PATH"
if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules ]]; then
  say "Installing build dependencies"
  npm ci --no-audit --no-fund --loglevel=error
fi
say "Building"
npm run --silent build

# --- Library (staged, then swapped in) ---------------------------------------
say "Installing to $LIB_DIR"
mkdir -p "$(dirname "$LIB_DIR")"
STAGE="$LIB_DIR.new.$$"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -r dist libexec package.json README.md "$STAGE/"
chmod +x "$STAGE/libexec/"*.sh
rm -rf "$LIB_DIR.old"
[[ -d $LIB_DIR ]] && mv "$LIB_DIR" "$LIB_DIR.old"
mv "$STAGE" "$LIB_DIR"
rm -rf "$LIB_DIR.old"

# --- CLI wrapper -------------------------------------------------------------
mkdir -p "$BIN_DIR"
cat >"$BIN_DIR/remind.tmp" <<EOF
#!/bin/sh
# Installed by remind's install.sh
export REMIND_NODE_BIN="$NODE"
exec "$NODE" --disable-warning=ExperimentalWarning "$LIB_DIR/dist/src/cli/main.js" "\$@"
EOF
chmod +x "$BIN_DIR/remind.tmp"
mv -f "$BIN_DIR/remind.tmp" "$BIN_DIR/remind"
say "Installed $BIN_DIR/remind"
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) warn "$BIN_DIR is not on your PATH" ;; esac

# --- systemd user units -------------------------------------------------------
mkdir -p "$UNIT_DIR"
for unit in remind-tick.service remind-tick.timer; do
  sed -e "s|@NODE@|$NODE|g" -e "s|@LIBDIR@|$LIB_DIR|g" "systemd/$unit.in" >"$UNIT_DIR/$unit.tmp"
  mv -f "$UNIT_DIR/$unit.tmp" "$UNIT_DIR/$unit"
done
systemctl --user daemon-reload
systemctl --user enable --now remind-tick.timer >/dev/null
say "Enabled remind-tick.timer"

# --- Skills ------------------------------------------------------------------
install_skill() { # adapter dest_dir — SKILL.md = adapters/<adapter>/header.md + adapters/shared/skill-body.md
  local adapter=$1 dest=$2
  if [[ -e $dest/SKILL.md ]] && ! grep -q "$MARKER" "$dest/SKILL.md"; then
    warn "$dest/SKILL.md exists and was not installed by remind; leaving it alone"
    return
  fi
  if [[ -L $dest ]]; then warn "$dest is a symlink; leaving it alone"; return; fi
  mkdir -p "$dest"
  cat "adapters/$adapter/header.md" adapters/shared/skill-body.md >"$dest/SKILL.md.tmp" && mv -f "$dest/SKILL.md.tmp" "$dest/SKILL.md"
  say "Installed skill $dest/SKILL.md"
}
if [[ -d $HOME/.claude ]] || command -v claude >/dev/null; then
  install_skill claude-code "$CLAUDE_SKILL_DIR"
fi
if [[ -d $HOME/.codex ]] || command -v codex >/dev/null; then
  install_skill codex "$CODEX_SKILL_DIR"
fi

# --- Health check ------------------------------------------------------------
say "Running remind doctor"
"$BIN_DIR/remind" doctor ${REMIND_INSTALL_NO_NOTIFY:+--no-notify} || warn "doctor reported problems (see above)"
