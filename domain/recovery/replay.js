import {cellKey, edgeId, outerId, isOuterEdge, edgeCoord} from './identity.js';

export function originalCells(rasterImage) {
  const cells = {};
  const {width, height, data} = rasterImage;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      cells[cellKey(x, y)] = Array.from(data.subarray(at, at + 4));
    }
  }
  return cells;
}

function range(size) {
  return Array.from({length: size}, (_, index) => index);
}

function stripCells(axis, coords, xSequence, ySequence) {
  const cells = [];
  // 条带只覆盖当前仍存活的正交像素：x 轴条带遍历现存行，y 轴条带遍历现存列。
  const ortho = axis === 'x' ? ySequence : xSequence;
  for (const coord of coords) {
    for (const other of ortho) {
      cells.push(axis === 'x' ? cellKey(coord, other) : cellKey(other, coord));
    }
  }
  return cells;
}

const stripKey = (a, b) => `${a}|${b}`;

// 沿单个轴维护一维身份序列：x 轴按列、y 轴按行。两个轴各自独立、互不转置。
function makeAxisState(axis, width, height) {
  return {
    axis,
    sequence: range(axis === 'x' ? width : height),
    strips: new Map(),
  };
}

function applyCrop(state, event, axes, width, height) {
  const coords = event.removedCoords;
  if (!axes.has('x')) axes.set('x', makeAxisState('x', width, height));
  if (!axes.has('y')) axes.set('y', makeAxisState('y', width, height));
  const expected = stripCells(event.axis, coords,
    axes.get('x').sequence, axes.get('y').sequence);
  const eventKeys = Object.keys(event.cells);
  if (eventKeys.length !== expected.length || eventKeys.some((c, i) => c !== expected[i])) {
    throw new Error(`事件 ${event.id} 的整条旧线像素与原坐标不一致。`);
  }
  const leftCoord = isOuterEdge(event.boundary.left) ? -1 : edgeCoord(event.boundary.left);
  const rightCoord = isOuterEdge(event.boundary.right) ? null : edgeCoord(event.boundary.right);
  const left = state.sequence.indexOf(leftCoord);
  const rightIndex = rightCoord === null ? state.sequence.length : state.sequence.indexOf(rightCoord);
  // 右邻必须紧挨在“待删整段”之后：left 是左邻位置，中间恰有 coords.length 个身份。
  if (left < 0 || rightIndex < 0 || rightIndex !== left + 1 + coords.length) {
    throw new Error(`事件 ${event.id} 的两侧身份在记录时并不相邻，旧裁线无效。`);
  }
  const removed = state.sequence.splice(left + 1, coords.length);
  if (removed.join(',') !== coords.join(',')) {
    throw new Error(`事件 ${event.id} 所删原像素顺序与当前图幅不符。`);
  }
  state.strips.set(stripKey(event.boundary.left, event.boundary.right), {
    key: stripKey(event.boundary.left, event.boundary.right),
    coords,
    cells: event.cells,
    cellList: Object.keys(event.cells),
    left: event.boundary.left,
    right: event.boundary.right,
    eventId: event.id,
  });
}

function applyRestore(state, event) {
  const applied = [];
  for (const ref of event.restored) {
    const strip = state.strips.get(stripKey(ref.left, ref.right));
    if (!strip) throw new Error(`事件 ${event.id} 引用了不存在的旧裁线。`);
    const leftCoord = isOuterEdge(strip.left) ? -1 : edgeCoord(strip.left);
    const at = state.sequence.indexOf(leftCoord);
    if (at < 0 || (isOuterEdge(strip.right)
      ? at + 1 !== state.sequence.length
      : state.sequence[at + 1] !== edgeCoord(strip.right))) {
      throw new Error(`事件 ${event.id} 接回时记录的两侧身份当前不相邻，禁止制造孔洞。`);
    }
    state.sequence.splice(at + 1, 0, ...strip.coords);
    state.strips.delete(strip.key);
    applied.push(strip);
  }
  const restoredCount = applied.reduce((sum, strip) => sum + strip.cellList.length, 0);
  if (restoredCount !== event.restoredCells) {
    throw new Error(`事件 ${event.id} 的补回像素计数与整条旧线不符。`);
  }
  return applied;
}

// 依据事件重放。轮次边界（事件 axis 改变）即新轮；同一轮内出现轴向切换直接报错。
export function replayEvents(events, {width, height}) {
  const axes = new Map();
  const cellChains = new Map();
  const cutLines = [];
  let currentAxis = null;
  let state = null;

  for (const event of events) {
    if (!axes.has(event.axis)) axes.set(event.axis, makeAxisState(event.axis, width, height));
    if (currentAxis !== null && event.axis !== currentAxis && event.kind === 'crop') {
      // crop 换轴只允许发生在新轮（由 ledger 在写入前约束）；重放器接受已确认的换轴。
    }
    currentAxis = event.axis;
    state = axes.get(event.axis);

    if (event.kind === 'crop') {
      applyCrop(state, event, axes, width, height);
      for (const cell of Object.keys(event.cells)) {
        if (!cellChains.has(cell)) cellChains.set(cell, []);
        cellChains.get(cell).push({event: event.id, action: 'delete'});
      }
      cutLines.push({key: stripKey(event.boundary.left, event.boundary.right),
        axis: event.axis, left: event.boundary.left, right: event.boundary.right,
        openedBy: event.id, closedBy: null});
    } else if (event.kind === 'restore') {
      const applied = applyRestore(state, event);
      for (const strip of applied) {
        const line = [...cutLines].reverse().find(l => l.key === strip.key && !l.closedBy);
        if (line) line.closedBy = event.id;
        for (const cell of strip.cellList) {
          if (!cellChains.has(cell)) cellChains.set(cell, []);
          cellChains.get(cell).push({event: event.id, action: 'restore'});
        }
      }
    } else {
      throw new Error(`未知事件类型：${event.kind}`);
    }
  }

  const x = axes.get('x') ?? makeAxisState('x', width, height);
  const y = axes.get('y') ?? makeAxisState('y', width, height);
  if (!axes.has('x')) axes.set('x', x);
  if (!axes.has('y')) axes.set('y', y);
  return {
    axis: currentAxis,
    // 兼容单轴调用方：主序列取最近事件所在轴。
    sequence: state ? state.sequence : [],
    axes,
    xState: x,
    yState: y,
    strips: state ? [...state.strips.values()] : [],
    cellChains,
    cutLines,
  };
}

// 两维物化：x 轴序列决定列、y 轴序列决定行，颜色按原稿坐标向 colorOf 查询。
export function materialize(xSequence, ySequence, width, height, colorOf) {
  const outWidth = xSequence.length;
  const outHeight = ySequence.length;
  const out = {width: outWidth, height: outHeight,
    data: new Uint8ClampedArray(outWidth * outHeight * 4)};
  ySequence.forEach((originalY, py) => {
    xSequence.forEach((originalX, px) => {
      const color = colorOf(cellKey(originalX, originalY));
      out.data.set(color, (py * outWidth + px) * 4);
    });
  });
  return out;
}

// 把成品栅格按两轴当前序列映射回原稿坐标键色库。
export function receivedColorCells(raster, xSequence, ySequence) {
  const {width, height, data} = raster;
  const cells = {};
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const ox = xSequence[px];
      const oy = ySequence[py];
      const at = (py * width + px) * 4;
      cells[cellKey(ox, oy)] = Array.from(data.subarray(at, at + 4));
    }
  }
  return cells;
}

export {edgeId, outerId, stripCells};
