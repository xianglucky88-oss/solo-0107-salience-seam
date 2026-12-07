// Cut model on the logical grid.
//
// A 刀 (cut) is a through seam:
//   - vertical cut  (axis 'x'): one cell per row, path[y] = column, spans top->bottom;
//     deleting it narrows width by one and compacts every row.
//   - horizontal cut(axis 'y'): one cell per column, path[x] = row, spans left->right;
//     deleting it shortens height by one and compacts every column.
// Adjacent seam points differ by at most one cell (邻点偏移至多一格).
// Pin cells can never lie on a seam (不能移针). Energy/cost follows the same
// centered-luma gradient + cumulative seam cost convention as domain/seam.js,
// evaluated on the current logical grid (逐刀当时图像代价).
import { INK, PIN, kindColor } from './model.js';

export function initialState(inst) {
  const orig = new Int32Array(inst.width * inst.height);
  for (let i = 0; i < orig.length; i++) orig[i] = i;
  return { w: inst.width, h: inst.height, orig };
}

export function cloneState(state) {
  return { w: state.w, h: state.h, orig: state.orig.slice() };
}

function cellLuma(inst, o) {
  const c = kindColor(inst, inst.kind[o]);
  const a = (c[3] ?? 255) / 255;
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) * a + 120 * (1 - a);
}

// Centered gradient energy, identical in spirit to domain/energy.js.
export function energyState(inst, state) {
  const { w, h, orig } = state;
  const values = new Float64Array(w * h);
  const lumaAt = (x, y) => {
    const cx = Math.min(w - 1, Math.max(0, x));
    const cy = Math.min(h - 1, Math.max(0, y));
    return cellLuma(inst, orig[cy * w + cx]);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      values[y * w + x] =
        Math.abs(lumaAt(x + 1, y) - lumaAt(x - 1, y)) +
        Math.abs(lumaAt(x, y + 1) - lumaAt(x, y - 1));
    }
  }
  return values;
}

export function pathCost(energy, state, axis, path) {
  let sum = 0;
  if (axis === 'x') {
    for (let y = 0; y < state.h; y++) sum += energy[y * state.w + path[y]];
  } else {
    for (let x = 0; x < state.w; x++) sum += energy[path[x] * state.w + x];
  }
  return sum;
}

export function removedOrigins(state, axis, path) {
  const out = [];
  if (axis === 'x') {
    for (let y = 0; y < state.h; y++) out.push(state.orig[y * state.w + path[y]]);
  } else {
    for (let x = 0; x < state.w; x++) out.push(state.orig[path[x] * state.w + x]);
  }
  return out;
}

// Deterministic enumeration of every legal through seam with |step| <= 1.
// Starting positions are tried ascending; steps are tried -1,0,+1 in bounds,
// so enumeration order is stable (used for canonical tie-breaking).
export function* seamPaths(w, h, axis) {
  if (axis === 'x') {
    const path = new Int32Array(h);
    function* rec(y) {
      if (y === h) { yield Array.from(path); return; }
      const prev = y === 0 ? null : path[y - 1];
      const lo = prev === null ? 0 : Math.max(0, prev - 1);
      const hi = prev === null ? w - 1 : Math.min(w - 1, prev + 1);
      for (let x = lo; x <= hi; x++) { path[y] = x; yield* rec(y + 1); }
    }
    yield* rec(0);
  } else {
    const path = new Int32Array(w);
    function* rec(x) {
      if (x === w) { yield Array.from(path); return; }
      const prev = x === 0 ? null : path[x - 1];
      const lo = prev === null ? 0 : Math.max(0, prev - 1);
      const hi = prev === null ? h - 1 : Math.min(h - 1, prev + 1);
      for (let y = lo; y <= hi; y++) { path[x] = y; yield* rec(x + 1); }
    }
    yield* rec(0);
  }
}

export function isPinOrigin(inst, o) { return inst.kind[o] === PIN; }

// All seam descriptors for one axis, excluding seams that delete a pin.
export function listSeams(inst, state, axis, opts = {}) {
  const energy = opts.energy ?? energyState(inst, state);
  const forbid = opts.forbidOrig ?? null; // Set<originalIndex>
  const result = [];
  const length = axis === 'x' ? state.h : state.w;
  for (const path of seamPaths(state.w, state.h, axis)) {
    const removed = removedOrigins(state, axis, path);
    let legal = true;
    let inkAdd = 0;
    for (const o of removed) {
      if (inst.kind[o] === PIN) { legal = false; break; }
      if (forbid && forbid.has(o)) { legal = false; break; }
      if (inst.kind[o] === INK) inkAdd++;
    }
    if (!legal) continue;
    result.push({ axis, path, removed, inkAdd, cost: pathCost(energy, state, axis, path) });
  }
  return result;
}

// Budget-aware seam enumeration. Yields only pin-free seams whose total ink
// count is at most `inkBudget` (Infinity = no ink bound). A suffix minimum-ink
// DP prunes partial paths that cannot meet the budget; this is what makes the
// exact search fast once an incumbent with a small ink count exists.
export function* budgetedSeams(inst, state, axis, inkBudget, energy) {
  const { w, h, orig } = state;
  const INF = 1e9;
  if (axis === 'x') {
    const tail = new Int32Array(h * w);
    for (let x = 0; x < w; x++) {
      const o = orig[(h - 1) * w + x];
      tail[(h - 1) * w + x] = inst.kind[o] === PIN ? INF : inst.kind[o] === INK ? 1 : 0;
    }
    for (let y = h - 2; y >= 0; y--) {
      for (let x = 0; x < w; x++) {
        const o = orig[y * w + x];
        if (inst.kind[o] === PIN) { tail[y * w + x] = INF; continue; }
        let best = INF;
        for (const px of [x - 1, x, x + 1]) if (px >= 0 && px < w && tail[(y + 1) * w + px] < best) best = tail[(y + 1) * w + px];
        tail[y * w + x] = (inst.kind[o] === INK ? 1 : 0) + (best === INF ? INF : best);
      }
    }
    const path = new Array(h);
    function* gen(y, inkSoFar) {
      const prev = y === 0 ? null : path[y - 1];
      const lo = prev === null ? 0 : Math.max(0, prev - 1);
      const hi = prev === null ? w - 1 : Math.min(w - 1, prev + 1);
      for (let x = lo; x <= hi; x++) {
        const o = orig[y * w + x];
        if (inst.kind[o] === PIN) continue;
        if (inkSoFar + tail[y * w + x] > inkBudget) continue;
        path[y] = x;
        const add = inst.kind[o] === INK ? 1 : 0;
        if (y === h - 1) {
          const inkAdd = inkSoFar + add;
          if (inkAdd <= inkBudget) {
            const removed = removedOrigins(state, 'x', path);
            let cost = 0;
            for (let yy = 0; yy < h; yy++) cost += energy[yy * w + path[yy]];
            yield { axis: 'x', path: path.slice(), removed, inkAdd, cost };
          }
        } else {
          yield* gen(y + 1, inkSoFar + add);
        }
      }
    }
    yield* gen(0, 0);
    return;
  }
  // Horizontal: seam runs along columns x; position is row y.
  const tail = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = orig[y * w + (w - 1)];
    tail[(w - 1) * h + y] = inst.kind[o] === PIN ? INF : inst.kind[o] === INK ? 1 : 0;
  }
  for (let x = w - 2; x >= 0; x--) {
    for (let y = 0; y < h; y++) {
      const o = orig[y * w + x];
      if (inst.kind[o] === PIN) { tail[x * h + y] = INF; continue; }
      let best = INF;
      for (const py of [y - 1, y, y + 1]) if (py >= 0 && py < h && tail[(x + 1) * h + py] < best) best = tail[(x + 1) * h + py];
      tail[x * h + y] = (inst.kind[o] === INK ? 1 : 0) + (best === INF ? INF : best);
    }
  }
  const path = new Array(w);
  function* gen(x, inkSoFar) {
    const prev = x === 0 ? null : path[x - 1];
    const lo = prev === null ? 0 : Math.max(0, prev - 1);
    const hi = prev === null ? h - 1 : Math.min(h - 1, prev + 1);
    for (let y = lo; y <= hi; y++) {
      const o = orig[y * w + x];
      if (inst.kind[o] === PIN) continue;
      if (inkSoFar + tail[x * h + y] > inkBudget) continue;
      path[x] = y;
      const add = inst.kind[o] === INK ? 1 : 0;
      if (x === w - 1) {
        const inkAdd = inkSoFar + add;
        if (inkAdd <= inkBudget) {
          const removed = removedOrigins(state, 'y', path);
          let cost = 0;
          for (let xx = 0; xx < w; xx++) cost += energy[path[xx] * w + xx];
          yield { axis: 'y', path: path.slice(), removed, inkAdd, cost };
        }
      } else {
        yield* gen(x + 1, inkSoFar + add);
      }
    }
  }
  yield* gen(0, 0);
}

// Cheapest legal seam via dynamic programming (same tie convention as
// domain/route.js + domain/seam.js: earliest predecessor / smallest end).
export function minSeam(inst, state, axis) {
  const energy = energyState(inst, state);
  const { w, h } = state;
  if (axis === 'x') {
    // Seam runs along rows y; position is column x. parent[y*w+x] = prev x.
    const dp = new Float64Array(w);
    const parent = new Int32Array(h * w).fill(-1);
    for (let x = 0; x < w; x++) dp[x] = inst.kind[state.orig[x]] === PIN ? Infinity : energy[x];
    for (let y = 1; y < h; y++) {
      const next = new Float64Array(w).fill(Infinity);
      for (let x = 0; x < w; x++) {
        const at = y * w + x;
        if (inst.kind[state.orig[at]] === PIN) continue;
        let from = -1, best = Infinity;
        for (const px of [x - 1, x, x + 1]) {
          if (px < 0 || px >= w) continue;
          if (dp[px] < best) { best = dp[px]; from = px; }
        }
        if (from < 0 || !Number.isFinite(best)) continue;
        next[x] = best + energy[at];
        parent[at] = from;
      }
      dp.set(next);
    }
    let end = -1, best = Infinity;
    for (let x = 0; x < w; x++) if (dp[x] < best) { best = dp[x]; end = x; }
    if (end < 0 || !Number.isFinite(best)) return null;
    const path = new Array(h);
    let cur = end;
    for (let y = h - 1; y >= 0; y--) { path[y] = cur; cur = parent[y * w + cur]; }
    return { cost: best, path };
  }
  // Horizontal seam runs along columns x; position is row y. parent[x*h+y]=prev y.
  const dp = new Float64Array(h);
  const parent = new Int32Array(w * h).fill(-1);
  for (let y = 0; y < h; y++) dp[y] = inst.kind[state.orig[y * w]] === PIN ? Infinity : energy[y * w];
  for (let x = 1; x < w; x++) {
    const next = new Float64Array(h).fill(Infinity);
    for (let y = 0; y < h; y++) {
      const at = y * w + x;
      if (inst.kind[state.orig[at]] === PIN) continue;
      let from = -1, best = Infinity;
      for (const py of [y - 1, y, y + 1]) {
        if (py < 0 || py >= h) continue;
        if (dp[py] < best) { best = dp[py]; from = py; }
      }
      if (from < 0 || !Number.isFinite(best)) continue;
      next[y] = best + energy[at];
      parent[x * h + y] = from;
    }
    dp.set(next);
  }
  let end = -1, best = Infinity;
  for (let y = 0; y < h; y++) if (dp[y] < best) { best = dp[y]; end = y; }
  if (end < 0 || !Number.isFinite(best)) return null;
  const path = new Array(w);
  let cur = end;
  for (let x = w - 1; x >= 0; x--) { path[x] = cur; cur = parent[x * h + cur]; }
  return { cost: best, path };
}

// Number of unrestricted through seams (upper bound for legal ones), capped.
export function countSeams(state, axis) {
  const { w, h } = state;
  const cap = 1e12;
  if (axis === 'x') {
    let dp = new Float64Array(w).fill(1);
    for (let y = 1; y < h; y++) {
      const next = new Float64Array(w);
      for (let x = 0; x < w; x++) {
        let v = 0;
        if (x > 0) v += dp[x - 1];
        v += dp[x];
        if (x + 1 < w) v += dp[x + 1];
        next[x] = Math.min(cap, v);
      }
      dp = next;
    }
    return dp.reduce((a, b) => Math.min(cap, a + b), 0);
  }
  let dp = new Float64Array(h).fill(1);
  for (let x = 1; x < w; x++) {
    const next = new Float64Array(h);
    for (let y = 0; y < h; y++) {
      let v = 0;
      if (y > 0) v += dp[y - 1];
      v += dp[y];
      if (y + 1 < h) v += dp[y + 1];
      next[y] = Math.min(cap, v);
    }
    dp = next;
  }
  return dp.reduce((a, b) => Math.min(cap, a + b), 0);
}

// Lexicographically cheapest legal seam: minimize (ink cells removed, then
// summed image energy). Pair-DP with deterministic earliest tie breaks.
export function lexMinSeam(inst, state, axis) {
  const energy = energyState(inst, state);
  const { w, h, orig } = state;
  const nodePair = (pos) => {
    const o = orig[pos];
    return [inst.kind[o] === INK ? 1 : 0, energy[pos]];
  };
  const addPair = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const better = (cand, best) =>
    cand[0] < best[0] || (cand[0] === best[0] && cand[1] < best[1] - 1e-9);

  if (axis === 'x') {
    const dp = new Array(w);
    const parent = new Int32Array(h * w).fill(-1);
    for (let x = 0; x < w; x++) {
      const pos = x;
      dp[x] = inst.kind[orig[pos]] === PIN ? [Infinity, Infinity] : nodePair(pos);
    }
    for (let y = 1; y < h; y++) {
      const next = new Array(w).fill(null);
      for (let x = 0; x < w; x++) {
        const at = y * w + x;
        if (inst.kind[orig[at]] === PIN) continue;
        const np = nodePair(at);
        let bestFrom = -1, bestPair = null;
        for (const px of [x - 1, x, x + 1]) {
          if (px < 0 || px >= w || !dp[px] || !Number.isFinite(dp[px][0])) continue;
          const cand = addPair(dp[px], np);
          if (bestPair === null || better(cand, bestPair)) { bestPair = cand; bestFrom = px; }
        }
        if (bestFrom >= 0) { next[x] = bestPair; parent[at] = bestFrom; }
      }
      dp.length = 0; dp.push(...next);
    }
    let end = -1, bestPair = null;
    for (let x = 0; x < w; x++) {
      if (!dp[x] || !Number.isFinite(dp[x][0])) continue;
      if (bestPair === null || better(dp[x], bestPair)) { bestPair = dp[x]; end = x; }
    }
    if (end < 0) return null;
    const path = new Array(h);
    let cur = end;
    for (let y = h - 1; y >= 0; y--) { path[y] = cur; cur = parent[y * w + cur]; }
    return { path, ink: bestPair[0], cost: bestPair[1] };
  }
  const dp = new Array(h);
  const parent = new Int32Array(w * h).fill(-1);
  for (let y = 0; y < h; y++) {
    const pos = y * w;
    dp[y] = inst.kind[orig[pos]] === PIN ? [Infinity, Infinity] : nodePair(pos);
  }
  for (let x = 1; x < w; x++) {
    const next = new Array(h).fill(null);
    for (let y = 0; y < h; y++) {
      const at = y * w + x;
      if (inst.kind[orig[at]] === PIN) continue;
      const np = nodePair(at);
      let bestFrom = -1, bestPair = null;
      for (const py of [y - 1, y, y + 1]) {
        if (py < 0 || py >= h || !dp[py] || !Number.isFinite(dp[py][0])) continue;
        const cand = addPair(dp[py], np);
        if (bestPair === null || better(cand, bestPair)) { bestPair = cand; bestFrom = py; }
      }
      if (bestFrom >= 0) { next[y] = bestPair; parent[x * h + y] = bestFrom; }
    }
    dp.length = 0; dp.push(...next);
  }
  let end = -1, bestPair = null;
  for (let y = 0; y < h; y++) {
    if (!dp[y] || !Number.isFinite(dp[y][0])) continue;
    if (bestPair === null || better(dp[y], bestPair)) { bestPair = dp[y]; end = y; }
  }
  if (end < 0) return null;
  const path = new Array(w);
  let cur = end;
  for (let x = w - 1; x >= 0; x--) { path[x] = cur; cur = parent[x * h + cur]; }
  return { path, ink: bestPair[0], cost: bestPair[1] };
}

// Apply one cut and compact the grid (provenance indices travel with cells).
export function applyCut(state, axis, path) {
  const { w, h, orig } = state;
  if (axis === 'x') {
    const nw = w - 1;
    const out = new Int32Array(nw * h);
    for (let y = 0; y < h; y++) {
      const p = path[y];
      for (let x = 0; x < w; x++) {
        if (x === p) continue;
        const nx = x - (x > p ? 1 : 0);
        out[y * nw + nx] = orig[y * w + x];
      }
    }
    return { w: nw, h, orig: out };
  }
  const nh = h - 1;
  const out = new Int32Array(w * nh);
  for (let x = 0; x < w; x++) {
    const p = path[x];
    for (let y = 0; y < h; y++) {
      if (y === p) continue;
      const ny = y - (y > p ? 1 : 0);
      out[ny * w + x] = orig[y * w + x];
    }
  }
  return { w, h: nh, orig: out };
}

export function stateKey(state) {
  return `${state.w}x${state.h}:${state.orig.join(',')}`;
}

// Number of surviving ink cells per original character in the state.
export function survivingCharCounts(state, analysis) {
  const counts = new Int32Array(analysis.chars.length);
  for (let i = 0; i < state.orig.length; i++) {
    const o = state.orig[i];
    const c = analysis.charOf[o];
    if (c >= 0) counts[c]++;
  }
  return counts;
}
