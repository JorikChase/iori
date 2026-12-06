// The growth's blocks onto a 2-D canvas (ui/grow.js; in its worker when the canvas could be handed to it,
// else on the page): one small canvas per level at its block resolution, drawn over the screen at the block
// size without smoothing. Rows not done yet are transparent, so the last level shows through them.
//
//   band: { level, cols, rows, bs, ox, oy, y0, y1, rgba }   (rgba: rows y0…y1, RGBA bytes)
//   mk(w, h): a canvas of that size (OffscreenCanvas in a worker, an element on the page)
// Returns true when the band completed its level.
export function paintBand(ctx, levels, band, mk) {
  let L = levels.get(band.level);
  if (!L) {
    const c = mk(band.cols, band.rows);
    L = { c, x: c.getContext('2d', { willReadFrequently: true }), rows: 0 };
    levels.set(band.level, L);
  }
  L.x.putImageData(new ImageData(band.rgba, band.cols, band.y1 - band.y0), 0, band.y0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(L.c, Math.round(band.ox), Math.round(band.oy), Math.round(band.cols * band.bs), Math.round(band.rows * band.bs));
  L.rows += band.y1 - band.y0;
  return L.rows >= band.rows;
}
