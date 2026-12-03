import {save} from './save.js';
export async function openImage(file, limitWidth, limitHeight) {
  if (!file || file.size > 24 * 1024 * 1024) throw new Error('请选择不超过 24 MB 的图像。');
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width > limitWidth || bitmap.height > limitHeight) {
      throw new Error(`图像尺寸不能超过 ${limitWidth} × ${limitHeight}。`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return {width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data};
  } finally { bitmap.close(); }
}
export function paint(canvas, image) {
  if (canvas.width !== image.width) canvas.width = image.width;
  if (canvas.height !== image.height) canvas.height = image.height;
  canvas.getContext('2d').putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
}
export function saveImage(canvas, filename) {
  canvas.toBlob(blob => { if (blob) save(blob, filename); }, 'image/png');
}
