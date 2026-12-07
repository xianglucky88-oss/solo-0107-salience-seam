// 输入装载：JSON 束（内联像素或 PNG 引用）→ 标准栅格与硬保护掩码。
import fs from 'node:fs';
import path from 'node:path';
import { decodePNG } from './png.js';

const normalizePixel = (px) => [px[0], px[1], px[2], px[3] ?? 255];

export function loadRaster(spec, baseDir) {
  if (spec.pixels) {
    const pixels = spec.pixels.map((row) => row.map(normalizePixel));
    return { width: spec.width ?? pixels[0].length, height: spec.height ?? pixels.length, pixels };
  }
  if (spec.file) {
    const full = path.isAbsolute(spec.file) ? spec.file : path.join(baseDir, spec.file);
    const r = decodePNG(fs.readFileSync(full));
    if (spec.width && spec.width !== r.width) throw new Error(`${spec.file} 宽度不符`);
    return r;
  }
  throw new Error('栅格缺少 pixels 或 file');
}

export function loadProtect(spec, raster, baseDir) {
  const mask = new Uint8Array(raster.width * raster.height);
  if (!spec) return mask;
  if (Array.isArray(spec.cells)) {
    for (const { x, y } of spec.cells) {
      if (x < 0 || x >= raster.width || y < 0 || y >= raster.height) {
        throw new Error(`硬保护坐标 (${x},${y}) 越界`);
      }
      mask[y * raster.width + x] = 1;
    }
  }
  if (spec.file) {
    const r = loadRaster({ file: spec.file }, baseDir);
    if (r.width !== raster.width || r.height !== raster.height) throw new Error('保护图尺寸不符');
    for (let y = 0; y < raster.height; y++)
      for (let x = 0; x < raster.width; x++) {
        const px = r.pixels[y][x];
        if (px[3] > 0 || px[0] > 0 || px[1] > 0 || px[2] > 0) mask[y * raster.width + x] = 1;
      }
  }
  return mask;
}

export function loadBundle(bundlePath) {
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const baseDir = path.dirname(bundlePath);
  const originalRaster = loadRaster(bundle.original, baseDir);
  const narrowARaster = loadRaster(bundle.narrowA, baseDir);
  const narrowBRaster = loadRaster(bundle.narrowB, baseDir);
  const protectA = loadProtect(bundle.narrowA.protect, narrowARaster, baseDir);
  const protectB = loadProtect(bundle.narrowB.protect, narrowBRaster, baseDir);
  return {
    bundle, baseDir,
    original: bundle.original, narrowA: bundle.narrowA, narrowB: bundle.narrowB,
    originalRaster, narrowARaster, narrowBRaster, protectA, protectB,
    spotColors: bundle.spotColors,
  };
}
