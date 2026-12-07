// 标记组身份：把窄稿坐标的标记按复验结果认回原稿身份，允许跨不相邻位置。
// 共享像素分别计组；破损组保留残留可查。

/**
 * 归一化一方的标记组。
 * groups: [{id?, pixels:[{x,y} ...]}]，坐标为窄稿坐标。
 * verify: verifyNarrow 的成功结果。
 * party: 'A' | 'B'
 */
export function mapGroups(groups, verify, party, width, height) {
  const byOrig = new Map(); // "ox,oy" -> Set(groupId)
  const normalized = groups.map((g, gi) => {
    const id = g.id != null ? String(g.id) : `${party}${gi + 1}`;
    const members = [];
    for (const p of g.pixels ?? []) {
      if (p.y < 0 || p.y >= height || p.x < 0 || p.x >= width) {
        throw new Error(`组 ${id} 像素 (${p.x},${p.y}) 越界`);
      }
      const row = verify.kept[p.y];
      const ox = row.origCols[p.x];
      const member = { nx: p.x, ny: p.y, ox, oy: p.y, group: id, party };
      members.push(member);
      const key = `${ox},${p.y}`;
      if (!byOrig.has(key)) byOrig.set(key, new Set());
      byOrig.get(key).add(id);
    }
    return { id, party, members };
  });
  return { party, groups: normalized, byOrig };
}

/** 统计一组在给定最终刀路（每行被删原稿列集合）下的完整性与残留。 */
export function evaluateGroup(group, removedByRow) {
  const residue = [];
  for (const m of group.members) {
    if (!removedByRow[m.oy].has(m.ox)) residue.push(m);
  }
  return {
    id: group.id,
    party: group.party,
    total: group.members.length,
    kept: residue.length,
    complete: residue.length === group.members.length,
    residue: residue.map(({ ox, oy, nx, ny }) => ({ ox, oy, nx, ny })),
  };
}

/** 评估一方全部组。 */
export function evaluateParty(mapped, removedByRow) {
  const results = mapped.groups.map((g) => evaluateGroup(g, removedByRow));
  const completeCount = results.filter((r) => r.complete).length;
  const rate = mapped.groups.length === 0 ? 0 : completeCount / mapped.groups.length;
  return { party: mapped.party, rate, completeCount, totalGroups: mapped.groups.length, groups: results };
}
