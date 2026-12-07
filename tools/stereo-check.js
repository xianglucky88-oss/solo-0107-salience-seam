#!/usr/bin/env node
// stereo 中稿流水线的确定性检查：
//  - 颜色算子已知向量
//  - PNG 编解码与滤波器
//  - 露出排序/落格/钉对约束的定点用例
//  - 随机小实例上与独立暴力枚举预言机对拍（含指定露出约束）
//  - CLI 端到端成功路径与无解保留旧件路径
// 运行：node tools/stereo-check.js   或   npm run check -- stereo

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { raster } from '../domain/raster.js';
import { energy } from '../domain/energy.js';
import {
  solveMiddleJob, rowOutcome, chooseWinner, queryMiddle, normalizeWorkOrder,
} from '../domain/stereo.js';
import { linearPremulMean, srgbToLinearChannel } from '../domain/stereo-color.js';
import { encodePng, decodePng, maskFromRgba } from './png.js';
import { buildDemoJob, constrainedOrder } from './stereo-demo.js';
import { spawnSync } from 'node:child_process';

const cliPath = resolve(dirname(fileURLToPath(import.meta.url)), 'stereo-job.js');
const checkPath = fileURLToPath(import.meta.url);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomRaster(rng, w, h) {
  const image = raster(w, h);
  for (let i = 0; i < w * h; i++) {
    image.data[i * 4] = Math.floor(rng() * 256);
    image.data[i * 4 + 1] = Math.floor(rng() * 256);
    image.data[i * 4 + 2] = Math.floor(rng() * 256);
    image.data[i * 4 + 3] = rng() < 0.1 ? 0 : 255;
  }
  return image;
}

function randomMask(rng, w, h, p = 0.12) {
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = rng() < p ? 1 : 0;
  return mask;
}

// 枚举一条眼稿上所有符合原规则的合法竖线（连通、不进保护格）。
function enumeratePaths(w, h, mask) {
  const paths = [];
  const walk = (y, x, path) => {
    path[y] = x;
    if (y === h - 1) { paths.push(Array.from(path)); return; }
    for (const next of [x - 1, x, x + 1]) {
      if (next >= 0 && next < w && !mask[(y + 1) * w + next]) walk(y + 1, next, path);
    }
  };
  for (let x = 0; x < w; x++) {
    if (!mask[x]) walk(0, x, new Int32Array(h));
  }
  return paths;
}

// 独立预言机：不调用 solver 的任何判定逻辑，自行枚举、过滤、排序。
export function oracle(instance) {
  const { left, right, maskLeft: maskL, maskRight: maskR, order } = instance;
  const H = left.height;
  const WL = left.width;
  const WR = right.width;
  const E_L = energy(left);
  const E_R = energy(right);
  const byRow = Array.from({ length: H }, () => []);
  order.pairs.forEach((p, i) => byRow[p.y].push({ ...p, index: i, l: p.left, r: p.right }));
  const pathsL = enumeratePaths(WL, H, maskL);
  const pathsR = enumeratePaths(WR, H, maskR);

  const evaluate = (pL, pR) => {
    const cellWinners = new Map();
    for (let y = 0; y < H; y++) {
      const a = pL[y];
      const b = pR[y];
      const rowCandidates = [];
      for (const p of byRow[y]) {
        const delL = a === p.l;
        const delR = b === p.r;
        if (delL !== delR) return null;
        if (p.pin && (delL || delR)) return null;
        if (delL && delR) { rowCandidates.push({ index: p.index, deleted: true }); continue; }
        if (p.pin && (a < p.l) !== (b < p.r)) return null;
        const ql = p.l - (p.l > a ? 1 : 0);
        const qr = p.r - (p.r > b ? 1 : 0);
        const cx = Math.floor((ql + qr) / 2);
        if (cx < 0 || cx >= order.width) return null;
        rowCandidates.push({ index: p.index, deleted: false, ql, qr, cx, y, d0: p.l - p.r });
      }
      const grouped = new Map();
      for (const c of rowCandidates) {
        if (c.deleted) continue;
        if (!grouped.has(c.cx)) grouped.set(c.cx, []);
        grouped.get(c.cx).push(c);
      }
      for (const [cx, list] of grouped) {
        let winner = list[0];
        for (const c of list.slice(1)) {
          if (c.d0 > winner.d0 || (c.d0 === winner.d0 && c.index < winner.index)) winner = c;
        }
        cellWinners.set(`${cx},${y}`, winner);
      }
      // 指定露出（pair.expose 或顶层 required 已在测试装配时归并到 expose）。
      // 直接遍历本行带 index 的配对副本，避免原始配对缺少 index 字段。
      for (const p of byRow[y]) {
        if (!p.expose) continue;
        const [gx] = p.expose.cell;
        const c = rowCandidates.find((item) => item.index === p.index);
        if (!c || c.deleted || c.cx !== gx) return null;
        const winner = cellWinners.get(`${gx},${y}`);
        if (!winner || winner.index !== p.index) return null;
      }
    }
    return { winners: cellWinners };
  };

  let best = null;
  for (const pL of pathsL) {
    for (const pR of pathsR) {
      const evaluated = evaluate(pL, pR);
      if (!evaluated) continue;
      let cost = 0;
      for (let y = 0; y < H; y++) cost += E_L[y * WL + pL[y]] + E_R[y * WR + pR[y]];
      const lex = [];
      for (let y = 0; y < H; y++) lex.push(pL[y], pR[y]);
      const candidate = { pL: Array.from(pL), pR: Array.from(pR), cost, lex, winners: evaluated.winners };
      if (!best
        || cost < best.cost - 1e-12
        || (Math.abs(cost - best.cost) <= 1e-12 && lexCompare(lex, best.lex) < 0)) {
        best = candidate;
      }
    }
  }
  return best;
}

function lexCompare(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function makeRandomOrder(rng, W, WR, H, withDirectives) {
  const pairs = [];
  for (let y = 0; y < H; y++) {
    const count = 1 + Math.floor(rng() * 2); // 每行 1~2 对
    const usedL = new Set();
    const usedR = new Set();
    for (let k = 0; k < count; k++) {
      let l;
      let r;
      do { l = Math.floor(rng() * W); } while (usedL.has(l));
      do { r = Math.floor(rng() * WR); } while (usedR.has(r));
      usedL.add(l); usedR.add(r);
      const pair = { y, left: l, right: r, pin: rng() < 0.25 };
      if (withDirectives && rng() < 0.35) {
        pair.expose = { cell: [Math.floor(rng() * W), y] };
      }
      pairs.push(pair);
    }
  }
  return { format: 'stereo-workorder/1', width: W, height: H, pairs };
}

function checkColor() {
  assert.deepEqual(linearPremulMean([255, 255, 255, 255], [255, 255, 255, 255]), [255, 255, 255, 255]);
  assert.deepEqual(linearPremulMean([0, 0, 0, 255], [0, 0, 0, 255]), [0, 0, 0, 255]);
  assert.deepEqual(linearPremulMean([255, 0, 0, 255], [255, 0, 0, 255]), [255, 0, 0, 255]);
  const half = linearPremulMean([255, 255, 255, 255], [0, 0, 0, 0]);
  assert.deepEqual(half, [255, 255, 255, 128]); // 透明眼零贡献，覆盖度取均值
  assert.ok(Math.abs(srgbToLinearChannel(128) - 0.21586) < 1e-4);
}

function crc32ForPng(buffer) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let c = 0xffffffff;
  for (const b of buffer) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// 按指定滤波器生成真实的滤波后扫描线（用于验证解码器反滤波）。
function pngWithFilters(image, filters) {
  const { width: w, height: h, data } = image;
  const bpp = 4; // 8 位 RGBA
  const stride = w * bpp;
  const raw = Buffer.alloc(h * (stride + 1));
  const originalRow = (y) => Buffer.from(data.subarray(y * stride, (y + 1) * stride));
  for (let y = 0; y < h; y++) {
    const filter = filters[y] ?? 0;
    const row = originalRow(y);
    const above = y > 0 ? originalRow(y - 1) : Buffer.alloc(stride);
    const out = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = above[i];
      const upLeft = i >= bpp ? above[i - bpp] : 0;
      let residual;
      switch (filter) {
        case 1: residual = row[i] - left; break;
        case 2: residual = row[i] - up; break;
        case 3: residual = row[i] - Math.floor((left + up) / 2); break;
        case 4: residual = row[i] - paethPredictor(left, up, upLeft); break;
        default: residual = row[i];
      }
      out[i] = residual & 0xff;
    }
    raw[y * (stride + 1)] = filter;
    out.copy(raw, y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw);
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length, 0);
    const tb = Buffer.from(type);
    const cd = Buffer.concat([tb, body]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32ForPng(cd), 0);
    return Buffer.concat([len, cd, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function checkPng() {
  const image = raster(5, 3);
  let v = 0;
  for (let i = 0; i < image.width * image.height; i++) {
    image.data.set([(v * 37) % 256, (v * 91) % 256, (v * 17) % 256, 255], i * 4);
    v++;
  }
  const decoded = decodePng(encodePng(image));
  assert.equal(decoded.width, 5);
  assert.equal(decoded.height, 3);
  assert.ok(Buffer.from(decoded.data).equals(Buffer.from(image.data)));

  // 手工构造带 filter 1（Sub）与 filter 4（Paeth）的 PNG，验证反滤波。
  const crafted = raster(4, 2);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) {
    crafted.data.set([x * 60 + y * 10, 40 + x * 20, y * 120 + 10, 255], (y * 4 + x) * 4);
  }
  const filtered = pngWithFilters(crafted, [1, 4]);
  const back = decodePng(filtered);
  assert.ok(Buffer.from(back.data).equals(Buffer.from(crafted.data)), 'PNG filter 1/4 解码不一致');
}

function checkWinnerAndPlacement() {
  // 最大有符号视差胜出；同视差平手依配对次序（index 小者），与数组遍历顺序无关。
  const winners = [
    { index: 2, deleted: false, disparityOriginal: -4 },
    { index: 0, deleted: false, disparityOriginal: 4 },
    { index: 1, deleted: false, disparityOriginal: 4 },
    { index: 3, deleted: true, disparityOriginal: 99 },
  ];
  assert.equal(chooseWinner(winners).index, 0); // #0 与 #1 同视差，配对次序 #0 靠前
  assert.equal(chooseWinner(winners.slice(0, 2)).index, 0); // #0 d=4 > #2 d=-4
  assert.equal(chooseWinner([
    { index: 5, deleted: false, disparityOriginal: 4 },
    { index: 2, deleted: false, disparityOriginal: 4 },
  ]).index, 2);

  // 定点落格：a=b=0 时两对成品均值同为格 2，高视差 #1 露出。
  const order = {
    format: 'stereo-workorder/1', width: 6, height: 1,
    pairs: [
      { index: 0, y: 0, l: 1, r: 5, pin: false, expose: null },
      { index: 1, y: 0, l: 5, r: 1, pin: false, expose: null },
    ],
    directives: [],
  };
  const outcome = rowOutcome({
    pairsAtRow: order.pairs, directivesAtRow: [], y: 0, a: 0, b: 0, gridWidth: 6, gridHeight: 1,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.winnerByCell.get(2).index, 1);
  const c0 = outcome.candidates[0];
  assert.deepEqual([c0.ql, c0.qr, c0.cx], [0, 4, 2]);
  const c1 = outcome.candidates[1];
  assert.deepEqual([c1.ql, c1.qr, c1.cx], [4, 0, 2]);
}

function checkRandomDifferential() {
  const rng = mulberry32(20261207);
  for (let seed = 0; seed < 200; seed++) {
    const W = 2 + Math.floor(rng() * 3);   // 2..4
    const WR = 2 + Math.floor(rng() * 3);
    const H = 2 + Math.floor(rng() * 4);   // 2..5
    const left = randomRaster(rng, W, H);
    const right = randomRaster(rng, WR, H);
    const maskL = randomMask(rng, W, H);
    const maskR = randomMask(rng, WR, H);
    const order = makeRandomOrder(rng, W, WR, H, seed % 2 === 0);
    const instance = { left, right, maskLeft: maskL, maskRight: maskR, order };
    const expected = oracle(instance);
    const result = solveMiddleJob(instance);

    if (!expected) {
      assert.equal(result.status, 'no-solution', `seed ${seed}: 预言机无解而 solver 有解`);
      continue;
    }
    assert.equal(result.status, 'ok', `seed ${seed}: solver 应找到解`);
    assert.deepEqual(Array.from(result.decision.pathLeft), expected.pL, `seed ${seed}: 左线不一致`);
    assert.deepEqual(Array.from(result.decision.pathRight), expected.pR, `seed ${seed}: 右线不一致`);
    assert.ok(Math.abs(result.decision.costTotal - expected.cost) < 1e-6, `seed ${seed}: 代价不一致`);

    // 用预言机的获胜表重建中稿像素，逐字节比对 solver 产物。
    const expectedMiddle = raster(order.width, H);
    for (const [key, winner] of expected.winners) {
      const [cx, y] = key.split(',').map(Number);
      const p = order.pairs[winner.index];
      const color = linearPremulMean(
        Array.from(left.data.subarray((y * W + p.left) * 4, (y * W + p.left) * 4 + 4)),
        Array.from(right.data.subarray((y * WR + p.right) * 4, (y * WR + p.right) * 4 + 4)),
      );
      expectedMiddle.data.set(color, (y * order.width + cx) * 4);
    }
    assert.ok(Buffer.from(result.middle.data).equals(Buffer.from(expectedMiddle.data)),
      `seed ${seed}: 中稿像素与独立重建不一致`);

    // 来源回查：每个露出格都能查到双方原坐标，且与决策路径一致。
    for (const [key, rec] of Object.entries(result.provenance.cells)) {
      const queried = queryMiddle(result.provenance, ...key.split(',').map(Number));
      assert.equal(queried, rec);
      const [cx, y] = key.split(',').map(Number);
      const winner = expected.winners.get(`${cx},${y}`);
      assert.equal(rec.pairIndex, winner.index);
      const p = order.pairs[winner.index];
      assert.deepEqual(rec.left.original, [p.left, y]);
      assert.deepEqual(rec.right.original, [p.right, y]);
    }
  }
}

function checkDirectiveRerouteAndRequiredForm() {
  // W=4,H=2：用确定性渐变图像让代价有结构；required 顶层写法强制第 0 行
  // 配对 #0 落在格 0 —— 只有 (a,b)=(0,0) 能让 (1,1) 的均值落格 0。
  const left = raster(4, 2);
  const right = raster(4, 2);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) {
    left.data.set([x * 50, y * 100, 0, 255], (y * 4 + x) * 4);
    right.data.set([0, x * 50, y * 100, 255], (y * 4 + x) * 4);
  }
  const order = {
    width: 4, height: 2,
    pairs: [
      { y: 0, left: 1, right: 1 },
      { y: 1, left: 3, right: 3, pin: true },
    ],
    required: [{ pair: 0, cell: [0, 0] }],
  };
  const result = solveMiddleJob({ left, right, order });
  assert.equal(result.status, 'ok', result.reason);
  assert.equal(result.decision.pathLeft[0], 0);
  assert.equal(result.decision.pathRight[0], 0);
  assert.equal(result.provenance.cells['0,0'].pairIndex, 0);
  // 钉对 #1 保留且视差 0 保持：第 1 行两侧删列必须同在坐标 3 的一侧。
  const y1a = result.decision.pathLeft[1];
  const y1b = result.decision.pathRight[1];
  assert.notEqual(y1a, 3);
  assert.notEqual(y1b, 3);
  assert.equal((y1a < 3), (y1b < 3));

  // 不可能的指定格（超出可达落格）→ 无解。
  const impossible = {
    width: 4, height: 1,
    pairs: [{ y: 0, left: 1, right: 1, expose: { cell: [3, 0] } }],
  };
  const noSolution = solveMiddleJob({ left: raster(4, 1), right: raster(4, 1), order: impossible });
  assert.equal(noSolution.status, 'no-solution');
}

function checkConstrainedExample() {
  const dir = mkdtempSync(join(tmpdir(), 'stereo-constrained-'));
  buildDemoJob(dir, constrainedOrder());
  const left = decodePng(readFileSync(join(dir, 'left.png')));
  const right = decodePng(readFileSync(join(dir, 'right.png')));
  const maskLeft = maskFromRgba(decodePng(readFileSync(join(dir, 'left-mask.png'))));
  const maskRight = maskFromRgba(decodePng(readFileSync(join(dir, 'right-mask.png'))));
  const rawOrder = JSON.parse(readFileSync(join(dir, 'order.json'), 'utf8'));

  const result = solveMiddleJob({ left, right, maskLeft, maskRight, order: rawOrder });
  assert.equal(result.status, 'ok', result.reason);

  // 把归一化后的指令（含顶层 required）翻译成预言机认识的 pair.expose 形式再对拍。
  const norm = normalizeWorkOrder(rawOrder, { height: left.height, widthL: left.width, widthR: right.width });
  const exposeByPair = new Map();
  for (const d of norm.directives) exposeByPair.set(d.pairIndex, { cell: d.cell });
  const oracleOrder = {
    width: norm.width,
    height: norm.height,
    pairs: norm.pairs.map((p) => ({
      y: p.y, left: p.l, right: p.r, pin: p.pin,
      expose: exposeByPair.get(p.index) ?? (p.expose ? { cell: p.expose.cell } : undefined),
    })),
  };
  const expected = oracle({ left, right, maskLeft, maskRight, order: oracleOrder });
  assert.ok(expected, '约束变体必须存在预言机可行解');
  assert.deepEqual(Array.from(result.decision.pathLeft), expected.pL, '约束变体左线非最优');
  assert.deepEqual(Array.from(result.decision.pathRight), expected.pR, '约束变体右线非最优');
  assert.equal(result.provenance.cells['8,0'].pairIndex, 0, '指定格 (8,0) 必须由配对 #0 露出');

  const run = runCli([dir]);
  assert.equal(run.status, 0, `约束变体 CLI 失败：\n${run.stdout}\n${run.stderr}`);
  const provenance = JSON.parse(readFileSync(join(dir, 'middle.provenance.json'), 'utf8'));
  assert.equal(provenance.status, 'ok');
  assert.equal(provenance.cells['8,0'].pairIndex, 0);
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', cwd });
}

function checkCliSuccess() {
  const dir = mkdtempSync(join(tmpdir(), 'stereo-cli-ok-'));
  buildDemoJob(dir);
  const run = runCli([dir]);
  assert.equal(run.status, 0, `CLI 成功路径退出码非 0：\n${run.stdout}\n${run.stderr}`);
  for (const name of ['middle.png', '中稿.png', 'middle.provenance.json', '中稿-来源.json', 'job-result.json', '工单结果.json']) {
    assert.ok(existsSync(join(dir, name)), `缺少产物 ${name}`);
  }
  const png = decodePng(readFileSync(join(dir, 'middle.png')));
  assert.deepEqual([png.width, png.height], [15, 8]);
  const provenance = JSON.parse(readFileSync(join(dir, 'middle.provenance.json'), 'utf8'));
  assert.equal(provenance.status, 'ok');
  assert.equal(Object.keys(provenance.cells).length, 10);
  const query = runCli([dir, '--query', '7,2']);
  assert.equal(query.status, 0, query.stderr);
  assert.match(query.stdout, /"pairIndex": 4/); // (7,2) 由高视差配对 #4 露出
}

function checkCliFallback() {
  const dir = mkdtempSync(join(tmpdir(), 'stereo-cli-no-'));
  const left = raster(4, 2);
  const right = raster(4, 2);
  for (let i = 0; i < 8; i++) {
    left.data.set([10 + i, 20, 30, 255], i * 4);
    right.data.set([30, 20, 10 + i, 255], i * 4);
  }
  writeFileSync(join(dir, 'left.png'), encodePng(left));
  writeFileSync(join(dir, 'right.png'), encodePng(right));
  const old = raster(4, 2);
  for (let i = 0; i < 8; i++) old.data.set([101, 102, 103, 255], i * 4);
  const oldBytes = encodePng(old);
  writeFileSync(join(dir, 'middle-old.png'), oldBytes);
  const order = {
    width: 3, height: 2,
    pairs: [{ y: 0, left: 1, right: 1, expose: { cell: [2, 0] } }], // 可达 cx 仅 0/1，格 2 不可达
  };
  writeFileSync(join(dir, 'order.json'), JSON.stringify(order));
  const run = runCli([dir]);
  assert.equal(run.status, 0, `无解分支应正常收尾：\n${run.stdout}\n${run.stderr}`);
  const delivered = readFileSync(join(dir, 'middle.png'));
  assert.ok(Buffer.from(delivered).equals(Buffer.from(oldBytes)), '无解时必须原样保留旧件字节');
  const report = JSON.parse(readFileSync(join(dir, 'job-result.json'), 'utf8'));
  assert.equal(report.status, 'no-solution');
  assert.equal(report.keptOld, true);
}

export function runStereoChecks() {
  const groups = [
    ['颜色线性预乘均值', checkColor],
    ['PNG 编解码与滤波', checkPng],
    ['露出排序与落格定点', checkWinnerAndPlacement],
    ['随机实例对拍暴力预言机', checkRandomDifferential],
    ['指定露出改线与无解判定', checkDirectiveRerouteAndRequiredForm],
    ['CLI 成功端到端', checkCliSuccess],
    ['约束改线变体对拍预言机', checkConstrainedExample],
    ['CLI 无解保留旧件', checkCliFallback],
  ];
  for (const [name, fn] of groups) {
    fn();
    console.log(`通过 stereo · ${name}`);
  }
  console.log('stereo 全部检查通过。');
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === checkPath;
if (isDirectRun) {
  runStereoChecks();
}
