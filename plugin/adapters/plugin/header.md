---
name: remind
description: Create, list, snooze, reschedule and complete reminders and saved tasks with the local `remind` CLI. Use when the user says "remind me…", "save this (bug/idea/task) for later", "what do I need to do today", "show my tasks/reminders", "mark N done", "snooze that", "push X to Monday", or asks about pending/overdue tasks for this repo.
---

> **Plugin folder:** `${CLAUDE_PLUGIN_ROOT}` (if that is not filled in, e.g. in Codex, it is
> the folder two levels above this SKILL.md).
>
> **Not set up yet?** If the shell says `remind` is not found, remind has not been set up on
> this computer, so reminders would be saved but never pop up. Before doing the user's
> request, offer the guided setup in one short line ("remind isn't set up yet — set it up
> now? It takes a minute."). If they agree, follow the setup skill exactly:
> `<plugin folder>/skills/setup/SKILL.md` (the same as `/remind:setup`), then continue with
> their request. If they decline, run the commands below as
> `node "<plugin folder>/dist/src/cli/main.js" …` instead of `remind …`, and say once that
> reminders won't pop up until setup is done.
