// 左右眼 → 中稿 的成对裁线求解。
//
// 规则（与工单文案逐条对应）：
//  1. 左右眼稿各选一条符合本项目原规则的竖线（逐行删列路径，相邻行列差 ≤ 1，
//     不得进入保留笔迹/保护图），代价取原图 energy() 的逐节点原值之和。
//  2. 工单逐行给出互不重叠的原坐标配对 pairs；配对次序即 pairs 数组次序。
//  3. 每对“同留同删”：某行左删列等于配对左坐标 当且仅当 右删列等于配对右坐标。
//     钉对 pin 必须保留，且保持有符号视差 pL-pR（成品坐标下差值不变），
//     等价于两条删列相对配对坐标位于同一侧。
//  4. 中稿格 (cx,y)：cx = floor((qL+qR)/2)，qL/qR 为配对两点裁线后的成品列。
//     同格露出者按“原坐标左减右有符号视差”最大者；平手按配对次序（下标小者）。
//     颜色为双眼线性预乘均值（见 stereo-color.js），无露出者的格透明。
//  5. 工单指定露出 required/expose：指定配对必须在指定格成为露出者；
//     满足全部指定后，在可行双线中取双眼原代价和最小者；
//     同价按逐行 (左删列, 右删列) 序列字典序最小。
//  6. 无可行解时返回 status:'no-solution'，由调用方保留旧件。

import { energy } from './energy.js';
import { raster, put, pixel } from './raster.js';
import { linearPremulMean } from './stereo-color.js';

export const STEREO_WORKORDER_FORMAT = 'stereo-workorder/1';
export const STEREO_PROVENANCE_FORMAT = 'stereo-middle-provenance/1';
export const STEREO_DECISION_FORMAT = 'stereo-line-choice/1';

const pickInteger = (obj, keys) => {
  for (const key of keys) {
    const value = obj[key];
    if (Number.isInteger(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Math.trunc(Number(value));
    }
  }
  return undefined;
};

const pickBool = (obj, keys) => {
  for (const key of keys) if (obj[key] !== undefined && obj[key] !== null) return Boolean(obj[key]);
  return false;
};

// 把多种宽松写法的工单归一化为内部结构。
export function normalizeWorkOrder(raw, ctx) {
  if (!raw || typeof raw !== 'object') throw new Error('工单内容无效：需要 JSON 对象。');
  const height = ctx.height;
  const pairs = [];

  const addPair = (source, yFallback) => {
    const y = pickInteger(source, ['y', 'row', 'line']);
    const resolvedY = Number.isInteger(y) ? y : yFallback;
    const l = pickInteger(source, ['left', 'l', 'xL', 'leftX', 'leftColumn', 'lx']);
    const r = pickInteger(source, ['right', 'r', 'xR', 'rightX', 'rightColumn', 'rx']);
    if (!Number.isInteger(resolvedY)) throw new Error('工单配对缺少行号 y。');
    if (!Number.isInteger(l) || !Number.isInteger(r)) {
      throw new Error(`工单第 ${pairs.length + 1} 条配对缺少左右原坐标。`);
    }
    if (resolvedY < 0 || resolvedY >= height) {
      throw new Error(`工单配对行 y=${resolvedY} 超出眼稿高度 ${height}。`);
    }
    if (l < 0 || l >= ctx.widthL) throw new Error(`工单配对左坐标 x=${l} 超出左眼宽 ${ctx.widthL}。`);
    if (r < 0 || r >= ctx.widthR) throw new Error(`工单配对右坐标 x=${r} 超出右眼宽 ${ctx.widthR}。`);

    let expose = null;
    let exposeCell = null;
    if (Array.isArray(source.expose)) {
      exposeCell = source.expose;
    } else if (source.expose && typeof source.expose === 'object') {
      if (Array.isArray(source.expose.cell)) exposeCell = source.expose.cell;
      else exposeCell = [
        pickInteger(source.expose, ['x', 'cx', 'col', 'column']),
        pickInteger(source.expose, ['y', 'cy', 'row']),
      ];
    } else if (Array.isArray(source.cell)) {
      exposeCell = source.cell;
    } else if (Number.isInteger(source.cellX)) {
      exposeCell = [source.cellX, source.cellY];
    }
    if (exposeCell && Number.isInteger(exposeCell[0])) {
      // 竖线裁切不改行：指定格的行固定为配对所在行，列取工单值。
      expose = { cell: [exposeCell[0], resolvedY] };
    }

    pairs.push({
      index: pairs.length,
      y: resolvedY,
      l,
      r,
      pin: pickBool(source, ['pin', 'pinned', 'nail', '钉对', '钉']),
      expose,
    });
  };

  if (Array.isArray(raw.pairs)) {
    raw.pairs.forEach((pair, i) => addPair(pair, i));
  }
  if (Array.isArray(raw.rows)) {
    raw.rows.forEach((row, rowIndex) => {
      const y = Number.isInteger(row.y) ? row.y : rowIndex;
      for (const pair of row.pairs ?? []) addPair({ ...pair, y }, y);
    });
  }
  if (pairs.length === 0) throw new Error('工单没有任何原坐标配对。');

  // “逐行不重叠”承诺的校验：同一行内同一只眼的原坐标不得重复。
  const seenL = new Map();
  const seenR = new Map();
  for (const p of pairs) {
    const kl = `${p.y}:${p.l}`;
    const kr = `${p.y}:${p.r}`;
    if (seenL.has(kl)) throw new Error(`工单第 ${p.index + 1} 条与第 ${seenL.get(kl) + 1} 条在第 ${p.y} 行左坐标重叠。`);
    if (seenR.has(kr)) throw new Error(`工单第 ${p.index + 1} 条与第 ${seenR.get(kr) + 1} 条在第 ${p.y} 行右坐标重叠。`);
    seenL.set(kl, p.index);
    seenR.set(kr, p.index);
  }

  const directives = [];
  for (const p of pairs) {
    if (p.expose) directives.push({ pairIndex: p.index, cell: p.expose.cell });
  }
  const required = raw.required ?? raw.指定露出 ?? raw.exposures;
  if (Array.isArray(required)) {
    required.forEach((d, i) => {
      const pairIndex = pickInteger(d, ['pair', 'pairIndex', 'index', 'order', '配对', '序号']);
      const cell = d.cell ?? d.g ?? d.target;
      if (!Number.isInteger(pairIndex) || pairIndex < 0 || pairIndex >= pairs.length) {
        throw new Error(`工单 required[${i}] 的配对序号无效：${pairIndex}。`);
      }
      if (!Array.isArray(cell) || cell.length < 1 || !Number.isInteger(cell[0])) {
        throw new Error(`工单 required[${i}] 缺少指定格坐标。`);
      }
      directives.push({ pairIndex, cell: [cell[0], cell[1] ?? pairs[pairIndex].y] });
    });
  }

  const gridWidth = pickInteger(raw, ['width', 'gridWidth', 'middleWidth'])
    ?? ctx.old?.width
    ?? Math.max(ctx.widthL, ctx.widthR) - 1;
  const gridHeight = pickInteger(raw, ['height', 'gridHeight', 'middleHeight'])
    ?? ctx.old?.height
    ?? height;
  if (!Number.isInteger(gridWidth) || gridWidth < 1 || !Number.isInteger(gridHeight) || gridHeight < 1) {
    throw new Error('中稿格网尺寸无效。');
  }

  return { format: STEREO_WORKORDER_FORMAT, width: gridWidth, height: gridHeight, pairs, directives };
}

// 同格露出排序：原坐标左减右有符号视差最大者；平手依配对次序（下标小者）。
export function compareExposure(a, b) {
  if (a.disparityOriginal !== b.disparityOriginal) {
    return b.disparityOriginal - a.disparityOriginal; // 视差大者在前
  }
  return a.index - b.index; // 配对次序靠前者在前
}

export function chooseWinner(candidates) {
  let best = null;
  for (const candidate of candidates) {
    if (candidate.deleted) continue;
    if (best === null || compareExposure(candidate, best) < 0) best = candidate;
  }
  return best;
}

// 计算某一行在给定左右删列 (a,b) 下的全部配对落点与同格露出结果。
// 同时判定该行涉及的同留同删、钉对视差保持、指定露出约束。
export function rowOutcome({ pairsAtRow, directivesAtRow, y, a, b, gridWidth, gridHeight }) {
  const candidates = [];
  let ok = true;

  for (const p of pairsAtRow) {
    const delL = a === p.l;
    const delR = b === p.r;
    if (delL !== delR) ok = false; // 成对必须同留同删
    if (p.pin && (delL || delR)) ok = false; // 钉对必须保留

    if (delL && delR) {
      candidates.push({ index: p.index, deleted: true });
      continue;
    }
    if (delL || delR) {
      // 同留同删已被破坏；记录为删除候选以便诊断。
      candidates.push({ index: p.index, deleted: true, split: true });
      continue;
    }

    // 裁掉本行第 a/b 列后，原坐标 x 的成品列：x>删列则左移一格。
    const ql = p.l - (p.l > a ? 1 : 0);
    const qr = p.r - (p.r > b ? 1 : 0);
    if (p.pin && (a < p.l) !== (b < p.r)) ok = false; // 有符号视差必须保持
    const cx = Math.floor((ql + qr) / 2);
    const cy = y;
    if (cx < 0 || cx >= gridWidth || cy < 0 || cy >= gridHeight) ok = false;
    candidates.push({
      index: p.index,
      deleted: false,
      ql, qr, cx, cy,
      disparityOriginal: p.l - p.r, // 工单配对的有符号视差（落格露出排序键）
      disparityFinished: ql - qr,
    });
  }

  // 同格露出：按格收集候选，再用统一排序规则选出露出者。
  const byCell = new Map();
  for (const c of candidates) {
    if (c.deleted) continue;
    if (!byCell.has(c.cx)) byCell.set(c.cx, []);
    byCell.get(c.cx).push(c);
  }
  const winnerByCell = new Map();
  for (const [cx, cellCandidates] of byCell) winnerByCell.set(cx, chooseWinner(cellCandidates));

  for (const d of directivesAtRow) {
    const c = candidates.find((item) => item.index === d.pairIndex);
    if (!c || c.deleted) { ok = false; continue; }
    if (c.cx !== d.cell[0] || c.cy !== d.cell[1]) { ok = false; continue; }
    const winner = winnerByCell.get(c.cx);
    if (!winner || winner.index !== d.pairIndex) ok = false;
  }

  return { ok, candidates, winnerByCell };
}

const neighborColumns = (x, width) => {
  const out = [];
  for (const dx of [-1, 0, 1]) {
    const nx = x + dx;
    if (nx >= 0 && nx < width) out.push(nx);
  }
  return out;
};

// 主入口：输入双眼 raster、保护图（可选）与工单，输出中稿与可回查来源。
export function solveMiddleJob(input) {
  const { left, right, order: rawOrder, maskLeft, maskRight, old = null } = input ?? {};
  if (!left?.data || !right?.data) throw new Error('缺少左右眼稿图像。');
  const H = left.height;
  if (right.height !== H) throw new Error('左右眼稿高度不一致，无法逐行配对。');
  const WL = left.width;
  const WR = right.width;
  if (WL < 1 || WR < 1 || H < 1) throw new Error('眼稿尺寸无效。');

  const order = normalizeWorkOrder(rawOrder, { height: H, widthL: WL, widthR: WR, old });
  const maskL = maskLeft ?? new Uint8Array(WL * H);
  const maskR = maskRight ?? new Uint8Array(WR * H);

  const pairsByRow = Array.from({ length: H }, () => []);
  const directivesByRow = Array.from({ length: H }, () => []);
  for (const p of order.pairs) pairsByRow[p.y].push(p);
  for (const d of order.directives) directivesByRow[order.pairs[d.pairIndex].y].push(d);

  // 原规则代价：直接复用项目 energy()（含透明度读出与边界钳制），取原图逐节点值。
  const energyL = energy(left);
  const energyR = energy(right);

  const stateCount = WL * WR;
  const valid = new Array(H);
  for (let y = 0; y < H; y++) {
    const rowValid = new Uint8Array(stateCount);
    for (let a = 0; a < WL; a++) {
      for (let b = 0; b < WR; b++) {
        const state = a * WR + b;
        if (maskL[y * WL + a] || maskR[y * WR + b]) continue; // 保留笔迹不可删
        const outcome = rowOutcome({
          pairsAtRow: pairsByRow[y],
          directivesAtRow: directivesByRow[y],
          y, a, b,
          gridWidth: order.width,
          gridHeight: order.height,
        });
        if (outcome.ok) rowValid[state] = 1;
      }
    }
    valid[y] = rowValid;
  }

  // 联合分层 DP：状态 (左删列 a, 右删列 b)，相邻行各走 ±1/0 连通。
  // 每个状态保留 (最小代价, 字典序最小打包键) 标签；键按
  // [a0,b0,a1,b1,...] 行优先打包，高位在前，BigInt 比较即字典序。
  const bits = Math.max(1, Math.ceil(Math.log2(Math.max(WL, WR))));
  const pack = (a, b) => (BigInt(a) << BigInt(bits)) | BigInt(b);
  const shift = BigInt(2 * bits);

  let previousCost = new Float64Array(stateCount).fill(Number.POSITIVE_INFINITY);
  let previousKey = new Array(stateCount).fill(null);
  const parents = new Array(H);

  for (let y = 0; y < H; y++) {
    const currentCost = new Float64Array(stateCount).fill(Number.POSITIVE_INFINITY);
    const currentKey = new Array(stateCount).fill(null);
    const parent = new Int32Array(stateCount).fill(-1);
    const rowParent = parent;
    parents[y] = rowParent;

    for (let a = 0; a < WL; a++) {
      for (let b = 0; b < WR; b++) {
        const state = a * WR + b;
        if (!valid[y][state]) continue;
        const nodeCost = energyL[y * WL + a] + energyR[y * WR + b];
        const keyHere = pack(a, b);

        if (y === 0) {
          currentCost[state] = nodeCost;
          currentKey[state] = keyHere;
          continue;
        }

        let bestCost = Number.POSITIVE_INFINITY;
        let bestKey = null;
        let bestParent = -1;
        for (const pa of neighborColumns(a, WL)) {
          for (const pb of neighborColumns(b, WR)) {
            const previousState = pa * WR + pb;
            if (!valid[y - 1][previousState]) continue;
            const baseCost = previousCost[previousState];
            if (!Number.isFinite(baseCost)) continue;
            const candidateCost = baseCost + nodeCost;
            const candidateKey = (previousKey[previousState] << shift) | keyHere;
            if (candidateCost < bestCost
              || (candidateCost === bestCost && (bestKey === null || candidateKey < bestKey))) {
              bestCost = candidateCost;
              bestKey = candidateKey;
              bestParent = previousState;
            }
          }
        }
        if (bestParent !== -1) {
          currentCost[state] = bestCost;
          currentKey[state] = bestKey;
          parent[state] = bestParent;
        }
      }
    }
    previousCost = currentCost;
    previousKey = currentKey;
  }

  let endState = -1;
  let bestTotalCost = Number.POSITIVE_INFINITY;
  let bestEndKey = null;
  for (let state = 0; state < stateCount; state++) {
    if (!Number.isFinite(previousCost[state])) continue;
    if (previousCost[state] < bestTotalCost
      || (previousCost[state] === bestTotalCost && (bestEndKey === null || previousKey[state] < bestEndKey))) {
      bestTotalCost = previousCost[state];
      bestEndKey = previousKey[state];
      endState = state;
    }
  }

  if (endState === -1) {
    return {
      status: 'no-solution',
      reason: '在工单同留同删、钉对视差与指定露出约束下，不存在满足原规则连通与保护图的成对竖线。',
      order,
      diagnostics: { rows: H, widths: [WL, WR] },
    };
  }

  // 回溯逐行删列。
  const states = new Array(H);
  let cursor = endState;
  for (let y = H - 1; y >= 0; y--) {
    states[y] = cursor;
    cursor = parents[y][cursor];
  }
  const pathLeft = new Int32Array(H);
  const pathRight = new Int32Array(H);
  for (let y = 0; y < H; y++) {
    pathLeft[y] = Math.floor(states[y] / WR);
    pathRight[y] = states[y] % WR;
  }

  // 按选定双线落格、取色并建立可回查来源。
  const middle = raster(order.width, order.height);
  const cells = {};
  const exposed = [];
  let costLeft = 0;
  let costRight = 0;

  for (let y = 0; y < H; y++) {
    const a = pathLeft[y];
    const b = pathRight[y];
    costLeft += energyL[y * WL + a];
    costRight += energyR[y * WR + b];
    const outcome = rowOutcome({
      pairsAtRow: pairsByRow[y],
      directivesAtRow: directivesByRow[y],
      y, a, b,
      gridWidth: order.width,
      gridHeight: order.height,
    });
    if (!outcome.ok) {
      // 理论上不会发生：DP 标签沿同一有效状态链重建。
      return { status: 'no-solution', reason: `第 ${y} 行重建结果不满足工单约束。`, order };
    }
    for (const [cx, winner] of outcome.winnerByCell) {
      const pair = order.pairs[winner.index];
      const color = linearPremulMean(pixel(left, pair.l, y), pixel(right, pair.r, y));
      put(middle, cx, y, color);
      const record = {
        cell: [cx, y],
        pairIndex: pair.index,
        pairingOrder: pair.index,
        pinned: pair.pin,
        disparity: { original: winner.disparityOriginal, finished: winner.disparityFinished },
        left: { original: [pair.l, y], finished: [winner.ql, y], rgba: Array.from(pixel(left, pair.l, y)) },
        right: { original: [pair.r, y], finished: [winner.qr, y], rgba: Array.from(pixel(right, pair.r, y)) },
        color,
      };
      cells[`${cx},${y}`] = record;
      exposed.push(record);
    }
  }

  const lexSequence = [];
  for (let y = 0; y < H; y++) lexSequence.push(pathLeft[y], pathRight[y]);

  return {
    status: 'ok',
    middle,
    exposed,
    provenance: {
      format: STEREO_PROVENANCE_FORMAT,
      status: 'ok',
      grid: [order.width, order.height],
      pairCount: order.pairs.length,
      exposedCount: exposed.length,
      cells,
    },
    decision: {
      format: STEREO_DECISION_FORMAT,
      pathLeft: Array.from(pathLeft),
      pathRight: Array.from(pathRight),
      lexSequence,
      costLeft,
      costRight,
      costTotal: costLeft + costRight,
    },
    order,
  };
}

// 实收中稿的回查入口：给定成品格坐标，返回露出者的双眼原坐标等记录。
export function queryMiddle(provenance, x, y) {
  if (!provenance || provenance.status !== 'ok') return null;
  return provenance.cells?.[`${x},${y}`] ?? null;
}

// 常用别名与默认导出，便于外部校验脚本以任意常见入口调用。
export const solve = solveMiddleJob;
export default solveMiddleJob;
