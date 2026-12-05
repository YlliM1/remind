// Records the README demo: drives demo.html with Playwright, captures it with a CDP
// screencast and stitches the frames into an mp4 with ffmpeg.
//
// Re-record (playwright is not a project dependency, install it next to this file):
//   cd demo && npm i --no-save playwright && node record.mjs remind-demo.mp4
// Needs ffmpeg and a Chromium at /usr/bin/chromium. Make the README GIF from the mp4 with:
//   ffmpeg -i remind-demo.mp4 -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" remind-demo.gif
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const here = path.dirname(new URL(import.meta.url).pathname);
const out = process.argv[2] || path.join(here, 'remind-demo.mp4');
const framesDir = path.join(here, 'frames');
fs.rmSync(framesDir, { recursive: true, force: true });
fs.mkdirSync(framesDir);

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();
await page.goto('file://' + path.join(here, 'demo.html'));
await page.evaluate(() => document.fonts.ready);

const cdp = await ctx.newCDPSession(page);
const frames = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const f = path.join(framesDir, `${String(frames.length).padStart(5, '0')}.jpg`);
  fs.writeFileSync(f, Buffer.from(data, 'base64'));
  frames.push({ f, t: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });

// keep the screencast emitting frames during static moments
await page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:.01'; document.body.appendChild(d); let i = 0; setInterval(() => { d.style.background = i++ % 2 ? '#000' : '#010101'; }, 33); });

const demo = (fn, ...a) => page.evaluate(([fn, a]) => window.demo[fn](...a), [fn, a]);
const wait = (ms) => page.waitForTimeout(ms);
const move = async (sel, steps = 30, dx = 0.5, dy = 0.5) => {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width * dx, b.y + b.height * dy, { steps });
};

// ── title
await page.mouse.move(1000, 600);
await wait(2200);
await demo('hideTitle');
await wait(800);

// ── scene 1: ask in plain words
await demo('caption', 1, 'Just ask Claude Code in plain words');
await move('#in1', 35, 0.1);
await page.mouse.down(); await page.mouse.up();
await wait(300);
const ask = "remind me at 3 to fix the login redirect loop — it's the SameSite cookie in the OAuth callback";
await page.locator('#in1').pressSequentially(ask, { delay: 38 });
await wait(400);
await page.keyboard.press('Enter');
await page.mouse.move(1150, 640, { steps: 20 });
await demo('caption', 2, 'It saves the task with repo, branch and context');
await demo('scene1Reply', ask);
await demo('caption', 3, 'And shows exactly what the notification will look like');
await wait(3200);

// ── time lapse
await demo('hideCaption');
await demo('lapse');

// ── notification
await demo('showNotif');
await demo('caption', 4, 'At 15:00 a desktop notification arrives — even if Claude is closed');
await wait(2400);
await move('#b-done', 30);
await wait(500);
await move('#b-resume', 18);
await wait(700);
await demo('caption', 5, 'Resume reopens the original conversation');
await wait(900);
await page.click('#b-resume');
await wait(250);
await demo('hideNotif');
await demo('scene2Resume');
await page.mouse.move(1150, 650, { steps: 20 });
await wait(3500);

// ── scene 3: what's on today
await demo('caption', 6, 'Ask what is on your plate');
await move('#in2', 30, 0.1);
await page.mouse.down(); await page.mouse.up();
const q = 'what do I need to do today?';
await page.locator('#in2').pressSequentially(q, { delay: 45 });
await wait(350);
await page.keyboard.press('Enter');
await page.mouse.move(1150, 650, { steps: 20 });
await demo('scene3List', q);
await wait(3000);

// ── end card
await demo('hideCaption');
await demo('showEnd');
await wait(4500);

await cdp.send('Page.stopScreencast');
await browser.close();

// build ffmpeg concat list with real frame durations
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const dur = i + 1 < frames.length ? frames[i + 1].t - frames[i].t : 0.5;
  lines.push(`file '${frames[i].f}'`, `duration ${Math.max(dur, 0.001).toFixed(4)}`);
}
lines.push(`file '${frames.at(-1).f}'`);
const list = path.join(framesDir, 'list.txt');
fs.writeFileSync(list, lines.join('\n'));
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', out], { stdio: 'inherit' });
console.log(`frames: ${frames.length}, span: ${(frames.at(-1).t - frames[0].t).toFixed(1)}s → ${out}`);
