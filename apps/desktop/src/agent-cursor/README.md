# Agent 蓝色光标 overlay（macOS）

独立实现的 Wemux Agent 桌面光标层：每个活动屏幕一个**透明、鼠标穿透、不抢焦点**的 overlay 窗口，在实际操作位置画蓝色箭头和点击波纹，区分移动 / 点击 / 静止，并在停止或失联时立即收起。只参考了 `openbot-hub/openbot@8f0f199` 的架构原理（每屏一个 overlay、`showInactive`、主进程集中放置、按窗口截图映射、停止即隐藏），**代码、SVG 箭头和 CSS 均为本仓独立编写，没有复制其源码、资源或依赖**。

本分支只交付 **overlay 模块 + `apps/desktop/src/main.mjs` 最小接线 + 可离线验证的演示**。worker 侧事件（实时、授权的本地事件流）由另一条线实现，本分支**没有改 worker**，也没有在工作区主动打开真实窗口。

## 文件

| 路径 | 职责 |
|---|---|
| `protocol.mjs` | v1 事件门禁：只接受 `origin: "native-action"` + `authoritative: true` 的 bot 事件；拒绝 demo / synthetic / human / 过期重放，并剥离未知字段 |
| `geometry.mjs` | 纯坐标数学：窗口截图像素 → 全局逻辑点（DIP）→ 屏幕内坐标；处理 2× Retina、小数缩放、截图缩放、负坐标、多屏、屏幕移动/移除 |
| `state.mjs` | 纯内存状态机：窗口快照 TTL/版本、移动/点击/静止相位、点击波纹生命周期（520ms）、心跳与失联、停止/断开、屏幕布局变化；输出按屏的已清洗帧 |
| `controller.mjs` | 主进程控制器：每屏创建/销毁窗口，跟随 `screen` 的 `display-added` / `display-removed` / `display-metrics-changed`，发送帧，停止即隐藏，`dispose()` 全量清理；仅 `darwin` 生效，其它平台是空实现 |
| `window.mjs` | overlay 窗口参数与创建：`transparent`、`frame:false`、`show:false`、`focusable:false`、`setIgnoreMouseEvents(true)`、`showInactive()`、不入 Dock；锁定 webPreferences 并加固专用 session |
| `preload.cjs` | 只读桥：`window.wemuxCursor.onFrame(cb)`；没有 `send`/`invoke` 或 Node 原语 |
| `renderer/index.html`、`cursor-renderer.css`、`cursor-renderer.js`、`cursor-motion.js` | 沙箱渲染层：独立自绘蓝色箭头 + “Wemux” 标签、移动光晕、点击波纹、按压态；无网络、无存储、无输入 API |
| `demo/demo.html`、`demo-player.js`、`demo.css`、`demo-frames.js`、`offline-demo.mjs` | 离线演示：脚本把 `demo:true` 模拟事件直接喂给真实状态机，生成演示帧并回放；与生产门禁和 worker 完全隔离 |
| `main-wiring.test.mjs`、`*.test.mjs` | 离线单测（fake Electron），验证坐标、门禁、状态、窗口参数、屏幕变化与停止/失联收起 |

## 已核实的现有事件

- `packages/shared/src/types/computer.ts:281`：`ComputerActionEvent` 已有 `cursor` / `click` / `state` / `control_lost` 等类型；`apps/worker/src/host/computer/controller.ts` 在 `driver.move()` / `driver.click()` **真实返回之后**才生成带 `x, y, coordinateSpace:'logical'` 的事件。
- `apps/server/src/services/computer-event-service.ts` 把这些事件扇出给 `/api/computers/:id/events/ws`，`apps/web/src/components/computers/use-computer-events.ts` 只在 Web 控制台内画 overlay（`computer-action-overlay.tsx`）。
- 因此现有坐标是**动作结束后的逻辑全局坐标**，并且只到服务器 WebSocket；本地 worker 目前**没有**向桌面主进程推送的实时事件通道。worker 线接实时事件时，优先按下面 v1 契约发出“窗口截图坐标 → 实际落点”的权威事件；如果只给逻辑坐标，也支持 `desktop-logical` 点。

## 事件契约 v1（worker 授权桥 → `agentCursorOverlay.attachSource`）

所有事件是普通 JSON，带 `v:1`、`kind`、`sessionId`（worker 每次 overlay 会话一个不透明 ID）、严格递增的 `seq`、`emittedAt`（epoch ms，门禁拒绝超过 2s 的旧事件或来自未来的事件）。`cursor` / `click` 还必须有 `origin:"native-action"`、`authoritative:true`、`actor:{actorType:"bot", id, name?}`。

### 1. 窗口截图坐标（推荐，主路径）

```json
{
  "v": 1,
  "kind": "click",
  "origin": "native-action",
  "authoritative": true,
  "sessionId": "run-7f3a",
  "seq": 12,
  "emittedAt": 1800000000123,
  "actor": { "actorType": "bot", "id": "bot-1", "name": "Wemux" },
  "point": {
    "space": "window-screenshot",
    "windowId": "cg-4821",
    "windowRevision": "rev-5",
    "x": 690,
    "y": 450,
    "screenshotWidth": 920,
    "screenshotHeight": 600,
    "window": {
      "bounds": { "x": -740, "y": -60, "width": 460, "height": 300 },
      "observedAt": 1800000000100
    }
  },
  "click": { "button": "left", "count": 1 }
}
```

- `point.x/y` 是模型所看**那张窗口截图**里的像素坐标；`screenshotWidth/Height` 是那张截图的真实像素尺寸（已缩小也可，比例照样成立）。
- `window.bounds` 是**当前窗口列表实时查到**的逻辑点（DIP）全局边界；`observedAt` 是这次窗口查询的时间戳。
- `windowRevision` 标识同一窗口的几何版本；窗口移动/缩放/重建后必须换新 revision。`window` 快照可以内联在 `cursor` / `click` 里（如上），也可以先发独立的 `kind:"window"` 事件：

```json
{ "v":1, "kind":"window", "origin":"native-action", "authoritative":true, "sessionId":"run-7f3a", "seq":11, "emittedAt":1800000000080,
  "windowId":"cg-4821", "present":true, "bounds":{"x":-740,"y":-60,"width":460,"height":300}, "revision":"rev-5", "observedAt":1800000000080 }
```

- 窗口关闭时发 `{... "kind":"window","windowId":"cg-4821","present":false}`。
- **不画规则**：没有实时窗口记录、revision 不一致、`observedAt` 超过 `windowTtlMs`（默认 1500ms）未刷新、窗口已移除/几何变化、动作点落在屏幕间隙之外，一律不画；已画的同一窗口光标/波纹立即清除。映射公式：

  `全局 x = window.x + point.x × window.width ÷ screenshotWidth`（y 同理，用窗口高度 ÷ 截图高度）

  `屏内 x = 全局 x − display.bounds.x`（y 同理）

  用比例而不是写死 2×，所以 Retina 2×、1.5×、缩小截图都正确；全局/窗口/显示器允许负坐标。

### 2. 逻辑全局坐标（兼容现有 worker 事件）

```json
{ "v":1,"kind":"cursor","origin":"native-action","authoritative":true,"sessionId":"run-7f3a","seq":9,"emittedAt":1800000000050,
  "actor":{"actorType":"bot","id":"bot-1"},
  "point":{"space":"desktop-logical","x":-625,"y":15,"displayId":"2"} }
```

`desktop-logical` 点已经是 DIP；`displayId` 必须等于 Electron `screen` 的显示器 id 字符串（不匹配视为未知屏幕，不画）；省略则按几何包含关系选屏，落在屏幕间隙不画。注意这与现有 worker 布局的合成 `displayId`（如 `"main"`）不同，桥接层需转换为本机真实屏幕 id 或省略。

### 3. 生命周期

| `kind` | 语义 |
|---|---|
| `cursor` | 真实移动完成；显示/移动光标，160ms 内为 `moving`（带轻微光晕），之后 `resting` |
| `click` | 真实点击完成；光标立即落在该点（`snap:true`），`clicking` 按压 140ms + 520ms 蓝色波纹 |
| `idle` | 单次动作结束（光标保持 `resting`，不隐藏） |
| `heartbeat` | 仅续期在线；光标可见期间建议每 ≤1s 一次；超过 `livenessTimeoutMs`（3000ms）无任何事件 → 立即收起，不锁死会话 |
| `stop` | 停止/紧急停止：清空光标、波纹、窗口记录并立即隐藏；同一 `sessionId` 之后的 `cursor/click` 被忽略，需新 `sessionId` |
| `disconnect` | 事件源断开：立即收起并锁定到重新 `attachSource` / `resetConnection` |

所有 `stop`/`disconnect`/窗口过期/非法事件都会立即隐藏对应 overlay 窗口。`emittedAt` 超过 2s 的旧事件被静默丢弃（防止重连回放把旧光标画出来）；门禁不会对快照重放做任何绘制。

## 接入接口（给 worker 事件桥那条线）

`main.mjs` 已在 `app.whenReady()` 里创建控制器并 `start()`，但**没有**调用 `attachSource`，所以现在是完全惰性的（不建窗、无定时器）。授权本地桥接上后：

```js
// apps/desktop/src/main.mjs 中已存在模块级变量 agentCursorOverlay
const detach = agentCursorOverlay.attachSource({
  subscribe(listener) {
    // 只在这里接入本机 worker 回环的授权事件通道（与 computer-host.mjs 同源的本地端口解析/write-auth 即可）
    const stop = yourAuthorizedLocalBridge.onEvent((raw) => listener(raw))
    return stop // 必须是同步返回的取消订阅函数
  },
})
// 断开时：
// agentCursorOverlay.detachSource('source-lost') 或调用返回的 detach()
// 紧急停止可额外调用 agentCursorOverlay.stop('emergency-stop')
```

- `subscribe(listener)` 必须同步返回 unsubscribe 函数；事件回调抛错/订阅抛错/订阅返回非函数都会失败收起。
- **只有真实执行完成的事件才能发**：不要转发 fake driver、测试注入、回放快照、预测动作；v1 门禁要求 `origin:"native-action"` 且 `authoritative:true`，`origin:"demo"` / `synthetic` / `authoritative:false` / 人操作事件都会被拒绝并按失败收起。
- `window.bounds` / `observedAt` 必须来自动作前的实时窗口查询（类似现有 `list_windows` / `get_window_state`）；如果 worker 线拿不到窗口边界，先用 `desktop-logical`（配合实时 `displayId` 或省略）过渡。
- 断开信号要同时发 `kind:"disconnect"` 并让本地桥调 `detachSource`；应用退出时 `main.mjs` 在 `before-quit`/`finalizeQuit` 调 `dispose()`。

## 安全边界

- 每屏一个 `BrowserWindow`：`transparent:true`、`frame:false`、`hasShadow:false`、`focusable:false`、`skipTaskbar:true`、`show:false`，只通过 `showInactive()` 显示；`setIgnoreMouseEvents(true)` 鼠标穿透；`setAlwaysOnTop(true,'screen-saver')` + `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true, skipTransformProcessType:true})`，不激活应用、不抢焦点。
- `webPreferences`：`sandbox:true`、`contextIsolation:true`、`nodeIntegration:false`、`nodeIntegrationInWorker:false`、`webSecurity:true`、`webviewTag:false`、`devTools:false`。独立非持久 session `wemux-agent-cursor`（`AGENT_CURSOR_PARTITION`，无 `persist:` 前缀），拒绝所有权限/设备请求并拦截 http(s)/ws(s) 请求；CSP `default-src 'none'; script-src 'self'; connect-src 'none'`。
- preload 只暴露 `onFrame(callback)`，没有 `send/invoke`；渲染器不访问 Node、网络、存储（无 `localStorage/sessionStorage/indexedDB/cookie`）、`fetch` 或 WebSocket；停止时清空 DOM 节点。
- overlay 模块**不调用**真实鼠标/键盘 API（无 `sendInputEvent`、CGEvent、osascript、robotjs），不拦截点击；自身不申请屏幕录制或辅助功能权限，直接复用 worker/主进程已授权的事件。帧数据只含屏内 DIP 光标/波纹/标签/相位/序号，不含原始事件、截图、token 或账号信息。
- 非 `darwin` 平台返回 `supported:false` 空实现，不创建窗口（Windows/Linux 未在本次范围，避免未验证的透明窗行为）。
- `apps/desktop/electron-builder.config.cjs` 的 `files` 白名单已加入 `src/agent-cursor/**`，否则打包版会缺少模块/页面资源；移动文件或新增运行时资源时需同步更新该白名单。

## 本地验证（轻量，离线）

```bash
node --test apps/desktop/src/agent-cursor/*.test.mjs
node apps/desktop/src/agent-cursor/demo/offline-demo.mjs   # 重新生成 demo/demo-frames.js 并打印映射表
# 可选：在无界面 Chrome 里截离线演示（不会打开屏幕窗口）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --user-data-dir=/tmp/wemux-agent-cursor-demo-profile --window-size=1500,1120 \
  --screenshot=/tmp/agent-cursor-demo.png \
  "file://$PWD/apps/desktop/src/agent-cursor/demo/demo.html?t=620&freeze=1"
```

离线演示直接打开 `apps/desktop/src/agent-cursor/demo/demo.html` 即可（所有资源本地，无网络）；顶部明确标注“离线演示 · 仅模拟，不代表真实设备操作”，每帧 `demo:true`。`?t=毫秒&freeze=1` 可冻结在指定时刻用于截图验收。

## 尚未接通 / 已知边界

- **未接 worker 实时事件桥**：本分支不碰 `apps/worker`，也不在 `main.mjs` 里创建事件源；所以当前合并后桌面不会出现真实 agent 光标，直到另一条线按上述契约调用 `attachSource` 并完成串行接线。
- **未在用户当前屏幕打开真实 Electron 窗口做肉眼实测**（按任务约束）：窗口参数、每屏生命周期、点击/停止/屏幕变化由 fake Electron 单测覆盖；渲染器 CSS/JS 由无界面 Chrome 离线演示截图验证。真实 `BrowserWindow` 在多显示器全屏/Stage Manager 下的最终观感留待串行集成验收。
- 灵动岛（Dynamic Island）是另一条独立模块，本分支不涉及；最终接线按项目经理安排串行进行。
