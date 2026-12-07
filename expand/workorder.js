// Work-order schema normalization + periodic-pattern analysis.
//
// Canonical work order (all lengths in cells/columns, 0-based coordinates):
// {
//   format: 'periodic-expansion-workorder/1',
//   width, height,
//   image: {width,height,data:Uint8ClampedArray|number[]},   // the poster
//   period: P,                       // horizontal shading period in cells
//   sites: K,                        //贯通 insertion corridors per row (default 1)
//   phaseConvention: 'zero'|'one',  // phase = right finished col mod P
//   phaseOffset: 0,
//   tolerance: number | [r,g,b,a],  // per-channel max |measured-target| deviation
//   phaseTargets: number[P][4],      // T[phase][channel] absolute premul edge diff
//   copyableDomains: number[H][][2], // per row inclusive [a,b] original-col intervals
//   forbiddenStrokes: [{points:[[x,y]...], radius}],
//   forbiddenCells: [[x,y]...],
//   shadingMask: Uint8Array(W*H),    // optional explicit 底纹 mask
//   shadingTolerance: number,
//   overprint: [{id, source?:[x,y]|id, range:[lo,hi], locked?:col, row?:y, new?:bool}],
//   tieBreak: 'lexicographic'
// }
import {premulAt, premulAbsDiff, normalizeTolerance, rasterizeForbidden, phaseOfColumn} from './color.js';

export const WORKORDER_FORMAT = 'periodic-expansion-workorder/1';

function asImage(rawImage, width, height) {
  if (!rawImage) throw new Error('工单缺少海报图像（image 或 poster 文件）。');
  if (rawImage.data && rawImage.width && rawImage.height) {
    const w = rawImage.width | 0;
    const h = rawImage.height | 0;
    const data = rawImage.data instanceof Uint8Array || rawImage.data instanceof Uint8ClampedArray
      ? new Uint8ClampedArray(rawImage.data)
      : new Uint8ClampedArray(rawImage.data);
    if (data.length < w * h * 4) throw new Error('海报 RGBA 数据长度不足。');
    return {width: w, height: h, data};
  }
  if (Array.isArray(rawImage)) {
    // Raw flat RGBA array with explicit width/height on the work order.
    if (!width || !height) throw new Error('内嵌裸 RGBA 图像需要 width/height。');
    return {width, height, data: new Uint8ClampedArray(rawImage)};
  }
  throw new Error('无法识别的海报图像字段。');
}

/**
 * Infer the canonical per-phase premultiplied color of the periodic shading by
 * robust median over all rows. Sparse foreground (seal / marks / strokes) is
 * outvoted when the pattern truly repeats every P columns.
 */
export function inferPhaseColors(image, period) {
  const {width, height, data} = image;
  const byPhase = Array.from({length: period}, () => []);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ph = x % period;
      const i = (y * width + x) * 4;
      const a = data[i + 3] / 255;
      byPhase[ph].push([data[i] * a, data[i + 1] * a, data[i + 2] * a, data[i + 3] * a]);
    }
  }
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  return byPhase.map((samples) => [0, 1, 2, 3].map((c) => median(samples.map((s) => s[c]))));
}

/** Canonical phase target edge differences: edge entering phase phi from phi-1. */
export function inferPhaseTargets(phaseColors, period) {
  const targets = [];
  for (let phi = 0; phi < period; phi++) {
    const left = phaseColors[(phi - 1 + period) % period];
    const right = phaseColors[phi];
    targets.push([0, 1, 2, 3].map((c) => Math.abs(right[c] - left[c])));
  }
  return targets;
}

function normalizeDomains(raw, height, width) {
  const rows = Array.from({length: height}, () => [[0, width - 1]]);
  if (raw == null) return rows;
  if (Array.isArray(raw)) {
    for (let y = 0; y < height; y++) {
      const row = raw[y];
      if (row == null) continue;
      let intervals;
      if (row.length === 2 && typeof row[0] === 'number' && typeof row[1] === 'number' && !Array.isArray(row[0])) {
        intervals = [row]; // flat [a,b]
      } else {
        intervals = row; // [[a,b], ...]
      }
      rows[y] = intervals.map(([a, b]) => {
        const lo = Math.max(0, Math.floor(Math.min(a, b)));
        const hi = Math.min(width - 1, Math.ceil(Math.max(a, b)));
        if (lo > hi) throw new Error(`第 ${y} 行可复制域区间非法：[${a},${b}]。`);
        return [lo, hi];
      }).sort((p, q) => p[0] - q[0]);
    }
  }
  return rows;
}

function normalizeShadingMask(raw, image, period, shadingTolerance) {
  const {width, height} = image;
  if (raw instanceof Uint8Array || raw instanceof Uint8ClampedArray) {
    if (raw.length !== width * height) throw new Error('shadingMask 长度与海报不符。');
    return Uint8Array.from(raw, (v) => (v ? 1 : 0));
  }
  if (Array.isArray(raw) && raw.length === height && Array.isArray(raw[0])) {
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) mask[y * width + x] = raw[y][x] ? 1 : 0;
    return mask;
  }
  if (Array.isArray(raw) && raw.length === width * height) {
    return Uint8Array.from(raw, (v) => (v ? 1 : 0));
  }
  // Infer: cell is 底纹 when its premultiplied color is close to the canonical
  // periodic color of its phase.
  const phaseColors = inferPhaseColors(image, period);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ph = x % period;
      const pm = premulAt(image, x, y);
      const ref = phaseColors[ph];
      const dist = Math.max(...[0, 1, 2, 3].map((c) => Math.abs(pm[c] - ref[c])));
      mask[y * width + x] = dist <= shadingTolerance ? 1 : 0;
    }
  }
  return mask;
}

function normalizeOverprint(raw, image) {
  if (!Array.isArray(raw)) return [];
  const {width} = image;
  return raw.map((p, i) => {
    const id = p.id ?? p.name ?? `OP${i + 1}`;
    let x = null;
    let y = null;
    let originalId = null;
    if (p.source != null) {
      if (Array.isArray(p.source)) [x, y] = p.source.map(Number);
      else {
        originalId = Number(p.source);
        x = originalId % width;
        y = Math.floor(originalId / width);
      }
    } else if (p.original != null) {
      if (Array.isArray(p.original)) [x, y] = p.original.map(Number);
      else {
        originalId = Number(p.original);
        x = originalId % width;
        y = Math.floor(originalId / width);
      }
    } else if (p.at != null) {
      [x, y] = p.at.map(Number);
    }
    let lo = p.range?.[0] ?? p.min ?? p.lo ?? null;
    let hi = p.range?.[1] ?? p.max ?? p.hi ?? null;
    let locked = p.locked ?? p.column ?? p.col ?? p.lockedColumn ?? null;
    if (locked != null) {
      locked = Number(locked);
      if (lo == null) lo = locked;
      if (hi == null) hi = locked;
    }
    if (lo == null || hi == null) throw new Error(`套印点 ${id} 缺少成图列范围 range:[lo,hi]。`);
    lo = Number(lo); hi = Number(hi);
    if (lo > hi) [lo, hi] = [hi, lo];
    const row = p.row == null ? y : Number(p.row);
    const isNew = Boolean(p.new ?? p.selectable ?? (p.source == null && p.original == null && p.at == null));
    return {
      id: String(id),
      x: x == null ? null : Number(x),
      y: y == null ? null : Number(y),
      originalId: originalId ?? (x != null && y != null ? y * width + x : null),
      lo, hi,
      locked: locked == null ? null : locked,
      row: row == null ? null : row,
      isNew,
      candidates: Array.isArray(p.candidates) ? p.candidates : null,
    };
  });
}

/**
 * Validate and normalize a raw work order. `image` may be supplied directly
 * (in-process) or via raw.image; the CLI attaches the decoded poster PNG.
 */
export function normalizeWorkOrder(raw, options = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('工单必须是 JSON 对象。');
  const width = Number(raw.width ?? raw.W ?? raw.image?.width);
  const height = Number(raw.height ?? raw.H ?? raw.image?.height);
  const image = asImage(options.image ?? raw.image, width, height);
  const W = image.width;
  const H = image.height;

  const period = Math.floor(Number(raw.period ?? raw.P ?? raw.周期));
  if (!Number.isInteger(period) || period < 1) throw new Error('工单周期 period 必须是正整数。');
  if (period > W) throw new Error(`周期 ${period} 大于海报宽度 ${W}。`);

  let sites = Math.floor(Number(raw.sites ?? raw.insertions ?? raw.K ?? raw.插入处数 ?? 1));
  if (!Number.isInteger(sites) || sites < 1) throw new Error('sites（每行列插入处数）必须是正整数。');
  if (raw.targetWidth != null) {
    const extra = Number(raw.targetWidth) - W;
    if (extra <= 0 || extra % period !== 0) throw new Error('targetWidth 与原宽之差必须是周期的正整数倍。');
    sites = extra / period;
  }
  if (sites * period > W) {
    // Each site needs a disjoint P-segment inside the row plus the right-shading tail.
    throw new Error(`插入处数 ${sites} × 周期 ${period} 超过海报宽度 ${W}，源段无法不交叠。`);
  }

  const convention = raw.phaseConvention ?? raw.phase_convention ?? 'zero';
  if (!['zero', 'one'].includes(convention)) throw new Error("phaseConvention 只能是 'zero' 或 'one'。");
  const phaseOffset = Number(raw.phaseOffset ?? 0);
  const tolerance = normalizeTolerance(raw.tolerance ?? raw.tol ?? raw.容差, 4);

  let phaseTargets = raw.phaseTargets ?? raw.phase_targets ?? raw.相位目标差 ?? null;
  if (phaseTargets == null) {
    const phaseColors = inferPhaseColors(image, period);
    phaseTargets = inferPhaseTargets(phaseColors, period);
    var targetsInferred = true;
  } else {
    if (phaseTargets.length !== period) throw new Error(`phaseTargets 长度必须等于周期 ${period}。`);
    phaseTargets = phaseTargets.map((t) => {
      const v = Array.isArray(t) ? t : [t.r, t.g, t.b, t.a ?? 0];
      return [0, 1, 2, 3].map((c) => Number(v[c] ?? (c < 3 ? v[Math.min(2, v.length - 1)] : 0)));
    });
    var targetsInferred = false;
  }

  const copyableDomains = normalizeDomains(
    raw.copyableDomains ?? raw.domains ?? raw.可复制域 ?? raw.copyable_domains, H, W,
  );

  const forbiddenStrokes = raw.forbiddenStrokes ?? raw.forbidden_strokes ?? raw.禁复制笔迹 ?? raw.strokes ?? [];
  const forbiddenCells = raw.forbiddenCells ?? raw.forbidden_cells ?? raw.禁格 ?? [];
  const forbiddenMask = raw.forbiddenMask instanceof Uint8Array || raw.forbiddenMask instanceof Uint8ClampedArray
    ? Uint8Array.from(raw.forbiddenMask)
    : rasterizeForbidden(W, H, forbiddenStrokes, forbiddenCells);

  const shadingTolerance = Number(raw.shadingTolerance ?? raw.shading_tolerance ?? 14);
  const shadingMask = normalizeShadingMask(raw.shadingMask ?? raw.shading ?? raw.底纹掩码 ?? null, image, period, shadingTolerance);

  const overprint = normalizeOverprint(raw.overprint ?? raw.overprintPoints ?? raw.套印点 ?? raw.registration ?? [], image);

  const tieBreak = raw.tieBreak ?? 'lexicographic';
  if (!['lexicographic', 'first-fit'].includes(tieBreak)) throw new Error("tieBreak 仅支持 'lexicographic'。");

  return {
    format: WORKORDER_FORMAT,
    width: W, height: H, image,
    period, sites, phaseConvention: convention, phaseOffset,
    tolerance, phaseTargets, targetsInferred,
    copyableDomains, forbiddenStrokes, forbiddenCells, forbiddenMask,
    shadingMask, shadingTolerance,
    overprint, tieBreak,
    seal: raw.seal ?? raw.章印 ?? null,
    raw,
  };
}

/** Convenience: phase for a finished 0-based column under the normalized order. */
export function phaseFor(wo, finishedCol0) {
  return phaseOfColumn(finishedCol0, wo.period, wo.phaseConvention, wo.phaseOffset);
}

/** Recompute the two new-seam metrics for one chosen source start in row y. */
export function seamMetrics(wo, y, s) {
  const {image, period: P} = wo;
  // Seam A: source segment end (s+P-1) -> copy first cell (= source start s).
  const dA = premulAbsDiff(image, s + P - 1, y, s, y);
  // Seam B: copy last cell (= source end s+P-1) -> original cell after segment (s+P).
  const dB = premulAbsDiff(image, s + P - 1, y, s + P, y);
  const phi = phaseFor(wo, s + P); // both right cells share this phase (shift multiples of P)
  const target = wo.phaseTargets[phi];
  const devA = dA.map((v, c) => Math.abs(v - target[c]));
  const devB = dB.map((v, c) => Math.abs(v - target[c]));
  const cost = devA.reduce((a, b) => a + b, 0) + devB.reduce((a, b) => a + b, 0);
  return {phi, dA, dB, target, devA, devB, cost};
}
