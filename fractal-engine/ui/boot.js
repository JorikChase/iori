// Boot timestamps (DESIGN.md "Progressive load", P0). Every step from the HTML to the first sharp frame
// leaves a performance.mark ('fe:<name>') and its time in window.__fe.boot.marks (ms since the page's
// navigation started). ?boot draws them as a hairline readout in the corner, for a phone or a tablet.
//
//   html     the document's response started        modules  app.js and its imports evaluated
//   boot     boot.js ran (the growth can start)      adapter / device / wgsl / march / lens / display  createRenderer
//   push / sense / loop  the other engines           frame    the first GPU frame done
//   sharp    32 still samples blended                worker   the growth's worker has its modules
//   grow     the growth's first block on screen; grow:N its levels (times the worker's, not when they reached the page)

const t0 = () => performance.now();
export const boot = { marks: {}, grow: [], notes: {} };
const order = [];

try {
  const nav = performance.getEntriesByType('navigation')[0];
  if (nav) { boot.marks.html = Math.round(nav.responseStart); order.push('html'); }
} catch { /* no navigation timing */ }

const params = new URLSearchParams(location.search);
const show = params.has('boot');
let box = null;

// at: when it happened, if not now (a worker's time, for a mark that reached this thread late)
export function mark(name, once = true, at = null) {
  if (once && name in boot.marks) return boot.marks[name];
  const t = Math.round(at ?? t0());
  boot.marks[name] = t;
  if (!order.includes(name)) order.push(name);
  try { performance.mark('fe:' + name, at == null ? undefined : { startTime: at }); } catch { /* old browsers */ }
  if (show) draw();
  return t;
}
export const note = (k, v) => { boot.notes[k] = v; if (show) draw(); };

// the steps between consecutive marks, in the order they happened
boot.steps = () => {
  const out = {};
  const seq = order.filter((k) => k in boot.marks).sort((a, b) => boot.marks[a] - boot.marks[b]);
  seq.forEach((k, i) => { out[k] = i ? boot.marks[k] - boot.marks[seq[i - 1]] : boot.marks[k]; });
  return out;
};

function draw() {
  if (!document.body) { addEventListener('DOMContentLoaded', draw, { once: true }); return; }
  if (!box) {
    box = document.createElement('pre');
    box.id = 'bootline';
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:12px;bottom:12px;margin:0;font:11px/1.35 ui-monospace,Menlo,monospace;color:#fff;opacity:.7;pointer-events:none;z-index:9;white-space:pre;text-shadow:0 0 2px #000';
    document.body.appendChild(box);
  }
  const s = boot.steps();
  const pad = (x, n) => String(x).padStart(n);
  box.textContent = Object.keys(s).map((k) => `${k.padEnd(8)}${pad(boot.marks[k], 6)}${pad('+' + s[k], 7)}`).join('\n')
    + Object.entries(boot.notes).map(([k, v]) => `\n${k.padEnd(8)}${pad(v, 13)}`).join('');
}
if (show) draw();
