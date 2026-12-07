// Minimal deterministic PNG codec (8-bit RGBA/RGB/grayscale) using node:zlib.
// Zero dependencies. Used by the periodic-expansion work-order pipeline so the
// CLI can read a poster PNG and write the expanded poster PNG without a browser.
import {deflateSync, inflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/**
 * Encode an RGBA image ({width,height,data:Uint8Array|Uint8ClampedArray}) to PNG Buffer.
 * Filter 0 (none) per scanline; deterministic output.
 */
export function encodePng(image) {
  const {width, height, data} = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('PNG 编码需要正整数宽高。');
  }
  const expected = width * height * 4;
  if (data.length < expected) throw new Error(`RGBA 数据长度不足：${data.length} < ${expected}`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    Buffer.from(data.subarray(y * stride, y * stride + stride)).copy(raw, rowStart + 1);
  }
  const idat = deflateSync(raw, {level: 9});
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode a PNG Buffer into {width,height,data:Uint8ClampedArray(RGBA)}.
 * Supports 8-bit (and 16-bit downsampled) color types 0/2/3/4/6, non-interlaced.
 */
export function decodePng(buffer) {
  const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (input.length < 8 || !input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件（签名不匹配）。');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts = [];
  let palette = null;
  let transparency = null;
  while (offset < input.length) {
    if (offset + 8 > input.length) throw new Error('PNG 块头截断。');
    const length = input.readUInt32BE(offset);
    const type = input.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const data = input.subarray(dataStart, dataStart + length);
    offset = dataStart + length + 4; // skip CRC
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IEND') {
      break;
    }
  }
  if (interlace !== 0) throw new Error('暂不支持隔行（Adam7）PNG。');
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`不支持的位深：${bitDepth}`);

  const channelsByType = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4};
  const channels = channelsByType[colorType];
  if (!channels) throw new Error(`不支持的 PNG 颜色类型：${colorType}`);
  if (colorType === 3 && !palette) throw new Error('索引色 PNG 缺少 PLTE。');

  const inflated = inflateSync(Buffer.concat(idatParts));
  const bitsPerPixel = bitDepth * channels;
  const stride = Math.ceil(width * bitsPerPixel / 8);
  const raw = new Uint8Array(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[pos++];
    const line = inflated.subarray(pos, pos + stride);
    pos += stride;
    const row = raw.subarray(y * stride, (y + 1) * stride);
    line.copy(row);
    const bpp = Math.max(1, Math.floor(bitsPerPixel / 8));
    for (let x = 0; x < stride; x++) {
      const cur = row[x];
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = y > 0 ? raw[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? raw[(y - 1) * stride + x - bpp] : 0;
      let value;
      switch (filter) {
        case 0: value = cur; break;
        case 1: value = cur + left; break;
        case 2: value = cur + up; break;
        case 3: value = cur + Math.floor((left + up) / 2); break;
        case 4: value = cur + paethPredictor(left, up, upLeft); break;
        default: throw new Error(`未知 PNG 滤波类型：${filter}`);
      }
      row[x] = value & 0xff;
    }
  }

  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (colorType === 6 && bitDepth === 8) {
        const si = y * stride + x * 4;
        out[dst] = raw[si]; out[dst + 1] = raw[si + 1]; out[dst + 2] = raw[si + 2]; out[dst + 3] = raw[si + 3];
      } else if (colorType === 2 && bitDepth === 8) {
        const si = y * stride + x * 3;
        out[dst] = raw[si]; out[dst + 1] = raw[si + 1]; out[dst + 2] = raw[si + 2]; out[dst + 3] = 255;
      } else if (colorType === 4 && bitDepth === 8) {
        const si = y * stride + x * 2;
        out[dst] = out[dst + 1] = out[dst + 2] = raw[si]; out[dst + 3] = raw[si + 1];
      } else if (colorType === 0 && bitDepth === 8) {
        const v = raw[y * stride + x];
        out[dst] = out[dst + 1] = out[dst + 2] = v; out[dst + 3] = 255;
      } else if (colorType === 3) {
        let index;
        if (bitDepth === 8) index = raw[y * stride + x];
        else {
          const bitOffset = x * bitDepth;
          const byteIndex = y * stride + (bitOffset >> 3);
          const shift = 8 - bitDepth - (bitOffset & 7);
          index = (raw[byteIndex] >> shift) & ((1 << bitDepth) - 1);
        }
        const pi = index * 3;
        out[dst] = palette[pi]; out[dst + 1] = palette[pi + 1]; out[dst + 2] = palette[pi + 2];
        out[dst + 3] = transparency && index < transparency.length ? transparency[index] : 255;
      } else if (bitDepth === 16) {
        // Big-endian 16-bit samples; take the high byte (8-bit range).
        const ch = channels;
        const base = y * stride + x * ch * 2;
        const hi = (c) => raw[base + c * 2];
        if (colorType === 6) {
          out[dst] = hi(0); out[dst + 1] = hi(1); out[dst + 2] = hi(2); out[dst + 3] = hi(3);
        } else if (colorType === 2) {
          out[dst] = hi(0); out[dst + 1] = hi(1); out[dst + 2] = hi(2); out[dst + 3] = 255;
        } else if (colorType === 4) {
          const g = hi(0);
          out[dst] = out[dst + 1] = out[dst + 2] = g;
          out[dst + 3] = hi(1);
        } else { // colorType 0 grayscale
          const g = hi(0);
          out[dst] = out[dst + 1] = out[dst + 2] = g;
          out[dst + 3] = 255;
        }
      } else {
        // sub-byte grayscale (depth 1/2/4)
        const bitOffset = x * bitDepth;
        const byteIndex = y * stride + (bitOffset >> 3);
        const shift = 8 - bitDepth - (bitOffset & 7);
        const v = ((raw[byteIndex] >> shift) & ((1 << bitDepth) - 1)) * 255 / ((1 << bitDepth) - 1);
        out[dst] = out[dst + 1] = out[dst + 2] = Math.round(v);
        out[dst + 3] = 255;
      }
    }
  }
  return {width, height, data: out};
}

export function readPngFile(filePath) {
  return decodePng(readFileSync(filePath));
}
