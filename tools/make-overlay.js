// Renders a diagnostic overlay of a solved delivery: the expanded poster at 4x
// nearest-neighbor, copy cells lightly tinted cyan, the two new seam edges per
// insertion marked (green=A source→copy, magenta=B copy→tail), and overprint
// bindings marked yellow. Usage:
//   node tools/make-overlay.js [solution.json] [poster-expanded.png] [out.png]
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {decodePng, encodePng} from '../expand/png.js';

const [solArg, pngArg, outArg] = process.argv.slice(2);
const solPath = resolve(solArg ?? 'deliver/solution.json');
const pngPath = resolve(pngArg ?? 'deliver/poster-expanded.png');
const outPath = resolve(outArg ?? 'deliver/seams-overlay.png');

const solution = JSON.parse(readFileSync(solPath, 'utf8'));
const base = decodePng(readFileSync(pngPath));
const SCALE = 4;
const W = solution.width;
const H = solution.height;

// Tint copy cells (mapping.kinds === 1) cyan on the native raster.
const data = new Uint8ClampedArray(base.data);
for (let flat = 0; flat < W * H; flat++) {
  if (solution.mapping.kinds[flat] === 1) {
    const i = flat * 4;
    data[i] = Math.round(data[i] * 0.55);
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * 0.8 + 60));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * 0.8 + 80));
  }
}

const ow = W * SCALE;
const oh = H * SCALE;
const out = new Uint8ClampedArray(ow * oh * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const si = (y * W + x) * 4;
    for (let dy = 0; dy < SCALE; dy++) for (let dx = 0; dx < SCALE; dx++) {
      const di = ((y * SCALE + dy) * ow + (x * SCALE + dx)) * 4;
      out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = 255;
    }
  }
}
function rect(x0, y0, w, h, [r, g, b, a = 255]) {
  for (let y = Math.max(0, y0); y < Math.min(oh, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(ow, x0 + w); x++) {
      const i = (y * ow + x) * 4;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
    }
  }
}
// Seam edges: green A, magenta B, 3px lines centered on the column boundary.
for (const seam of solution.seams) {
  const y = seam.y * SCALE;
  rect(seam.rightColA * SCALE - 1, y, 3, SCALE, [0, 200, 90]);
  rect(seam.rightColB * SCALE - 1, y, 3, SCALE, [230, 0, 200]);
}
// Overprint finished positions: yellow markers with dark core.
for (const op of solution.overprint) {
  const [cx, cy] = op.finished;
  rect(cx * SCALE - 3, cy * SCALE - 3, 7, 7, [255, 220, 0]);
  rect(cx * SCALE - 1, cy * SCALE - 1, 3, 3, [20, 20, 20]);
}
writeFileSync(outPath, encodePng({width: ow, height: oh, data: out}));
console.log(`overlay 写出：${outPath} (${ow}×${oh})，接缝 ${solution.seamCount} 条，套印点 ${solution.overprint.length}`);
