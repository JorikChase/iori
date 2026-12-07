#!/usr/bin/env node
/* The touch rig: the app at phone size (390×844, Playwright's mobile Chromium with touch, WebGPU on),
   driven by real touch events through the DevTools protocol (Input.dispatchTouchEvent), so the
   browser's own touch → pointer path runs, multi-finger included. Each gesture in DESIGN.md "Touch"
   is one check; the app's state (`__fe.input`, `__fe.state`) is the verdict. Exits 1 on a failure.

     node fractal-engine/test/run-touch.mjs              # every check
     node fractal-engine/test/run-touch.mjs --shots      # and a JPEG per check in design/shots/touch-*.jpg
     node fractal-engine/test/run-touch.mjs --only grab  # checks whose name holds the word
     node fractal-engine/test/run-touch.mjs --size 820x1180 (a tablet) --headed
     node fractal-engine/test/run-touch.mjs --desktop    # the mouse and keys instead, 1280×800: unchanged?

   The browser profile is Playwright's, fresh and thrown away: nothing reaches iori's lineage or
   Metasurface layout. `__fe.dry` is still set, and lifted only where a check needs the lineage to grow.
   GPU load: one page — run it alone (the Mac has frozen under two heavy renders at once). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SHOTS = path.resolve(HERE, '..', 'design', 'shots');
const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const [W, H] = opt('--size', '390x844').split('x').map(Number);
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

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serve() {
  const srv = http.createServer((req, res) => {
    const p = path.normalize(path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    fs.readFile(p.endsWith(path.sep) ? path.join(p, 'index.html') : p, (err, buf) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || (p.endsWith(path.sep) ? 'text/html' : 'application/octet-stream'), 'Cache-Control': 'no-store' }).end(buf);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fingers: the protocol takes the whole set of touching points each time; a point that is new is
// pressed, one that is gone is lifted
function fingers(cdp) {
  const on = new Map();
  const send = (type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [...on.entries()].map(([id, [x, y]]) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })) });
  const F = {
    async down(id, x, y) { on.set(id, [x, y]); await send('touchStart'); },
    async move(id, x, y) { on.set(id, [x, y]); await send('touchMove'); },
    // one finger of several: a touchEnd naming the finger lifted (the others stay down)
    async up(id) {
      const p = on.get(id);
      on.delete(id);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: on.size && p ? [{ x: p[0], y: p[1], id }] : [] });
    },
    async upAll() { on.clear(); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); },
    // a straight stroke of several fingers together: from [[x, y], …] to [[x, y], …] in n steps
    async stroke(ids, from, to, n = 12, ms = 16) {
      for (let k = 1; k <= n; k++) {
        ids.forEach((id, i) => on.set(id, [from[i][0] + ((to[i][0] - from[i][0]) * k) / n, from[i][1] + ((to[i][1] - from[i][1]) * k) / n]));
        await send('touchMove');
        await sleep(ms);
      }
    },
    async tap(points, hold = 60) {
      for (const [i, [x, y]] of points.entries()) on.set(100 + i, [x, y]);
      await send('touchStart');
      await sleep(hold);
      await F.upAll();
    },
  };
  return F;
}

const { chromium } = loadPlaywright();
const srv = await serve();
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ channel: 'chromium', headless: !flag('--headed'),
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const DESK = flag('--desktop');
const ctx = await browser.newContext(DESK ? { viewport: { width: 1280, height: 800 } } : { viewport: { width: W, height: H }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.stack || e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`${base}/fractal-engine/?nonce=${1 + Math.floor(Math.random() * 1e8)}`, { waitUntil: 'load' });   // a nonce: the shaders compile cold, as on a first visit, so the growth shows
await page.waitForFunction(() => window.__fe && window.__fe.ready && window.__fe.state && window.__fe.state.n > 4, null, { timeout: 90000 });
await page.evaluate(() => { window.__fe.dry = true; });
const cdp = await ctx.newCDPSession(page);
const T = fingers(cdp);
const fe = (f, a) => page.evaluate(f, a);
const input = () => fe(() => window.__fe.input);
const settle = async (frames = 24) => { const n0 = await fe(() => window.__fe.state.n); await page.waitForFunction((n) => window.__fe.state.n >= n || window.__fe.state.n < 2, n0 + frames, { timeout: 20000 }).catch(() => {}); };
const shot = async (name) => { if (flag('--shots')) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `touch-${name}.jpg`), type: 'jpeg', quality: 72, scale: 'css' }); } };
const cx = DESK ? 640 : W / 2, cy = DESK ? 400 : H / 2;

const results = [];
async function check(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  if (DESK !== name.startsWith('desktop')) return;
  let ok = false, note = '';
  try { const r = await fn(); ok = r === true || (r && r.ok); note = r && r.note ? r.note : ''; }
  catch (e) { note = e.message.split('\n')[0]; }
  await T.upAll().catch(() => {});
  await sleep(150);
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(26)} ${note}`);
}

// a static start (DESIGN.md "A static start"): nothing moves on arrival, before any input
for (const pre of ['', 'desktop: ']) await check(`${pre}a static start`, async () => {
  const get = () => fe(() => ({ cam: [...window.__fe.state.cam.pos, window.__fe.state.cam.yaw, window.__fe.state.cam.pitch], text: window.__fe.state.text, drift: window.__fe.state.drift, clock: window.__fe.clock() }));
  const a = await get(); await sleep(2500);
  const b = await get();
  const held = a.cam.every((v, i) => v === b.cam[i]) && a.text === b.text;
  return { ok: held && !b.drift && !b.clock.playing, note: `camera and formula ${held ? 'held' : 'moved'} 2.5 s, drift ${b.drift}, clock ${b.clock.playing ? 'playing' : 'paused'}` };
});
// the growth (DESIGN.md "Progressive load", P1): the CPU's blocks were on screen before the GPU was ready,
// and the first GPU frame took the screen from them
for (const pre of ['', 'desktop: ']) await check(`${pre}the growth hands over`, async () => {
  const r = await fe(() => { const m = window.__fe.boot.marks, g = document.getElementById('grow'); return { grow: m.grow, march: m.march, frame: m.frame, hidden: !g || g.hidden, levels: window.__fe.boot.grow.filter((x) => x.block).length }; });
  return { ok: r.grow != null && r.frame != null && r.grow < r.march && r.grow < r.frame && r.hidden && r.levels >= 2,
    note: `first block ${r.grow} ms, MARCH ${r.march}, first frame ${r.frame}; ${r.levels} levels; ${r.hidden ? 'hidden' : 'still showing'}` };
});
// a driven formula before the drivers' variant has compiled: it grows from one ray, and the variant's first
// frame hands over (the drivers' variant is compiled once per session: this is the first driven formula)
for (const pre of ['', 'desktop: ']) await check(`${pre}a driven formula grows while its variant compiles`, async () => {
  const before = await fe(() => ({ text: window.__fe.state.text, cam: JSON.parse(JSON.stringify(window.__fe.state.cam)), built: window.__fe.engines.R.hasVariant('march') }));
  const text = await fe(async () => {
    const C = await import('./core/index.js');
    return C.format(C.normalize({ ...C.parse('bulb 8 · +c ×10 bail=2'), drive: { nodes: [{ id: 'i', type: 'i', in: {}, p: {} }], bind: [{ to: 'A0.n', from: 'i', lo: 3, hi: 9 }] } }));
  });
  await fe((t) => { window.__fe.setFormula(t); window.__fe.setCamera([0, 0, -2.6], 0, 0); }, text);
  const seen = await page.waitForFunction(() => { const g = document.getElementById('grow'); return g && !g.hidden && window.__fe.engines.R.waiting; }, null, { timeout: 5000, polling: 20 }).then(() => true, () => false);
  const waitedOut = await page.waitForFunction(() => { const g = document.getElementById('grow'); return !window.__fe.engines.R.waiting && g.hidden; }, null, { timeout: 60000, polling: 50 }).then(() => true, () => false);
  await fe((b) => { window.__fe.setFormula(b.text); window.__fe.setCamera(b.cam.pos, b.cam.yaw, b.cam.pitch); }, before);
  await settle(8);
  // the variant may be in already (something drew a driven thumbnail while the engines compiled, P2): then the GPU
  // draws the formula at once and nothing should grow
  if (before.built) return { ok: !seen && waitedOut, note: `the drivers' variant was in already: ${seen ? 'grew anyway' : 'no growth, as it should'}` };
  return { ok: seen && waitedOut, note: `${seen ? 'grew' : 'no growth seen'} while compiling; ${waitedOut ? 'handed over when the variant drew' : 'never handed over'}` };
});
const cam = () => fe(() => JSON.parse(JSON.stringify(window.__fe.state.cam)));
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

await settle(40);
await shot(DESK ? 'desktop-arrive' : 'arrive');

// a collage's sensing pass reaches the GPU once its shader has compiled (the CPU's stands in until then)
const TWO_PIECES = '{ bulb 8 · +c ×10 bail=2 } at .6 0 0 ∪ .3 { fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100 } at -.6 0 0 size .25';
async function collageOnGpu() {
  await fe((t) => window.__fe.collage(t), TWO_PIECES);
  await fe(() => window.__fe.setCamera([0, 0, -4], 0, 0)); await settle(20);
  await page.waitForFunction(async () => { const r = await window.__fe.sense(); return r && r.gpu; }, null, { timeout: 60000, polling: 500 });
  return fe(() => window.__fe.sense().then((r) => ({ hits: r.hits, params: r.params.length })));
}

if (DESK) {
  const M = page.mouse;
  await check('desktop: drag looks', async () => {
    const c0 = await cam();
    await M.move(cx, cy); await M.down(); await M.move(cx + 80, cy + 20, { steps: 6 }); await M.up();
    const c1 = await cam();
    return { ok: c1.yaw !== c0.yaw && dist(c0.pos, c1.pos) === 0, note: `yaw ${(c1.yaw - c0.yaw).toFixed(3)}` };
  });
  await check('desktop: wheel moves', async () => {
    const c0 = await cam();
    await M.move(cx, cy); await M.wheel(0, -200); await sleep(100);
    const c1 = await cam();
    return { ok: dist(c0.pos, c1.pos) > 0, note: `moved ${dist(c0.pos, c1.pos).toExponential(2)}` };
  });
  // P5: a still's tiles land live over the view, a hairline on the one rendering; the hand is locked out; Esc cancels
  await check('desktop: a still lands live, locks the hand, Esc cancels', async () => {
    const cam0 = await fe(() => JSON.stringify(window.__fe.state.cam));
    await fe(() => { window.__stillRun = window.__fe.export('still'); });
    await page.waitForFunction(() => window.__fe.state.exporting && window.__fe.state.exporting.progress > 0.02, null, { timeout: 60000, polling: 100 });
    const live = await fe(() => window.__fe.stillLive);
    await page.keyboard.down('KeyW'); await sleep(250); await page.keyboard.up('KeyW');
    const cam1 = await fe(() => JSON.stringify(window.__fe.state.cam));
    await page.keyboard.press('Escape');
    const r = await fe(() => window.__stillRun);
    const after = await fe(() => ({ overlay: !!document.getElementById('still'), exporting: !!window.__fe.state.exporting }));
    return { ok: !!(live && live.box) && cam1 === cam0 && r && r.cancelled && !after.overlay && !after.exporting,
      note: `tiles over the view ${!!live}, hairline ${live && live.box ? live.box.join(' ') : 'none'}; W ${cam1 === cam0 ? 'locked out' : 'moved the camera'}; Esc ${r && r.cancelled ? 'cancelled' : 'did not cancel'}, overlay ${after.overlay ? 'left' : 'gone'} (tile ${r && r.tile})` };
  });
  await check('desktop: hold grabs at the cursor', async () => {
    await M.move(cx + 10, cy + 10); await M.down(); await sleep(700);
    const a = await input();
    await page.keyboard.down('Shift'); await sleep(300);
    const b = await input();
    await page.keyboard.up('Shift'); await sleep(100);
    await M.up();
    return { ok: a.grab && a.grab.x === cx + 10 && a.grab.y === cy + 10 && b.lens, note: a.grab ? `grab at (${a.grab.x}, ${a.grab.y}), Shift lens ${b.lens}` : 'no grab' };
  });
  await check('desktop: the lens on a rotation angle', async () => {
    await fe(() => window.__fe.setFormula('rotate 25 20 30 · fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×10 bail=100'));
    await fe(() => window.__fe.setCamera([0, 0, -4.2], 0, 0)); await settle(12);
    await fe(() => window.__fe.sense()); await sleep(300);
    await M.move(cx, cy); await M.down(); await sleep(700);
    const k = await fe(() => window.__fe.grabAttend('rotate', 'y'));
    await page.keyboard.down('Shift'); await sleep(400);
    const L = await fe(() => window.__fe.lensOf()), t0 = await fe(() => window.__fe.state.text);
    await fe(() => window.__fe.lensMove(240, -120)); await sleep(200);
    const t1 = await fe(() => window.__fe.state.text);
    await page.keyboard.up('Shift'); await sleep(100); await M.up(); await sleep(100);
    await sleep(100);
    const ok = k >= 0 && L && L.params[0] === 'rotate.y' && !L.notes.some((n) => /rotation/.test(n)) && t1 !== t0;
    return { ok, note: L ? `attention ${k}, lens ${L.params.join(' + ')}, notes [${L.notes.join('; ')}], edited ${t1 !== t0}${t1 !== t0 ? '' : ' ' + t1}` : `attention ${k}, no lens` };
  });
  await check('desktop: a collage senses on the GPU, its lens opens and edits it', async () => {
    const r = await collageOnGpu();
    const t0 = await fe(() => window.__fe.state.text);
    // (as the formula's check: past 1.2 s a still hold would open the breed ring)
    await M.move(cx, cy); await M.down(); await sleep(700);
    const a = await input();
    await page.keyboard.down('Shift'); await sleep(300);
    const b = await input();
    await M.move(cx + 40, cy + 20, { steps: 5 }); await sleep(200);
    const t1 = await fe(() => window.__fe.state.text);
    await page.keyboard.up('Shift'); await sleep(100);
    await M.up(); await sleep(200);
    await fe(() => window.__fe.collage(null));
    return { ok: r.hits > 0 && r.params > 8 && !!a.grab && b.lens && t1 !== t0, note: `${r.hits} hits, ${r.params} parameters, grab ${a.grab && a.grab.key}, lens ${b.lens}, edited ${t1 !== t0}` };
  });
  await check('desktop: dblclick, Tab, no key row', async () => {
    const m0 = (await input()).mode;
    await M.dblclick(cx, cy + 200); await sleep(500);
    const m1 = (await input()).mode;
    await page.keyboard.press('Tab'); await sleep(200);
    const keys = await fe(() => document.querySelectorAll('#structure [data-key]').length);
    const s = (await input()).structure;
    await page.keyboard.press('Tab'); await page.keyboard.press('KeyP'); await page.keyboard.press('KeyP');
    return { ok: m1 !== m0 && s && keys === 0, note: `${m0} → ${m1}, structure ${s}, keys ${keys}` };
  });
  await check('desktop: long hold, ring at the cursor', async () => {
    await M.move(cx - 200, cy); await M.down(); await sleep(2600);
    const a = await input();
    await M.up();
    return { ok: !!a.ring, note: `ring ${!!a.ring}` };
  });
}

await check('pan two fingers', async () => {
  const c0 = await cam();
  await T.down(1, cx - 40, cy); await T.down(2, cx + 40, cy);
  await T.stroke([1, 2], [[cx - 40, cy], [cx + 40, cy]], [[cx + 20, cy + 50], [cx + 100, cy + 50]]);
  await T.upAll();
  const c1 = await cam();
  return { ok: dist(c0.pos, c1.pos) > 0 && Math.abs(c0.yaw - c1.yaw) < 1e-9, note: `moved ${dist(c0.pos, c1.pos).toExponential(2)}, yaw kept` };
});

await check('pinch forward', async () => {
  const c0 = await cam();
  await T.down(1, cx - 30, cy); await T.down(2, cx + 30, cy);
  await T.stroke([1, 2], [[cx - 30, cy], [cx + 30, cy]], [[cx - 120, cy], [cx + 120, cy]]);
  await T.upAll();
  const c1 = await cam();
  const fwd = await fe(() => { const c = window.__fe.state.cam, cp = Math.cos(c.pitch); return [Math.sin(c.yaw) * cp, Math.sin(c.pitch), Math.cos(c.yaw) * cp]; });
  const along = c1.pos.reduce((s, v, i) => s + (v - c0.pos[i]) * fwd[i], 0);
  return { ok: along > 0, note: `along the view ${along.toExponential(2)}` };
});

await check('look one finger', async () => {
  const c0 = await cam();
  await T.down(1, cx, cy); await T.stroke([1], [[cx, cy]], [[cx + 80, cy + 30]], 8); await T.upAll();
  const c1 = await cam();
  return { ok: c1.yaw !== c0.yaw && dist(c0.pos, c1.pos) === 0, note: `yaw ${(c1.yaw - c0.yaw).toFixed(3)}` };
});

await check('tap two fingers: parent', async () => {
  // grow the lineage by one real grab drag (the profile is Playwright's own). Back and forward are read
  // off the lineage itself: the text on screen before the grab may be the arrival's drift, never stored
  const cur = () => fe(() => { const n = window.__fe.lineage().find((q) => q.current); return n && { id: n.id, parent: n.parent, text: n.text }; });
  await fe(() => { window.__fe.dry = false; });
  await T.down(1, cx + 60, cy + 120); await sleep(900);
  const g = await input();
  await T.stroke([1], [[cx + 60, cy + 120]], [[cx + 140, cy + 120]], 8); await T.upAll();
  await sleep(200);
  const n1 = await cur(), parent = await fe((id) => { const n = window.__fe.lineage().find((q) => q.id === id); return n && n.text; }, n1 && n1.parent);
  await fe(() => { window.__fe.dry = true; });
  await T.tap([[cx - 40, cy], [cx + 40, cy]]);
  await sleep(500);
  const t2 = await fe(() => window.__fe.state.text);
  await T.tap([[cx - 40, cy], [cx, cy + 40], [cx + 40, cy]]);
  await sleep(500);
  const t3 = await fe(() => window.__fe.state.text);
  return { ok: !!g.grab && !!n1 && !!parent && t2 === parent && t3 === n1.text, note: `grab ${g.grab && g.grab.key} at (${g.grab && g.grab.x},${g.grab && g.grab.y}); edit ${!!n1 && !!parent}, back ${t2 === parent}, forward ${n1 && t3 === n1.text}` };
});

await check('a document set mid-morph wins', async () => {
  // two fingers start the 350 ms morph to the parent; a document set during it must stay
  const t0 = await fe(() => window.__fe.state.text);
  await T.tap([[cx - 40, cy], [cx + 40, cy]]);
  const during = await fe(() => !!window.__fe.state.trans);
  const bulb = await fe(() => { window.__fe.setFormula('bulb 8 · +c ×10 bail=2'); return window.__fe.state.text; });
  await sleep(700);
  const t1 = await fe(() => window.__fe.state.text);
  await fe((t) => window.__fe.setFormula(t), t0);
  await settle(10);
  return { ok: during && t1 === bulb, note: `morph under way ${during}, after it: ${t1 === bulb ? 'the new document' : t1.slice(0, 40)}` };
});

await check('grab aims at the centre', async () => {
  await T.down(1, 70, H - 160); await sleep(900);
  const g = await input();
  await shot('grab');
  const t0 = await fe(() => window.__fe.state.text);
  await T.stroke([1], [[70, H - 160]], [[150, H - 160]], 8);
  const t1 = await fe(() => window.__fe.state.text);
  await T.upAll();
  return { ok: !!g.grab && g.grab.x === cx && g.grab.y === cy && t1 !== t0, note: g.grab ? `reticle at (${g.grab.x}, ${g.grab.y}), drag edits ${g.grab.key}` : 'no grab' };
});

await check('second finger tap: next op', async () => {
  await T.down(1, cx, cy + 200); await sleep(900);
  const a = await input();
  await T.down(2, cx + 100, cy + 100); await sleep(60); await T.up(2);
  await sleep(100);
  const b = await input();
  await T.upAll();
  return { ok: !!a.grab && b.grab && b.grab.k !== a.grab.k, note: a.grab ? `${a.grab.key} → ${b.grab && b.grab.key}` : 'no grab' };
});

await check('second finger double tap: pin', async () => {
  const p0 = (await input()).pins;
  await T.down(1, cx, cy + 200); await sleep(900);
  const a = await input();
  for (let i = 0; i < 2; i++) { await T.down(2, cx + 100, cy + 100); await sleep(50); await T.up(2); await sleep(90); }
  const b = await input();
  await T.upAll();
  return { ok: !!a.grab && b.pins === p0 + 1 && b.grab && b.grab.k === a.grab.k, note: `pins ${p0} → ${b.pins}, attention ${a.grab && a.grab.key} → ${b.grab && b.grab.key}` };
});

await check('second finger rests: lens', async () => {
  await T.down(1, cx, cy + 200); await sleep(900);
  await T.down(2, cx + 100, cy + 100); await sleep(700);
  const a = await input();
  await T.stroke([1], [[cx, cy + 200]], [[cx + 40, cy + 170]], 6);
  await settle(8);
  await shot('lens');
  await T.up(2); await sleep(100);
  const b = await input();
  await T.upAll();
  return { ok: a.lens && !b.lens && !!b.grab, note: `lens ${a.lens} while resting, ${b.lens} after; grab carries on` };
});

await check('double tap: mode', async () => {
  const m0 = (await input()).mode;
  await T.tap([[cx, cy + 100]]); await sleep(120); await T.tap([[cx + 6, cy + 104]]);
  await sleep(600);
  const m1 = (await input()).mode;
  return { ok: m1 !== m0, note: `${m0} → ${m1}` };
});

await check('loop: pinch zoom, twist roll', async () => {
  await fe(() => window.__fe.setMode('loop'));
  await settle(20);
  const w0 = await fe(() => JSON.parse(JSON.stringify(window.__fe.state.loopWin)));
  await T.down(1, cx - 60, cy); await T.down(2, cx + 60, cy);
  await T.stroke([1, 2], [[cx - 60, cy], [cx + 60, cy]], [[cx - 90, cy - 60], [cx + 90, cy + 60]]);
  await T.upAll();
  await settle(20);
  await shot('loop');
  const w1 = await fe(() => JSON.parse(JSON.stringify(window.__fe.state.loopWin)));
  await fe(() => window.__fe.setMode('pull'));
  return { ok: w1.hh < w0.hh && dist(w0.e1, w1.e1) > 0.01, note: `hh ×${(w1.hh / w0.hh).toFixed(2)}, roll ${dist(w0.e1, w1.e1).toFixed(2)}` };
});

await check('loop knobs: second finger tap', async () => {
  await fe(() => window.__fe.setMode('loop'));
  await settle(10);
  await T.down(1, cx, cy + 100); await sleep(500);
  const a = await input();
  await T.down(2, cx + 100, cy); await sleep(50); await T.up(2); await sleep(100);
  const b = await input();
  await T.stroke([1], [[cx, cy + 100]], [[cx + 60, cy + 60]], 6);
  await shot('knobs');
  await T.upAll();
  await fe(() => window.__fe.setMode('pull'));
  return { ok: a.grab && a.grab.knobs && b.grab && b.grab.key !== a.grab.key, note: `${a.grab && a.grab.key} → ${b.grab && b.grab.key}` };
});

await check('three fingers: slice', async () => {
  const s0 = await fe(() => JSON.stringify(window.__fe.state.formula.slice || null));
  const P = [[cx - 60, cy], [cx, cy - 40], [cx + 60, cy]];
  for (const [i, [x, y]] of P.entries()) await T.down(1 + i, x, y);
  await T.stroke([1, 2, 3], P, P.map(([x, y]) => [x + 60, y]));
  await T.upAll();
  const s1 = await fe(() => JSON.stringify(window.__fe.state.formula.slice || null));
  return { ok: s1 !== s0, note: `slice ${s1}` };
});

await check('corner tap: structure', async () => {
  await T.tap([[20, H - 20]]);
  await sleep(300);
  const a = await input();
  await shot('structure');
  await T.tap([[20, 20]]);
  await sleep(200);
  const b = await input();
  return { ok: a.structure && !b.structure, note: `on ${a.structure}, off ${!b.structure}` };
});

await check('ring: hold, pinch farther', async () => {
  await T.down(1, cx, cy); await sleep(2600);
  const a = await input();
  await shot('ring');
  await T.down(2, cx + 50, cy + 50);
  await T.stroke([2], [[cx + 50, cy + 50]], [[cx + 140, cy + 140]], 8);
  await sleep(300);
  const b = await input();
  await T.upAll();
  return { ok: !!a.ring && b.ring && b.ring.scale > a.ring.scale, note: a.ring ? `scale ${a.ring.scale} → ${b.ring && b.ring.scale}` : 'no ring' };
});


// ---- the structure layer's keys, the Metasurface, the lineage by finger --------------------------------
const keyAt0 = (k) => fe((k) => { const r = document.querySelector(`#structure [data-key="${k}"]`); if (!r) return null; const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, k);
// a key of the structure layer's row, the layer opened by its corner if it is not up
const keyAt = async (k) => { let at = await keyAt0(k); if (!at) { await T.tap([[20, H - 20]]); await sleep(300); at = await keyAt0(k); } return at; };

await check('keys: Lyapunov, drift', async () => {
  await T.tap([[20, H - 20]]); await sleep(300);
  const at = await keyAt('lyap');
  if (!at) return { ok: false, note: 'no key row' };
  const a = await input();
  await T.tap([at]); await sleep(200);
  const b = await input();
  await T.tap([await keyAt('drift')]); await sleep(200);
  const c = await input();
  await settle(12);
  await shot('keys');
  await T.tap([await keyAt('lyap')]); await T.tap([await keyAt('drift')]);
  return { ok: b.lyap !== a.lyap && c.drift !== b.drift, note: `L ${a.lyap}→${b.lyap}, drift ${b.drift}→${c.drift}` };
});

await check('lineage dot tap', async () => {
  const dots = await fe(() => [...document.querySelectorAll('#structure .lg .hit')].map((r) => { const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2, r.dataset.id]; }));
  if (dots.length < 2) return { ok: false, note: `${dots.length} dots` };
  const t0 = await fe(() => window.__fe.state.text);
  await T.tap([[dots[0][0], dots[0][1]]], 80);
  await sleep(600);
  const t1 = await fe(() => window.__fe.state.text);
  await T.tap([[dots.at(-1)[0], dots.at(-1)[1]]], 80);
  await sleep(600);
  return { ok: t1 !== t0, note: `${dots.length} dots, tap returned to the root` };
});

await check('surface: rest + draw walks', async () => {
  await T.tap([await keyAt('surface')]); await sleep(400);
  const a = await input();
  await shot('surface');
  const t0 = await fe(() => window.__fe.state.text);
  await T.down(1, cx - 120, cy + 150); await sleep(120);
  await T.down(2, cx - 60, cy - 60);
  const b = await input();
  await T.stroke([2], [[cx - 60, cy - 60]], [[cx + 60, cy + 20]], 10);
  await T.up(2); await sleep(1600);
  await T.up(1);
  const t1 = await fe(() => window.__fe.state.text);
  return { ok: !!a.surf && b.surf && b.surf.stroke === 'walk' && t1 !== t0, note: `stroke ${b.surf && b.surf.stroke}, walked` };
});

await check('surface: two rest = field', async () => {
  await T.down(1, cx - 120, cy + 150); await T.down(2, cx - 80, cy + 160); await sleep(100);
  await T.down(3, cx - 60, cy - 60);
  const b = await input();
  await T.upAll();
  return { ok: b.surf && b.surf.stroke === 'field', note: `stroke ${b.surf && b.surf.stroke}` };
});

await check('surface: two-finger tap closes', async () => {
  const a = await input();
  await T.tap([[cx - 40, cy], [cx + 40, cy]]); await sleep(200);
  const b = await input();
  await T.tap([[20, H - 20]]); await sleep(200);
  return { ok: !!a.surf && !b.surf, note: `open ${!!a.surf}, after ${!!b.surf}` };
});

const markAt = () => fe(() => { const r = document.querySelector('#site-menu .menuToggle input').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
const glyphAt = (k) => fe((k) => { const e = document.querySelector(`#toggles [data-toggle="${k}"]`); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, k);
const tg = async () => (await input()).toggles;
const press = async ([x, y]) => { if (DESK) await page.mouse.click(x, y); else await T.tap([[x, y]]); await sleep(250); };
// ---- hover labels (DESIGN.md "Hover labels"): a finger held, or the mouse at rest, names the control -------
// a shaded, driven formula with two chains: every kind of control the formula's graph has
const LABEL_FORMULA = async () => fe(async () => {
  const F = await import('./core/index.js'), S = await import('./core/shade.js');
  const f = { ...F.normalize(F.parse('abs · sort · scale 3 · + -2 -2 0 | fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×9 AAB bail=100')),
    shade: { nodes: [{ id: 'c', type: 'col' }, { id: 'r1', type: 'ramp', in: { v: 'c' }, p: S.rampPreset('fire') }], out: { color: 'r1' } },
    drive: { nodes: [{ id: 'r', type: 'r', in: {}, p: {} }, { id: 'tm', type: 'time', in: {}, p: { rate: 0.5, phase: 0, wave: 'sine' } }], bind: [{ to: 'A2.s', from: 'r', lo: 2.9, hi: 3.1 }] } };
  window.__fe.graph(false); window.__fe.collage(null);
  window.__fe.setFormula(F.format(F.normalize(f)));
});
const TWO = '{ bulb 8 · +c ×10 bail=2 } at .6 0 0 ∪ .3 { fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100 } at -.6 0 0 size .25';
// every control of the open graph named, ops by their notation
async function sweep() {
  const s = await fe(() => window.__fe.labelSweep());
  const bad = s.filter((q) => !q.text), kinds = [...new Set(s.map((q) => q.kind))];
  return { s, bad, kinds };
}
async function labelChecks(pre) {
  await check(`${pre}labels: every graph control named`, async () => {
    await LABEL_FORMULA(); await settle(6);
    await fe(() => window.__fe.graph(true)); await sleep(500);
    const g = await sweep();
    const ops = g.s.filter((q) => q.kind === 'op').map((q) => q.text);
    await fe(() => window.__fe.graph(false));
    await fe((t) => window.__fe.collage(t), TWO); await settle(6);
    await fe(() => window.__fe.graph(true)); await sleep(400);
    const c = await sweep(), join = c.s.find((q) => q.kind === 'join');
    await fe(() => { window.__fe.graph(false); window.__fe.collage(null); });
    const want = ['op', 'edge', 'letter', 'count', 'letterPlus', 'chainPlus', 'shade', 'shadeOut', 'driver'], cwant = ['join', 'piece', 'pieceOp', 'plus', 'out'];
    const missing = [...want.filter((k) => !g.kinds.includes(k)), ...cwant.filter((k) => !c.kinds.includes(k))];
    return { ok: !g.bad.length && !c.bad.length && !missing.length && ops.includes('fold.box') && ops.includes('+c') && join && join.text === 'smooth union · quad',
      note: `${g.s.length} + ${c.s.length} controls, unnamed ${JSON.stringify([...g.bad, ...c.bad].slice(0, 4))}${missing.length ? ', no ' + missing : ''}; ops ${ops.join(' ')}; join "${join && join.text}"` };
  });
  await check(`${pre}labels: toggle row and key row named`, async () => {
    if (!(await tg()).row) await press(await markAt());
    const names = [];
    for (const k of ['graph', 'structure', 'mode']) { const at = await glyphAt(k); names.push(at && (await fe(([x, y, t]) => window.__fe.labelAt(x, y, t), [...at, !DESK]))); }
    await fe(() => window.__fe.graph(false));
    // the structure layer's row (on touch) and exports
    if (!(await input()).structure) await page.keyboard.press('Tab').catch(() => {});
    await sleep(200);
    const keys = await fe(() => [...document.querySelectorAll('#structure [data-key], #structure [data-export]')].map((e) => { const r = e.getBoundingClientRect(); return window.__fe.labelAt(r.x + r.width / 2, r.y + r.height / 2); }));
    if ((await input()).structure) await page.keyboard.press('Tab').catch(() => {});
    const ok = names.every(Boolean) && names[0].text === 'graph' && /mode$/.test(names[2].text) && keys.length >= 4 && keys.every(Boolean)
      && (DESK ? names[0].key === 'G' && names[1].key === 'Tab' : names.every((n) => !n.key));
    return { ok, note: `${names.map((n) => n && n.text + (n.key ? ` [${n.key}]` : '')).join(', ')}; structure ${keys.map((n) => n && n.text).join(', ')}` };
  });
}

// ---- the graph by finger -----------------------------------------------------------------------------
const openGraph = async (text) => {
  if (text) { await fe((t) => window.__fe.setFormula(t), text); await settle(6); }
  await fe(() => window.__fe.graph(true)); await sleep(500);
};

await check('graph: press = thumbnail, select', async () => {
  await openGraph('abs · sort · scale 3 · + -2 -2 0 | bulb 8 · +c ×9 AAB seed=7');
  const g = (await input()).graph, q = g.nodes[1];
  await T.down(1, q.x, q.y); await sleep(700);
  const a = (await input()).graph;
  await T.upAll(); await sleep(200);
  const b = (await input()).graph;
  await shot('graph');
  return { ok: a.hover === q.id && a.thumb && b.selected === q.id, note: `hover ${a.hover}, thumbnail ${a.thumb}, selected ${b.selected}` };
});

await check('graph: letter drag cycles', async () => {
  const g = (await input()).graph, L = g.letters[0];
  const w0 = await fe(() => window.__fe.state.formula.schedule);
  await T.down(1, L.x, L.y); await sleep(60);
  await T.stroke([1], [[L.x, L.y]], [[L.x, L.y - 22]], 6);
  await T.upAll(); await sleep(200);
  const w1 = await fe(() => window.__fe.state.formula.schedule);
  return { ok: w1 !== w0 && w1.length === w0.length, note: `${w0} → ${w1}` };
});

await check('graph: pinch zooms, closed folds', async () => {
  await T.down(1, cx - 40, cy); await T.down(2, cx + 40, cy);
  await T.stroke([1, 2], [[cx - 40, cy], [cx + 40, cy]], [[cx - 120, cy], [cx + 120, cy]]);
  await T.upAll(); await sleep(150);
  const a = await input();
  await shot('graph-zoom');
  await T.down(1, cx - 150, cy); await T.down(2, cx + 150, cy);
  const mid = await input();
  await T.stroke([1, 2], [[cx - 150, cy], [cx + 150, cy]], [[cx - 10, cy], [cx + 10, cy]], 16);
  await T.upAll(); await sleep(200);
  const b = await input();
  return { ok: a.graph && a.graph.k > 1.5 && !!mid.graph && !b.graph, note: `×${a.graph && a.graph.k.toFixed(2)}, open under two fingers ${!!mid.graph}, then folded ${!b.graph}` };
});

await check('graph: fling a node = Delete', async () => {
  await openGraph();
  const g = (await input()).graph, n0 = g.nodes.length, q = g.nodes[0];
  await T.down(1, q.x, q.y); await sleep(60);
  await T.stroke([1], [[q.x, q.y]], [[q.x, 30]], 12);
  await T.upAll(); await sleep(300);
  const b = (await input()).graph;
  return { ok: b && b.nodes.length === n0 - 1, note: `${n0} → ${b && b.nodes.length} ops (from ${q.x | 0},${q.y | 0}, zone ${g.zone.map((v) => v | 0)})` };
});

await check('graph: three-finger tap = Delete', async () => {
  const g = (await input()).graph, q = g.nodes[0], n0 = g.nodes.length;
  await T.tap([[q.x, q.y]]); await sleep(200);
  const a = (await input()).graph;
  await T.tap([[cx - 60, cy + 200], [cx, cy + 240], [cx + 60, cy + 200]]); await sleep(300);
  const b = (await input()).graph;
  return { ok: a.selected === q.id && b && b.nodes.length === n0 - 1, note: `selected ${a.selected}, ${n0} → ${b && b.nodes.length} ops` };
});

await check('graph: hue ring, second finger', async () => {
  // a shaded formula: one ramp on the orbit's count; select the ramp, hold a stop, a second finger sets
  // lightness (up) and alpha (sideways)
  await fe(async () => {
    const F = await import('./core/index.js'), S = await import('./core/shade.js');
    const f = { ...F.normalize(F.parse('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100')), shade: { nodes: [{ id: 'c', type: 'col' }, { id: 'r1', type: 'ramp', in: { v: 'c' }, p: S.rampPreset('fire') }], out: { color: 'r1' } } };
    window.__fe.graph(false);
    window.__fe.setFormula(F.format(F.normalize(f)));
  });
  await openGraph();
  let sv = await fe(() => window.__fe.shadeView);
  const r1 = sv.items.find((q) => q.id === 'r1');
  await T.tap([[r1.x, r1.y - 6]]); await sleep(250);   // above its output dot
  sv = await fe(() => window.__fe.shadeView);
  if (!sv.editor) return { ok: false, note: `no ramp editor (selected ${sv.selected})` };
  const st = sv.editor.stops[1] || sv.editor.stops[0];
  const t0 = await fe(() => window.__fe.state.text);
  await T.down(1, st.x, st.y); await sleep(500);
  const a = await fe(() => window.__fe.shadeView.hue);
  await shot('hue');
  await T.down(2, cx, cy + 250);
  await T.stroke([2], [[cx, cy + 250]], [[cx + 60, cy + 150]], 8);
  await T.up(2); await sleep(100);
  await T.upAll(); await sleep(300);
  const t1 = await fe(() => window.__fe.state.text);
  await fe(() => window.__fe.graph(false));
  return { ok: a && t1 !== t0, note: `ring ${a}, stop's colour changed ${t1 !== t0}` };
});

await check('graph: two-finger tap = Esc', async () => {
  // a selected op: the first tap lets the selection go, the second folds the graph
  await openGraph();
  const q = (await input()).graph.nodes[0];
  await T.tap([[q.x, q.y]]); await sleep(200);
  const a = (await input()).graph;
  await T.tap([[cx - 40, cy + 200], [cx + 40, cy + 200]]); await sleep(200);
  const b = await input();
  await T.tap([[cx - 40, cy + 200], [cx + 40, cy + 200]]); await sleep(200);
  const c = await input();
  return { ok: a.selected === q.id && b.graph && b.graph.selected === null && !c.graph, note: `selected ${a.selected}, then ${b.graph && b.graph.selected}, then closed ${!c.graph}` };
});

await labelChecks('');
await check('labels: finger hold names it, thumbnail kept', async () => {
  await LABEL_FORMULA(); await settle(6);
  await fe(() => window.__fe.graph(true)); await sleep(500);
  // (A1: its thumbnail is the field without it, the binding on A2's scale re-pointed to A1 as a delete would)
  const g = (await input()).graph, q = g.nodes[1];
  await T.down(1, q.x, q.y); await sleep(250);
  const early = (await input()).label;
  await sleep(550);
  // (the thumbnail of a driven formula waits for the drivers' march if it is still compiling: a cold
  // compile can outlast the hold so far, so the finger stays down until it lands)
  await page.waitForFunction(() => window.__fe.input.graph && window.__fe.input.graph.thumb, null, { timeout: 8000 }).catch(() => {});
  const a = await input();
  const thumb = await fe(() => { const e = document.querySelector('#grab image'); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
  await shot('labels-hold');
  await T.upAll(); await sleep(200);
  const b = await input();
  const L = a.label, box = L && L.box;
  const apart = box && thumb && (box[0] > thumb[0] + thumb[2] || box[0] + box[2] < thumb[0] || box[1] > thumb[1] + thumb[3] || box[1] + box[3] < thumb[1]);
  // a hold selects as a tap does, and nothing more
  return { ok: !early && L && L.text === 'sort' && !L.key && box[1] + box[3] < q.y - 20 && a.graph.thumb && apart && !b.label && b.graph.selected === q.id && !b.graph.picker,
    note: `at 250 ms ${early && early.text}; "${L && L.text}" above the finger ${box && (q.y - box[1] - box[3]) | 0} px, thumbnail ${a.graph.thumb} apart ${apart}; gone on release ${!b.label}, selected ${b.graph.selected}` };
});
await check('labels: second finger, field hold', async () => {
  if (!(await input()).graph) { await fe(() => window.__fe.graph(true)); await sleep(500); }
  const q = (await input()).graph.nodes[0];
  await T.down(1, q.x, q.y); await sleep(100); await T.down(2, q.x - 120, q.y + 120); await sleep(600);
  const a = await input();
  await T.upAll(); await sleep(200);
  await fe(() => { window.__fe.graph(false); window.__fe.setFormula('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100'); window.__fe.setCamera([-1.979, -1.43, -2.071], -1.156, -0.2); });
  await settle(20);
  // the field (the arrival's room): nothing to name, and the ring still opens (as 'ring: hold' waits for it)
  await T.down(1, cx, cy); await sleep(800);
  const b = await input();
  await sleep(1800);
  const c = await input();
  await T.upAll(); await sleep(300);
  return { ok: !a.label && !b.label && !!b.grab && !!c.ring && !c.label, note: `two fingers label ${a.label && a.label.text}; field hold label ${b.label && b.label.text}, grab ${!!b.grab}, ring ${!!c.ring}` };
});

await check('collage: GPU sense, the lens by a resting finger', async () => {
  if ((await input()).structure) { await T.tap([[20, H - 20]]); await sleep(200); }
  await page.waitForFunction(() => !window.__fe.state.trans, null, { timeout: 5000 });
  const r = await collageOnGpu();
  const t0 = await fe(() => window.__fe.state.text);
  await T.down(1, cx, cy); await sleep(900);
  await T.down(2, cx + 120, cy + 160); await sleep(1500);
  const a = await input();
  await T.stroke([1], [[cx, cy]], [[cx + 40, cy + 30]], 6);
  await sleep(200);
  const t1 = await fe(() => window.__fe.state.text);
  await T.up(2); await sleep(100);
  await T.upAll(); await sleep(200);
  await fe(() => window.__fe.collage(null));
  return { ok: r.hits > 0 && a.lens && t1 !== t0, note: `${r.hits} hits, lens ${a.lens}, edited ${t1 !== t0}` };
});

// ---- the collage's gizmo by finger, its snap by a resting finger -----------------------------------------
await check('gizmo: finger drag, rest snaps', async () => {
  if ((await input()).structure) { await T.tap([[20, H - 20]]); await sleep(200); }
  await page.waitForFunction(() => !window.__fe.state.trans, null, { timeout: 5000 });
  await fe(() => window.__fe.collage('{ bulb 8 · +c ×10 bail=2 } at .6 0 0 ∪ .3 { fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100 } at -.6 0 0 size .25'));
  await fe(() => window.__fe.setCamera([0, 0, -6], 0, 0)); await settle(20);
  await page.waitForFunction(() => !!window.__fe.state.collage, null, { timeout: 5000 });
  await fe(() => window.__fe.pick(0)); await sleep(200);
  const G = await fe(() => window.__fe.gizmo);
  if (!G) return { ok: false, note: 'no gizmo ' + JSON.stringify(await input()) };
  await shot('gizmo');
  const c0 = await fe(() => JSON.stringify(window.__fe.state.collage.pieces[0].place));
  // the corner, pressed 12 px off (a finger's slop), then with a resting finger
  const [x, y] = G.corner;
  await T.down(1, x + 12, y + 8); await sleep(60);
  const a = await input();
  await T.down(2, 40, H - 200);
  await T.stroke([1], [[x + 12, y + 8]], [[x + 60, y + 50]], 8);
  const s = await fe(() => window.__fe.state.collage.pieces[0].place.s);
  await T.upAll(); await sleep(200);
  const c1 = await fe(() => JSON.stringify(window.__fe.state.collage.pieces[0].place));
  await fe(() => window.__fe.collage(null));
  return { ok: a.gz === 'corner' && c1 !== c0 && String(+s.toPrecision(2)) === String(s), note: `held ${a.gz}, scale ${s} (two figures: snapped)` };
});

// ---- the gizmo's centre (2026-10-29): a tap flips local / world, a drag moves in the screen's plane --------
// down / move / up by finger or by mouse
const hand = DESK
  ? { down: (x, y) => page.mouse.move(x, y).then(() => page.mouse.down()), move: (x, y) => page.mouse.move(x, y, { steps: 6 }), up: () => page.mouse.up() }
  : { down: (x, y) => T.down(1, x, y), move: (x, y) => T.move(1, x, y), up: () => T.upAll() };
await check(`${DESK ? 'desktop: ' : ''}gizmo: centre tap = world, drag moves`, async () => {
  if ((await input()).structure) await page.keyboard.press('Tab').catch(() => {});
  await page.waitForFunction(() => !window.__fe.state.trans, null, { timeout: 5000 });
  await fe(() => window.__fe.collage('{ bulb 8 · +c ×10 bail=2 } at .6 0 0 ∪ .3 { fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100 } at -.6 0 0 size .25'));
  await fe(() => window.__fe.setCamera([0, 0, -6], 0, 0)); await settle(20);
  await fe(() => { window.__fe.pick(0); window.__fe.gizmoWorld(false); window.__fe.gizmoDrag('ring', 0, 60); });
  await sleep(200);
  const G0 = await fe(() => window.__fe.gizmo);
  const slop = DESK ? 3 : 9;
  // a tap (a finger's lands off the dot) flips the axes to the world's; the label says so
  await hand.down(G0.O[0] + slop, G0.O[1] - slop); await sleep(80); await hand.up(); await sleep(200);
  const G1 = await fe(() => window.__fe.gizmo);
  const L = await fe(([x, y, t]) => window.__fe.labelAt(x, y, t), [G1.O[0], G1.O[1], !DESK]);
  const turned = G0.axes.some((t, k) => Math.hypot(t[0] - G1.axes[k][0], t[1] - G1.axes[k][1]) > 4);
  await shot(`${DESK ? 'desktop-' : ''}gizmo-world`);
  // a finger held to read the label flips nothing
  let held = true;
  if (!DESK) { await hand.down(G1.O[0], G1.O[1]); await sleep(650); await hand.up(); await sleep(150); held = (await fe(() => window.__fe.gizmo)).world; }
  // a drag from the centre: the piece follows the hand in the screen's plane
  const p0 = await fe(() => ({ ...window.__fe.state.collage.pieces[0].place }));
  await hand.down(G1.O[0], G1.O[1]); await sleep(60);
  const gzk = (await input()).gz;
  await hand.move(G1.O[0] + 50, G1.O[1] - 30); await sleep(60); await hand.up(); await sleep(200);
  const G2 = await fe(() => window.__fe.gizmo), p1 = await fe(() => ({ ...window.__fe.state.collage.pieces[0].place }));
  const dO = [G2.O[0] - G1.O[0], G2.O[1] - G1.O[1]];
  await fe(() => { window.__fe.gizmoWorld(false); window.__fe.collage(null); });
  return { ok: G1.world && turned && L && L.text === 'world axes' && held && gzk === 'centre' && G2.world && Math.abs(dO[0] - 50) < 4 && Math.abs(dO[1] + 30) < 4 && p1.rx === p0.rx && p1.s === p0.s,
    note: `world ${G1.world}, axes turned ${turned}, label "${L && L.text}", hold keeps ${held}; drag ${gzk}: centre moved ${dO.map((v) => v.toFixed(1))}` };
});

// ---- colour defaults (2026-10-29): a ramp added on the colour link keeps the look; its presets open -------
await check(`${DESK ? 'desktop: ' : ''}graph: new ramp keeps the look, presets beside it`, async () => {
  await fe(async () => {
    const F = await import('./core/index.js'), SE = await import('./core/shade-edit.js');
    window.__fe.graph(false); window.__fe.collage(null);
    window.__fe.setFormula(F.format(SE.shadeOn(F.parse('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100'))));
  });
  await settle(6);
  await fe(() => window.__fe.graph(true)); await sleep(500);
  const colourOf = () => fe(async () => {
    const F = await import('./core/index.js'), S = await import('./core/shade.js');
    const sh = F.parse(window.__fe.state.text).shade;
    return [0.05, 0.3, 0.47, 0.8].map((col) => S.evalShade(sh, { col, trap: 0.4, facing: 0.6, depth: 0.9 }).color.map((x) => +x.toFixed(6)).join());
  });
  const c0 = await colourOf();
  let sv = await fe(() => window.__fe.shadeView);
  const out = sv.outs.find((o) => o.port === 'color');
  // hold the colour output: the ring of colour nodes; the ramp (first, at the top) chosen
  await hand.down(out.x, out.y); await sleep(700);
  sv = await fe(() => window.__fe.shadeView);
  if (!sv.picker) { await hand.up(); return { ok: false, note: 'no ring on the colour output' }; }
  const [ax, ay] = sv.picker.at;
  await hand.move(ax, ay - sv.picker.r); await sleep(80); await hand.up(); await sleep(400);
  sv = await fe(() => window.__fe.shadeView);
  const c1 = await colourOf(), types = sv.items.map((q) => q.type);
  const P = sv.picker;
  await shot(`${DESK ? 'desktop-' : ''}ramp-presets`);
  if (!P) return { ok: false, note: `no presets after the add (${types.join(' ')})` };
  // the gradients are named on a rest or a hold; a tap on the first (oil) takes it and shuts the ring
  const name = await fe(([x, y, t]) => window.__fe.labelAt(x, y, t), [P.at[0], P.at[1] - P.r, !DESK]);
  const before = await fe(() => window.__fe.state.text);
  if (DESK) await page.mouse.click(P.at[0], P.at[1] - P.r); else await T.tap([[P.at[0], P.at[1] - P.r]]);
  await sleep(400);
  const a = await fe(async () => {
    const F = await import('./core/index.js'), S = await import('./core/shade.js');
    const sh = F.parse(window.__fe.state.text).shade, r = sh.nodes.find((n) => n.id === sh.out.color);
    return { oil: JSON.stringify(r.p.stops) === JSON.stringify(S.normShade({ nodes: [{ id: 'x', type: 'ramp', in: {}, p: S.rampPreset('oil') }], out: { color: 'x' } }).nodes[0].p.stops), reads: sh.nodes.find((n) => n.id === r.in.v).type, picker: !!window.__fe.shadeView.picker };
  });
  // a tap elsewhere shuts a ring left open without a change
  await fe(() => window.__fe.graph(false));
  return { ok: c1.join('|') === c0.join('|') && types.filter((t) => t === 'ramp').length === 2 && P.sticky && P.n === 7 && P.labs[0] === 'oil ramp' && name && name.text === 'oil ramp' && a.oil && a.reads === 'facing' && !a.picker && before !== (await fe(() => window.__fe.state.text)) ,
    note: `same colour ${c1.join('|') === c0.join('|')}, ${types.join(' ')}; presets open ${!!P} (${P.n}, sticky ${P.sticky}, "${name && name.text}"); oil taken ${a.oil} reading ${a.reads}, ring shut ${!a.picker}` };
});

// ---- the overlay toggles (DESIGN.md "Overlay toggles"): the menu mark's row, by finger or mouse -----------
// the mark, then the glyph (the row is out for one choice)
async function pressToggle(k) {
  if (!(await tg()).row) await press(await markAt());
  const at = await glyphAt(k);
  if (!at) throw new Error(`no glyph ${k}`);
  await press(at);
}
async function toggleChecks(pre) {
  await check(`${pre}toggles: mark unfolds, folds by itself`, async () => {
    await fe(() => { window.__fe.graph(false); window.__fe.surface(false); });
    await press(await markAt());
    const a = await tg(), menu = await fe(() => document.querySelector('#site-menu .menuToggle input').checked);
    const n = await fe(() => document.querySelectorAll('#toggles [data-toggle]').length);
    await shot(`${DESK ? 'desktop-' : ''}toggles-row`);
    await sleep(4300);
    const b = await tg();
    return { ok: a.row && !menu && n === 9 && !b.row, note: `row ${a.row} (${n} glyphs), site menu ${menu}, folded ${!b.row}` };
  });
  await check(`${pre}toggles: second press = site menu`, async () => {
    const m = await markAt();
    await press(m);
    const a = await tg();
    await press(m);
    const b = await tg(), open = await fe(() => document.querySelector('#site-menu .menuToggle input').checked);
    // the burger carries the docs, in a new tab
    const docs = await fe(() => { const e = [...document.querySelectorAll('#site-menu-panel a')].find((q) => q.textContent.trim() === 'docs'); return e && { href: e.href, target: e.target, seen: e.getBoundingClientRect().height > 0 }; });
    await shot(`${DESK ? 'desktop-' : ''}toggles-menu`);
    await press(m);
    const shut = await fe(() => !document.querySelector('#site-menu .menuToggle input').checked);
    return { ok: a.row && !b.row && open && shut && !!docs && docs.seen && /\/paper\.html$/.test(docs.href) && docs.target === '_blank', note: `row ${a.row}, then site menu ${open} (row folded ${!b.row}), docs ${docs && docs.href.split('/').pop()}, then closed ${shut}` };
  });
  await check(`${pre}surface: a hold on open ground drops a site`, async () => {
    await fe(() => { window.__fe.graph(false); window.__fe.surface(true); });
    await sleep(300);
    const r = await fe(() => {
      const S = window.__fe.surfaceSites(), L = Math.min(innerWidth, innerHeight) * 0.84, cx = innerWidth / 2, cy = innerHeight / 2;
      let best = null, bd = -1;
      for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) {
        const x = i / 10, y = j / 10, d = Math.min(...S.map((q) => Math.hypot(q.at[0] - x, q.at[1] - y)));
        if (d > bd) { bd = d; best = [cx + (x * L) / 2, cy - (y * L) / 2]; }
      }
      return { n: S.length, at: best };
    });
    if (DESK) { await page.mouse.move(...r.at); await page.mouse.down(); await sleep(800); await page.mouse.up(); }
    else { await T.down(1, ...r.at); await sleep(800); await T.upAll(); }
    await sleep(250);
    const n1 = await fe(() => window.__fe.surfaceSites().length);
    if (n1 > r.n) await fe((k) => window.__fe.surfaceRemove(k), n1 - 1);
    await fe(() => window.__fe.surface(false));
    return { ok: n1 === r.n + 1, note: `${r.n} sites, then ${n1}` };
  });
  await check(`${pre}toggles: docs opens the paper in a new tab`, async () => {
    await fe(() => window.__fe.hold());   // the drift would change the formula under the check
    const t0 = await fe(() => window.__fe.state.text), url0 = page.url().split('#')[0];
    const [tab] = await Promise.all([ctx.waitForEvent('page', { timeout: 8000 }), pressToggle('docs')]);
    await tab.waitForLoadState('domcontentloaded');
    const url = tab.url(), title = await tab.title();
    await tab.close();
    const t1 = await fe(() => window.__fe.state.text), b = await tg();
    return { ok: /\/paper\.html$/.test(url) && title.includes('Tool by Tool') && t1 === t0 && page.url().split('#')[0] === url0 && !b.row, note: `${url.split('/').pop()}, formula kept ${t1 === t0}, row folded ${!b.row}` };
  });
  await check(`${pre}toggles: each overlay, bright when on`, async () => {
    const seen = [];
    for (const k of ['graph', 'surface', 'structure', 'lyap']) {
      const a = (await tg()).on[k];
      await pressToggle(k);
      const b = await tg();
      if (k === 'surface') await shot(`${DESK ? 'desktop-' : ''}toggles-surface`);
      await pressToggle(k);
      const c = (await tg()).on[k];
      seen.push(`${k} ${a}→${b.on[k]}→${c}${b.row ? ' (row still out)' : ''}`);
      if (a || !b.on[k] || c || b.row) return { ok: false, note: seen.join(', ') };
    }
    // the mode: pull → push → loop → pull, its glyph each mode's own
    const modes = [(await input()).mode];
    for (let i = 0; i < 3; i++) { await pressToggle('mode'); await page.waitForFunction(() => !window.__fe.state.trans, null, { timeout: 5000 }).catch(() => {}); modes.push((await input()).mode); }
    seen.push(modes.join('→'));
    return { ok: new Set(modes.slice(0, 3)).size === 3 && modes[3] === modes[0], note: seen.join(', ') };
  });
  await check(`${pre}toggles: shading frame, drivers' lane`, async () => {
    await fe(() => window.__fe.setFormula('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100'));
    await pressToggle('shade');
    // (the frame is drawn once the graph has unfolded: 260 ms)
    const shDrawn = async () => { await sleep(150); return fe(() => !!document.querySelector('#grab .sh')); };
    const a = await tg(), z0 = (await input()).graph.zone, s0 = await shDrawn();
    await shot(`${DESK ? 'desktop-' : ''}toggles-graph`);
    await pressToggle('shade');
    const b = await tg(), z1 = (await input()).graph.zone, s1 = await shDrawn();
    await pressToggle('drive');
    const c = await tg();
    await pressToggle('shade'); await pressToggle('drive');
    const d = await tg();
    await pressToggle('graph');
    const e = await tg();
    // the network takes the room (at most its full scale: a desktop window may already show it so)
    const wider = z1[2] - z1[0] > z0[2] - z0[0] || (DESK && z1[2] - z1[0] === z0[2] - z0[0]);
    return { ok: a.on.graph && a.on.shade && s0 && !s1 && !b.on.shade && b.on.graph && wider && !c.on.drive && d.on.shade && d.on.drive && !e.on.graph,
      note: `opens with it ${a.on.shade && s0}; folded away ${!b.on.shade && !s1} (network ${(z0[2] - z0[0]) | 0} → ${(z1[2] - z1[0]) | 0} px); lane ${!c.on.drive ? 'away' : 'kept'}; both back ${d.on.shade && d.on.drive}; graph closed ${!e.on.graph}` };
  });
  await check(`${pre}toggles: collage, add a piece`, async () => {
    await fe(() => { window.__fe.collage(null); window.__fe.setFormula('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100'); window.__fe.setCamera([0, 0, -6], 0, 0); });
    await settle(10);
    const vw = DESK ? 1280 : W, vh = DESK ? 800 : H, L = Math.min(vw, vh) * 0.84;
    const scr = (at) => [vw / 2 + (at[0] * L) / 2, vh / 2 - (at[1] * L) / 2];
    const a = await tg();
    await pressToggle('collage');
    const b = await tg();
    const sites = await fe(() => window.__fe.surfaceSites());
    await shot(`${DESK ? 'desktop-' : ''}toggles-add`);
    await press(scr(sites[0].at)); await sleep(200);
    const c = await tg(), n1 = await fe(() => window.__fe.state.collage && window.__fe.state.collage.pieces.length);
    // the collage graph's plus: the Metasurface again, a tap on open ground adds the formula there
    await pressToggle('collage');
    const g = (await input()).cgraph;
    if (!g || !g.plus) return { ok: false, note: `no collage graph plus (${JSON.stringify(c)})` };
    await shot(`${DESK ? 'desktop-' : ''}toggles-cgraph`);
    await press(g.plus);
    const d = await tg();
    const pts = await fe(() => window.__fe.surfaceSites().map((s) => s.at));
    const ground = [[0.1, -0.9], [-0.9, 0.1], [0.9, 0.9], [-0.5, -0.5], [0.45, 0.05]].find((p) => pts.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.25));
    await press(scr(ground)); await sleep(300);
    const e = await input(), n2 = await fe(() => window.__fe.state.collage && window.__fe.state.collage.pieces.length);
    await shot(`${DESK ? 'desktop-' : ''}toggles-added`);
    await fe(() => { window.__fe.graph(false); window.__fe.collage(null); });
    return { ok: !a.on.collage && b.add === 'glyph' && !c.add && c.on.collage && n1 === 2 && d.add === 'graph' && n2 === 3 && !!e.cgraph && !e.surf,
      note: `add mode ${b.add} → ${n1} pieces, bright ${c.on.collage}; plus → ${d.add} → ${n2} pieces, back in the collage graph ${!!e.cgraph}` };
  });
}
await toggleChecks(DESK ? 'desktop: ' : '');
if (DESK) await check('desktop: keys beside the row', async () => {
  await page.keyboard.press('KeyG'); await sleep(200);
  const a = await tg();
  await page.keyboard.press('KeyG'); await page.keyboard.press('KeyM'); await sleep(200);
  const b = await tg();
  await page.keyboard.press('KeyM'); await sleep(200);
  return { ok: a.on.graph && b.on.surface && !b.on.graph, note: `G ${a.on.graph}, M ${b.on.surface}` };
});

if (DESK) await labelChecks('desktop: ');
if (DESK) await check('desktop: labels: rest names, move clears', async () => {
  const M = page.mouse;
  await LABEL_FORMULA(); await settle(6);
  await fe(() => window.__fe.graph(true)); await sleep(500);
  const q = (await input()).graph.nodes[2];
  await M.move(q.x - 30, q.y - 30); await M.move(q.x, q.y, { steps: 4 }); await sleep(200);
  const early = (await input()).label;
  await sleep(400);
  const a = await input();
  await shot('desktop-labels-node');
  await M.move(q.x + 2, q.y + 1); await sleep(50);
  const b = await input();
  await M.move(q.x + 40, q.y + 40, { steps: 3 }); await sleep(50);
  const c = await input();
  // the toggle row: below its glyph, with the key (the mark pressed while the row is out would open the site menu)
  if (!(await tg()).row) await press(await markAt());
  const at = await glyphAt('graph');
  await M.move(at[0], at[1], { steps: 3 }); await sleep(600);
  const d = await input();
  await shot('desktop-labels-toggle');
  await fe(() => window.__fe.graph(false));
  const L = a.label;
  return { ok: !early && L && L.text === 'scale' && L.box[0] > q.x && !!b.label && !c.label && d.label && d.label.text === 'graph' && d.label.key === 'G' && d.label.box[1] > at[1],
    note: `at 200 ms ${early && early.text}; "${L && L.text}" right of the node ${L && (L.box[0] - q.x) | 0} px; kept on a 2 px tremor ${!!b.label}, gone on a move ${!c.label}; toggle "${d.label && d.label.text}" [${d.label && d.label.key}] below ${d.label && d.label.box[1] > at[1]}` };
});

// ---- subgraphs ---------------------------------------------------------------------------------------
const SUB_TEXT = 'fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×9 bail=100';
const subOf = () => fe(() => { const f = window.__fe.state.formula; return { sub: f.sub || null, text: window.__fe.state.text, ops: f.slots.flat().map((o) => o.op) }; });
const nodeOf = async (id) => (await input()).graph.nodes.find((q) => q.id === id);
const nodeUse = async (l) => (await input()).graph.nodes.find((q) => q.use === l);

await check(`${DESK ? 'desktop: ' : ''}subgraph: run, wrap, place`, async () => {
  await openGraph(SUB_TEXT);
  const a = await nodeOf('A1'), b = await nodeOf('A2');
  if (DESK) {
    await page.keyboard.down('Shift'); await page.mouse.click(a.x, a.y); await sleep(80); await page.mouse.click(b.x, b.y); await page.keyboard.up('Shift');
  } else {
    await T.down(1, a.x, a.y); await sleep(80); await T.down(2, b.x, b.y); await sleep(60); await T.up(2); await T.upAll();
  }
  await sleep(200);
  const g = (await input()).graph;
  if (process.env.SUBDBG) console.log(JSON.stringify({ a, b, g }));
  await shot(`${DESK ? 'desktop-' : ''}sub-run`);
  if (!g.bracket) return { ok: false, note: `no bracket (run ${JSON.stringify(g.run)})` };
  await press([g.bracket.x, g.bracket.y]); await sleep(150);
  const f1 = await subOf(), u = await nodeUse('a');
  await shot(`${DESK ? 'desktop-' : ''}sub-wrapped`);
  // another use, from the ring on the edge below +c
  const c = (await input()).graph.nodes.find((q) => q.id === 'A2' || q.id === 'A3');
  const ex = c.x, ey = c.y + ((await input()).graph.zone[3] - c.y) * 0.32 ;
  if (DESK) { await page.mouse.move(ex, ey); await page.mouse.down(); await sleep(420); } else { await T.down(1, ex, ey); await sleep(420); }
  const ring = await fe(() => window.__fe.ringItems && window.__fe.ringItems());
  await shot(`${DESK ? 'desktop-' : ''}sub-ring`);
  // the first item past the fork is the subgraph: straight to one step clockwise of twelve
  const R = 96, n = ring ? ring.n : 24, at = ring ? ring.at : [ex, ey], ang = (1 / n) * Math.PI * 2 - Math.PI / 2;
  const tx = at[0] + Math.cos(ang) * R, ty = at[1] + Math.sin(ang) * R;
  if (DESK) { await page.mouse.move(tx, ty, { steps: 6 }); await sleep(60); await page.mouse.up(); } else { await T.stroke([1], [[ex, ey]], [[tx, ty]], 8); await T.upAll(); }
  await sleep(250);
  const f2 = await subOf();
  return { ok: !!f1.sub && f1.sub[0].n === 2 && !!u && !!f2.sub && f2.sub[0].uses.length === 2 && f2.ops.length === 6, note: `${f1.text}; ring item "${ring && ring.sel}"; ${f2.text}` };
});

await check(`${DESK ? 'desktop: ' : ''}subgraph: open, expose, per use`, async () => {
  await fe(() => window.__fe.graph(false));
  await openGraph('fold.box 1 · a( fold.sphere .5 1 · scale 2.5 ) · +c · a( ) ×9 bail=100');
  const u = await nodeUse('a');
  const dbl = async (q) => { if (DESK) { await page.mouse.click(q.x, q.y); await sleep(90); await page.mouse.click(q.x, q.y); } else { await T.tap([[q.x, q.y]]); await sleep(90); await T.tap([[q.x, q.y]]); } await sleep(250); };
  await dbl(u);
  const g = (await input()).graph;
  await shot(`${DESK ? 'desktop-' : ''}sub-open`);
  if (!g.frame) return { ok: false, note: `not open (${JSON.stringify(g.open)})` };
  // select scale inside, pull its line up off itself and drop it on the frame
  const sc = await nodeOf('A2');
  await press([sc.x, sc.y]); await sleep(150);
  const L = await fe(() => window.__fe.opLines());
  if (!L || !L.length) return { ok: false, note: 'no lines' };
  const line = L[0], mx = (line.x1 + line.x2) / 2;
  const tx = g.frame.x, ty = g.frame.y + g.frame.h / 2;
  if (DESK) { await page.mouse.move(mx, line.y); await page.mouse.down(); await page.mouse.move(mx, line.y - 26, { steps: 4 }); await page.mouse.move(tx, ty, { steps: 8 }); await sleep(60); await page.mouse.up(); }
  else { await T.down(1, mx, line.y); await T.stroke([1], [[mx, line.y]], [[mx, line.y - 26]], 4); await T.stroke([1], [[mx, line.y - 26]], [[tx, ty]], 8); await T.upAll(); }
  await sleep(250);
  const f1 = await subOf();
  await shot(`${DESK ? 'desktop-' : ''}sub-exposed`);
  // close it, select the second use: its own line
  for (let i = 0; i < 2 && (await input()).graph.open; i++) { if (DESK) await page.keyboard.press('Escape'); else await T.tap([[cx - 30, 60], [cx + 30, 60]]); await sleep(150); }
  const closed = !(await input()).graph.open;
  const second = (await input()).graph.nodes.filter((q) => q.use === 'a')[1];
  await press([second.x, second.y]); await sleep(120);
  const l2 = await fe(() => window.__fe.opLines());
  const m2 = (l2[0].x1 + l2[0].x2) / 2;
  if (DESK) { await page.mouse.move(m2, l2[0].y); await page.mouse.down(); await page.mouse.move(m2 + 30, l2[0].y, { steps: 5 }); await page.mouse.up(); }
  else { await T.down(1, m2, l2[0].y); await T.stroke([1], [[m2, l2[0].y]], [[m2 + 30, l2[0].y]], 5); await T.upAll(); }
  await sleep(200);
  const f2 = await fe(() => window.__fe.state.formula.slots[0].filter((o) => o.op === 'scale').map((o) => o.p.s));
  await shot(`${DESK ? 'desktop-' : ''}sub-own-line`);
  return { ok: f1.sub && f1.sub[0].expose.includes('1.s') && closed && l2.length === 1 && f2[0] === 2.5 && f2[1] !== 2.5, note: `exposed ${f1.sub && f1.sub[0].expose}; closed ${closed}; scales ${f2}; ${await fe(() => window.__fe.state.text)}` };
});

await check(`${DESK ? 'desktop: ' : ''}subgraph: copy, detach, delete`, async () => {
  await fe(() => window.__fe.graph(false));
  await openGraph('a( abs · scale 2 ) · +c · fold.box ×9 bail=100');
  const u = await nodeUse('a'), last = (await input()).graph.nodes.at(-1);
  const zone = (await input()).graph.zone, tx = last.x, ty = last.y + (zone[3] - last.y) * 0.32;
  // a drag onto the last edge with the modifier: a copy
  if (DESK) { await page.mouse.move(u.x, u.y); await page.mouse.down(); await page.mouse.move(u.x + 10, u.y + 10, { steps: 3 }); await page.mouse.move(tx, ty, { steps: 8 }); await sleep(50); await page.keyboard.down('Shift'); await page.mouse.up(); await page.keyboard.up('Shift'); }
  else { await T.down(1, u.x, u.y); await T.stroke([1], [[u.x, u.y]], [[u.x + 10, u.y + 10]], 3); await T.down(2, cx, 60); await T.stroke([1], [[u.x + 10, u.y + 10]], [[tx, ty]], 8); await sleep(40); await T.up(1); await T.upAll(); }
  await sleep(250);
  const a = await subOf();
  // hold a use: the ring, detach
  const q = await nodeUse('a');
  if (DESK) { await page.mouse.move(q.x, q.y); await page.mouse.down(); await sleep(420); } else { await T.down(1, q.x, q.y); await sleep(420); }
  const r = await fe(() => window.__fe.ringItems && window.__fe.ringItems());
  await shot(`${DESK ? 'desktop-' : ''}sub-detach`);
  const ty2 = r ? r.at[1] - 96 : q.y - 96, tx2 = r ? r.at[0] : q.x;
  if (DESK) { await page.mouse.move(tx2, ty2, { steps: 6 }); await sleep(50); await page.mouse.up(); } else { await T.stroke([1], [[q.x, q.y]], [[tx2, ty2]], 8); await T.upAll(); }
  await sleep(250);
  const b = await subOf();
  // Delete the remaining use, whole
  const v = await nodeUse('a');
  await press([v.x, v.y]);
  if (DESK) await page.keyboard.press('Delete'); else await T.tap([[cx - 40, 60], [cx, 60], [cx + 40, 60]]);
  await sleep(250);
  const c = await subOf();
  await fe(() => window.__fe.graph(false));
  return { ok: a.sub && a.sub[0].uses.length === 2 && a.ops.length === 6 && b.sub && b.sub[0].uses.length === 1 && b.ops.length === 6 && !c.sub && c.ops.length === 4, note: `${a.text} → ${b.text} → ${c.text}` };
});

await check(`${DESK ? 'desktop: ' : ''}subgraph: shading and drivers`, async () => {
  await fe(() => window.__fe.graph(false));
  const SHADED = 'fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×9 bail=100 shade=' + await fe(() => { const s = { nodes: [{ id: 'col0', type: 'col', in: {}, p: {} }, { id: 'math0', type: 'math', in: { a: 'col0' }, p: { op: 'mul', c: 2 } }, { id: 'math1', type: 'math', in: { a: 'math0' }, p: { op: 'add', c: 0.5 } }, { id: 'ramp0', type: 'ramp', in: { v: 'math1' }, p: { stops: [{ t: 0, c: [0, 0, 0, 1] }, { t: 1, c: [1, 1, 1, 1] }], interp: 'linear', space: 'oklab', map: { scale: 1, offset: 0, mode: 'clamp', log: false, invert: false } } }], out: { color: 'ramp0' } }; return btoa(JSON.stringify(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); });
  await openGraph(SHADED);
  await sleep(300);
  const nodes = (await input()).graph.nets.shade, a = nodes.find((q) => q.id === 'math0'), b = nodes.find((q) => q.id === 'math1');
  if (DESK) { await page.keyboard.down('Shift'); await page.mouse.click(a.x, a.y); await sleep(380); await page.mouse.click(b.x, b.y); await page.keyboard.up('Shift'); }
  else { await T.down(1, a.x, a.y); await sleep(80); await T.down(2, b.x, b.y); await sleep(60); await T.up(2); await T.upAll(); }
  await sleep(200);
  const g = (await input()).graph;
  if (!g.nets.bracket) return { ok: false, note: 'no bracket' };
  await press([g.nets.bracket.x, g.nets.bracket.y]); await sleep(200);
  const shadeOf = () => fe(() => window.__fe.state.formula.shade);
  const s1 = await shadeOf();
  await shot(`${DESK ? 'desktop-' : ''}sub-shade-wrapped`);
  // the frame's ring: another use, a free copy
  const use = (await input()).graph.nets.shade.find((q) => q.use === 'a');
  const F = (await input()).graph.zone, hx = use.x + 46, hy = use.y + 4;
  if (DESK) { await page.mouse.move(hx, hy); await page.mouse.down(); await sleep(420); } else { await T.down(1, hx, hy); await sleep(420); }
  const ring = await fe(() => window.__fe.ringItems && window.__fe.ringItems());
  const tx = ring ? ring.at[0] : hx, ty = ring ? ring.at[1] - 96 : hy;
  if (DESK) { await page.mouse.move(tx, ty, { steps: 6 }); await sleep(50); await page.mouse.up(); } else { await T.stroke([1], [[hx, hy]], [[tx, ty]], 8); await T.upAll(); }
  await sleep(250);
  const s2 = await shadeOf();
  // open it, change the first use's constant, the copy follows
  const u2 = (await input()).graph.nets.shade.find((q) => q.use === 'a');
  const dbl = async (q) => { if (DESK) { await page.mouse.click(q.x, q.y); await sleep(90); await page.mouse.click(q.x, q.y); } else { await T.tap([[q.x, q.y]]); await sleep(90); await T.tap([[q.x, q.y]]); } await sleep(250); };
  await dbl(u2);
  const fr = (await input()).graph.nets.frames[0];
  await shot(`${DESK ? 'desktop-' : ''}sub-shade-open`);
  await fe(() => window.__fe.graph(false));
  const copy = s2.nodes.filter((n) => n.type === 'math').length;
  return { ok: s1.sub && s1.sub[0].uses[0].length === 2 && s2.sub && s2.sub[0].uses.length === 2 && copy === 4 && !!fr, note: `${JSON.stringify(s1.sub)} → ${JSON.stringify(s2.sub)}; frame ${!!fr}; ring ${ring && ring.n}` };
});

await check(`${DESK ? 'desktop: ' : ''}subgraph: driver lane`, async () => {
  await fe(() => window.__fe.graph(false));
  const n = (id, type, p = {}, inn = {}) => ({ id, type, p, in: inn });
  await fe((d) => window.__fe.setFormulaObject(d), { drive: { nodes: [n('r0', 'r'), n('m0', 'math', { op: 'mul', c: 2 }, { a: 'r0' })], bind: [{ to: 'A0.s', from: 'm0', lo: 1, hi: 3 }] } });
  await settle(6); await fe(() => window.__fe.graph(true)); await sleep(500);
  const nodes = (await input()).graph.nets.drive, a = nodes.find((q) => q.id === 'r0'), b = nodes.find((q) => q.id === 'm0');
  if (DESK) { await page.keyboard.down('Shift'); await page.mouse.click(a.x, a.y); await sleep(380); await page.mouse.click(b.x, b.y); await page.keyboard.up('Shift'); }
  else { await T.down(1, a.x, a.y); await sleep(80); await T.down(2, b.x, b.y); await sleep(60); await T.up(2); await T.upAll(); }
  await sleep(200);
  const g = (await input()).graph;
  if (!g.nets.bracket) return { ok: false, note: 'no bracket' };
  await press([g.nets.bracket.x, g.nets.bracket.y]); await sleep(200);
  const d1 = await fe(() => window.__fe.state.formula.drive);
  const u = (await input()).graph.nets.drive.find((q) => q.use === 'a');
  const dbl = async (q) => { if (DESK) { await page.mouse.click(q.x, q.y); await sleep(90); await page.mouse.click(q.x, q.y); } else { await T.tap([[q.x, q.y]]); await sleep(90); await T.tap([[q.x, q.y]]); } await sleep(250); };
  await dbl(u);
  const open1 = (await input()).graph.nets.open;
  await shot(`${DESK ? 'desktop-' : ''}sub-drive-open`);
  // the math's constant: select, pull its line onto the frame
  const m = (await input()).graph.nets.drive.find((q) => q.id === 'm0');
  await press([m.x, m.y]); await sleep(150);
  const L = await fe(() => window.__fe.driverLines());
  const line = L.find((q) => q.key === 'c'), mx = (line.x1 + line.x2) / 2, F = (await input()).graph.nets.frames[1];
  if (DESK) { await page.mouse.move(mx, line.y); await page.mouse.down(); await page.mouse.move(mx, line.y - 26, { steps: 4 }); await page.mouse.move(F.x + F.w, F.y + F.h / 2, { steps: 8 }); await sleep(50); await page.mouse.up(); }
  else { await T.down(1, mx, line.y); await T.stroke([1], [[mx, line.y]], [[mx, line.y - 26]], 4); await T.stroke([1], [[mx, line.y - 26]], [[F.x + F.w, F.y + F.h / 2]], 8); await T.upAll(); }
  await sleep(250);
  const d2 = await fe(() => window.__fe.state.formula.drive);
  await fe(() => window.__fe.graph(false));
  return { ok: d1.sub && d1.sub[0].uses[0].length === 2 && d1.bind.length === 1 && open1 && open1.sub === 'a' && d2.sub[0].expose.includes('1.c'), note: `${JSON.stringify(d2.sub)}` };
});

await check(`${DESK ? 'desktop: ' : ''}subgraph: names`, async () => {
  await openGraph('a( abs · scale ^2 ) · +c · a( 3 ) ×9 bail=100');
  const u = await nodeUse('a'), n = await fe(([x, y]) => window.__fe.labelAt(x, y), [u.x, u.y]);
  await fe(() => window.__fe.graph(false));
  return { ok: n && n.text === 'subgraph a', note: n && n.text };
});

// ---- finishing touches (DESIGN.md "Finishing touches"): the clock's controls, finger-sized graph hits, time in
// thumbnails ---------------------------------------------------------------------------------------------------
// a bulb whose power follows the clock
const CLOCK_FORMULA = async () => fe(async () => {
  const F = await import('./core/index.js');
  window.__fe.setFormula(F.format(F.normalize({ ...F.parse('bulb 8 · +c ×10 bail=2'), drive: { nodes: [{ id: 't', type: 'time', p: { rate: 0.5, wave: 'sine' } }], bind: [{ to: 'A0.n', from: 't', lo: 6, hi: 9 }] } })));
});
const clockAt = async (k) => { const r = (await fe(() => window.__fe.clock())).rects.find((q) => q.k === k); return [r.x + r.w / 2, r.y + r.h / 2]; };
await check(`${DESK ? 'desktop: ' : ''}clock: pause, play, speed, scrub`, async () => {
  await fe(() => { window.__fe.graph(false); window.__fe.surface(false); });
  await fe(() => window.__fe.setFormula('bulb 8 · +c ×10 bail=2')); await settle(6);
  const none = await fe(() => window.__fe.clock().shown);
  await CLOCK_FORMULA(); await settle(8);
  await fe(() => window.__fe.clock({ playing: true }));   // (a static start: it opens paused)
  await page.waitForFunction(() => window.__fe.clock().shown, null, { timeout: 5000 });
  const c0 = await fe(() => window.__fe.clock()), small = Math.min(...c0.rects.map((r) => Math.min(r.w, r.h)));
  await shot(`${DESK ? 'desktop-' : ''}clock`);
  await press(await clockAt('play'));
  const a = await fe(() => window.__fe.clock()); await sleep(400);
  const a2 = await fe(() => window.__fe.clock());
  await press(await clockAt('play'));
  const b = await fe(() => window.__fe.clock());
  await press(await clockAt('speed'));
  const sp = await fe(() => window.__fe.clock());
  // the tape dragged 48 px left: two seconds later, paused under the hand, playing again after
  const [tx, ty] = await clockAt('tape'), t0 = (await fe(() => window.__fe.clock())).t;
  if (DESK) { await page.mouse.move(tx, ty); await page.mouse.down(); await page.mouse.move(tx - 48, ty, { steps: 6 }); }
  else { await T.down(1, tx, ty); await T.stroke([1], [[tx, ty]], [[tx - 48, ty]], 6); }
  const mid = await fe(() => window.__fe.clock());
  if (DESK) await page.mouse.up(); else await T.upAll();
  await sleep(100);
  const after = await fe(() => window.__fe.clock());
  await fe(() => window.__fe.clock({ rate: 1, playing: true }));
  const need = DESK ? 30 : 44;
  return { ok: !none && !a.playing && Math.abs(a2.t - a.t) < 1e-9 && b.playing && sp.rate === 2 && !mid.playing && Math.abs(mid.t - (t0 + 2)) < 0.5 && after.playing && small >= need - 0.5,
    note: `hidden when undriven ${!none}; paused ${!a.playing} (held ${Math.abs(a2.t - a.t) < 1e-9}), played ${b.playing}, rate ×${sp.rate}; scrub ${t0.toFixed(2)} → ${mid.t.toFixed(2)} s, playing after ${after.playing}; hits ≥ ${small.toFixed(0)} px` };
});
if (!DESK) await check('clock: a second finger steps the speed back', async () => {
  await fe(() => window.__fe.clock({ rate: 2 }));
  const sp = await clockAt('speed'), pl = await clockAt('play');
  await T.down(1, pl[0], pl[1]); await sleep(60); await T.down(2, sp[0], sp[1]); await sleep(60); await T.up(2); await sleep(60); await T.upAll(); await sleep(200);
  const c = await fe(() => window.__fe.clock());
  await fe(() => window.__fe.clock({ rate: 1, playing: true }));
  return { ok: c.rate === 1, note: `×2 → ×${c.rate}` };
});

// every target of the graph, probed a finger's reach away (20 CSS px) in eight directions: where no other target
// is nearer to the probe, a finger takes it; a mouse there takes nothing small (its own reach, unchanged)
await check(`${DESK ? 'desktop: ' : ''}graph hits: a finger's reach, the mouse's own`, async () => {
  await LABEL_FORMULA(); await settle(6);
  await fe(() => window.__fe.graph(true)); await sleep(500);
  const G = await fe(() => window.__fe.graphTargets());
  let tried = 0, took = 0, mouseTook = 0, mouseTried = 0;
  const miss = [];
  for (const q of G.targets) {
    for (let a = 0; a < 8; a++) {
      const px = q.x + 20 * Math.cos((a * Math.PI) / 4), py = q.y + 20 * Math.sin((a * Math.PI) / 4);
      if (px < 4 || py < 4 || px > (DESK ? 1276 : W - 4) || py > (DESK ? 796 : H - 4)) continue;
      // another target nearer the probe (or as near: a tie is either's) takes it rightly
      const mine = Math.hypot(px - q.x, py - q.y);
      if (G.targets.some((o) => o !== q && Math.hypot(px - o.x, py - o.y) <= mine + 1)) continue;
      // a node and its own ports: the hit tests weigh a node by its centre or its box
      // where another target's own reach (the mouse's, kept on touch) already holds the probe, it rightly keeps it
      const m = await fe(([x, y]) => window.__fe.hitAt(x, y, false), [px, py]);
      if (Object.entries(m).some(([k, v]) => v && !(k === q.kind && v === q.id))) continue;
      const r = await fe(([x, y, t]) => window.__fe.hitAt(x, y, t), [px, py, true]);
      tried++;
      if (r[q.kind] === q.id) took++; else if (miss.length < 4) miss.push(`${q.kind} ${q.id} @${a}: ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, v]) => v)))}`);
      if (q.kind === 'out' || q.kind === 'in' || q.kind === 'letter') { mouseTried++; if (m[q.kind] === q.id) mouseTook++; }
    }
  }
  await shot(`${DESK ? 'desktop-' : ''}graph-hits`);
  await fe(() => window.__fe.graph(false));
  // (the probe lands outside a node's drawing but inside its finger's reach; ports, letters: the mouse misses)
  return { ok: tried > 20 && took / tried > 0.97 && mouseTried > 4 && mouseTook === 0, note: `finger ${took}/${tried}, mouse on small targets ${mouseTook}/${mouseTried}, zoom ×${G.k.toFixed(2)}${miss.length ? ' · ' + miss.join(' · ') : ''}` };
});
if (!DESK) await check('graph hits: a real finger 20 px off a node selects it', async () => {
  await openGraph('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×9 bail=100');
  const q = (await input()).graph.nodes[1];
  await T.tap([[q.x + 20, q.y]]); await sleep(250);
  const g = (await input()).graph;
  await fe(() => window.__fe.graph(false));
  return { ok: g && g.selected === q.id, note: `selected ${g && g.selected} (wanted ${q.id})` };
});

// a ring of a clock-driven formula: its thumbnails re-rendered while the clock plays, a bounded few a second
await check(`${DESK ? 'desktop: ' : ''}thumbnails: time in the ring`, async () => {
  await fe(() => window.__fe.clock({ rate: 1, playing: true }));
  await CLOCK_FORMULA(); await fe(() => window.__fe.setCamera([0, 0, -2.6], 0, 0)); await settle(20);
  await fe(() => window.__fe.sense()); await sleep(300);
  await fe(() => window.__fe.ringOpen(window.innerWidth / 2, window.innerHeight / 2));
  await page.waitForFunction(() => { const r = window.__fe.liveThumbs().ring; return r && r.every(Boolean); }, null, { timeout: 30000 });
  const a = await fe(() => window.__fe.liveThumbs());
  await sleep(2000);
  const b = await fe(() => window.__fe.liveThumbs());
  await fe(() => window.__fe.clock({ playing: false })); await sleep(300);
  const c = await fe(() => window.__fe.liveThumbs()); await sleep(1000);
  const d = await fe(() => window.__fe.liveThumbs());
  await fe(() => { window.__fe.ringClose(false); window.__fe.clock({ playing: true }); });
  const changed = b.ring.filter((u, i) => u !== a.ring[i]).length, n = b.renders - a.renders;
  // (LIVE_MS 200: at most ten in two seconds)
  return { ok: changed >= 3 && n <= 11 && d.renders === c.renders, note: `${changed}/${b.ring.length} thumbnails changed, ${n} renders in 2 s, ${d.renders - c.renders} while paused` };
});

// a finger's label reaches as far as its press: 16 px off a schedule letter it is named on touch, not with a mouse
await check(`${DESK ? 'desktop: ' : ''}labels: a finger's reach`, async () => {
  await openGraph('fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×9 bail=100');
  const t = await fe(() => window.__fe.graphTargets()), L = t && t.targets.find((q) => q.kind === 'letter');
  if (!L) { await fe(() => window.__fe.graph(false)); return { ok: false, note: 'no letter' }; }
  // halfway between the mouse's reach (7 layout units) and the finger's (22 CSS px)
  const off = [L.x, L.y + (7 * t.k + 22) / 2];
  const at = await fe(([x, y]) => window.__fe.labelAt(x, y, false), [L.x, L.y]);
  const finger = await fe(([x, y]) => window.__fe.labelAt(x, y, true), off), mouse = await fe(([x, y]) => window.__fe.labelAt(x, y, false), off);
  await fe(() => window.__fe.graph(false));
  const same = (q) => !!q && !!at && q.text === at.text;
  return { ok: 7 * t.k >= 22 || (same(finger) && !same(mouse)), note: `at ${at && at.text}; ${off[1] - L.y} px off: finger ${finger && finger.text}, mouse ${mouse && mouse.text}` };
});

// play: Space (desktop) or the key row's play key (touch) starts the drift and the clock together, and stops both
await check(`${DESK ? 'desktop: ' : ''}play: drift and clock together`, async () => {
  await fe(() => { window.__fe.graph(false); window.__fe.surface(false); window.__fe.clock({ playing: false }); window.__fe.hold(); });
  await CLOCK_FORMULA(); await settle(8);
  const go = async () => { if (DESK) await page.keyboard.press('Space'); else await T.tap([await keyAt('drift')]); await sleep(250); };
  const st = () => fe(() => ({ drift: window.__fe.state.drift, playing: window.__fe.clock().playing }));
  const a = await st(); await go(); const b = await st(); await go(); const c = await st();
  // K stays the clock's alone
  if (DESK) await page.keyboard.press('KeyK'); await sleep(150);
  const d = await st();
  if (DESK) await page.keyboard.press('KeyK');
  await fe(() => { window.__fe.clock({ playing: true }); window.__fe.hold(); });
  const ok = !a.drift && !a.playing && b.drift && b.playing && !c.drift && !c.playing && (!DESK || (d.playing && !d.drift));
  return { ok, note: `before ${JSON.stringify(a)}, play ${JSON.stringify(b)}, again ${JSON.stringify(c)}${DESK ? `, K ${JSON.stringify(d)}` : ''}` };
});

// the same budget covers the Metasurface's sites and the graph's preview of the node under the pointer
await check(`${DESK ? 'desktop: ' : ''}thumbnails: time on the Metasurface and in the graph's preview`, async () => {
  await fe(() => window.__fe.clock({ rate: 1, playing: true }));
  await CLOCK_FORMULA(); await settle(10);
  await fe(() => window.__fe.surface(true)); await sleep(300);
  const id = await fe(() => window.__fe.surfaceDrop(0.35, -0.3));
  await page.waitForFunction((i) => window.__fe.liveThumbs().sites.includes(i), id, { timeout: 20000 }).catch(() => {});
  const s = await fe(() => window.__fe.liveThumbs());
  await fe((i) => { const j = window.__fe.surfaceSites().findIndex((q) => q.id === i); if (j >= 0) window.__fe.surfaceRemove(j); window.__fe.surface(false); }, id);
  // (the Metasurface left its own formula on screen)
  await CLOCK_FORMULA(); await settle(8);
  await openGraph();
  // (+c: the field without it still reads the clock; without the bulb it would not)
  const q = (await input()).graph.nodes[1];
  await page.mouse.move(q.x, q.y); await sleep(100); await page.mouse.move(q.x + 1, q.y);
  await page.waitForFunction(() => !!window.__fe.liveThumbs().graph, null, { timeout: 20000 }).catch(() => {});
  const g0 = await fe(() => window.__fe.liveThumbs()); await sleep(2000);
  const g1 = await fe(() => window.__fe.liveThumbs());
  await page.mouse.move(5, 5);
  await fe(() => window.__fe.graph(false));
  const n = g1.renders - g0.renders;
  return { ok: s.sites.includes(id) && !!g0.graph && g1.graph !== g0.graph && n <= 11, note: `site live ${s.sites.includes(id)}, preview ${g0.graph ? (g1.graph !== g0.graph ? 'changed' : 'still') : 'none'} (reads the clock: ${g1.graphLive && g1.graphLive.timed}), ${n} renders in 2 s` };
});

console.log(`\n${results.filter((r) => r[1]).length}/${results.length} pass`);
if (errors.length) console.log('\npage errors:\n  ' + errors.join('\n  '));
await browser.close();
srv.close();
// a page error fails the run too
process.exit(results.every((r) => r[1]) && !errors.length ? 0 : 1);
