import {mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodePng, decodePng} from '../domain/recovery/png.js';
import {createLedger, loadLedger, crop, verify, confirmRound} from '../domain/recovery/ledger.js';
import {restore} from '../domain/recovery/restore.js';
import {queryProduct, inspectLedger} from '../domain/recovery/query.js';
import {fingerprintBytes} from '../domain/recovery/identity.js';

const here = dirname(fileURLToPath(import.meta.url));
const work = resolve(here, '../.recovery-check');
rmSync(work, {recursive: true, force: true});
mkdirSync(work, {recursive: true});

const W = 12, H = 6;
function sourceImage() {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const at = (y * W + x) * 4;
      data.set([(x * 19) & 255, (y * 37) & 255, (x * 7 + y * 11) & 255, 255], at);
    }
  }
  return {width: W, height: H, data};
}

const checks = [];
function test(id, fn) { checks.push({id, fn}); }
const assert = (condition, message) => { if (!condition) throw new Error(message); };

test('png-roundtrip', () => {
  const image = sourceImage();
  const png = encodePng(image);
  const back = decodePng(png);
  assert(back.width === W && back.height === H, 'PNG 往返尺寸不符。');
  assert(Buffer.compare(Buffer.from(back.data), Buffer.from(image.data)) === 0, 'PNG 往返像素不符。');
});

test('crop-ledger-and-fingerprints', () => {
  const image = sourceImage();
  const png = encodePng(image);
  writeFileSync(`${work}/source.png`, png);
  let ledger = createLedger(image, png);
  let raster = image, bytes = png;

  const first = crop(ledger, 'x', 3, 2, raster, bytes);
  writeFileSync(`${work}/step1.png`, first.png);
  assert(first.png.length && ledger.tip.width === W - 2, '第一次裁幅后宽度错误。');
  assert(first.event.boundary.left === 'col:2' && first.event.boundary.right === 'col:5',
    '旧裁线两侧身份登记错误。');
  assert(first.event.cells['4,0'].length === 4, '附件未保存所删原像素颜色。');

  raster = decodePng(first.png); bytes = first.png;
  const second = crop(ledger, 'x', 6, 1, raster, bytes);
  writeFileSync(`${work}/step2.png`, second.png);
  assert(ledger.tip.width === W - 3, '第二次裁幅后宽度错误。');
  // 首刀删掉 col3-4 后序列为 0,1,2,5,6,7,8...；再删 col6 时两侧身份是 col5 与 col7。
  assert(second.event.boundary.left === 'col:5' && second.event.boundary.right === 'col:7',
    '第二条裁线两侧身份错误。');

  const held = new Set();
  ledger.events.filter(e => e.kind === 'crop').forEach(e => Object.keys(e.cells).forEach(k => held.add(k)));
  assert(held.size < W * H, '附件不得保存完整原稿。');

  const check = verify(ledger, decodePng(second.png), second.png);
  assert(check.ok, `干净成品校验应通过：${check.failures.join(';')}`);
  writeFileSync(`${work}/ledger.json`, JSON.stringify(ledger, null, 2));
});

test('equal-size-tamper-detected', () => {
  const ledger = loadLedger(`${work}/ledger.json`);
  const goodPng = readFileSync(`${work}/step2.png`);
  const raster = decodePng(goodPng);
  raster.data[0] = raster.data[0] === 0 ? 1 : 0; // 等尺寸改一个像素
  const tamperedPng = encodePng(raster);
  const check = verify(ledger, decodePng(tamperedPng), tamperedPng);
  assert(!check.ok && check.failures.some(f => f.includes('字节指纹') || f.includes('原稿语义指纹')),
    '等尺寸像素篡改必须被发现。');
  const good = verify(ledger, decodePng(goodPng), goodPng);
  assert(good.ok, '未篡改成品复验失败。');
});

test('minimum-restore-and-whole-lines', () => {
  const ledger = loadLedger(`${work}/ledger.json`);
  const png = readFileSync(`${work}/step2.png`);
  const raster = decodePng(png);

  // 缺口：col3-4（12 格，两侧 col2|col5）；col6（6 格，两侧 col5|col7）。
  // 组 G1 只在第一条线标 3 个成员、下限 3：补第一条整条线即满足；
  // 若只补第二条线（6 格）组内 0 格、不达标，因此最小解是 12 格整线而非两条 18 格。
  const plan = {groups: [{id: 'G1', floor: 3, cells: [
    [3, 0], [4, 1], [4, 3],
  ]}]};
  const result = restore(ledger, plan, raster, png);
  assert(result.ok, `最小补回应有解：${result.reason}`);
  assert(result.solution.totalCells === 12, `应只补 12 格，实际 ${result.solution.totalCells}。`);
  assert(result.solution.strips.length === 1, '应只接回一条整条旧线。');
  assert(result.event.restoredCells === 12, '补回事件像素计数错误。');
  assert(ledger.tip.width === W - 1, '补回两列后宽度应恢复 1。');
  writeFileSync(`${work}/restored.png`, result.png);
  writeFileSync(`${work}/ledger.json`, JSON.stringify(ledger, null, 2));

  const back = verify(ledger, decodePng(result.png), result.png);
  assert(back.ok, '补回成品校验失败。');

  // 补回后同轮再裁必须拒绝
  let blocked = false;
  try { crop(ledger, 'x', 0, 1, decodePng(result.png), result.png); }
  catch { blocked = true; }
  assert(blocked, '补后再裁未另起一轮时必须拒绝。');
});

test('forbidden-point-and-no-solution-keeps-current', () => {
  // 独立台账：只裁出一条缺口 col3-4，再用禁露点封死该整条线 => 无解且现稿不变。
  const image = sourceImage();
  const png = encodePng(image);
  const ledger = createLedger(image, png);
  const cut = crop(ledger, 'x', 3, 2, image, png);
  const raster = decodePng(cut.png);
  const before = ledger.tip.pngFingerprint;
  const plan = {forbidden: [[3, 2]], groups: [{id: 'G1', floor: 1, cells: [[3, 0]]}]};
  const result = restore(ledger, plan, raster, cut.png);
  assert(result.ok === false, '禁露阻断时应无解。');
  assert(fingerprintBytes(cut.png) === before, '无解时现稿指纹不得变化。');
  assert(ledger.rounds[0].restored !== true, '无解补回不得标记轮次已补回。');
  assert(ledger.events.length === 1, '无解补回不得写入任何事件。');
  const stillValid = verify(ledger, raster, cut.png);
  assert(stillValid.ok, '无解保留现稿后台账仍须可复验。');
});

test('cell-events-delete-restore-delete', () => {
  const ledger = loadLedger(`${work}/ledger.json`);
  const chain = ledger.cellEvents['3,0'];
  assert(chain.length === 2 && chain[0].action === 'delete' && chain[1].action === 'restore',
    '逐格事件链未记录先删后补。');
  // 确认轮次后另起一轮，再把 col3 裁掉，形成 删-补-删 独立事件。
  confirmRound(ledger);
  const png = readFileSync(`${work}/restored.png`);
  const raster = decodePng(png);
  const again = crop(ledger, 'x', 3, 1, raster, png);
  const chain2 = ledger.cellEvents['3,0'];
  assert(chain2.length === 3
    && chain2.map(e => e.action).join(',') === 'delete,restore,delete',
    '同一格必须可独立复验先删、补回、再删。');
  assert(ledger.rounds.length === 2 && ledger.rounds[1].axis === 'x', '补后再裁应另起一轮。');
  // 补回后再裁形成新裁线：此时 col3 的两侧身份是 col2 与 col4，按原像素身份登记为新线；
  // 而被补回闭合的旧线 col2|col5 保留 open->close 历史，可独立复验。
  const oldLine = ledger.cutLines.find(item => item.key === 'col:2|col:5');
  const reopened = ledger.cutLines.find(item => item.key === 'col:2|col:4');
  assert(oldLine && oldLine.history.map(h => h.action).join(',') === 'open,close',
    '被补回的旧裁线须保留开启后闭合的独立事件历史。');
  assert(reopened && reopened.history.at(-1).action === 'open',
    '补回后形成的新裁线须按对应的原像素身份写入附件。');
  // 每个事件都带可独立复验的哈希。
  assert(ledger.events.every(e => /^[0-9a-f]{64}$/.test(e.hash)), '事件哈希链不完整。');
  writeFileSync(`${work}/ledger.json`, JSON.stringify(ledger, null, 2));
  writeFileSync(`${work}/step3.png`, again.png);
});

test('cross-axis-needs-new-round', () => {
  const ledger = loadLedger(`${work}/ledger.json`);
  const png = readFileSync(`${work}/step3.png`);
  const raster = decodePng(png);
  let blocked = false;
  try { crop(ledger, 'y', 0, 1, raster, png); } catch { blocked = true; }
  assert(blocked, '活动轮次同轴，跨轴裁幅必须先确认。');
  confirmRound(ledger);
  const yCrop = crop(ledger, 'y', 1, 1, raster, png);
  assert(yCrop.event.axis === 'y' && ledger.rounds.at(-1).axis === 'y', '确认后应能开 y 轴新一轮。');
  assert(ledger.tip.height === H - 1, 'y 轴裁幅高度错误。');
  writeFileSync(`${work}/final.png`, yCrop.png);
  writeFileSync(`${work}/ledger.json`, JSON.stringify(ledger, null, 2));
});

test('query-original-coordinates-and-inspection', () => {
  const ledger = loadLedger(`${work}/ledger.json`);
  const png = readFileSync(`${work}/final.png`);
  const raster = decodePng(png);
  const check = verify(ledger, raster, png);
  assert(check.ok, '最终成品校验失败。');
  const byProduct = queryProduct(ledger, raster, 0, 0);
  const hit = byProduct.cells[0];
  // x 轴删过列后现存首列仍是 col0；y 轴删了 row1，成品 (0,0) 对应原稿 (0,0)。
  assert(hit.original.x === 0 && hit.original.y === 0, '成品位置反查原坐标错误。');
  assert(hit.color.length === 4, '成品颜色查询失败。');
  const byOriginal = queryProduct(ledger, raster, null, null, 3, 0);
  assert(byOriginal.cells[0].present === false
    && byOriginal.cells[0].events.at(-1).action === 'delete', '已删原坐标查询状态错误。');
  const summary = inspectLedger(ledger);
  assert(summary.attachmentHoldsWholeOriginal === false, '检查器必须能证明附件不含完整原稿。');
  assert(summary.cutLines.some(line => line.history.length >= 2), '新裁线应按原像素身份持续登记。');
});

test('adjacency-blocks-partial-hole', () => {
  // 新建小台账：先裁中间两列，再尝试在两侧身份不相邻时补回（通过伪造缺口顺序不可能发生，
  // 改为验证求解器只接回当前真实相邻的整条线）。
  const image = sourceImage();
  const png = encodePng(image);
  const ledger = createLedger(image, png);
  const a = crop(ledger, 'x', 2, 1, image, png);       // 删 col2
  let raster = decodePng(a.png);
  const b = crop(ledger, 'x', 3, 1, raster, a.png);   // 删 col3
  raster = decodePng(b.png);
  // floor 0：下限天然满足，最小解是补 0 条；为验证“接回只选当前相邻整线且补得最少”，
  // 用一个仅落在可直接接回的外层 col3 上的候选组，下限 1，求解器应只补这一条 6 格整线。
  const plan = {groups: [{id: 'G', floor: 1, cells: [[3, 0]]}]};
  const result = restore(ledger, plan, raster, b.png);
  assert(result.ok && result.solution.strips[0] === 'col:1|col:4',
    '嵌套裁幅后只允许接回当前两侧相邻的最外层旧线。');
  assert(result.solution.totalCells === 6, '必须按整条旧线补，不允许半线/孔洞。');
  assert(result.solution.strips.length === 1, '最小补回不得顺带接回第二条整线。');
  assert(ledger.rounds[0].restored === true, '接回应落在当前活动轮次。');
});

let failed = 0;
for (const {id, fn} of checks) {
  try {
    fn();
    console.log(`通过 ${id}`);
  } catch (error) {
    failed += 1;
    console.error(`失败 ${id}: ${error.message}`);
  }
}
if (failed) process.exit(1);
console.log(`全部 ${checks.length} 项恢复台账检查通过。`);
