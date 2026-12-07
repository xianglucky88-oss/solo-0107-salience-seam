// Independent delivery verifier. Rebuilds the finished poster from the work
// order + delivered choices and checks every clause of the work order directly
// from pixels / coordinates. Also re-solves to confirm the delivered objective
// is the global optimum. Used by `tools/expand-poster.js verify` and the test
// suite; a failing check means the 交件 must be withdrawn.
import {normalizeWorkOrder, phaseFor} from './workorder.js';
import {buildOutput, solveNormalized, finishedColumn} from './solver.js';
import {premulAbsDiff} from './color.js';

function approx(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps;
}

/**
 * @param {object} rawOrNormalizedWo  raw work order (with image attached via options)
 *        or a normalized wo
 * @param {object} solution            serialized/object solution with choices/mapping/objective
 * @param {object|null} outputImage   decoded delivered PNG {width,height,data}
 * @param {object} [options]         passed to normalizeWorkOrder when raw
 */
export function verifySolution(rawOrNormalizedWo, solution, outputImage = null, options = {}) {
  // A normalized WO carries the decoded poster raster; a raw work-order JSON
  // only has the format tag (and possibly a poster path), so normalize it.
  const wo = rawOrNormalizedWo?.image?.data && rawOrNormalizedWo.format === 'periodic-expansion-workorder/1'
    ? rawOrNormalizedWo
    : normalizeWorkOrder(rawOrNormalizedWo, options);
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({name, ok: Boolean(ok), detail});

  const W = wo.width, H = wo.height, P = wo.period, K = wo.sites;
  const outW = W + K * P;
  const choices = solution.choices;

  add('choices-shape', Array.isArray(choices) && choices.length === H &&
    choices.every((row) => Array.isArray(row) && row.length === K && row.every(Number.isInteger)),
    `rows=${choices?.length}, K=${K}`);
  if (!checks.at(-1).ok) {
    return {ok: false, checks, objective: solution.objective, optimalObjective: null};
  }

  // Rebuild expected output from choices.
  const pseudoChosen = choices.map((starts) => ({starts, cost: 0}));
  let built;
  try {
    built = buildOutput(wo, pseudoChosen);
    add('rebuild', built.image.width === outW && built.image.height === H, `rebuilt=${built.image.width}×${built.image.height}`);
  } catch (e) {
    add('rebuild', false, e.message);
    return {ok: false, checks, objective: solution.objective, optimalObjective: null};
  }

  // Compare against the delivered PNG if supplied.
  if (outputImage) {
    const dimsOk = outputImage.width === outW && outputImage.height === H;
    add('png-dimensions', dimsOk, `png=${outputImage.width}×${outputImage.height}, expected=${outW}×${H}`);
    let pixelMismatches = 0;
    if (dimsOk) {
      const n = outW * H * 4;
      for (let i = 0; i < n; i++) if (outputImage.data[i] !== built.image.data[i]) pixelMismatches++;
    }
    add('png-pixels-match-rebuild', pixelMismatches === 0, `channel mismatches=${pixelMismatches}`);
  }

  // Mapping consistency with the serialized solution.
  const mapOk = solution.mapping &&
    solution.mapping.originIds?.length === outW * H &&
    solution.mapping.kinds?.length === outW * H &&
    solution.mapping.originIds.every((id, i) => id === built.originIds[i]) &&
    solution.mapping.kinds.every((k, i) => k === built.kinds[i]);
  add('mapping-consistent', mapOk, 'solution.mapping matches rebuilt provenance');

  // 1) Every original cell retained exactly once, order unchanged per row.
  let orderOk = true;
  const detailOrder = [];
  for (let y = 0; y < H; y++) {
    const originalSlots = [];
    for (let c = 0; c < outW; c++) {
      const flat = y * outW + c;
      if (built.kinds[flat] === 0) originalSlots.push(built.originIds[flat] - y * W);
    }
    for (let x = 0; x < W; x++) {
      if (originalSlots[x] !== x) { orderOk = false; detailOrder.push(`row${y}: slot${x}=${originalSlots[x]}`); break; }
    }
    // Exactly W original slots per row.
    if (originalSlots.length !== W) { orderOk = false; detailOrder.push(`row${y}: original slots ${originalSlots.length}!=${W}`); }
  }
  add('originals-once-in-order', orderOk, detailOrder.slice(0, 5).join('; '));

  // 2) Each original id maps to exactly one finished cell; copy fidelity.
  let fidelityOk = true;
  const fidelityDetail = [];
  for (let y = 0; y < H; y++) {
    for (let c = 0; c < outW; c++) {
      const flat = y * outW + c;
      const id = built.originIds[flat];
      const sy = Math.floor(id / W), sx = id % W;
      const di = flat * 4;
      const si = (sy * W + sx) * 4;
      for (let ch = 0; ch < 4; ch++) {
        if (built.image.data[di + ch] !== wo.image.data[si + ch]) { fidelityOk = false; break; }
      }
      if (built.kinds[flat] === 1) {
        // Copy must sit immediately after its source segment block; provenance id
        // must point inside the corresponding source segment.
        const site = built.copySite[flat];
        const s = choices[y][site];
        if (sx < s || sx >= s + P || sy !== y) {
          fidelityOk = false;
          fidelityDetail.push(`copy@(${c},${y}) id=${id} outside site${site} segment [${s},${s + P - 1}]`);
        }
      }
    }
  }
  add('copy-fidelity-and-identity', fidelityOk, fidelityDetail.slice(0, 5).join('; '));

  // 3) Row-state hard constraints: domains / forbidden / right shading / color gate.
  let hardOk = true;
  const hardDetail = [];
  for (let y = 0; y < H; y++) {
    const starts = choices[y];
    if (starts.some((s, k) => k > 0 && starts[k] < starts[k - 1] + P)) {
      hardOk = false; hardDetail.push(`row${y} segments overlap or unordered: ${starts.join(',')}`);
    }
    for (const s of starts) {
      if (s < 0 || s + P > W - 1) { hardOk = false; hardDetail.push(`row${y} start ${s} out of range/right-tail`); continue; }
      const inDomain = wo.copyableDomains[y].some(([a, b]) => s >= a && s + P - 1 <= b);
      if (!inDomain) { hardOk = false; hardDetail.push(`row${y} s=${s} outside copyable domains`); }
      for (let x = s; x < s + P; x++) {
        if (wo.forbiddenMask[y * W + x]) { hardOk = false; hardDetail.push(`row${y} s=${s} hits forbidden cell x=${x}`); break; }
      }
      let shadingRight = false;
      for (let x = s + P; x < W; x++) if (wo.shadingMask[y * W + x]) { shadingRight = true; break; }
      if (!shadingRight) { hardOk = false; hardDetail.push(`row${y} s=${s} no shading to the right`); }
    }
  }
  add('source-segment-hard-constraints', hardOk, hardDetail.slice(0, 8).join('; '));

  // 4) Adjacent-row coupling.
  let adjOk = true;
  const adjDetail = [];
  for (let y = 1; y < H; y++) {
    for (let k = 0; k < K; k++) {
      if (Math.abs(choices[y][k] - choices[y - 1][k]) > 1) {
        adjOk = false; adjDetail.push(`y=${y} k=${k}: ${choices[y - 1][k]}->${choices[y][k]}`);
      }
    }
  }
  add('adjacent-row-first-column-delta<=1', adjOk, adjDetail.slice(0, 8).join('; '));

  // 5) Seam phases + gates computed directly from the FINISHED output pixels.
  let seamOk = true;
  let recomputedObjective = 0;
  const seamDetail = [];
  let seamCount = 0;
  for (let y = 0; y < H; y++) {
    choices[y].forEach((s, k) => {
      const rightColA = s + (k + 1) * P;
      const rightColB = s + (k + 2) * P;
      const phiA = phaseFor(wo, rightColA);
      const phiB = phaseFor(wo, rightColB);
      // Directly from delivered/rebuilt finished image across each new edge.
      const dAout = premulAbsDiff(built.image, rightColA - 1, y, rightColA, y);
      const dBout = premulAbsDiff(built.image, rightColB - 1, y, rightColB, y);
      const tA = wo.phaseTargets[phiA];
      const tB = wo.phaseTargets[phiB];
      const devA = dAout.map((v, c) => Math.abs(v - tA[c]));
      const devB = dBout.map((v, c) => Math.abs(v - tB[c]));
      for (let c = 0; c < 4; c++) {
        if (devA[c] > wo.tolerance[c] + 1e-6 || devB[c] > wo.tolerance[c] + 1e-6) {
          seamOk = false;
          seamDetail.push(`y${y}k${k} seam${c === 0 ? 'A' : 'B'} ch${c} dev=${Math.max(devA[c], devB[c]).toFixed(3)} tol=${wo.tolerance[c]}`);
        }
      }
      const cost = devA.reduce((a, b) => a + b, 0) + devB.reduce((a, b) => a + b, 0);
      recomputedObjective += cost;
      seamCount += 2;
      // Phase consistency: both right-cell residues must equal s's phase.
      if (phiA !== phaseFor(wo, s) || phiB !== phaseFor(wo, s)) {
        seamOk = false; seamDetail.push(`y${y}k${k} phase mismatch ${phiA}/${phiB} vs ${phaseFor(wo, s)}`);
      }
    });
  }
  add('seam-phase-and-tolerance', seamOk, seamDetail.slice(0, 8).join('; '));
  add('objective-recomputed', approx(recomputedObjective, solution.objective ?? NaN, 1e-5),
    `recomputed=${recomputedObjective.toFixed(6)} delivered=${solution.objective}`);
  add('seam-count', seamCount === 2 * K * H, `seams=${seamCount} expected=${2 * K * H}`);

  // 6) Overprint bindings.
  let opOk = true;
  const opDetail = [];
  const deliveredOps = solution.overprint ?? [];
  for (const p of wo.overprint) {
    const binding = deliveredOps.find((b) => b.id === p.id);
    if (!binding) { opOk = false; opDetail.push(`${p.id}: missing binding`); continue; }
    if (p.isNew) {
      const id = binding.originalId;
      if (id == null || built.kinds[binding.finished[1] * outW + binding.finished[0]] !== 0) {
        opOk = false; opDetail.push(`${p.id}: new point not bound to a retained original cell`); continue;
      }
      const mapped = built.originalToOutput[id];
      const col = mapped % outW;
      if (col !== binding.finished[0] || binding.finished[1] !== Math.floor(mapped / outW)) {
        opOk = false; opDetail.push(`${p.id}: binding coordinate disagrees with provenance`);
      }
      if (col < p.lo || col > p.hi || (p.locked != null && col !== p.locked)) {
        opOk = false; opDetail.push(`${p.id}: bound col ${col} outside ${p.range ?? [p.lo, p.hi]}`);
      }
    } else {
      const q = finishedColumn(choices[p.y], P, p.x);
      const expectOk = p.locked != null ? q === p.locked : q >= p.lo && q <= p.hi;
      if (!expectOk) { opOk = false; opDetail.push(`${p.id}: recomputed col ${q} violates range`); }
      if (!binding.satisfies || binding.finished?.[0] !== q || binding.finished?.[1] !== p.y) {
        opOk = false; opDetail.push(`${p.id}: delivered binding ${JSON.stringify(binding.finished)} != recomputed [${q},${p.y}]`);
      }
      // The bound original identity must land on that finished column.
      const mappedFlat = built.originalToOutput[p.originalId];
      if (mappedFlat !== p.y * outW + q) {
        opOk = false; opDetail.push(`${p.id}: original identity ${p.originalId} does not land at col ${q}`);
      }
    }
  }
  add('overprint-bindings', opOk, opDetail.slice(0, 8).join('; '));

  // 7) Seal region preserved pixel-for-pixel at mapped positions (if declared).
  if (wo.seal) {
    let sealOk = true;
    const seal = wo.seal;
    const cells = seal.cells ?? null;
    const rect = seal.x != null ? [seal.x, seal.y, seal.w, seal.h] : null;
    const checkCell = (x, y) => {
      const id = y * W + x;
      const flat = built.originalToOutput[id];
      if (flat < 0) { sealOk = false; return; }
      const di = flat * 4, si = (y * W + x) * 4;
      for (let ch = 0; ch < 4; ch++) if (built.image.data[di + ch] !== wo.image.data[si + ch]) sealOk = false;
    };
    if (cells) for (const [x, y] of cells) checkCell(x, y);
    else if (rect) for (let y = rect[1]; y < rect[1] + rect[3]; y++) for (let x = rect[0]; x < rect[0] + rect[2]; x++) checkCell(x, y);
    add('seal-preserved', sealOk, '章印区域原格全部保留且像素不变');
  }

  // 8) Global optimality by re-solving the same DP.
  let optimalObjective = null;
  try {
    const resign = solveNormalized(wo);
    if (resign.feasible) {
      optimalObjective = resign.objective;
      add('optimal-objective', approx(resign.objective, solution.objective ?? NaN, 1e-5),
        `optimal=${resign.objective.toFixed(6)} delivered=${solution.objective}`);
      // Delivered choice must itself be optimal (objective equality already implies
      // the cost of the delivered tuple sequence; DP cost is additive).
    } else {
      add('optimal-objective', false, `re-solve reports infeasible: ${resign.reasons.join(' | ')}`);
    }
  } catch (e) {
    add('optimal-objective', false, `re-solve error: ${e.message}`);
  }

  const ok = checks.every((c) => c.ok);
  return {ok, checks, objective: recomputedObjective, optimalObjective, seamCount};
}

/**
 * Brute-force oracle for TINY instances: enumerate every legal row state and
 * every row sequence (DFS), computing seam cost directly. Used by tests to
 * prove the DP returns the global optimum independent of the DP implementation.
 */
export function bruteForceOptimum(wo) {
  const W = wo.width, H = wo.height, P = wo.period, K = wo.sites;
  const rowOptions = [];
  for (let y = 0; y < H; y++) {
    const startsList = [];
    const single = [];
    for (let s = 0; s + P <= W - 1; s++) {
      const inDomain = wo.copyableDomains[y].some(([a, b]) => s >= a && s + P - 1 <= b);
      if (!inDomain) continue;
      if (Array.from({length: P}, (_, j) => wo.forbiddenMask[y * W + s + j]).some(Boolean)) continue;
      if (!Array.from({length: W - (s + P)}, (_, i) => wo.shadingMask[y * W + s + P + i]).some(Boolean)) continue;
      const m = (() => {
        const dA = premulAbsDiff(wo.image, s + P - 1, y, s, y);
        const dB = premulAbsDiff(wo.image, s + P - 1, y, s + P, y);
        const phi = phaseFor(wo, s + P);
        const t = wo.phaseTargets[phi];
        const gate = [dA, dB].every((d) => d.every((v, c) => Math.abs(v - t[c]) <= wo.tolerance[c] + 1e-9));
        if (!gate) return null;
        return dA.reduce((a, v, c) => a + Math.abs(v - t[c]), 0) + dB.reduce((a, v, c) => a + Math.abs(v - t[c]), 0);
      })();
      if (m == null) continue;
      single.push({s, cost: m});
    }
    const tuples = [];
    const rec = (idx, acc) => {
      if (acc.length === K) {
        const starts = acc.map((c) => c.s);
        // overprint unary
        let opOk = true;
        for (const p of wo.overprint) {
          if (p.isNew || p.y !== y) continue;
          const n = starts.filter((s) => s + P <= p.x).length;
          const q = p.x + P * n;
          if (p.locked != null ? q !== p.locked : q < p.lo || q > p.hi) { opOk = false; break; }
        }
        if (opOk) tuples.push({starts, cost: acc.reduce((a, c) => a + c.cost, 0)});
        return;
      }
      for (let i = idx; i < single.length; i++) {
        if (acc.length && single[i].s < acc[acc.length - 1].s + P) continue;
        acc.push(single[i]); rec(i + 1, acc); acc.pop();
      }
    };
    rec(0, []);
    rowOptions.push(tuples);
    if (!tuples.length) return {feasible: false, optimum: null, best: null};
  }
  let best = null;
  const seq = [];
  const dfs = (y, total) => {
    if (y === H) {
      if (best == null || total < best.cost - 1e-9 ||
        (Math.abs(total - best.cost) <= 1e-9 && lexFlat(seq.map((r) => r.starts)) < lexFlat(best.choices))) {
        best = {cost: total, choices: seq.map((r) => r.starts)};
      }
      return;
    }
    for (const st of rowOptions[y]) {
      if (seq.length && !st.starts.every((s, k) => Math.abs(s - seq[seq.length - 1].starts[k]) <= 1)) continue;
      seq.push(st); dfs(y + 1, total + st.cost); seq.pop();
    }
  };
  dfs(0, 0);
  return {feasible: best != null, optimum: best?.cost ?? null, best};
}

function lexFlat(rows) {
  return rows.flat();
}
