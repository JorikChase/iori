// The growth (DESIGN.md "Progressive load", P1): while the GPU cannot yet draw what is asked — the boot,
// a driven formula's variant or a collage's march compiling — the CPU reference draws it in a worker
// (ui/grow-worker.js), one ray, then 2×2, 4×4 …, as hard square blocks that sharpen, never a blur. It sits
// in the page under the hairlines: no spinner, no text. The first GPU frame of the same view replaces it
// at once (handover), without a fade.
//
// The worker paints the canvas itself where the browser lets the page hand it over (OffscreenCanvas): a cold
// compile stalls the page's thread for seconds (P0), and blocks painted there would freeze for as long.
// index.html's inline script starts the worker while the page is parsed (its modules then load ahead of the
// app's); this module takes it over (adopt).
//
//   go()        the app's modules are in: the worker loads its own (and grows the link's view)
//   want(job)   grow this view (a new job restarts from one ray; the same job carries on)
//   handover()  the GPU drew it: hide and stop
//   active      whether it is on screen or growing

import { boot, mark } from './boot.js';
import { paintBand } from './grow-paint.js';
import { BOUNDS, linkJob, jobKey } from './link.js';

const OFF = new URLSearchParams(location.search).get('grow') === '0';

let worker = null, canvas = null, ctx = null, inWorker = false, gen = 0, key = null, levels = new Map(), t0 = 0, restartAt = 0;
// go(): the app's modules are in, so the worker's (the same files) come from the cache: it loads them now
const go = () => { if (ensure()) worker.postMessage({ type: 'go' }); };
// The last sharp frame of the view on screen, kept for a reload (index.html hands it to the worker as the page is parsed):
// rgb bytes at most 96 blocks on the long side, keyed by the link, the window's size and the query. Not in a paper figure
// (nothing of a figure is stored). frame: { w, h, data } floats as the accumulation holds them; tone(rgb) → bytes.
export function saveLast(frame, tone) {
  try {
    const W = Math.max(1, Math.round(innerWidth)), H = Math.max(1, Math.round(innerHeight));
    const n = 96, cols = W >= H ? n : Math.max(1, Math.round((n * W) / H)), rows = W >= H ? Math.max(1, Math.round((n * H) / W)) : n;
    const out = new Uint8Array(cols * rows * 3);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      // a box over the accumulation's texels under this block
      const x0 = Math.floor((x * frame.w) / cols), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * frame.w) / cols));
      const y0 = Math.floor((y * frame.h) / rows), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * frame.h) / rows));
      const c = [0, 0, 0]; let k = 0;
      for (let v = y0; v < y1; v += 2) for (let u = x0; u < x1; u += 2) { const o = (v * frame.w + u) * 4; c[0] += frame.data[o]; c[1] += frame.data[o + 1]; c[2] += frame.data[o + 2]; k++; }
      out.set(tone(c.map((q) => q / Math.max(k, 1))), (y * cols + x) * 3);
    }
    let bin = '';
    for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]);
    localStorage.setItem('fe:last', JSON.stringify({ key: location.hash + '|' + location.search + '|' + W + 'x' + H, w: cols, h: rows, d: btoa(bin) }));
    return true;
  } catch { return false; }
}

export const grow = { active: false, want, handover, go, start: ensure, get gen() { return gen; }, get painter() { return inWorker ? 'worker' : 'page'; } };

if (OFF) { const c = document.getElementById('grow'); if (c) c.hidden = true; }

// index.html starts the worker as the page is parsed (window.__feGrow: the worker, whether it has the canvas,
// the link it was handed, the messages it sent before this module loaded): taken over here, its first job
// (the link's view, gen 1) carrying on as this module's own
function adopt() {
  const G = window.__feGrow;
  if (!G || !G.worker) return false;
  window.__feGrow = null;
  worker = G.worker;
  canvas = document.getElementById('grow');
  inWorker = !!G.offscreen;
  if (!inWorker) ctx = canvas.getContext('2d', { alpha: true, willReadFrequently: true });
  worker.onmessage = onBand;
  worker.onerror = (e) => { console.warn('grow worker', e.message); };
  if (G.link) {
    const job = linkJob(G.link);
    if (job) { gen = 1; grow.active = true; key = jobKey(job, G.link.w, G.link.h); t0 = G.t0; restartAt = G.t0; canvas.hidden = false; } else canvas.hidden = true;
  }
  if (G.lastAt != null) mark('last', true, G.lastAt);
  for (const e of G.queue) onBand(e);
  boot.painter = inWorker ? 'worker' : 'page';
  return true;
}

function ensure() {
  if (OFF) return false;
  if (worker) return true;
  if (adopt()) return true;
  canvas = document.getElementById('grow');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'grow';
    canvas.setAttribute('aria-hidden', 'true');
    const field = document.getElementById('field');
    if (field && field.parentNode) field.after(canvas); else if (document.body) document.body.prepend(canvas); else { canvas = null; return false; }
  }
  try {
    worker = new Worker(new URL('./grow-worker.js', import.meta.url), { type: 'module' });
  } catch (e) { console.warn('grow: no module worker', e); worker = null; return false; }
  worker.onmessage = onBand;
  worker.onerror = (e) => { console.warn('grow worker', e.message); };
  if (canvas.transferControlToOffscreen && typeof OffscreenCanvas !== 'undefined') {
    try {
      const off = canvas.transferControlToOffscreen();
      worker.postMessage({ type: 'canvas', canvas: off }, [off]);
      inWorker = true;
    } catch (e) { console.warn('grow: painting on the page', e.message); }
  }
  if (!inWorker) ctx = canvas.getContext('2d', { alpha: true, willReadFrequently: true });
  boot.painter = inWorker ? 'worker' : 'page';
  return true;
}

// job: { text, cam, look, time, pxH } — the screen's size is the window's
function want(job) {
  if (OFF || !job) return false;
  if (!ensure()) return false;
  const w = Math.max(1, Math.round(innerWidth)), h = Math.max(1, Math.round(innerHeight));
  const k = jobKey(job, w, h);
  if (grow.active && k === key) return true;
  // a view that keeps changing (a hand moving while a variant compiles) restarts at most every 150 ms
  const now = performance.now();
  if (grow.active && now - restartAt < 150) return true;
  restartAt = now;
  key = k;
  gen++;
  // another view than the link's: a kept frame under it would be stale
  { const kept = document.getElementById('last'); if (kept) kept.hidden = true; }
  grow.active = true;
  levels = new Map();
  t0 = now;
  if (!inWorker) { canvas.width = w; canvas.height = h; }
  canvas.hidden = false;
  worker.postMessage({ type: 'job', gen, text: job.text, cam: job.cam, look: job.look, w, h, pxH: job.pxH || h, time: job.time || 0, ...BOUNDS });
  return true;
}

function handover() {
  const kept = document.getElementById('last');
  if (kept) kept.hidden = true;
  if (!grow.active && (!canvas || canvas.hidden)) return;
  grow.active = false;
  key = null;
  if (canvas) canvas.hidden = true;
  if (worker) worker.postMessage({ type: 'stop', gen });
  gen++;
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  levels = new Map();
}

function onBand(e) {
  const m = e.data;
  if (m && m.loaded) { mark('worker', true, m.loaded - performance.timeOrigin); return; }
  if (!m || m.gen !== gen || !grow.active) return;
  if (m.done) {
    boot.grow.push({ level: m.level, ms: Math.round(m.ms || 0), cells: m.cells, reason: m.reason, error: m.error });
    return;
  }
  // the band's own time, not this message's (it may wait out a stall of this thread)
  const at = m.at - performance.timeOrigin;
  if (m.rgba) paintBand(ctx, levels, m, (cw, ch) => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c; });
  mark('grow', true, at);
  if (m.full) {
    boot.grow.push({ level: m.level, at: Math.round(at - t0), t: Math.round(at), cells: m.cols * m.rows, block: +m.bs.toFixed(1) });
    mark('grow:' + m.level, true, at);
  }
}
