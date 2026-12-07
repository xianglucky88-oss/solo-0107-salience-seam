// Semantic analysis of the original glyph grid:
//   墨  -> 4-connected (共边) components = original 字, stable char ids.
//   白/针 -> 8-connected (共边或共角) components = 外白 (touch border) or 字腔.
// Pins keep their identity and belong to exactly one white component.
import { INK, PIN, WHITE } from './model.js';

const D4 = [ [1, 0], [-1, 0], [0, 1], [0, -1] ];
const D8 = [ [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1] ];

function labelComponents(w, h, pass, neighbors) {
  const label = new Int32Array(w * h).fill(-1);
  const comps = [];
  for (let sy = 0; sy < h; sy++) {
    for (let sx = 0; sx < w; sx++) {
      const start = sy * w + sx;
      if (label[start] !== -1 || !pass(sx, sy, start)) continue;
      const id = comps.length;
      const cells = [];
      const queue = [start];
      label[start] = id;
      while (queue.length) {
        const at = queue.pop();
        const x = at % w, y = (at / w) | 0;
        cells.push(at);
        for (const [dx, dy] of neighbors) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const nat = ny * w + nx;
          if (label[nat] !== -1 || !pass(nx, ny, nat)) continue;
          label[nat] = id;
          queue.push(nat);
        }
      }
      comps.push({ id, cells });
    }
  }
  return { label, comps };
}

export function analyze(inst) {
  const { width: w, height: h, kind } = inst;

  // --- Ink characters: 4-connectivity -------------------------------------
  const ink = labelComponents(w, h, (_x, _y, at) => kind[at] === INK, D4);
  const charOf = ink.label;
  const chars = ink.comps.map(c => {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (const at of c.cells) {
      const x = at % w, y = (at / w) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return { id: c.id, cells: c.cells, bbox: { minX, minY, maxX, maxY }, inkCount: c.cells.length };
  });

  // --- White cavities / outer white: 8-connectivity (pins pass) -----------
  const white = labelComponents(w, h, (_x, _y, at) => kind[at] === WHITE || kind[at] === PIN, D8);
  const cavOf = white.label;
  const cavs = white.comps.map(c => {
    let outer = false;
    const pins = [];
    const charSet = new Set();
    for (const at of c.cells) {
      const x = at % w, y = (at / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) outer = true;
      if (kind[at] === PIN) pins.push(inst.pinId[at]);
      // Edge-adjacent ink characters (共边接触).
      for (const [dx, dy] of D4) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nat = ny * w + nx;
        if (kind[nat] === INK) charSet.add(charOf[nat]);
      }
    }
    return {
      id: c.id, cells: c.cells, outer,
      pins: pins.sort((a, b) => a - b),
      touchChars: [...charSet].sort((a, b) => a - b),
    };
  });

  // Pin -> cavity / owner lookup.
  const pins = inst.pinDefs.map((p, i) => ({
    ...p,
    ordinal: i,
    cavId: cavOf[p.index],
    cavOuter: cavs[cavOf[p.index]]?.outer ?? true,
    ownerChars: cavs[cavOf[p.index]]?.touchChars ?? [],
  }));

  const analysis = { w, h, kind, pinId: inst.pinId, charOf, chars, cavOf, cavs, pins };
  analysis.rejections = adjudicate(analysis, inst);
  return analysis;
}

// The three 退单 conditions from the specification, evaluated on the input.
export function adjudicate(a) {
  const reasons = [];
  const push = (code, message, details = {}) => reasons.push({ code, message, details });

  for (const p of a.pins) {
    if (p.cavOuter) {
      push('PIN_ON_OUTER_WHITE', `针 ${p.id} 落在通画幅边界的外白中，退单。`, { pin: p.id, x: p.x, y: p.y });
    }
    if (p.ownerChars.length > 1) {
      push('MARKED_CAVITY_TOUCHES_MULTIPLE_CHARS',
        `针 ${p.id} 的标记腔共边接触多个字（字编号 ${p.ownerChars.map(id => `C${id}`).join('、')}），退单。`,
        { pin: p.id, cavId: p.cavId, chars: p.ownerChars });
    }
  }
  for (const cav of a.cavs) {
    if (cav.pins.length >= 2) {
      push('TWO_PINS_IN_ONE_CAVITY',
        `同一字腔（腔 #${cav.id}）内有 ${cav.pins.length} 枚针，退单。`,
        { cavId: cav.id, pins: cav.pins.map(i => a.pins[i]?.id ?? `pin${i}`) });
    }
  }
  return reasons;
}

// Original label of an original cell index.
export function originLabel(a, o) {
  return {
    kind: a.kind[o],
    char: a.charOf[o] >= 0 ? a.charOf[o] : null,
    cav: a.cavOf[o] >= 0 ? a.cavOf[o] : null,
    pin: a.kind[o] === PIN && a.pinId[o] >= 0 ? a.pins[a.pinId[o]]?.id ?? null : null,
  };
}
