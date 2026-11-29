---
name: uninstall
description: Remove remind's timer, command and skills from this computer. Use only when the user runs /remind:uninstall or explicitly asks to uninstall remind.
disable-model-invocation: true
---

1. Ask the user one question: keep their saved reminders, or delete them permanently?
2. Keep (default):
   `node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" uninstall`
   Delete (only if they clearly said so):
   `node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" uninstall --purge`
3. Report what was removed, then tell them to finish with `/plugin uninstall remind@remind`
   to remove the plugin itself.
