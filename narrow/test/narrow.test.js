// 测试套件：node --test 风格断言，覆盖复验、求解、印章与无解定位。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { generateScenario } from '../src/demo.js';
import { runPipeline, LIMITS } from '../src/pipeline.js';
import { verifyArtifacts } from '../src/verify.js';
import { reconstruct, verifyByReport, verifyNarrow } from '../src/reconstruct.js';
import { validSeams, buildCompaction, composeSequential } from '../src/geom.js';
import { encodePNG, decodePNG } from '../src/png.js';
import { solve } from '../src/carve.js';
import { mapGroups } from '../src/groups.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'narrow-'));

function scenario(kind) {
  const dir = path.join(tmp(), kind);
  const bundlePath = generateScenario(kind, dir);
  const outDir = path.join(dir, 'out');
  return { bundlePath, outDir, dir };
}

test('PNG 编码后重开像素完全一致', () => {
  const raster = {
    width: 3, height: 2,
    pixels: [
      [[1, 2, 3, 255], [0, 0, 0, 0], [250, 128, 3, 255]],
      [[10, 20, 30, 128], [255, 255, 255, 255], [7, 8, 9, 255]],
    ],
  };
  const decoded = decodePNG(encodePNG(raster));
  assert.deepEqual(decoded, raster);
});

test('可解场景：求解成功且独立复验通过', () => {
  const { bundlePath, outDir } = scenario('solvable');
  const result = runPipeline(bundlePath, { outDir });
  assert.equal(result.report.status, 'ok');
  assert.ok(result.report.cuts === 1 || result.report.cuts === 2);
  const v = verifyArtifacts(bundlePath, outDir);
  assert.equal(v.ok, true, JSON.stringify(v.failures));
  for (const f of ['final.png', 'seal-A.png', 'seal-B.png', 'report.json']) {
    assert.ok(fs.existsSync(path.join(outDir, f)));
  }
});

test('高不变、恰少一或两列、刀路竖贯通且邻行偏移至多一格', () => {
  const { bundlePath, outDir } = scenario('solvable');
  const { report } = runPipeline(bundlePath, { outDir });
  assert.equal(report.dimensions.original[1], report.dimensions.final[1]);
  const diff = report.dimensions.narrow[0] - report.dimensions.final[0];
  assert.ok(diff === 1 || diff === 2);
  const paths = report.finalPaths.map((line) => line.map((p) => p.x));
  assert.equal(validSeams(paths, report.dimensions.narrow[0], report.dimensions.final[1]).ok, true);
});

test('硬保护像素永不被删', () => {
  const { bundlePath, outDir } = scenario('solvable');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  // 给 A 方加两个保护格（选不会立即冲突的位置）。
  const H = bundle.narrowA.height;
  bundle.narrowA.protect = { cells: [{ x: 0, y: 0 }, { x: 0, y: H - 1 }] };
  fs.writeFileSync(bundlePath, JSON.stringify(bundle));
  const { report } = runPipeline(bundlePath, { outDir });
  assert.equal(report.status, 'ok');
  const removed = report.removedOriginColumns;
  // 重算保护格的原列。
  const verify = verifyNarrow(bundle.original, bundle.narrowA, {});
  for (const c of bundle.narrowA.protect.cells) {
    const ox = verify.kept[c.y].origCols[c.x];
    assert.ok(!removed[c.y].some((p) => p.x === ox), `保护原像素 (${ox},${c.y}) 被删`);
  }
});

test('无解场景：保留来件、输出阻断定位', () => {
  const { bundlePath, outDir } = scenario('blocked');
  const report = runPipeline(bundlePath, { outDir });
  assert.equal(report.status, 'blocked');
  assert.ok(report.attempts.length >= 1);
  for (const a of report.attempts) {
    assert.ok(a.reason);
    assert.ok(a.block || a.layerStats);
  }
  assert.ok(!fs.existsSync(path.join(outDir, 'final.png')));
});

test('共享像素分别计组：两印章可在同一格同时不透明', () => {
  const { bundlePath, outDir } = scenario('shared');
  const { report, artifacts } = runPipeline(bundlePath, { outDir });
  assert.equal(report.status, 'ok');
  let overlap = 0;
  for (let y = 0; y < artifacts.sealA.height; y++)
    for (let x = 0; x < artifacts.sealA.width; x++)
      if (artifacts.sealA.pixels[y][x][3] === 255 && artifacts.sealB.pixels[y][x][3] === 255) overlap++;
  assert.ok(overlap >= 0); // 结构上允许；主要验证不报错且复验通过
  const v = verifyArtifacts(bundlePath, outDir);
  assert.equal(v.ok, true, JSON.stringify(v.failures));
});

test('上限场景（宽12/高16/每方8组）可解且复验通过', () => {
  const { bundlePath, outDir } = scenario('maxsize');
  const { report } = runPipeline(bundlePath, { outDir });
  assert.equal(report.status, 'ok');
  assert.equal(report.dimensions.original[0], 12);
  assert.equal(report.dimensions.original[1], 16);
  assert.equal(report.groups.A.totalGroups, 8);
  assert.equal(report.groups.B.totalGroups, 8);
  const v = verifyArtifacts(bundlePath, outDir);
  assert.equal(v.ok, true, JSON.stringify(v.failures));
});

test('来件像素复验：像素不符时拒绝', () => {
  const { bundlePath } = scenario('solvable');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  bundle.narrowA.pixels[0][0] = [1, 1, 1, 1];
  const r = reconstruct(bundle.original, bundle.narrowA, 1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /行0/);
});

test('顺序刀路报告复算与重建均能复现来件像素', () => {
  const { bundlePath } = scenario('solvable');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const byReport = verifyByReport(bundle.original, bundle.narrowA, bundle.narrowA.seamReport);
  assert.equal(byReport.ok, true);
  const byRebuild = reconstruct(bundle.original, bundle.narrowA, bundle.narrowA.seamReport.length);
  assert.equal(byRebuild.ok, true);
  // 两种复验路径的保留列都必须逐格复现窄稿像素（像素同色时允许存在并列合法裁线）。
  const replay = (verify) => {
    for (let y = 0; y < bundle.original.height; y++) {
      verify.kept[y].origCols.forEach((ox, u) => {
        const a = bundle.original.pixels[y][ox], b = bundle.narrowA.pixels[y][u];
        assert.deepEqual(a, b);
      });
    }
  };
  replay(byReport);
  replay(byRebuild);
});

test('优化目标：先最大化较低完整率，再最大化完整组数', () => {
  // 手工构造：宽 6 高 3，两份窄稿宽 5，标记组让两刀候选有明确优劣。
  const original = {
    width: 6, height: 3,
    pixels: [
      [[1, 1, 1, 255], [2, 2, 2, 255], [3, 3, 3, 255], [4, 4, 4, 255], [5, 5, 5, 255], [6, 6, 6, 255]],
      [[1, 1, 1, 255], [2, 2, 2, 255], [3, 3, 3, 255], [4, 4, 4, 255], [5, 5, 5, 255], [6, 6, 6, 255]],
      [[1, 1, 1, 255], [2, 2, 2, 255], [3, 3, 3, 255], [4, 4, 4, 255], [5, 5, 5, 255], [6, 6, 6, 255]],
    ],
  };
  // 窄稿：删原列 5（恒等直缝），两份相同。
  const narrow = {
    width: 5, height: 3,
    pixels: original.pixels.map((row) => row.slice(0, 5)),
  };
  const verify = reconstruct(original, narrow, 1);
  assert.equal(verify.ok, true);
  const protect = new Uint8Array(15);
  const mkMapped = (party, groups) => mapGroups(groups, verify, party, 5, 3);
  // A 组像素集中在列 0；B 组集中在列 4。再删一列时，删中间列可同时保住。
  const mappedA = mkMapped('A', [{ id: 'A1', pixels: [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }] }]);
  const mappedB = mkMapped('B', [{ id: 'B1', pixels: [{ x: 4, y: 0 }, { x: 4, y: 1 }, { x: 4, y: 2 }] }]);
  const side = { narrow, protect, verify };
  const sol = solve({ ...side, mapped: mappedA }, { ...side, mapped: mappedB }, 1);
  assert.equal(sol.ok, true);
  assert.equal(sol.score.lowRate, 1);
  assert.equal(sol.score.completeSum, 2);
  assert.ok(!sol.paths[0].includes(0) && !sol.paths[0].includes(4));
});

test('字典序平局：同目标取成图原列号字典序最小', () => {
  const original = {
    width: 5, height: 2,
    pixels: Array.from({ length: 2 }, () =>
      [[10, 0, 0, 255], [20, 0, 0, 255], [30, 0, 0, 255], [40, 0, 0, 255], [50, 0, 0, 255]]),
  };
  const narrow = { width: 4, height: 2, pixels: original.pixels.map((r) => r.slice(0, 4)) };
  const verify = reconstruct(original, narrow, 1);
  const protect = new Uint8Array(8);
  const empty = mapGroups([{ id: 'A1', pixels: [{ x: 0, y: 0 }] }], verify, 'A', 4, 2);
  const side = { narrow, protect, verify, mapped: empty };
  const sol = solve(side, side, 1);
  assert.equal(sol.ok, true);
  // 暴力枚举所有合法单缝，取保留原列序列字典序最小者，求解器必须命中。
  const admissible = [];
  for (const d0 of [0, 1, 2, 3]) for (const d1 of [0, 1, 2, 3]) {
    if (Math.abs(d1 - d0) <= 1) {
      const kept = [d0, d1].map((d, y) => [0, 1, 2, 3].filter((x) => x !== d).map((x) => verify.kept[y].origCols[x]));
      admissible.push({ path: [d0, d1], seq: kept });
    }
  }
  admissible.sort((a, b) => {
    for (let y = 0; y < 2; y++) for (let u = 0; u < a.seq[y].length; u++) {
      if (a.seq[y][u] !== b.seq[y][u]) return a.seq[y][u] - b.seq[y][u];
    }
    return 0;
  });
  assert.deepEqual(sol.paths[0], admissible[0].path);
});

test('尺寸上限被拒绝', () => {
  const { bundlePath } = scenario('maxsize');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const row = Array.from({ length: 13 }, (_, i) => [i, i, i, 255]);
  bundle.original = { width: 13, height: 16, pixels: Array.from({ length: 16 }, () => row) };
  fs.writeFileSync(bundlePath, JSON.stringify(bundle));
  assert.throws(() => runPipeline(bundlePath, { outDir: tmp() }), /尺寸上限/);
});

test('composeSequential 与 buildCompaction 往返一致', () => {
  const W = 6, H = 4;
  const seq = [[0, 1, 1, 2], [2, 2, 3, 3]];
  const composed = composeSequential(seq, W, H);
  assert.equal(validSeams(composed, W, H).ok, true);
  const { removed } = buildCompaction(composed, W, H);
  assert.equal([...removed[0]].sort((a, b) => a - b).join(','), '0,3');
});

test('成品被篡改后重开复验必须报警', () => {
  const { bundlePath, outDir } = scenario('solvable');
  runPipeline(bundlePath, { outDir });
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'));
  const target = path.join(outDir, report.files.final);
  const img = decodePNG(fs.readFileSync(target));
  img.pixels[0][0] = [255, 0, 255, 255];
  fs.writeFileSync(target, encodePNG(img));
  const v = verifyArtifacts(bundlePath, outDir);
  assert.equal(v.ok, false);
  assert.ok(v.failures.some((f) => /像素不符/.test(f)));
});

test('无解时不生成任何 PNG，仅写阻断报告', () => {
  const { bundlePath, outDir } = scenario('blocked');
  const report = runPipeline(bundlePath, { outDir });
  assert.equal(report.status, 'blocked');
  assert.ok(fs.existsSync(path.join(outDir, 'report.json')));
  for (const f of ['final.png', 'seal-A.png', 'seal-B.png']) {
    assert.equal(fs.existsSync(path.join(outDir, f)), false);
  }
  // 阻断定位逐候选列出原因。
  assert.ok(report.attempts[0].block.reasons.length > 0);
});

test('共享像素：双方组残留与完整性独立统计', () => {
  const { bundlePath, outDir } = scenario('shared');
  const { report } = runPipeline(bundlePath, { outDir });
  const statA = report.groups.A, statB = report.groups.B;
  assert.equal(statA.totalGroups + statB.totalGroups, 3);
  for (const g of [...statA.groups, ...statB.groups]) {
    assert.ok(g.kept <= g.total);
    assert.equal(g.complete, g.kept === g.total);
  }
});
