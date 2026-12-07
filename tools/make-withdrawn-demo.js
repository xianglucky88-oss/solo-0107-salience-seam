// Builds a tiny work order that has NO feasible solution and runs the same
// CLI path, producing task-infeasible/workorder.json and
// deliver-withdrawn/WITHDRAWN.json as the documented "无解撤下交件" artifact.
// The impossible condition: original cell (0,0) can never shift (every source
// segment starts at s>=0 and its copy is inserted after column s+P-1>=P-1),
// yet the work order locks that bound identity to finished column 5 with P=8.
import {writeFileSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const dir = resolve(root, 'task-infeasible');
mkdirSync(dir, {recursive: true});

const W = 10, H = 4, P = 8;
const data = [];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    // Uniform shading => every phase target difference is 0 and seams are exact.
    data.push(206, 190, 158, 255);
  }
}
const workorder = {
  format: 'periodic-expansion-workorder/1',
  title: '无解演示工单（锁定列不可达）',
  width: W, height: H, period: P, sites: 1,
  phaseConvention: 'zero', phaseOffset: 0,
  tolerance: 0,
  phaseTargets: Array.from({length: P}, () => [0, 0, 0, 0]),
  copyableDomains: Array.from({length: H}, () => [[0, W - 1]]),
  forbiddenStrokes: [],
  forbiddenCells: [],
  overprint: [
    {id: 'LOCK-IMPOSSIBLE', source: [0, 0], locked: 5},
  ],
  tieBreak: 'lexicographic',
  image: {width: W, height: H, data},
  note: '原格 (0,0) 在任何合法插入下都只能落在成图第 0 列；锁定第 5 列无解。',
};
writeFileSync(resolve(dir, 'workorder.json'), JSON.stringify(workorder, null, 2));
console.log(`已写出 ${resolve(dir, 'workorder.json')}`);
console.log('运行：node tools/expand-poster.js solve task-infeasible/workorder.json --out deliver-withdrawn');
