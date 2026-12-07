// The growth's worker (ui/grow.js; DESIGN.md "Progressive load", P1): the opening view on the CPU
// (core/preview.js), one ray, then 2×2, 4×4 … square blocks, each level double the last, until the
// GPU's first frame replaces it. Bounded: a level starts only while it fits the cell cap and, at the
// speed measured so far, the time budget; it yields between bands so a stop or a new job lands at once.
//
// When the page could hand it the canvas (transferControlToOffscreen) the worker paints the blocks itself:
// they keep sharpening while the page's own thread is stalled — a cold shader compile holds it for seconds
// (DESIGN.md "Progressive load", P0). Otherwise it posts the bands and the page paints them.
//
//   in   { type: 'canvas', canvas }                                   the screen's canvas, once
//        { type: 'link', hash, search, w, h, dpr }                     the page's location: grow its view (gen 1)
//        { type: 'job', gen, text, cam, look, w, h, pxH, time, maxCells, budgetMs, minBlock }
//        { type: 'stop', gen }                                        stop and clear
//   out  { gen, level, cols, rows, bs, ox, oy, y0, y1, rgba?, at, full }   a band (rgba when the page paints);
//        at: its wall time (performance.timeOrigin + now), full: its level is complete
//        { gen, done: true, level, ms, cells, reason }

// The canvas is taken and its context made the moment the page hands it over, before the CPU reference has
// loaded (dynamic imports below): on a phone the reference arrives after the app's shaders have started
// compiling, and a 2-D context made then waits for the GPU process to finish the compile (P0).
let gen = 0, surf = null, sctx = null, levels = new Map();
// the block size (CSS px) of a snapshot on screen (a reload's last sharp frame): the growth paints only finer levels
let floorBs = Infinity;
let parseAny, previewView, paintBand, linkJob, BOUNDS;
const tick = () => new Promise((r) => setTimeout(r, 0));
const DUTY_FROM = 4;   // the level from which the worker works half the time (16×10 blocks on a desktop)
const wall = () => performance.timeOrigin + performance.now();
// The reference's modules are the app's own: fetched once the app has them ('go', app.js), they come from the
// cache instead of competing with the app's ~45 for the connections (P0: on a phone that cost the first GPU
// frame 0.35–0.6 s). A job implies go.
let loaded = null, linkMsg = null;
const load = () => (loaded ||= Promise.all([import('../core/collage.js'), import('../core/preview.js'), import('./grow-paint.js'), import('./link.js')]).then(([C, P, G, L]) => {
  ({ parseAny } = C); ({ previewView } = P); ({ paintBand } = G); ({ linkJob, BOUNDS } = L);
  // its modules are in: the boot's 'worker' mark (ui/grow.js)
  postMessage({ loaded: wall() });
}));
const fail = (g) => (err) => postMessage({ gen: g, done: true, error: String((err && err.message) || err) });

onmessage = (e) => {
  const m = e.data || {};
  if (m.type === 'go') {
    load().then(() => { const L = linkMsg; linkMsg = null; const job = L && linkJob(L); if (job && gen === 1) return run({ ...job, gen: 1, w: L.w, h: L.h, ...BOUNDS }); }).catch(fail(1));
    return;
  }
  if (m.type === 'canvas') { surf = m.canvas; sctx = surf.getContext('2d', { alpha: true, willReadFrequently: true }); return; }
  if (m.type === 'stop') {
    gen = Math.max(gen, (m.gen ?? gen) + 1);
    if (sctx) sctx.clearRect(0, 0, surf.width, surf.height);
    levels = new Map();
    return;
  }
  // the page's location, handed over as the page is parsed: the link's view is the first job (gen 1). The
  // canvas takes the screen's size now, so nothing about it is left for later
  if (m.type === 'link') {
    if (surf && (surf.width !== m.w || surf.height !== m.h)) { surf.width = m.w; surf.height = m.h; sctx.clearRect(0, 0, m.w, m.h); }
    // a reload of a view the app saw sharp: the page shows its last frame (index.html, #last) at this block size, and the
    // growth paints only finer levels over it
    if (m.last && m.last.w > 0) floorBs = m.w / m.last.w;
    if (gen >= 1) return;
    gen = 1;
    // the link's view waits for go (its modules); then it runs, unless a job came first
    linkMsg = m;
    return;
  }
  if (m.type === 'job') { gen = m.gen; floorBs = Infinity; load().then(() => run(m)).catch(fail(m.gen)); }
};

async function run(job) {
  const g = job.gen, t0 = performance.now();
  const { w, h } = job;
  levels = new Map();
  if (surf && (surf.width !== w || surf.height !== h)) { surf.width = w; surf.height = h; }
  else if (sctx) sctx.clearRect(0, 0, w, h);
  const V = previewView(parseAny(job.text), job.cam, job.look, { aspect: w / h, pxH: job.pxH, time: job.time || 0 });
  const long = Math.max(w, h);
  let msPerRay = 0, cells = 0, level = 0, reason = 'cap';
  for (;; level++) {
    if (g !== gen) return;
    const bs = long / 2 ** level;
    const cols = Math.ceil(w / bs - 1e-9), rows = Math.ceil(h / bs - 1e-9), n = cols * rows;
    if (level > 0 && (n > job.maxCells || bs < job.minBlock)) { reason = 'cap'; break; }
    const left = job.budgetMs - (performance.now() - t0);
    if (level > 0 && msPerRay * n > left) { reason = 'budget'; break; }
    // coarser than the snapshot on screen: nothing to add (a level 0 block would cover it with one colour)
    if (bs > floorBs * 1.01) { await tick(); continue; }
    const ox = (w - cols * bs) / 2, oy = (h - rows * bs) / 2;
    const foot = (2 * V.th * bs) / h;   // a block's angular size
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    // rows from the middle outward, so the centre sharpens first
    const order = [...Array(rows).keys()].sort((a, b) => Math.abs(a + 0.5 - rows / 2) - Math.abs(b + 0.5 - rows / 2));
    let since = performance.now(), sent = 0, doneRows = 0;
    const flush = (k) => {
      // the rows done so far, one band per contiguous run (the middle-out order makes two)
      const done = order.slice(sent, k).sort((a, b) => a - b);
      sent = k;
      let a = 0;
      while (a < done.length) {
        let b = a;
        while (b + 1 < done.length && done[b + 1] === done[b] + 1) b++;
        const y0 = done[a], y1 = done[b] + 1;
        doneRows += y1 - y0;
        const band = { gen: g, level, cols, rows, bs, ox, oy, y0, y1, rgba: rgba.slice(y0 * cols * 4, y1 * cols * 4) };
        const full = doneRows >= rows;
        if (sctx) { paintBand(sctx, levels, band, (cw, ch) => new OffscreenCanvas(cw, ch)); band.rgba = null; }
        postMessage({ ...band, at: wall(), full }, band.rgba ? [band.rgba.buffer] : []);
        a = b + 1;
      }
    };
    const lt = performance.now();
    for (let k = 0; k < order.length; k++) {
      const y = order[k];
      for (let x = 0; x < cols; x++) {
        const c = V.ray(((ox + (x + 0.5) * bs) / w) * 2 - 1, ((oy + (y + 0.5) * bs) / h) * 2 - 1, foot);
        const o = (y * cols + x) * 4;
        rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
      }
      if (performance.now() - since > 40) {
        const worked = performance.now() - since;
        flush(k + 1);
        // past the first coarse levels the worker rests as long as it worked: half a core, not a whole one, so
        // it takes less from the shader compile it is standing in for (P0: a whole core cost ~10 % on it)
        await (level >= DUTY_FROM ? new Promise((r) => setTimeout(r, worked)) : tick());
        if (g !== gen) return;
        since = performance.now();
      }
    }
    flush(order.length);
    cells += n;
    msPerRay = (performance.now() - lt) / n;
    await tick();
  }
  if (g === gen) postMessage({ gen: g, done: true, level: level - 1, ms: performance.now() - t0, cells, reason });
}
