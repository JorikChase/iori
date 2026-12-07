// core/preview.js: the CPU's opening view (DESIGN.md "Progressive load", P1). The GPU frame it stands in for
// is checked against it by eye and by run-boot.mjs's handover; here: it draws the field, deterministically,
// for a formula, a shaded and driven formula and a collage, within a ray budget the growth can afford.
import test from 'node:test';
import assert from 'node:assert/strict';
import { previewView, basis } from '../core/preview.js';
import { parse, parseCollage } from '../core/index.js';
import { DEFAULT, LOOK } from '../ui/defaults.js';
import { DRIVEN } from './driven-cases.js';

const grid = (V, n = 8) => { const out = []; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.push(V.ray(((x + 0.5) / n) * 2 - 1, ((y + 0.5) / n) * 2 - 1)); return out; };
const lit = (px) => px.filter((c) => c[0] + c[1] + c[2] > 12).length;

test('the opening view: bytes, lit, the same twice', () => {
  const V = previewView(parse(DEFAULT.formula), DEFAULT.cam, LOOK, { aspect: 1.6, pxH: 540 });
  const a = grid(V), b = grid(previewView(parse(DEFAULT.formula), DEFAULT.cam, LOOK, { aspect: 1.6, pxH: 540 }));
  for (const c of a) { assert.equal(c.length, 3); for (const v of c) assert.ok(Number.isInteger(v) && v >= 0 && v <= 255); }
  assert.ok(lit(a) > 32, `lit ${lit(a)} of 64`);
  assert.deepEqual(a, b);
});

test('a ray costs what the growth budgets (under 6 ms on the opening view, ~0.2 ms on a quiet Mac)', () => {
  const V = previewView(parse(DEFAULT.formula), DEFAULT.cam, LOOK, { aspect: 1.6, pxH: 540 });
  const t = performance.now();
  grid(V, 12);
  assert.ok((performance.now() - t) / 144 < 6);
});

test('a bulb with a shading graph and a driver, a collage', () => {
  const cam = { pos: [0, 0, -2.6], yaw: 0, pitch: 0 };
  for (const doc of [
    parse('bulb 8 · +c ×8'),
    parse(DRIVEN[0][0]),
    { ...parse('bulb 8 · +c ×8'), shade: { nodes: [{ id: 'c', type: 'trap' }, { id: 'r', type: 'ramp', in: { v: 'c' }, p: { stops: [{ t: 0, c: [1, 0, 0, 1] }, { t: 1, c: [0, 0, 1, 1] }] } }], out: { color: 'r' } } },
    parseCollage('{ bulb 8 · +c ×10 bail=4 } at .7 0 0 ∪ .3 { fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100 } at -.7 0 0 size .1'),
  ]) {
    const px = grid(previewView(doc, cam, LOOK, { aspect: 1, pxH: 400 }), 6);
    assert.ok(lit(px) > 4, `lit ${lit(px)}`);
  }
});

test('the camera frame is the app\'s', () => {
  const b = basis({ yaw: 0, pitch: 0 });
  assert.deepEqual(b.fwd, [0, 0, 1]);
  assert.ok(Math.abs(b.up[1] - 1) < 1e-12);
});
