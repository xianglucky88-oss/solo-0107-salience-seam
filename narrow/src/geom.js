// 纯几何工具：竖贯通刀路（每行恰好一列、相邻行偏移至多一格）及其在压缩坐标下的操作。

export const identityPaths = (width, height) =>
  Array.from({ length: height }, () => Array.from({ length: width }, (_, x) => x));

/** 比较两个等长行序列的字典序，返回 -1 / 0 / 1。 */
export function lexCompare(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** 把一行按升序排列的删除列应用到坐标映射，返回被删列集合与保留列到压缩列的映射数组。 */
export function rowRemoval(removes, width) {
  const set = new Set(removes);
  const compact = new Int32Array(width).fill(-1);
  let u = 0;
  for (let x = 0; x < width; x++) {
    if (set.has(x)) continue;
    compact[x] = u++;
  }
  return { set, compact, kept: width - removes.length };
}

/**
 * 验证一组刀路是否合法：每行删除列互不相同、个数恒定，且每条刀路相邻行偏移至多一格。
 * paths: 数组，每元素为每行一个删除列（未压缩坐标，即同时施加的最终列号）。
 */
export function validSeams(paths, width, height) {
  const k = paths.length;
  if (k === 0) return { ok: false, reason: '至少需要一刀' };
  for (const path of paths) {
    if (!Array.isArray(path) || path.length !== height) return { ok: false, reason: '刀路未贯通全部行' };
  }
  for (let y = 0; y < height; y++) {
    const cols = [];
    for (let p = 0; p < k; p++) {
      const c = paths[p][y];
      if (!Number.isInteger(c) || c < 0 || c >= width) return { ok: false, reason: `行${y}删除列越界` };
      cols.push(c);
    }
    if (new Set(cols).size !== k) return { ok: false, reason: `行${y}刀路相交（同列）` };
    cols.sort((a, b) => a - b);
    if (y > 0) {
      for (let p = 0; p < k; p++) {
        if (Math.abs(cols[p] - sortedAt(paths, y - 1, p)) > 1) {
          return { ok: false, reason: `刀路${p} 在行${y} 偏移超过一格` };
        }
      }
    }
  }
  return { ok: true };
}

function sortedAt(paths, y, rank) {
  const cols = paths.map((p) => p[y]).sort((a, b) => a - b);
  return cols[rank];
}

/**
 * 顺序刀路（每路基于上一次压缩后的坐标）转同时刀路（原图坐标）。
 * 用于复算来件附带的 cut 报告。
 */
export function composeSequential(sequence, width, height) {
  let current = identityPaths(width, height); // current[y][u] = 原图列
  const composed = [];
  for (const path of sequence) {
    const orig = [];
    for (let y = 0; y < height; y++) orig.push(current[y][path[y]]);
    composed.push(orig);
    for (let y = 0; y < height; y++) current[y].splice(path[y], 1);
  }
  return composed;
}

/** 由同时刀路生成每行的原图列 -> 压缩列映射，以及被删原图列集合。 */
export function buildCompaction(paths, width, height) {
  const compact = Array.from({ length: height }, () => new Int32Array(width).fill(-1));
  const removed = Array.from({ length: height }, () => new Set());
  for (let y = 0; y < height; y++) {
    for (const p of paths) removed[y].add(p[y]);
    let u = 0;
    for (let x = 0; x < width; x++) if (!removed[y].has(x)) compact[y][x] = u++;
  }
  return { compact, removed };
}
