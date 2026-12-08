// Bayer 交付报告：实码、相位、原格对应、刀路代价与绿光校样，足以重建成品与来源关系。
import {greenProof} from './bayer.js';

function sourceXY(index, sourceWidth) {
  return [index % sourceWidth, Math.floor(index / sourceWidth)];
}

export function bayerReport(order, crop) {
  const proof = greenProof(crop, order.codes, order.width, order.height);
  return {
    format: 'bayer-crop/1',
    phase: crop.phase,
    source: [order.width, order.height],
    actual: [crop.width, crop.height],
    reduced: order.width - crop.width,
    diffLimit: crop.diffLimit,
    totalCost: crop.totalCost,
    cuts: crop.cuts.map(cut => ({
      cost: cut.cost,
      removed: cut.removed.map(([x, y]) => [x, y]),
    })),
    // 成品逐格：成品坐标 -> 原格坐标与保留的 8 位原码。
    cells: Array.from({length: crop.height}, (_, v) =>
      Array.from({length: crop.width}, (_, u) => {
        const flat = crop.origins[v * crop.width + u];
        return {
          finished: [u, v],
          origin: sourceXY(flat, order.width),
          code: crop.codes[v * crop.width + u],
        };
      }),
    ),
    checkpoints: proof.checkpoints,
    greenProof: proof.grid.map(row =>
      row.map(cell => ({
        kind: cell.kind,
        value: cell.value,
        origin: cell.origin,
        ...(cell.pair ? {pair: cell.pair} : {}),
      })),
    ),
  };
}
