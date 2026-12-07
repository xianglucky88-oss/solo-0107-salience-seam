# 周期底纹原样扩宽海报 — 交件说明

本目录在既有「留形裁幅」工程之外，新增了一套**周期底纹扩宽工单求解器**（零依赖，Node 22 直接运行）。
它把任务书的每一条规则实现为可执行、可独立校验、可对拍的代码，并附一个确定性的完整工单实例与真实成品。

- 求解器：`expand/`（`workorder.js` 工单归一化、`solver.js` 候选枚举+动态规划+成图与来源映射、
  `verify.js` 独立校验器与暴力 oracle、`png.js` 纯 Node PNG 编解码、`color.js` 预乘色/笔迹光栅化、
  `instance.js` 内置样例工单）
- 命令行：`tools/expand-poster.js`（solve / verify / query / origin）
- 复现实验：`tools/make-task-instance.js`（生成 `task/`）、`tools/make-overlay.js`（接缝叠图）、
  `tools/make-withdrawn-demo.js`（无解演示）、`tools/check-expand.js`（90 随机例暴力对拍 + CLI 端到端）
- 成品交件：`deliver/`（`poster-expanded.png`、`solution.json`、`provenance.json`、
  `verification.json`、`交付报告.md`、`seams-overlay.png`）
- 无解撤件演示：`task-infeasible/workorder.json` → `deliver-withdrawn/WITHDRAWN.json`（CLI 退出码 2）

## 1. 任务规则 → 实现映射

| 任务书条款 | 实现位置与方式 |
|---|---|
| 工单给周期、各行可复制域、禁复制笔迹、套印点成图列范围 | `expand/workorder.js#normalizeWorkOrder` 归一化 schema；周期 `period=P`；`copyableDomains[y]=[[a,b],...]` 闭区间；`forbiddenStrokes` 按点到线段距离+半径光栅化为 `forbiddenMask`（`color.js#rasterizeForbidden`），也接受 `forbiddenCells`/掩码；套印点 `overprint[]` 含 `range` 与可选 `locked` |
| 每处贯通插入一个原段周期的副本，紧接来源段 | `solver.js#buildOutput`：每行按原列扫描，遇到源段末端 `s+P-1` 时原样写出该 `P` 格段的副本；`K=sites` 个贯通处每行列各插一份，成品宽 `W+K·P` |
| 右侧须还有底纹 | 候选 `s` 要求 `[s+P,W-1]` 内存在 `shadingMask=1` 的底纹格（掩码可由工单显式给出，缺省时按相位中位色推断，`workorder.js#normalizeShadingMask`）；且候选循环本身保留右邻格 `s+P≤W-1` |
| 相邻行来源首列至多差一格 | DP 相容条件 `compatible()`：对每个插入处序号 `k`，`|s[y,k]-s[y+1,k]|≤1` |
| 各处顺序一致、源段不交叠 | 每行状态是按首列升序的 K 元组，枚举时强制 `s[k+1] ≥ s[k]+P`（有序且不重叠，相邻允许）；插入处序号在所有行中按同一左右顺序对应 |
| 避禁笔 | 源段 `[s,s+P-1]` 任一格命中 `forbiddenMask` 即淘汰 |
| 原格各留一次且顺序不变 | `buildOutput` 逐原列发射；校验器 `verify.js` 检查每行 kind=0 槽位的原格号恰为 `yW..yW+W-1` 顺序、每个原格唯一映射到一个成品格（`originals-once-in-order`） |
| 副本不能当来源 | 所有来源起点 `s` 都在**原坐标** `[0,W-P-1]` 上枚举；副本格的 provenance 指向其来源原格，但选择器从不把成品副本列纳入来源；校验 `copy-fidelity-and-identity` 逐通道比对副本像素与源段 |
| 新增两接边按右格成品列号模周期取相位 | 每处插入产生两条新接边 A（源段末→副本首）与 B（副本末→段后原格）；右格成品列分别为 `rightColA=s+(k+1)P`、`rightColB=s+(k+2)P`，相位 `phaseOfColumn(col,P,convention,offset)`（默认 0 基 `col mod P`，支持 1 基列号约定）。两条边相位都等于 `s mod P` |
| 逐预乘色通道的绝对色差与工单相位目标差的偏差须在容差内 | `color.js#premulAbsDiff` 用 `pm=c·a/255` 逐通道求绝对差；`workorder.js#seamMetrics` 取工单 `phaseTargets[φ]`；硬门 `dev_c ≤ tolerance_c`（标量或 `[r,g,b,a]`），A/B 两边、四通道全部满足才是合格件 |
| 合格件取接边偏差绝对值总和最小 | 目标 `Σ_{y,k,边A/B,通道} |实测色差−相位目标差|`，对每个行状态可加（`state.cost`）；`solver.js` 以后向 DP `tail` 求全局最优，再按行做字典序贪心重建，平局取字典序最小方案，结果确定可复现 |
| 可查原格或副本及源坐标 | `solution.json`/`provenance.json` 含 `originIds[成品平格]`（副本指向来源原 id）、`kinds`（0 原格/1 副本）、`copySite`、`originalToOutput`；CLI `query <solution> <x> <y>` 与 `origin <provenance> <原格id=yW+x>`；API `queryOutput/queryOriginal` |
| 新增套印点只能选保留格并绑定其原身份 | 工单中无 `source` 的点标记 `new:true`；`solver.js#selectNewOverprint` 只在 `originalToOutput` 的保留原格中按范围选择（离范围中心最近、行主序破平），记录 `originalId/source/finished/identity`；校验器确认绑定格在成品图中 kind=0 |
| 锁定成图列的套印点重排后仍须让绑定的原格落在该列 | 绑定点成品列 `q=x+P·#{k:s_k+P≤x}`；行状态枚举时即按 `locked` 精确过滤；校验器用 `originalToOutput[originalId]` 复核该原格确实落在锁定列 |
| 无解撤下交件 | 任一行无合格组合、或 DP 无贯通链、或新增点无法绑定，则 `feasible:false` 并给出分级原因；CLI 写 `WITHDRAWN.json`、不写海报、退出码 2。见 `deliver-withdrawn/` 演示与 `check-expand.js` 的 CLI 断言 |

## 2. 工单 JSON Schema（CLI 输入）

```jsonc
{
  "format": "periodic-expansion-workorder/1",
  "poster": "poster.png",          // 相对工单 JSON 目录；也可内嵌 "image":{width,height,data:[RGBA...]}
  "width": 64, "height": 32,
  "period": 8,                     // P：底纹水平周期（格）
  "sites": 2,                      // K：每行贯通插入处数（每处插 1 个 P 格副本）；默认 1
  "phaseConvention": "zero",       // "zero" => 右格0基列 mod P；"one" => (列号) mod P
  "phaseOffset": 0,
  "tolerance": 6,                  // 每通道容差；也可 [tR,tG,tB,tA]
  "phaseTargets": [[dr,dg,db,da] × P], // T[φ]：相位 φ 入边的预乘绝对色差目标
  "copyableDomains": [[[a,b], ...], ...], // 每行若干闭区间（原列号，0 基）
  "forbiddenStrokes": [{"points":[[x,y],...],"radius":1.4}],
  "forbiddenCells": [[x,y]],
  "shadingMask": [[0/1...]],       // 可选；缺省按周期相位中位色推断底纹
  "shadingTolerance": 12,
  "seal": {"x":44,"y":8,"w":10,"h":10}, // 可选，校验器据此复核章印像素
  "overprint": [
    {"id":"OP-1","source":[14,3],"locked":22},            // 锁定成图列
    {"id":"OP-2","source":[20,24],"range":[26,30]},       // 成图列范围
    {"id":"OP-5","new":true,"row":30,"range":[76,79]}     // 新增点：求解时选保留原格绑定
  ],
  "tieBreak": "lexicographic"
}
```

字段名同时接受常见别名（`P/周期`、`domains/可复制域`、`forbidden_strokes/禁复制笔迹`、
`phase_targets/相位目标差`、`tol/容差`、`overprintPoints/套印点` 等）。

## 3. 运行方式

```sh
# 1) 生成内置确定性工单与海报（task/poster.png + task/workorder.json）
node tools/make-task-instance.js

# 2) 求解并交件到 deliver/（无依赖，Node 22）
node tools/expand-poster.js solve task/workorder.json --out deliver
#    无解时：写 <out>/WITHDRAWN.json，退出码 2

# 3) 独立校验交件（可再加 --png deliver/poster-expanded.png；默认找 solution 同目录 PNG）
node tools/expand-poster.js verify task/workorder.json deliver/solution.json

# 4) 回查成品格 / 原格身份
node tools/expand-poster.js query  deliver/solution.json 11 3
node tools/expand-poster.js origin deliver/provenance.json 798   # 原格 id = y*W+x

# 5) 接缝叠图、无解演示、全部自测
node tools/make-overlay.js
node tools/make-withdrawn-demo.js
node tools/expand-poster.js solve task-infeasible/workorder.json --out deliver-withdrawn
node tools/check-expand.js          # 或 npm run check -- expand / npm run check
```

浏览器侧不需要 Canvas：PNG 编解码由 `expand/png.js` 用 `node:zlib` 完成。

## 4. 内置样例的求解结果（已核验）

工单：`task/workorder.json`，海报 64×32，P=8，K=2 → 成品 **80×32**，新增 64 处插入、
**128 条新接边**。背景为严格 8 列周期的暖色 rib 底纹（叠加 ±2 确定性纹理），
含 1 方红章（44..53 列 × 8..17 行）、4 个十字套印点、3 条禁复制笔迹。

- 全局最优目标值（128 接边 × 4 通道偏差绝对值总和）：**396**；DP 最优重解与交付一致。
- 字典序最优的各行来源首列（`deliver/solution.json#choices`）呈两条平滑的贯通走廊：
  - 走廊 0（左）：各行 `s0` 在 1..6 间以 ≤1 步行进（如 row3=`3`、row12=`3`、row24=`5`、row30=`4`）；
  - 走廊 1（右）：`s1` 在 30..35 间行进（如 row3=`33`、row12=`32`、row24=`31`、row27=`31`、row30=`31`）。
- 套印绑定（`deliver/verification.json` 全部 PASS）：

| 点 | 类型 | 绑定原格 | 原坐标 | 成图列/行 | 工单要求 |
|---|---|---|---|---|---|
| OP-1 | 绑定锁定 | orig#206 | (14,3) | **(22,3)** | locked 22 ✅ |
| OP-2 | 绑定范围 | orig#1556 | (20,24) | (28,24) | [26,30] ✅ |
| OP-3 | 绑定锁定 | orig#798 | (30,12) | **(38,12)** | locked 38 ✅ |
| OP-4 | 绑定范围 | orig#1786 | (58,27) | (74,27) | [72,76] ✅ |
| OP-5 | 新增 | orig#1981 | (61,30) | (77,30) | [76,79]，仅选保留原格 ✅ |

- `deliver/verification.json` 的 **15 项独立校验全部通过**：尺寸/重建/PNG 像素一致/
  来源映射一致/原格各一次且有序/副本保真与身份/源段硬约束/相邻行≤1/相位容差/
  目标值重算/接边数/套印绑定/章印像素保留/最优目标。
- 质量证据：`deliver/poster-expanded.png`（成品）、`deliver/expanded-preview.png`（6× 预览）、
  `deliver/seams-overlay.png`（4× 叠图：青色为副本段，绿/洋红为两条新接边，黄点为套印位置）。

## 5. 正确性保障

- **全局最优**：行状态代价可加、行间仅相邻行同序首列耦合（±1），后向 DP 枚举全部合法状态；
  平局字典序重建给出唯一确定交件。`tools/check-expand.js` 用**独立暴力 DFS oracle**
  （`verify.js#bruteForceOptimum`，自行重算候选/容差/套印）对拍 90 个随机小工单
  （K=1/2、不同 P/尺寸/域/笔迹/范围/锁定），可行例的目标值与可行性全部一致。
- **端到端**：CLI 在临时目录跑成功路径并校验产物；对不可达锁定列的工单断言退出码 2、
  写出 `WITHDRAWN.json` 且无海报。
- **不破坏既有工程**：`npm run check` 原有 10 个流程检查与新增 `expand` 全部通过；
  `npm run build` 成功（新增代码位于 `expand/` 与 `tools/`，不进入浏览器主包可达性约束）。

## 6. 若评测方提供自己的工单

将工单 JSON（海报 PNG 路径或内嵌 RGBA）放到任意目录，执行：

```sh
node /workspace/tools/expand-poster.js solve /path/to/workorder.json --out /path/to/out
```

求解器严格按本说明第 1、2 节的规则工作；若工单无解，按任务书要求撤下交件（`WITHDRAWN.json`）。
也可在进程内 `import {solveExpansion} from '/workspace/expand/solver.js'`，
或 `import {verifySolution} from '/workspace/expand/verify.js'` 复核任意交件。
