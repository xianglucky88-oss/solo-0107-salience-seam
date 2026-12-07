// Final-state verification. The task says only the final cavities and
// connectivity are adjudicated (只验最终字腔和连通); every rule below is
// evaluated on the cropped grid with provenance labels back to the original.
import { INK, PIN } from './model.js';

const D4 = [ [1, 0], [-1, 0], [0, 1], [0, -1] ];
const D8 = [ [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1] ];

function components(w, h, pass, neighbors) {
  const label = new Int32Array(w * h).fill(-1);
  const comps = [];
  for (let sy = 0; sy < h; sy++) for (let sx = 0; sx < w; sx++) {
    const start = sy * w + sx;
    if (label[start] !== -1 || !pass(sx, sy, start)) continue;
    const id = comps.length;
    const cells = [];
    const queue = [start];
    label[start] = id;
    while (queue.length) {
      const at = queue.pop();
      cells.push(at);
      const x = at % w, y = (at / w) | 0;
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
  return { label, comps };
}

// Build the full per-output-cell provenance label map.
export function labelOutput(inst, analysis, state) {
  const { w, h, orig } = state;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [];
    for (let x = 0; x < w; x++) {
      const pos = y * w + x;
      const o = orig[pos];
      const k = inst.kind[o];
      row.push({
        x, y, o,
        ox: o % inst.width, oy: (o / inst.width) | 0,
        kind: k === INK ? 'ink' : k === PIN ? 'pin' : 'white',
        char: analysis.charOf[o] >= 0 ? analysis.charOf[o] : null,
        cav: analysis.cavOf[o] >= 0 ? analysis.cavOf[o] : null,
        origOuter: analysis.cavOf[o] >= 0 ? analysis.cavs[analysis.cavOf[o]].outer : null,
        pin: k === PIN && analysis.pinId[o] >= 0 ? analysis.pins[analysis.pinId[o]].id : null,
      });
    }
    rows.push(row);
  }
  return rows;
}

export function verifyFinal(inst, analysis, state, target) {
  return verifyState(inst, analysis, state, target, true);
}

// Lightweight adjudication used inside search leaves: identical rules, but it
// does not build the per-cell label table (only the delivered result needs it).
export function verifyState(inst, analysis, state, target, withLabels = false) {
  const errors = [];
  const fail = (code, message, details = {}) => errors.push({ code, message, details });
  const { w, h, orig } = state;

  if (w !== target.width || h !== target.height) {
    fail('BAD_DIMENSIONS', `成品尺寸 ${w}×${h} ≠ 目标 ${target.width}×${target.height}。`);
  }

  const outKind = new Uint8Array(w * h);
  for (let i = 0; i < orig.length; i++) outKind[i] = inst.kind[orig[i]];

  // --- Pins: identity and survival (no moving / deleting / recoloring) ----
  const pinPositions = new Map(); // original pin index -> output positions
  for (let pos = 0; pos < orig.length; pos++) {
    const o = orig[pos];
    if (inst.kind[o] === PIN) {
      if (!pinPositions.has(o)) pinPositions.set(o, []);
      pinPositions.get(o).push(pos);
    }
  }
  for (const p of analysis.pins) {
    const where = pinPositions.get(p.index) ?? [];
    if (where.length !== 1 || outKind[where[0]] !== PIN) {
      fail('PIN_LOST', `针 ${p.id} 未能保持唯一原身份（出现 ${where.length} 次）。`, { pin: p.id });
    }
  }
  if (pinPositions.size !== analysis.pins.length) {
    fail('PIN_COUNT', `成品针数 ${pinPositions.size} ≠ 原针数 ${analysis.pins.length}。`);
  }

  // --- Ink characters: non-empty, 4-connected, distinct chars don't stick
  const inkComp = components(w, h, (_x, _y, pos) => outKind[pos] === INK, D4);
  const charToComps = new Map(analysis.chars.map(c => [c.id, new Set()]));
  for (const comp of inkComp.comps) {
    const chars = new Set();
    for (const pos of comp.cells) chars.add(analysis.charOf[orig[pos]]);
    if (chars.size > 1) {
      fail('CHARS_STUCK', `异字墨格共边粘连：输出墨连通块包含字 ${[...chars].map(id => `C${id}`).join('、')}。`,
        { comp: comp.id, chars: [...chars] });
    }
    for (const cid of chars) charToComps.get(cid)?.add(comp.id);
  }
  for (const c of analysis.chars) {
    let surviving = 0;
    for (let pos = 0; pos < orig.length; pos++) {
      const o = orig[pos];
      if (inst.kind[o] === INK && analysis.charOf[o] === c.id) surviving++;
    }
    if (surviving === 0) {
      fail('CHAR_EMPTY', `字 C${c.id} 的墨格被全部删空。`, { char: c.id });
    } else if ((charToComps.get(c.id)?.size ?? 0) !== 1) {
      fail('CHAR_SPLIT', `字 C${c.id} 幸存墨格在成品中不连通（${charToComps.get(c.id)?.size ?? 0} 块）。`, { char: c.id });
    }
  }

  // --- White regions (8-connectivity; pins pass as white) ----------------
  const whiteComp = components(w, h, (_x, _y, pos) => outKind[pos] !== INK, D8);
  const compCavSet = new Map(); // comp id -> Set<original cav id>
  const closedCavComps = new Map(); // original enclosed cav id -> [comp ids]
  const compBorder = new Map();
  for (const comp of whiteComp.comps) {
    const cavs = new Set();
    let border = false;
    for (const pos of comp.cells) {
      const x = pos % w, y = (pos / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      const cav = analysis.cavOf[orig[pos]];
      if (cav >= 0) cavs.add(cav);
    }
    compCavSet.set(comp.id, cavs);
    compBorder.set(comp.id, border);
    if (!border) {
      if (cavs.size !== 1) {
        fail('CLOSED_MIXED_ORIGIN', `成品闭腔 #${comp.id} 混合了多个原字腔：${[...cavs].map(c => `K${c}`).join('、')}。`,
          { comp: comp.id, cavs: [...cavs] });
      } else {
        const [cav] = [...cavs];
        if (analysis.cavs[cav]?.outer) {
          fail('CLOSED_FROM_OUTER', `成品闭腔 #${comp.id} 含有原外白格（原腔 K${cav} 为外白）。`, { comp: comp.id, cav });
        } else {
          if (!closedCavComps.has(cav)) closedCavComps.set(cav, []);
          closedCavComps.get(cav).push(comp.id);
        }
      }
    }
  }
  for (const [cav, compIds] of closedCavComps) {
    if (compIds.length > 1) {
      fail('ORIG_CAVITY_SPLIT', `原字腔 K${cav} 分裂为 ${compIds.length} 个成品闭腔。`, { cav, comps: compIds });
    }
  }

  // --- Pinned cavities keep identity and sole-owner surrounding ink ------
  for (const p of analysis.pins) {
    const where = pinPositions.get(p.index) ?? [];
    if (where.length !== 1) continue; // PIN_LOST already reported
    const pinPos = where[0];
    const compId = whiteComp.label[pinPos];
    if (compId < 0) { fail('PIN_NO_WHITE_REGION', `针 ${p.id} 不在白区中。`, { pin: p.id }); continue; }
    if (compBorder.get(compId)) {
      fail('PIN_TO_OUTER', `针 ${p.id} 随裁幅落入成品外白，原封闭字腔被打开。`, { pin: p.id, comp: compId });
      continue;
    }
    const cavs = compCavSet.get(compId);
    if (!cavs || cavs.size !== 1 || !cavs.has(p.cavId)) {
      fail('PIN_CAVITY_IDENTITY', `针 ${p.id} 的成品闭腔不对应原腔 K${p.cavId}。`, { pin: p.id, cavs: [...(cavs ?? [])] });
      continue;
    }
    // Edge-adjacent ink around the final cavity must belong only to the
    // pin's original owner character (围墨仍只属原字).
    const boundaryChars = new Set();
    const comp = whiteComp.comps[compId];
    for (const pos of comp.cells) {
      const x = pos % w, y = (pos / w) | 0;
      for (const [dx, dy] of D4) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const npos = ny * w + nx;
        if (outKind[npos] === INK) boundaryChars.add(analysis.charOf[orig[npos]]);
      }
    }
    const owner = p.ownerChars.length === 1 ? p.ownerChars[0] : null;
    if (boundaryChars.size === 0) {
      fail('PIN_CAVITY_NO_INK', `针 ${p.id} 的成品腔没有围墨。`, { pin: p.id });
    } else if (owner === null || !boundaryChars.has(owner) || boundaryChars.size !== 1) {
      fail('PIN_CAVITY_OWNER',
        `针 ${p.id} 的围墨不再只属原字 C${owner ?? '?'}：现接触字 ${[...boundaryChars].map(c => `C${c}`).join('、')}。`,
        { pin: p.id, owner, boundaryChars: [...boundaryChars] });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    outputInkComps: inkComp.comps.map(c => ({ id: c.id, cells: c.cells.length })),
    outputWhiteComps: whiteComp.comps.map(c => ({ id: c.id, cells: c.cells.length, outer: compBorder.get(c.id) })),
    ...(withLabels ? { labels: labelOutput(inst, analysis, state) } : {}),
  };
}
