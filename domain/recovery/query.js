import {cellKey} from './identity.js';
import {replayEvents} from './replay.js';

// 成品可查原坐标和颜色：给定成品位置反查原稿坐标，或给定原坐标查当前状态。
export function queryProduct(ledger, receivedRaster, productX = null, productY = null, originalX = null, originalY = null) {
  const replayed = replayEvents(ledger.events, ledger.original);
  const xSequence = replayed.xState.sequence;
  const ySequence = replayed.yState.sequence;
  const answer = {xSequence, ySequence, cells: []};

  if (originalX !== null && originalY !== null) {
    const key = cellKey(originalX, originalY);
    const px = xSequence.indexOf(originalX);
    const py = ySequence.indexOf(originalY);
    const present = px >= 0 && py >= 0;
    answer.cells.push({
      original: {x: originalX, y: originalY},
      present,
      product: present ? {x: px, y: py} : null,
      color: present ? rgbaAt(receivedRaster, px, py) : null,
      events: ledger.cellEvents[key] ?? [],
    });
    return answer;
  }

  if (productX !== null && productY !== null) {
    if (productX < 0 || productY < 0
      || productX >= receivedRaster.width || productY >= receivedRaster.height) {
      throw new Error('成品坐标越界。');
    }
    const ox = xSequence[productX];
    const oy = ySequence[productY];
    const key = cellKey(ox, oy);
    answer.cells.push({
      original: {x: ox, y: oy},
      present: true,
      product: {x: productX, y: productY},
      color: rgbaAt(receivedRaster, productX, productY),
      events: ledger.cellEvents[key] ?? [],
    });
  }
  return answer;
}

function rgbaAt(raster, px, py) {
  const at = (py * raster.width + px) * 4;
  return Array.from(raster.data.subarray(at, at + 4));
}

export function inspectLedger(ledger) {
  return {
    schema: ledger.schema,
    original: ledger.original,
    tip: {width: ledger.tip.width, height: ledger.tip.height,
      fingerprint: ledger.tip.fingerprint, pngFingerprint: ledger.tip.pngFingerprint,
      axis: ledger.tip.axis},
    rounds: ledger.rounds,
    events: ledger.events.map(event => ({id: event.id, kind: event.kind, axis: event.axis,
      cells: event.kind === 'crop' ? Object.keys(event.cells).length : event.restoredCells})),
    cutLines: ledger.cutLines.map(line => ({key: line.key, history: line.history})),
    cellEventCount: Object.keys(ledger.cellEvents).length,
    attachmentHoldsWholeOriginal: attachmentHoldsWhole(ledger),
  };
}

function attachmentHoldsWhole(ledger) {
  const held = new Set();
  for (const event of ledger.events) {
    if (event.kind === 'crop') Object.keys(event.cells).forEach(key => held.add(key));
  }
  return held.size >= ledger.original.width * ledger.original.height;
}
