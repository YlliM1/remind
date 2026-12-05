# remind

Tell your coding assistant *"remind me at 3 to fix the login bug"* and at 15:00 you get a
desktop notification saying what you were working on, and in which repo. Click **Resume**
to pick the conversation back up. Works with Claude Code, Codex and Amp on Linux, macOS and
Windows. Everything stays on your machine.

[![remind demo: ask Claude Code for a reminder, get a desktop notification, resume the conversation](demo/remind-demo.gif)](demo/remind-demo.mp4)

## Install

Needs Node.js 22.13+ and git.

**Claude Code** (recommended):

```
/plugin marketplace add YlliM1/remind
/plugin install remind@remind
/remind:setup
```

`/remind:setup` installs a timer and the `remind` command (no admin rights), sends a test
notification and asks a few preferences.

**Codex**: run `codex plugin marketplace add YlliM1/remind` and
`codex plugin add remind@remind`, then ask Codex to *"set up remind"* (approve it running
outside the sandbox). Start requests with `$remind`.

**Amp**: nothing extra. Amp uses Claude Code's skills, so it works once remind is set up
for Claude Code. Without Claude Code, use the manual install below.

**Without a plugin**:

```bash
git clone https://github.com/YlliM1/remind.git ~/Projects/remind
cd ~/Projects/remind && ./install.sh
```

On Windows (PowerShell), replace `./install.sh` with
`npm ci; npm run build; node dist/src/cli/main.js setup`. Open a new terminal afterwards.

Check it works with `remind doctor`. Codex and Claude Code share the same reminders, so set up
once per computer.

## Use

Just ask (in Codex, start with `$remind`):

- "remind me in 20 minutes to check the build"
- "remind me tomorrow to refactor this component"
- "save this bug for later"
- "what do I need to do today?"
- "snooze that 1h" · "mark the login bug done" · "push it to Monday"

The assistant shows a preview of each notification. When you open a repo, it mentions that
repo's open reminders. From a terminal: `remind add "Check the build" --at +20m`,
`remind list`, `remind done 12`, `remind --help`.

## How it works

- Reminders live in a local SQLite file. A timer (systemd, launchd or Task Scheduler) checks
  every minute and notifies you even when the assistant is closed. Reminders missed while
  the computer was off arrive when it's back.
- Notifications have **Resume**, **Done** and snooze buttons on Linux and macOS. Resume opens
  your terminal in the original conversation, with a summary of what changed since. On
  Windows, use `remind resume <task>` or ask the assistant.
- On macOS, setup builds a small `Remind.app` with the Xcode Command Line Tools
  (`xcode-select --install`), so macOS asks once to allow notifications from "remind".
  Without the tools, notifications come from Script Editor and have no buttons.

## Settings

Change them with `remind configure`, or one at a time:

| Command | What it does |
|---|---|
| `remind config snooze 15m,1h,tomorrow` | Snooze buttons (default `1h,tomorrow`) |
| `remind config display 30s` | How long notifications stay on screen (Linux, Windows) |
| `remind config resume-mode fork` | Resume in a copy of the conversation |
| `remind config resume-in herdr` | Where Resume opens: `auto`, `herdr` or `terminal` |
| `remind config session-summary off` | Don't mention reminders when a session starts |
| `remind config update-check off` | Don't check GitHub for new versions |

## Update and remove

- **Claude Code**: `claude plugin marketplace update remind`, then
  `claude plugin update remind@remind`, and restart. Or turn on auto-update in `/plugin`.
  The assistant tells you when a new version is out.
- **Codex**: `codex plugin marketplace upgrade remind`.
- **Manual install**: `git pull`, then run the install again.
- **Remove**: `/remind:uninstall` in Claude Code, `codex plugin remove remind@remind` in Codex,
  or `remind uninstall` (add `--purge` to delete your reminders too).

Something wrong? Run `remind doctor`.
