// The opening view on the CPU (DESIGN.md "Progressive load", P1): the pull renderer's shade()
// (gpu/render.js MARCH and its collage twin) read through the float64 reference, one ray per call.
// It draws the field while the GPU's shaders compile, block by block (ui/grow.js), so it only has to
// be close enough that the handover does not jump: the same camera, march, glow, fog, key lamp, rim,
// tint, shading graph, terraces and Lyapunov channel, with the moving frame's cheap shadow and
// occlusion (the still frame's mean by construction), no jitter and no lens. The normal is a
// tetrahedron of differences where the GPU carries dual numbers.

import { normalize, pullSafe } from './formula.js';
import { iterate, de, lyapunovOrbit, lift, slotAt } from './cpu.js';
import { evalShade } from './shade.js';
import { driveRuns } from './drive.js';
import { isCollage, prepare, collageAt, collageColour, toPiece, repFold, drivenAt } from './collage.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (o, d, t) => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
const nrm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const mix = (a, b, t) => a + (b - a) * t;
const fract = (x) => x - Math.floor(x);

// the camera's frame (app.js basis)
export function basis(c) {
  const cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
  const fwd = [sy * cp, sp, cy * cp];
  const rl = Math.hypot(fwd[2], fwd[0]) || 1;
  const right = [-fwd[2] / rl, 0, fwd[0] / rl];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { fwd, right, up };
}

// The GPU's branch record (gpu/wgsl.js branchColour): every branch taken pulls the colour index toward
// that branch's own value; ops are numbered as gpu/pack.js lays them out (slot after slot).
function orbitColour(f, o) {
  const starts = [];
  let n = 0;
  for (const s of f.slots) { starts.push(n); n += s.length; }
  let col = 0;
  o.branches.forEach((br, i) => {
    const si = f.slots.indexOf(slotAt(f, i)), s0 = starts[si] || 0;
    br.forEach((b, j) => { if (b) col = mix(col, fract((s0 + j) * 0.6180339 + b * 0.381966), 0.5); });
  });
  return col;
}

const trapOf = (o) => { let t = 1e20; for (let i = 1; i < o.points.length; i++) { const p = o.points[i]; t = Math.min(t, p[0] * p[0] + p[1] * p[1] + p[2] * p[2] + p[3] * p[3]); } return t; };

// ACES (Narkowicz) and sRGB, as the display pass applies them
const aces = (x) => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
const srgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
export const display = (c, exposure) => c.map((v) => Math.round(255 * Math.min(1, Math.max(0, srgb(aces(v * exposure))))));

// The view the GPU's first frame will use (app.js pullView), from the document, the camera, the look
// and the clock. Returns { ray(u, v) → [r, g, b] 0–255 } for a screen point in [-1, 1]² (y down),
// aspect the screen's width over height, pxH the internal resolution's height (the GPU's pixel angle).
export function previewView(doc0, cam, look, { aspect = 1, pxH = 600, time = 0 } = {}) {
  const coll = isCollage(doc0);
  const doc = coll ? prepare(doc0) : normalize(doc0);
  const opts = { time };
  const deAt = coll ? (p) => collageAt(doc, p, opts).d : (p) => de(doc, p, undefined, opts);
  const L = look, b = basis(cam);
  const clear = Math.max(deAt(cam.pos), 1e-5);
  const light = [0, 1, 2].map((i) => cam.pos[i] + (b.right[i] * L.lamp[0] + b.up[i] * L.lamp[1] + b.fwd[i] * L.lamp[2]) * clear);
  const th = Math.tan((L.fovDeg * Math.PI) / 360);
  const fog = L.fog / Math.max(clear * 8, 1e-4), lampRange = L.lampRange * clear;
  const pixelAngle = (2 * th) / Math.max(pxH, 1);
  // the drivers' step factor is sensed on the GPU (1 / L); a driven or unsafe formula steps short here
  const unsafe = !coll && !pullSafe(doc);
  const stepK = L.stepScale * (unsafe ? 0.3 : 1) * (coll ? (doc.pieces.some((q) => driveRuns(q.f)) || doc.drive ? 0.6 : 1) : driveRuns(doc) ? 0.6 : 1);
  const shadeOn = !coll && !!doc.shade;

  const tint = (col, cosv) => {
    const k = L.key, kl = Math.hypot(k[0], k[1], k[2]);
    return [0, 0.33, 0.67].map((o, i) => mix(k[i], (0.5 + 0.5 * Math.cos(6.2831853 * (o + col * L.spread + cosv * 0.35 + L.hue))) * kl, L.iridescence));
  };

  // a formula's orbit at p: the estimate from core/cpu.js de, the colour index from the same orbit's branches
  const orbitAt = (p) => {
    const p4 = lift(doc, p);
    return { p4, o: iterate(doc, p4, doc.c || p4, opts) };
  };
  const colAt = coll
    ? (p) => { const a = collageAt(doc, p, opts), g = drivenAt(doc, p, time), q = g.pieces[a.lead], v = repFold(q.rep, toPiece(q.place, p)), p4 = lift(q.f, v); return orbitColour(q.f, iterate(q.f, p4, q.f.c || p4, opts)); }
    : (p) => orbitColour(doc, orbitAt(p).o);

  const normalAt = (p, e) => {
    const k = [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]];
    const n = [0, 0, 0];
    for (const q of k) { const d = deAt([p[0] + q[0] * e, p[1] + q[1] * e, p[2] + q[2] * e]); n[0] += q[0] * d; n[1] += q[1] * d; n[2] += q[2] * d; }
    return nrm(n);
  };
  const ao2 = (p, n, s) => {
    let occ = 0, w = 1;
    for (let i = 1; i <= 2; i++) { const h = s * i * i; occ += (w * Math.max(h - deAt(at(p, n, h)), 0)) / h; w *= 0.6; }
    return Math.min(1, Math.max(0, 1 - occ * 0.45));
  };

  // A block stands for many of the GPU's pixels, which average the colour over many samples: the colour
  // is box-filtered over the block's footprint on the surface (r: its radius), K orbits in the tangent
  // plane around the hit (a colour orbit costs ~1/40 of a ray). Without it one sample per block catches
  // the colour index's fine variation and the blocks speckle where the GPU's frame is even.
  const K = 8;
  function surface(p, n, rd, r) {
    if (!(r > 0)) return surfaceAt(p, n, rd);
    const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = nrm([n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]]);
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    const c = surfaceAt(p, n, rd), sum = [...c.alb];
    for (let k = 1; k < K; k++) {
      // a fixed spiral of points over the disc (the same for every block: no noise)
      const ang = k * 2.39996323, rad = r * Math.sqrt(k / K);
      const q = [0, 1, 2].map((i) => p[i] + (e1[i] * Math.cos(ang) + e2[i] * Math.sin(ang)) * rad);
      const s = surfaceAt(q, n, rd);
      for (let i = 0; i < 3; i++) sum[i] += s.alb[i];
    }
    return { ...c, alb: sum.map((v) => v / K) };
  }
  // the readings a hit gives the shading graph, the colour and λ
  function surfaceAt(p, n, rd) {
    const facing = dot(n, rd) * -1;
    if (coll) {
      const a = collageAt(doc, p, opts), g = drivenAt(doc, p, time);
      const readings = g.pieces.map((q) => {
        const v = repFold(q.rep, toPiece(q.place, p)), p4 = lift(q.f, v), o = iterate(q.f, p4, q.f.c || p4, opts);
        return { col: orbitColour(q.f, o), trap: trapOf(o), depth: o.n / q.f.iters, lyap: L.lyapMix > 0 ? lyapunovOrbit(q.f, p4, opts) : 0, facing, species: 0, w: p4[3] };
      });
      const alb = collageColour(doc, a, readings, (i) => [...tint(readings[i].col, facing), 1], { x: p, time });
      const lam = readings.reduce((s, r, i) => s + a.w[i] * r.lyap, 0);
      return { alb: alb.slice(0, 3), trap: readings[a.lead].trap, lam };
    }
    const { p4, o } = orbitAt(p);
    const col = orbitColour(doc, o), trap = trapOf(o);
    const lam = L.lyapMix > 0 ? lyapunovOrbit(doc, p4, opts) : 0;
    let alb = tint(col, facing);
    if (shadeOn) {
      const s = evalShade(doc.shade, { col, trap, depth: o.n / Math.max(doc.iters, 1), lyap: lam, facing, species: 0, w: p4[3], x: p }, o.drv || null);
      alb = s.color.slice(0, 3);
    }
    return { alb, trap, lam };
  }

  // foot: the block's angular size (0: a pixel's)
  function shade(ro, rd, foot = 0) {
    let t = 0, glow = 0, glowCol = 0, hit = false;
    for (let i = 0; i < L.maxSteps; i++) {
      const p = at(ro, rd, t);
      const d = deAt(p) * stepK;
      const eps = Math.max(t * pixelAngle * L.epsScale, 1e-6);
      const g = Math.exp(-d / Math.max(L.glowWidth * (t + 0.05), 1e-6));
      glow += g * 0.04;
      // the colour index only where the glow takes it (a second orbit; far from the surface g is nil)
      if (g > 1e-3) glowCol = mix(glowCol, colAt(p), g * 0.1);
      if (d < eps) { hit = true; break; }
      t += d;
      if (t > L.maxDist) break;
    }
    const absorb = Math.exp(-t * fog);
    let c = [0, 0, 0];
    if (hit) {
      const p = at(ro, rd, t);
      const eps = Math.max(t * pixelAngle * L.epsScale, 1e-6);
      // the normal and colour at the block's scale: differences over its footprint (the GPU's frame averages
      // the pixels a block covers; a fractal's normal a pixel apart is as good as noise)
      const r = t * foot * 0.5;
      const n = normalAt(p, Math.max(eps * 0.5, r * 0.25));
      const s = surface(p, n, rd, r);
      const toL = [light[0] - p[0], light[1] - p[1], light[2] - p[2]];
      const dist = Math.hypot(toL[0], toL[1], toL[2]);
      const Ld = toL.map((v) => v / Math.max(dist, 1e-6));
      const fall = 1 / (1 + (dist * dist) / (lampRange * lampRange));
      const diff = Math.max(dot(n, Ld), 0);
      const ao = ao2(p, n, Math.max(eps * 4, 0.002 * t + eps)), sh = 0.3 * ao;
      let alb = s.alb;
      if (L.terrace > 0) { const band = fract(Math.log2(Math.max(s.trap, 1e-12)) * L.terrace); alb = alb.map((v) => v * (0.55 + 0.45 * (band >= 0.5 ? 1 : 0))); }
      const rim = Math.pow(1 - Math.max(-dot(n, rd), 0), 4);
      let emit = [0, 0, 0];
      if (L.lyapMix > 0) {
        const x = Math.min(1, Math.max(-1, (s.lam - 0.9) * 2));
        const hot = L.key.map((k, i) => k * 1.4 + [0.25, 0.2, 0.05][i]);
        const heat = [0.06, 0.08, 0.28].map((v, i) => mix(v, hot[i], 0.5 + 0.5 * x));
        alb = alb.map((v, i) => mix(v, heat[i], L.lyapMix));
        emit = hot.map((h) => L.lyapMix * Math.max(x, 0) ** 2 * h * 0.35);
      }
      c = alb.map((a, i) => a * (diff * sh * fall * L.lampPower + L.ambient * ao) + a * rim * 0.15 * ao * fall + emit[i]);
    }
    let glc = tint(glowCol, 0);
    if (shadeOn) {
      const so = evalShade(doc.shade, { col: glowCol, x: at(ro, rd, t) });
      if (so.glow != null) glc = Array.isArray(so.glow) ? so.glow.slice(0, 3) : glc.map((v) => v * so.glow);
      else glc = so.color.slice(0, 3);
      glc = glc.map((v) => v * so.gain);
    }
    return c.map((v, i) => Math.min(64, v * absorb + glc[i] * glow * L.glow * mix(1, absorb, 0.6)));
  }

  return {
    clear, th,
    // u, v in [-1, 1], v down, as the march's uv
    // foot: the block's angular size in radians (the growth's block over the screen; 0 a point)
    ray(u, v, foot = 0) {
      const dir = nrm([0, 1, 2].map((i) => b.fwd[i] + b.right[i] * u * th * aspect - b.up[i] * v * th));
      const c = shade(cam.pos, dir, foot);
      return display(c.map((x) => (Number.isFinite(x) ? x : 0)), L.exposure);
    },
  };
}
