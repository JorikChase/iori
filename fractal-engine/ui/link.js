// The view a link asks for, as the growth reads it before app.js has loaded (DESIGN.md "Progressive load"):
// app.js's readHash, frameAt and openEmbed's lyap, without the app. Pure: the growth's worker reads it from
// the location the page hands it, ui/grow.js from its own, and both get the same job (and the same key).
import { DEFAULT, LOOK } from './defaults.js';

// the growth's bounds: at most this many blocks in the last level, none smaller than minBlock CSS px, and no
// level started that the speed so far says would end past the budget (ms from the job's start)
export const BOUNDS = { maxCells: 128 * 80, minBlock: 4, budgetMs: 6000 };

// the internal resolution's height the GPU will draw at (app.js sizeCanvas × the governor's opening scale)
export const pxHOf = (h, dpr) => Math.round(h * Math.min(dpr || 1, 2) * 0.6);

// #text&c=x,y,z,yaw,pitch&m=mode&t=time,… and ?embed&view=&yaw=&pitch=&open= → { text, cam, look, time, pxH },
// or null for a mode the growth does not draw (push, the loop)
export function linkJob({ hash = '', search = '', h = 600, dpr = 1 }) {
  const q = new URLSearchParams(search);
  let h0 = '';
  try { h0 = decodeURIComponent(hash.replace(/^#/, '')); } catch { h0 = ''; }
  const [hh, tPart] = h0.split('&t=');
  const [rest, mode] = hh.split('&m=');
  const [text, camPart] = rest.split('&c=');
  if (mode && mode !== 'pull') return null;
  const cam = { pos: [...DEFAULT.cam.pos], yaw: DEFAULT.cam.yaw, pitch: DEFAULT.cam.pitch };
  if (camPart) {
    const v = camPart.split(',').map(Number);
    if (v.length >= 5 && v.every(Number.isFinite)) Object.assign(cam, { pos: v.slice(0, 3), yaw: v[3], pitch: v[4] });
  }
  const embed = q.has('embed');
  if (embed && q.has('view')) {
    if (q.has('yaw')) cam.yaw = +q.get('yaw');
    if (q.has('pitch')) cam.pitch = +q.get('pitch');
    const cp = Math.cos(cam.pitch), fwd = [Math.sin(cam.yaw) * cp, Math.sin(cam.pitch), Math.cos(cam.yaw) * cp];
    cam.pos = fwd.map((v) => -v * +q.get('view'));
  }
  const look = { ...LOOK };
  if (embed && (q.get('open') || '').split(',').includes('lyap')) look.lyapMix = 1;
  const t = tPart ? Number(tPart.split(',')[0]) : 0;
  return { text: text || DEFAULT.formula, cam, look, time: Number.isFinite(t) ? t : 0, pxH: pxHOf(h, dpr) };
}

// what makes two jobs the same growth (ui/grow.js want)
export const jobKey = (job, w, h) => JSON.stringify([job.text, job.cam, job.time || 0, job.look.lyapMix || 0, w, h]);
