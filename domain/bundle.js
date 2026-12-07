import {flatten} from './flatten.js';
import {solveSeams} from './seamsolve.js';
import {cutSeams} from './cutseam.js';

// 合订本扫描稿：摊平 → 在同一未裁摊平图上求覆盖全部缺采、恰达目标宽度的最小代价贯通裁线 → 实裁并保留来源。
export function bundle(source, protect, missing, order) {
  const flat = flatten(source, protect, missing, order);
  const solved = solveSeams(flat, order.targetWidth);
  if (solved.blocked) {
    return {
      ok: false, blocked: solved.blocked, reason: solved.reason,
      flat: {width: flat.cells, height: flat.height, missing: solved.totalMissing,
        coveredMissing: solved.coveredMissing ?? 0},
    };
  }
  const cut = cutSeams(flat, solved.seams);
  return {
    ok: true, blocked: null,
    flat, cut,
    cost: solved.cost,
    seams: solved.seams.map(cols => Array.from(cols)),
    flattenWidth: order.flattenWidth,
    targetWidth: order.targetWidth,
    missing: {total: solved.totalMissing, covered: solved.coveredMissing},
  };
}
