// The order a still's tiles render in (DESIGN.md "Progressive load", P5; iori's choice: Blender's old "Hilbert spiral").
// The tiles are grouped in blocks of B×B; the blocks are visited in a square spiral out from the one holding the image's
// centre, and the tiles inside each block along a Hilbert curve, so the picture fills from the middle outward in
// compact patches. Pure: [x, y, w, h] in image pixels, every tile once.

// the Hilbert curve's d-th cell on an n×n grid (n a power of two)
export function hilbert(n, d) {
  let x = 0, y = 0, t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t / 2), ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) { x = s - 1 - x; y = s - 1 - y; }
      const q = x; x = y; y = q;
    }
    x += s * rx; y += s * ry;
    t = Math.floor(t / 4);
  }
  return [x, y];
}

// W×H image, tile px, B tiles a block side (a power of two; by default the largest up to 4 that leaves at least 3×3
// blocks, so a still of few tiles still starts at its centre rather than in a block's corner)
export function hilbertSpiral(W, H, tile, B = null) {
  const cols = Math.ceil(W / tile), rows = Math.ceil(H / tile);
  if (B == null) { B = 4; while (B > 1 && Math.min(cols, rows) / B < 3) B /= 2; }
  const bc = Math.ceil(cols / B), br = Math.ceil(rows / B);
  // the block holding the image's centre
  const cx = Math.min(bc - 1, Math.floor(Math.floor(W / 2 / tile) / B)), cy = Math.min(br - 1, Math.floor(Math.floor(H / 2 / tile) / B));
  const blocks = [];
  const seen = new Set();
  const take = (x, y) => { if (x >= 0 && y >= 0 && x < bc && y < br && !seen.has(x + ',' + y)) { seen.add(x + ',' + y); blocks.push([x, y]); } };
  take(cx, cy);
  // a square spiral: right 1, down 1, left 2, up 2, right 3, … until every block is in
  let x = cx, y = cy, len = 1;
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  for (let k = 0; blocks.length < bc * br; k++) {
    const [dx, dy] = dirs[k % 4];
    for (let i = 0; i < len; i++) { x += dx; y += dy; take(x, y); }
    if (k % 2 === 1) len++;
    if (len > 2 * Math.max(bc, br) + 2) break;
  }
  const out = [];
  for (const [bx, by] of blocks) {
    // each block's curve starts at its corner nearest the image's centre (a mirror of the curve is still one)
    const fx = (bx + 0.5) * B * tile < W / 2, fy = (by + 0.5) * B * tile < H / 2;
    for (let d = 0; d < B * B; d++) {
      let [hx, hy] = hilbert(B, d);
      if (fx) hx = B - 1 - hx;
      if (fy) hy = B - 1 - hy;
      const tx = bx * B + hx, ty = by * B + hy;
      if (tx >= cols || ty >= rows) continue;
      const ox = tx * tile, oy = ty * tile;
      out.push([ox, oy, Math.min(tile, W - ox), Math.min(tile, H - oy)]);
    }
  }
  return out;
}

// The tile size for this machine: the one whose tile takes closest to `target` ms, from a probe's ms per pixel-sample
// (k) and the fixed cost of a tile (P0: ~37 ms here). Powers of two from 128 to 1024.
export function pickTile(k, samples, target = 400, fixed = 37) {
  let best = 256, err = Infinity;
  for (const t of [128, 256, 512, 1024]) {
    const ms = fixed + t * t * samples * k, e = Math.abs(Math.log(ms / target));
    if (e < err) { err = e; best = t; }
  }
  return best;
}
