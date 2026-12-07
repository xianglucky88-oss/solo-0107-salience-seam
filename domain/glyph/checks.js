// Built-in verification suite for the glyph shrink-crop solver.
// Includes an independent brute-force plan oracle (no pruning/memo) used to
// prove the exact planner reaches the lexicographic optimum on tiny grids.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { makeInstance, renderGridRgba, rasterToGridSpec, gridToAscii } from './model.js';
import { encodePng, decodePng } from './png.js';
import { analyze } from './analyze.js';
import { solve, exactSearch } from './solve.js';
import { initialState, applyCut, seamPaths, removedOrigins, energyState } from './cuts.js';
import { verifyState } from './verify.js';
import { writeArtifacts } from './render.js';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

function run(name, fn) {
  try { fn(); console.log(`  通过 glyph · ${name}`); }
  catch (error) { console.error(`  失败 glyph · ${name}: ${error.message}`); throw error; }
}

// Independent oracle for the zero-ink optimum. Whenever a verified plan that
// deletes no ink exists, the lexicographic optimum has inkDeleted = 0 (the
// absolute lower bound); this oracle exhaustively enumerates every legal
// zero-ink seam sequence (raw seam generator + independent recursion, no
// solver pruning/memo) and returns the minimum summed image cost.
function zeroInkOracle(inst, opts = {}) {
  const nodeCap = opts.nodeCap ?? 1_000_000;
  const pathCap = opts.pathCap ?? 20_000_000;
  const analysis = analyze(inst);
  if (analysis.rejections.length) return { rejected: analysis.rejections };
  const target = inst.target;
  const start = initialState(inst);
  let bestCost = Infinity;
  let nodes = 0, pathVisits = 0, capped = false;
  const moves = [];
  function dfs(state, cost) {
    if (capped) return;
    nodes++;
    if (nodes > nodeCap) { capped = true; return; }
    if (state.w === target.width && state.h === target.height) {
      const v = verifyState(inst, analysis, state, target);
      if (v.ok && cost < bestCost) bestCost = cost;
      return;
    }
    const axes = [];
    if (state.w > target.width) axes.push('x');
    if (state.h > target.height) axes.push('y');
    const E = energyState(inst, state);
    for (const axis of axes) {
      for (const path of seamPaths(state.w, state.h, axis)) {
        pathVisits++;
        if (pathVisits > pathCap) { capped = true; return; }
        const removed = removedOrigins(state, axis, path);
        let zeroInk = true;
        for (const o of removed) {
          if (inst.kind[o] === 2 /* PIN */ || inst.kind[o] === 0 /* INK */) { zeroInk = false; break; }
        }
        if (!zeroInk) continue;
        let costAdd = 0;
        if (axis === 'x') for (let y = 0; y < state.h; y++) costAdd += E[y * state.w + path[y]];
        else for (let x = 0; x < state.w; x++) costAdd += E[path[x] * state.w + x];
        const next = applyCut(state, axis, path);
        moves.push({ axis, path: path.slice() });
        dfs(next, cost + costAdd);
        moves.pop();
        if (capped) return;
      }
    }
  }
  dfs(start, 0);
  return { bestCost: Number.isFinite(bestCost) ? bestCost : null, capped, nodes, pathVisits };
}

const TINY_RING = [
  '.......',
  '.#####.',
  '.#...#.',
  '.#.P.#.',
  '.#####.',
  '.......',
];

function caseRejections() {
  // 1) pin on the outer white (corner).
  const outer = makeInstance({ name: 'outer-pin', target: { width: 3, height: 3 }, grid: ['P...', '....', '....', '....'] });
  const r1 = solve(outer);
  assert.equal(r1.status, 'rejected');
  assert.ok(r1.reasons.some(r => r.code === 'PIN_ON_OUTER_WHITE'));

  // 2) two pins in one cavity.
  const two = makeInstance({ name: 'two-pins', target: { width: 6, height: 5 }, grid: [
    '........',
    '.#####..',
    '.#P.P#..',
    '.#####..',
    '........',
  ] });
  const r2 = solve(two);
  assert.equal(r2.status, 'rejected');
  assert.ok(r2.reasons.some(r => r.code === 'TWO_PINS_IN_ONE_CAVITY'));

  // 3) marked cavity edge-touches two characters: 回-like outer ring +
  //    inner ink square (a separate 4-component) with pins in the ring.
  const hui = makeInstance({ name: 'hui', target: { width: 8, height: 7 }, grid: [
    '..........',
    '.########.',
    '.#......#.',
    '.#.####.#.',
    '.#P#..#.#.',
    '.#.####.#.',
    '.#......#.',
    '.########.',
    '..........',
    '..........',
  ] });
  const a3 = analyze(hui);
  assert.ok(a3.rejections.some(r => r.code === 'MARKED_CAVITY_TOUCHES_MULTIPLE_CHARS'),
    `expected multi-char rejection, got ${JSON.stringify(a3.rejections.map(r => r.code))}`);
  assert.equal(solve(hui).status, 'rejected');
}

function caseRingOptimal() {
  const inst = makeInstance({ name: 'ring', cell: 8, target: { width: 5, height: 4 }, grid: TINY_RING });
  const oracle = zeroInkOracle(inst);
  assert.ok(!oracle.capped, `oracle 不应超限：nodes=${oracle.nodes} paths=${oracle.pathVisits}`);
  assert.notEqual(oracle.bestCost, null, 'oracle must find a zero-ink feasible plan');
  const result = solve(inst, { nodeLimit: 2_000_000, pathBudget: 20_000_000, timeLimitMs: 60_000 });
  assert.equal(result.status, 'ok', result.verification?.errors?.map(e => e.message).join(';'));
  assert.equal(result.mode, 'exact');
  assert.equal(result.objective.inkDeleted, 0);
  assert.ok(Math.abs(result.objective.costSum - oracle.bestCost) < 1e-6,
    `cost ${result.objective.costSum} != zero-ink oracle ${oracle.bestCost}`);
  assert.ok(result.verification.ok);
  const pinCells = result.verification.labels.flat().filter(c => c.kind === 'pin');
  assert.equal(pinCells.length, 1);
  assert.equal(pinCells[0].pin, 'pin0');
  for (const row of result.verification.labels) for (const c of row) {
    assert.ok(c.ox >= 0 && c.ox < inst.width && c.oy >= 0 && c.oy < inst.height);
  }
}

function caseCutLegality() {
  const inst = makeInstance({ name: 'legal', target: { width: 5, height: 4 }, grid: TINY_RING });
  const a = analyze(inst);
  const start = initialState(inst);
  const ex = exactSearch(inst, a, start, inst.target, null, { nodeLimit: 500_000, pathBudget: 20_000_000 });
  const winner = ex.best;
  assert.ok(winner, 'exact search should find a plan');
  let state = start;
  for (const m of winner.moves) {
    const p = m.path;
    if (m.axis === 'x') {
      assert.equal(p.length, state.h);
      for (let y = 1; y < p.length; y++) assert.ok(Math.abs(p[y] - p[y - 1]) <= 1);
    } else {
      assert.equal(p.length, state.w);
      for (let x = 1; x < p.length; x++) assert.ok(Math.abs(p[x] - p[x - 1]) <= 1);
    }
    for (const o of m.removed) assert.notEqual(inst.kind[o], 2);
    state = applyCut(state, m.axis, p);
  }
  assert.equal(state.w, inst.target.width);
  assert.equal(state.h, inst.target.height);
}

// Deterministic pseudo-random generator (mulberry32).
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInstance(rand, seed) {
  const w = 5 + Math.floor(rand() * 3); // 5..7
  const h = 4 + Math.floor(rand() * 3); // 4..6
  const g = Array.from({ length: h }, () => Array(w).fill('.'));
  const put = (x, y, ch) => { if (x >= 0 && y >= 0 && x < w && y < h) g[y][x] = ch; };
  const shapes = 1 + Math.floor(rand() * 2);
  let pinPlaced = false;
  for (let s = 0; s < shapes; s++) {
    const kind = rand();
    const ox = 1 + Math.floor(rand() * Math.max(1, w - 4));
    const oy = 1 + Math.floor(rand() * Math.max(1, h - 4));
    if (kind < 0.55 && w - ox >= 4 && h - oy >= 4) {
      const size = rand() < 0.5 ? 4 : 5;
      for (let i = 0; i < size; i++) { put(ox + i, oy, '#'); put(ox + i, oy + size - 1, '#'); put(ox, oy + i, '#'); put(ox + size - 1, oy + i, '#'); }
      if (!pinPlaced && rand() < 0.8) {
        const cx = ox + (size >> 1), cy = oy + (size >> 1);
        if (g[cy][cx] === '.') { put(cx, cy, 'P'); pinPlaced = true; }
      }
    } else {
      const len = 2 + Math.floor(rand() * 3);
      const horiz = rand() < 0.5;
      for (let i = 0; i < len; i++) put(horiz ? ox + i : ox, horiz ? oy : oy + i, '#');
      if (rand() < 0.4) for (let i = 0; i < len; i++) put(horiz ? ox + (len >> 1) : ox + i, horiz ? oy + i : oy + (len >> 1), '#');
    }
  }
  const tw = Math.max(2, w - Math.floor(rand() * 3));
  const th = Math.max(2, h - Math.floor(rand() * 3));
  return makeInstance({ name: `rand-${seed}`, target: { width: tw, height: th }, grid: g.map(r => r.join('')) });
}

function caseRandomOracle() {
  let compared = 0, skipped = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const rand = rng(seed * 7919 + 13);
    const inst = randomInstance(rand, seed);
    const analysis = analyze(inst);
    if (analysis.rejections.length) continue;
    const result = solve(inst, { nodeLimit: 3_000_000, pathBudget: 30_000_000, timeLimitMs: 60_000 });
    if (result.status !== 'ok') { skipped++; continue; }
    assert.ok(result.verification.ok, `seed ${seed} plan fails verification`);
    // Cross-check only the provable ink=0 optimum against the independent oracle.
    if (result.objective.inkDeleted !== 0 || result.mode !== 'exact') { skipped++; continue; }
    const oracle = zeroInkOracle(inst);
    if (oracle.capped || oracle.bestCost === null) { skipped++; continue; }
    assert.ok(Math.abs(result.objective.costSum - oracle.bestCost) < 1e-6,
      `seed ${seed}: solver cost ${result.objective.costSum} vs oracle ${oracle.bestCost} (mode=${result.mode}, nodes=${result.stats?.nodes})\n${gridToAscii(inst, inst)}\ntarget ${inst.target.width}x${inst.target.height}`);
    compared++;
  }
  assert.ok(compared >= 6, `expected at least 6 oracle comparisons, got ${compared} (skipped ${skipped})`);
  console.log(`    随机对拍 ${compared} 例与零删墨穷尽预言机一致（跳过 ${skipped} 例）。`);
}

function casePngRoundtrip() {
  const inst = makeInstance({ name: 'png', cell: 4, target: { width: 5, height: 4 }, grid: TINY_RING });
  const rgba = renderGridRgba(inst, initialState(inst));
  const png = encodePng(rgba.width, rgba.height, rgba.data);
  const decoded = decodePng(png);
  assert.equal(decoded.width, rgba.width);
  assert.equal(decoded.height, rgba.height);
  const spec = rasterToGridSpec(decoded, 4, inst.palette);
  assert.deepEqual(spec.grid, TINY_RING);
  const back = makeInstance({ ...spec, target: inst.target });
  assert.deepEqual([...back.kind], [...inst.kind]);
}

function caseArtifacts() {
  const demoPath = resolve(repoRoot, 'examples', 'glyph-demo.json');
  const doc = JSON.parse(readFileSync(demoPath, 'utf8'));
  // The checked-in demo must itself solve exactly and pass every rule.
  const inst = makeInstance(doc);
  const result = solve(inst, { nodeLimit: 3_000_000, pathBudget: 30_000_000, timeLimitMs: 60_000 });
  assert.equal(result.status, 'ok', `demo 无解：${result.verification?.errors?.map(e => e.message).join(';') ?? result.message}`);
  assert.ok(result.verification.ok);
  const dir = resolve(repoRoot, 'glyph-output', 'check-artifacts');
  writeArtifacts(result, dir);
  for (const f of ['answer.json', 'crop.png', 'trace.png', 'grid.txt']) {
    assert.ok(existsSync(resolve(dir, f)), `missing ${f}`);
  }
  const answer = JSON.parse(readFileSync(resolve(dir, 'answer.json'), 'utf8'));
  assert.equal(answer.status, 'ok');
  assert.equal(answer.output.width, inst.target.width);
  assert.equal(answer.output.height, inst.target.height);
  assert.equal(answer.cuts.length, answer.objective.cutCount);
  const png = decodePng(readFileSync(resolve(dir, 'crop.png')));
  assert.equal(png.width, inst.target.width * inst.cell);
}

export function runGlyphChecks() {
  console.log('glyph 裁幅领域检查：');
  run('输入裁决三退单', caseRejections);
  run('单针环字精确最优', caseRingOptimal);
  run('每刀贯通与邻点偏移', caseCutLegality);
  run('随机小网格对拍暴力预言机', caseRandomOracle);
  run('PNG 编解码与字号采样回环', casePngRoundtrip);
  run('示例实例与产物报告', caseArtifacts);
  console.log('glyph 全部检查通过。');
}

export { zeroInkOracle, randomInstance, rng };
