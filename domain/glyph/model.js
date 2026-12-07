// Glyph-grid instance model.
//
// The puzzle is defined on a logical grid of 墨格 (ink cells). When the source
// is a raster image, `cell` is the original ink-grid cell size (原墨格字号) in
// pixels: each logical cell is a `cell × cell` block. The solver cuts the
// logical grid; colors are only used for the per-cut image energy.
//
// Cell kinds:
//   ink  (#)  墨 — strokes; 4-connected components are the original 字.
//   white(.)   白 — background; 8-connected components are 外白 (touching the
//                   canvas border) or 字腔 (enclosed cavities).
//   pin  (P)   白底针 — a marked marker sitting in a white cavity; it is
//                   passable for white connectivity and carries stable id.

export const INK = 0;
export const WHITE = 1;
export const PIN = 2;

export const KIND_NAME = [ 'ink', 'white', 'pin' ];

export const DEFAULT_PALETTE = {
  ink: [24, 24, 28, 255],
  white: [252, 252, 250, 255],
  pin: [224, 57, 62, 255],
};

const INK_CHARS = new Set(['#', '█', '■', '墨', 'I', '1', '黑']);
const PIN_CHARS = new Set(['P', '@', '针', 'R', '*', '★', '红']);
const WHITE_CHARS = new Set(['.', ' ', '·', '○', '白', '-', '0', '□']);

export function kindFromChar(ch) {
  if (INK_CHARS.has(ch)) return INK;
  if (PIN_CHARS.has(ch)) return PIN;
  if (WHITE_CHARS.has(ch)) return WHITE;
  // Fall back: any other non-space glyph that is not a known marker is ink.
  return INK;
}

function normalizeColor(value, fallback) {
  if (Array.isArray(value) && value.length >= 3) {
    return [Number(value[0]) | 0, Number(value[1]) | 0, Number(value[2]) | 0, value.length > 3 ? Number(value[3]) | 0 : 255];
  }
  return fallback.slice();
}

// Build an instance from a compact description.
// spec: { name?, cell?, target:{width,height}, palette?, grid?:string[],
//         rows?:string[], pins?:[{x,y,id}], cells?:[{t,x,y,pin}] , width?,height? }
export function makeInstance(spec) {
  const rows = spec.grid ?? spec.rows ?? null;
  let width = Number.isInteger(spec.width) ? spec.width : 0;
  let height = Number.isInteger(spec.height) ? spec.height : 0;
  if (rows) {
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('网格不能为空。');
    height = rows.length;
    width = Math.max(...rows.map(r => [...String(r)].length));
  } else if (Array.isArray(spec.cells)) {
    if (!width || !height) throw new Error('使用 cells 时必须提供 width 与 height。');
  } else {
    throw new Error('实例需要 grid/rows 字符行或 cells 数组。');
  }
  if (!width || !height) throw new Error('无法确定网格宽高。');

  const kind = new Uint8Array(width * height).fill(WHITE);
  const pinId = new Int32Array(width * height).fill(-1);
  const pinDefs = []; // {id,index,x,y}

  if (rows) {
    let autoPin = 0;
    for (let y = 0; y < height; y++) {
      const chars = [...String(rows[y])];
      for (let x = 0; x < chars.length; x++) {
        const k = kindFromChar(chars[x]);
        const at = y * width + x;
        kind[at] = k;
        if (k === PIN) {
          const id = spec.pinIds?.[`${x},${y}`] ?? `pin${autoPin++}`;
          pinId[at] = pinDefs.length;
          pinDefs.push({ id: String(id), index: at, x, y });
        }
      }
    }
  } else if (Array.isArray(spec.cells)) {
    for (const c of spec.cells) {
      const at = c.y * width + c.x;
      if (c.t === 'ink' || c.kind === 'ink') kind[at] = INK;
      else if (c.t === 'pin' || c.kind === 'pin') {
        kind[at] = PIN;
        pinId[at] = pinDefs.length;
        pinDefs.push({ id: String(c.pin ?? c.id ?? `pin${pinDefs.length}`), index: at, x: c.x, y: c.y });
      } else kind[at] = WHITE;
    }
  }

  // Explicit pin coordinates (may mark a '.' cell as a pin).
  if (Array.isArray(spec.pins)) {
    for (const p of spec.pins) {
      const x = Number(p.x), y = Number(p.y);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
        throw new Error(`针坐标越界：(${p.x},${p.y})。`);
      }
      const at = y * width + x;
      if (pinId[at] === -1) {
        pinId[at] = pinDefs.length;
        pinDefs.push({ id: String(p.id ?? `pin${pinDefs.length}`), index: at, x, y });
      }
      kind[at] = PIN;
    }
  }

  const target = spec.target ?? spec.request ?? null;
  if (!target || !Number.isInteger(target.width) || !Number.isInteger(target.height)) {
    throw new Error('必须给出整数目标宽高 target:{width,height}。');
  }
  if (target.width < 1 || target.height < 1) throw new Error('目标宽高至少为 1。');
  if (target.width > width || target.height > height) throw new Error('目标宽高不能大于原网格。');

  const palette = {
    ink: normalizeColor(spec.palette?.ink, DEFAULT_PALETTE.ink),
    white: normalizeColor(spec.palette?.white, DEFAULT_PALETTE.white),
    pin: normalizeColor(spec.palette?.pin, DEFAULT_PALETTE.pin),
  };

  return {
    format: 'glyph-grid/1',
    name: spec.name ?? 'glyph',
    cell: Number.isInteger(spec.cell) && spec.cell > 0 ? spec.cell : 1,
    width, height, kind, pinId, pinDefs,
    target: { width: target.width, height: target.height },
    palette,
    meta: spec.meta ?? {},
  };
}

// Parse a JSON instance document (see examples/glyph-demo.json).
export function parseInstanceJson(text) {
  const doc = JSON.parse(text);
  return makeInstance(doc);
}

// Parse a plain-text grid: optional leading lines of `# key: value` headers.
export function parseGridText(text, cli = {}) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const headers = {};
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(/^\s*#\s*([A-Za-z_]+)\s*:\s*(.+?)\s*$/);
    if (m && rows.length === 0) headers[m[1].toLowerCase()] = m[2];
    else rows.push(line.replace(/\s+$/g, ''));
  }
  const target = cli.target ?? (headers.target ? parseWH(headers.target) : null);
  if (!target) throw new Error('文本网格需要通过 --target WxH 或 `# target: WxH` 给出目标尺寸。');
  return makeInstance({
    name: cli.name ?? headers.name ?? 'text-grid',
    cell: Number(cli.cell ?? headers.cell ?? 1),
    grid: rows,
    target,
    palette: cli.palette ?? undefined,
  });
}

export function parseWH(value) {
  if (typeof value === 'object' && value) return { width: Number(value.width), height: Number(value.height) };
  const m = String(value).match(/^\s*(\d+)\s*[x×*,]\s*(\d+)\s*$/i);
  if (!m) throw new Error(`无法解析目标尺寸：${value}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function colorDist(a, b) {
  const da = a[3] / 255;
  const db = b[3] / 255;
  if (da < 0.5 || db < 0.5) return Infinity;
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

// Convert a raster image (decoded PNG RGBA) plus cell size into a logical grid
// specification by sampling the center of every 字号×字号 block and classifying
// against the palette (ink / white / pin).
export function rasterToGridSpec(image, cell, palette = DEFAULT_PALETTE) {
  const { width: pw, height: ph, data } = image;
  const cols = Math.floor(pw / cell);
  const rows = Math.floor(ph / cell);
  if (cols < 1 || rows < 1) throw new Error(`图像 ${pw}×${ph} 相对字号 ${cell} 太小。`);
  const grid = [];
  const pins = [];
  for (let y = 0; y < rows; y++) {
    let row = '';
    for (let x = 0; x < cols; x++) {
      const sx = Math.min(pw - 1, x * cell + Math.floor(cell / 2));
      const sy = Math.min(ph - 1, y * cell + Math.floor(cell / 2));
      const at = (sy * pw + sx) * 4;
      const px = [data[at], data[at + 1], data[at + 2], data[at + 3]];
      const dInk = colorDist(px, palette.ink);
      const dWhite = colorDist(px, palette.white);
      const dPin = colorDist(px, palette.pin);
      const best = Math.min(dInk, dWhite, dPin);
      if (best === dPin && dPin < dInk * 4 && dPin < dWhite * 4) {
        row += 'P';
        pins.push({ x, y, id: `pin${pins.length}` });
      } else if (dInk <= dWhite && dInk <= dPin) row += '#';
      else row += '.';
    }
    grid.push(row);
  }
  return { width: cols, height: rows, grid, pins, cell };
}

export function kindColor(inst, k) {
  return k === INK ? inst.palette.ink : k === PIN ? inst.palette.pin : inst.palette.white;
}

// Render the logical grid (an array of original indices into `inst`) to RGBA
// pixels at `cell` scale. `stateOrOrig` may be a state `{w,h,orig}`, a raw
// origin array (Int32Array), or the instance itself (identity mapping).
// `labelColor` optionally maps a logical position to an override RGBA color
// (used by the trace/provenance image).
export function renderGridRgba(inst, stateOrOrig, opts = {}) {
  const cell = opts.cell ?? inst.cell;
  let w, h, orig;
  if (ArrayBuffer.isView(stateOrOrig) || Array.isArray(stateOrOrig)) {
    w = inst.width; h = inst.height; orig = stateOrOrig;
  } else if (stateOrOrig?.orig) {
    w = stateOrOrig.w ?? inst.width; h = stateOrOrig.h ?? inst.height; orig = stateOrOrig.orig;
  } else {
    w = inst.width; h = inst.height;
    orig = new Int32Array(w * h);
    for (let i = 0; i < orig.length; i++) orig[i] = i;
  }
  const pw = w * cell, ph = h * cell;
  const pixels = new Uint8ClampedArray(pw * ph * 4);
  const override = opts.override; // (x,y,origIndex)=>[r,g,b,a]|null
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = orig[y * w + x];
      const k = inst.kind[o];
      const c = (override ? override(x, y, o, k) : null) ?? kindColor(inst, k);
      for (let by = 0; by < cell; by++) {
        for (let bx = 0; bx < cell; bx++) {
          const px = x * cell + bx, py = y * cell + by;
          const at = (py * pw + px) * 4;
          pixels[at] = c[0]; pixels[at + 1] = c[1]; pixels[at + 2] = c[2]; pixels[at + 3] = c[3] ?? 255;
        }
      }
    }
  }
  return { width: pw, height: ph, data: pixels };
}

export function gridToAscii(inst, stateOrOrig) {
  let w, h, orig;
  if (ArrayBuffer.isView(stateOrOrig) || Array.isArray(stateOrOrig)) {
    w = inst.width; h = inst.height; orig = stateOrOrig;
  } else if (stateOrOrig?.orig) {
    w = stateOrOrig.w ?? inst.width; h = stateOrOrig.h ?? inst.height; orig = stateOrOrig.orig;
  } else {
    w = inst.width; h = inst.height;
    orig = new Int32Array(w * h);
    for (let i = 0; i < orig.length; i++) orig[i] = i;
  }
  const chars = { [INK]: '#', [WHITE]: '.', [PIN]: 'P' };
  const out = [];
  for (let y = 0; y < h; y++) {
    let line = '';
    for (let x = 0; x < w; x++) line += chars[inst.kind[orig[y * w + x]]] ?? '?';
    out.push(line);
  }
  return out.join('\n');
}
