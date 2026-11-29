---
name: setup
description: Set up remind on this computer so reminders pop up as desktop notifications (installs a per-user every-minute timer and the `remind` command; no admin rights). Use when the user runs /remind:setup or asks to set up, repair or update remind.
---

Set up remind for the user. Run exactly:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" setup --from-plugin
```

- If `node` is missing or older than 22.13, stop and tell the user to install Node.js 22.13+
  (https://nodejs.org), then run /remind:setup again.
- Report the ✓ lines briefly (what was installed where) and any `!` warnings.

Then check it works:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/src/cli/main.js" doctor
```

This sends a plain test notification (no buttons). Ask the user whether "remind doctor"
popped up, and
summarise any ✗ / ! lines with the fix each line suggests.

Notes per system:
- **Linux:** systemd user timer + notify-send. Notifications have Done/Snooze buttons.
- **macOS:** launchd agent. The first notification may ask to allow notifications for
  "Script Editor" (System Settings → Notifications). No buttons.
- **Windows:** Task Scheduler + Windows toasts. `remind` is added to the user PATH; a new
  terminal / Claude Code session is needed before `remind` works there. No buttons.

Setup is safe to run again at any time (repair or upgrade); it never deletes reminders.
