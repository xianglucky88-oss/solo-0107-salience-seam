import {energy} from './energy.js';
import {minCostFlow} from './flow.js';

// 在固定的未裁摊平图上一次性求 k 条贯通裁线：
// 每行恰好取 k 个互异格，相邻行列号至多偏 1，线间无交叉重叠，受保护格不可取，覆盖全部缺采。
// 总代价取自同一张摊平图的现有能量（缺采为透明黑，能量按既有规则计算）。

export function solveSeams(flat, targetWidth) {
  const {image, protect, missing, cells: width, height} = flat;
  const k = width - targetWidth;
  if (!Number.isInteger(targetWidth) || targetWidth < 2 || k < 0)
    throw new Error('目标宽度须为 2 到摊平宽度之间的整数。');
  if (k === 0) return {seams: [], cost: 0, coveredMissing: 0, totalMissing: countMissing(missing), blocked: null};

  const values = energy(image);
  // 每条缝至多经过 height 格且各格只可用一次，全部缝的能量上界为各格能量绝对值之和。
  // 取其上界 +1 作支配性惩罚：多覆盖一个缺采永远优于任何能量差异，先最大化覆盖，再最小化能量。
  const absSum = values.reduce((sum, v) => sum + Math.abs(v), 0);
  const penalty = absSum + 1;
  const totalMissing = countMissing(missing);

  // 直接撞保护：存在整行被保护封死，连一条贯通线都无法通过。
  for (let y = 0; y < height; y++) {
    let open = 0;
    for (let x = 0; x < width; x++) if (!protect[y * width + x]) open++;
    if (open < 1) return {blocked: 'protection', reason: `第 ${y} 行整行受保护，无贯通裁线。`, totalMissing};
  }

  // 节点：每格拆 in/out；首尾附加超级源、汇。
  const inNode = (y, x) => (y * width + x) * 2;
  const outNode = (y, x) => inNode(y, x) + 1;
  const source = width * height * 2, sink = source + 1, count = sink + 1;
  const edges = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * width + x;
    if (!protect[at]) {
      const fee = values[at] + (missing[at] ? -penalty : 0);
      edges.push({from: inNode(y, x), to: outNode(y, x), capacity: 1, cost: fee});
    }
    if (y === 0) edges.push({from: source, to: inNode(y, x), capacity: 1, cost: 0});
    if (y === height - 1) edges.push({from: outNode(y, x), to: sink, capacity: 1, cost: 0});
    if (y + 1 < height) for (const dx of [-1, 0, 1]) {
      const nx = x + dx;
      if (nx < 0 || nx >= width || protect[(y + 1) * width + nx]) continue;
      edges.push({from: outNode(y, x), to: inNode(y + 1, nx), capacity: 1, cost: 0});
    }
  }

  const flow = minCostFlow({count, source, sink, edges}, k);
  if (!flow.feasible)
    return {blocked: 'unreachable', reason: `可避开保护的裁线无法在相邻行至多偏一格的约束下接续 ${k} 条。`, totalMissing};

  // 从汇点沿被占用的边反向回溯。逐节点保存全部饱和入边，按边类型选择正确的一条：
  // out 节点的饱和入边只有同格 in->out 拆点边；in 节点的饱和入边为源边或上层 out->in 层间边。
  const {head, next, to, cap} = flow;
  const satInEdges = new Map();
  for (let u = 0; u < count; u++) for (let ei = head[u]; ei !== -1; ei = next[ei]) {
    if ((ei & 1) === 0 && cap[ei] === 0) {
      if (!satInEdges.has(to[ei])) satInEdges.set(to[ei], []);
      satInEdges.get(to[ei]).push(u);
    }
  }
  const used = Array.from({length: height}, () => []);
  const seenOut = new Set();
  let pathsFound = 0;
  const sinkEntries = (satInEdges.get(sink) || []).slice();
  for (let t = 0; t < k; t++) {
    const startOut = sinkEntries.shift();
    if (startOut === undefined) break;
    let node = startOut;
    const path = new Int32Array(height);
    let row = height - 1, ok = true;
    while (row >= 0) {
      if ((node & 1) !== 1 || seenOut.has(node)) { ok = false; break; } // 须为未占用的 out 节点
      const cell = node >> 1, px = cell % width, py = Math.floor(cell / width);
      if (py !== row) { ok = false; break; }
      path[row] = px; seenOut.add(node);
      if (row === 0) break;
      const inOfCell = node - 1;
      const predecessors = satInEdges.get(inOfCell);
      if (!predecessors) { ok = false; break; }
      const outPrev = predecessors.find(u => (u & 1) === 1 && !seenOut.has(u));
      if (outPrev === undefined) { ok = false; break; }
      node = outPrev;
      row--;
    }
    if (!ok) break;
    used.forEach((cols, y) => cols.push(path[y]));
    pathsFound++;
  }
  if (pathsFound !== k) return {blocked: 'unreachable', reason: '裁线路径还原失败，接续不可达。', totalMissing};

  const seams = used.map(cols => { cols.sort((a, b) => a - b); return Int32Array.from(cols); });
  // 校验：每行互异、无保护、相邻行接续有序（即无交叉重叠）、覆盖全部缺采。
  const coveredMissing = verify(seams, protect, missing, width, height);
  if (coveredMissing === null) return {blocked: 'unreachable', reason: '还原裁线不满足接续或禁区约束。', totalMissing};
  if (coveredMissing < totalMissing) return {blocked: 'unreachable', reason: '存在无法被裁线覆盖的缺采格。', totalMissing, coveredMissing};
  const energyCost = flow.cost + coveredMissing * penalty;
  return {seams, cost: energyCost, coveredMissing, totalMissing, blocked: null};
}

function countMissing(missing) { return missing.reduce((sum, v) => sum + v, 0); }

function verify(seams, protect, missing, width, height) {
  let covered = 0;
  for (let y = 0; y < height; y++) {
    const cols = Array.from(seams[y]).sort((a, b) => a - b);
    if (new Set(cols).size !== cols.length) return null;
    for (const x of cols) if (protect[y * width + x]) return null;
    if (y > 0) {
      const prev = Array.from(seams[y - 1]).sort((a, b) => a - b);
      if (prev.length !== cols.length) return null;
      // 有序配对且每对至多偏一格：等价于线间无交叉重叠且相邻行接续合法。
      for (let i = 0; i < cols.length; i++) if (Math.abs(cols[i] - prev[i]) > 1) return null;
    }
  }
  for (let i = 0; i < missing.length; i++) if (missing[i]) {
    const y = Math.floor(i / width), x = i % width;
    if (seams[y].includes(x)) covered++;
  }
  return covered;
}
