// 合订本摊平裁缺扫的命令行入口：读取工单 JSON，产出实裁 PNG 与来源报告。
// 工单结构：{ source: 可选内置素材尺寸, flattenWidth, targetWidth, rulers, protect, missing }
// 用法：node tools/bundle-cli.js <workorder.json> <out.png> [report.json]
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {raster, put} from '../domain/raster.js';
import {protection} from '../domain/mask.js';
import {bundle} from '../domain/bundle.js';
import {bundleReport, inspectKept, inspectRemoved, inspectSeam} from '../domain/bundleReport.js';
import {encodePng} from '../domain/png.js';

export function runBundle(order) {
  const height = order.rulers.length;
  const sourceWidth = order.sourceWidth ?? Math.ceil(Math.max(...order.rulers.map(r => r[r.length - 1])));
  const image = raster(sourceWidth, height);
  const protect = protection(sourceWidth, height);
  const missing = new Uint8Array(sourceWidth * height);
  if (order.paint) for (const {x, y, color} of order.paint) put(image, x, y, color);
  if (order.protect) for (const i of order.protect) protect[i] = 1;
  if (order.missing) for (const i of order.missing) missing[i] = 1;
  const result = bundle(image, protect, missing, order);
  return {image, protect, missing, result};
}

function main() {
  const [, , orderPath, pngPath, reportPath] = process.argv;
  if (!orderPath || !pngPath) throw new Error('用法：node tools/bundle-cli.js <workorder.json> <out.png> [report.json]');
  const order = JSON.parse(readFileSync(resolve(orderPath), 'utf8'));
  const {result} = runBundle(order);
  if (!result.ok) {
    console.log(JSON.stringify({ok: false, blocked: result.blocked, reason: result.reason, flat: result.flat}, null, 2));
    process.exitCode = 2;
    return;
  }
  writeFileSync(resolve(pngPath), encodePng(result.cut.image));
  const report = bundleReport(result);
  if (reportPath) writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    ok: true, png: pngPath, actual: report.actual, cost: report.cost,
    seams: report.seams.length, removed: report.removed.length, missing: report.missing,
    keptSample: inspectKept(result.cut, 0, 0), removedSample: inspectRemoved(result.cut)[0],
    seamSample: inspectSeam(result.cut, 0)[0],
  }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
