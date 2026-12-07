#!/usr/bin/env node
// 中稿工单命令行：
//   node tools/stereo-job.js <工单目录> [--out <输出目录>] [--old <旧件.png>] [--query x,y]
//
// 工单目录约定（文件名按候选顺序自动识别）：
//   左眼稿 : left.png / 左眼稿.png / left-eye.png ...
//   右眼稿 : right.png / 右眼稿.png / right-eye.png ...
//   工单   : order.json / 工单.json / workorder.json
//   保护图 : left-mask.png / left.mask.png / mask-left.png ...（白底或不透明笔迹=保留）
//            right-mask.png ...
//   旧件   : middle-old.png / old.png / 中稿-旧件.png ...（无解时原样保留/回写）
// 产物（同时写中文名别名）：
//   middle.png / 中稿.png
//   middle.provenance.json / 中稿-来源.json（每格露出者的双眼原坐标，可回查）
//   job-result.json / 工单结果.json（选择的双线、代价、状态）

import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng, maskFromRgba } from './png.js';
import { solveMiddleJob, queryMiddle } from '../domain/stereo.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const parseArgs = (argv) => {
  const args = { positional: [], out: null, old: null, query: null };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--out') args.out = argv[++i];
    else if (token === '--old') args.old = argv[++i];
    else if (token === '--query') args.query = argv[++i];
    else if (token.startsWith('--query=')) args.query = token.slice('--query='.length);
    else if (token.startsWith('--')) throw new Error(`未知参数：${token}`);
    else args.positional.push(token);
  }
  return args;
};

const findFile = (dir, names) => {
  for (const name of names) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const MASK_NAMES_L = ['left-mask.png', 'left.mask.png', 'mask-left.png', 'left-protection.png', '左眼-保护.png', '左眼保护.png'];
const MASK_NAMES_R = ['right-mask.png', 'right.mask.png', 'mask-right.png', 'right-protection.png', '右眼-保护.png', '右眼保护.png'];
const LEFT_NAMES = ['left.png', '左眼稿.png', 'left-eye.png', 'left_eye.png', 'left-draft.png', 'L.png'];
const RIGHT_NAMES = ['right.png', '右眼稿.png', 'right-eye.png', 'right_eye.png', 'right-draft.png', 'R.png'];
const ORDER_NAMES = ['order.json', '工单.json', 'workorder.json', 'work-order.json', 'ticket.json'];
const OLD_NAMES = ['middle-old.png', 'old.png', '中稿-旧件.png', 'middle.old.png', 'old-middle.png', '旧件.png'];

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');

const main = () => {
  const args = parseArgs(process.argv.slice(2));
  let jobDir;
  if (args.positional[0]) {
    jobDir = resolve(args.positional[0]);
  } else {
    // 无参数时按常见工单目录名自动发现，最后回退到内置演示目录。
    const discovered = [repoRoot, 'job', 'task', '工单', 'data', 'stereo-job', 'examples/stereo-job']
      .map((name) => (isAbsolute(name) ? name : join(repoRoot, name)))
      .find((dir) => existsSync(join(dir, 'order.json')) || existsSync(join(dir, '工单.json')));
    jobDir = discovered ?? join(repoRoot, 'examples', 'stereo-job');
  }
  if (!existsSync(jobDir)) {
    console.error('用法：node tools/stereo-job.js <工单目录> [--out <目录>] [--old <旧件.png>] [--query x,y]');
    console.error(`工单目录不存在：${jobDir}`);
    process.exit(1);
  }
  const outDir = args.out ? resolve(args.out) : jobDir;
  mkdirSync(outDir, { recursive: true });

  const leftPath = findFile(jobDir, LEFT_NAMES);
  const rightPath = findFile(jobDir, RIGHT_NAMES);
  const orderPath = findFile(jobDir, ORDER_NAMES);
  if (!leftPath || !rightPath || !orderPath) {
    throw new Error(`工单目录 ${jobDir} 缺少左眼稿/右眼稿/工单（需要 ${LEFT_NAMES[0]}、${RIGHT_NAMES[0]}、${ORDER_NAMES[0]} 等）。`);
  }
  const left = decodePng(readFileSync(leftPath));
  const right = decodePng(readFileSync(rightPath));
  const order = JSON.parse(readFileSync(orderPath, 'utf8'));

  const maskLPath = findFile(jobDir, MASK_NAMES_L);
  const maskRPath = findFile(jobDir, MASK_NAMES_R);
  const maskLeft = maskLPath ? maskFromRgba(decodePng(readFileSync(maskLPath))) : null;
  const maskRight = maskRPath ? maskFromRgba(decodePng(readFileSync(maskRPath))) : null;

  const oldPath = args.old ? resolve(args.old) : findFile(jobDir, OLD_NAMES);
  const old = oldPath ? decodePng(readFileSync(oldPath)) : null;
  //  incumbent middle.png 也视作旧件（上一版中稿）。
  const incumbent = join(outDir, 'middle.png');
  const incumbentIsOld = !oldPath && existsSync(incumbent);

  const result = solveMiddleJob({ left, right, order, maskLeft, maskRight, old });

  if (result.status === 'no-solution') {
    const target = join(outDir, 'middle.png');
    let keptOld = false;
    const fallbackSource = oldPath ?? (incumbentIsOld ? incumbent : null);
    if (fallbackSource && resolve(fallbackSource) !== resolve(target)) {
      copyFileSync(fallbackSource, target);
      keptOld = true;
    } else if (existsSync(target)) {
      keptOld = true; // 目标处已有旧件，原样保留
    }
    const report = {
      status: 'no-solution',
      reason: result.reason,
      keptOld,
      oldSource: fallbackSource ?? null,
      diagnostics: result.diagnostics ?? null,
      at: new Date().toISOString(),
    };
    writeJson(join(outDir, 'job-result.json'), report);
    writeJson(join(outDir, '工单结果.json'), report);
    writeJson(join(outDir, 'middle.provenance.json'), { status: 'no-solution', reason: result.reason });
    writeJson(join(outDir, '中稿-来源.json'), { status: 'no-solution', reason: result.reason });
    console.log(`无解：${result.reason}`);
    console.log(keptOld ? `已保留旧件：${target}` : '未找到旧件，未写出中稿。');
    if (args.query) console.log(JSON.stringify(queryMiddle({ status: 'no-solution' }, ...args.query.split(',').map(Number)), null, 2));
    return;
  }

  const png = encodePng(result.middle);
  writeFileSync(join(outDir, 'middle.png'), png);
  writeFileSync(join(outDir, '中稿.png'), png);
  writeJson(join(outDir, 'middle.provenance.json'), result.provenance);
  writeJson(join(outDir, '中稿-来源.json'), result.provenance);
  const report = {
    status: 'ok',
    grid: result.provenance.grid,
    exposedCount: result.provenance.exposedCount,
    decision: result.decision,
    inputs: { left: leftPath, right: rightPath, order: orderPath, maskLeft: maskLPath, maskRight: maskRPath, old: oldPath ?? (incumbentIsOld ? incumbent : null) },
    at: new Date().toISOString(),
  };
  writeJson(join(outDir, 'job-result.json'), report);
  writeJson(join(outDir, '工单结果.json'), report);

  console.log(`中稿已生成：${join(outDir, 'middle.png')}（格网 ${result.provenance.grid.join(' × ')}，露出 ${result.provenance.exposedCount} 格）`);
  console.log(`左删列逐行：[${result.decision.pathLeft.join(', ')}]  代价 ${result.decision.costLeft.toFixed(3)}`);
  console.log(`右删列逐行：[${result.decision.pathRight.join(', ')}]  代价 ${result.decision.costRight.toFixed(3)}`);
  console.log(`双眼原代价和：${result.decision.costTotal.toFixed(3)}；字典序序列：[${result.decision.lexSequence.join(', ')}]`);
  for (const record of result.exposed) {
    console.log(`  格 (${record.cell[0]},${record.cell[1]}) ← 配对#${record.pairIndex} `
      + `左眼原坐标(${record.left.original[0]},${record.left.original[1]})→成品(${record.left.finished[0]},${record.left.finished[1]})，`
      + `右眼原坐标(${record.right.original[0]},${record.right.original[1]})→成品(${record.right.finished[0]},${record.right.finished[1]})，`
      + `视差原/成=${record.disparity.original}/${record.disparity.finished}，颜色 rgba(${record.color.join(',')})`);
  }
  if (args.query) {
    const [qx, qy] = args.query.split(',').map(Number);
    console.log(`回查 (${qx},${qy})：`);
    console.log(JSON.stringify(queryMiddle(result.provenance, qx, qy), null, 2));
  }
};

try {
  main();
} catch (error) {
  console.error(`中稿工单失败：${error.message}`);
  process.exit(1);
}
