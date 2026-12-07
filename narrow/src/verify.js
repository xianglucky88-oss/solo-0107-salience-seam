// 重开三件成品逐格复验：套印对齐、原身份、组完整性、硬保护与刀路合法性。
// 不引用求解器内部状态，只从成品文件与输入 JSON 重新计算。

import fs from 'node:fs';
import path from 'node:path';
import { decodePNG } from './png.js';
import { verifyNarrow } from './reconstruct.js';
import { mapGroups } from './groups.js';
import { validSeams, buildCompaction } from './geom.js';
import { loadBundle } from './bundle.js';

const isOpaque = (px) => px[3] === 255;
const isTransparent = (px) => px[3] === 0;

export function verifyArtifacts(bundlePath, outDir) {
  const bundle = loadBundle(bundlePath);
  const baseDir = path.dirname(bundlePath);
  const reportPath = path.join(outDir, 'report.json');
  if (!fs.existsSync(reportPath)) throw new Error('缺少 report.json，无法重开复验');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const failures = [];
  const check = (cond, msg) => { if (!cond) failures.push(msg); };

  if (report.status !== 'ok') {
    return { ok: false, status: report.status, failures: ['报告状态非 ok，无成品可验'], report };
  }

  const finalImg = decodePNG(fs.readFileSync(path.join(outDir, report.files.final)));
  const sealA = decodePNG(fs.readFileSync(path.join(outDir, report.files.sealA)));
  const sealB = decodePNG(fs.readFileSync(path.join(outDir, report.files.sealB)));

  // 1. 三件同尺寸。
  const W = finalImg.width, H = finalImg.height;
  for (const [name, img] of [['sealA', sealA], ['sealB', sealB]]) {
    check(img.width === W && img.height === H, `${name} 尺寸与彩稿不一致`);
  }
  check(report.dimensions.final[0] === W && report.dimensions.final[1] === H, '报告尺寸与彩稿不符');

  // 2. 刀路合法性（竖贯通、恰少 1-2 列、邻行偏移 ≤1）。
  const paths = report.finalPaths.map((line) => line.map((p) => p.x));
  const seamCheck = validSeams(paths, report.dimensions.narrow[0], H);
  check(seamCheck.ok, `刀路非法：${seamCheck.reason}`);
  check(paths.length >= 1 && paths.length <= 2, '刀数必须为一或两刀');
  check(report.dimensions.narrow[0] - W === paths.length, '宽度变化与刀数不一致');

  const compaction = buildCompaction(paths, report.dimensions.narrow[0], H);

  // 3. 重开来件复验（独立重算，不读求解器缓存）。
  const vA = verifyNarrow(bundle.originalRaster, bundle.narrowARaster, { reportPaths: bundle.narrowA.seamReport ?? null });
  const vB = verifyNarrow(bundle.originalRaster, bundle.narrowBRaster, { reportPaths: bundle.narrowB.seamReport ?? null });
  check(vA.ok, `A 来件复验失败：${vA.reason}`);
  check(vB.ok, `B 来件复验失败：${vB.reason}`);
  if (!vA.ok || !vB.ok) return { ok: false, failures, report };

  const mA = mapGroups(bundle.narrowA.groups, vA, 'A', bundle.narrowARaster.width, H);
  const mB = mapGroups(bundle.narrowB.groups, vB, 'B', bundle.narrowBRaster.width, H);

  // 4. 彩稿逐格原身份：每个彩稿像素都能回到原稿同位置同色，两份窄稿身份一致。
  for (let y = 0; y < H; y++) {
    let u = 0;
    for (let nx = 0; nx < bundle.narrowARaster.width; nx++) {
      if (compaction.removed[y].has(nx)) continue;
      const oxA = vA.kept[y].origCols[nx];
      // 在 B 的窄稿坐标里找到同一原像素。
      const nxB = vB.kept[y].origCols.indexOf(oxA);
      check(nxB >= 0, `行${y} 原列${oxA} 在 B 窄稿中缺失，身份不一致`);
      check(!compaction.removed[y].has(nxB), `行${y} 原列${oxA} 在 B 刀路中被误删`);
      const origPx = bundle.originalRaster.pixels[y][oxA];
      const got = finalImg.pixels[y][u];
      check(got.every((v, i) => v === origPx[i]), `彩稿 (${u},${y}) 与原稿 (${oxA},${y}) 像素不符`);
      u++;
    }
    check(u === W, `行${y} 彩稿宽度逐格回查不符`);
  }

  // 5. 硬保护逐格：两份窄稿保护像素均未被删。
  for (let y = 0; y < H; y++) {
    for (const c of compaction.removed[y]) {
      check(bundle.protectA[y * bundle.narrowARaster.width + c] === 0, `A 硬保护 (${c},${y}) 被删`);
      check(bundle.protectB[y * bundle.narrowBRaster.width + c] === 0, `B 硬保护 (${c},${y}) 被删`);
    }
  }

  // 6. 印章：专色不透明格 == 该方完整组并集；其余全透明；逐格套印在同尺寸网格。
  const checkSeal = (mapped, verify, sealImg, spot) => {
    const expected = new Set();
    const evaluation = report.groups[mapped.party];
    const completeIds = new Set(evaluation.groups.filter((g) => g.complete).map((g) => g.id));
    for (const g of mapped.groups) {
      if (!completeIds.has(g.id)) continue;
      for (const m of g.members) {
        const u = compaction.compact[m.ny][m.nx];
        check(u >= 0, `完整组 ${g.id} 成员 (${m.nx},${m.ny}) 落在删除列`);
        expected.add(`${u},${m.ny}`);
      }
    }
    let actual = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const px = sealImg.pixels[y][x], key = `${x},${y}`;
      if (isOpaque(px)) {
        actual++;
        check(expected.has(key), `印章 ${mapped.party} 出现非完整组像素 (${x},${y})`);
        check(px[0] === spot[0] && px[1] === spot[1] && px[2] === spot[2],
          `印章 ${mapped.party} 专色不符 (${x},${y})`);
      } else {
        check(isTransparent(px), `印章 ${mapped.party} 存在半透明残值 (${x},${y})`);
        check(!expected.has(key), `印章 ${mapped.party} 缺失完整组像素 (${x},${y})`);
      }
    }
    check(actual === expected.size, `印章 ${mapped.party} 不透明格数 ${actual} ≠ 完整组并集 ${expected.size}`);
  };
  checkSeal(mA, vA, sealA, bundle.spotColors?.A ?? [220, 40, 32]);
  checkSeal(mB, vB, sealB, bundle.spotColors?.B ?? [32, 96, 220]);

  // 7. 完整性统计复核：以原像素是否落入最终删除列为独立判据。
  const removedOrigin = Array.from({ length: H }, (_, y) =>
    new Set(report.removedOriginColumns[y].map((p) => p.x)));
  for (const [party, mapped] of [['A', mA], ['B', mB]]) {
    const ev = report.groups[party];
    for (const g of mapped.groups) {
      const reallyComplete = g.members.every((m) => !removedOrigin[m.oy].has(m.ox));
      const keptCount = g.members.filter((m) => !removedOrigin[m.oy].has(m.ox)).length;
      const stat = ev.groups.find((s) => s.id === g.id);
      check(!!stat, `报告缺少组 ${party}:${g.id} 的统计`);
      if (stat) {
        check(stat.complete === reallyComplete, `组 ${party}:${g.id} 完整性统计错误`);
        check(stat.kept === keptCount, `组 ${party}:${g.id} 残留计数错误`);
        check(stat.total === g.members.length, `组 ${party}:${g.id} 总数统计错误`);
      }
    }
  }

  return { ok: failures.length === 0, failures, dimensions: [W, H], report };
}
