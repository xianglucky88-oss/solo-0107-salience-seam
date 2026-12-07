import {cellKey, canonical, fingerprintCells, fingerprintBytes, hashEvent, isOuterEdge, edgeCoord} from './identity.js';
import {replayEvents, materialize, originalCells as cellsOfRaster, receivedColorCells} from './replay.js';
import {encodePng} from './png.js';
import {verify} from './ledger.js';

// 计划文件：
// { "groups": [ {"id":"G1","cells":[["x","y"],...],"floor":3,"forbidden":[["x","y"],...] } ],
//   "forbidden": [["x","y"],...] }
export function normalizePlan(plan, axis) {
  const forbidden = new Set((plan.forbidden ?? []).map(([x, y]) => cellKey(x, y)));
  const groups = (plan.groups ?? []).map((group, index) => ({
    id: group.id ?? `G${index + 1}`,
    floor: Number.isInteger(group.floor) ? group.floor : 0,
    cells: new Set((group.cells ?? []).map(([x, y]) => cellKey(x, y))),
    forbidden: new Set([
      ...forbidden,
      ...(group.forbidden ?? []).map(([x, y]) => cellKey(x, y)),
    ]),
  }));
  return {axis, groups, globalForbidden: forbidden};
}
function stripAvailable(strip, sequence, axis, blockedCells) {
  if (strip.cellList.some(key => blockedCells.has(key))) return false;
  const leftCoord = isOuterEdge(strip.left) ? -1 : edgeCoord(strip.left);
  if (!sequence.includes(leftCoord)) return false;
  if (isOuterEdge(strip.right)) return sequence[sequence.length - 1] === leftCoord;
  const rightCoord = edgeCoord(strip.right);
  const at = sequence.indexOf(leftCoord);
  return sequence[at + 1] === rightCoord;
}

function applyStrip(sequence, strip, axis) {
  const leftCoord = isOuterEdge(strip.left) ? -1 : edgeCoord(strip.left);
  const insertAt = sequence.indexOf(leftCoord) + 1;
  const next = sequence.slice();
  next.splice(insertAt, 0, ...strip.coords);
  return next;
}

// 分支限界求最小补回。axisState 提供该轮所在轴的当前序列与缺口条带。
export function solveRestore(axisState, plan) {
  const blocked = new Set(plan.globalForbidden);
  for (const group of plan.groups) group.forbidden.forEach(key => blocked.add(key));

  const stripCost = strip => strip.cellList.length;
  let best = null;
  const memo = new Set();
  const strips = [...axisState.strips.values()];

  function stateKey(sequence, chosenKeys, groupFills) {
    return `${sequence.join('.')}|${[...chosenKeys].sort().join(',')}|${groupFills.join(',')}`;
  }

  function dfs(sequence, chosen, chosenKeys, groupFills, totalCells) {
    const satisfied = plan.groups.every((group, index) => groupFills[index] >= group.floor);
    if (satisfied) {
      if (!best || totalCells < best.totalCells
        || (totalCells === best.totalCells
          && canonical(chosen.map(s => s.key)) < canonical(best.chosen.map(s => s.key)))) {
        best = {chosen: chosen.slice(), totalCells, groupFills: groupFills.slice()};
      }
      return; // 下限已满足：再多补任何整线都只会增加像素，停止扩展。
    }
    if (best && totalCells >= best.totalCells) return;
    const key = stateKey(sequence, chosenKeys, groupFills);
    if (memo.has(key)) return;
    memo.add(key);

    const options = strips
      .filter(strip => !chosenKeys.has(strip.key))
      .filter(strip => stripAvailable(strip, sequence, plan.axis, blocked))
      .sort((a, b) => a.key.localeCompare(b.key));

    for (const strip of options) {
      const nextSequence = applyStrip(sequence, strip, plan.axis);
      const nextFills = groupFills.slice();
      strip.cellList.forEach(key => {
        plan.groups.forEach((group, index) => {
          if (group.cells.has(key)) nextFills[index] += 1;
        });
      });
      chosenKeys.add(strip.key);
      chosen.push(strip);
      dfs(nextSequence, chosen, chosenKeys, nextFills, totalCells + stripCost(strip));
      chosen.pop();
      chosenKeys.delete(strip.key);
    }
  }

  dfs(axisState.sequence, [], new Set(), plan.groups.map(() => 0), 0);
  return best;
}

export function restore(ledger, plan, receivedRaster, receivedBytes) {
  const check = verify(ledger, receivedRaster, receivedBytes);
  if (!check.ok) throw new Error(`补回前校验未通过：${check.failures.join('；')}`);
  const round = ledger.rounds.find(item => item.status === 'active');
  if (!round) throw new Error('没有进行中的轮次；最近确认版式后的一轮内才可补回。');
  if (round.restored) throw new Error('每轮只受理一轮补回；继续补回须确认版式后另起一轮。');
  const normalized = normalizePlan(plan, round.axis);
  const replayed = replayEvents(ledger.events, ledger.original);
  const axisState = replayed.axes.get(round.axis);

  // 禁露点必须是真实原坐标；候选组只统计这次实际补回的像素。
  const allOriginal = new Set();
  for (let y = 0; y < ledger.original.height; y++) {
    for (let x = 0; x < ledger.original.width; x++) allOriginal.add(cellKey(x, y));
  }
  for (const key of normalized.globalForbidden) {
    if (!allOriginal.has(key)) throw new Error(`禁露点 ${key} 不在原稿坐标内。`);
  }
  for (const group of normalized.groups) {
    for (const key of group.cells) if (!allOriginal.has(key)) throw new Error(`候选组坐标 ${key} 不在原稿内。`);
    for (const key of group.forbidden) if (!allOriginal.has(key)) throw new Error(`禁露点 ${key} 不在原稿坐标内。`);
  }

  const solution = solveRestore(axisState, normalized);
  if (!solution) {
    return {ok: false, reason: '在扫描线两侧相邻与禁露约束下无可行补回顺序，保留现稿。',
      received: {fingerprint: ledger.tip.fingerprint, width: ledger.tip.width, height: ledger.tip.height}};
  }

  // 颜色库：成品当前像素（按原坐标键，两维序列映射）+ 全部历史删除附件。
  const colorLibrary = receivedColorCells(receivedRaster,
    replayed.xState.sequence, replayed.yState.sequence);
  for (const event of ledger.events) {
    if (event.kind === 'crop') Object.assign(colorLibrary, event.cells);
  }

  const restoredRefs = solution.chosen.map(strip => ({left: strip.left, right: strip.right,
    strip: strip.key, event: strip.eventId}));
  const restoredCellList = solution.chosen.flatMap(strip => strip.cellList);
  const event = {
    id: `E${ledger.events.length + 1}`,
    kind: 'restore',
    axis: round.axis,
    restored: restoredRefs,
    restoredCells: restoredCellList.length,
    groupFills: normalized.groups.map((group, index) => ({
      group: group.id, floor: group.floor, actual: solution.groupFills[index],
    })),
    beforeFingerprint: ledger.tip.fingerprint,
  };
  event.hash = hashEvent(redactForHash(event), ledger.lastEventHash);

  // 先物化并确认无孔矩形，再写台账。
  const nextReplay = replayEvents([...ledger.events, event], ledger.original);
  const raster = materialize(nextReplay.xState.sequence, nextReplay.yState.sequence,
    ledger.original.width, ledger.original.height, key => {
      if (!(key in colorLibrary)) throw new Error(`附件缺少补回像素 ${key} 的原稿颜色。`);
      return colorLibrary[key];
    });
  const png = encodePng(raster);

  ledger.events.push(event);
  ledger.lastEventHash = event.hash;
  for (const key of restoredCellList) {
    (ledger.cellEvents[key] ??= []).push({event: event.id, action: 'restore'});
  }
  for (const strip of solution.chosen) {
    const line = ledger.cutLines.find(item => item.key === strip.key);
    line.history.push({event: event.id, action: 'close'});
  }
  round.restored = true;
  ledger.tip = {
    pngFingerprint: fingerprintBytes(png),
    fingerprint: fingerprintCells(cellsOfRaster(raster)),
    width: raster.width,
    height: raster.height,
    xSequence: nextReplay.xState.sequence,
    ySequence: nextReplay.yState.sequence,
    axis: round.axis,
  };
  return {ok: true, event, solution: {totalCells: solution.totalCells,
    strips: solution.chosen.map(strip => strip.key), groupFills: solution.groupFills},
    raster, png, tip: ledger.tip};
}

function redactForHash(event) {
  const {hash, ...rest} = event;
  return rest;
}
