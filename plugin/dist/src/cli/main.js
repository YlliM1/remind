#!/usr/bin/env node
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExitCode, RemindError, usage, invalid, notFound, envError } from '../core/errors.js';
import { detectGit, currentRepoRoot } from '../core/git.js';
import { ASSISTANTS, ASSISTANT_NAMES, detectMultiplexer, detectSession, isAssistant } from '../core/session.js';
import { planResume } from '../core/resume.js';
import { repoSummary } from '../core/repo-summary.js';
import { runConfigure } from './configure.js';
import { runLaunch, shArg, terminalLaunch } from '../platform/terminal.js';
import { herdrRunning, openInHerdr } from '../platform/herdr.js';
import { whichCommand } from '../platform/exec.js';
import { addTask, cancelTask, completeTask, queryTasks, removeTask, reopenTask, requireTask, rescheduleTask, snoozeTask, toView, findByTitle, } from '../core/tasks.js';
import { formatHuman, formatRelative, localTimeZone, nowInfo, parseTimeInput, resolveLocalWallTime, toLocalIso, } from '../core/time.js';
import { getMeta, openDb, setMeta } from '../storage/db.js';
import { dbPath, libDir } from '../platform/paths.js';
import { runDoctor } from '../platform/doctor.js';
import { createNotifier, supportsButtons } from '../notifier/index.js';
import { isOurProgramDir, runSetup, runUninstall } from '../platform/setup.js';
import { pluginAssistant, updateHint } from '../platform/update-check.js';
import { tick } from '../scheduler/tick.js';
import { checkLine, dim, renderPreview, taskDetail, taskLine, where, whenText } from './format.js';
import { previewNotification } from '../scheduler/messages.js';
import { getDisplaySeconds, getSnoozePresets, parseDisplaySeconds, parsePresetList, presetLabel, resolvePreset, setDisplaySeconds, setSnoozePresets, } from '../core/config.js';
const HELP = `remind — local, context-aware reminders for developers

Usage: remind <command> [options]   (every command accepts --json)

Commands:
  add <title> [--at TIME] [--context TEXT] [--file-ref PATH]... [--project NAME]
              [--branch NAME] [--commit SHA] [--repo-path DIR] [--no-git] [--cwd DIR]
  list        [--status open|done|cancelled|all] [--project NAME] [--repo]
              [--today] [--overdue] [--upcoming] [--from TIME] [--to TIME] [--limit N]
  show <task> [--preview]   (--preview: draw the notification as it will appear)
  done <task>...        reopen <task>...      cancel <task>...     delete <task>...
  reschedule <task>... <TIME|none>
  snooze <task>... <TIME>      (or: snooze <task>... --preset 15m|tomorrow)
  resume <task> [--print] [--with claude|codex|amp]
                        reopen the assistant conversation the reminder came from, in a
                        new terminal, with a briefing of what changed (--print: briefing only)
  configure             a few step-by-step questions for the main settings
  config [snooze <list>|snooze default|display <seconds>|session-summary on|off|update-check on|off|resume-with claude|codex|amp|auto|resume-mode continue|fork|resume-in auto|herdr|terminal]
                        show settings; set the snooze buttons, e.g. config snooze 10m,1h,3h,tomorrow
  due [--within +2h]    open tasks due now (or within a window)
  now [--local YYYY-MM-DDTHH:MM]
                        current local time, timezone and UTC offset; with --local,
                        also the DST-correct ISO string for that local wall time
  setup                 install the every-minute timer, the "remind" command and skills
                        (systemd on Linux, launchd on macOS, Task Scheduler on Windows)
  uninstall [--purge]   remove timer, command and skills; --purge also deletes reminders
  tick                  deliver due notifications (run every minute by the timer)
  doctor [--no-notify]  check installation health

TIME is either strict ISO 8601 with offset (2026-11-28T15:00:00+01:00) or relative:
+30m, +2h, +1d, +1w (d/w keep the local wall-clock time).

<task> is an id (12 or #12) or words from the title ("login bug"); words must match
exactly one task (open tasks, or done/cancelled ones for reopen).

Exit codes: 0 ok, 1 error, 2 bad usage/input, 3 not found, 4 invalid state, 5 environment,
6 ambiguous (title words matched several tasks).`;
const COMMON = {
    json: { type: 'boolean' },
    quiet: { type: 'boolean', short: 'q' },
    help: { type: 'boolean', short: 'h' },
};
function nowFromEnv() {
    const fake = process.env.REMIND_FAKE_NOW; // test-only
    if (fake) {
        const d = new Date(fake);
        if (Number.isNaN(d.getTime()))
            throw usage('invalid REMIND_FAKE_NOW');
        return d;
    }
    return new Date();
}
function emit(ctx, json, human) {
    if (ctx.json)
        process.stdout.write(JSON.stringify(json, null, 2) + '\n');
    else if (!ctx.quiet) {
        const h = human();
        if (h !== null)
            process.stdout.write(h + '\n');
    }
}
function parseId(s) {
    const m = /^#?(\d+)$/.exec(s.trim());
    if (!m)
        throw usage(`invalid task id "${s}"`);
    return Number(m[1]);
}
function parse(args, options) {
    try {
        return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
    }
    catch (e) {
        throw usage(e.message);
    }
}
/** Apply an operation to several ids; report per-id errors without aborting the rest. */
function multi(ctx, ids, verb, op, humanFor) {
    if (!ids.length)
        throw usage(`${verb}: at least one task id is required`);
    const tasks = [];
    const errors = [];
    let exit = ExitCode.OK;
    for (const id of ids) {
        try {
            tasks.push(toView(op(ctx.db(), id), ctx.now, ctx.tz));
        }
        catch (e) {
            if (!(e instanceof RemindError))
                throw e;
            errors.push({ id, code: e.code, message: e.message });
            if (exit === ExitCode.OK)
                exit = e.exitCode;
        }
    }
    if (ctx.json)
        emit(ctx, { ok: errors.length === 0, tasks, errors }, () => null);
    else {
        if (!ctx.quiet)
            for (const t of tasks)
                process.stdout.write(humanFor(t) + '\n');
        for (const e of errors)
            process.stderr.write(`remind: ${e.message}\n`);
    }
    return exit;
}
/** Stable JSON for the notification preview; `text` is a ready-to-paste drawing. */
function previewJson(row, tz, presets) {
    const n = previewNotification(row, tz, presets);
    if (n && !supportsButtons())
        n.actions = []; // Windows, and macOS without Remind.app, have no buttons yet
    return {
        will_notify: n !== null,
        summary: n?.summary ?? null,
        body: n?.body ?? null,
        urgency: n?.urgency ?? null,
        buttons: n?.actions.map((a) => a.label) ?? [],
        text: row.status !== "open"
            ? `(this task is ${row.status} — no notification will be sent)`
            : renderPreview(n),
    };
}
const SCOPE_STATUSES = { open: ["open"], closed: ["done", "cancelled"], all: [] };
/**
 * Positionals → task ids. All numbers (12, #12) are ids; otherwise the words are matched
 * against titles in the given scope and must identify exactly one task.
 */
function targets(ctx, pos, scope, verb) {
    if (!pos.length)
        throw usage(`usage: remind ${verb} <id|title words>...`);
    if (pos.every((p) => /^#?\d+$/.test(p.trim())))
        return pos.map(parseId);
    const query = pos.join(" ").trim();
    const matches = findByTitle(ctx.db(), query, SCOPE_STATUSES[scope]);
    if (matches.length === 1)
        return [matches[0].id];
    const what = scope === "open" ? "open task" : scope === "closed" ? "done or cancelled task" : "task";
    if (!matches.length)
        throw notFound(`no ${what} title matches "${query}"`);
    const shown = matches.slice(0, 8).map((t) => `#${t.id} ${t.title}`).join("; ");
    throw new RemindError("ambiguous", `"${query}" matches ${matches.length} tasks: ${shown} — use the id or more words`, {
        matches: matches.map((t) => ({ id: t.id, title: t.title, status: t.status, effective_local: toView(t, ctx.now, ctx.tz).effective_local })),
    });
}
/** For snooze/reschedule: trailing positional is the time, the rest identify tasks. */
function splitTargetsAndTime(ctx, pos, verb) {
    if (pos.length < 2)
        throw usage(`usage: remind ${verb} <id|title words>... <TIME>`);
    return { ids: targets(ctx, pos.slice(0, -1), "open", verb), time: pos.at(-1) };
}
const commands = {
    async add(args, ctx) {
        const { values: v, positionals } = parse(args, {
            at: { type: 'string' }, due: { type: 'string' }, context: { type: 'string' },
            'file-ref': { type: 'string', multiple: true }, project: { type: 'string' },
            branch: { type: 'string' }, commit: { type: 'string' }, 'repo-path': { type: 'string' },
            'no-git': { type: 'boolean' }, cwd: { type: 'string' },
            'no-session': { type: 'boolean' },
        });
        const title = positionals.join(' ');
        if (!title.trim())
            throw usage('usage: remind add <title> [--at TIME] [--context TEXT] ...');
        const at = v.at ?? v.due;
        const due = at ? parseTimeInput(at, ctx.now, ctx.tz) : null;
        if (due && due.getTime() < ctx.now.getTime() - 60_000) {
            throw invalid(`time ${toLocalIso(due, ctx.tz)} is in the past`);
        }
        const cwd = v.cwd ? path.resolve(v.cwd) : process.cwd();
        const g = v['no-git'] ? { repo_path: null, project_name: null, git_branch: null, git_commit: null } : detectGit(cwd);
        // Remember the assistant conversation this came from, so Resume can reopen it.
        const session = v['no-session'] ? null : detectSession();
        const mux = v['no-session'] ? null : detectMultiplexer();
        const row = addTask(ctx.db(), {
            title,
            context: v.context ?? null,
            fileRefs: v['file-ref'] ?? [],
            due,
            project: v.project ?? g.project_name,
            repoPath: v['repo-path'] ? path.resolve(v['repo-path']) : g.repo_path,
            branch: v.branch ?? g.git_branch,
            commit: v.commit ?? g.git_commit,
            ...(session ? { assistant: session.assistant, sessionId: session.session_id } : {}),
            ...(mux ? { multiplexer: mux.multiplexer, multiplexerRef: mux.ref } : {}),
        }, ctx.now);
        const t = toView(row, ctx.now, ctx.tz);
        const preview = previewJson(row, ctx.tz, getSnoozePresets(ctx.db()));
        emit(ctx, { ok: true, task: t, preview }, () => {
            const w = where(t);
            const when = t.due_at ? `due ${whenText(t, ctx.now, ctx.tz)} — ${t.due_local}` : 'no due date';
            return `Added #${t.id} "${t.title}" — ${when}${w ? ` · ${w}` : ''}\n${preview.text}`;
        });
        return ExitCode.OK;
    },
    list(args, ctx) {
        const { values: v } = parse(args, {
            status: { type: 'string' }, project: { type: 'string' }, repo: { type: 'boolean' },
            today: { type: 'boolean' }, overdue: { type: 'boolean' }, upcoming: { type: 'boolean' },
            from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'string' }, all: { type: 'boolean' },
        });
        const status = v.all ? 'all' : (v.status ?? 'open');
        if (!['open', 'done', 'cancelled', 'all'].includes(status))
            throw usage(`invalid --status "${status}"`);
        const opts = { status: status };
        if (v.project)
            opts.project = v.project;
        if (v.repo) {
            const root = currentRepoRoot(process.cwd());
            if (!root)
                throw usage('--repo: current directory is not inside a git repository');
            opts.repoPath = root;
        }
        if (v.today)
            opts.today = true;
        if (v.overdue)
            opts.overdue = true;
        if (v.upcoming)
            opts.upcoming = true;
        if (v.from)
            opts.from = parseTimeInput(v.from, ctx.now, ctx.tz);
        if (v.to)
            opts.to = parseTimeInput(v.to, ctx.now, ctx.tz);
        if (v.limit) {
            const n = Number(v.limit);
            if (!Number.isInteger(n) || n < 1)
                throw usage('--limit must be a positive integer');
            opts.limit = n;
        }
        const tasks = queryTasks(ctx.db(), opts, ctx.now, ctx.tz).map((t) => toView(t, ctx.now, ctx.tz));
        emit(ctx, { ok: true, count: tasks.length, tasks }, () => tasks.length ? tasks.map((t) => taskLine(t, ctx.now, ctx.tz)).join('\n') : dim('No matching tasks.'));
        return ExitCode.OK;
    },
    show(args, ctx) {
        const { values: v, positionals } = parse(args, { preview: { type: 'boolean' } });
        const ids = targets(ctx, positionals, "all", "show");
        if (ids.length !== 1)
            throw usage("usage: remind show <id|title words> [--preview]");
        const row = requireTask(ctx.db(), ids[0]);
        const t = toView(row, ctx.now, ctx.tz);
        const preview = previewJson(row, ctx.tz, getSnoozePresets(ctx.db()));
        emit(ctx, { ok: true, task: t, preview }, () => (v.preview ? preview.text : taskDetail(t, ctx.now, ctx.tz)));
        return ExitCode.OK;
    },
    done(args, ctx) {
        const { positionals } = parse(args, {});
        return multi(ctx, targets(ctx, positionals, "open", "done"), "done", (db, id) => completeTask(db, id, ctx.now), (t) => `Done #${t.id} "${t.title}"`);
    },
    reopen(args, ctx) {
        const { positionals } = parse(args, {});
        return multi(ctx, targets(ctx, positionals, "closed", "reopen"), "reopen", (db, id) => reopenTask(db, id, ctx.now), (t) => `Reopened #${t.id} "${t.title}" — ${whenText(t, ctx.now, ctx.tz)}`);
    },
    cancel(args, ctx) {
        const { positionals } = parse(args, {});
        return multi(ctx, targets(ctx, positionals, "open", "cancel"), "cancel", (db, id) => cancelTask(db, id, ctx.now), (t) => `Cancelled #${t.id} "${t.title}"`);
    },
    delete(args, ctx) {
        const { positionals } = parse(args, {});
        return multi(ctx, targets(ctx, positionals, "all", "delete"), "delete", (db, id) => removeTask(db, id), (t) => `Deleted #${t.id} "${t.title}"`);
    },
    reschedule(args, ctx) {
        const { positionals } = parse(args, {});
        const { ids, time } = splitTargetsAndTime(ctx, positionals, "reschedule");
        const when = time === 'none' ? null : parseTimeInput(time, ctx.now, ctx.tz);
        if (when && when.getTime() <= ctx.now.getTime())
            throw invalid(`time ${toLocalIso(when, ctx.tz)} is in the past`);
        return multi(ctx, ids, 'reschedule', (db, id) => rescheduleTask(db, id, when, ctx.now), (t) => `Rescheduled #${t.id} "${t.title}" — ${t.due_at ? `due ${whenText(t, ctx.now, ctx.tz)} — ${t.due_local}` : 'no due date'}`);
    },
    snooze(args, ctx) {
        const { values: v, positionals } = parse(args, { preset: { type: "string" } });
        let ids;
        let until;
        if (v.preset) {
            // Used by the notification buttons: a configured preset like 15m or tomorrow.
            ids = targets(ctx, positionals, "open", "snooze");
            until = resolvePreset(v.preset, ctx.now, ctx.tz);
        }
        else {
            const split = splitTargetsAndTime(ctx, positionals, "snooze");
            ids = split.ids;
            until = parseTimeInput(split.time, ctx.now, ctx.tz);
        }
        return multi(ctx, ids, 'snooze', (db, id) => snoozeTask(db, id, until, ctx.now), (t) => `Snoozed #${t.id} "${t.title}" until ${formatHuman(until, ctx.now, ctx.tz)} (${formatRelative(until, ctx.now)}) — ${t.snoozed_until_local}`);
    },
    resume(args, ctx) {
        const { values: v, positionals } = parse(args, { print: { type: "boolean" }, with: { type: "string" } });
        if (v.with && !isAssistant(v.with))
            throw usage("--with must be claude, codex or amp");
        // Prefer open reminders when matching by title; fall back to finished ones.
        let ids;
        try {
            ids = targets(ctx, positionals, "open", "resume");
        }
        catch (e) {
            if (!(e instanceof RemindError) || e.code !== "not_found")
                throw e;
            ids = targets(ctx, positionals, "all", "resume");
        }
        if (ids.length !== 1)
            throw usage("usage: remind resume <id|title words> [--print] [--with claude|codex|amp]");
        const task = requireTask(ctx.db(), ids[0]);
        const configured = getMeta(ctx.db(), "resume_with");
        // auto: the first installed assistant, in this order.
        const fallback = isAssistant(configured)
            ? configured
            : (ASSISTANTS.find((a) => whichCommand(a)) ?? "claude");
        const fork = getMeta(ctx.db(), "resume_mode") === "fork";
        const plan = planResume(task, ctx.now, ctx.tz, { ...(v.with ? { with: v.with } : {}), fallback, fork });
        const summary = {
            assistant: plan.assistant, resumed: plan.resumed, cwd: plan.cwd,
            session_id: plan.resumed ? task.session_id : null, note: plan.note,
        };
        if (v.print) {
            // For "resume …" inside an assistant chat: the briefing only, no new window.
            emit(ctx, { ok: true, task: toView(task, ctx.now, ctx.tz), ...summary, briefing: plan.prompt }, () => plan.prompt);
            return ExitCode.OK;
        }
        const name = ASSISTANT_NAMES[plan.assistant];
        const how = plan.resumed ? "continuing the conversation this reminder came from" : "new conversation with a briefing";
        // herdr: open a tab in the workspace the conversation ran in (resume-in auto|herdr|terminal).
        const resumeIn = getMeta(ctx.db(), "resume_in") ?? "auto";
        let herdrNote = null;
        if (resumeIn !== "terminal" && (resumeIn === "herdr" || task.multiplexer === "herdr") && herdrRunning()) {
            const command = [...plan.argv.slice(0, -1).map(shArg), '"$REMIND_BRIEFING"'].join(" ");
            const h = openInHerdr({
                workspace: task.multiplexer === "herdr" ? task.multiplexer_ref : null,
                cwd: plan.cwd,
                label: `remind: ${task.title.length > 30 ? task.title.slice(0, 29) + "…" : task.title}`,
                briefing: plan.prompt,
                command,
            });
            if (h.ok) {
                // No herdr window open: open the terminal attached to herdr so the new tab is visible.
                if (!h.attached) {
                    const l = terminalLaunch(plan.cwd, ["herdr"]);
                    if (l)
                        runLaunch(l);
                }
                emit(ctx, { ok: true, task: toView(task, ctx.now, ctx.tz), ...summary, opened_in: "herdr", herdr_pane: h.pane }, () => `Opening ${name} in a new herdr ${h.where} (${plan.cwd}) — ${how}`);
                return ExitCode.OK;
            }
            herdrNote = h.error; // fall back to a normal terminal window
        }
        const launch = terminalLaunch(plan.cwd, plan.argv);
        if (!launch)
            throw envError(`no terminal found to open; run it yourself in ${plan.cwd}: ${plan.manual}`);
        const r = runLaunch(launch);
        if (!r.ok)
            throw envError(`could not open a terminal: ${r.error}`);
        emit(ctx, { ok: true, task: toView(task, ctx.now, ctx.tz), ...summary, opened_in: "terminal", herdr_error: herdrNote }, () => `Opening ${name} in a new terminal (${plan.cwd}) — ${how}` +
            (plan.note && !plan.resumed ? `\n(${plan.note})` : "") +
            (herdrNote ? `\n(herdr: ${herdrNote})` : ""));
        return ExitCode.OK;
    },
    due(args, ctx) {
        const { values: v } = parse(args, { within: { type: 'string' } });
        // Window end is inclusive: "--within +2h" includes a task due exactly 2h from now.
        const end = v.within ? parseTimeInput(v.within, ctx.now, ctx.tz) : ctx.now;
        const to = new Date(end.getTime() + 1);
        const tasks = queryTasks(ctx.db(), { status: 'open', to }, ctx.now, ctx.tz).map((t) => toView(t, ctx.now, ctx.tz));
        emit(ctx, { ok: true, count: tasks.length, tasks }, () => tasks.length ? tasks.map((t) => taskLine(t, ctx.now, ctx.tz)).join('\n') : dim('Nothing due.'));
        return ExitCode.OK;
    },
    now(args, ctx) {
        const { values: v } = parse(args, { local: { type: 'string' } });
        const info = nowInfo(ctx.now, ctx.tz);
        if (v.local) {
            // Helper for assistants: attach the correct UTC offset (DST-aware) to a local wall time.
            const resolved = resolveLocalWallTime(v.local, ctx.tz);
            emit(ctx, { ok: true, ...info, resolved }, () => `${resolved.local_iso}  (${formatHuman(new Date(resolved.utc), ctx.now, ctx.tz)}, ${formatRelative(new Date(resolved.utc), ctx.now)})`);
            return ExitCode.OK;
        }
        emit(ctx, { ok: true, ...info }, () => `${info.now_local}  ${info.weekday}  ${info.timezone} (UTC${info.utc_offset})`);
        return ExitCode.OK;
    },
    async tick(args, ctx) {
        parse(args, {});
        const notifier = createNotifier();
        const r = await tick({
            db: ctx.db(),
            notifier,
            now: () => (process.env.REMIND_FAKE_NOW ? nowFromEnv() : new Date()),
            tz: ctx.tz,
            log: (m) => { if (!ctx.json && !ctx.quiet)
                process.stderr.write(`remind tick: ${m}\n`); },
            unsafeNoLock: process.env.REMIND_UNSAFE_NO_LOCK === '1',
        });
        emit(ctx, { ok: true, ...r }, () => null);
        // no-session / locked are normal outcomes: exit 0 so systemd doesn't flag the unit as failed.
        return ExitCode.OK;
    },
    config(args, ctx) {
        const { positionals } = parse(args, {});
        const [key, value] = positionals;
        if (key && !["snooze", "display", "session-summary", "update-check", "resume-with", "resume-mode", "resume-in"].includes(key))
            throw usage(`unknown setting "${key}" (available: snooze, display, session-summary, update-check, resume-with, resume-mode, resume-in)`);
        if (key === "session-summary" && value !== undefined) {
            if (value !== "on" && value !== "off")
                throw usage("session-summary must be on or off");
            setMeta(ctx.db(), "session_summary", value);
        }
        const sessionSummary = getMeta(ctx.db(), "session_summary") === "off" ? "off" : "on";
        if (key === "display" && value !== undefined) {
            setDisplaySeconds(ctx.db(), value === "default" ? null : parseDisplaySeconds(value));
        }
        const display = getDisplaySeconds(ctx.db());
        if (key === "resume-in" && value !== undefined) {
            if (!["auto", "herdr", "terminal"].includes(value))
                throw usage("resume-in must be auto, herdr or terminal");
            setMeta(ctx.db(), "resume_in", value);
        }
        const resumeIn = getMeta(ctx.db(), "resume_in") ?? "auto";
        if (key === "resume-mode" && value !== undefined) {
            if (value !== "continue" && value !== "fork")
                throw usage("resume-mode must be continue or fork");
            setMeta(ctx.db(), "resume_mode", value);
        }
        const resumeMode = getMeta(ctx.db(), "resume_mode") ?? "continue";
        if (key === "resume-with" && value !== undefined) {
            if (!isAssistant(value) && value !== "auto")
                throw usage("resume-with must be claude, codex, amp or auto");
            setMeta(ctx.db(), "resume_with", value);
        }
        const resumeWith = getMeta(ctx.db(), "resume_with") ?? "auto";
        let presets = getSnoozePresets(ctx.db());
        if (key === "snooze" && value !== undefined) {
            presets = setSnoozePresets(ctx.db(), value === "default" ? null : parsePresetList(positionals.slice(1).join(",")));
        }
        if (key === "update-check" && value !== undefined) {
            if (value !== "on" && value !== "off")
                throw usage("update-check must be on or off");
            setMeta(ctx.db(), "update_check", value);
        }
        const updateCheck = getMeta(ctx.db(), "update_check") === "off" ? "off" : "on";
        const buttons = presets.map(presetLabel);
        emit(ctx, { ok: true, snooze: presets, buttons, display_seconds: display, session_summary: sessionSummary, update_check: updateCheck, resume_with: resumeWith, resume_mode: resumeMode, resume_in: resumeIn }, () => `snooze        ${presets.join(",")}   (buttons: Done, ${buttons.join(", ")})\n` +
            `display       ${display}s   (how long a reminder stays on screen; missed ones stay until dismissed)\n` +
            `session-summary ${sessionSummary}   (new sessions in a repo mention its open reminders)\n` +
            `update-check  ${updateCheck}   (plugin: hint at session start when a newer version exists)\n` +
            `resume-with   ${resumeWith}   (assistant for reminders not created in a conversation)` + "\n" +
            `resume-mode   ${resumeMode}   (continue: same conversation; fork: a copy, original untouched; Amp always continues)` + "\n" +
            `resume-in     ${resumeIn}   (auto: herdr tab if the reminder was made in herdr, else a terminal window)`);
        return ExitCode.OK;
    },
    setup(args, ctx) {
        const { values: v } = parse(args, { "from-plugin": { type: "boolean" }, "if-installed": { type: "boolean" } });
        const r = runSetup({ fromPlugin: !!v["from-plugin"], ifInstalled: !!v["if-installed"] });
        if (v["if-installed"]) {
            // Runs from the plugin's SessionStart hook: print only when there is something to say.
            const lines = [];
            if (r.changed && r.steps[0])
                lines.push(r.steps[0]);
            // Read the opt-out without creating a database for someone who never set remind up.
            const optedOut = fs.existsSync(dbPath()) && getMeta(ctx.db(), "update_check") === "off";
            const hint = optedOut ? null : updateHint();
            if (hint)
                lines.push(hint);
            if (lines.length)
                emit(ctx, { ok: true, ...r, update_hint: hint }, () => lines.join("\n"));
            return ExitCode.OK;
        }
        emit(ctx, { ok: true, ...r }, () => [...r.steps.map((s) => `✓ ${s}`), ...r.warnings.map((w) => `! ${w}`), "", "Done. Check it with: remind doctor"].join("\n"));
        return ExitCode.OK;
    },
    uninstall(args, ctx) {
        const { values: v } = parse(args, { purge: { type: "boolean" } });
        const r = runUninstall({ purge: !!v.purge });
        emit(ctx, { ok: true, ...r }, () => r.steps.map((s) => `✓ ${s}`).join("\n"));
        return ExitCode.OK;
    },
    async configure(args, ctx) {
        parse(args, {});
        if (ctx.json)
            throw usage("configure is interactive; use remind config --json for scripts");
        const answers = process.stdin.isTTY ? undefined : fs.readFileSync(0, "utf8").split(/\r?\n/);
        await runConfigure(ctx.db(), process.stdout, answers);
        return ExitCode.OK;
    },
    /** Plugin SessionStart hook: refresh the install, update hint, this repo's open reminders. Never fails. */
    hook(args, ctx) {
        const { values: v, positionals } = parse(args, { cwd: { type: "string" } });
        if (positionals[0] !== "session-start")
            throw usage("usage: remind hook session-start [--cwd DIR]");
        const lines = [];
        try {
            const r = runSetup({ ifInstalled: true });
            if (r.changed && r.steps[0])
                lines.push(r.steps[0]);
        }
        catch { /* never block a session */ }
        try {
            // Plugin installed but remind never set up on this computer: reminders could not pop up.
            const assistant = pluginAssistant();
            if (assistant && !isOurProgramDir(libDir())) {
                lines.push(assistant === "claude"
                    ? "remind: the remind plugin is installed but not set up on this computer yet, so reminders can't pop up. " +
                        "In your first reply, tell the user once, briefly: run /remind:setup (a one-minute guided setup)."
                    : "remind: the remind plugin is installed but not set up on this computer yet, so reminders can't pop up. " +
                        "In your first reply, tell the user once, briefly: ask you to \"set up remind\" (a one-minute guided setup).");
            }
        }
        catch { /* never block a session */ }
        try {
            // Claude Code / Codex pass the session's folder as JSON on stdin.
            let cwd = v.cwd ?? process.cwd();
            if (!v.cwd && !process.stdin.isTTY) {
                try {
                    const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
                    if (typeof input.cwd === "string" && input.cwd)
                        cwd = input.cwd;
                }
                catch { /* no or non-JSON input */ }
            }
            // Read settings without creating a database for someone who never set remind up.
            const hasDb = fs.existsSync(dbPath());
            const setting = (k) => (hasDb ? getMeta(ctx.db(), k) : null);
            if (setting("update_check") !== "off") {
                const hint = updateHint();
                if (hint)
                    lines.push(hint);
            }
            if (hasDb && setting("session_summary") !== "off") {
                const summary = repoSummary(ctx.db(), cwd, ctx.now, ctx.tz);
                if (summary)
                    lines.push(summary);
            }
        }
        catch { /* never block a session */ }
        if (lines.length)
            emit(ctx, { ok: true, lines }, () => lines.join("\n"));
        return ExitCode.OK;
    },
    async doctor(args, ctx) {
        const { values: v } = parse(args, { 'no-notify': { type: 'boolean' } });
        let db;
        try {
            db = ctx.db();
        }
        catch (e) {
            const checks = [{ name: 'database', status: 'fail', detail: `${dbPath()}: ${e.message}` }];
            emit(ctx, { ok: false, checks }, () => checks.map((c) => checkLine(c)).join('\n'));
            return ExitCode.ENVIRONMENT;
        }
        const checks = await runDoctor(db, ctx.now, { notify: !v['no-notify'] });
        const ok = !checks.some((c) => c.status === 'fail');
        emit(ctx, { ok, checks }, () => checks.map(checkLine).join('\n'));
        return ok ? ExitCode.OK : ExitCode.ERROR;
    },
};
function version() {
    const here = path.dirname(fileURLToPath(import.meta.url));
    try {
        return JSON.parse(fs.readFileSync(path.resolve(here, '../../../package.json'), 'utf8')).version;
    }
    catch {
        return 'unknown';
    }
}
export async function main(argv) {
    // Everything remind creates (database, WAL files, scratch files) is private to the user.
    if (process.platform !== 'win32')
        process.umask(0o077);
    const json = argv.includes('--json');
    const cmdIndex = argv.findIndex((a) => !a.startsWith('-'));
    const cmd = cmdIndex >= 0 ? argv[cmdIndex] : undefined;
    const rest = cmdIndex >= 0 ? [...argv.slice(0, cmdIndex), ...argv.slice(cmdIndex + 1)] : argv;
    try {
        if (!cmd) {
            if (argv.includes('--version') || argv.includes('-v')) {
                process.stdout.write(version() + '\n');
                return 0;
            }
            process.stdout.write(HELP + '\n');
            return argv.includes('--help') || argv.includes('-h') ? 0 : ExitCode.USAGE;
        }
        if (cmd === 'help') {
            process.stdout.write(HELP + '\n');
            return 0;
        }
        if (cmd === 'version') {
            process.stdout.write(version() + '\n');
            return 0;
        }
        const handler = commands[cmd];
        if (!handler)
            throw usage(`unknown command "${cmd}" (see: remind --help)`);
        if (rest.includes('--help') || rest.includes('-h')) {
            process.stdout.write(HELP + '\n');
            return 0;
        }
        let db;
        const ctx = {
            now: nowFromEnv(),
            tz: localTimeZone(),
            json,
            quiet: rest.includes('--quiet') || rest.includes('-q'),
            db: () => {
                if (!db) {
                    try {
                        db = openDb(dbPath());
                    }
                    catch (e) {
                        throw new RemindError('environment', `cannot open database ${dbPath()}: ${e.message}`);
                    }
                }
                return db;
            },
        };
        try {
            return await handler(rest, ctx);
        }
        finally {
            db?.close();
        }
    }
    catch (e) {
        const err = e instanceof RemindError ? e : new RemindError('internal', e instanceof Error ? e.message : String(e));
        if (json)
            process.stdout.write(JSON.stringify({ ok: false, error: { code: err.code, message: err.message, ...(err.details ?? {}) } }, null, 2) + '\n');
        else
            process.stderr.write(`remind: ${err.message}\n`);
        if (!(e instanceof RemindError) && process.env.REMIND_DEBUG)
            console.error(e);
        return err.exitCode;
    }
}
const invokedDirectly = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
