// 来件复验：按各自真实裁线，把窄稿逐像素回查到原稿。
// 窄稿不含来源报告时，用多缝 DP 重建删除刀路；含报告时按报告顺序刀路复算并核对。

import { buildCompaction, composeSequential, validSeams } from './geom.js';

const samePixel = (a, b) =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

/** 枚举 n 选 k 的升序组合。 */
function combinations(n, k) {
  const out = [];
  const cur = [];
  const go = (start) => {
    if (cur.length === k) return out.push(cur.slice());
    for (let x = start; x <= n - (k - cur.length); x++) {
      cur.push(x);
      go(x + 1);
      cur.pop();
    }
  };
  go(0);
  return out;
}

/**
 * 重建使窄稿逐像素等于原稿保留像素的 k 条同时刀路。
 * 多解时按每行保留列原列号组成的成图序列取字典序最小者。
 * 返回 {ok, kept:[{y, origCols}], removed:[Set...], paths, compact, reason}
 */
export function reconstruct(original, narrow, k) {
  const W = original.width, H = original.height, w = narrow.width;
  if (narrow.height !== H) return { ok: false, reason: '高度与原稿不一致' };
  if (W - w !== k) return { ok: false, reason: `宽度差 ${W - w} 与刀数 ${k} 不一致` };
  if (k < 1 || k > 2) return { ok: false, reason: '仅支持一或两刀复验' };

  const combos = combinations(W, k);
  const rowKept = combos.map((rem) => {
    const kept = [];
    for (let x = 0; x < W; x++) if (!rem.includes(x)) kept.push(x);
    return kept;
  });

  // 每行筛选像素完全匹配的候选删除组合。
  const rowCandidates = [];
  for (let y = 0; y < H; y++) {
    const list = [];
    for (let ci = 0; ci < combos.length; ci++) {
      const kept = rowKept[ci];
      let match = true;
      for (let u = 0; u < w; u++) {
        if (!samePixel(original.pixels[y][kept[u]], narrow.pixels[y][u])) { match = false; break; }
      }
      if (match) list.push(ci);
    }
    if (list.length === 0) return { ok: false, reason: `行${y} 不存在与窄稿像素一致的裁线` };
    rowCandidates.push(list);
  }

  // DP：state 记录前驱 state 与当前组合；终点按保留列序列字典序择优。
  let layer = rowCandidates[0].map((ci) => ({ ci, prev: null }));
  for (let y = 1; y < H; y++) {
    const next = [];
    for (const ci of rowCandidates[y]) {
      const rem = combos[ci];
      let best = null;
      for (const st of layer) {
        const prev = combos[st.ci];
        let ok = true;
        for (let i = 0; i < k; i++) if (Math.abs(rem[i] - prev[i]) > 1) { ok = false; break; }
        if (ok && (best === null || keptLexLess(st, best, rowKept, y))) best = st;
      }
      if (best !== null) next.push({ ci, prev: best });
    }
    if (next.length === 0) return { ok: false, reason: `行${y} 无满足邻行偏移约束的接续裁线` };
    layer = next;
  }
  // 终点按完整序列字典序取最小。
  let best = layer[0];
  for (const st of layer.slice(1)) if (keptLexLess(st, best, rowKept, H)) best = st;

  const chosen = [];
  for (let st = best; st !== null; st = st.prev) chosen.push(st.ci);
  chosen.reverse();
  const keptRows = chosen.map((ci, y) => ({ y, origCols: rowKept[ci] }));
  const paths = Array.from({ length: k }, (_, i) => chosen.map((ci) => combos[ci][i]));
  const { compact, removed } = buildCompaction(paths, W, H);
  return { ok: true, kept: keptRows, removed, paths, compact };
}

/** 比较两个末端 state 回溯出的保留列序列字典序（长度 rows 行）。 */
function keptLexLess(stateA, stateB, rowKept, rows) {
  const seqA = [], seqB = [];
  for (let st = stateA; st !== null; st = st.prev) seqA.push(st.ci);
  for (let st = stateB; st !== null; st = st.prev) seqB.push(st.ci);
  for (let y = rows - seqA.length, i = 0; i < seqA.length; y++, i++) {
    const a = rowKept[seqA[i]], b = rowKept[seqB[i]];
    for (let u = 0; u < a.length; u++) if (a[u] !== b[u]) return a[u] < b[u];
  }
  return false;
}

/**
 * 按来件附带的顺序刀路报告复算，并逐像素核对。
 * reportPaths: 数组，每项为每行一个压缩坐标删除列（顺序裁）。
 */
export function verifyByReport(original, narrow, reportPaths) {
  const W = original.width, H = original.height;
  if (!Array.isArray(reportPaths) || reportPaths.length === 0) {
    return { ok: false, reason: '报告刀路为空' };
  }
  for (let cut = 0; cut < reportPaths.length; cut++) {
    const line = reportPaths[cut];
    const widthAtCut = W - cut;
    if (!Array.isArray(line) || line.length !== H) {
      return { ok: false, reason: `第${cut + 1}刀未贯通全部行` };
    }
    for (let y = 0; y < H; y++) {
      if (!Number.isInteger(line[y]) || line[y] < 0 || line[y] >= widthAtCut) {
        return { ok: false, reason: `第${cut + 1}刀 行${y} 列越界` };
      }
    }
  }
  let composed;
  try {
    composed = composeSequential(reportPaths, W, H);
  } catch (err) {
    return { ok: false, reason: `报告刀路无法复算：${err.message}` };
  }
  const valid = validSeams(composed, W, H);
  if (!valid.ok) return { ok: false, reason: `复算刀路非法：${valid.reason}` };
  const { compact, removed } = buildCompaction(composed, W, H);
  for (let y = 0; y < H; y++) {
    let u = 0;
    for (let x = 0; x < W; x++) {
      if (removed[y].has(x)) continue;
      if (u >= narrow.width || !samePixel(original.pixels[y][x], narrow.pixels[y][u])) {
        return { ok: false, reason: `行${y} 列${x} 报告刀路与来件像素不符` };
      }
      u++;
    }
    if (u !== narrow.width) return { ok: false, reason: `行${y} 报告刀路宽度不符` };
  }
  const kept = [];
  for (let y = 0; y < H; y++) {
    const origCols = [];
    for (let x = 0; x < W; x++) if (!removed[y].has(x)) origCols.push(x);
    kept.push({ y, origCols });
  }
  return { ok: true, kept, removed, paths: composed, compact };
}

/** 复验入口：有报告用报告，无报告用重建；k 仅在重建时需要。 */
export function verifyNarrow(original, narrow, { reportPaths = null, k = null } = {}) {
  if (reportPaths && reportPaths.length > 0) return verifyByReport(original, narrow, reportPaths);
  if (k === null) k = original.width - narrow.width;
  return reconstruct(original, narrow, k);
}
