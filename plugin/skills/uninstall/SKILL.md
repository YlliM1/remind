---
name: uninstall
description: Remove remind's timer, command and skills from this computer. Use only when the user runs /remind:uninstall or explicitly asks to uninstall remind.
disable-model-invocation: true
---

**Plugin folder:** `${CLAUDE_PLUGIN_ROOT}`. If that still reads literally (not filled in, e.g. in
Codex), use the folder two levels above this SKILL.md instead.

1. Ask the user one question: keep their saved reminders, or delete them permanently?
2. Keep (default):
   `node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" uninstall`
   Delete (only if they clearly said so):
   `node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" uninstall --purge`
3. Report what was removed, then tell them to finish by removing the plugin itself:
   `/plugin uninstall remind@remind` in Claude Code, or `codex plugin remove remind@remind` for Codex.
