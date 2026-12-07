import {raster, put, pixel} from './raster.js';

// 按每行贯通裁线实际删格：同步缩减平展图、保护图与格来源，保留可回查的原稿贡献与实占长度。
export function cutSeams(flat, seams) {
  const {image, protect, grid, cells: width, height} = flat;
  const k = seams[0] ? seams[0].length : 0;
  const outWidth = width - k;
  const out = raster(outWidth, height);
  const keptProtect = new Uint8Array(outWidth * height);
  const keptGrid = [];
  const removed = [];
  for (let y = 0; y < height; y++) {
    const cut = new Set(seams[y]);
    const keptRow = [];
    let u = 0;
    for (let x = 0; x < width; x++) {
      const cell = grid[y][x];
      if (cut.has(x)) {
        removed.push(cell);
        continue;
      }
      put(out, u, y, pixel(image, x, y));
      keptProtect[y * outWidth + u] = protect[y * width + x];
      keptRow.push({flatX: u, cell});
      u++;
    }
    keptGrid.push(keptRow);
  }
  return {
    image: out, protect: keptProtect, width: outWidth, height,
    keptGrid, removed, seams: seams.map(cols => Array.from(cols)),
  };
}
