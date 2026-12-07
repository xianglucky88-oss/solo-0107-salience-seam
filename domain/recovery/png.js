import {deflateSync, inflateSync} from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

// 只输出 8 位真彩+Alpha（PNG color type 6），扫描线统一用 None 过滤器，保证指纹确定。
export function encodePng({width, height, data}) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    data.subarray(y * stride, (y + 1) * stride).forEach((v, i) => {
      raw[y * (stride + 1) + 1 + i] = v;
    });
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function decodePng(buffer) {
  let pos = 0;
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是合法 PNG：签名不符。');
  pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const body = buffer.subarray(pos + 8, pos + 8 + length);
    const stored = buffer.readUInt32BE(pos + 8 + length) >>> 0;
    if (crc32(Buffer.concat([Buffer.from(type, 'ascii'), body])) >>> 0 !== stored) {
      throw new Error(`PNG 块 ${type} 的 CRC 校验失败。`);
    }
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      if (bitDepth !== 8 || colorType !== 6 || body[12] !== 0) {
        throw new Error('只受理 8 位 RGBA（color type 6）、无隔行的 PNG。');
      }
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR。');
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const data = new Uint8ClampedArray(width * height * 4);
  let source = 0;
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[source++];
    const line = Uint8Array.from(inflated.subarray(source, source + stride));
    source += stride;
    unfilter(filter, line, previous);
    data.set(line, y * stride);
    previous = line;
  }
  return {width, height, data};
}

function unfilter(filter, line, previous) {
  if (filter === 0) return;
  for (let i = 0; i < line.length; i++) {
    const a = i >= 4 ? line[i - 4] : 0;
    const b = previous[i];
    const c = i >= 4 ? previous[i - 4] : 0;
    if (filter === 1) line[i] = (line[i] + a) & 255;
    else if (filter === 2) line[i] = (line[i] + b) & 255;
    else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 255;
    else if (filter === 4) line[i] = (line[i] + paeth(a, b, c)) & 255;
    else throw new Error(`不支持的 PNG 过滤器类型 ${filter}。`);
  }
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

const TABLE = (() => {
  const values = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    values[n] = c >>> 0;
  }
  return values;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
