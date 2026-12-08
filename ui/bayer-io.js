// Bayer 底片台的页面接线：载入工单、裁幅、渲染绿光校样并下载交付报告。
import {bayerWorkOrder} from '../domain/bayer-demo.js';
import {bayerCrop, greenProof, cfaColor} from '../domain/bayer.js';
import {bayerReport} from '../domain/bayer-report.js';
import {saveJson} from './save.js';

// 把 8 位码按色滤染成可预览的 RGBA 图。
function codeRaster(order) {
  const data = new Uint8ClampedArray(order.width * order.height * 4);
  for (let y = 0; y < order.height; y++) {
    for (let x = 0; x < order.width; x++) {
      const i = (y * order.width + x) * 4;
      const code = order.codes[y * order.width + x];
      const color = cfaColor(order.phase, x, y);
      data[i] = color === 'R' ? code : 24;
      data[i + 1] = color === 'G' ? code : 24;
      data[i + 2] = color === 'B' ? code : 24;
      data[i + 3] = 255;
    }
  }
  return {width: order.width, height: order.height, data};
}

function proofRaster(proof) {
  const data = new Uint8ClampedArray(proof.width * proof.height * 4);
  for (let y = 0; y < proof.height; y++) {
    for (let x = 0; x < proof.width; x++) {
      const i = (y * proof.width + x) * 4;
      const value = proof.grid[y][x].value;
      data[i] = 24;
      data[i + 1] = value ?? 0;
      data[i + 2] = 24;
      data[i + 3] = value === null ? 0 : 255;
    }
  }
  return {width: proof.width, height: proof.height, data};
}

export function bindBayer({loadButton, runButton, saveButton, sourceCanvas, outputCanvas, notice, show}) {
  let order = null;
  let crop = null;

  const paint = (canvas, image) => {
    if (canvas.width !== image.width) canvas.width = image.width;
    if (canvas.height !== image.height) canvas.height = image.height;
    canvas.getContext('2d').putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  };

  loadButton.onclick = () => {
    order = bayerWorkOrder();
    crop = null;
    saveButton.disabled = true;
    paint(sourceCanvas, codeRaster(order));
    show(notice, `Bayer 工单 ${order.width}×${order.height}，相位 ${order.phase}，检查点 ${order.checkpoints.length} 个。`);
  };

  runButton.onclick = () => {
    if (!order) return;
    try {
      crop = bayerCrop(order);
      const proof = greenProof(crop, order.codes, order.width, order.height);
      paint(outputCanvas, proofRaster(proof));
      saveButton.disabled = false;
      show(
        notice,
        `裁至 ${crop.width}×${crop.height}，${crop.cuts.length} 刀，总代价 ${crop.totalCost.toFixed(2)}，检查点全留。`,
      );
    } catch (error) {
      show(notice, error.message);
    }
  };

  saveButton.onclick = () => {
    if (order && crop) saveJson(bayerReport(order, crop), 'Bayer-裁幅交付.json');
  };

  return {latest: () => ({order, crop})};
}
