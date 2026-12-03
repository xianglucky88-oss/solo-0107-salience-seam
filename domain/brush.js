import { mark } from './mask.js';

export function stroke(mask, width, height, [x0, y0], [x1, y1], radius, protect) {
  const length = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const spacing = Math.max(1, Math.floor(radius / 2));
  const changed = mask.slice();
  for (let step = 0; step < length; step += spacing) {
    const x = Math.round(x0 + (x1 - x0) * step / length);
    const y = Math.round(y0 + (y1 - y0) * step / length);
    mark(changed, width, height, x, y, radius, protect);
  }
  mark(changed, width, height, x1, y1, radius, protect);
  return changed;
}
