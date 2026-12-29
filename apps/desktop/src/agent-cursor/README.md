# Agent 蓝色光标 overlay（macOS）

独立实现的 Wemux Agent 桌面光标层：每个活动屏幕一个**透明、鼠标穿透、不抢焦点**的 overlay 窗口，在实际操作位置画蓝色箭头和点击波纹，区分移动 / 点击 / 静止，并在停止或失联时立即收起。只参考了 `openbot-hub/openbot@8f0f199` 的架构原理（每屏一个 overlay、`showInactive`、主进程集中放置、按窗口截图映射、停止即隐藏），**代码、SVG 箭头和 CSS 均为本仓独立编写，没有复制其源码、资源或依赖**。

当前已接入**本机 worker 的只读回环 SSE**（窗口线 `2eb210d`，叠在 `4873220` 上）：桌面主进程只在可信 worker 探测拿到端口后，以 worker 信任的本地订阅请求形状连接 `GET /api/host/action-events`，仅接受 `ready {v:1,seq}` 起、带 `origin:"native-action"` + `authoritative:true` 的 `computer.action` 事件；鉴权失败、失联、停止、撤权、人接管、窗口或事件过期、协议错误都会立即隐藏，且鉴权失败绝不降级或自动重试。**本分支没有改 worker**，也没有在用户当前屏幕打开真实 Electron 窗口。

## 文件

| 路径 | 职责 |
|---|---|
| `protocol.mjs` | v1 事件门禁：只接受 `origin:"native-action"` + `authoritative:true` 的 bot 事件；拒绝 demo / synthetic / human / 过期，并剥离未知字段 |
| `worker-event-source.mjs` | 本机 worker SSE 传输边界：只拼 `http://127.0.0.1:<整数端口>/api/host/action-events`；只发 `GET` + `Accept: text/event-stream`（Node fetch 自动带匹配端口的 loopback `Host` 与 `Sec-Fetch-Mode: cors`，无 Origin/Referer/Cookie/授权头）；把 401/403/405/406 识别为 `auth-rejected`；拒绝重定向、其它非 200、非 `text/event-stream`、URL 漂移；增量 SSE 解析；要求 `ready {v:1,seq}` 先行；严格 seq 递增（重复/乱序丢弃，跳号失败收起）；白名单清洗事件（不转发文本/字符数/窗口目标/标题/请求与工作区 ID 等） |
| `worker-bridge.mjs` | 连接生命周期：`setPort(port|null)` 管理连接/断开/重连（退避、unref 定时器）；ready 后调用 `overlay.attachSource`；流断开/协议错误立即 `detachSource` 隐藏并安排重连；**鉴权失败 (`auth-rejected`) 立即隐藏且不自动重试、不降级请求形状**，保持空闲直到下一次可信 worker 探测再次调用 `setPort` 或端口变化；端口切换/离线/dispose 清理旧连接；从不伪造 authority |
| `geometry.mjs` | 纯坐标数学：窗口截图像素 → 全局逻辑点（DIP）→ 屏幕内坐标；处理 2× Retina、小数缩放、截图缩放、负坐标、多屏、屏幕移动/移除 |
| `state.mjs` | 纯内存状态机：窗口快照 TTL/版本、移动/点击/静止相位、点击波纹（520ms）、心跳与失联、停止/断开、屏幕布局变化；输出按屏的已清洗帧 |
| `controller.mjs` | 主进程控制器：每屏创建/销毁窗口，跟随 `screen` 的 `display-added` / `display-removed` / `display-metrics-changed`，发送帧，停止即隐藏，`dispose()` 全量清理；仅 `darwin` 生效，其它平台是空实现 |
| `window.mjs` | overlay 窗口参数与创建：`transparent`、`frame:false`、`show:false`、`focusable:false`、`setIgnoreMouseEvents(true)`、`showInactive()`、不入 Dock；锁定 webPreferences 并加固专用 session |
| `preload.cjs` | 只读桥：`window.wemuxCursor.onFrame(cb)`；没有 `send`/`invoke` 或 Node 原语 |
| `renderer/index.html`、`cursor-renderer.css`、`cursor-renderer.js`、`cursor-motion.js` | 沙箱渲染层：独立自绘蓝色箭头 + “Wemux” 标签、移动光晕、点击波纹、按压态；无网络、无存储、无输入 API |
| `demo/demo.html`、`demo-player.js`、`demo.css`、`demo-frames.js`、`offline-demo.mjs` | 离线演示：脚本把 `demo:true` 模拟事件直接喂给真实状态机，生成演示帧并回放；与生产门禁和 worker 完全隔离 |
| `fixtures/fake-worker-sse.mjs` | 测试夹具：独立子进程里的假 worker SSE 服务（临时环回端口、只读 GET、stdin 控制发布/断开），不触碰真实 worker |
| `test-harness.mjs` | 测试夹具：假 Electron 窗口/屏幕 + 真实 overlay 控制器 + 回环 SSE 测试服务器 + 等待助手 |
| `*.test.mjs` | 离线单测与隔离子进程联调：门禁、坐标、状态、窗口/屏幕、SSE 解析、桥接、main 接线与打包白名单 |

## 真实事件契约（窗口线 `2eb210d`，叠在 `4873220` 上）

传输：worker 本地 API `GET http://127.0.0.1:<workerPort>/api/host/action-events`（仅回环）。**订阅端鉴权（worker 强制，SSE 头之前）**：回环 socket、单一 loopback `Host` 且端口与监听端口一致、`Accept` 含 `text/event-stream`、无 `Origin`/`Referer`、无 `Sec-Fetch-Site`/`Dest`/`User`，`Sec-Fetch-Mode` 仅允许缺失或 `cors`（Node fetch 默认发送）。非 `GET` 返回 405，非 SSE `Accept` 返回 406，Host/Origin/浏览器元数据不合法返回 403；失败响应不发任何 SSE 头或 CORS 允许头；成功响应带 `X-Content-Type-Options: nosniff`、无 `Access-Control-Allow-Origin`。桌面桥接只发 Node fetch 的最小请求形状（字面量 `127.0.0.1` URL + `Accept: text/event-stream`），没有可降级的备用路径。

连接成功后先发：

```text
event: ready
data: {"v":1,"seq":<当前值>}
```

`ready` 不重放历史点击；之后每条真实动作发 `event: computer.action` + 一行 `ComputerLocalActionEvent` v1 JSON。`2eb210d` 的 hub 运行时白名单已进一步最小化事件，真实字段（`packages/shared/src/types/computer-local-events.ts`）：

- 必需：`v:1`、`kind`（`cursor` \| `click` \| `idle` \| `stop`）、`origin`（真实 sidecar 为 `native-action`，fake/dev 为 `synthetic`）、`authoritative`（真实 `true`，fake/dev `false`）、`sessionId`（每次工具请求一个不透明 ID）、`seq`（worker 进程内从 1 严格递增）、`emittedAt`（epoch ms）。
- 指针：`cursor` / `click` 带 `point: { space:"desktop-logical", x, y, displayId? }`。`x/y` 已是 macOS 全局逻辑点（DIP，主屏左上原点、y 向下，与 CGWindow/AX/NSScreen 同基准）；`displayId` 是 CGDirectDisplayID 字符串（macOS 上即 Electron `screen` 的 display id）。**桥接层不缩放、不再乘 devicePixelRatio / scaleFactor**；overlay 只做 `屏内 = 全局 − 显示器 bounds 原点`。
- 点击：`click: { button:"left"|"right"|"middle", count }`。
- 生命周期：`idle` 表示单次动作结束（光标保持静止，不隐藏）；`stop` 带 `stopReason`（`takeover` / `lease_expired` / `lease_replaced` / `released` / `approval_revoked` / `approval_rejected` / `emergency_stop` / `local_stop` / `unpaired` 等）→ 立即清空并隐藏，该 `sessionId` 作废；下一次授权动作使用新的 `sessionId`。
- `2eb210d` 后事件只可能带 `actor:{actorType:"bot", id, name?}`、`point`、`click`、`windowPoint`、`target:{windowId,bounds,displayId?}`、`input:'press'|'set_text'`、`outcome`、`stopReason`、`demo?`；hub 已丢弃 `computerId`、工作区/会话/请求/动作 ID、`displayId` 别名、`coordinateSpace`、`at`、`chars`、自由文本 `input`、文本/值/标题/图像/剪贴板字段。**桥接白名单仍再收窄一层**，只保留绘制所需字段（`v/kind/origin/authoritative/demo?/sessionId/seq/emittedAt/actor/point/click`）；`target`、`windowPoint`、`input`、`outcome`、`stopReason` 及任何文字/窗口标题字段一律不进入 overlay、帧或渲染器。

### 权威与失败关闭

- 真实 sidecar：`origin:"native-action"`、`authoritative:true`、无 `demo` → 通过生产门禁。
- fake/dev：`origin:"synthetic"`、`authoritative:false`、`demo:true` → 桥接**原样保留**这些标记，生产门禁拒绝并立即收起（不清空连接；下一条新 `sessionId` 的真实事件可恢复绘制）。
- 人机操作（`actorType:"human"` 等）或缺失/错误 actor 的指针事件被门禁拒绝并按失败收起。
- 旧版 `version:1`、无 authority 标记的事件不再接受（避免把 fake driver 事件当真实动作）。

### 传输与安全边界（桌面侧）

- **来源**：只接受主进程可信 worker 探测（`probeWorkerStatus` / `workerTrayStatus.port`）给出的整数端口；URL 固定为字面量 `127.0.0.1`，不接受任意 host/URL/renderer 输入；主进程不向渲染器暴露任何光标控制 IPC。
- **可信订阅形状**：主进程用 Node fetch 发 `GET` + `Accept: text/event-stream`；Node 自动生成 `Host: 127.0.0.1:<port>` 与 `Sec-Fetch-Mode: cors`，不发送 `Origin`/`Referer`/`Sec-Fetch-Site`/`Dest`/`User`/Cookie/Authorization。测试夹具与隔离子进程假 worker 均镜像 worker 的同一套鉴权，任何浏览器式请求形状都会被 403/405/406 拒绝。
- **鉴权失败不降级**：401/403/405/406 归类为 `auth-rejected`：立即隐藏、保持未连接、**不自动重试、不改变请求形状、不切换路径/协议/来源**；由下一次可信 `probeWorkerStatus` 再次 `setPort` 或端口变化时才重新尝试。测试覆盖 403 与 406，以及 worker 恢复允许后同一可信请求重新接通绘制。
- **拒绝重定向/漂移**：`fetch` 使用 `redirect:'manual'`；任何 3xx、`redirected:true`、`opaqueredirect`、其它非 200、`content-type` 非 `text/event-stream`、`response.url` 漂移均失败收起，绝不跟随。
- **流校验**：必须 `ready {v:1,seq}` 先行；随后 `computer.action` 的 `seq` 必须逐条 +1；`seq <= 已接收` 的重复/乱序帧直接丢弃且不重画；跳号视为协议缺口，立即隐藏并断开重连（重连只看新的 `ready` 基线，不补播）。
- **失联/过期**：流关闭、网络错误、响应中断、解析/格式错误 → 立即 `detachSource` 隐藏；重连期间保持隐藏；事件超过 2s `emittedAt` 门禁拒绝不画；窗口快照超过 1.5s TTL 清除；3s 无任何新事件由状态机 liveness 自动收起静止光标（SSE 15s keep-alive 注释只做传输保活，不当作动作事件）。
- **网页来源**：worker 的 `/api/host/action-events` 现在主动校验 `Host`/`Origin`/`Referer`/浏览器 fetch 元数据与 `Accept`，并拒绝写方法（405）；成功响应也不带 CORS 允许头，浏览器页面、DNS rebinding 页面和跨源请求都会被拒绝。桌面端只在 Electron 主进程用 Node fetch 访问字面量环回 IP。
- **已知残余缺口（worker 线后续可加固）**：当前信任边界是“回环 socket + 严格请求头形状”，仍没有每连接随机令牌或 Unix socket 对端身份；同机恶意进程若精确模拟 Node fetch 请求头仍可订阅（读到的事件已无文本/图像/ID）。建议后续由 worker 线按会话签发一次性订阅令牌或改用 Unix socket；本分支不改 worker。

## 接入方式（`main.mjs`）

- `app.whenReady()` 创建 overlay 控制器并 `start()`，随后创建 `createWorkerAgentCursorBridge({ overlay })` 并尝试用当前 `workerTrayStatus` 端口连接。
- `probeWorkerStatus()` 每次更新 worker 状态后调用 `agentCursorWorkerBridge?.setPort(running ? port : null)`；worker 离线/换端口时旧连接中止、overlay 立即隐藏。
- 桥接自身处理重连退避（默认 1s 起、上限 5s，`unref` 定时器）与 `ready` 后的 `attachSource`；`finalizeQuit()` 与 `before-quit` 早退分支先 `dispose()` 桥接再 `dispose()` overlay。

`main.mjs` 位于与灵动岛/停靠线共享的热点文件；本分支把**模块实现与 `main.mjs` 接线分成独立提交**，便于项目经理按顺序合入或重放接线补丁。

## 本地验证（轻量，离线，不打开屏幕窗口）

```bash
node --test apps/desktop/src/agent-cursor/*.test.mjs
node apps/desktop/src/agent-cursor/demo/offline-demo.mjs   # 重新生成 demo/demo-frames.js 并打印映射表
# 可选：在无界面 Chrome 里截离线演示（不会打开屏幕窗口）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --user-data-dir=/tmp/wemux-agent-cursor-demo-profile --window-size=1500,1120 \
  --screenshot=/tmp/agent-cursor-demo.png \
  "file://$PWD/apps/desktop/src/agent-cursor/demo/demo.html?t=620&freeze=1"
```

隔离联调测试覆盖：真实 loopback HTTP SSE（临时端口、`ready` 基线、不重放，并镜像 worker 的 Host/Accept/Origin/Referer/fetch 元数据鉴权）、隔离子进程假 worker（同样强制鉴权）、真实 overlay 控制器 + 假 Electron 多屏（负坐标左副屏 + 主屏，均 2× Retina，不做二次缩放）、文本/窗口目标剥离、重复/乱序 seq 丢弃、跳号失败关闭、synthetic/demo 拒绝并隐藏、`takeover` / `approval_revoked` / `released` 立即隐藏与同会话拦截、旧事件过期不画、流中断/worker 进程退出立即隐藏、重连后不重放旧点击、端口切换/离线清理、302 重定向拒绝且目标从未被请求、非 SSE / legacy `ready` 拒绝、403/406 鉴权失败隐藏且不降级/不自动重试、恢复后重新接通、静默流 liveness 收起。

## 尚未完成 / 已知边界

- **需要与窗口线 `2eb210d`（含 `4873220`，`feat/agent-computer-use-mac`）一起合入/接线**：本分支按该提交的最小化 wire v1 字段、`ready {v:1,seq}` 与可信订阅鉴权对齐；若窗口线后续改契约需同步。
- **未在用户当前屏幕打开真实 Electron 窗口做肉眼实测**：窗口参数、每屏生命周期、点击/停止/屏幕变化由 fake Electron 单测覆盖；桥接与真实 TCP/HTTP SSE 由真实 loopback 测试服务器及独立子进程夹具覆盖；真实 `BrowserWindow` 在多显示器全屏/Stage Manager 下的最终观感留待串行集成验收。
- **未对真实 Mac 侧车/真实窗口/真实权限做动作**：不触碰 Mac 试用进程、不请求辅助功能/屏幕录制权限、不移动真实鼠标；全部测试使用假 Electron 窗口和假 worker 夹具。
- 灵动岛（Dynamic Island）与左侧停靠是另一条独立模块（`main.mjs` 接线并行进行中），本分支不涉及。
