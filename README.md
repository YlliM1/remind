# remind

Local, context-aware reminders and saved tasks for developers who work with AI coding
assistants (Claude Code today, Codex too). A small TypeScript CLI on top of
`node:sqlite`, a systemd user timer, and desktop notifications. No cloud, no daemons of
its own, no runtime dependencies.

You talk to your assistant ("remind me at 3 to create tasks for this feature"); the
assistant's skill turns that into an exact `remind add … --at 2026-11-28T15:00:00+01:00`
call with a short, self-contained context summary and the current repo/branch/commit.
At 15:00 a notification pops up with **Done** and **Snooze 1h** buttons.

## Install / upgrade / uninstall

```bash
./install.sh            # build, install, enable timer, install skills, run doctor (safe to re-run)
./uninstall.sh          # removes everything; asks before deleting your data
./uninstall.sh --keep-data | --purge
```

Requirements: Node ≥ 22.13 (for `node:sqlite`), systemd user session, `notify-send`
(libnotify) and a notification server. No sudo.

## Usage

```bash
remind now --json                                   # clock info for assistants
remind now --json --local 2027-04-05T09:00          # DST-correct offset for a local time
remind add "Refactor UserCard props handling" --at +2h \
  --context "UserCard takes 9 loose props; collapse into a config object before adding variants." \
  --file-ref src/components/UserCard.tsx
remind add "Fix invoice total rounding" --at 2026-11-30T09:00:00+01:00
remind add "Look into flaky e2e login test"         # saved task, no notification
remind list                                         # open tasks, soonest first
remind list --today | --overdue | --upcoming | --repo | --project invogen
remind list --status done --from +0m --to +7d
remind show 12
remind done 12 13 ; remind reopen 12 ; remind cancel 14 ; remind delete 15
remind snooze 12 +1h
remind reschedule 12 2026-11-30T09:00:00+01:00     # or: reschedule 12 none
remind due --within +2h
remind doctor
```

Every command accepts `--json` (stable shape: `{"ok":true,…}` or
`{"ok":false,"error":{"code","message"}}`). Exit codes: 0 ok, 1 error, 2 bad usage/input,
3 not found, 4 invalid state, 5 environment.

**Time input** is deliberately strict — only ISO 8601 *with offset*
(`2026-11-28T15:00:00+01:00`, `…Z`) or relative `+30m`, `+2h`, `+1d`, `+1w`.
`m`/`h` are exact durations; `d`/`w` keep the local wall-clock time across DST.
Natural language is the assistant's job. Times are stored in UTC and shown in local time.

Context summaries are capped (1200 chars), code fences and obvious secrets (tokens, keys,
`password=…`, credentialed URLs) are rejected.

## How delivery works

```
remind-tick.timer (OnCalendar=minutely, Persistent=true, AccuracySec=10s)
  └─ remind-tick.service (oneshot) → remind tick
        1. lease lock in SQLite (overlapping ticks exit immediately)
        2. rows stuck in 'sending' > 5 min → 'failed' (+1 attempt)
        3. probe org.freedesktop.Notifications; unavailable → exit, claim nothing
        4. atomically claim due rows: pending/none/failed(<5 attempts) → 'sending' + claim token
        5. > 3 missed (due > 5 min ago) → one grouped notification, else individual
           "Missed – was due 15:00" (critical); current ones normal urgency
        6. 'sent' only after the server returned a notification id; else 'failed',
           attempts+1, error stored. Updates only touch rows still holding our token,
           so a snooze/reschedule during delivery wins.
```

Action buttons: each notification is sent by a tiny bash waiter
(`libexec/remind-notify-waiter.sh`) in its own transient unit
(`systemd-run --user`, `RuntimeMaxSec=12h`), so it outlives the oneshot tick and can run
`remind done` / `remind snooze +1h` when you click. The tick still waits for the server's
notification id before marking `sent`. If `systemd-run` is unavailable it falls back to a
plain notification without buttons.

Delivery is at-least-once: a crash *between* the server accepting a notification and the
DB update can cause one repeat (after the 5-minute stuck recovery). After 5 failed
attempts a reminder stops retrying; `remind doctor` and `remind list` (⚠) show it, and
`snooze`/`reschedule` re-arm it.

## Files

| What | Where |
|---|---|
| Database | `$XDG_DATA_HOME/remind/remind.db` (default `~/.local/share/remind/remind.db`, mode 0600, WAL) |
| Program | `~/.local/lib/remind/` |
| CLI wrapper | `~/.local/bin/remind` (pins the node binary found at install time) |
| Units | `~/.config/systemd/user/remind-tick.{service,timer}` |
| Claude Code skill | `~/.claude/skills/remind/SKILL.md` |
| Codex skill | `~/.codex/skills/remind/SKILL.md` (invoke with `$remind`) |
| Runtime scratch | `$XDG_RUNTIME_DIR/remind/` |

Env overrides: `REMIND_DB`, `REMIND_DATA_DIR`, `REMIND_NOTIFY_CMD` (replace notify-send),
`REMIND_ACTIONS=0` (no buttons), `REMIND_SESSION_CHECK=0`. Test-only:
`REMIND_FAKE_NOW`, `REMIND_UNSAFE_NO_LOCK`.

## Troubleshooting

- **First step:** `remind doctor` (sends a low-urgency test notification; `--no-notify` to skip).
- **Notifications don't show**
  - `notify-send test hi` from a terminal. If that fails, your notification server isn't
    running (Omarchy: the shell's notification plugin; elsewhere mako/dunst/swaync).
  - Do Not Disturb silences remind (app name `remind`), including critical ones. Check
    your notification centre/history.
  - `journalctl --user -u remind-tick.service -n 50` — look for `notifier unavailable`
    or `FAILED`.
  - `systemctl --user show-environment | grep DBUS` — if empty, remind falls back to
    `$XDG_RUNTIME_DIR/bus` by itself; nothing to configure.
  - `remind list --status all --json` → `notify_state`, `last_notify_error`.
- **Timer not running:** `systemctl --user status remind-tick.timer`;
  `systemctl --user enable --now remind-tick.timer`. The timer only runs while you are
  logged in (no linger), which is intended: reminders missed while logged out arrive as
  "missed" right after login.
- **Node moved/upgraded** (mise, nvm): re-run `./install.sh`.
- **Buttons do nothing / are missing:** the Done / Snooze buttons work while the
  notification is live (the pop-up, or until you close it). Once a card is closed or its
  pop-up times out, the waiter exits and the copy in the notification history has no
  working buttons — use `remind done <id>` / `remind snooze <id> +1h` (the id is in the
  body). `systemctl --user list-units 'remind-notify-*'` shows notifications still
  waiting for a click; `journalctl --user -u 'remind-notify-*'` shows what happened.
- **Dismissed notifications "come back":** on Omarchy, pressing × moves a card into the
  shell's notification *history* (kept 24 h, max 100) rather than deleting it; remind
  sent it once. remind's own housekeeping messages (doctor test, "Marked done",
  "Snoozed") are sent with the `transient` hint so they skip the history.
- **"+2m" timing:** relative times are truncated to the whole minute and the timer ticks
  each minute (`AccuracySec=10s`), so a reminder arrives within ~10 s of the minute shown.

## Development

```bash
npm install
npm test          # tsc build + node:test (unit tests incl. DST, tick state machine, multi-process concurrency)
```

Layout:

```
src/core/        time parsing/formatting, task service, sanitizing, git detection, errors
src/storage/     node:sqlite, migrations, queries
src/scheduler/   tick state machine, lease lock, notification messages
src/notifier/    Notifier interface, notify-send implementation, fake for tests
src/platform/    XDG paths, doctor (systemd checks)
src/cli/         argument parsing, output formatting
adapters/        assistant skills (shared body + per-assistant header)
systemd/         unit templates
libexec/         notification action waiter
```

### Adding an assistant adapter

1. Create `adapters/<assistant>/header.md` with that assistant's skill front-matter and
   any invocation notes. The body (`adapters/shared/skill-body.md`) holds the rules and the
   exact command reference; keep it assistant-neutral.
2. In `install.sh`, add an `install_skill <assistant> <dest-dir>` line guarded by a
   detection check; add the path to `uninstall.sh` and (optionally) a doctor check in
   `src/platform/doctor.ts`.

### Adding a distro / notification backend

- Notifications: implement `Notifier` (`src/notifier/types.ts`): `available()` must say
  whether a session exists, and `send()` may only return `ok:true` once the backend has
  confirmed acceptance. Select it in `src/cli/main.ts` (`tick`).
- Scheduling: the tick is scheduler-agnostic (`remind tick` is idempotent and
  lock-protected), so any periodic runner works — a launchd agent, cron
  `* * * * * remind tick --quiet`, etc. Add templates next to `systemd/` and an install
  branch.
