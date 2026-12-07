# 小字缩画幅 · 墨格字腔白针求解器

本目录在「留形裁幅」寻缝裁幅框架上，实现题目《给小字缩画幅》的完整领域求解与裁决。
所有计算仅用 Node.js 22 内置模块，无第三方依赖；原有 10 个流程检查保持不变且全部通过。

## 题目规则 → 实现位置

| 题目约定 | 实现 |
| --- | --- |
| 输入原墨格字号（每墨格的像素边长） | `domain/glyph/model.js` 的 `rasterToGridSpec`：PNG 按 `cell` 分块、取块心色并按调色板分类；JSON 实例的 `cell` 仅决定成图缩放 |
| 墨按共边连通 | `domain/glyph/analyze.js`：墨格 4-邻接 BFS，每个连通块是一个有稳定 id 的「原字」`C0..` |
| 白按共边或共角 | 白格与针格按 8-邻接 BFS；接触画幅边界的分量为「外白」`K..(outer)`，其余为「字腔」 |
| 字腔白底针，针保持原身份 | 针是带 `pinId` 的特殊格（视为白区可通行），坐标与 id 经 `origins` 全程追踪；缝禁止经过针格 |
| 退单：落外白 | `PIN_ON_OUTER_WHITE`：针所属原白分量接触边界 |
| 退单：同腔两针 | `TWO_PINS_IN_ONE_CAVITY`：同一原字腔含 ≥2 枚针 |
| 退单：标记腔共边接触多字 | `MARKED_CAVITY_TOUCHES_MULTIPLE_CHARS`：有针腔的共边邻墨属于 ≥2 个原字 |
| 各字墨格非空且连通 | `verify.js`：每个原字在成品中至少存活一格，且幸存墨格在成品 4-连通下恰为一块 |
| 异字不粘 | 成品墨 4-连通块不得包含两个原字 id |
| 白针保持原封闭字腔、围墨只属原字 | 针在成品中的 8-白分量必须是闭腔、其原腔集合恰为 `pin.cavId`，且该闭腔共边围墨的原字集合恰为唯一属主字 |
| 每闭腔只含同一原字腔的格 | 每个成品闭腔的来源 `cavId` 集合大小为 1，且该原腔不是外白 |
| 同一原腔不能分裂为两闭腔 | 同一原闭腔的幸存格最多落入一个成品闭腔 |
| 未标腔可消失 | 无针原腔被裁开/删格/并入外白均允许，检查不拦截 |
| 每刀贯通、邻点偏移至多一格、可交错横竖裁 | `domain/glyph/cuts.js` 的 `seamPaths`/`budgetedSeams`：竖刀每一行一格、横刀每一列一格，相邻点坐标差 ≤1；`solve` 在全部轴交错序列（`nV=W0-Wt`、`nH=H0-Ht` 固定）上搜索 |
| 不能移针、补画或改色 | 只做「沿缝删格 + 同侧压紧」；针格不入缝，颜色随来源格携带，报告逐格给出原坐标 |
| 达目标宽高，先少删墨，再最小化逐刀当时图像代价 | 字典序目标 `(Σ 删除墨格数, Σ 各刀在当时图上的缝能量代价)`；见下「优化算法」 |
| 成图可查原位置与字、腔或外白 | `answer.json` 的 `output.cells` 逐格给出 `{x,y,ox,oy,kind,char,cav,origOuter,pin}`；`crop.png` 为真实配色成品，`trace.png` 按原字/原腔/外白/针着色 |

缝代价沿用原项目 `domain/energy.js` 的定义（亮度的中心梯度 + 缝路径能量和，
亮度公式与 alpha 合成一致），只是把像素网格换成逻辑墨格网格、颜色取实例调色板。
每刀代价即该刀实际缝在「当时图像」上的能量和，与 `report.js` 中 `seams[].cost` 同义。

## 优化算法（`domain/glyph/solve.js`）

1. `analyze` + `adjudicate`：先做三种退单裁决；命中即返回 `status:"rejected"`（CLI 退出码 2）。
2. `planBySchedules`：枚举所有横竖轴交错词（组合数 `C(nV+nH,nV)`），每个轴位置用
   Pair-DP 求「先最少删墨、再最小能量」的合法缝（针禁行，平局按原项目固定顺序取最左/最小端），
   逐条最终态过 `verifyState`，取字典序最优，作为确定性可行 incumbent。
3. `exactSearch`：流式 DFS 枚举每个状态下所有满足墨预算的合法缝
   （`budgetedSeams` 用后缀最少墨 DP 剪枝），配合：
   - incumbent 字典序界剪枝；
   - 同一带来源状态的前缀标签支配备忘；
   - 「删掉某原字最后一格墨」的安全剪枝；
   - 固定枚举顺序与严格更优更新，保证可复现。
   预算内穷尽时结果即全局字典序最优（`mode:"exact"`）；触达节点/路径/时间预算时
   返回已找到的最优（`mode:"exact-limited"`）或调度 DP 方案（`mode:"schedule-dp"`）。
4. `assemble` 重放选中裁序，产出裁线记录与最终状态，再用带标签的 `verifyFinal` 终验。

自检 `domain/glyph/checks.js` 内含独立的零删墨穷尽预言机（不复用求解器剪枝），
在随机小网格上对拍代价最优值；`npm run glyph:check` 当前 6 组检查全部通过
（含 14 例随机对拍一致）。

## 用法

```sh
# 内置示例（examples/glyph-demo.json：10×7 双字 + 1 针 -> 8×6）
node tools/glyph-crop.js

# 指定实例与产物目录
node tools/glyph-crop.js examples/glyph-demo.json --out glyph-output

# 退单示例（回形：标记腔接触 C0/C1 两字）
node tools/glyph-crop.js examples/glyph-reject.json          # 退出码 2，写 rejection.json

# ASCII 网格（# 墨 . 白 P 针；目标可写首行 "# target: 8x6" 或用 -t）
node tools/glyph-crop.js grid.txt --target 8x6

# PNG 原图 + 原墨格字号（每格像素边长）
node tools/glyph-crop.js examples/glyph-demo-source.png --cell 16 --target 8x6
```

参数：`-t,--target WxH`、`-c,--cell N`、`-o,--out DIR`、`-h,--help`。
退出码：`0` 成功；`2` 输入退单；`1` 无可行裁序或输入错误。

库 API：

```js
import { parseInstanceJson } from './domain/glyph/model.js';
import { solve } from './domain/glyph/solve.js';
import { writeArtifacts } from './domain/glyph/render.js';
const inst = parseInstanceJson(JSON.stringify(doc)); // 或 makeInstance({grid,target,...})
const result = solve(inst);                          // {status:'ok'|'rejected'|'infeasible', ...}
if (result.status === 'ok') writeArtifacts(result, 'out');
```

实例 JSON 格式见 `examples/glyph-demo.json`；字符网格也可用 `pins:[{x,y,id}]` 显式标针、
`palette` 覆盖墨/白/针颜色、`cell` 给出原墨格字号。

## 内置示例的求解结果

`examples/glyph-demo.json`（10×7，字号 16；C0 为带针封闭腔环字，C1 为右侧竖笔字；
目标 8×6 = 2 竖刀 + 1 横刀）精确最优解：

- 删墨 **0** 格（总删格 22，全部为外白格）；
- 三刀均为零墨合法贯通缝，代价和 3199.94（示例调色板；默认调色板下 3185.94）；
- 成品 8×6：

```
#####...
#...#.#.
#.P.#.#.
#...#.#.
#####.#.
......#.
```

针 `pin0` 成品位于 (2,2)，回查原坐标 (3,3)、原腔 K1（封闭、仅属 C0）；
C0、C1 墨格各自连通且隔一白列不粘连；产物见 `glyph-output/`
（`answer.json`、`crop.png`、`trace.png`、`grid.txt`）。

## 验证命令

```sh
npm run check            # 原 10 个流程 + glyph 全套
npm run check -- glyph   # 仅 glyph 六组检查
npm run glyph:check      # 等价的独立 runner
npm run build            # 语法/可达性检查并拷贝 dist（含 domain/glyph）
```
