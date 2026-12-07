#!/usr/bin/env node
// Glyph shrink-crop solver CLI.
//
//   node tools/glyph-crop.js [instance] [--target WxH] [--cell N] [--out DIR]
//
// instance may be:
//   - a JSON glyph-grid document (see examples/glyph-demo.json)
//   - a plain-text grid (# 墨, . 白, P 针; optional header `# target: WxH`)
//   - a PNG raster (each logical 墨格 is --cell pixels, the 原墨格字号)
// With no instance argument the built-in examples/glyph-demo.json is solved.
//
// Outputs (default ./glyph-output): answer.json, crop.png, trace.png, grid.txt.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { parseInstanceJson, parseGridText, parseWH, rasterToGridSpec, makeInstance } from '../domain/glyph/model.js';
import { decodePng } from '../domain/glyph/png.js';
import { solve } from '../domain/glyph/solve.js';
import { writeArtifacts } from '../domain/glyph/render.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

function parseArgs(argv) {
  const args = { positional: [], target: null, cell: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' || a === '-t') args.target = parseWH(argv[++i]);
    else if (a.startsWith('--target=')) args.target = parseWH(a.slice('--target='.length));
    else if (a === '--cell' || a === '-c') args.cell = Number(argv[++i]);
    else if (a.startsWith('--cell=')) args.cell = Number(a.slice('--cell='.length));
    else if (a === '--out' || a === '-o') args.out = resolve(argv[++i]);
    else if (a.startsWith('--out=')) args.out = resolve(a.slice('--out='.length));
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('-')) throw new Error(`未知参数：${a}`);
    else args.positional.push(a);
  }
  return args;
}

const HELP = `留形裁幅 · 小字缩画幅求解器

用法:
  node tools/glyph-crop.js [实例文件] [选项]

实例格式:
  .json   { "cell": 12, "target": {"width":14,"height":9}, "grid": ["..#..", ...] }
          字符: # 墨格  . 白格  P 白腔中的针 (也可用 pins:[{x,y,id}] 显式标注)
  .txt    同样的字符网格；目标可写在首行 '# target: 14x9' 或用 --target
  .png    位图原图；用 --cell 指定原墨格字号(每格像素边长)，按块心分类

选项:
  -t, --target WxH   覆盖目标宽高
  -c, --cell N        PNG 输入的墨格字号(像素)，JSON 输入时覆盖 cell
  -o, --out DIR      产物目录 (无参内置示例默认 glyph-output/；
                     显式实例默认 glyph-output/<实例名>/)
  -h, --help          显示帮助

裁决:
  输入触发 针落外白 / 同腔两针 / 标记腔共边接触多字 时退出码 2 并写 rejection.json。
  无可行裁序时退出码 1；成功退出码 0。
`;

function loadInstance(path, args) {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`找不到实例文件：${abs}`);
  if (abs.endsWith('.png')) {
    const image = decodePng(readFileSync(abs));
    const cell = args.cell ?? 12;
    const spec = rasterToGridSpec(image, cell);
    if (!args.target) throw new Error('PNG 输入需要用 --target WxH 给出目标宽高。');
    spec.target = args.target;
    return makeInstance({ ...spec, name: path.split('/').pop() });
  }
  const text = readFileSync(abs, 'utf8');
  if (abs.endsWith('.txt')) return parseGridText(text, { target: args.target, cell: args.cell, name: path.split('/').pop() });
  const inst = parseInstanceJson(text);
  if (args.target) inst.target = args.target;
  if (Number.isInteger(args.cell) && args.cell > 0) inst.cell = args.cell;
  return inst;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(HELP); return; }
  const explicit = args.positional[0];
  const input = explicit ?? join(root, 'examples', 'glyph-demo.json');
  // No argument -> canonical glyph-output/ for the built-in demo. Explicit
  // inputs get their own glyph-output/<stem>/ unless --out is given.
  const outDir = args.out
    ?? (explicit ? join(root, 'glyph-output', input.split('/').pop().replace(/\.[^.]+$/, '')) : join(root, 'glyph-output'));
  const inst = loadInstance(input, args);
  process.stdout.write(`实例 ${inst.name}：原网格 ${inst.width}×${inst.height}，字号 ${inst.cell}px，目标 ${inst.target.width}×${inst.target.height}；针 ${inst.pinDefs.length} 枚。\n`);

  const result = solve(inst);

  if (result.status === 'rejected') {
    writeArtifacts(result, outDir);
    for (const r of result.reasons) console.error(`退单 [${r.code}] ${r.message}`);
    console.error(`已写出裁决到 ${outDir}/rejection.json`);
    process.exitCode = 2;
    return;
  }
  if (result.status !== 'ok') {
    console.error(`无可行方案：${result.message ?? result.status}`);
    if (result.verification) for (const e of result.verification.errors) console.error(`  - [${e.code}] ${e.message}`);
    process.exitCode = 1;
    return;
  }

  const { answer } = writeArtifacts(result, outDir);
  console.log(`裁决通过：模式 ${result.mode}，搜索节点 ${result.stats?.nodes ?? '-'}。`);
  console.log(`目标 ${answer.output.width}×${answer.output.height}，共 ${answer.objective.cutCount} 刀（竖 ${answer.cuts.filter(c => c.axis === 'x').length} / 横 ${answer.cuts.filter(c => c.axis === 'y').length}）。`);
  console.log(`首要目标 少删墨：删除墨格 ${answer.objective.inkDeleted}（总删格 ${inst.width * inst.height - answer.output.width * answer.output.height}）。`);
  console.log(`次优目标 逐刀图像代价和：${answer.objective.costSum.toFixed(3)}。`);
  for (const c of answer.cuts) {
    console.log(`  第 ${c.index + 1} 刀 ${c.axis === 'x' ? '竖' : '横'}：删墨 ${c.inkDeleted}，代价 ${c.imageCost.toFixed(2)}，路径 ${JSON.stringify(c.path)}`);
  }
  console.log('\n成品网格（# 墨  . 白  P 针）：');
  console.log(answer.output.grid.join('\n'));
  console.log(`\n产物已写入 ${outDir}：answer.json / crop.png / trace.png / grid.txt`);
}

try {
  main();
} catch (error) {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
}
