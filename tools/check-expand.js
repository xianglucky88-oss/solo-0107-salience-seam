// Self-checks for the periodic-expansion work-order pipeline.
// Run:  node tools/check-expand.js        (or `npm run check -- expand`)
//
// Covers:
//  1. PNG codec round-trip + decoding the generated poster losslessly.
//  2. Bundled concrete instance: solve + independent verifier all pass and the
//     delivered objective equals the DP optimum re-solve.
//  3. Random tiny instances against an independent brute-force oracle that
//     enumerates every legal row-state sequence (feasibility + optimum).
//  4. Query / provenance API on the bundled solution.
//  5. End-to-end CLI: successful solve writes artifacts; an impossible work
//     order produces WITHDRAWN.json and exit code 2 ("无解撤下交件").
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodePng, decodePng} from '../expand/png.js';
import {normalizeWorkOrder} from '../expand/workorder.js';
import {solveNormalized, queryOutput, queryOriginal} from '../expand/solver.js';
import {verifySolution, bruteForceOptimum} from '../expand/verify.js';
import {buildTaskInstance, defaultOverprint} from '../expand/instance.js';
import {mulberry32} from '../expand/color.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const cliPath = join(here, 'expand-poster.js');

function checkPngCodec() {
  const w = 13, h = 7;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    data[i] = (x * 37 + y * 11) & 255;
    data[i + 1] = (x * 13 + y * 29) & 255;
    data[i + 2] = (x * 7 + y * 53) & 255;
    data[i + 3] = ((x + y) % 2 ? 200 : 255);
  }
  const png = encodePng({width: w, height: h, data});
  const decoded = decodePng(png);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(Array.from(decoded.data), Array.from(data), 'PNG 往返必须无损');

  // The generated task poster must decode to exactly the builder raster.
  const {image} = buildTaskInstance();
  const taskPng = decodePng(readFileSync(join(root, 'task', 'poster.png')));
  assert.deepEqual(Array.from(taskPng.data), Array.from(image.data), 'task/poster.png 与实例构建器像素一致');
  console.log('通过 png-codec');
}

function checkBundledInstance() {
  const {image, workorder} = buildTaskInstance(defaultOverprint());
  const wo = normalizeWorkOrder(workorder, {image});
  const result = solveNormalized(wo);
  assert.equal(result.feasible, true, `内置实例应可行：${result.reasons?.join(' | ')}`);
  assert.equal(result.width, 80);
  assert.equal(result.height, 32);
  assert.equal(result.seamCount, 128);
  assert.equal(result.objective, 396);

  const verification = verifySolution(wo, result, result.image);
  assert.ok(verification.ok, `独立校验失败：${verification.checks.filter((c) => !c.ok).map((c) => `${c.name}:${c.detail}`).join('; ')}`);
  assert.equal(verification.optimalObjective, result.objective);

  // Locked points must land exactly on their columns.
  const byId = Object.fromEntries(result.overprint.map((b) => [b.id, b]));
  assert.deepEqual(byId['OP-1'].finished, [22, 3]);
  assert.deepEqual(byId['OP-3'].finished, [38, 12]);
  assert.ok(byId['OP-2'].finished[0] >= 26 && byId['OP-2'].finished[0] <= 30);
  assert.ok(byId['OP-4'].finished[0] >= 72 && byId['OP-4'].finished[0] <= 76);
  assert.equal(byId['OP-5'].kind, 'new');
  assert.equal(byId['OP-5'].originalId, 1981); // (61,30)
  assert.deepEqual(byId['OP-5'].finished, [77, 30]);

  // Query API: finished (11,3) is the first copy cell of row3 corridor0,
  // copying original (3,3) = id 195.
  const q = queryOutput(result, 11, 3);
  assert.equal(q.kind, 'copy');
  assert.deepEqual(q.source, [3, 3]);
  assert.equal(q.originalId, 195);
  const o = queryOriginal(result, 798); // OP-3 identity (30,12)
  assert.deepEqual(o.finished, [38, 12]);
  console.log('通过 bundled-instance（目标 396，15 项校验，套印绑定与回查）');
}

/** Build a small random periodic work order (raw, with embedded image). */
export function randomWorkOrder(seed, soft = false) {
  const rnd = mulberry32(seed);
  const W = 12 + Math.floor(rnd() * 9);   // 12..20
  const H = 4 + Math.floor(rnd() * 3);    // 4..6
  const P = 3 + Math.floor(rnd() * 3);    // 3..5
  const K = rnd() < 0.55 ? 1 : 2;
  const tile = Array.from({length: P}, () => [
    Math.floor(rnd() * 200) + 30, Math.floor(rnd() * 200) + 30, Math.floor(rnd() * 200) + 30, 255,
  ]);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = tile[x % P];
    const i = (y * W + x) * 4;
    data[i] = Math.max(0, Math.min(255, c[0] + Math.floor(rnd() * 5) - 2));
    data[i + 1] = Math.max(0, Math.min(255, c[1] + Math.floor(rnd() * 5) - 2));
    data[i + 2] = Math.max(0, Math.min(255, c[2] + Math.floor(rnd() * 5) - 2));
    data[i + 3] = 255;
  }
  // Phase targets from the canonical tile edges.
  const phaseTargets = Array.from({length: P}, (_, phi) => {
    const l = tile[(phi - 1 + P) % P], r = tile[phi];
    return [0, 1, 2, 3].map((c) => Math.abs(r[c] - l[c]));
  });
  // Domains: mostly whole rows; sometimes split by a random foreground gap.
  const copyableDomains = [];
  for (let y = 0; y < H; y++) {
    if (rnd() < 0.3) {
      const gap = 2 + Math.floor(rnd() * (W - 6));
      copyableDomains.push([[0, gap - 1], [gap + 2, W - 1]]);
    } else copyableDomains.push([[0, W - 1]]);
  }
  // One short forbidden stroke sometimes.
  const forbiddenStrokes = [];
  if (rnd() < 0.6) {
    const y0 = Math.floor(rnd() * H);
    const x0 = Math.floor(rnd() * (W - 6));
    forbiddenStrokes.push({points: [[x0, y0], [x0 + 2, y0 + (rnd() < 0.5 ? 0 : 1)], [x0 + 4, y0]], radius: 1.1});
  }
  // Overprint points: random bound points with ranges (some deliberately tight).
  const overprint = [];
  const opCount = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < opCount; i++) {
    const x = Math.floor(rnd() * W);
    const y = Math.floor(rnd() * H);
    const kind = rnd();
    if (soft) {
      // Soft batch: wide ranges that almost always admit a binding.
      if (kind < 0.5) overprint.push({id: `S${i}`, source: [x, y], range: [0, W + K * P - 1]});
      else overprint.push({id: `S${i}`, new: true, row: y, range: [0, W + K * P - 1]});
      continue;
    }
    if (kind < 0.35) {
      // Locked to a random column (often impossible -> tests infeasibility).
      overprint.push({id: `R${i}`, source: [x, y], locked: Math.floor(rnd() * (W + 2 * P))});
    } else if (kind < 0.8) {
      const lo = Math.floor(rnd() * (W + K * P));
      overprint.push({id: `R${i}`, source: [x, y], range: [lo, lo + 1 + Math.floor(rnd() * 4)]});
    } else {
      overprint.push({id: `N${i}`, new: true, row: Math.floor(rnd() * H), range: [0, W + K * P - 1]});
    }
  }
  return {
    format: 'periodic-expansion-workorder/1',
    width: W, height: H, period: P, sites: K,
    tolerance: 5, phaseTargets, copyableDomains, forbiddenStrokes,
    shadingTolerance: 100, // random tiles are not inferred; explicit-ish broad shading via inference still works
    overprint, tieBreak: 'lexicographic',
    image: {width: W, height: H, data: Array.from(data)},
  };
}

function checkRandomAgainstBruteForce() {
  let feasibleCases = 0;
  let infeasibleCases = 0;
  const batches = [
    ...Array.from({length: 60}, (_, i) => ({seed: 1000 + i + 1, soft: false, tag: `hard#${i + 1}`})),
    ...Array.from({length: 30}, (_, i) => ({seed: 2000 + i + 1, soft: true, tag: `soft#${i + 1}`})),
  ];
  for (const {seed, soft, tag} of batches) {
    const raw = randomWorkOrder(seed, soft);
    const wo = normalizeWorkOrder(raw); // image embedded
    const sol = solveNormalized(wo);
    const oracle = bruteForceOptimum(wo);
    if (!oracle.feasible) {
      infeasibleCases++;
      assert.equal(sol.feasible, false, `${tag} seed ${seed}: 暴力 oracle 无解，求解器却给出方案`);
      continue;
    }
    feasibleCases++;
    assert.equal(sol.feasible, true, `${tag} seed ${seed}: oracle 有解但求解器失败：${sol.reasons?.join(' | ')}`);
    assert.ok(Math.abs(sol.objective - oracle.optimum) < 1e-6,
      `${tag} seed ${seed}: 目标不一致 solver=${sol.objective} brute=${oracle.optimum} K=${wo.sites} P=${wo.period} ${wo.width}x${wo.height}`);
    // Delivered choice must have the brute-force optimal cost.
    assert.ok(Math.abs(oracle.best.cost - sol.objective) < 1e-6, `${tag} seed ${seed}: delivered cost not optimal`);
    // Full independent verification on the solver result.
    const v = verifySolution(wo, sol, sol.image);
    assert.ok(v.ok, `${tag} seed ${seed}: 校验失败：${v.checks.filter((c) => !c.ok).map((c) => `${c.name}:${c.detail}`).join('; ')}`);
  }
  assert.ok(feasibleCases >= 25, `随机可行样例太少：${feasibleCases}`);
  console.log(`通过 brute-force 对拍（90 随机例：可行 ${feasibleCases} / 无解 ${infeasibleCases}）`);
}

function runCli(args, cwd = root) {
  return spawnSync(process.execPath, [cliPath, ...args], {cwd, encoding: 'utf8'});
}

function checkCliEndToEnd() {
  const tmp = mkdtempSync(join(tmpdir(), 'expand-cli-'));
  const out = join(tmp, 'deliver');
  const run = runCli(['solve', join(root, 'task', 'workorder.json'), '--out', out]);
  assert.equal(run.status, 0, `CLI 成功用例退出码 ${run.status}: ${run.stderr}`);
  assert.ok(existsSync(join(out, 'poster-expanded.png')));
  assert.ok(existsSync(join(out, 'solution.json')));
  assert.ok(existsSync(join(out, 'provenance.json')));
  assert.ok(existsSync(join(out, 'verification.json')));
  assert.ok(existsSync(join(out, '交付报告.md')));
  const v = JSON.parse(readFileSync(join(out, 'verification.json'), 'utf8'));
  assert.equal(v.ok, true);
  const png = decodePng(readFileSync(join(out, 'poster-expanded.png')));
  assert.deepEqual([png.width, png.height], [80, 32]);

  // verify subcommand against the artifacts.
  const v2 = runCli(['verify', join(root, 'task', 'workorder.json'), join(out, 'solution.json')]);
  assert.equal(v2.status, 0, `verify 子命令失败: ${v2.stderr}\n${v2.stdout}`);
  const v2json = JSON.parse(v2.stdout);
  assert.equal(v2json.ok, true);

  // query subcommand.
  const q = runCli(['query', join(out, 'solution.json'), '11', '3']);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(JSON.parse(q.stdout).kind, 'copy');

  // Impossible work order: original cell (0,0) can never move (no segment can
  // insert before column 0), so a lock to finished column 5 is impossible.
  const W = 10, H = 4, P = 8;
  const data = new Array(W * H * 4).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    data[i] = 200; data[i + 1] = 180; data[i + 2] = 150; data[i + 3] = 255;
  }
  const impossible = {
    format: 'periodic-expansion-workorder/1',
    width: W, height: H, period: P, sites: 1, tolerance: 0,
    phaseTargets: Array.from({length: P}, () => [0, 0, 0, 0]),
    copyableDomains: Array.from({length: H}, () => [[0, W - 1]]),
    forbiddenStrokes: [],
    overprint: [{id: 'IMPOSSIBLE', source: [0, 0], locked: 5}],
    image: {width: W, height: H, data},
  };
  const wop = join(tmp, 'impossible.json');
  writeFileSync(wop, JSON.stringify(impossible));
  const out2 = join(tmp, 'withdrawn');
  const run2 = runCli(['solve', wop, '--out', out2]);
  assert.equal(run2.status, 2, `无解用例应退出码 2，实际 ${run2.status}`);
  assert.ok(existsSync(join(out2, 'WITHDRAWN.json')), '必须写出 WITHDRAWN.json（撤下交件）');
  assert.ok(!existsSync(join(out2, 'poster-expanded.png')), '无解时不得产出成品海报');
  const withdrawn = JSON.parse(readFileSync(join(out2, 'WITHDRAWN.json'), 'utf8'));
  assert.equal(withdrawn.status, 'withdrawn');
  assert.ok(withdrawn.reasons.length > 0);
  console.log('通过 CLI 端到端（成功产物 + verify/query + 无解撤件退出码2）');
}

export function checkExpand() {
  checkPngCodec();
  checkBundledInstance();
  checkRandomAgainstBruteForce();
  checkCliEndToEnd();
  console.log('通过 expand（周期底纹扩宽工单全流程）');
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invoked) checkExpand();
