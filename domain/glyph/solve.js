// Planner for the glyph shrink-crop.
//
// Objective hierarchy (lexicographic over all final-valid cut sequences):
//   1. minimize total deleted 墨 cells (先少删墨);
//   2. minimize sum of per-cut current-image seam costs (再最小化逐刀当时图像代价).
//
// Two engines:
//   - planBySchedules: exhausts every interleaving of vertical/horizontal cut
//     axes; for each schedule picks the lexicographically cheapest legal seam
//     by pair-DP (ink count, image energy). Fast at any grid size and gives a
//     deterministic feasible incumbent.
//   - exactSearch: streaming depth-first enumeration of every legal through
//     seam for every axis interleaving, seeded with the incumbent and pruned by
//     incumbent bounds + state dominance memo + last-ink-cell safety. It is
//     exact whenever it finishes within the node/time budget (the instances in
//     the self-check are small enough for a brute-force oracle).
// Final feasibility is decided solely by verifyFinal (只验最终字腔和连通).
import { analyze } from './analyze.js';
import { verifyFinal, verifyState } from './verify.js';
import {
  initialState, applyCut, budgetedSeams, energyState, stateKey,
  survivingCharCounts, removedOrigins, lexMinSeam,
} from './cuts.js';
import { INK } from './model.js';

const LEX = (a, b) => a[0] - b[0] || a[1] - b[1];

function copyMoves(moves) {
  return moves.map(m => ({ axis: m.axis, path: m.path.slice(), cost: m.cost, ink: m.ink, removed: m.removed.slice() }));
}

function killsLastChar(counts, charDec) {
  for (const [c, d] of charDec) if ((counts[c] ?? 0) - d <= 0) return true;
  return false;
}

// Character-id decrement map for a seam's removed ink cells.
function seamCharDec(inst, analysis, seam) {
  const charDec = new Map();
  for (const o of seam.removed) {
    if (inst.kind[o] !== INK) continue;
    const c = analysis.charOf[o];
    charDec.set(c, (charDec.get(c) ?? 0) + 1);
  }
  return charDec;
}

// Every axis word with exactly nV vertical ('x') and nH horizontal ('y') cuts.
function axisSchedules(nV, nH) {
  const out = [];
  const word = [];
  const rec = (v, h) => {
    if (v === 0 && h === 0) { out.push(word.slice()); return; }
    if (v > 0) { word.push('x'); rec(v - 1, h); word.pop(); }
    if (h > 0) { word.push('y'); rec(v, h - 1); word.pop(); }
  };
  rec(nV, nH);
  return out;
}

// Fast deterministic planner: all axis interleavings × lex-DP seam per cut.
export function planBySchedules(inst, analysis, start, target) {
  const nV = start.w - target.width;
  const nH = start.h - target.height;
  let winner = null;
  for (const schedule of axisSchedules(nV, nH)) {
    let state = start;
    const moves = [];
    let ink = 0, cost = 0;
    let feasible = true;
    for (const axis of schedule) {
      const seam = lexMinSeam(inst, state, axis);
      if (!seam) { feasible = false; break; }
      const removed = removedOrigins(state, axis, seam.path);
      moves.push({ axis, path: seam.path, cost: seam.cost, ink: seam.ink, removed });
      state = applyCut(state, axis, seam.path);
      ink += seam.ink;
      cost += seam.cost;
    }
    if (!feasible) continue;
    const verification = verifyState(inst, analysis, state, target);
    if (verification.ok) {
      const objective = [ink, cost];
      if (!winner || LEX(objective, winner.objective) < 0) {
        winner = { objective, moves: copyMoves(moves), verification, state, schedule };
      }
    }
  }
  return winner;
}

// Streaming exact DFS. `incumbent` may seed the best feasible objective.
export function exactSearch(inst, analysis, start, target, incumbent, opts = {}) {
  const nodeLimit = opts.nodeLimit ?? 500_000;
  const pathBudget = opts.pathBudget ?? 4_000_000;
  const timeLimitMs = opts.timeLimitMs ?? 20_000;
  const started = Date.now();
  const memo = new Map();
  const best = incumbent
    ? { objective: incumbent.objective.slice(), moves: copyMoves(incumbent.moves), verification: incumbent.verification }
    : { objective: null, moves: null, verification: null };
  const stats = { nodes: 0, pathVisits: 0, leaves: 0, prunedMemo: 0, prunedBound: 0, stopped: false, reason: null };
  const moves = [];
  const budgetHit = () => {
    if (stats.stopped) return true;
    if (stats.nodes > nodeLimit) { stats.stopped = true; stats.reason = 'node-limit'; return true; }
    if (stats.pathVisits > pathBudget) { stats.stopped = true; stats.reason = 'path-budget'; return true; }
    if ((stats.nodes & 4095) === 0 && Date.now() - started > timeLimitMs) { stats.stopped = true; stats.reason = 'time-limit'; return true; }
    return false;
  };

  function dfs(state, inkAcc, costAcc) {
    if (budgetHit()) return;
    stats.nodes++;
    const { w, h } = state;
    if (w === target.width && h === target.height) {
      stats.leaves++;
      const verification = verifyState(inst, analysis, state, target);
      if (verification.ok) {
        const objective = [inkAcc, costAcc];
        if (!best.objective || LEX(objective, best.objective) < 0) {
          best.objective = objective;
          best.moves = copyMoves(moves);
          best.verification = verification;
        }
      }
      return;
    }

    if (best.objective) {
      if (inkAcc > best.objective[0] || (inkAcc === best.objective[0] && costAcc >= best.objective[1])) {
        stats.prunedBound++;
        return;
      }
    }
    const key = stateKey(state);
    const prev = memo.get(key);
    if (prev && (inkAcc > prev[0] || (inkAcc === prev[0] && costAcc >= prev[1]))) {
      stats.prunedMemo++;
      return;
    }
    // Bound memo memory on large instances; dominance pruning stays correct
    // for every state already recorded.
    if (memo.size < 200_000) memo.set(key, [inkAcc, costAcc]);

    const energy = energyState(inst, state);
    const counts = survivingCharCounts(state, analysis);
    const axes = [];
    if (w > target.width) axes.push('x');
    if (h > target.height) axes.push('y');
    // Only seams that cannot exceed the incumbent's ink total need enumerating.
    const inkBudget = best.objective ? Math.max(0, best.objective[0] - inkAcc) : Infinity;

    for (const axis of axes) {
      for (const seam of budgetedSeams(inst, state, axis, inkBudget, energy)) {
        stats.pathVisits++;
        if (budgetHit()) return;
        if (killsLastChar(counts, seamCharDec(inst, analysis, seam))) continue;
        const nInk = inkAcc + seam.inkAdd;
        const nCost = costAcc + seam.cost;
        if (best.objective) {
          if (nInk > best.objective[0]) continue;
          if (nInk === best.objective[0] && nCost >= best.objective[1]) continue;
        }
        const next = applyCut(state, axis, seam.path);
        moves.push({ axis, path: seam.path, cost: seam.cost, ink: seam.inkAdd, removed: seam.removed });
        dfs(next, nInk, nCost);
        moves.pop();
        if (stats.stopped) return;
      }
    }
  }

  dfs(start, 0, 0);
  stats.exhausted = !stats.stopped;
  return { best, stats };
}

function assemble(inst, analysis, start, target, chosen, mode, stats) {
  let state = start;
  const cuts = [];
  let inkDeleted = 0, costSum = 0;
  for (let i = 0; i < chosen.moves.length; i++) {
    const m = chosen.moves[i];
    const before = state;
    const expectLen = m.axis === 'x' ? before.h : before.w;
    if (!Array.isArray(m.path) || m.path.length !== expectLen) {
      return { status: 'error', error: `第 ${i + 1} 刀路径长度与当前画幅不符。` };
    }
    state = applyCut(before, m.axis, m.path);
    cuts.push({
      index: i,
      axis: m.axis,
      axisName: m.axis === 'x' ? '竖裁（贯通上下，宽减一）' : '横裁（贯通左右，高减一）',
      path: m.path,
      removedOrigins: m.removed,
      removedOriginalXY: m.removed.map(o => [o % inst.width, (o / inst.width) | 0]),
      inkDeleted: m.ink,
      imageCost: m.cost,
    });
    inkDeleted += m.ink;
    costSum += m.cost;
  }
  const verification = verifyFinal(inst, analysis, state, target);
  return {
    status: verification.ok ? 'ok' : 'infeasible',
    mode,
    stats,
    inst,
    analysis,
    target,
    state,
    cuts,
    objective: { inkDeleted, costSum, cutCount: cuts.length },
    verification,
  };
}

// Main entry. Returns a structured result; rejected instances carry the three
// 退单 reasons instead of a crop plan.
export function solve(inst, opts = {}) {
  const analysis = analyze(inst);
  if (analysis.rejections.length > 0) {
    return { status: 'rejected', reasons: analysis.rejections, analysis, inst };
  }
  const target = { width: inst.target.width, height: inst.target.height };
  const start = initialState(inst);

  if (target.width === inst.width && target.height === inst.height) {
    const verification = verifyFinal(inst, analysis, start, target);
    return assemble(inst, analysis, start, target, { moves: [] }, 'unchanged', {});
  }

  // Deterministic feasible incumbent from exhaustive axis schedules.
  const incumbent = opts.useSchedule !== false ? planBySchedules(inst, analysis, start, target) : null;

  if (opts.search === 'schedule') {
    if (!incumbent) return { status: 'infeasible', analysis, target, message: '交错裁序 DP 规划未找到可行方案。' };
    return assemble(inst, analysis, start, target, incumbent, 'schedule-dp', { schedules: axisSchedules(start.w - target.width, start.h - target.height).length });
  }

  const exact = exactSearch(inst, analysis, start, target, incumbent, opts);
  if (exact.best?.moves) {
    const mode = exact.stats.exhausted ? 'exact' : 'exact-limited';
    return assemble(inst, analysis, start, target, exact.best, mode, exact.stats);
  }
  if (incumbent) return assemble(inst, analysis, start, target, incumbent, 'schedule-dp', exact.stats);
  return {
    status: 'infeasible',
    analysis,
    target,
    stats: exact.stats,
    message: '在所有合法交错裁序中都找不到满足最终字腔与连通约束的方案。',
  };
}

export { verifyFinal, analyze };
