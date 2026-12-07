// Core solver for the periodic-expansion work order.
//
// Model (see 交付说明.md for the full rule mapping):
//  - The poster is an H×W grid; the 底纹 is P-periodic in columns.
//  - K 贯通 insertion corridors run through every row. In row y, corridor k
//    picks an original period segment S=(s..s+P-1) inside that row's copyable
//    domain, free of forbidden-brush cells, with 底纹 still to its right.
//  - One exact copy of S is inserted immediately after S. Original cells are
//    emitted once in original order; copy cells are never sources.
//  - Each insertion creates two new seams. Their right cells' finished columns
//    have phase s mod P (the k·P shifts vanish mod P). Each premultiplied
//    channel's |seam diff - phase target| must be <= tolerance (hard gate).
//  - Adjacent rows: |s[y,k]-s[y+1,k]| <= 1 for every corridor; corridor order
//    is consistent and segments within a row are disjoint/ordered.
//  - Overprint points bound to original ids must finish inside their ranges
//    (locked => exact column). New points bind to retained original cells.
//  - Objective: minimum sum of all seam channel deviations. DP over rows with
//    componentwise ±1 compatibility gives the global optimum; ties are broken
//    by the lexicographically smallest flattened choice sequence (deterministic).
import {normalizeWorkOrder, seamMetrics, phaseFor} from './workorder.js';

const EPS = 1e-9;

function lexLess(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return a.length < b.length;
}

/** Enumerate every valid single-corridor source start for one row. */
export function enumerateSiteCandidates(wo, y, diagnostics) {
  const {width: W, period: P, copyableDomains, forbiddenMask, shadingMask, tolerance} = wo;
  const domains = copyableDomains[y] ?? [[0, W - 1]];
  const candidates = [];
  const reject = {domain: 0, forbidden: 0, shadingRight: 0, colorGate: 0};
  // s+P must leave at least the cell immediately right of the segment.
  for (let s = 0; s + P <= W - 1; s++) {
    let inDomain = false;
    for (const [a, b] of domains) {
      if (s >= a && s + P - 1 <= b) { inDomain = true; break; }
    }
    if (!inDomain) { reject.domain++; continue; }

    let hitForbidden = false;
    for (let x = s; x <= s + P - 1; x++) {
      if (forbiddenMask[y * W + x]) { hitForbidden = true; break; }
    }
    if (hitForbidden) { reject.forbidden++; continue; }

    let hasShadingRight = false;
    for (let x = s + P; x < W; x++) {
      if (shadingMask[y * W + x]) { hasShadingRight = true; break; }
    }
    if (!hasShadingRight) { reject.shadingRight++; continue; }

    const m = seamMetrics(wo, y, s);
    const gateA = m.devA.every((d, c) => d <= tolerance[c] + EPS);
    const gateB = m.devB.every((d, c) => d <= tolerance[c] + EPS);
    if (!gateA || !gateB) { reject.colorGate++; continue; }

    candidates.push({s, cost: m.cost, metrics: m});
  }
  if (diagnostics) diagnostics.push({row: y, candidateCount: candidates.length, reject});
  return candidates;
}

/** Number of corridor insertions lying before original column x in row state. */
export function shiftCount(starts, P, x) {
  let n = 0;
  for (const s of starts) if (s + P <= x) n++;
  return n;
}

/** Finished column of a bound original cell under a row state. */
export function finishedColumn(starts, P, x) {
  return x + P * shiftCount(starts, P, x);
}

/** Apply overprint range/lock constraints to a row state; return binding or null. */
function checkOverprintForState(wo, y, starts, pointsByRow) {
  const bindings = [];
  for (const p of pointsByRow) {
    if (p.isNew) continue;
    const q = finishedColumn(starts, wo.period, p.x);
    const ok = p.locked != null ? q === p.locked : q >= p.lo && q <= p.hi;
    if (!ok) return null;
    bindings.push({id: p.id, q, point: p});
  }
  return bindings;
}

function compatible(prevStarts, nextStarts, K) {
  for (let k = 0; k < K; k++) {
    if (Math.abs(prevStarts[k] - nextStarts[k]) > 1) return false;
  }
  return true;
}

/** Forward reachability scan producing a precise withdrawal reason. */
export function describeBreak(statesByRow, K) {
  const H = statesByRow.length;
  let reach = new Set(statesByRow[0].map((st) => st.key));
  for (let y = 1; y < H; y++) {
    const next = new Set();
    for (const t of statesByRow[y]) {
      for (const prevKey of reach) {
        const prev = prevKey.split(',').map(Number);
        if (compatible(prev, t.starts, K)) { next.add(t.key); break; }
      }
    }
    if (next.size === 0) {
      return `第 ${y - 1} 行到第 ${y} 行的贯通走廊被切断：相邻行同序来源首列差须≤1，` +
        `而第 ${y} 行 ${statesByRow[y].length} 个合格组合均无法从第 ${y - 1} 行可达组合接续` +
        `（可检查该行可复制域、禁复制笔迹、相位容差与套印列范围）。`;
    }
    reach = next;
  }
  return '整幅海报不存在贯通的合格插入方案。';
}

/**
 * Solve a normalized work order. Returns a result object (feasible=false with
 * reasons when no qualified piece exists — the caller withdraws the delivery).
 */
export function solveNormalized(wo) {
  const H = wo.height;
  const W = wo.width;
  const P = wo.period;
  const K = wo.sites;
  const reasons = [];
  const diag = [];

  // Group bound overprint points by their original row.
  const pointsByRow = Array.from({length: H}, () => []);
  const newPoints = [];
  for (const p of wo.overprint) {
    if (p.isNew) { newPoints.push(p); continue; }
    if (p.row == null || p.x == null || p.y == null) {
      reasons.push(`套印点 ${p.id} 既无绑定原格坐标也未指定行，无法参与重排约束。`);
      continue;
    }
    if (p.y < 0 || p.y >= H || p.x < 0 || p.x >= W) {
      reasons.push(`套印点 ${p.id} 的原格坐标 (${p.x},${p.y}) 超出海报范围。`);
      continue;
    }
    pointsByRow[p.y].push(p);
  }

  // 1) Per-row single-site candidates, then ordered disjoint K-tuples.
  const statesByRow = [];
  for (let y = 0; y < H; y++) {
    const singles = enumerateSiteCandidates(wo, y, diag);
    const states = [];
    const tuple = [];
    const walk = (fromIdx) => {
      if (tuple.length === K) {
        const starts = tuple.map((c) => c.s);
        const cost = tuple.reduce((a, c) => a + c.cost, 0);
        const pre = checkOverprintForState(wo, y, starts, pointsByRow[y]);
        if (pre) {
          states.push({key: starts.join(','), starts, cost, sites: tuple.map((c) => c), overprint: pre});
        }
        return;
      }
      for (let i = fromIdx; i < singles.length; i++) {
        const cand = singles[i];
        if (tuple.length > 0) {
          const prev = tuple[tuple.length - 1].s;
          if (cand.s < prev + P) continue; // disjoint & ordered (adjacent allowed)
        }
        tuple.push(cand);
        walk(i + 1);
        tuple.pop();
      }
    };
    walk(0);
    if (states.length === 0) {
      const d = diag[diag.length - 1];
      const opCount = pointsByRow[y].length;
      reasons.push(
        `第 ${y} 行无合格的 ${K} 段有序源段组合` +
        `（单段候选 ${singles.length}；拒绝计数 域=${d?.reject.domain ?? 0} ` +
        `禁笔=${d?.reject.forbidden ?? 0} 右底纹=${d?.reject.shadingRight ?? 0} ` +
        `接边相位容差=${d?.reject.colorGate ?? 0}；该行套印约束 ${opCount} 点）。`,
      );
    }
    statesByRow.push(states);
  }
  if (reasons.length) return {feasible: false, reasons, diagnostics: diag, workOrderSummary: summary(wo)};

  // 2) Backward DP tail costs. Dead-end states simply get Infinity; only a
  //    complete absence of a row-0-to-row-(H-1) chain is infeasible.
  const tail = new Array(H);
  tail[H - 1] = new Map(statesByRow[H - 1].map((st) => [st.key, st.cost]));
  for (let y = H - 2; y >= 0; y--) {
    const map = new Map();
    for (const t of statesByRow[y]) {
      let best = Infinity;
      for (const u of statesByRow[y + 1]) {
        if (!compatible(t.starts, u.starts, K)) continue;
        const next = tail[y + 1].get(u.key);
        if (!Number.isFinite(next)) continue;
        const v = t.cost + next;
        if (v < best) best = v;
      }
      map.set(t.key, best);
    }
    tail[y] = map;
  }

  let optimum = Infinity;
  for (const st of statesByRow[0]) optimum = Math.min(optimum, tail[0].get(st.key));
  if (!Number.isFinite(optimum)) {
    reasons.push(describeBreak(statesByRow, K));
    return {feasible: false, reasons, diagnostics: diag, workOrderSummary: summary(wo)};
  }

  // 3) Greedy lexicographic reconstruction among optimal paths.
  const chosen = [];
  let acc = 0;
  let prev = null;
  for (let y = 0; y < H; y++) {
    const feasibleHere = statesByRow[y].filter((t) => {
      if (prev && !compatible(prev.starts, t.starts, K)) return false;
      return Math.abs(acc + tail[y].get(t.key) - optimum) <= 1e-7;
    });
    feasibleHere.sort((a, b) => lexLess(a.starts, b.starts) ? -1 : lexLess(b.starts, a.starts) ? 1 : 0);
    const pick = feasibleHere[0];
    if (!pick) {
      return {feasible: false, reasons: [`最优路径在第 ${y} 行重建失败。`], diagnostics: diag, workOrderSummary: summary(wo)};
    }
    chosen.push(pick);
    acc += pick.cost;
    prev = pick;
  }
  if (Math.abs(acc - optimum) > 1e-6) {
    return {feasible: false, reasons: [`目标函数重建不一致：${acc} vs ${optimum}`], diagnostics: diag, workOrderSummary: summary(wo)};
  }

  // 4) Build the expanded raster + provenance maps.
  const built = buildOutput(wo, chosen);

  // 5) Overprint bindings (bound points were filtered; record final columns).
  const overprintBindings = [];
  for (const p of wo.overprint) {
    if (!p.isNew) {
      const st = chosen[p.y];
      const q = finishedColumn(st.starts, P, p.x);
      overprintBindings.push({
        id: p.id, kind: 'bound',
        originalId: p.originalId, source: [p.x, p.y],
        row: p.y, finished: [q, p.y],
        range: [p.lo, p.hi], locked: p.locked,
        satisfies: p.locked != null ? q === p.locked : q >= p.lo && q <= p.hi,
        identity: `orig#${p.originalId}@(${p.x},${p.y})`,
      });
    } else {
      const binding = selectNewOverprint(wo, p, built);
      overprintBindings.push(binding);
      if (!binding.satisfies) {
        return {
          feasible: false,
          reasons: [`新增套印点 ${p.id} 在成图列范围 [${p.lo},${p.hi}] 内找不到可绑定的保留原格。`],
          diagnostics: diag, workOrderSummary: summary(wo), partial: {built, chosen},
        };
      }
    }
  }

  const seams = collectSeams(wo, chosen, built);
  const objective = seams.reduce((a, s) => a + s.cost, 0);
  return {
    feasible: true,
    format: 'periodic-expansion-solution/1',
    tieBreak: wo.tieBreak,
    sourceWidth: W, sourceHeight: H,
    width: built.image.width, height: H,
    period: P, sites: K,
    choices: chosen.map((st) => st.starts),
    rowCosts: chosen.map((st) => st.cost),
    objective,
    insertionCount: seams.length,
    seamCount: seams.length * 2, // each inserted period copy creates two new edges
    seams,
    overprint: overprintBindings,
    mapping: {
      originIds: built.originIds,
      kinds: built.kinds,
      copySite: built.copySite,
    },
    originalToOutput: built.originalToOutput,
    image: built.image,
    diagnostics: diag,
    targetsInferred: wo.targetsInferred,
    workOrderSummary: summary(wo),
  };
}

function summary(wo) {
  return {
    format: wo.format, period: wo.period, sites: wo.sites,
    width: wo.width, height: wo.height,
    phaseConvention: wo.phaseConvention, phaseOffset: wo.phaseOffset,
    tolerance: wo.tolerance, targetsInferred: wo.targetsInferred,
    overprintCount: wo.overprint.length,
  };
}

/** Construct output raster and cell provenance for the chosen row states. */
export function buildOutput(wo, chosen) {
  const W = wo.width;
  const H = wo.height;
  const P = wo.period;
  const K = wo.sites;
  const outW = W + K * P;
  const data = new Uint8ClampedArray(outW * H * 4);
  const originIds = new Int32Array(outW * H);
  const kinds = new Uint8Array(outW * H); // 0 original, 1 copy
  const copySite = new Int16Array(outW * H).fill(-1);

  for (let y = 0; y < H; y++) {
    const starts = chosen[y].starts;
    const endToSite = new Map();
    starts.forEach((s, k) => endToSite.set(s + P - 1, k));
    let c = 0;
    for (let x = 0; x < W; x++) {
      const dst = (y * outW + c) * 4;
      const src = (y * W + x) * 4;
      data.set(wo.image.data.subarray(src, src + 4), dst);
      originIds[y * outW + c] = y * W + x;
      kinds[y * outW + c] = 0;
      c++;
      const k = endToSite.get(x);
      if (k != null) {
        const s = starts[k];
        for (let j = 0; j < P; j++) {
          const sx = s + j;
          const d2 = (y * outW + c) * 4;
          const s2 = (y * W + sx) * 4;
          data.set(wo.image.data.subarray(s2, s2 + 4), d2);
          originIds[y * outW + c] = y * W + sx;
          kinds[y * outW + c] = 1;
          copySite[y * outW + c] = k;
          c++;
        }
      }
    }
    if (c !== outW) throw new Error(`第 ${y} 行构造宽度 ${c} != ${outW}`);
  }

  const originalToOutput = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) {
    for (let c = 0; c < outW; c++) {
      const flat = y * outW + c;
      if (kinds[flat] === 0) originalToOutput[originIds[flat]] = flat;
    }
  }
  return {image: {width: outW, height: H, data}, originIds, kinds, copySite, originalToOutput, outW};
}

/** Record the two new seams per insertion with actual finished-column phases. */
function collectSeams(wo, chosen, built) {
  const P = wo.period;
  const outW = built.outW;
  const seams = [];
  for (let y = 0; y < wo.height; y++) {
    const starts = chosen[y].starts;
    starts.forEach((s, k) => {
      // Actual finished columns of the two right cells.
      const rightColA = s + (k + 1) * P; // copy first cell
      const rightColB = s + (k + 2) * P; // original s+P after k+1 insertions
      const phiA = phaseFor(wo, rightColA);
      const phiB = phaseFor(wo, rightColB);
      const m = seamMetrics(wo, y, s);
      seams.push({
        id: `seam-y${y}-k${k}`,
        y, site: k, sourceStart: s, period: P,
        phase: phiA, phaseA: phiA, phaseB: phiB,
        rightColA, rightColB,
        leftA: [s + P - 1, y], rightA: [s, y], // source coords compared (wrap edge)
        leftB: [s + P - 1, y], rightB: [s + P, y],
        dA: m.dA, dB: m.dB, target: m.target,
        devA: m.devA, devB: m.devB,
        cost: m.cost,
        // Finished coordinates of the edge endpoints (for the report/overlay).
        finishedEdgeA: {left: [rightColA - 1, y], right: [rightColA, y]},
        finishedEdgeB: {left: [rightColB - 1, y], right: [rightColB, y]},
      });
    });
  }
  void outW;
  return seams;
}

/**
 * Bind a NEW overprint point to a retained ORIGINAL cell (never a copy).
 * Deterministic choice: eligible original cell nearest the range center,
 * ties broken by row-major original id.
 */
export function selectNewOverprint(wo, p, built) {
  const {width: W, height: H} = wo;
  const outW = built.outW;
  const center = (p.lo + p.hi) / 2;
  const candidates = new Set((p.candidates ?? []).map((v) => (Array.isArray(v) ? v[1] * W + v[0] : Number(v))));
  let best = null;
  for (let id = 0; id < W * H; id++) {
    if (candidates.size && !candidates.has(id)) continue;
    const y = Math.floor(id / W);
    const x = id % W;
    if (p.row != null && y !== p.row) continue;
    const outFlat = built.originalToOutput[id];
    if (outFlat < 0) continue; // every original is retained, but keep the guard
    const col = outFlat % outW;
    if (col < p.lo || col > p.hi) continue;
    const score = Math.abs(col - center);
    if (best == null || score < best.score || (score === best.score && id < best.originalId)) {
      best = {id, x, y, col, score};
    }
  }
  if (!best) {
    return {
      id: p.id, kind: 'new', satisfies: false, range: [p.lo, p.hi], locked: p.locked,
      row: p.row, binding: null,
    };
  }
  return {
    id: p.id, kind: 'new', satisfies: true,
    originalId: best.id, source: [best.x, best.y],
    row: best.y, finished: [best.col, best.y],
    range: [p.lo, p.hi], locked: p.locked,
    identity: `orig#${best.id}@(${best.x},${best.y})`,
    selection: 'nearest-range-center-row-major-tie',
  };
}

/** Query a finished output cell: original or copy + source coordinates. */
export function queryOutput(result, x, y) {
  const {width: outW, height: H, mapping} = result;
  if (x < 0 || y < 0 || x >= outW || y >= H) return null;
  const flat = y * outW + x;
  const id = mapping.originIds[flat];
  const srcW = result.sourceWidth;
  return {
    finished: [x, y],
    kind: mapping.kinds[flat] === 1 ? 'copy' : 'original',
    originalId: id,
    source: [id % srcW, Math.floor(id / srcW)],
    site: mapping.copySite ? mapping.copySite[flat] : -1,
  };
}

/** Query the finished position of an original identity (original id = y*W+x). */
export function queryOriginal(result, originalId) {
  const flat = result.originalToOutput[originalId];
  if (flat < 0) return null;
  const outW = result.width;
  return {originalId, finished: [flat % outW, Math.floor(flat / outW)]};
}

/** Entry point accepting a raw work order (with image attached or embedded). */
export function solveExpansion(rawWorkOrder, options = {}) {
  const wo = normalizeWorkOrder(rawWorkOrder, options);
  return solveNormalized(wo);
}
