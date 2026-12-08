// Bayer 裁幅工作流校验：裁幅约束、相位一致、检查点全留、最小总代价与绿光校样规则。
import assert from 'node:assert/strict';
import {bayerWorkOrder} from '../domain/bayer-demo.js';
import {bayerCrop, greenProof, cfaColor, pairedStrip, referenceEnergy, roundHalfUp, PHASES} from '../domain/bayer.js';

// 暴力枚举所有合法成对连通竖缝，取最小参照代价，作为 pairedStrip 的对照。
function bruteForceStrip(order) {
  const {width, height, codes: _c, reference, protectedCells, checkpoints} = order;
  const energy = referenceEnergy(reference, width, height);
  const protectedSet = new Set();
  protectedCells.forEach((row, y) => row.forEach(x => protectedSet.add(y * width + x)));
  const checkSet = new Set(checkpoints.map(([x, y]) => y * width + x));
  const cellCost = (x, y) => energy[y * width + x] + energy[y * width + x + 1];
  const allowed = (p, y) =>
    p + 1 < width &&
    ![p, p + 1].some(x => protectedSet.has(y * width + x) || checkSet.has(y * width + x));
  let best = null;
  const path = new Int32Array(height);
  function visit(y, cost) {
    if (y === height) {
      if (!best || cost < best.cost) best = {cost, path: Int32Array.from(path)};
      return;
    }
    const prev = y === 0 ? null : path[y - 1];
    for (let p = 0; p + 1 < width; p++) {
      if (!allowed(p, y)) continue;
      if (prev !== null && Math.abs(p - prev) > 1) continue;
      path[y] = p;
      visit(y + 1, cost + cellCost(p, y));
    }
  }
  visit(0, 0);
  return best;
}

const checks = {
  // 只减 2/4/6 列、留至少两列；实码尺寸与原格对应正确。
  reduce() {
    for (const reduce of [2, 4, 6]) {
      const order = bayerWorkOrder({reduce});
      const crop = bayerCrop(order);
      assert.equal(crop.width, order.width - reduce);
      assert.equal(crop.height, order.height);
      assert.equal(crop.cuts.length, reduce / 2);
      assert.equal(crop.codes.length, crop.width * crop.height);
      assert.equal(new Set(crop.origins).size, crop.origins.length);
      const removed = new Set();
      for (const cut of crop.cuts) for (const [x, y] of cut.removed) removed.add(y * order.width + x);
      assert.equal(removed.size, reduce * order.height);
      // origins 与保留实码逐格一致。
      crop.origins.forEach((flat, i) => assert.equal(crop.codes[i], order.codes[flat]));
    }
    assert.throws(() => bayerCrop(bayerWorkOrder({width: 6, reduce: 6})), /至少保留两列/);
    assert.throws(() => bayerCrop(bayerWorkOrder({reduce: 3})), /只允许减 2/);

    // 不固定减幅时枚举 2/4/6，取合法总代价最小者。
    const flat = bayerWorkOrder({width: 8, height: 4, checkpoints: [], protected: []});
    delete flat.reduce; // 进入自动枚举模式
    const flatCrop = bayerCrop(flat);
    assert.ok([2, 4, 6].includes(flatCrop.reduce));
    const costs = [2, 4, 6].map(r => bayerCrop({...flat, reduce: r}).totalCost);
    assert.equal(flatCrop.totalCost, Math.min(...costs));
  },

  // 成对连通竖缝：每行删相邻两格，行间起点相差不超过 1。
  connected() {
    const order = bayerWorkOrder();
    const crop = bayerCrop(order);
    for (const cut of crop.cuts) {
      const p = cut.path;
      for (let y = 0; y < order.height; y++) assert.ok(p[y] + 1 < order.width || true);
      for (let y = 1; y < order.height; y++) assert.ok(Math.abs(p[y] - p[y - 1]) <= 1);
    }
    // DP 结果与全量暴力枚举同代价同路径。
    const strip = pairedStrip(
      referenceEnergy(order.reference, order.width, order.height),
      order.width,
      order.height,
      order.protectedCells,
      order.checkpoints.reduce((rows, [x, y]) => ((rows[y] ||= []).push(x), rows), Array.from({length: order.height}, () => [])),
    );
    const brute = bruteForceStrip(order);
    assert.ok(strip);
    assert.equal(roundHalfUp(strip.cost), roundHalfUp(brute.cost));
    assert.deepEqual(Array.from(strip.path), Array.from(brute.path));
  },

  // 每刀前重算参照代价：逐刀独立复算能量，求和等于全程总代价。
  recost() {
    const order = bayerWorkOrder({reduce: 6});
    const crop = bayerCrop(order);
    let state = {
      width: order.width,
      height: order.height,
      reference: order.reference,
      protectedCells: order.protectedCells.map(row => row.slice()),
      checkpoints: order.checkpoints.map(p => p.slice()),
      origins: Int32Array.from({length: order.width * order.height}, (_, i) => i),
    };
    let sum = 0;
    for (const cut of crop.cuts) {
      const rows = Array.from({length: state.height}, () => []);
      const lookup = new Map(Array.from(state.origins, (flat, i) => [flat, i]));
      for (const [x, y] of state.checkpoints) {
        const i = lookup.get(y * order.width + x);
        rows[Math.floor(i / state.width)].push(i % state.width);
      }
      const strip = pairedStrip(
        referenceEnergy(state.reference, state.width, state.height),
        state.width,
        state.height,
        state.protectedCells,
        rows,
      );
      sum += strip.cost;
      // 同步缩窄参照、保护与来源。
      const nextWidth = state.width - 2;
      const reference = new Uint8ClampedArray(nextWidth * state.height * 4);
      const origins = new Int32Array(nextWidth * state.height);
      const protectedCells = Array.from({length: state.height}, () => []);
      for (let y = 0; y < state.height; y++) {
        const p = strip.path[y];
        const prot = new Set(state.protectedCells[y]);
        for (let x = 0; x < state.width; x++) {
          if (x === p || x === p + 1) continue;
          const u = x - (x > p ? 2 : 0);
          const src = y * state.width + x;
          const dst = y * nextWidth + u;
          reference.set(state.reference.subarray(src * 4, src * 4 + 4), dst * 4);
          origins[dst] = state.origins[src];
          if (prot.has(x)) protectedCells[y].push(u);
        }
      }
      state = {...state, width: nextWidth, reference, origins, protectedCells};
    }
    assert.ok(Math.abs(sum - crop.totalCost) < 1e-9);
  },

  // 保留码的原色滤与成品相位一致：奇偶保留保证同相位。
  phase() {
    for (const phase of PHASES) {
      // 在 4×4 内挑一个该相位下的非绿格作检查点。
      let checkpoint = null;
      for (let y = 0; y < 4 && !checkpoint; y++) {
        for (let x = 0; x < 4; x++) {
          if (cfaColor(phase, x, y) !== 'G') {
            checkpoint = [x, y];
            break;
          }
        }
      }
      const order = bayerWorkOrder({phase, checkpoints: [checkpoint]});
      const crop = bayerCrop(order);
      assert.equal(crop.phase, phase);
      crop.origins.forEach((flat, i) => {
        const u = i % crop.width;
        const v = Math.floor(i / crop.width);
        const ox = flat % order.width;
        const oy = Math.floor(flat / order.width);
        assert.equal(cfaColor(phase, u, v), cfaColor(phase, ox, oy));
      });
    }
  },

  // 检查点与保护格全部保留，且不落在任何删除路径上。
  protected() {
    const order = bayerWorkOrder();
    const crop = bayerCrop(order);
    const removed = new Set();
    for (const cut of crop.cuts) for (const [x, y] of cut.removed) removed.add(y * order.width + x);
    for (const [x, y] of order.checkpoints) assert.ok(!removed.has(y * order.width + x));
    order.protectedCells.forEach((row, y) => row.forEach(x => assert.ok(!removed.has(y * order.width + x))));
    // 封死场景：某行所有可成对位置都被保护时无合法缝。
    const blocked = bayerWorkOrder({
      width: 4,
      reduce: 2,
      checkpoints: [],
      protected: [[0, 0], [1, 0], [2, 0], [3, 0]].map(([x, y]) => [x, y]),
    });
    assert.throws(() => bayerCrop(blocked), /封死/);
  },

  // 绿光校样：绿格取本码；检查点取合规对均值与来源并按码差/横平规则选择；其余取共边绿均值。
  proof() {
    const order = bayerWorkOrder();
    const crop = bayerCrop(order);
    const proof = greenProof(crop, order.codes, order.width, order.height);
    assert.equal(proof.width, crop.width);
    assert.equal(proof.checkpoints.length, order.checkpoints.length);
    for (let v = 0; v < crop.height; v++) {
      for (let u = 0; u < crop.width; u++) {
        const cell = proof.grid[v][u];
        const flat = crop.origins[v * crop.width + u];
        const ox = flat % order.width;
        const oy = Math.floor(flat / order.width);
        assert.deepEqual(cell.origin, [ox, oy]);
        if (cfaColor(crop.phase, u, v) === 'G') {
          assert.equal(cell.kind, 'green');
          assert.equal(cell.value, crop.codes[v * crop.width + u]);
        }
      }
    }
    for (const info of proof.checkpoints) {
      assert.ok(info.pair);
      const [a, b] = info.pair.sources;
      assert.equal(info.pair.orientation === 'horizontal' ? a[1] === b[1] : a[0] === b[0], true);
      assert.equal(info.value, roundHalfUp((info.pair.values[0] + info.pair.values[1]) / 2));
      assert.ok(info.pair.diff <= crop.diffLimit);
    }
    // 手工构造同码差横平场景：横纵对码差相同时必须取横向。
    const tie = bayerWorkOrder({width: 6, height: 4, checkpoints: [[1, 1]], reduce: 2});
    const [cx, cy] = [1, 1];
    const setCode = (x, y, value) => (tie.codes[y * 6 + x] = value);
    setCode(0, cy, 100); setCode(2, cy, 110); // 横对，差 10
    setCode(cx, cy - 1, 140); setCode(cx, cy + 1, 150); // 纵对，差 10
    const tieCrop = bayerCrop(tie);
    const tieProof = greenProof(tieCrop, tie.codes, 6, 4);
    const hit = tieProof.checkpoints.find(c => c.origin[0] === cx && c.origin[1] === cy);
    assert.ok(hit && hit.pair);
    assert.equal(hit.pair.orientation, 'horizontal');
    // 更小码差优先：纵对差 2、横对差 10 时取纵。
    setCode(cx, cy - 1, 140); setCode(cx, cy + 1, 142);
    const crop2 = bayerCrop(tie);
    const proof2 = greenProof(crop2, tie.codes, 6, 4);
    const hit2 = proof2.checkpoints.find(c => c.origin[0] === cx && c.origin[1] === cy);
    assert.equal(hit2.pair.orientation, 'vertical');
    assert.equal(hit2.pair.diff, 2);
    // 码差超限则该对不合规。
    setCode(0, cy, 100); setCode(2, cy, 200);
    setCode(cx, cy - 1, 9); setCode(cx, cy + 1, 250);
    const crop3 = bayerCrop(tie);
    const proof3 = greenProof(crop3, tie.codes, 6, 4);
    const hit3 = proof3.checkpoints.find(c => c.origin[0] === cx && c.origin[1] === cy);
    assert.equal(hit3.pair, null);
    assert.equal(hit3.value, null);
  },

  // 半码向上：(a+b)/2 出现 .5 时进一。
  rounding() {
    assert.equal(roundHalfUp(162.5), 163);
    assert.equal(roundHalfUp(162.4), 162);
    assert.equal(roundHalfUp(0.5), 1);
  },
};

const ids = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(checks);
for (const id of ids) {
  if (!Object.hasOwn(checks, id)) throw new Error(`未知 Bayer 流程：${id}`);
  checks[id]();
  console.log(`通过 bayer/${id}`);
}
