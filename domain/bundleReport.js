import {inspectKept, inspectRemoved, inspectSeam} from './inspect.js';

// 序列化实际裁幅、裁线与逐格原稿来源，足以重建平展格与原稿坐标的对应关系。
export function bundleReport(result) {
  if (!result.ok) return {format: 'flatten-trim/1', ok: false, blocked: result.blocked, reason: result.reason, flat: result.flat};
  const {cut, seams, cost, targetWidth, missing} = result;
  return {
    format: 'flatten-trim/1',
    ok: true,
    actual: [cut.width, cut.height],
    targetWidth,
    cost,
    missing,
    seams,
    removed: inspectRemoved(cut),
    seamLines: seams[0].map((_, line) => inspectSeam(cut, line)),
    kept: cut.keptGrid.map((row, y) => row.map(({flatX, cell}) => ({
      y, x: flatX, flatCell: cell.cell, ruler: [cell.from, cell.to],
      occupied: cell.occupied, missing: cell.missing, protected: cell.protected,
    }))),
  };
}

export {inspectKept, inspectRemoved, inspectSeam};
