# 更窄定稿（narrow-final）

从同一原稿与两位审稿人的两份等尺寸窄稿，做出更窄的定稿彩稿，并为双方各出一张同尺寸透明专色印章。

## 规则实现对照

| 题目要求 | 实现 |
| --- | --- |
| 按各自真实裁线复验来件像素 | `src/reconstruct.js`：无报告时多缝 DP 按像素重建刀路；有顺序刀路报告时 `verifyByReport` 复算并逐像素核对 |
| 按原身份认各自标记组，可跨不相邻位置 | `src/groups.js` `mapGroups`：窄稿坐标经复验映射回原坐标认组 |
| 每方至少一组，组内全保留才完整，共享像素分别计组，破损组可查残留 | `evaluateParty`：逐组统计 `total/kept/complete/residue`；同一原像素可属双方各一组 |
| 保留原硬保护 | `src/carve.js` 行内合法性过滤双方保护掩码 |
| 高不变、恰少一或两列 | 刀数仅枚举 `k∈{1,2}`，高度全程不变 |
| 每刀竖贯通、邻行偏移至多一格 | `src/geom.js` `validSeams` + DP 接续 `admissible` |
| 先最大化双方较低完整率，再最大化完整组数，再按成图逐行原列号字典序小者 | `src/carve.js` 掩码 DP 两级目标 + `backtrackLess` 成图字典序 |
| 无解保留前件并定位阻断 | 返回 `status:"blocked"`，不写成品，`block` 给出每行每候选的保护/身份冲突 |
| 彩稿 + 两张同尺寸透明专色印章（按完整组并集出章） | `src/pipeline.js` `renderFinal`/`renderSeal`，纯 Node PNG 编解码 `src/png.js` |
| 重开三件逐格验套印、原身份和完整性 | `src/verify.js` 独立重开 PNG 与输入 JSON 复验，不依赖求解器缓存 |
| 宽至 12、高至 16、每方至八组 | `LIMITS` 校验；`test` 含 12×16/8 组上限场景 |

## 用法

```sh
# 生成演示数据（solvable | blocked | shared | maxsize）
node src/cli.js demo solvable data/solvable

# 求解：写出 final.png、seal-A.png、seal-B.png、report.json
node src/cli.js solve data/solvable/bundle.json out/solvable

# 重开三件逐格独立复验
node src/cli.js verify data/solvable/bundle.json out/solvable

# 测试（含 40 组随机实例对暴力枚举的最优性对照）
npm test
```

## 输入束 bundle.json

```json
{
  "original": { "width": 9, "height": 8, "pixels": [[[r,g,b,a], ...], ...] },
  "narrowA": {
    "width": 8, "height": 8, "pixels": [...],
    "seamReport": [[1,1,2,...]],
    "groups": [{ "id": "A1", "pixels": [{"x":0,"y":0}, ...] }],
    "protect": { "cells": [{"x":2,"y":3}] }
  },
  "narrowB": { "...": "同构" },
  "spotColors": { "A": [220,40,32], "B": [32,96,220] }
}
```

栅格也可用 `{"file":"x.png"}` 引用 PNG；`seamReport` 可省略（改为像素重建）。
标记坐标为窄稿坐标，允许跨行、不相邻；同一原像素被双方标记时分别计入各自组。

## 模块

- `geom.js` 刀路合法性、顺序/同时刀路换算、压缩映射
- `reconstruct.js` 来件复验（DP 重建或报告复算）
- `groups.js` 身份认组与完整性评估
- `carve.js` 定稿多目标 DP（掩码剪枝 + 字典序平局）
- `png.js` 零依赖 PNG(RGBA, filter 0–4) 编解码
- `pipeline.js` 总管线与成品写出
- `verify.js` 成品重开逐格复验
- `demo.js` 合法数据生成
