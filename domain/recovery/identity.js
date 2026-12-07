import {createHash} from 'node:crypto';

// 像素身份始终以原稿坐标表达：x 轴条带的行身份为 y，y 轴条带的列身份为 x。
export const cellKey = (x, y) => `${x},${y}`;
export const parseCell = key => {
  const [x, y] = key.split(',').map(Number);
  return {x, y};
};

// 跨轴身份：x 轴用列号 x，y 轴用行号 y；-1 表示图幅外侧边。
export const edgeId = (axis, coord) => `${axis === 'x' ? 'col' : 'row'}:${coord}`;
export const outerId = axis => `outer:${axis}`;
export const isOuterEdge = identity => identity.startsWith('outer:');
// 身份形如 "col:3" / "row:5" / "outer:x"，坐标恒在末段。
export const edgeCoord = identity => Number(identity.split(':').at(-1));

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const canonical = value => stable(value);

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// 原坐标 -> RGBA 的语义指纹：即便收到的 PNG 重编码也能发现等尺寸像素篡改。
export function fingerprintCells(cells) {
  const keys = Object.keys(cells).sort();
  const hash = createHash('sha256');
  for (const key of keys) hash.update(`${key}=${cells[key].join(',')};`, 'utf8');
  return `sha256:${hash.digest('hex')}`;
}

export function fingerprintBytes(buffer) {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
}

export function hashEvent(event, previousHash) {
  return sha256Text(`${previousHash}\n${canonical(event)}`);
}
