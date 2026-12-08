// Bayer 工单样例：8 位底片、同尺寸彩色参照、保护格、左上起 2×2 色滤相位与非绿检查点。
import {cfaColor, PHASES} from './bayer.js';

// 确定性 8 位码生成，保证可重建；色滤为绿的格子落在绿色量段，便于检查点找到合规邻绿对。
function rawCode(x, y, color) {
  const wave = (x * 37 + y * 53 + (x * y) % 17) % 96;
  if (color === 'G') return 120 + wave;
  if (color === 'R') return 40 + (wave % 110);
  return 24 + (wave % 80); // B
}

function referenceColor(code, color) {
  if (color === 'G') return [30, code, 40, 255];
  if (color === 'R') return [code, 40, 30, 255];
  return [30, 40, code, 255];
}

export function bayerWorkOrder(options = {}) {
  const width = options.width ?? 10;
  const height = options.height ?? 8;
  const phase = options.phase ?? 'RGGB';
  if (!PHASES.includes(phase)) throw new Error(`未知 Bayer 相位：${phase}`);
  const reduce = options.reduce ?? 4;
  const diffLimit = options.diffLimit ?? 32;

  const codes = new Uint8Array(width * height);
  const reference = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = cfaColor(phase, x, y);
      const code = rawCode(x, y, color);
      codes[y * width + x] = code;
      reference.set(referenceColor(code, color), (y * width + x) * 4);
    }
  }

  // 非绿检查点：RGGB 下 B 格在奇行奇列，左右原横邻格 (x±1,y) 恰为成对绿。
  const checkpoints = options.checkpoints ?? [[1, 1], [5, 5]];
  for (const [x, y] of checkpoints) {
    if (cfaColor(phase, x, y) === 'G') throw new Error('检查点必须为非绿格。');
  }

  // 保护格：每行给出受保护的成品坐标，任何成对竖缝都不得删除。
  const protectedCells = Array.from({length: height}, () => []);
  const customProtected = options.protected ?? [[9, 0], [9, 3], [0, 7]];
  for (const [x, y] of customProtected) {
    if (x >= 0 && x < width && y >= 0 && y < height) protectedCells[y].push(x);
  }
  // 检查点横向两侧的成对邻绿一并保护，保证最小代价裁法下仍有合规对可显示。
  for (const [x, y] of checkpoints) {
    for (const nx of [x - 1, x + 1]) {
      if (nx >= 0 && nx < width && cfaColor(phase, nx, y) === 'G') protectedCells[y].push(nx);
    }
  }

  return {width, height, codes, reference, protectedCells, phase, checkpoints, reduce, diffLimit};
}
