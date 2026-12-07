#!/usr/bin/env node
// 命令行：
//   node cli.js solve <bundle.json> [outDir]      求解并写出三件成品与报告
//   node cli.js verify <bundle.json> <outDir>     重开三件逐格复验
//   node cli.js demo <kind> <dataDir>             生成演示数据
import path from 'node:path';
import { runPipeline } from './pipeline.js';
import { verifyArtifacts } from './verify.js';
import { generateScenario } from './demo.js';

const [, , cmd, ...args] = process.argv;

if (cmd === 'solve') {
  const [bundlePath, outDir = path.join(path.dirname(bundlePath), '..', 'out', path.basename(path.dirname(bundlePath)))] = args;
  const result = runPipeline(path.resolve(bundlePath), { outDir: path.resolve(outDir) });
  console.log(JSON.stringify(result.report ?? result, null, 2));
} else if (cmd === 'verify') {
  const [bundlePath, outDir] = args;
  const result = verifyArtifacts(path.resolve(bundlePath), path.resolve(outDir));
  console.log(JSON.stringify({ ok: result.ok, failures: result.failures, dimensions: result.dimensions, status: result.status }, null, 2));
  process.exitCode = result.ok ? 0 : 1;
} else if (cmd === 'demo') {
  const [kind, dataDir] = args;
  const file = generateScenario(kind, path.resolve(dataDir));
  console.log(file);
} else {
  console.error('用法: cli.js <solve|verify|demo> ...');
  process.exit(2);
}
