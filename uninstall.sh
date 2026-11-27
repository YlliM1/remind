#!/usr/bin/env bash
# remind uninstaller. Removes binary, units and skills; asks before deleting data.
#   --purge       also delete the database without asking
#   --keep-data   never delete the database (no prompt)
set -euo pipefail

LIB_DIR="${REMIND_LIB_DIR:-$HOME/.local/lib/remind}"
BIN="$HOME/.local/bin/remind"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
DATA_DIR="${REMIND_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/remind}"
MARKER="remind-managed-skill"

mode=ask
case "${1:-}" in
  --purge) mode=purge ;;
  --keep-data) mode=keep ;;
  "") ;;
  *) echo "usage: $0 [--purge|--keep-data]" >&2; exit 2 ;;
esac

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }

say "Stopping timer and pending notification waiters"
systemctl --user disable --now remind-tick.timer 2>/dev/null || true
systemctl --user stop remind-tick.service 2>/dev/null || true
systemctl --user stop 'remind-notify-*.service' 2>/dev/null || true

rm -f "$UNIT_DIR/remind-tick.service" "$UNIT_DIR/remind-tick.timer"
systemctl --user daemon-reload
systemctl --user reset-failed 'remind-*' 2>/dev/null || true
say "Removed systemd units"

if [[ -f $BIN ]] && grep -q "Installed by remind" "$BIN"; then rm -f "$BIN"; say "Removed $BIN"; fi
rm -rf "$LIB_DIR"
say "Removed $LIB_DIR"

for d in "$HOME/.claude/skills/remind" "$HOME/.codex/skills/remind"; do
  if [[ -f $d/SKILL.md ]] && grep -q "$MARKER" "$d/SKILL.md"; then
    rm -f "$d/SKILL.md"; rmdir "$d" 2>/dev/null || true
    say "Removed skill $d"
  fi
done

if [[ -d $DATA_DIR ]]; then
  if [[ $mode == ask ]]; then
    if [[ -t 0 ]]; then
      read -r -p "Delete your reminders database in $DATA_DIR? This cannot be undone. [y/N] " ans
      [[ $ans =~ ^[Yy]$ ]] && mode=purge || mode=keep
    else
      mode=keep
    fi
  fi
  if [[ $mode == purge ]]; then rm -rf "$DATA_DIR"; say "Deleted $DATA_DIR"
  else say "Kept your data in $DATA_DIR"; fi
fi
rm -rf "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/remind"
say "remind uninstalled"
