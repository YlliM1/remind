#!/usr/bin/env bash
# remind uninstaller for Linux/macOS. Removes timer, command and skills.
#   --purge       also delete your reminders without asking
#   --keep-data   keep your reminders without asking
set -euo pipefail
REMIND="$HOME/.local/bin/remind"
[[ -x $REMIND ]] || REMIND="node $(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/dist/src/cli/main.js"
mode=${1:-ask}
if [[ $mode == ask ]]; then
  if [[ -t 0 ]]; then
    read -r -p "Also delete your saved reminders? This cannot be undone. [y/N] " ans
    [[ $ans =~ ^[Yy]$ ]] && mode=--purge || mode=--keep-data
  else
    mode=--keep-data
  fi
fi
if [[ $mode == --purge ]]; then $REMIND uninstall --purge; else $REMIND uninstall; fi
