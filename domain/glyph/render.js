// Serialize a solve result into the traceable deliverable bundle:
//   answer.json  — dimensions, cuts, objective, verdict, per-cell origin labels
//   crop.png     — the final cropped glyph image at 原墨格字号 scale
//   trace.png    — same geometry colored by original 字 / 字腔 / 外白 / 针
//   grid.txt     — final ASCII grid (# 墨, . 白, P 针)
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { encodePng } from './png.js';
import { renderGridRgba, gridToAscii, INK, PIN } from './model.js';

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = t => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255), 255];
}

const CHAR_COLORS = new Map();
function charColor(cid) {
  if (!CHAR_COLORS.has(cid)) CHAR_COLORS.set(cid, hslToRgb((cid * 53 + 12) % 360, 0.62, 0.42));
  return CHAR_COLORS.get(cid);
}
const CAV_COLORS = new Map();
function cavColor(cid) {
  if (!CAV_COLORS.has(cid)) CAV_COLORS.set(cid, hslToRgb((cid * 97 + 190) % 360, 0.5, 0.8));
  return CAV_COLORS.get(cid);
}

// Overlay coloring for the provenance trace image.
export function traceOverride(analysis) {
  return (x, y, o, kind) => {
    if (kind === PIN) return [255, 0, 255, 255];
    if (kind === INK) {
      const cid = analysis.charOf[o];
      return cid >= 0 ? charColor(cid) : [0, 0, 0, 255];
    }
    const cav = analysis.cavOf[o];
    if (cav < 0) return [200, 200, 200, 255];
    return analysis.cavs[cav].outer ? [226, 230, 236, 255] : cavColor(cav);
  };
}

function xyList(indices, w) {
  return indices.map(o => [o % w, (o / w) | 0]);
}

export function buildAnswer(result) {
  const { inst, analysis } = result;
  const base = {
    format: 'glyph-shrink-answer/1',
    name: inst.name,
    status: result.status,
    mode: result.mode ?? null,
    source: { width: inst.width, height: inst.height, cell: inst.cell },
    target: result.target ?? inst.target,
    adjudication: analysis.rejections ?? [],
    pins: analysis.pins.map(p => ({ id: p.id, x: p.x, y: p.y, cavId: p.cavId, outer: p.cavOuter, ownerChars: p.ownerChars })),
    original: {
      grid: gridToAscii(inst, inst),
      characters: analysis.chars.map(c => ({ id: `C${c.id}`, cells: xyList(c.cells, inst.width), bbox: c.bbox })),
      cavities: analysis.cavs.map(c => ({
        id: `K${c.id}`, outer: c.outer,
        cells: xyList(c.cells, inst.width),
        pins: c.pins.map(i => analysis.pins[i]?.id),
        touchChars: c.touchChars.map(id => `C${id}`),
      })),
    },
  };
  if (result.status === 'rejected') return base;
  return {
    ...base,
    objective: result.objective,
    search: result.stats ?? null,
    verdict: { ok: result.verification.ok, errors: result.verification.errors },
    cuts: (result.cuts ?? []).map(c => ({
      index: c.index,
      axis: c.axis,
      axisName: c.axisName,
      path: c.path,
      removedOrigins: c.removedOrigins,
      removedOriginalXY: c.removedOriginalXY,
      inkDeleted: c.inkDeleted,
      imageCost: c.imageCost,
    })),
    output: {
      width: result.state.w,
      height: result.state.h,
      grid: gridToAscii(inst, result.state).split('\n'),
      // Per-output-cell trace: original coordinate + 字/腔/外白/针 identity.
      cells: result.verification.labels.flat(),
    },
  };
}

export function writeArtifacts(result, outDir) {
  mkdirSync(outDir, { recursive: true });
  const answer = buildAnswer(result);
  writeFileSync(join(outDir, 'answer.json'), JSON.stringify(answer, null, 2), 'utf8');

  if (result.status === 'rejected') {
    writeFileSync(join(outDir, 'rejection.json'), JSON.stringify({ status: 'rejected', reasons: result.reasons }, null, 2), 'utf8');
    return { answer };
  }

  const crop = renderGridRgba(result.inst, result.state);
  writeFileSync(join(outDir, 'crop.png'), encodePng(crop.width, crop.height, crop.data));

  const trace = renderGridRgba(result.inst, result.state, { override: traceOverride(result.analysis) });
  writeFileSync(join(outDir, 'trace.png'), encodePng(trace.width, trace.height, trace.data));

  writeFileSync(join(outDir, 'grid.txt'), `${answer.output.grid.join('\n')}\n`, 'utf8');
  return { answer };
}
