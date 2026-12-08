// Bayer 底片裁幅：成对连通竖缝裁列，保留 2×2 色滤相位，输出实码、相位、原格对应与绿光校样。

// 四种标准 2×2 相位，按成品 (行奇偶, 列奇偶) 给出色滤。
const PHASE_TABLE = {
  RGGB: [['R', 'G'], ['G', 'B']],
  GRBG: [['G', 'R'], ['B', 'G']],
  GBRG: [['G', 'B'], ['R', 'G']],
  BGGR: [['B', 'G'], ['G', 'R']],
};
export const PHASES = Object.keys(PHASE_TABLE);

// 某成品坐标在给定相位下的原色滤色。
export function cfaColor(phase, x, y) {
  const base = PHASE_TABLE[phase];
  if (!base) throw new Error(`未知 Bayer 相位：${phase}`);
  return base[y & 1][x & 1];
}

export function isGreen(phase, x, y) {
  return cfaColor(phase, x, y) === 'G';
}

// 四舍五入、半码（.5）向上。
export function roundHalfUp(value) {
  return Math.floor(value + 0.5);
}

// 以参照 RGBA 图计算每格代价：沿用项目能量约定（横纵亮度梯度），透明残值不参与。
function lumaAt(ref, width, x, y) {
  const i = (y * width + x) * 4;
  const alpha = ref[i + 3] / 255;
  return (0.2126 * ref[i] + 0.7152 * ref[i + 1] + 0.0722 * ref[i + 2]) * alpha + 120 * (1 - alpha);
}

export function referenceEnergy(ref, width, height) {
  const at = (x, y) =>
    lumaAt(ref, width, Math.min(width - 1, Math.max(0, x)), Math.min(height - 1, Math.max(0, y)));
  const energy = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      energy[y * width + x] =
        Math.abs(at(x + 1, y) - at(x - 1, y)) + Math.abs(at(x, y + 1) - at(x, y - 1));
    }
  }
  return energy;
}

// 行内禁格（保护或检查点）转成不可作为删除对起点 (p, p+1) 的掩码。
function forbiddenStarts(protectedCells, checkpointRows, width, y) {
  const blocked = new Uint8Array(width);
  for (const x of protectedCells[y]) blocked[x] = 1;
  for (const x of checkpointRows[y]) blocked[x] = 1;
  const start = new Uint8Array(width);
  for (let p = 0; p + 1 < width; p++) start[p] = blocked[p] || blocked[p + 1] ? 1 : 0;
  return start;
}

// 求一条成对连通竖缝：每行删相邻两格 (path[y], path[y]+1)，行间起点相差不超过 1。
// 取参照代价最小者，平局固定取靠左，结果确定可重建。
export function pairedStrip(energy, width, height, protectedCells, checkpointRows) {
  const parent = new Int32Array(width * height).fill(-1);
  let above = new Float64Array(width).fill(Infinity);
  const starts0 = forbiddenStarts(protectedCells, checkpointRows, width, 0);
  for (let p = 0; p + 1 < width; p++) {
    if (!starts0[p]) above[p] = energy[p] + energy[p + 1];
  }
  for (let y = 1; y < height; y++) {
    const starts = forbiddenStarts(protectedCells, checkpointRows, width, y);
    const next = new Float64Array(width).fill(Infinity);
    for (let q = 0; q + 1 < width; q++) {
      if (starts[q]) continue;
      let best = -1;
      for (const p of [q - 1, q, q + 1]) {
        if (p < 0 || p + 1 >= width || !Number.isFinite(above[p])) continue;
        if (best < 0 || above[p] < above[best]) best = p;
      }
      if (best < 0) continue;
      parent[y * width + q] = best;
      next[q] = above[best] + energy[y * width + q] + energy[y * width + q + 1];
    }
    above = next;
  }
  let end = -1;
  for (let p = 0; p + 1 < width; p++) {
    if (Number.isFinite(above[p]) && (end < 0 || above[p] < above[end])) end = p;
  }
  if (end < 0) return null;
  const path = new Int32Array(height);
  let cur = end;
  for (let y = height - 1; y >= 0; y--) {
    path[y] = cur;
    if (y > 0) cur = parent[y * width + cur];
  }
  return {path, cost: above[end]};
}

// 按一条成对竖缝同步删格：实码、参照、原格对应、行内保护坐标全部缩窄两列。
function applyStrip(state, strip) {
  const {height, width} = state;
  const nextWidth = width - 2;
  const codes = new Uint8Array(nextWidth * height);
  const reference = new Uint8ClampedArray(nextWidth * height * 4);
  const origins = new Int32Array(nextWidth * height);
  const protectedCells = Array.from({length: height}, () => []);
  for (let y = 0; y < height; y++) {
    const p = strip[y];
    const protectedSet = new Set(state.protectedCells[y]);
    for (let x = 0; x < width; x++) {
      if (x === p || x === p + 1) continue;
      const u = x - (x > p ? 2 : 0);
      const src = y * width + x;
      const dst = y * nextWidth + u;
      codes[dst] = state.codes[src];
      reference.set(state.reference.subarray(src * 4, src * 4 + 4), dst * 4);
      origins[dst] = state.origins[src];
      if (protectedSet.has(x)) protectedCells[y].push(u);
    }
  }
  return {
    width: nextWidth,
    height,
    codes,
    reference,
    origins,
    protectedCells,
    checkpointOrigins: state.checkpointOrigins,
    phase: state.phase,
  };
}

function originXY(index, sourceWidth) {
  return [index % sourceWidth, Math.floor(index / sourceWidth)];
}

// 由原格索引集合反查当前坐标，按行分组。
function checkpointRowsOf(state) {
  const rows = Array.from({length: state.height}, () => []);
  const lookup = new Map();
  for (let i = 0; i < state.origins.length; i++) lookup.set(state.origins[i], i);
  for (const flat of state.checkpointOrigins) {
    const i = lookup.get(flat);
    if (i !== undefined) rows[Math.floor(i / state.width)].push(i % state.width);
  }
  return rows;
}

// 全程搜索合法总代价最小的裁法：每刀一条成对竖缝删 2 列，减幅只取 2/4/6，留至少两列。
// 每刀前以当前参照重算能量与缝代价；同宽度记忆化，确定性破平。
// reduce 可固定减幅；缺省时枚举 2/4/6 三种合法减幅，取合法总代价最小者，同价取减幅更大。
export function bayerCrop(workOrder) {
  const {
    width,
    height,
    codes,
    reference,
    protectedCells: rawProtected,
    phase,
    checkpoints,
    reduce,
    diffLimit = 32,
  } = workOrder;
  if (!PHASE_TABLE[phase]) throw new Error(`未知 Bayer 相位：${phase}`);
  if (reduce !== undefined && ![2, 4, 6].includes(reduce)) throw new Error('只允许减 2、4 或 6 列。');
  if (width - 6 < 2 && reduce === undefined && width - 2 < 2) throw new Error('成品至少保留两列。');
  if (reduce !== undefined && width - reduce < 2) throw new Error('成品至少保留两列。');
  if (codes.length !== width * height) throw new Error('实码尺寸与工单不符。');
  if (reference.length !== width * height * 4) throw new Error('彩色参照尺寸与工单不符。');

  const checkpointSet = checkpoints.map(([x, y]) => [x, y]);
  for (const [x, y] of checkpointSet) {
    if (cfaColor(phase, x, y) === 'G') throw new Error('检查点必须为非绿格。');
  }
  const checkpointOrigins = new Set(checkpointSet.map(([x, y]) => y * width + x));

  const initial = {
    width,
    height,
    codes: Uint8Array.from(codes),
    reference: Uint8ClampedArray.from(reference),
    origins: Int32Array.from({length: width * height}, (_, i) => i),
    protectedCells: Array.from({length: height}, (_, y) => Array.from(rawProtected[y] || [])),
    checkpointOrigins,
    phase,
  };

  // 每次顶层求解独立记忆化，避免不同减幅在同一宽度键上串用结果。
  function solveWith(cutsTotal) {
    const memo = new Map();

    function solve(state, cutsLeft) {
      const key = `${state.width}:${cutsLeft}`;
      if (memo.has(key)) return memo.get(key);
      const energy = referenceEnergy(state.reference, state.width, state.height);
      const strip = pairedStrip(
        energy,
        state.width,
        state.height,
        state.protectedCells,
        checkpointRowsOf(state),
      );
      let result;
      if (!strip) {
        result = null;
      } else {
        const next = applyStrip(state, strip.path);
        const removed = [];
        for (let y = 0; y < state.height; y++) {
          for (const x of [strip.path[y], strip.path[y] + 1]) {
            removed.push(originXY(state.origins[y * state.width + x], width));
          }
        }
        const step = {cost: strip.cost, removed, path: Array.from(strip.path)};
        if (cutsLeft === 1) {
          result = {totalCost: strip.cost, cuts: [step], state: next};
        } else {
          const tail = solve(next, cutsLeft - 1);
          result = tail
            ? {totalCost: strip.cost + tail.totalCost, cuts: [step, ...tail.cuts], state: tail.state}
            : null;
        }
      }
      memo.set(key, result);
      return result;
    }

    return solve(initial, cutsTotal);
  }

  // 合法减幅：固定时仅一种；否则枚举 2/4/6 中能留至少两列者。
  const reductions = (reduce !== undefined ? [reduce] : [2, 4, 6]).filter(r => width - r >= 2);
  if (!reductions.length) throw new Error('成品至少保留两列。');

  let best = null;
  let chosenReduce = null;
  for (const r of reductions) {
    const candidate = solveWith(r / 2);
    if (!candidate) continue;
    if (
      best === null ||
      candidate.totalCost < best.totalCost ||
      (candidate.totalCost === best.totalCost && r > chosenReduce)
    ) {
      best = candidate;
      chosenReduce = r;
    }
  }
  if (!best) throw new Error('保护与检查点封死了全部合法成对竖缝，无法完成裁幅。');

  const finalState = best.state;
  return {
    codes: finalState.codes,
    phase: finalState.phase,
    width: finalState.width,
    height,
    origins: finalState.origins,
    sourceWidth: width,
    reduce: chosenReduce,
    cuts: best.cuts,
    totalCost: best.totalCost,
    diffLimit,
    checkpoints: checkpointSet,
  };
}

// 绿光校样：检查点显示合规对均值与来源；绿格取本码；其他格取成品共边绿均值。
export function greenProof(crop, sourceCodes, sourceWidth, sourceHeight) {
  const {width, height, phase, origins, diffLimit, checkpoints} = crop;
  const codeAtOrigin = (ox, oy) => sourceCodes[oy * sourceWidth + ox];
  const finishedAt = (u, v) => {
    const flat = origins[v * width + u];
    return [flat % sourceWidth, Math.floor(flat / sourceWidth)];
  };

  const originToFinished = new Map();
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const [ox, oy] = finishedAt(u, v);
      originToFinished.set(oy * sourceWidth + ox, [u, v]);
    }
  }

  // 检查点合规对：其原横向或纵向两侧直接相邻的成对邻绿，成品中仍共边，码差合限；
  // 取码差较小，同差取横。
  function eligiblePair(ox, oy) {
    const candidates = [];
    const axes = [
      [1, 0, 'horizontal'],
      [0, 1, 'vertical'],
    ];
    for (const [dx, dy, orientation] of axes) {
      const a1 = [ox - dx, oy - dy];
      const a2 = [ox + dx, oy + dy];
      const inBounds = ([x, y]) => x >= 0 && y >= 0 && x < sourceWidth && y < sourceHeight;
      if (!inBounds(a1) || !inBounds(a2)) continue;
      if (!isGreen(phase, ...a1) || !isGreen(phase, ...a2)) continue;
      const f1 = originToFinished.get(a1[1] * sourceWidth + a1[0]);
      const f2 = originToFinished.get(a2[1] * sourceWidth + a2[0]);
      if (!f1 || !f2) continue;
      // 两绿在成品中仍与检查点共边，自然也互为隔一格的同行/列；这里要求两格均存活且共边关系保持。
      const fc = originToFinished.get(oy * sourceWidth + ox);
      const touch = (p) => Math.abs(p[0] - fc[0]) + Math.abs(p[1] - fc[1]) === 1;
      if (!touch(f1) || !touch(f2)) continue;
      const c1 = codeAtOrigin(...a1);
      const c2 = codeAtOrigin(...a2);
      const diff = Math.abs(c1 - c2);
      if (diff > diffLimit) continue;
      candidates.push({a: a1, b: a2, diff, orientation, values: [c1, c2]});
    }
    if (!candidates.length) return null;
    candidates.sort((m, n) => m.diff - n.diff || (m.orientation === n.orientation ? 0 : m.orientation === 'horizontal' ? -1 : 1));
    return candidates[0];
  }

  const grid = Array.from({length: height}, () => Array(width).fill(null));
  const checkpointInfo = [];

  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const [ox, oy] = finishedAt(u, v);
      const color = cfaColor(phase, u, v);
      const isCheckpoint = checkpoints.some(([cx, cy]) => cx === ox && cy === oy);
      if (color === 'G') {
        grid[v][u] = {kind: 'green', value: crop.codes[v * width + u], origin: [ox, oy]};
      } else if (isCheckpoint) {
        const pair = eligiblePair(ox, oy);
        const cell = pair
          ? {
              kind: 'checkpoint',
              value: roundHalfUp((pair.values[0] + pair.values[1]) / 2),
              origin: [ox, oy],
              pair: {sources: [pair.a, pair.b], values: pair.values, diff: pair.diff, orientation: pair.orientation},
            }
          : {kind: 'checkpoint', value: null, origin: [ox, oy], pair: null};
        grid[v][u] = cell;
        checkpointInfo.push(cell);
      }
    }
  }

  // 其他非绿格：成品四向共边邻绿均值（只数绿格），无绿邻则 null。
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      if (grid[v][u]) continue;
      const values = [];
      for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nu = u + du;
        const nv = v + dv;
        if (nu < 0 || nv < 0 || nu >= width || nv >= height) continue;
        if (cfaColor(phase, nu, nv) === 'G' && grid[nv][nu].value !== null) values.push(grid[nv][nu].value);
      }
      grid[v][u] = {
        kind: 'interpolated',
        value: values.length ? roundHalfUp(values.reduce((a, b) => a + b, 0) / values.length) : null,
        origin: finishedAt(u, v),
        neighborCount: values.length,
      };
    }
  }

  return {grid, checkpoints: checkpointInfo, width, height, phase};
}
