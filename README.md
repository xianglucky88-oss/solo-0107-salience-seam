# 留形裁幅

内容感知图像裁幅台。沿图像能量曲线逐条删像素，按编辑者保护笔迹阻断路径，在变窄成品中追踪原坐标。

## 启动

需要 Node.js 22 和带 ES Modules、Canvas 的现代浏览器。Linux 可直接执行以下命令。

```sh
npm run build
npm start
```

在浏览器打开 `http://127.0.0.1:8080`。用 `PORT` 修改端口。

载入内置样图或本地图像，拖动原图画保护笔迹，填更小的宽高并开始裁幅。点击结果追溯原图位置，导出 PNG 和来源报告。

运行 `npm run check` 可执行内置样例的主流程检查（含合订本摊平裁缺扫管线）。

## 合订本摊平裁缺扫（domain/flatten-trim）

按工单把弯曲的合订本扫描稿摊平，再用互不交叉的贯通裁线裁去缺扫格。

- **工单**：`flattenWidth`（摊平宽）、`targetWidth`（成品宽）、逐行 `rulers`（每行 `flattenWidth+1` 条严格单调列边界）、可选 `protect`/`missing` 原稿索引。
- **摊平**（`domain/flatten.js`）：平展格按实占长度对线性预乘色与透明度加权；任一正长度图外或缺扫贡献即判缺采（按透明黑，透明度实测有效）；任一正长度保护贡献即不可裁。
- **寻线**（`domain/seamsolve.js` + `domain/flow.js`）：在同一未裁摊平图上用最小费用流一次求 `flattenWidth-targetWidth` 条贯通裁线，相邻行至多偏一格、线间无交叉重叠、避开保护、覆盖全部缺采，取可行最小能量。无解区分 `protection`（直接撞保护）与 `unreachable`（路径不可接）。
- **回查**（`domain/inspect.js`、`domain/bundleReport.js`）：可查保留格与沿裁线删格的原稿贡献、实占长度、保护/缺采裁决。
- **PNG**（`domain/png.js`，Node）：编码实裁后的 RGBA PNG。

命令行入口：

```sh
node tools/bundle-cli.js <workorder.json> <out.png> [report.json]
```
