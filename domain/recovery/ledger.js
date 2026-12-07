import {readFileSync, writeFileSync} from 'node:fs';
import {
  cellKey, canonical, fingerprintCells, fingerprintBytes, hashEvent, outerId,
} from './identity.js';
import {originalCells, replayEvents, materialize, stripCells, receivedColorCells} from './replay.js';
import {encodePng} from './png.js';

export const SCHEMA = 'narrow-recovery/1';

export function createLedger(sourceRaster, sourceBytes) {
  const cells = originalCells(sourceRaster);
  return {
    schema: SCHEMA,
    original: {
      width: sourceRaster.width,
      height: sourceRaster.height,
      fingerprint: fingerprintCells(cells),
      pngFingerprint: fingerprintBytes(sourceBytes),
    },
    rounds: [],
    events: [],
    cellEvents: {},
    cutLines: [],
    tip: {
      pngFingerprint: fingerprintBytes(sourceBytes),
      fingerprint: fingerprintCells(cells),
      width: sourceRaster.width,
      height: sourceRaster.height,
      xSequence: Array.from({length: sourceRaster.width}, (_, x) => x),
      ySequence: Array.from({length: sourceRaster.height}, (_, y) => y),
      axis: null,
    },
    lastEventHash: 'genesis',
  };
}

export function loadLedger(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveLedger(path, ledger) {
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

function requireWritableRound(ledger, axis, anchorFingerprint) {
  let round = ledger.rounds.find(item => item.status === 'active');
  if (!round) {
    // 开新一轮时锚定当前成品；轮内各刀沿同一连通历史推进，不再回比锚点。
    round = {id: `R${ledger.rounds.length + 1}`, axis, anchorFingerprint,
      status: 'active', restored: false, confirmedAt: null};
    ledger.rounds.push(round);
  }
  if (round.axis !== axis) {
    throw new Error('跨轴操作必须先确认上一轮版式，再另起一轮。');
  }
  return round;
}

// 一次裁幅删除一组连续原稿坐标（整条旧线，不做逐像素部分删除）。
export function crop(ledger, axis, startCoord, count, receivedRaster, receivedBytes) {
  if (axis !== 'x' && axis !== 'y') throw new Error('轴向只能是 x（宽度）或 y（高度）。');
  if (!Number.isInteger(startCoord) || !Number.isInteger(count) || count <= 0) {
    throw new Error('裁幅起点和条数须为正整数。');
  }
  const activeRound = ledger.rounds.find(item => item.status === 'active');
  if (activeRound && activeRound.axis !== axis) {
    throw new Error('当前轮次同轴约束：跨轴裁幅必须先确认版式并另起一轮。');
  }
  const replayed = replayEvents(ledger.events, ledger.original);
  const axisState = replayed.axes.get(axis) ?? {
    sequence: Array.from({length: axis === 'x' ? ledger.original.width : ledger.original.height}, (_, i) => i),
    strips: new Map(),
  };
  const sequence = axisState.sequence;
  const at = sequence.indexOf(startCoord);
  if (at < 0) throw new Error(`原稿坐标 ${startCoord} 不在当前成品序列中。`);
  const coords = sequence.slice(at, at + count);
  if (coords.length !== count) throw new Error('裁幅范围超出当前图幅边。');

  const currentCells = currentColorCells(ledger, replayed, receivedRaster, receivedBytes);
  const removedCells = stripCells(axis, coords,
    replayed.xState.sequence, replayed.yState.sequence);
  const leftCoord = at === 0 ? null : sequence[at - 1];
  const rightCoord = at + count >= sequence.length ? null : sequence[at + count];
  const left = leftCoord === null ? outerId(axis) : (axis === 'x' ? `col:${leftCoord}` : `row:${leftCoord}`);
  const right = rightCoord === null ? outerId(axis) : (axis === 'x' ? `col:${rightCoord}` : `row:${rightCoord}`);

  const event = {
    id: `E${ledger.events.length + 1}`,
    kind: 'crop',
    axis,
    boundary: {left, right},
    removedCoords: coords,
    cells: Object.fromEntries(removedCells.map(key => [key, currentCells[key]])),
    beforeFingerprint: ledger.tip.fingerprint,
  };
  event.hash = hashEvent(redactForHash(event), ledger.lastEventHash);
  ledger.events.push(event);
  ledger.lastEventHash = event.hash;
  for (const key of removedCells) {
    (ledger.cellEvents[key] ??= []).push({event: event.id, action: 'delete'});
  }
  const lineKey = `${left}|${right}`;
  let line = ledger.cutLines.find(item => item.key === lineKey);
  if (!line) {
    line = {key: lineKey, axis, left, right, openedBy: event.id, history: []};
    ledger.cutLines.push(line);
  }
  line.history.push({event: event.id, action: 'open'});

  const round = requireWritableRound(ledger, axis, ledger.tip.fingerprint);
  if (round.restored) {
    throw new Error('本轮已经补回；补后再裁必须确认版式并另起一轮。');
  }
  const tipOutput = advanceTip(ledger, replayed, event, coords, axis, currentCells);
  assertAttachmentNeverWhole(ledger);
  return {event, round, removedCount: removedCells.length, raster: tipOutput.raster, png: tipOutput.png};
}

function advanceTip(ledger, replayed, event, coords, axis, currentCells) {
  const next = replayEvents(ledger.events, ledger.original);
  const colorLibrary = {...currentCells};
  for (const earlier of ledger.events) {
    if (earlier.kind === 'crop') Object.assign(colorLibrary, earlier.cells);
  }
  const raster = materialize(next.xState.sequence, next.yState.sequence,
    ledger.original.width, ledger.original.height,
    key => {
      if (!(key in colorLibrary)) throw new Error(`内部错误：缺少原像素颜色 ${key}`);
      return colorLibrary[key];
    });
  const cells = originalCells(raster);
  const png = encodePng(raster);
  ledger.tip = {
    pngFingerprint: fingerprintBytes(png),
    fingerprint: fingerprintCells(cells),
    width: raster.width,
    height: raster.height,
    xSequence: next.xState.sequence,
    ySequence: next.yState.sequence,
    axis,
  };
  return {raster, png};
}

// 重开时验证：实收 PNG 的字节与语义指纹、逐刀重放、等尺寸像素篡改、附件边界。
export function verify(ledger, receivedRaster, receivedBytes) {
  const failures = [];
  const expectedBytes = fingerprintBytes(receivedBytes);
  if (expectedBytes !== ledger.tip.pngFingerprint) {
    failures.push(`实收 PNG 字节指纹不符：期望 ${ledger.tip.pngFingerprint}，实收 ${expectedBytes}。`);
  }
  if (receivedRaster.width !== ledger.tip.width || receivedRaster.height !== ledger.tip.height) {
    failures.push(`成品尺寸不符：期望 ${ledger.tip.width}×${ledger.tip.height}，`
      + `实收 ${receivedRaster.width}×${receivedRaster.height}。`);
  }
  const replayed = replayEvents(ledger.events, ledger.original);
  const receivedCells = receivedColorCells(receivedRaster,
    replayed.xState.sequence, replayed.yState.sequence);

  // 当前仍处于缺口（未被 restore 接回）的原像素，合并两个轴的全部缺口条带。
  const gapCells = new Set();
  for (const state of replayed.axes.values()) {
    for (const strip of state.strips.values()) strip.cellList.forEach(key => gapCells.add(key));
  }

  // 附件里每次删除颜色须彼此一致；保留“最近一次删除颜色”用于缺口重建。
  const deleted = new Map();
  for (const event of ledger.events) {
    if (event.kind !== 'crop') continue;
    for (const [key, color] of Object.entries(event.cells)) {
      if (deleted.has(key) && canonical(deleted.get(key)) !== canonical(color)) {
        failures.push(`附件中 ${key} 的删除颜色前后不一致。`);
      }
      deleted.set(key, color);
    }
  }

  // 缺口格不得仍出现在成品；非缺口格必须由成品承载。
  for (const key of gapCells) {
    if (key in receivedCells) failures.push(`缺口像素 ${key} 仍出现在成品中，存在孔洞外溢。`);
  }
  const live = new Set(Object.keys(receivedCells));
  for (const key of live) {
    if (gapCells.has(key)) failures.push(`成品承载了缺口像素 ${key}。`);
  }

  // 重建完整原稿色库：成品存活格 + 当前缺口附件色；逐格核对原稿语义指纹。
  const rebuilt = {...receivedCells};
  for (const key of gapCells) {
    if (!deleted.has(key)) failures.push(`附件缺少缺口像素 ${key} 的原稿颜色。`);
    else rebuilt[key] = deleted.get(key);
  }
  if (Object.keys(rebuilt).length !== ledger.original.width * ledger.original.height) {
    failures.push(`可重建原像素数 ${Object.keys(rebuilt).length} 不等于原稿格数 `
      + `${ledger.original.width * ledger.original.height}。`);
  }
  const rebuiltFingerprint = fingerprintCells(rebuilt);
  if (rebuiltFingerprint !== ledger.original.fingerprint) {
    failures.push('原稿语义指纹不符：等尺寸像素篡改或附件颜色损坏。');
  }

  // 事件哈希链
  let previous = 'genesis';
  ledger.events.forEach((event, index) => {
    const expect = hashEvent(redactForHash(event), previous);
    if (expect !== event.hash) failures.push(`事件 ${event.id} 哈希链断在第 ${index + 1} 刀。`);
    previous = event.hash;
  });
  if (previous !== ledger.lastEventHash) failures.push('台账末位事件哈希与 tip 不一致。');

  // 逐格事件链必须与重放一致，且能独立展示先删、补回、再删。
  for (const [key, chain] of Object.entries(ledger.cellEvents)) {
    const replayChain = replayed.cellChains.get(key) ?? [];
    if (canonical(chain) !== canonical(replayChain)) {
      failures.push(`像素 ${key} 的逐格事件链与重放历史不一致。`);
    }
    if (live.has(key) && chain.length && chain[chain.length - 1].action === 'delete') {
      failures.push(`像素 ${key} 标记已删但仍出现在成品中。`);
    }
  }

  // 裁线台账与重放一致
  const replayLines = replayed.cutLines.map(line => line.key).sort();
  const ledgerLines = ledger.cutLines.map(line => line.key).sort();
  if (canonical(replayLines) !== canonical(ledgerLines)) {
    failures.push('裁线登记与连通裁幅历史不一致。');
  }
  assertAttachmentNeverWhole(ledger, failures);
  return {ok: failures.length === 0, failures,
    dimensions: [ledger.tip.width, ledger.tip.height],
    deletedCells: deleted.size,
    events: ledger.events.length,
    rounds: ledger.rounds.length};
}

function currentColorCells(ledger, replayed, receivedRaster, receivedBytes) {
  const check = verifyOpen(ledger, receivedRaster, receivedBytes);
  if (!check.ok) throw new Error(`裁幅前校验未通过：${check.failures.join('；')}`);
  return receivedColorCells(receivedRaster, replayed.xState.sequence, replayed.yState.sequence);
}

function verifyOpen(ledger, receivedRaster, receivedBytes) {
  if (fingerprintBytes(receivedBytes) !== ledger.tip.pngFingerprint
    || receivedRaster.width !== ledger.tip.width
    || receivedRaster.height !== ledger.tip.height) {
    return {ok: false, failures: ['实收 PNG 与台账记录的当前成品不一致。']};
  }
  return {ok: true, failures: []};
}

function redactForHash(event) {
  const {hash, ...rest} = event;
  return rest;
}

// 附件只能留“所删原像素”，绝不允许单独拼出完整原稿。
function assertAttachmentNeverWhole(ledger, failures = null) {
  const held = new Set();
  for (const event of ledger.events) {
    if (event.kind === 'crop') Object.keys(event.cells).forEach(key => held.add(key));
  }
  const total = ledger.original.width * ledger.original.height;
  if (held.size >= total) {
    const message = '附件已包含完整原稿像素，违反“不能附完整原稿”。';
    if (failures) failures.push(message);
    else throw new Error(message);
  }
}

export function confirmRound(ledger) {
  const round = ledger.rounds.find(item => item.status === 'active');
  if (!round) throw new Error('没有进行中的轮次。');
  round.status = 'confirmed';
  round.status = 'confirmed';
  // 固定纪元时间：确认时间不进入事件哈希，固定值保证同一历史重放出字节一致的台账。
  round.confirmedAt = new Date(0).toISOString();
  return round;
}

export {replayEvents};
