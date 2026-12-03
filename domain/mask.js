export function protection(width, height) {
  return new Uint8Array(width * height);
}

export function mark(mask, width, height, x, y, radius, protect) {
  const value = Number(protect);
  const radiusSquared = radius * radius;
  for (let row = Math.max(0, y - radius); row <= Math.min(height - 1, y + radius); row++) {
    for (let col = Math.max(0, x - radius); col <= Math.min(width - 1, x + radius); col++) {
      if ((col - x) ** 2 + (row - y) ** 2 <= radiusSquared) mask[row * width + col] = value;
    }
  }
}

export function stamp(mask, width, height, x, y, radius, protect) {
  const changed = mask.slice();
  mark(changed, width, height, x, y, radius, protect);
  return changed;
}
