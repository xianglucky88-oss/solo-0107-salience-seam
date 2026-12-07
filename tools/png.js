// 极简 PNG 读写（零依赖，Node 内置 zlib）。
// 写：8 位 RGBA、无隔行、filter 0。
// 读：8/16 位灰度/RGB/调色板/灰度+Alpha/RGBA（无隔行），统一输出 8 位 RGBA。

import zlib from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

// image: { width, height, data: Uint8Array|Uint8ClampedArray，长度 w*h*4 }
export function encodePng(image) {
  const { width: w, height: h, data } = image;
  if (w < 1 || h < 1) throw new Error('PNG 尺寸无效。');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = w * 4;
  const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    raw.set(data.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件。');
  }
  let offset = 8;
  let ihdr = null;
  const idatParts = [];
  let palette = null;
  let transparency = null;

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const data = buf.subarray(dataStart, dataStart + length);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'IDAT') {
      idatParts.push(Buffer.from(data));
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      transparency = Buffer.from(data);
    }
    offset = dataStart + length + 4; // 跳过 CRC
    if (type === 'IEND') break;
  }
  if (!ihdr) throw new Error('PNG 缺少 IHDR。');
  if (ihdr.interlace !== 0) throw new Error('暂不支持隔行 PNG。');

  const { width: w, height: h, bitDepth: bd, colorType: ct } = ihdr;
  const channels = ct === 0 ? 1 : ct === 2 ? 3 : ct === 3 ? 1 : ct === 4 ? 2 : ct === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`不支持的 PNG 颜色类型 ${ct}。`);

  const inflated = zlib.inflateSync(Buffer.concat(idatParts));

  // 字节级反滤波（PNG 滤波器按字节定义）。
  const bytesPerPixel = Math.max(1, Math.ceil((channels * bd) / 8));
  const stride = Math.ceil((w * channels * bd) / 8);
  const reconstructed = Buffer.alloc(h * stride);
  let pos = 0;
  for (let y = 0; y < h; y++) {
    const filter = inflated[pos++];
    const rowStart = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = inflated[pos++];
      const left = i >= bytesPerPixel ? reconstructed[rowStart + i - bytesPerPixel] : 0;
      const above = y > 0 ? reconstructed[rowStart - stride + i] : 0;
      const aboveLeft = y > 0 && i >= bytesPerPixel
        ? reconstructed[rowStart - stride + i - bytesPerPixel]
        : 0;
      let value;
      switch (filter) {
        case 0: value = x; break;
        case 1: value = x + left; break;
        case 2: value = x + above; break;
        case 3: value = x + Math.floor((left + above) / 2); break;
        case 4: value = x + paeth(left, above, aboveLeft); break;
        default: throw new Error(`不支持的 PNG 滤波器类型 ${filter}。`);
      }
      reconstructed[rowStart + i] = value & 0xff;
    }
  }

  const rgba = new Uint8ClampedArray(w * h * 4);
  const setPixel = (i, r, g, b, a = 255) => {
    const o = i * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
  };

  if (bd === 8) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const p = y * stride + x * channels;
        if (ct === 6) setPixel(i, reconstructed[p], reconstructed[p + 1], reconstructed[p + 2], reconstructed[p + 3]);
        else if (ct === 2) setPixel(i, reconstructed[p], reconstructed[p + 1], reconstructed[p + 2]);
        else if (ct === 0) setPixel(i, reconstructed[p], reconstructed[p], reconstructed[p]);
        else if (ct === 4) setPixel(i, reconstructed[p], reconstructed[p], reconstructed[p], reconstructed[p + 1]);
        else if (ct === 3) {
          const index = reconstructed[p];
          const pr = palette[index * 3];
          const pg = palette[index * 3 + 1];
          const pb = palette[index * 3 + 2];
          const alpha = transparency && index < transparency.length ? transparency[index] : 255;
          setPixel(i, pr, pg, pb, alpha);
        }
      }
    }
  } else if (bd === 16 && (ct === 0 || ct === 2 || ct === 4 || ct === 6)) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const p = y * stride + x * channels * 2;
        const high = (offset) => reconstructed[p + offset]; // 取高字节
        if (ct === 6) setPixel(i, high(0), high(2), high(4), high(6));
        else if (ct === 2) setPixel(i, high(0), high(2), high(4));
        else if (ct === 0) setPixel(i, high(0), high(0), high(0));
        else setPixel(i, high(0), high(0), high(0), high(2));
      }
    }
  } else if (ct === 3 && (bd === 1 || bd === 2 || bd === 4)) {
    const levels = 1 << bd;
    const mask = levels - 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const bitIndex = x * bd;
        const byteIndex = y * stride + Math.floor(bitIndex / 8);
        const shift = 8 - bd - (bitIndex % 8);
        const index = (reconstructed[byteIndex] >> shift) & mask;
        const pr = palette[index * 3];
        const pg = palette[index * 3 + 1];
        const pb = palette[index * 3 + 2];
        const alpha = transparency && index < transparency.length ? transparency[index] : 255;
        setPixel(i, pr, pg, pb, alpha);
      }
    }
  } else {
    throw new Error(`不支持的 PNG 位深/颜色组合：${bd}/${ct}。`);
  }

  return { width: w, height: h, data: rgba };
}

export function readPng(path) {
  return decodePng(readFileSync(path));
}

export function writePng(path, image) {
  writeFileSync(path, encodePng(image));
}

// 保护图 PNG → Uint8 掩码：不透明像素或亮度超过阈值的像素视为保留笔迹。
export function maskFromRgba(image) {
  const mask = new Uint8Array(image.width * image.height);
  const { data } = image;
  for (let i = 0; i < mask.length; i++) {
    const o = i * 4;
    const alpha = data[o + 3];
    const luma = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
    if (alpha > 127 || luma > 128) mask[i] = 1;
  }
  return mask;
}
