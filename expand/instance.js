// Deterministic bundled task instance builder.
// Produces the poster (periodic 底纹 + micro texture + 章印 + 套印点) and the
// matching 工单. Shared by tools/make-task-instance.js and the self-check suite.
// The generic solver does not depend on this file; it only demonstrates / tests
// the pipeline on a concrete, fully specified work order.
import {mulberry32} from './color.js';

export const TASK_INSTANCE = {
  width: 64,
  height: 32,
  period: 8,
  sites: 2,
  seed: 20261207,
  tolerance: 6,
};

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

function tileColor(phi, P) {
  const t = (phi / P) * Math.PI * 2;
  const band = 0.5 + 0.5 * Math.cos(t);
  const rib = Math.pow(0.5 + 0.5 * Math.cos(2 * t + 0.7), 3);
  return [
    clamp255(226 + 13 * band - 12 * rib),
    clamp255(215 + 11 * band - 15 * rib),
    clamp255(192 + 9 * band - 7 * rib),
    255,
  ];
}

// The canonical overprint constraints. They are chosen to be jointly feasible
// with the obstacle layout (the bundled optimal corridor chain induces exactly
// these columns) and to exercise ranges + locked columns + a new point bound
// to a retained original cell.
export function defaultOverprint() {
  return [
    // Locked anchor near the top: source (14,3) lands at finished col 22,
    // i.e. exactly one corridor start <= 6 contributes one P-shift.
    {id: 'OP-1', source: [14, 3], locked: 22},
    // Range mid-left: source (20,24) -> col 28 inside [26,30].
    {id: 'OP-2', source: [20, 24], range: [26, 30]},
    // Locked anchor at the seal-adjacent band: source (30,12) -> col 38
    // (one corridor lies left of x=30, the right corridor stays to its right).
    {id: 'OP-3', source: [30, 12], locked: 38},
    // Range near lower-right: source (58,27) -> col 74 inside [72,76]
    // (both corridors lie left of x=58 -> two P-shifts).
    {id: 'OP-4', source: [58, 27], range: [72, 76]},
    // New point on row 30 must bind to a retained original landing in the range.
    {id: 'OP-5', new: true, row: 30, range: [76, 79]},
  ];
}

export function buildTaskInstance(overprint = defaultOverprint()) {
  const {width: W, height: H, period: P, seed, tolerance} = TASK_INSTANCE;
  const TILE = Array.from({length: P}, (_, phi) => tileColor(phi, P));
  const phaseTargets = Array.from({length: P}, (_, phi) => {
    const left = TILE[(phi - 1 + P) % P];
    const right = TILE[phi];
    return [0, 1, 2, 3].map((c) => Math.abs(right[c] - left[c]));
  });

  const rnd = mulberry32(seed);
  const image = {width: W, height: H, data: new Uint8ClampedArray(W * H * 4)};

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const base = TILE[x % P];
      const i = (y * W + x) * 4;
      image.data[i] = clamp255(base[0] + Math.floor(rnd() * 5) - 2);
      image.data[i + 1] = clamp255(base[1] + Math.floor(rnd() * 5) - 2);
      image.data[i + 2] = clamp255(base[2] + Math.floor(rnd() * 5) - 2);
      image.data[i + 3] = 255;
    }
  }

  // 章印: red seal, cols 44..53, rows 8..17.
  const seal = {x: 44, y: 8, w: 10, h: 10};
  const sealCells = [];
  const paint = (x, y, color, grain = true) => {
    const i = (y * W + x) * 4;
    const g = grain ? Math.floor(rnd() * 25) - 12 : 0;
    image.data[i] = clamp255(color[0] + g);
    image.data[i + 1] = clamp255(color[1] + g * 0.4);
    image.data[i + 2] = clamp255(color[2] + g * 0.3);
    image.data[i + 3] = 255;
    sealCells.push([x, y]);
  };
  for (let y = seal.y; y < seal.y + seal.h; y++) {
    for (let x = seal.x; x < seal.x + seal.w; x++) {
      const border = x === seal.x || x === seal.x + seal.w - 1 || y === seal.y || y === seal.y + seal.h - 1;
      const inner = x === seal.x + 2 || x === seal.x + seal.w - 3 || y === seal.y + 2 || y === seal.y + seal.h - 3;
      let color = [196, 58, 48];
      if (border) color = [168, 28, 28];
      else if (inner) color = [140, 22, 22];
      const motif =
        (x >= 47 && x <= 48 && y >= 11 && y <= 12) ||
        (x >= 50 && x <= 51 && y >= 11 && y <= 14) ||
        (x >= 47 && x <= 51 && y >= 15 && y <= 16) ||
        (x === 48 && y >= 13 && y <= 16);
      if (motif && !border && !inner) color = [214, 84, 66];
      paint(x, y, color);
    }
  }

  // 套印点: small crosshair marks; footprint recorded for domain construction.
  const markFootprint = new Set();
  const INK = [38, 40, 52];
  const paintMark = (cx, cy) => {
    const cells = [[cx, cy]];
    for (let d = -1; d <= 1; d++) {
      cells.push([cx + d, cy], [cx, cy + d]);
    }
    for (const [x, y] of cells) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      const core = x === cx && y === cy;
      image.data[i] = INK[0] + (core ? 12 : 0);
      image.data[i + 1] = INK[1] + (core ? 12 : 0);
      image.data[i + 2] = INK[2] + (core ? 14 : 0);
      image.data[i + 3] = 255;
      markFootprint.add(`${x},${y}`);
    }
  };
  for (const p of overprint) if (p.source) paintMark(p.source[0], p.source[1]);

  // 禁复制笔迹 (geometry-only metadata, rasterized by the solver).
  const forbiddenStrokes = [
    {id: 'brush-1', points: [[20, 3], [24, 4], [28, 5]], radius: 1.2},
    {id: 'brush-2', points: [[16, 18], [22, 17], [28, 16]], radius: 1.4},
    {id: 'brush-3', points: [[40, 26], [46, 25], [52, 24]], radius: 1.3},
  ];

  // Copyable domains = background runs excluding the seal rectangle and the
  // painted mark footprints. Forbidden strokes are enforced separately.
  const blocked = new Uint8Array(W * H);
  for (const [x, y] of sealCells) blocked[y * W + x] = 1;
  for (const key of markFootprint) {
    const [x, y] = key.split(',').map(Number);
    blocked[y * W + x] = 1;
  }
  const copyableDomains = [];
  for (let y = 0; y < H; y++) {
    const intervals = [];
    let start = -1;
    for (let x = 0; x <= W; x++) {
      const ok = x < W && !blocked[y * W + x];
      if (ok && start < 0) start = x;
      if (!ok && start >= 0) { intervals.push([start, x - 1]); start = -1; }
    }
    copyableDomains.push(intervals.length ? intervals : [[0, W - 1]]);
  }

  const workorder = {
    format: 'periodic-expansion-workorder/1',
    title: '周期底纹扩宽海报-工单07（内置样例）',
    width: W,
    height: H,
    period: P,
    sites: TASK_INSTANCE.sites,
    phaseConvention: 'zero',
    phaseOffset: 0,
    tolerance,
    phaseTargets,
    copyableDomains,
    forbiddenStrokes,
    forbiddenCells: [],
    shadingTolerance: 12,
    seal,
    overprint,
    tieBreak: 'lexicographic',
    note: 'expand/instance.js 确定性生成；背景噪声±2，容差6覆盖纹理接边偏差。',
  };
  return {image, workorder, TILE, sealCells, markFootprint};
}
