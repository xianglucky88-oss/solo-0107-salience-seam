// 总管线：来件复验 → 身份认组 → 更窄定稿 → 彩稿与双方透明专色印章 → 报告。

import fs from 'node:fs';
import path from 'node:path';
import { verifyNarrow } from './reconstruct.js';
import { mapGroups, evaluateParty } from './groups.js';
import { solve } from './carve.js';
import { encodePNG } from './png.js';
import { loadBundle } from './bundle.js';

const LIMITS = { maxWidth: 12, maxHeight: 16, maxGroupsPerParty: 8, maxCuts: 2 };

function validateBundle(b, original, narrowA, narrowB) {
  if (original.width > LIMITS.maxWidth || original.height > LIMITS.maxHeight) {
    throw new Error(`超出尺寸上限（宽 ${LIMITS.maxWidth}、高 ${LIMITS.maxHeight}）`);
  }
  if (narrowA.width !== narrowB.width || narrowA.height !== narrowB.height) {
    throw new Error('两份窄稿尺寸必须一致，才能共同再裁');
  }
  if (narrowA.height !== original.height) throw new Error('窄稿高度必须与原稿一致（高不变）');
  if (!(narrowA.width < original.width)) throw new Error('窄稿必须比原稿窄');
  for (const key of ['narrowA', 'narrowB']) {
    const groups = b[key].groups ?? [];
    if (groups.length > LIMITS.maxGroupsPerParty) throw new Error(`${key} 组数超过 ${LIMITS.maxGroupsPerParty}`);
    if (groups.length === 0) throw new Error(`${key} 至少需要一组标记`);
  }
}

/** 应用定稿刀路到窄稿，输出彩稿栅格与逐像素来源。 */
function renderFinal(side, solution) {
  const { narrow } = side;
  const outW = narrow.width - solution.paths.length;
  const pixels = Array.from({ length: narrow.height }, () => []);
  const origin = [];
  for (let y = 0; y < narrow.height; y++) {
    for (let u = 0; u < narrow.width; u++) {
      if (solution.compaction.removed[y].has(u)) continue;
      const ox = side.verify.kept[y].origCols[u];
      pixels[y].push(narrow.pixels[y][u]);
      origin.push({ x: pixels[y].length - 1, y, nx: u, ny: y, ox, oy: y });
    }
  }
  return { raster: { width: outW, height: narrow.height, pixels }, origin };
}

/** 按完整组并集出透明专色印章。 */
function renderSeal(side, solution, color) {
  const { narrow, mapped } = side;
  const outW = narrow.width - solution.paths.length;
  const pixels = Array.from({ length: narrow.height }, () =>
    Array.from({ length: outW }, () => [0, 0, 0, 0]));
  const evaluation = evaluateParty(mapped, solution.removedByRow);
  const completeIds = new Set(evaluation.groups.filter((g) => g.complete).map((g) => g.id));
  const cells = [];
  for (const g of mapped.groups) {
    if (!completeIds.has(g.id)) continue;
    for (const m of g.members) {
      const u = solution.compaction.compact[m.ny][m.nx];
      if (u < 0) continue; // 完整组成员不应落在删除列
      pixels[m.ny][u] = [color[0], color[1], color[2], 255];
      cells.push({ x: u, y: m.ny, ox: m.ox, oy: m.oy, group: g.id });
    }
  }
  return { raster: { width: outW, height: narrow.height, pixels }, cells, evaluation };
}

export function runPipeline(bundlePath, { outDir = null, writeFiles = true } = {}) {
  const loaded = loadBundle(bundlePath);
  const { bundle, originalRaster: original, narrowARaster: narrowA, narrowBRaster: narrowB,
    protectA, protectB, spotColors } = loaded;
  validateBundle(bundle, original, narrowA, narrowB);

  // 按各自真实裁线复验来件像素。
  const verifyA = verifyNarrow(original, narrowA, { reportPaths: bundle.narrowA.seamReport ?? null });
  if (!verifyA.ok) throw new Error(`A 方来件复验失败：${verifyA.reason}`);
  const verifyB = verifyNarrow(original, narrowB, { reportPaths: bundle.narrowB.seamReport ?? null });
  if (!verifyB.ok) throw new Error(`B 方来件复验失败：${verifyB.reason}`);

  const mappedA = mapGroups(bundle.narrowA.groups, verifyA, 'A', narrowA.width, narrowA.height);
  const mappedB = mapGroups(bundle.narrowB.groups, verifyB, 'B', narrowB.width, narrowB.height);

  const sideA = { narrow: narrowA, protect: protectA, mapped: mappedA, verify: verifyA };
  const sideB = { narrow: narrowB, protect: protectB, mapped: mappedB, verify: verifyB };

  // 恰少一或两列：分别求解，按统一目标择优。
  const attempts = [];
  for (const k of [1, 2]) {
    if (narrowA.width - k <= 0) continue;
    attempts.push({ k, result: solve(sideA, sideB, k) });
  }
  const feasible = attempts.filter((a) => a.result.ok);
  if (feasible.length === 0) {
    const report = {
      status: 'blocked',
      message: '无解：保留两份来件，未生成定稿',
      attempts: attempts.map((a) => ({
        cuts: a.k, reason: a.result.reason, block: a.result.block, layerStats: a.result.layerStats,
      })),
      inputs: summarizeInputs(original, narrowA, narrowB, mappedA, mappedB),
    };
    if (writeFiles && outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    }
    return report;
  }

  const best = pickBest(feasible);
  const { k, result: solution } = best;

  // 两份窄稿分别出图必须得到同一原像素集合（求解器已约束，渲染时再断言）。
  const finalA = renderFinal(sideA, solution);
  const finalB = renderFinal(sideB, solution);
  assertSameOrigin(finalA.origin, finalB.origin);

  const sealA = renderSeal(sideA, solution, spotColors?.A ?? [220, 40, 32]);
  const sealB = renderSeal(sideB, solution, spotColors?.B ?? [32, 96, 220]);

  const report = {
    status: 'ok',
    cuts: k,
    dimensions: {
      original: [original.width, original.height],
      narrow: [narrowA.width, narrowA.height],
      final: [finalA.raster.width, finalA.raster.height],
    },
    finalPaths: solution.paths.map((p) => p.map((x, y) => ({ x, y }))),
    removedOriginColumns: Array.from({ length: original.height }, (_, y) =>
      [...solution.removedByRow[y]].sort((a, b) => a - b).map((x) => ({ x, y }))),
    groups: { A: sealA.evaluation, B: sealB.evaluation },
    objective: solution.score,
    layerStats: solution.layerStats,
    files: writeFiles && outDir ? writeArtifacts(outDir, finalA.raster, sealA.raster, sealB.raster) : undefined,
  };
  if (writeFiles && outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  }
  return { report, artifacts: { final: finalA.raster, sealA: sealA.raster, sealB: sealB.raster } };
}

function pickBest(feasible) {
  let best = feasible[0];
  for (const cand of feasible.slice(1)) {
    const s1 = cand.result.score, s2 = best.result.score;
    if (s1.lowRate > s2.lowRate ||
      (s1.lowRate === s2.lowRate && s1.completeSum > s2.completeSum)) best = cand;
  }
  return best;
}

function assertSameOrigin(originA, originB) {
  if (originA.length !== originB.length) throw new Error('内部错误：两份定稿像素数不一致');
  for (let i = 0; i < originA.length; i++) {
    const a = originA[i], b = originB[i];
    if (a.ox !== b.ox || a.oy !== b.oy || a.x !== b.x || a.y !== b.y) {
      throw new Error('内部错误：两份窄稿定稿身份不一致');
    }
  }
}

function writeArtifacts(outDir, finalRaster, sealARaster, sealBRaster) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = { final: 'final.png', sealA: 'seal-A.png', sealB: 'seal-B.png' };
  fs.writeFileSync(path.join(outDir, files.final), encodePNG(finalRaster));
  fs.writeFileSync(path.join(outDir, files.sealA), encodePNG(sealARaster));
  fs.writeFileSync(path.join(outDir, files.sealB), encodePNG(sealBRaster));
  return files;
}

function summarizeInputs(original, narrowA, narrowB, mappedA, mappedB) {
  return {
    original: [original.width, original.height],
    narrowA: [narrowA.width, narrowA.height],
    narrowB: [narrowB.width, narrowB.height],
    groupsA: mappedA.groups.map((g) => g.id),
    groupsB: mappedB.groups.map((g) => g.id),
  };
}

export { LIMITS };
