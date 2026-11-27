# remind

Tell Claude Code (or Codex) *"remind me at 3 to fix the login bug"* and you get a
desktop notification at 15:00, with what you were working on and in which repo.
Everything stays on your machine.

## Setup

Needs Linux with systemd, Node 22.13+ and `notify-send`.

```bash
git clone https://github.com/YlliM1/remind.git ~/Projects/remind
cd ~/Projects/remind
./install.sh
```

Check it works:

```bash
remind doctor
```

Re-run `./install.sh` after `git pull` to update. `./uninstall.sh` removes it and asks
before deleting your reminders.

## Use

In Claude Code, just ask. In Codex, start with `$remind`.

- "remind me in 20 minutes to check the build"
- "remind me tomorrow to refactor this component"
- "save this bug for later"
- "what do I need to do today?"
- "snooze that 1h" / "mark 12 done" / "push it to Monday"

After saving a reminder, the assistant shows a preview of the notification you'll get.

Or from the terminal:

```bash
remind add "Check the build" --at +20m
remind list
remind done 12              # or by title words: remind done login bug
remind --help
```

## How it works

- `install.sh` puts a `remind` command in `~/.local/bin` and installs a skill for Claude
  Code and Codex. The skill turns what you say into `remind` commands.
- Reminders are saved in one SQLite file: `~/.local/share/remind/remind.db`.
- A systemd timer checks every minute and sends a notification for anything due, with
  **Done** and snooze buttons (default 15m, 1h, tomorrow 9:00 — change with
  `remind config snooze 10m,2h,tomorrow`). It works even when the assistant is closed.
- Each reminder notifies once. If your laptop was asleep or off, you get them as
  "missed" when you're back.

Not working? Run `remind doctor`.
