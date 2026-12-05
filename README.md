# remind

Tell Claude Code (or Codex, or Amp) *"remind me at 3 to fix the login bug"* and you get a
desktop notification at 15:00, with what you were working on and in which repo.
Everything stays on your machine. Works on Linux, macOS and Windows.

[![remind demo: ask Claude Code for a reminder, get a desktop notification, resume the conversation](demo/remind-demo.gif)](demo/remind-demo.mp4)

## Setup

Needs Node.js 22.13+ and git.

**Claude Code plugin** (recommended) — in Claude Code:

```
/plugin marketplace add YlliM1/remind
/plugin install remind@remind
/remind:setup
```

Forgot `/remind:setup`? The next session reminds you, and asking for a reminder before
setup offers to run it first.

`/remind:setup` walks you through it step by step: it installs the every-minute timer and
the `remind` command, sends a test notification, then asks a few quick choices (snooze
buttons, how long reminders stay on screen, …). To update, refresh the marketplace first (otherwise Claude Code keeps
saying "On latest version"), then update the plugin, in a terminal:

```bash
claude plugin marketplace update remind
claude plugin update remind@remind
```

and restart Claude Code.

Or turn on auto-update for the `remind` marketplace in `/plugin`. The next session refreshes
the installed program. You don't have to remember to check: once a day, at the start of a
session, remind looks at GitHub and the assistant tells you when a newer version exists
(`remind config update-check off` to turn that off).
The repository is private: the machine needs git access to it (e.g. `gh auth login`
and `gh auth setup-git`). Remove with `/remind:uninstall`.

**Without the plugin — Linux / macOS**

```bash
git clone https://github.com/YlliM1/remind.git ~/Projects/remind
cd ~/Projects/remind
./install.sh
```

**Without the plugin — Windows** (PowerShell)

```powershell
git clone https://github.com/YlliM1/remind.git $HOME\Projects\remind
cd $HOME\Projects\remind
npm ci; npm run build; node dist/src/cli/main.js setup; node dist/src/cli/main.js configure
```

Then open a new terminal and check it works (sends a test notification):

```bash
remind doctor
```

`install.sh` asks the same quick choices at the end; change them any time with
`remind configure`.

To update: `git pull`, then run the setup again. To remove: `remind uninstall`
(add `--purge` to also delete your reminders).

**Codex plugin** — in a terminal:

```bash
codex plugin marketplace add YlliM1/remind
codex plugin add remind@remind
```

Then, in a new Codex session, ask it to *"set up remind"* (this runs the plugin's setup
skill; approve it when Codex asks to run outside its sandbox — setup has to register the
timer). Skip this step if remind is already set up on the machine, e.g. from Claude Code:
both assistants share the same reminders. Update with
`codex plugin marketplace upgrade remind`; remove with `codex plugin remove remind@remind`.

Without the Codex plugin, any setup above also gives Codex the remind skill
(`~/.codex/skills/remind`). Either way, start your request with `$remind`:

```
$remind remind me in 20 minutes to check the build
```

**Amp** — no plugin needed. Amp loads Claude Code's skills, so if remind is set up for
Claude Code on this computer (plugin or not), Amp already has it. Without Claude Code, run
any setup above with Amp installed: it puts the skill in `~/.config/agents/skills/remind`.
`remind doctor` shows an `amp` line either way. Reminders made in Amp remember their thread,
and **Resume** continues it (`amp threads continue <id>`) with the briefing as the first
message. Limits: Amp has no "continue in a copy", so `resume-mode fork` does not apply; a
thread Amp has archived has to be unarchived first (Amp says how); there is no
session-start summary or update hint in Amp (those need a plugin hook); on Windows Amp
opens without the briefing.

## Use

In Claude Code and Amp, just ask. In Codex, start with `$remind`.

- "remind me in 20 minutes to check the build"
- "remind me tomorrow to refactor this component"
- "save this bug for later"
- "what do I need to do today?"
- "snooze that 1h" / "mark the login bug done" / "push it to Monday"

After saving a reminder, the assistant shows a preview of the notification you'll get.
When you start a new session in a repo, the assistant mentions that repo's open reminders
(overdue first) and offers to resume one (`remind config session-summary off` to stop it).

Or from the terminal:

```bash
remind add "Check the build" --at +20m
remind list
remind done 12              # or by title words: remind done login bug
remind --help
```

## How it works

- Setup installs a `remind` command and a skill for Claude Code, Codex and Amp. The skill
  turns what you say into `remind` commands.
- Reminders are saved in one local SQLite file.
- A timer runs every minute (systemd on Linux, launchd on macOS, Task Scheduler on
  Windows) and sends a notification for anything due — even when the assistant is closed.
- On Linux and macOS, notifications have **Resume**, **Done** and snooze buttons (default 1h and
  tomorrow 9:00 — change with `remind config snooze 15m,1h,tomorrow`). **Resume** opens
  your terminal and continues the assistant conversation the reminder came from, with a
  short summary of what changed since (`remind config resume-mode fork` to continue in a
  copy instead). Reminders made inside [herdr](https://herdr.dev) resume in a new tab of the
  same herdr workspace (`remind config resume-in auto|herdr|terminal`). On Windows
  there are no buttons yet: use `remind resume <task>`
  or ask the assistant to "resume …".
- On macOS, setup builds a small background app, `Remind.app`, from source with the Xcode
  Command Line Tools (`xcode-select --install` if you don't have them; git usually installed
  them already). macOS then asks once to allow notifications from **remind**, with no Script
  Editor step, and the buttons work. Its reminders stay on screen until you dismiss them
  (switch to banners in System Settings → Notifications → remind). Without the tools, remind
  falls back to Script Editor notifications without buttons.
- On Linux and Windows, reminders stay on screen for 20 seconds (`remind config display 30s` to change it);
  missed ones stay until you dismiss them.
- Each reminder notifies once. If your computer was asleep or off, you get them as
  "missed" when you're back.

Not working? Run `remind doctor`.
