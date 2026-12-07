#!/usr/bin/env node
// CLI for the periodic-expansion work order.
//
//   node tools/expand-poster.js solve <workorder.json> [--out dir]
//       Reads the work order (poster path resolved relative to the JSON),
//       solves the constrained optimization, and writes into <out>
//       (default ./deliver): poster-expanded.png, solution.json,
//       provenance.json, verification.json, 交付报告.md.
//       On no feasible solution it writes WITHDRAWN.json and exits 2
//       ("无解撤下交件").
//
//   node tools/expand-poster.js verify <workorder.json> <solution.json> [--png file]
//       Re-runs the independent verifier; prints JSON; exits nonzero on failure.
//
//   node tools/expand-poster.js query <solution.json> <x> <y>
//       Query a finished cell -> original/copy + source coordinates.
//
//   node tools/expand-poster.js origin <provenance.json|solution.json> <originalId>
//       Query an original identity -> finished column/row.
import {readFileSync, writeFileSync, mkdirSync, existsSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodePng, encodePng} from '../expand/png.js';
import {solveExpansion, queryOutput, queryOriginal} from '../expand/solver.js';
import {verifySolution} from '../expand/verify.js';

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(here, '..');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const eq = key.indexOf('=');
      if (eq >= 0) flags[key.slice(0, eq)] = key.slice(eq + 1);
      else if (rest[i + 1] && !rest[i + 1].startsWith('--')) flags[key] = rest[++i];
      else flags[key] = true;
    } else positional.push(a);
  }
  return {command, positional, flags};
}

function loadWorkOrder(workorderPath) {
  const abs = resolve(workorderPath);
  const raw = JSON.parse(readFileSync(abs, 'utf8'));
  let image = null;
  if (raw.image?.data) {
    image = {width: raw.image.width, height: raw.image.height, data: new Uint8ClampedArray(raw.image.data)};
  } else if (raw.poster) {
    const posterPath = resolve(dirname(abs), raw.poster);
    if (!existsSync(posterPath)) throw new Error(`工单引用的海报不存在：${posterPath}`);
    image = decodePng(readFileSync(posterPath));
  } else if (raw.posterPath) {
    const posterPath = resolve(dirname(abs), raw.posterPath);
    image = decodePng(readFileSync(posterPath));
  }
  return {raw, image, abs};
}

function stripResult(result) {
  // Serialize-friendly view: keep mapping arrays as plain arrays, drop raster.
  return {
    feasible: result.feasible,
    format: result.format,
    tieBreak: result.tieBreak,
    sourceWidth: result.sourceWidth,
    sourceHeight: result.sourceHeight,
    width: result.width,
    height: result.height,
    period: result.period,
    sites: result.sites,
    choices: result.choices,
    rowCosts: result.rowCosts,
    objective: result.objective,
    insertionCount: result.insertionCount,
    seamCount: result.seamCount,
    seams: result.seams,
    overprint: result.overprint,
    mapping: {
      originIds: Array.from(result.mapping.originIds),
      kinds: Array.from(result.mapping.kinds),
      copySite: Array.from(result.mapping.copySite),
    },
    originalToOutput: Array.from(result.originalToOutput),
    targetsInferred: result.targetsInferred,
    workOrderSummary: result.workOrderSummary,
    diagnostics: result.diagnostics,
  };
}

function writeReportMd(outDir, wo, result, verification) {
  const lines = [];
  lines.push('# 周期底纹扩宽海报 — 交件报告');
  lines.push('');
  lines.push(`- 工单格式：${wo.format}`);
  lines.push(`- 海报原尺寸：${wo.width} × ${wo.height}；周期 P=${wo.period}；每行列插入处数 K=${wo.sites}`);
  lines.push(`- 成品尺寸：${result.width} × ${result.height}（每行列净增 ${wo.sites * wo.period} 列）`);
  lines.push(`- 相位约定：${wo.phaseConvention}（phaseOffset=${wo.phaseOffset}）；容差：[${wo.tolerance.join(', ')}]`);
  lines.push(`- 相位目标差来源：${result.targetsInferred ? '由海报周期相位中位数推断' : '工单显式提供'}`);
  lines.push(`- 接边偏差绝对值总和（目标函数，全局最优）：**${result.objective.toFixed(6)}**`);
  lines.push(`- 新增接边数：${result.seamCount}（每处 2 条）`);
  lines.push(`- 独立校验：${verification.ok ? '**全部通过**' : '**存在失败项**'}`);
  lines.push('');
  lines.push('## 各行来源首列（按插入处序）');
  lines.push('');
  lines.push('| 行 y | 来源首列 s₀…sₖ₋₁ | 该行接边代价 |');
  lines.push('|---:|---|---:|');
  result.choices.forEach((row, y) => {
    lines.push(`| ${y} | ${row.join(', ')} | ${result.rowCosts[y].toFixed(4)} |`);
  });
  lines.push('');
  lines.push('## 套印点绑定');
  lines.push('');
  lines.push('| 点 | 类型 | 原身份 | 原坐标 | 成图列 | 范围/锁定 | 满足 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const b of result.overprint) {
    const range = b.locked != null ? `锁定 ${b.locked}` : `[${b.range[0]}, ${b.range[1]}]`;
    lines.push(`| ${b.id} | ${b.kind} | ${b.identity ?? `orig#${b.originalId}`} | ${b.source ? b.source.join(',') : '-'} | ${b.finished ? b.finished.join(',') : '-'} | ${range} | ${b.satisfies ? '是' : '否'} |`);
  }
  lines.push('');
  lines.push('## 校验项');
  lines.push('');
  for (const c of verification.checks) lines.push(`- [${c.ok ? 'x' : ' '}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  lines.push('');
  lines.push('## 回查方式');
  lines.push('');
  lines.push('```sh');
  lines.push(`node tools/expand-poster.js query ${join(outDir, 'solution.json')} <成品x> <成品y>`);
  lines.push(`node tools/expand-poster.js origin ${join(outDir, 'provenance.json')} <原格id=y*W+x>`);
  lines.push('```');
  writeFileSync(join(outDir, '交付报告.md'), lines.join('\n'));
}

function cmdSolve(positional, flags) {
  const workorderPath = positional[0];
  if (!workorderPath) throw new Error('用法：solve <workorder.json> [--out dir]');
  const {raw, image, abs} = loadWorkOrder(workorderPath);
  const outDir = resolve(flags.out ?? join(workspaceRoot, 'deliver'));
  mkdirSync(outDir, {recursive: true});

  const result = solveExpansion(raw, {image});
  if (!result.feasible) {
    const withdrawn = {
      status: 'withdrawn',
      reason: '无解：按工单全部硬约束与容差未找到合格件，撤下交件。',
      workorder: abs,
      reasons: result.reasons,
      diagnostics: result.diagnostics ?? null,
      withdrawnAt: new Date().toISOString(),
    };
    writeFileSync(join(outDir, 'WITHDRAWN.json'), JSON.stringify(withdrawn, null, 2));
    console.error('撤下交件：未找到合格方案。');
    for (const r of result.reasons) console.error(`  - ${r}`);
    process.exitCode = 2;
    return;
  }

  const pngPath = join(outDir, 'poster-expanded.png');
  writeFileSync(pngPath, encodePng(result.image));
  const serialized = stripResult(result);
  writeFileSync(join(outDir, 'solution.json'), JSON.stringify(serialized, null, 2));
  const provenance = {
    format: 'periodic-expansion-provenance/1',
    sourceWidth: result.sourceWidth, sourceHeight: result.sourceHeight,
    width: result.width, height: result.height,
    originIds: serialized.mapping.originIds,
    kinds: serialized.mapping.kinds,
    copySite: serialized.mapping.copySite,
    originalToOutput: serialized.originalToOutput,
    note: 'originIds[成品格平索引] = 该成品格对应的原格 id（副本指向其来源原格）；kinds: 0=原格 1=副本。',
  };
  writeFileSync(join(outDir, 'provenance.json'), JSON.stringify(provenance));

  const verification = verifySolution(raw, serialized, result.image, {image});
  writeFileSync(join(outDir, 'verification.json'), JSON.stringify(verification, null, 2));
  writeReportMd(outDir, result.workOrderSummary, result, verification);

  console.log(`成品已写出：${pngPath} (${result.width}×${result.height})`);
  console.log(`目标函数（接边偏差总和，最小）= ${result.objective.toFixed(6)}；接边 ${result.seamCount} 条`);
  console.log(`独立校验：${verification.ok ? '全部通过 ✅' : '存在失败 ❌'}`);
  if (!verification.ok) {
    for (const c of verification.checks.filter((c) => !c.ok)) console.error(`  FAIL ${c.name}: ${c.detail}`);
    process.exitCode = 1;
  }
}

function cmdVerify(positional) {
  const [workorderPath, solutionPath] = positional;
  if (!workorderPath || !solutionPath) throw new Error('用法：verify <workorder.json> <solution.json> [--png file]');
  const {raw, image} = loadWorkOrder(workorderPath);
  const solution = JSON.parse(readFileSync(resolve(solutionPath), 'utf8'));
  let outputImage = null;
  const pngFlag = process.argv.includes('--png') ? process.argv[process.argv.indexOf('--png') + 1] : null;
  if (pngFlag) outputImage = decodePng(readFileSync(resolve(pngFlag)));
  else {
    const guess = join(dirname(resolve(solutionPath)), 'poster-expanded.png');
    if (existsSync(guess)) outputImage = decodePng(readFileSync(guess));
  }
  const verification = verifySolution(raw, solution, outputImage, {image});
  console.log(JSON.stringify(verification, null, 2));
  if (!verification.ok) process.exitCode = 1;
}

function cmdQuery(positional) {
  const [solutionPath, xStr, yStr] = positional;
  if (!solutionPath || xStr == null || yStr == null) throw new Error('用法：query <solution.json> <x> <y>');
  const solution = JSON.parse(readFileSync(resolve(solutionPath), 'utf8'));
  // Rebuild a minimal result shape expected by queryOutput.
  const result = {
    width: solution.width, height: solution.height, sourceWidth: solution.sourceWidth,
    mapping: {originIds: solution.mapping.originIds, kinds: solution.mapping.kinds, copySite: solution.mapping.copySite},
  };
  console.log(JSON.stringify(queryOutput(result, Number(xStr), Number(yStr)), null, 2));
}

function cmdOrigin(positional) {
  const [mapPath, idStr] = positional;
  if (!mapPath || idStr == null) throw new Error('用法：origin <provenance.json|solution.json> <originalId>');
  const map = JSON.parse(readFileSync(resolve(mapPath), 'utf8'));
  const result = {width: map.width, originalToOutput: map.originalToOutput};
  console.log(JSON.stringify(queryOriginal(result, Number(idStr)), null, 2));
}

const {command, positional, flags} = parseArgs(process.argv.slice(2));
try {
  if (command === 'solve') cmdSolve(positional, flags);
  else if (command === 'verify') cmdVerify(positional);
  else if (command === 'query') cmdQuery(positional);
  else if (command === 'origin') cmdOrigin(positional);
  else {
    console.log('周期底纹扩宽工单求解器');
    console.log('  solve  <workorder.json> [--out dir]');
    console.log('  verify <workorder.json> <solution.json> [--png file]');
    console.log('  query  <solution.json> <x> <y>');
    console.log('  origin <provenance.json> <originalId= y*W+x>');
    if (command) process.exitCode = 1;
  }
} catch (error) {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
}
