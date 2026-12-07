// Color + geometry helpers for the periodic-expansion work order.
// All seam metrics use PREMULTIPLIED alpha channels ("逐预乘色通道"):
//   pm_c = c * a / 255  (range 0..255 per channel)
// so that translucent residual RGB cannot drive a seam difference.

export const CHANNELS = ['r', 'g', 'b', 'a'];

/** Premultiplied RGBA of one pixel at (x,y) in an RGBA image. */
export function premulAt(image, x, y) {
  const i = (y * image.width + x) * 4;
  const d = image.data;
  const a = d[i + 3] / 255;
  return [d[i] * a, d[i + 1] * a, d[i + 2] * a, d[i + 3] * a];
}

/** Absolute per-channel premultiplied difference between two pixels. */
export function premulAbsDiff(image, x1, y1, x2, y2) {
  const p = premulAt(image, x1, y1);
  const q = premulAt(image, x2, y2);
  return [0, 1, 2, 3].map((c) => Math.abs(p[c] - q[c]));
}

/**
 * Phase of a finished column under the work-order convention.
 *  - 'zero' (default): phase = col0 % period          (col0 is 0-based)
 *  - 'one':            phase = (col0 + 1) % period    (1-based 列号 mod 周期)
 * `phaseOffset` is an extra integer shift added before the modulo.
 */
export function phaseOfColumn(col0, period, convention = 'zero', phaseOffset = 0) {
  const label = convention === 'one' ? col0 + 1 : col0;
  return ((label + phaseOffset) % period + period) % period;
}

/** Sum of absolute deviations between a measured diff vector and a target vector. */
export function deviationSum(measured, target, channels = 4) {
  let sum = 0;
  const devs = [];
  for (let c = 0; c < channels; c++) {
    const dev = Math.abs(measured[c] - target[c]);
    devs.push(dev);
    sum += dev;
  }
  return {sum, devs};
}

/** Per-channel tolerance vector from a scalar, array, or {r,g,b,a} work-order field. */
export function normalizeTolerance(raw, channels = 4) {
  if (raw == null) return new Array(channels).fill(8);
  if (typeof raw === 'number') return new Array(channels).fill(raw);
  if (Array.isArray(raw)) {
    const out = new Array(channels).fill(0);
    for (let c = 0; c < channels; c++) out[c] = raw[c] ?? raw[raw.length - 1] ?? 0;
    return out;
  }
  if (typeof raw === 'object') {
    const keys = ['r', 'g', 'b', 'a'];
    return keys.slice(0, channels).map((k, c) => Number(raw[k] ?? raw[CHANNELS[c]] ?? 0));
  }
  throw new Error('容差 tolerance 必须是数字或每通道数组。');
}

/** Point-to-segment distance (cell units), used to rasterize forbidden brush strokes. */
export function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * Rasterize brush strokes / explicit cells into a Uint8Array(width*height) forbidden mask.
 * strokes: [{points:[[x,y],...], radius:number}]  (coordinates may be fractional)
 * cells:   [[x,y],...] explicit forbidden cell coordinates (integers)
 */
export function rasterizeForbidden(width, height, strokes = [], cells = []) {
  const mask = new Uint8Array(width * height);
  const mark = (x, y) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi >= 0 && xi < width && yi >= 0 && yi < height) mask[yi * width + xi] = 1;
  };
  for (const [x, y] of cells) mark(x, y);
  for (const stroke of strokes) {
    const pts = stroke.points ?? stroke.pts ?? [];
    const radius = Number(stroke.radius ?? stroke.r ?? 1);
    const r2 = radius * radius;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - radius));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radius));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - radius));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radius));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (distanceToSegment(x + 0.5, y + 0.5, ax, ay, bx, by) <= radius + 0.5) {
            // Cell-center distance with a half-cell cover margin matches brush stamps.
            mask[y * width + x] = 1;
          } else if ((x - ax) ** 2 + (y - ay) ** 2 <= r2 || (x - bx) ** 2 + (y - by) ** 2 <= r2) {
            mask[y * width + x] = 1;
          }
        }
      }
    }
    if (pts.length === 1) {
      const [cx, cy] = pts[0];
      for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(height - 1, Math.ceil(cy + radius)); y++) {
        for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(width - 1, Math.ceil(cx + radius)); x++) {
          if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= (radius + 0.5) ** 2) mask[y * width + x] = 1;
        }
      }
    }
  }
  return mask;
}

/** Deterministic mulberry32 PRNG for reproducible instance generation / noise. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
