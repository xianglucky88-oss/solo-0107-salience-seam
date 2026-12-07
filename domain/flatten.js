import {raster, put, pixel} from './raster.js';

// 摊平：按每行严格单调的列边界折线标尺，把弯曲的合订本扫描稿重采成等宽平展格。
// 平展格颜色按实占长度对线性预乘色加权；原稿保护与缺扫随贡献传递到格。
// 任一正长度图外贡献或缺扫贡献即把该格判为缺采；任一正长度保护贡献即不可裁。

export function checkOrder(source, order) {
  const width = source.width, height = source.height;
  if (!order || typeof order !== 'object') throw new Error('工单必须包含逐行标尺、摊平宽度与目标宽度。');
  const {flattenWidth, targetWidth, rulers} = order;
  if (!Number.isInteger(flattenWidth) || flattenWidth < 2 || flattenWidth > width)
    throw new Error('摊平宽度须为 2 到原稿宽度之间的整数。');
  if (!Number.isInteger(targetWidth) || targetWidth < 2 || targetWidth > flattenWidth)
    throw new Error('目标宽度须为 2 到摊平宽度之间的整数。');
  const cells = flattenWidth;
  if (!Array.isArray(rulers) || rulers.length !== height)
    throw new Error('标尺行数必须与原稿高度一致。');
  for (let y = 0; y < height; y++) {
    const ruler = rulers[y];
    if (!Array.isArray(ruler) || ruler.length !== cells + 1)
      throw new Error(`第 ${y} 行标尺边界数应为 ${cells + 1}。`);
    for (const b of ruler) if (typeof b !== 'number' || !Number.isFinite(b))
      throw new Error(`第 ${y} 行标尺边界须为有限数。`);
    for (let i = 1; i <= cells; i++)
      if (!(ruler[i] > ruler[i - 1])) throw new Error(`第 ${y} 行标尺必须严格单调。`);
  }
  return {targetWidth, rulers, cells};
}

const lengthOf = segment => Math.max(0, segment.to - segment.from);
const overlap = (from, to, left, right) => lengthOf({
  from: Math.max(from, left),
  to: Math.min(to, right),
});

export function flatten(source, protect, missing, order) {
  const {width, height} = source;
  const {cells, rulers} = checkOrder(source, order);
  const flat = raster(cells, height);
  // 每格记录原稿来源段、实占长度、是否缺采、是否受保护，供裁后回查与裁决。
  const grid = [];
  for (let y = 0; y < height; y++) {
    const ruler = rulers[y];
    const row = [];
    for (let c = 0; c < cells; c++) {
      const from = ruler[c], to = ruler[c + 1];
      const first = Math.max(0, Math.floor(from));
      const last = Math.min(width - 1, Math.floor(to));
      let premul = [0, 0, 0], covered = 0, total = 0;
      let gap = false, guarded = false;
      const contributions = [];
      for (let x = first; x <= last; x++) {
        const len = overlap(from, to, x, x + 1);
        if (len <= 0) continue;
        total += len;
        const srcIndex = y * width + x;
        if (missing && missing[srcIndex]) { gap = true; contributions.push({x, length: len, missing: true}); continue; }
        const [r, g, b, a] = pixel(source, x, y);
        const alpha = a / 255;
        const weight = len * alpha;
        premul[0] += r * weight; premul[1] += g * weight; premul[2] += b * weight;
        covered += weight;
        if (protect && protect[srcIndex]) guarded = true;
        contributions.push({x, length: len, alpha, protected: Boolean(protect && protect[srcIndex])});
      }
      // 图外实占长度：标尺区间越过原稿左右边界的部分（正长度即缺采）。
      const outside = overlap(from, to, Number.NEGATIVE_INFINITY, 0)
        + overlap(from, to, width, Number.POSITIVE_INFINITY);
      if (outside > 0) gap = true;
      const alphaOut = total > 0 ? covered / total : 0;
      const rgb = covered > 0 ? premul.map(v => v / covered) : [0, 0, 0];
      // 缺采格按透明黑处理：透明度实测有效，RGB 残值不进入后续能量。
      put(flat, c, y, gap
        ? [0, 0, 0, 0]
        : [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2]), Math.round(alphaOut * 255)]);
      row.push({
        y, cell: c, from, to, occupied: total, inside: total - outside,
        missing: gap, protected: guarded, contributions,
      });
    }
    grid.push(row);
  }
  const flatProtect = Uint8Array.from({length: cells * height}, (_, i) => grid[Math.floor(i / cells)][i % cells].protected ? 1 : 0);
  const flatMissing = Uint8Array.from({length: cells * height}, (_, i) => grid[Math.floor(i / cells)][i % cells].missing ? 1 : 0);
  return {image: flat, protect: flatProtect, missing: flatMissing, grid, cells, height, rulers};
}
