# 窄版恢复台账（narrow-recovery/1）

让编辑从窄版 PNG 与“撤稿附件”恢复原稿细节。附件只保存**被删原像素**、旧裁线与两侧身份，
**绝不保存完整原稿**；所有结论都能用实收 PNG 逐刀重放复验，包括等尺寸像素篡改。

## 数据边界（附件能留什么、不能留什么）

- 留：原稿与各成品的双指纹（PNG 字节指纹 + 原坐标语义指纹）、每条旧裁线的两侧身份与图幅边、
  本次实际删除的原像素颜色、逐格“删/补/再删”独立事件、事件哈希链。
- 不留：完整原稿。`verify` 与每次写入都会断言附件持有的原像素集合严格小于原稿格数。
- 成品仍可继续裁幅：成品按“当前位置 → 原稿坐标”的两维序列反查，颜色与原坐标均可读。

## 轮次规则

- 一轮 = 最近一次确认版式之后、**同一轴**上的连续操作。
- 跨轴，或“补回之后再裁”，都必须先 `confirm` 再另起一轮；同轮跨轴/补后再裁直接拒绝。
- 每轮最多受理一次补回；无解时台账与现稿都不变，不标记 `restored`。

## 补回求解约束

- 只能按**整条旧线**接回，不允许半线或孔洞；每个扫描线接回时，记录的两侧身份必须当前相邻。
- 候选组在原坐标标注补回下限 `floor` 与禁露点；组内只统计**这次实际补回**的像素，组间可重计。
- 在任意可行顺序中优先“补得最少”（DFS 达到下限即剪枝）；无可行顺序则保留现稿。
- 补回形成的新裁线继续按裁线对应的原像素身份写入附件。

## CLI

```sh
# 1. 用原稿初始化台账（只登记指纹，不复制原稿）
node tools/recovery-cli.js init --source source.png --ledger ledger.json

# 2. 沿 x 轴从原稿列号 3 起裁掉 2 条整条线，产出确定性 PNG
node tools/recovery-cli.js crop --png source.png --ledger ledger.json \
  --axis x --start 3 --count 2 --out narrow.png

# 3. 重开复验：实收 PNG 字节指纹、语义指纹、逐刀重放、等尺寸篡改、附件边界
node tools/recovery-cli.js verify --png narrow.png --ledger ledger.json

# 4. 按候选组计划做最小补回（plan.json 见下）
node tools/recovery-cli.js restore --png narrow.png --ledger ledger.json \
  --plan plan.json --out restored.png

# 5. 确认版式，随后才能跨轴或补后再裁（另起一轮）
node tools/recovery-cli.js confirm --ledger ledger.json

# 6. 反查成品位置对应的原稿坐标/颜色，或按原坐标查当前状态
node tools/recovery-cli.js query --png final.png --ledger ledger.json --x 0 --y 0
node tools/recovery-cli.js query --png final.png --ledger ledger.json --ox 3 --oy 0

node tools/recovery-cli.js inspect --ledger ledger.json
```

补回计划 `plan.json`（坐标均为原稿坐标的二元数字数组）：

```json
{
  "forbidden": [[7, 3]],
  "groups": [
    {"id": "G1", "floor": 3, "cells": [[3, 0], [4, 1], [4, 3]], "forbidden": []}
  ]
}
```

## 自检

```sh
npm run recovery:check   # 9 项端到端检查
npm run check            # 原有留形裁幅 10 项主流程检查
```

## 模块

- `png.js`：纯 stdlib 的 8 位 RGBA PNG 编解码，输出过滤器固定为 None，保证指纹确定。
- `identity.js`：原坐标/两侧身份编码、语义与字节指纹、事件哈希。
- `replay.js`：两维（x/y 轴各自一维）事件重放、条带相邻判定、无孔矩形物化。
- `ledger.js`：裁幅、复验、轮次确认与附件“永不等于完整原稿”的硬约束。
- `restore.js`：禁露/下限计划归一化与最小补回分支限界求解。
- `query.js`：成品位置与原稿坐标互查、台账摘要。
