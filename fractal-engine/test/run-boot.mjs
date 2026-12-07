#!/usr/bin/env node
/* The boot rig (DESIGN.md "Progressive load", P0): loads the app and reads its boot marks
   (window.__fe.boot, ui/boot.js) from the HTML to the first sharp frame, cold and warm, on a desktop and
   an emulated phone, with the growth on and off (?grow=0), then checks the growth itself: blocks on
   screen before the GPU is ready, gone at the first GPU frame. Exit 1 when a growth check fails.

     node fractal-engine/test/run-boot.mjs                  # desktop + phone, cold + warm, grow on + off, 2 runs each
     node fractal-engine/test/run-boot.mjs --only phone --runs 3
     node fractal-engine/test/run-boot.mjs --stills         # and renderStill ms per tile at 128/256/512/1024
     node fractal-engine/test/run-boot.mjs --json out.json  # the raw marks

   cold  a fresh browser context (no HTTP cache) and &nonce=…&cold=all: a new number salted into every engine's
         shaders (gpu/render.js createRenderer), so neither Chromium's nor Metal's shader cache holds them
   warm  a reload in the same context with the same nonce: modules from the HTTP cache, shaders cached
   desktop 1440×900 at 2×, the network at 30 ms / 20 Mbit/s (a cable line; the files are served here)
   phone   390×844 at 3×, touch, the CPU slowed 4× (Chrome's throttling: the page's threads, workers
           included, not the GPU process) and the network at 150 ms / 9 Mbit/s (fast 4G)

   GPU load: one page at a time — run it alone (the Mac has frozen under two heavy renders at once). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const RUNS = +opt('--runs', 2);
const ONLY = opt('--only', null);

function loadPlaywright() {
  const dirs = [process.env.PLAYWRIGHT_DIR, path.join(ROOT, 'tools', 'audio-test')];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    dirs.push(path.join(path.dirname(common), 'tools', 'audio-test'));
  } catch {}
  for (const d of dirs.filter(Boolean)) {
    try { return createRequire(path.join(d, 'package.json'))('playwright'); } catch {}
  }
  console.error('playwright not found: run `npm i` in tools/audio-test, or set PLAYWRIGHT_DIR'); process.exit(2);
}

// cacheable, so a warm reload takes the modules from the HTTP cache as a returning visitor's browser does
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serve() {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    // no analytics from the rig
    if (u.hostname !== 'x') { res.writeHead(404).end(); return; }
    const p = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    fs.readFile(p.endsWith(path.sep) ? path.join(p, 'index.html') : p, (err, buf) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || (p.endsWith(path.sep) ? 'text/html' : 'application/octet-stream'), 'Cache-Control': 'max-age=600' }).end(buf);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

const PROFILES = {
  desktop: { ctx: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, cpu: 1, net: { latency: 30, down: 20e6 } },
  phone: { ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, cpu: 4, net: { latency: 150, down: 9e6 } },
};
const STEPS = ['html', 'boot', 'worker', 'grow', 'modules', 'adapter', 'device', 'wgsl', 'march', 'display', 'frame', 'lens', 'sense', 'push', 'loop', 'sharp'];

const { chromium } = loadPlaywright();
const srv = await serve();
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ channel: 'chromium', headless: !flag('--headed'),
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });

async function setup(prof) {
  const ctx = await browser.newContext(prof.ctx);
  // the analytics script and anything else off this server: refused
  await ctx.route((url) => !url.href.startsWith(base), (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: prof.net.latency, downloadThroughput: prof.net.down / 8, uploadThroughput: prof.net.down / 32 });
  if (prof.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  // watch the growth canvas from the first script on: when it is first visible, and when hidden again
  await page.addInitScript(() => {
    window.__growSeen = { shown: null, hidden: null, levels: 0, gap: 0, gapAt: 0 };
    // the main thread's longest stall while booting (a timer that should tick every 10 ms)
    let last = performance.now();
    const iv = setInterval(() => { const t = performance.now(); if (t - last > window.__growSeen.gap) { window.__growSeen.gap = Math.round(t - last); window.__growSeen.gapAt = Math.round(last); } last = t; if (t > 30000) clearInterval(iv); }, 10);
    const look = () => {
      const g = document.getElementById('grow');
      if (g) {
        const vis = !g.hidden && getComputedStyle(g).display !== 'none';
        if (vis && window.__growSeen.shown == null) window.__growSeen.shown = performance.now();
        if (!vis && window.__growSeen.shown != null && window.__growSeen.hidden == null) window.__growSeen.hidden = performance.now();
      }
      if (window.__growSeen.hidden == null) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack || e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { ctx, page, errors };
}

// one load: the marks once 'sharp' lands (or 25 s pass), and what the growth canvas showed
async function load(page, url, reload) {
  if (reload) await page.reload({ waitUntil: 'commit' }); else await page.goto(url, { waitUntil: 'commit' });
  // sharp, and every engine in (P2 compiles them behind the first frame; a reload while one compiles waits for it)
  await page.waitForFunction(() => window.__fe && window.__fe.boot && (('sharp' in window.__fe.boot.marks && window.__fe.ready) || window.__fe.error), null, { timeout: 60000, polling: 100 }).catch(() => {});
  if (!(await page.evaluate(() => !!(window.__fe && window.__fe.boot)))) return { marks: {}, grow: [], painter: null, seen: { gap: 0 }, error: 'never booted', growHidden: false };
  return page.evaluate(() => ({ marks: { ...window.__fe.boot.marks }, grow: window.__fe.boot.grow, painter: window.__fe.boot.painter || null, seen: window.__growSeen, error: window.__fe.error || null,
    // the GPU canvas's first frame is under the growth: a pixel of the growth canvas once handed over must be clear
    growHidden: (() => { const g = document.getElementById('grow'); return !g || g.hidden; })() }));
}

const rows = [], checks = [];

// a reload while the first visit is still compiling behind its first frame (iori 2026-12-07: "reloading it … is still
// about 5-10 s of black"): how long from the reload until anything is on screen, a growth block or a GPU frame
if (!ONLY || ONLY === 'reload') for (const [name, prof] of Object.entries(PROFILES)) {
  const { ctx, page } = await setup(prof);
  const url = `${base}/fractal-engine/?boot&nonce=${1 + Math.floor(Math.random() * 1e8)}&cold=all`;
  await page.goto(url, { waitUntil: 'commit' });
  // early: 300 ms after the first frame (the sensing pass and the JIT still compiling); late: once the view was sharp
  // and kept (the app saves its last sharp frame, which a reload shows at once)
  for (const when of ['early', 'late']) {
    if (when === 'early') await page.waitForFunction(() => window.__fe && window.__fe.boot && 'frame' in window.__fe.boot.marks, null, { timeout: 60000, polling: 50 }).catch(() => {});
    else await page.waitForFunction(() => window.__fe && window.__fe.boot && 'sharp' in window.__fe.boot.marks, null, { timeout: 60000, polling: 50 }).catch(() => {});
    await new Promise((r) => setTimeout(r, when === 'early' ? 300 : 1500));
    const at = Date.now();
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => window.__fe && window.__fe.boot && ('frame' in window.__fe.boot.marks || window.__fe.error), null, { timeout: 60000, polling: 50 }).catch(() => {});
    const r = await page.evaluate(() => ({ origin: performance.timeOrigin, m: { ...window.__fe.boot.marks } })).catch(() => null);
    if (!r) continue;
    const off = r.origin - at, first = Math.min(r.m.last ?? Infinity, r.m.grow ?? Infinity, r.m.frame ?? Infinity);
    const black = Math.round(off + first);
    console.log(`${name.padEnd(8)} reload ${when}: nothing on screen for ${black} ms (kept frame ${r.m.last ?? '—'}, growth ${r.m.grow ?? '—'}, GPU frame ${r.m.frame ?? '—'}, modules ${r.m.modules})`);
    // early on the phone: nothing kept yet, so the app's modules over the emulated 4G (2.2–3.4 s) are the black
    const limit = when === 'late' ? 400 : name === 'phone' ? 4000 : 2000;   // early: the old page's sense and JIT compiles still run in the GPU process (open)
    checks.push({ name: `${name}: a reload (${when}) shows something within ${limit} ms`, ok: black < limit, note: `${black} ms of black` });
  }
  await ctx.close();
}
if (ONLY === 'reload') { for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}  — ${c.note}`); await browser.close(); srv.close(); process.exit(checks.every((c) => c.ok) ? 0 : 1); }

for (const [name, prof] of Object.entries(PROFILES)) {
  if (ONLY && name !== ONLY) continue;
  for (const growOn of [true, false]) {
    for (let r = 0; r < RUNS; r++) {
      const { ctx, page, errors } = await setup(prof);
      const nonce = 1 + Math.floor(Math.random() * 1e8);
      const url = `${base}/fractal-engine/?boot&nonce=${nonce}&cold=all${growOn ? '' : '&grow=0'}`;
      for (const cache of ['cold', 'warm']) {
        const out = await load(page, url, cache === 'warm');
        rows.push({ ...out, profile: name, growOn, cache, run: r, errors: [...errors] });
        const m = out.marks;
        process.stdout.write(`${name.padEnd(8)} ${cache} grow=${growOn ? 'on ' : 'off'} #${r}  ` + STEPS.filter((k) => k in m).map((k) => `${k} ${m[k]}`).join('  ') + `  | main thread stalled ${out.seen.gap} ms from ${out.seen.gapAt}` + (out.error ? `  ERROR ${out.error}` : '') + '\n');
        if (growOn) {
          // blocks before the GPU, or none painted because the GPU drew first (a warm load can beat the worker's modules;
          // the canvas itself is shown, transparent, from the parse on)
          checks.push({ name: `${name} ${cache}: blocks before the GPU, or the GPU first`, ok: m.frame != null && (m.grow == null || m.grow < m.frame), note: m.grow != null ? `grow ${m.grow}, frame ${m.frame}` : `GPU first: frame ${m.frame}, worker's modules ${m.worker}` });
          checks.push({ name: `${name} ${cache}: handed over at the first frame`, ok: out.growHidden && out.seen.hidden != null && m.frame != null && out.seen.hidden >= m.frame - 1 && out.seen.hidden - m.frame < 250, note: `hidden ${Math.round(out.seen.hidden)}, frame ${m.frame}` });
          // a cold compile stalls the page's thread: the worker's blocks must keep sharpening through it
          if (cache === 'cold') {
            const during = (out.grow || []).filter((g) => g.block && m.wgsl != null && m.march != null && g.t > m.wgsl && g.t < m.march);
            checks.push({ name: `${name} cold: blocks sharpen during the compile (painted by the ${out.painter})`, ok: out.painter === 'worker' ? during.length > 0 : true, note: `${during.length} level(s) completed between wgsl ${m.wgsl} and march ${m.march}` });
          }
        } else checks.push({ name: `${name} ${cache} grow=0: no growth`, ok: out.seen.shown == null && m.grow == null, note: '' });
        if (errors.length) checks.push({ name: `${name} ${cache}: no page errors`, ok: false, note: errors[0].slice(0, 160) });
      }
      await ctx.close();
    }
  }
}

// medians per profile / cache / grow
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
console.log('\nmedian ms from navigation start (and the step before each)');
const groups = new Map();
for (const r of rows) { const k = `${r.profile} ${r.cache} grow=${r.growOn ? 'on' : 'off'}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
for (const [k, rs] of groups) {
  const m = Object.fromEntries(STEPS.map((s) => [s, med(rs.map((r) => r.marks[s]))]));
  const seq = STEPS.filter((s) => m[s] != null && s !== 'grow');
  const parts = seq.map((s, i) => `${s} ${m[s]}${i ? ` (+${m[s] - m[seq[i - 1]]})` : ''}`);
  console.log(`${k.padEnd(24)} ${parts.join('  ')}${m.grow != null ? `  | first block ${m.grow}` : ''}`);
  const lv = rs.flatMap((r) => r.grow || []).filter((g) => g.block);
  if (lv.length) console.log(`${''.padEnd(24)} growth levels: ` + [...new Set(lv.map((g) => g.level))].sort((a, b) => a - b).map((L) => { const x = lv.filter((g) => g.level === L); return `${L}:${x[0].block}px@${med(x.map((g) => g.at))}ms`; }).join(' '));
}

if (flag('--stills')) {
  console.log('\nrenderStill on this machine (2048×1024, 16 samples, the opening view)');
  const { ctx, page } = await setup({ ctx: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, cpu: 1, net: { latency: 0, down: 1e9 } });
  await page.goto(`${base}/fractal-engine/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__fe && window.__fe.ready && window.__fe.state.n > 4, null, { timeout: 60000 });
  const st = await page.evaluate(async () => {
    const fe = window.__fe, R = fe.engines.R;
    fe.quiet(true);
    const out = [];
    for (const tile of [128, 256, 512, 1024]) {
      await R.renderStill(fe.view(false), 256, 256, { tile, samples: 4 });   // warm the path
      const t = performance.now();
      await R.renderStill(fe.view(false), 2048, 1024, { tile, samples: 16 });
      const ms = performance.now() - t, n = Math.ceil(2048 / tile) * Math.ceil(1024 / tile);
      out.push({ tile, tiles: n, ms: Math.round(ms), perTile: +(ms / n).toFixed(1) });
    }
    return out;
  });
  for (const s of st) console.log(`tile ${String(s.tile).padStart(4)}  ${String(s.tiles).padStart(3)} tiles  ${s.ms} ms  ${s.perTile} ms/tile`);
  rows.push({ stills: st });
  await ctx.close();
}

// the growth's last level beside the GPU's sharp frame of the same view, for the eye: the growth is held on
// screen by hiding WebGPU from the page (then nothing hands it over), the GPU frame from a normal load
if (flag('--shots')) {
  const SHOTS = path.resolve(HERE, '..', 'design', 'shots');
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [name, prof] of Object.entries(PROFILES)) {
    if (ONLY && name !== ONLY) continue;
    const quick = { ...prof, cpu: 1, net: { latency: 0, down: 1e9 } };
    let { ctx, page } = await setup(quick);
    await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }); });
    await page.goto(`${base}/fractal-engine/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__fe && window.__fe.boot.grow.some((g) => g.reason), null, { timeout: 30000 }).catch(() => {});
    await page.evaluate(() => { const n = document.getElementById('nogpu'); if (n) n.hidden = true; });
    await page.screenshot({ path: path.join(SHOTS, `boot-${name}-grow.jpg`), type: 'jpeg', quality: 70, scale: 'css' });
    await ctx.close();
    ({ ctx, page } = await setup(quick));
    await page.goto(`${base}/fractal-engine/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__fe && 'sharp' in window.__fe.boot.marks, null, { timeout: 60000 }).catch(() => {});
    await page.screenshot({ path: path.join(SHOTS, `boot-${name}-gpu.jpg`), type: 'jpeg', quality: 70, scale: 'css' });
    await ctx.close();
    console.log(`shots: design/shots/boot-${name}-grow.jpg, boot-${name}-gpu.jpg`);
  }
}

console.log('');
let bad = 0;
for (const c of checks) { if (!c.ok) bad++; console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.note ? '  — ' + c.note : ''}`); }
console.log(`\n${checks.length - bad}/${checks.length} growth checks pass`);
if (opt('--json', null)) fs.writeFileSync(opt('--json'), JSON.stringify(rows, null, 1));
await browser.close();
srv.close();
process.exit(bad ? 1 : 0);
