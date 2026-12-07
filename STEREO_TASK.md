# 左右眼 → 中稿：成对裁线工单（STEREO）

本目录在原“留形裁幅”项目的规则之上，实现任务《左右眼稿各裁一条原规则竖线并交中稿》的完整流水线。
核心代码为零依赖 ESM，直接复用项目原有的 `domain/energy.js` 能量/代价规则与保护图语义。

## 规则到实现的对应

1. **各裁一条原规则竖线**：每只眼选一条逐行删列路径 `s[y]`，相邻行满足 `|s[y+1]-s[y]|≤1`
   （与 `domain/seam.js` 的 `predecessors` 一致），路径格不得落在保留笔迹（保护掩码）上。
   线的“原代价”为原图 `energy()` 在各路径节点上的值之和：`Σ_y E[y,s[y]]`。
2. **工单逐行给不重叠原坐标配对**：`order.pairs` 每条为 `{y, left, right}`，
   表示第 `y` 行左眼原列 `left` 与右眼原列 `right` 的配对；同一只眼同一行内坐标不重复（加载时校验）。
   配对在数组中的次序即“配对次序”。
3. **成对同留同删**：第 `y` 行左删列 `a=sL[y]`、右删列 `b=sR[y]` 下，
   每对满足 `(a===left) === (b===right)`——要么两个配对像素同时被两条线删掉，要么同时保留。
4. **钉对** `pin:true`：必须保留（`a≠left` 且 `b≠right`），并保持有符号视差
   `left-right` 在裁切后不变。删列 `s` 使保留原坐标 `x` 的成品列为 `x-(x>s?1:0)`，
   视差不变等价于 `(a<left) === (b<right)`（两条线位于配对坐标同一侧）。
5. **中稿落格**：每对保留像素得到成品列 `qL,qR`，落格列 `cx=⌊(qL+qR)/2⌋`，行仍为 `y`；
   中稿格网尺寸取工单 `width/height`，缺省取旧件尺寸或 `max(眼宽)-1 × 眼高`。
6. **同格露出**：同一格的候选中，取**工单原坐标的左减右有符号视差** `left-right` 代数最大者；
   视差平手按配对次序（数组下标小者）。实现见 `chooseWinner/compareExposure`
   （`domain/stereo.js`）。来源报告同时记录 `disparity.original` 与 `disparity.finished`。
7. **颜色**：`domain/stereo-color.js` 对双眼配对原像素做 sRGB→线性化、按 alpha 预乘，
   取两眼光律均值，再反预乘并编码回 8 位 sRGB；无露出者的格为透明 `[0,0,0,0]`。
8. **指定露出优先的优化**：工单 `required`（或配对上的 `expose.cell`）要求指定配对必须在指定格
   成为露出者。在满足全部结构与指定约束的双线集合上，最小化双眼原代价和；
   同价取逐行序列 `[a0,b0,a1,b1,…]` 字典序最小（升序）。
   求解用联合分层 DP：状态 `(a,b)`、9 个连通前驱、逐状态做约束过滤，
   每个状态保留 `(最小代价, BigInt 打包的字典序前缀)` 标签，末行选最优并回溯。
9. **无解保留旧件**：DP 无可行状态链时返回 `status:'no-solution'`；CLI 把旧件
   （`middle-old.png`/`old.png`/`中稿-旧件.png`，或目录中已有的 `middle.png`）
   原样复制/保留为交付的 `middle.png`，并写 `job-result.json` 说明原因。

## 工单目录约定

把真实工单放进一个目录（例如 `/workspace/job`），文件名按以下候选自动识别：

| 角色 | 候选文件名 |
| --- | --- |
| 左眼稿 | `left.png`、`左眼稿.png`、`left-eye.png` 等 |
| 右眼稿 | `right.png`、`右眼稿.png`、`right-eye.png` 等 |
| 工单 | `order.json`、`工单.json`、`workorder.json` |
| 左眼保留笔迹 | `left-mask.png`、`left.mask.png`、`mask-left.png` |
| 右眼保留笔迹 | `right-mask.png`、`right.mask.png`、`mask-right.png` |
| 旧件 | `middle-old.png`、`old.png`、`中稿-旧件.png` |

保护图为 PNG：不透明像素或亮度 >128 的像素视为保留笔迹（白底白笔、透明底彩笔都可）。
PNG 读写由 `tools/png.js` 内置实现（仅用 Node 内置 `zlib`，支持 8 位 RGB/RGBA/灰度/调色板与全部反滤波）。

`order.json` 示例（所有坐标均为原图像素坐标，`y` 为行号）：

```json
{
  "format": "stereo-workorder/1",
  "width": 15,
  "height": 8,
  "pairs": [
    { "y": 0, "left": 8, "right": 8 },
    { "y": 1, "left": 3, "right": 5, "pin": true },
    { "y": 2, "left": 10, "right": 6 },
    { "y": 2, "left": 12, "right": 5, "expose": { "cell": [7, 2] } }
  ],
  "required": [
    { "pair": 3, "cell": [7, 2] }
  ]
}
```

- `pairs` 也支持分组写法 `{ "rows": [ { "y": 0, "pairs": [ … ] } ] }`；
  坐标键兼容 `left/l/xL/leftX`、`right/r/xR/rightX`；钉对键兼容 `pin/pinned/钉对/钉`。
- `required[].pair` 是 `pairs` 展平后的 0-based 配对次序；`cell` 为 `[列, 行]`。
- 配对自身的 `expose` 支持 `[cx,cy]` 或 `{ "cell": [cx,cy] }` 或 `{x,y}`。

## 运行

```sh
# 对真实工单目录出稿
node tools/stereo-job.js /path/to/job

# 常用选项
node tools/stereo-job.js /path/to/job --out /path/to/out --old /path/to/旧件.png
node tools/stereo-job.js /path/to/job --query 7,2     # 回查某成品格露出者的原坐标

# 不带参数时自动发现 job/task/工单/data/stereo-job/examples/stereo-job
node tools/stereo-job.js
```

产物（同时写中文别名）：

- `middle.png` / `中稿.png`：实收中稿（透明底 RGBA）。
- `middle.provenance.json` / `中稿-来源.json`：每格 `{cell, pairIndex, left:{original,finished,rgba},
  right:{…}, disparity, color}`，即“可查露出者的原坐标”的回查表；库内可用
  `queryMiddle(provenance, x, y)` 查询。
- `job-result.json` / `工单结果.json`：状态、格网、露出格数、选定的 `pathLeft/pathRight`、
  `lexSequence`、双眼分项与总和代价、输入路径。

## 库 API（供其他脚本/测试复用）

```js
import { solveMiddleJob, queryMiddle } from './domain/stereo.js';
const result = solveMiddleJob({ left, right, maskLeft, maskRight, order });
// result.status === 'ok' → result.middle（{width,height,data}）、result.provenance、result.decision
// result.status === 'no-solution' → result.reason（调用方保留旧件）
```

## 验证

```sh
npm run check -- stereo   # 或 node tools/stereo-check.js；npm run check 会跑全部 11 组流程
```

`tools/stereo-check.js` 含：颜色已知向量、PNG 编解码与 filter 1/4 反滤波、
露出排序/落格/钉对定点用例、**200 个随机小实例与独立暴力枚举预言机逐线对拍**
（预言机自行枚举全部合法连通线对、独立实现同留同删/钉对/指定露出过滤与代价-字典序择优）、
指定露出改线与无解判定、CLI 成功端到端与“无解原样保留旧件字节”、约束变体对拍。

## 内置可复算示例（工作区未附带真实工单数据时的自造实例）

任务快照只包含应用源码，没有随附左右眼稿/工单/旧件数据，因此用
`tools/stereo-demo.js` 按项目自身的 raster/backdrop/mask/brush 规则生成了两个确定性工单，
并已实际出稿、逐像素核对：

- `examples/stereo-job/`：16×8 双眼稿 + 各眼保护笔迹 + 11 对（含钉对、同行多配对、
  高视差竞争与 4 条指定露出）+ 旧件。最优双线
  左 `[0,0,0,0,0,0,0,0]`、右 `[0,0,0,0,1,0,0,1]`，原代价和 `7.2888`，露出 10 格；
  其中 `(7,2)` 由高视差配对 #4（左眼原坐标 `(12,2)`、右眼 `(5,2)`）露出，压过配对 #2。
- `examples/stereo-constrained/`：同一眼稿，仅增加 `required: 配对#0 必须露出于 (8,0)`，
  该格自然最优落在 `(7,0)`；求解器把双线改道为
  左 `[10,9,8,9,10,10,9,8]`、右 `[15,15,15,15,15,15,15,15]`，代价和 `65.557`，
  且经暴力预言机对拍确认仍是满足全部约束的代价最小、字典序最优解。
- 另有无解分支由检查在临时目录中构造（不可达指定格），验证 CLI 退出码为 0 且
  `middle.png` 与旧件字节完全一致。

重新生成并出稿：

```sh
npm run stereo:demo                       # 生成 examples/stereo-job
node tools/stereo-job.js examples/stereo-job
node tools/stereo-demo.js examples/stereo-constrained constrained
node tools/stereo-job.js examples/stereo-constrained
```
