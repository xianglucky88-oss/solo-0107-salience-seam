// 裁后回查：对保留格与沿裁线删去格，给出原稿贡献、实占长度与保护/缺采裁决。

const summarize = cell => ({
  y: cell.y, flatCell: cell.cell, ruler: [cell.from, cell.to],
  occupied: cell.occupied, missing: cell.missing, protected: cell.protected,
  contributions: cell.contributions.map(c => ({...c})),
});

export function inspectKept(cut, x, y) {
  if (x < 0 || y < 0 || x >= cut.width || y >= cut.height) return null;
  return summarize(cut.keptGrid[y][x].cell);
}

export function inspectRemoved(cut) {
  return cut.removed.map(summarize);
}

export function inspectSeam(cut, lineIndex) {
  if (!cut.seams.length || lineIndex < 0 || lineIndex >= cut.seams[0].length) return null;
  return cut.seams.map((cols, y) => {
    const flatCell = cols[lineIndex];
    const removed = cut.removed.find(cell => cell.y === y && cell.cell === flatCell);
    return {y, flatCell, ...(removed ? summarize(removed) : {})};
  });
}
