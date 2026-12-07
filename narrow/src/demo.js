// 演示数据生成：从同一原稿按合法竖贯通刀路造两份窄稿，并布置标记组与硬保护。
import fs from 'node:fs';
import path from 'node:path';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const palette = [
  [240, 230, 200, 255], [80, 130, 90, 255], [180, 90, 60, 255],
  [70, 90, 140, 255], [210, 180, 110, 255], [110, 110, 110, 255],
];

function makeOriginal(W, H, seed) {
  const r = rng(seed);
  const pixels = Array.from({ length: H }, (_, y) =>
    Array.from({ length: W }, (_, x) => {
      const base = palette[(x * 7 + y * 13 + Math.floor(r() * 6)) % palette.length];
      return base;
    }));
  return { width: W, height: H, pixels };
}

/**
 * 按“每行同一待删原列集合”造两份窄稿：像素逐行相同，但顺序刀路报告可以不同，
 * 从而保证共同再裁（少 1~2 列）时存在满足同一身份的解。
 * 返回两份各自的 carve 结果。
 */
function carvePair(original, masterSets) {
  const H = original.height, W = original.width, k = masterSets[0].length;
  const build = (orderStyle) => {
    let current = Array.from({ length: H }, (_, y) =>
      Array.from({ length: W }, (_, x) => ({ ox: x, px: original.pixels[y][x] })));
    const sequential = [];
    for (let cut = 0; cut < k; cut++) {
      const line = [];
      for (let y = 0; y < H; y++) {
        const ordered = masterSets[y].slice().sort((a, b) => a - b);
        // 两种风格取不同的待删列次序，但每行删的集合一致；都映射到当前压缩位置。
        const target = orderStyle === 0 ? ordered[cut] : ordered[ordered.length - 1 - cut];
        line.push(current[y].findIndex((c) => c.ox === target));
      }
      sequential.push(line);
      for (let y = 0; y < H; y++) current[y].splice(line[y], 1);
    }
    const pixels = [], origins = [];
    for (let y = 0; y < H; y++) {
      pixels.push(current[y].map((c) => c.px));
      origins.push(current[y].map((c) => ({ ox: c.ox, oy: y })));
    }
    return { narrow: { width: W - k, height: H, pixels }, origins, seamReport: sequential };
  };
  return [build(0), build(1)];
}

/** 生成每行 k 个待删原列的集合，行间集合元素位移至多一格（保证刀路邻行偏移约束）。 */
function makeMasterSets(W, H, k, r) {
  let cols = [];
  let x = 1 + Math.floor(r() * Math.max(1, W - 2 - (k - 1) * 2));
  for (let i = 0; i < k; i++) { cols.push(x); x += 2; }
  const sets = [];
  for (let y = 0; y < H; y++) {
    sets.push(cols.slice().sort((a, b) => a - b));
    const next = cols.map((c) => Math.max(0, Math.min(W - 1, c + (r() < 0.33 ? -1 : r() > 0.66 ? 1 : 0))));
    next.sort((a, b) => a - b);
    for (let i = 1; i < k; i++) if (next[i] <= next[i - 1]) next[i] = Math.min(W - 1, next[i - 1] + 1);
    cols = next;
  }
  return sets;
}

function pickGroup(origins, r, size) {
  const H = origins.length, w = origins[0].length;
  const start = { x: Math.floor(r() * w), y: Math.floor(r() * H) };
  const cells = [];
  const seen = new Set();
  let x = start.x, y = start.y;
  while (cells.length < size) {
    x = Math.max(0, Math.min(w - 1, x + (r() < 0.5 ? -1 : 1)));
    y = Math.max(0, Math.min(H - 1, y + (r() < 0.3 ? (r() < 0.5 ? -1 : 1) : 0)));
    const key = `${x},${y}`;
    if (!seen.has(key)) { seen.add(key); cells.push({ x, y }); }
    if (cells.length > 40) break;
  }
  return cells;
}

export function generateScenario(kind, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  if (kind === 'solvable') return solvable(outDir);
  if (kind === 'blocked') return blocked(outDir);
  if (kind === 'shared') return shared(outDir);
  if (kind === 'maxsize') return maxsize(outDir);
  throw new Error(`未知场景 ${kind}`);
}

function solvable(outDir) {
  const W = 9, H = 8, r = rng(11);
  const original = makeOriginal(W, H, 5);
  const master = makeMasterSets(W, H, 1, r);
  const [a, b] = carvePair(original, master);
  const groupsA = [
    { id: 'A1', pixels: pickGroup(a.origins, r, 4) },
    { id: 'A2', pixels: pickGroup(a.origins, r, 3) },
  ];
  const groupsB = [
    { id: 'B1', pixels: pickGroup(b.origins, r, 4) },
    { id: 'B2', pixels: pickGroup(b.origins, r, 5) },
  ];
  const bundle = {
    original,
    narrowA: { ...a.narrow, seamReport: a.seamReport, groups: groupsA, protect: { cells: [] } },
    narrowB: { ...b.narrow, seamReport: b.seamReport, groups: groupsB, protect: { cells: [] } },
  };
  fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(bundle));
  return path.join(outDir, 'bundle.json');
}

function blocked(outDir) {
  // 窄稿宽 7；在 A 方窄稿的每一列都布置硬保护，使任一刀路必删 A 的保护像素。
  const W = 9, H = 6, r = rng(23);
  const original = makeOriginal(W, H, 7);
  const master = makeMasterSets(W, H, 2, r);
  const [a, b] = carvePair(original, master);
  const w = a.narrow.width;
  const fullProtect = { cells: [] };
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) fullProtect.cells.push({ x, y });
  const bundle = {
    original,
    narrowA: { ...a.narrow, groups: [{ id: 'A1', pixels: pickGroup(a.origins, r, 3) }], protect: fullProtect },
    narrowB: { ...b.narrow, groups: [{ id: 'B1', pixels: pickGroup(b.origins, r, 3) }], protect: { cells: [] } },
  };
  fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(bundle));
  return path.join(outDir, 'bundle.json');
}

function shared(outDir) {
  // 双方标记组引用同一原像素（共享像素分别计组）。
  const W = 8, H = 7, r = rng(47);
  const original = makeOriginal(W, H, 9);
  const master = makeMasterSets(W, H, 1, r);
  const [a, b] = carvePair(original, master);
  // 两份窄稿保留集合相同，直接按原坐标找共享格。
  const mapA = new Map(a.origins.flat().map((o, i) => [`${o.ox},${o.oy}`, i]));
  const sharedCellsA = [], sharedCellsB = [];
  b.origins.forEach((row, y) => row.forEach((o, x) => {
    const key = `${o.ox},${o.oy}`;
    if (mapA.has(key) && sharedCellsA.length < 3) {
      const ia = mapA.get(key);
      sharedCellsA.push({ x: ia % a.narrow.width, y: Math.floor(ia / a.narrow.width) });
      sharedCellsB.push({ x, y });
    }
  }));
  const bundle = {
    original,
    narrowA: {
      ...a.narrow,
      groups: [
        { id: 'A1', pixels: [...sharedCellsA, ...pickGroup(a.origins, r, 2)] },
        { id: 'A2', pixels: pickGroup(a.origins, r, 3) },
      ],
      protect: { cells: [] },
    },
    narrowB: {
      ...b.narrow,
      groups: [
        { id: 'B1', pixels: [...sharedCellsB, ...pickGroup(b.origins, r, 2)] },
      ],
      protect: { cells: [] },
    },
  };
  fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(bundle));
  return path.join(outDir, 'bundle.json');
}

function maxsize(outDir) {
  // 上限附近：原稿 12 宽，两刀到 10，高 16，每方 8 组。
  const W = 12, H = 16, r = rng(89);
  const original = makeOriginal(W, H, 13);
  const master = makeMasterSets(W, H, 2, r);
  const [a, b] = carvePair(original, master);
  const groupsA = Array.from({ length: 8 }, (_, i) => ({
    id: `A${i + 1}`, pixels: pickGroup(a.origins, r, 2 + (i % 3)),
  }));
  const groupsB = Array.from({ length: 8 }, (_, i) => ({
    id: `B${i + 1}`, pixels: pickGroup(b.origins, r, 2 + (i % 3)),
  }));
  const bundle = {
    original,
    narrowA: { ...a.narrow, groups: groupsA, protect: { cells: [] } },
    narrowB: { ...b.narrow, groups: groupsB, protect: { cells: [] } },
  };
  fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(bundle));
  return path.join(outDir, 'bundle.json');
}
