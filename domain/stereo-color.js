// 双眼颜色合成：线性空间 + 预乘 alpha 的等权均值。
// 输入/输出均为 8 位 sRGB 直乘（straight alpha）RGBA 四元组。

export function srgbToLinearChannel(value8) {
  const c = value8 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(valueLinear) {
  const c = Math.min(1, Math.max(0, valueLinear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

// 取两只眼同一配对原像素的颜色，先线性化再按各自 alpha 预乘，
// 对四个预乘分量（含覆盖度）取双眼均值，最后反预乘并编码回 sRGB。
// 完全透明（均值 alpha 为 0）的落格为透明黑。
export function linearPremulMean(left, right) {
  const aL = left[3] / 255;
  const aR = right[3] / 255;
  const premul = (c, a) => [
    srgbToLinearChannel(c[0]) * a,
    srgbToLinearChannel(c[1]) * a,
    srgbToLinearChannel(c[2]) * a,
    a,
  ];
  const pL = premul(left, aL);
  const pR = premul(right, aR);
  const mean = [
    (pL[0] + pR[0]) / 2,
    (pL[1] + pR[1]) / 2,
    (pL[2] + pR[2]) / 2,
    (pL[3] + pR[3]) / 2,
  ];
  if (mean[3] <= 1e-12) return [0, 0, 0, 0];
  const inverseAlpha = 1 / mean[3];
  return [
    clamp255(linearToSrgbChannel(mean[0] * inverseAlpha) * 255),
    clamp255(linearToSrgbChannel(mean[1] * inverseAlpha) * 255),
    clamp255(linearToSrgbChannel(mean[2] * inverseAlpha) * 255),
    clamp255(mean[3] * 255),
  ];
}
