import { createInterface } from 'node:readline/promises';
import { getMeta, setMeta } from '../storage/db.js';
import { getDisplaySeconds, getSnoozePresets, parsePresetList, presetLabel, setDisplaySeconds, setSnoozePresets, } from '../core/config.js';
import { herdrInstalled } from '../platform/herdr.js';
export function configureQuestions(db) {
    return [
        {
            title: 'Snooze buttons on notifications',
            why: 'Done is always there; these are the snooze choices next to it.',
            choices: [
                { label: '1 hour, Tomorrow 9:00', value: '1h,tomorrow' },
                { label: '15 min, 1 hour, Tomorrow 9:00', value: '15m,1h,tomorrow' },
                { label: '15 min, Tomorrow 9:00', value: '15m,tomorrow' },
            ],
            current: () => getSnoozePresets(db).join(','),
            apply: (v) => { setSnoozePresets(db, parsePresetList(v)); },
            custom: {
                prompt: 'Your own, comma-separated (e.g. 10m,2h,tomorrow)',
                validate: (raw) => parsePresetList(raw).join(','),
            },
        },
        {
            title: 'How long a reminder stays on screen',
            why: 'Missed reminders always stay until you dismiss them.',
            choices: [
                { label: '10 seconds', value: '10' },
                { label: '20 seconds', value: '20' },
                { label: '30 seconds', value: '30' },
            ],
            current: () => String(getDisplaySeconds(db)),
            apply: (v) => { setDisplaySeconds(db, Number(v)); },
        },
        {
            title: 'Mention a repo\'s open reminders when you start a session there',
            why: 'The assistant lists them in a line or two and offers to resume one.',
            choices: [
                { label: 'Yes', value: 'on' },
                { label: 'No', value: 'off' },
            ],
            current: () => (getMeta(db, 'session_summary') === 'off' ? 'off' : 'on'),
            apply: (v) => setMeta(db, 'session_summary', v),
        },
        {
            title: 'Resume: which conversation to continue',
            why: 'Resume reopens the assistant conversation a reminder was created in.',
            choices: [
                { label: 'The same conversation', value: 'continue' },
                { label: 'A copy (the original stays untouched)', value: 'fork' },
            ],
            current: () => (getMeta(db, 'resume_mode') === 'fork' ? 'fork' : 'continue'),
            apply: (v) => setMeta(db, 'resume_mode', v),
        },
        {
            title: 'Resume: where it opens',
            why: 'herdr is installed on this computer.',
            choices: [
                { label: 'In herdr when the reminder was made in herdr, else a terminal window', value: 'auto' },
                { label: 'Always in herdr', value: 'herdr' },
                { label: 'Always a terminal window', value: 'terminal' },
            ],
            current: () => getMeta(db, 'resume_in') ?? 'auto',
            apply: (v) => setMeta(db, 'resume_in', v),
            when: () => herdrInstalled(),
        },
    ];
}
/**
 * In a terminal the questions are interactive. Without one (scripts, tests) the answers are
 * taken from `answers` in order; when they run out, Enter (keep current) is assumed.
 */
export async function runConfigure(db, out = process.stdout, answers) {
    const rl = answers ? null : createInterface({ input: process.stdin, output: out });
    const ask = async (prompt) => {
        if (rl)
            return rl.question(prompt);
        const a = answers.shift() ?? "";
        out.write(prompt + a + "\n");
        return a;
    };
    const say = (s) => out.write(s + '\n');
    try {
        say('remind — a few quick choices. Press Enter to keep the one marked (current).\n');
        const questions = configureQuestions(db).filter((q) => !q.when || q.when());
        let step = 0;
        for (const q of questions) {
            step++;
            const cur = q.current();
            say(`${step}/${questions.length}  ${q.title}`);
            say(`     ${q.why}`);
            q.choices.forEach((c, i) => say(`     ${i + 1}) ${c.label}${c.value === cur ? '  (current)' : ''}`));
            const customNo = q.custom ? q.choices.length + 1 : 0;
            if (q.custom)
                say(`     ${customNo}) ${q.custom.prompt}${q.choices.some((c) => c.value === cur) ? '' : `  (current: ${cur})`}`);
            for (;;) {
                const ans = (await ask('     > ')).trim();
                if (ans === '')
                    break;
                const n = Number(ans);
                if (Number.isInteger(n) && n >= 1 && n <= q.choices.length) {
                    q.apply(q.choices[n - 1].value);
                    break;
                }
                if (q.custom && n === customNo) {
                    const raw = (await ask('     your choice: ')).trim();
                    try {
                        q.apply(q.custom.validate(raw));
                        break;
                    }
                    catch (e) {
                        say(`     ${e.message}`);
                        continue;
                    }
                }
                say(`     Please type a number from 1 to ${customNo || q.choices.length}, or press Enter.`);
            }
            say('');
        }
        const snooze = getSnoozePresets(db).map(presetLabel).join(', ');
        say('Saved. Your settings:');
        say(`  buttons:  Done, ${snooze} (plus Resume on Linux)`);
        say(`  display:  ${getDisplaySeconds(db)} s`);
        say(`  session reminders: ${getMeta(db, 'session_summary') === 'off' ? 'off' : 'on'}`);
        say(`  resume:   ${getMeta(db, 'resume_mode') === 'fork' ? 'in a copy' : 'same conversation'}${herdrInstalled() ? `, opens: ${getMeta(db, 'resume_in') ?? 'auto'}` : ''}`);
        say('Change any of this later with: remind configure  (or remind config)');
    }
    finally {
        rl?.close();
    }
}
