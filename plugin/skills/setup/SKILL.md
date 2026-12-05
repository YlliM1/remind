---
name: setup
description: Set up remind on this computer step by step — install the every-minute timer and the `remind` command (no admin rights), send a test notification, then ask the user a few quick preference questions. Use when the user runs /remind:setup or asks to set up, repair, reconfigure or update remind.
---

Guide the user through setup in four short steps. Keep every message brief.

**Plugin folder.** It is `${CLAUDE_PLUGIN_ROOT}`. If that still reads literally as
`${CLAUDE_PLUGIN_ROOT}` (not filled in, e.g. in Codex), use the folder two levels above this
SKILL.md (this file is `<plugin folder>/skills/setup/SKILL.md`). Below, `R` means
`node "<plugin folder>/dist/src/cli/main.js"`.

### Step 1 — Install

Run `R setup --from-plugin`.

- If `node` is missing or older than 22.13: stop; tell the user to install Node.js 22.13+
  (https://nodejs.org) and run setup again.
- If it fails with "Failed to connect to … bus", "Permission denied" or a similar error from
  systemctl / launchctl / schtasks, your sandbox blocked it: re-run the same command with
  sandbox escalation (ask the user to approve; it only writes inside their home folder).
- Tell the user in one line what was installed (from the ✓ lines) plus any `!` warnings.
- macOS: if a line says macOS now asks to allow notifications from "remind", tell the user to
  click **Allow** on that prompt before going on. If a warning says the Xcode Command Line
  Tools are missing, offer: run `xcode-select --install` (the user confirms Apple's install
  dialog), then run setup again — otherwise notifications fall back to Script Editor.

### Step 2 — Test notification

Run `R doctor`. It sends a plain "remind doctor" test notification (no buttons).
Ask: "Did a 'remind doctor' notification pop up?" If not, or if doctor shows ✗ lines, help
fix that first (each ✗ line says what to do) before going on.

### Step 3 — Preferences

Run `R config --json` to see the current values, then ask these questions. Recommended
option first; if the user has no opinion, keep the recommendation.
In Claude Code, use your question tool (multiple choice, one call, up to 4 questions; ask
question 5 in a second call). Elsewhere (e.g. Codex), ask all of them in ONE short message as
a numbered list, and accept "defaults" / "ok" as keeping every recommendation.

1. **Snooze buttons** (Done is always there): "1 hour, Tomorrow 9:00" (recommended) ·
   "15 min, 1 hour, Tomorrow 9:00" · "15 min, Tomorrow 9:00" · or their own list.
   → `R config snooze 1h,tomorrow` (or `15m,1h,tomorrow`, `15m,tomorrow`, or their list:
   1–4 of `Nm`, `Nh`, `Nd`, `Nw`, `tomorrow`)
2. **How long a reminder stays on screen**: 20 seconds (recommended) · 10 · 30.
   Missed reminders always stay until dismissed. → `R config display 20`
3. **Mention a repo's open reminders when a session starts there**: Yes (recommended) · No.
   → `R config session-summary on|off`
4. **Resume continues**: the same conversation (recommended) · a copy, leaving the original
   untouched. → `R config resume-mode continue|fork`
5. Only if `command -v herdr` succeeds — **Where Resume opens**: in herdr when the reminder
   was made in herdr, else a terminal window (recommended) · always herdr · always a
   terminal window. → `R config resume-in auto|herdr|terminal`

Apply only the answers that differ from the current values.

### Step 4 — Done

Show the final settings in 3–5 short lines (from `R config --json`), then suggest a first
try: "remind me in 2 minutes to test remind". Mention that they can change any of this later
by running /remind:setup again or `remind configure` in a terminal.

Notes per system:
- **Linux:** systemd user timer + notify-send. Reminders have Resume, Done and snooze buttons.
- **macOS:** launchd agent + Remind.app, a small notifier app setup builds with the Xcode
  Command Line Tools. macOS asks once to allow "remind"; reminders have Resume, Done and
  snooze buttons. Turned off in System Settings → Notifications → remind? doctor says so.
  Without the tools: Script Editor notifications (the user has to allow "Script Editor"),
  no buttons.
- **Windows:** Task Scheduler + Windows toasts. `remind` is added to the user PATH; a new
  terminal / session is needed before `remind` works there. No buttons yet.

Setup is safe to run again at any time (repair, upgrade or change preferences); it never
deletes reminders.
