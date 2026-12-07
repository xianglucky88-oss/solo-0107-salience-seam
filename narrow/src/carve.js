// 更窄定稿核心：在两张等尺寸窄稿上求同一组最终保留原像素（恰少一或两列），
// 每刀竖贯通、邻行偏移至多一格，保留两份硬保护，并最大化组完整率。

import { buildCompaction, validSeams } from './geom.js';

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

const admissible = (prev, cur, k) => {
  for (let i = 0; i < k; i++) if (Math.abs(cur[i] - prev[i]) > 1) return false;
  return true;
};

const popcount = (x) => {
  let n = 0;
  while (x) { x &= x - 1; n++; }
  return n;
};

/** 一行内某 state 让哪些组破损（成员像素落在该行被删原列集合内）。 */
function rowGroupMasks(mapped, removedSetByState, y) {
  const perGroup = mapped.groups.map((g) => {
    let hit = false;
    for (const m of g.members) {
      if (m.oy === y && removedSetByState.has(m.ox)) { hit = true; break; }
    }
    return hit;
  });
  let mask = 0;
  perGroup.forEach((hit, gi) => { if (hit) mask |= 1 << gi; });
  return mask;
}

/**
 * 求某一刀数下的最优定稿。
 * sideA/sideB: {narrow:{width,height}, protect:Uint8Array, mapped, verify}
 */
export function solve(sideA, sideB, k) {
  const w = sideA.narrow.width, H = sideA.narrow.height;
  if (sideB.narrow.width !== w || sideB.narrow.height !== H) {
    return { ok: false, reason: '两份窄稿尺寸不一致，无法共同定稿' };
  }
  if (w - k <= 0) return { ok: false, reason: `刀数 ${k} 会删空窄稿` };
  if (k < 1 || k > 2) return { ok: false, reason: '只允许恰少一或两列' };

  const states = combinations(w, k);

  // 行/state 预处理。
  const blockedA = Array.from({ length: H }, () => new Uint8Array(states.length));
  const blockedB = Array.from({ length: H }, () => new Uint8Array(states.length));
  const identityOk = Array.from({ length: H }, () => new Uint8Array(states.length));
  const masksA = Array.from({ length: H }, () => new Uint16Array(states.length));
  const masksB = Array.from({ length: H }, () => new Uint16Array(states.length));
  const removedOrig = Array.from({ length: H }, () =>
    states.map(() => ({ setA: new Set(), setB: new Set() })));

  const legal = Array.from({ length: H }, () => []);
  const layerStats = [];

  for (let y = 0; y < H; y++) {
    const colsA = sideA.verify.kept[y].origCols;
    const colsB = sideB.verify.kept[y].origCols;
    states.forEach((cols, si) => {
      const entry = removedOrig[y][si];
      for (const c of cols) {
        entry.setA.add(colsA[c]);
        entry.setB.add(colsB[c]);
        if (sideA.protect[y * w + c]) blockedA[y][si] = 1;
        if (sideB.protect[y * w + c]) blockedB[y][si] = 1;
      }
      // 同一身份：双方定稿保留的原像素集合必须逐行相等。
      const keptA = colsA.filter((ox) => !entry.setA.has(ox));
      const keptB = colsB.filter((ox) => !entry.setB.has(ox));
      let same = keptA.length === keptB.length;
      if (same) for (let i = 0; i < keptA.length; i++) {
        if (keptA[i] !== keptB[i]) { same = false; break; }
      }
      identityOk[y][si] = same ? 1 : 0;
      masksA[y][si] = rowGroupMasks(sideA.mapped, entry.setA, y);
      masksB[y][si] = rowGroupMasks(sideB.mapped, entry.setB, y);
      if (!blockedA[y][si] && !blockedB[y][si] && same) legal[y].push(si);
    });
    layerStats.push({ y, legalCount: legal[y].length });
    if (legal[y].length === 0) {
      return {
        ok: false,
        reason: `行${y} 无同时满足两份硬保护与同一身份的裁线`,
        block: locateRowBlock(y, states, sideA, sideB, w),
        layerStats,
      };
    }
  }

  // 每行每 state 的成图字典序键：合法 state 下双方保留原列身份相同，
  // 取 A 方保留原列序列，用于“逐行原列号择字典序小者”的平局裁决。
  const lexKeys = Array.from({ length: H }, () => states.map(() => []));
  for (let y = 0; y < H; y++) {
    states.forEach((cols, si) => {
      const set = new Set(cols);
      for (let u = 0; u < w; u++) if (!set.has(u)) lexKeys[y][si].push(sideA.verify.kept[y].origCols[u]);
    });
  }

  // DP：节点携带 state、双方破损掩码与回溯链；同键保留前驱序列字典序最小者。
  let nodes = legal[0].map((si) => ({
    si,
    maskA: masksA[0][si],
    maskB: masksB[0][si],
    parent: null,
  }));
  layerStats[0].nodeCount = nodes.length;

  for (let y = 1; y < H; y++) {
    const best = new Map();
    for (const node of nodes) {
      const prevCols = states[node.si];
      for (const si of legal[y]) {
        if (!admissible(prevCols, states[si], k)) continue;
        const maskA = node.maskA | masksA[y][si];
        const maskB = node.maskB | masksB[y][si];
        const key = `${si}|${maskA}|${maskB}`;
        const existing = best.get(key);
        if (!existing || backtrackLess(node, existing.parent, lexKeys, y - 1)) {
          best.set(key, { si, maskA, maskB, parent: node });
        }
      }
    }
    if (best.size === 0) {
      return {
        ok: false,
        reason: `行${y} 无满足邻行偏移至多一格的接续`,
        block: locateTransitionBlock(y, nodes, states, legal[y], k),
        layerStats,
      };
    }
    nodes = [...best.values()];
    layerStats[y].nodeCount = nodes.length;
  }

  const nA = sideA.mapped.groups.length, nB = sideB.mapped.groups.length;
  const completeOf = (mask, n) => n - popcount(mask);
  let winner = null, winnerScore = null;
  for (const node of nodes) {
    const cA = completeOf(node.maskA, nA), cB = completeOf(node.maskB, nB);
    const score = {
      lowRate: Math.min(cA / nA, cB / nB),
      completeSum: cA + cB,
      cA, cB,
    };
    if (!winnerScore || scoreWins(score, winnerScore) ||
      (scoreEqual(score, winnerScore) && backtrackLess(node, winner, lexKeys, H - 1))) {
      winner = node;
      winnerScore = score;
    }
  }

  const pathStates = [];
  for (let node = winner; node !== null; node = node.parent) pathStates.push(node.si);
  pathStates.reverse();
  const paths = Array.from({ length: k }, (_, i) => pathStates.map((si) => states[si][i]));
  const valid = validSeams(paths, w, H);
  if (!valid.ok) return { ok: false, reason: `内部错误：终选刀路非法（${valid.reason}）` };

  const compaction = buildCompaction(paths, w, H);
  return {
    ok: true,
    paths,
    compaction,
    maskA: winner.maskA,
    maskB: winner.maskB,
    removedByRow: compaction.removed,
    score: winnerScore,
    layerStats,
  };
}

/**
 * 同键择优：比较两条回溯链在 0..rows 行上的成图（保留原列序列）字典序。
 * a、b 均为第 rows 行的末端节点，链长 rows+1。
 */
function backtrackLess(a, b, lexKeys, rows) {
  const sa = [], sb = [];
  for (let n = a; n !== null; n = n.parent) sa.push(n.si);
  for (let n = b; n !== null; n = n.parent) sb.push(n.si);
  for (let y = 0; y <= rows; y++) {
    const ka = lexKeys[y][sa[rows - y]], kb = lexKeys[y][sb[rows - y]];
    for (let u = 0; u < ka.length; u++) {
      if (ka[u] !== kb[u]) return ka[u] < kb[u];
    }
  }
  return false;
}

const scoreWins = (a, b) =>
  a.lowRate > b.lowRate ||
  (a.lowRate === b.lowRate && a.completeSum > b.completeSum);

// 目标仅两级：较低完整率、完整组数和；同分（含双方组数互换的情形）一律进入字典序裁决。
const scoreEqual = (a, b) =>
  a.lowRate === b.lowRate && a.completeSum === b.completeSum;

function locateRowBlock(y, states, sideA, sideB, w) {
  const reasons = [];
  states.forEach((cols) => {
    const hitsA = cols.filter((c) => sideA.protect[y * w + c]);
    const hitsB = cols.filter((c) => sideB.protect[y * w + c]);
    const setA = new Set(cols.map((c) => sideA.verify.kept[y].origCols[c]));
    const setB = new Set(cols.map((c) => sideB.verify.kept[y].origCols[c]));
    const keptA = sideA.verify.kept[y].origCols.filter((ox) => !setA.has(ox));
    const keptB = sideB.verify.kept[y].origCols.filter((ox) => !setB.has(ox));
    let same = keptA.length === keptB.length;
    if (same) for (let i = 0; i < keptA.length; i++) {
      if (keptA[i] !== keptB[i]) { same = false; break; }
    }
    if (hitsA.length || hitsB.length || !same) {
      reasons.push({
        state: cols,
        hardProtectA: hitsA,
        hardProtectB: hitsB,
        identityMismatch: same ? [] : { keptA, keptB },
      });
    }
  });
  return { row: y, reasons };
}

function locateTransitionBlock(y, nodes, states, legalNext, k) {
  const predecessorSamples = nodes.slice(0, 8).map((node) => ({
    from: states[node.si],
    reachable: legalNext
      .filter((si) => admissible(states[node.si], states[si], k))
      .map((si) => states[si]),
  }));
  return { row: y, predecessorSamples };
}
