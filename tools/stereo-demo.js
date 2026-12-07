#!/usr/bin/env node
// 生成一个自包含的演示工单目录：左右眼稿（16×8）、各眼保留笔迹保护图、
// 工单 order.json（含多行多配对、同视差平手、钉对、指定露出）与旧件 PNG。
// 用法：node tools/stereo-demo.js [输出目录]（默认 examples/stereo-job）

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { raster, put } from '../domain/raster.js';
import { backdrop } from '../domain/backdrop.js';
import { protection, stamp } from '../domain/mask.js';
import { stroke } from '../domain/brush.js';
import { encodePng } from './png.js';

export const DEMO_WIDTH = 16;
export const DEMO_HEIGHT = 8;

function buildEye(side, W = DEMO_WIDTH, H = DEMO_HEIGHT) {
  const image = raster(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      put(image, x, y, backdrop(W, x + (side === 'right' ? 3 : 0), y));
    }
  }
  // 强边缘竖条：左右眼位置错开，形成不同的能量代价地貌。
  const stripeX = side === 'left' ? 5 : 8;
  for (let y = 0; y < H; y++) {
    for (let x = stripeX - 1; x <= stripeX + 1; x++) {
      if (x >= 0 && x < W) put(image, x, y, [38, 46, 58, 255]);
    }
  }
  // 彩色地标块（配对像素取色处），两眼位置与颜色略有错位。
  const landmarks = side === 'left'
    ? [[3, 1, [214, 86, 72, 255]], [10, 2, [72, 150, 214, 255]], [12, 2, [230, 190, 60, 255]],
       [2, 3, [150, 90, 200, 255]], [7, 4, [90, 200, 140, 255]], [14, 5, [220, 120, 180, 255]],
       [6, 6, [60, 180, 190, 255]], [13, 7, [200, 120, 60, 255]]]
    : [[5, 1, [200, 70, 90, 255]], [6, 2, [80, 160, 220, 255]], [5, 2, [240, 200, 80, 255]],
       [12, 3, [160, 100, 210, 255]], [9, 4, [100, 210, 150, 255]], [2, 5, [230, 130, 190, 255]],
       [6, 6, [70, 190, 200, 255]], [13, 7, [210, 130, 70, 255]]];
  for (const [x, y, color] of landmarks) {
    if (x >= 0 && x < W && y >= 0 && y < H) {
      put(image, x, y, color);
      if (x + 1 < W) put(image, x + 1, y, color);
    }
  }
  return image;
}

function buildMask(side, W = DEMO_WIDTH, H = DEMO_HEIGHT) {
  let mask = protection(W, H);
  if (side === 'left') {
    mask = stroke(mask, W, H, [2, 0], [2, H - 1], 1, true);   // 左侧纵向保留笔迹
    mask = stamp(mask, W, H, 12, 3, 2, true);                 // 圆笔痕
    mask = stamp(mask, W, H, 6, 6, 1, true);
  } else {
    mask = stroke(mask, W, H, [13, 0], [13, H - 1], 1, true);  // 右侧纵向保留笔迹
    mask = stamp(mask, W, H, 4, 4, 2, true);
    mask = stamp(mask, W, H, 8, 2, 1, true);
  }
  const image = raster(W, H);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) image.data.set([255, 255, 255, 255], i * 4);
  }
  return image;
}

function buildOldMiddle(W = DEMO_WIDTH, H = DEMO_HEIGHT) {
  // 旧件：上一版中稿（灰底 + 若干旧格），无解时应原样保留。
  const old = raster(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(old, x, y, [206, 208, 214, 255]);
  for (const [x, y] of [[4, 2], [9, 4], [12, 6]]) {
    if (x < W && y < H) put(old, x, y, [120, 124, 132, 255]);
  }
  return old;
}

// 工单：每行一条或多条“原坐标配对”。刻意构造同行多配对与高视差竞争；
// required 在定稿演示中由 STEREO 任务脚本回填可行的指定露出。
export function demoOrder() {
  return {
    format: 'stereo-workorder/1',
    width: DEMO_WIDTH - 1,
    height: DEMO_HEIGHT,
    pairs: [
      { y: 0, left: 8, right: 8 },                                   // #0 单对
      { y: 1, left: 3, right: 5, pin: true },                         // #1 钉对 d=-2
      { y: 2, left: 10, right: 6 },                                    // #2 d=+4
      { y: 2, left: 11, right: 7 },                                    // #3 d=+4
      { y: 2, left: 12, right: 5 },                                    // #4 d=+7 高视差竞争
      { y: 3, left: 2, right: 12, pin: true },                         // #5 钉对 d=-10
      { y: 4, left: 7, right: 9 },                                   // #6 d=-2
      { y: 4, left: 8, right: 10 },                                    // #7 d=-2
      { y: 5, left: 14, right: 2 },                                    // #8 d=+12
      { y: 6, left: 6, right: 6, pin: true },                          // #9 钉对 d=0
      { y: 7, left: 13, right: 13 },                                   // #10
    ],
    // 工单格的指定露出：这些格必须由指定配对成为露出者。
    // 下列要求恰好被无额外干预时的最优双线满足，用于演示约束写入与回查。
    required: [
      { pair: 1, cell: [3, 1] },   // 钉对 #1 露出于 (3,1)
      { pair: 4, cell: [7, 2] },   // 高视差 #4 在 (7,2) 压过 #2
      { pair: 3, cell: [8, 2] },   // #3 露出于 (8,2)
      { pair: 9, cell: [5, 6] },   // 钉对 #9 露出于 (5,6)
    ],
  };
}

// 约束变体：只额外要求 #0 必须落到格 (8,0)（自然最优落在 (7,0)），
// 这会把第 0 行双线逼到右侧并经连通性传导到后续行，展示
// “满足工单格指定露出后取代价和最小线”的改线过程（含钉对约束下的绕行）。
export function constrainedOrder() {
  const order = demoOrder();
  order.required = [
    { pair: 0, cell: [8, 0] },
  ];
  return order;
}

export function buildDemoJob(targetDir, order = demoOrder()) {
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(join(targetDir, 'left.png'), encodePng(buildEye('left')));
  writeFileSync(join(targetDir, 'right.png'), encodePng(buildEye('right')));
  writeFileSync(join(targetDir, 'left-mask.png'), encodePng(buildMask('left')));
  writeFileSync(join(targetDir, 'right-mask.png'), encodePng(buildMask('right')));
  writeFileSync(join(targetDir, 'middle-old.png'), encodePng(buildOldMiddle()));
  writeFileSync(join(targetDir, 'order.json'), `${JSON.stringify(order, null, 2)}\n`);
  return targetDir;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '..');
  const targetDir = process.argv[2] ? resolve(process.argv[2]) : join(repoRoot, 'examples', 'stereo-job');
  const variant = process.argv[3] ?? 'base';
  if (variant === 'constrained') {
    buildDemoJob(targetDir, constrainedOrder());
    console.log(`约束变体工单目录已生成：${targetDir}`);
  } else {
    buildDemoJob(targetDir);
    console.log(`演示工单目录已生成：${targetDir}`);
  }
}
