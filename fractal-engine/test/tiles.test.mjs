// core/tiles.js: the still's tile order (DESIGN.md "Progressive load", P5) — every tile once, the first at the centre,
// the order spreading outward, a Hilbert curve inside each block; the calibrated tile size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hilbert, hilbertSpiral, pickTile } from '../core/tiles.js';

test('the Hilbert curve visits every cell once, each a step from the last', () => {
  for (const n of [2, 4, 8]) {
    const cells = [...Array(n * n).keys()].map((d) => hilbert(n, d));
    assert.equal(new Set(cells.map((c) => c.join())).size, n * n);
    for (let i = 1; i < cells.length; i++) assert.equal(Math.abs(cells[i][0] - cells[i - 1][0]) + Math.abs(cells[i][1] - cells[i - 1][1]), 1);
  }
});

test('every tile once, covering the image, the first holding the centre, spreading outward', () => {
  for (const [W, H, t] of [[3840, 2400, 256], [3840, 2160, 512], [2160, 3840, 128], [1000, 300, 128], [256, 256, 256], [3731, 3840, 1024], [3840, 2400, 1024]]) {
    const tiles = hilbertSpiral(W, H, t);
    assert.equal(tiles.length, Math.ceil(W / t) * Math.ceil(H / t));
    assert.equal(new Set(tiles.map((q) => q.slice(0, 2).join())).size, tiles.length);
    assert.equal(tiles.reduce((a, q) => a + q[2] * q[3], 0), W * H);
    const d = (q) => Math.hypot(q[0] + q[2] / 2 - W / 2, q[1] + q[3] / 2 - H / 2);
    // the first block lies about the centre: its tiles nearer than the image's mean
    const mean = tiles.reduce((a, q) => a + d(q), 0) / tiles.length;
    const first = tiles.slice(0, Math.min(16, tiles.length));
    assert.ok(first.reduce((a, q) => a + d(q), 0) / first.length <= mean + 1e-9);
    // the very first tile is the centre block's inner corner: within two tiles of the centre's
    const c = [Math.floor(W / 2 / t), Math.floor(H / 2 / t)], f = [tiles[0][0] / t, tiles[0][1] / t];
    assert.ok(Math.max(Math.abs(f[0] - c[0]), Math.abs(f[1] - c[1])) <= 2, `${W}×${H}/${t}: first tile ${f}, centre ${c}`);
    // and the last quarter is farther than the first quarter
    const q4 = Math.max(1, Math.floor(tiles.length / 4));
    if (tiles.length >= 8) assert.ok(tiles.slice(-q4).reduce((a, q) => a + d(q), 0) > tiles.slice(0, q4).reduce((a, q) => a + d(q), 0));
  }
});

test('the tile size follows the machine', () => {
  // this Mac (P0: 1024 px × 16 samples in ~545 ms, ~37 ms of it fixed): ~3e-5 ms per pixel-sample
  assert.equal(pickTile(3e-5, 64), 512);
  assert.equal(pickTile(3e-4, 64), 128);    // ten times slower: small tiles, so they still land often
  assert.equal(pickTile(3e-6, 64), 1024);   // ten times faster: large tiles, the fixed cost paid fewer times
});
