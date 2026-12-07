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

运行 `npm run check` 可执行内置样例的 10 个主流程检查。

## 左右眼成对裁线交中稿（STEREO）

在原裁幅规则上实现双眼稿各选一条受工单配对约束的竖线、合成中稿并回查原坐标的流水线。
规则细节、工单 JSON 契约与运行方式见 [STEREO_TASK.md](./STEREO_TASK.md)。

```sh
npm run check -- stereo      # 200 例随机暴力预言机对拍 + CLI/回退检查
npm run stereo:demo          # 生成 examples/stereo-job 自造工单
node tools/stereo-job.js examples/stereo-job
```
