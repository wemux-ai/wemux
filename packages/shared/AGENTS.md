# packages/shared - 跨端共享层（L2）

> 职责边界、主要成员、对外接口与依赖方向。本文件是 L2 文档层级，变更时更新此头部，然后检查根 `AGENTS.md`。

## 定位

跨端（web / server / worker）共享的**类型、协议、数据结构与纯函数**。三端都理解的结构必须放这里，禁止各端复制类型再漂移。

## 职责边界

- **做**：共享类型（DTO/契约）、跨端纯函数（路径、状态机、差分规划、校验）、协议消息定义。
- **不做**：不引入浏览器 API 或 Node 特有副作用；不依赖 Drizzle / DB 客户端；不承载业务逻辑实现。

## 主要成员（src/）

| 成员 | 职责 |
|------|------|
| `types/` | 核心类型：`task-domain.ts`（Task/Workspace/Session/DistributedTask/Automation…）、`executor.ts` + `executor-messages.ts`（executor 双向协议）、`computer.ts`（Computer DTO/审批/宿主能力契约）、`computer-desktop.ts`（远程桌面协议与二进制媒体帧编解码）、`core.ts`、`desktop-sandbox.ts`、`preview.ts`、`remote-code.ts`、`mesh.ts` |
| `agent-type.ts` / `custom-agent.ts` | Runtime（OpenCode/Codex/ClaudeCode/Pi）与自定义 Agent 契约 |
| `bot.ts` / `bot-placement.ts` / `bot-attribution.ts` | 统一 BOT 只读契约（`botId = agents.id`）、`BotWorkItemKind`、`BotDto` 投影，以及 A1/A2/P3 共用的 `BotTarget`/策略 DTO/错误码与纯函数 `resolveBotPlacement`（默认 `cloud-headless`，兼容旧 `defaultExecutorId` 与 P2 电脑绑定；A2 所有执行入口共用）；A3 `BotPlacementSnapshot` 归属快照与 work-items/approvals/audit 投影 DTO |
| `workspace-paths.ts` | worker 本地路径 helper（node/users/workspaces 分层 + playground 自由工作区路径 + P2 `computers/<cid>/bots/<bid>` BOT 隔离根与路径包含校验） |
| `file-transfer.ts` | 跨节点双通道文件传输契约：LAN 候选地址、传输结果、路径/权限纯函数 |
| `computer-policy.ts` / `computer-coordinates.ts` / `computer-tool-args.ts` / `computer-window.ts` | P2 电脑工具共享安全策略/脱敏/参数校验、逻辑与归一化坐标/DPI 换算、精确窗口无障碍快照规范化/摘要/无文本差异；`types/computer-local-events.ts` 为本地蓝色光标浮层的最小化无文本/无图像动作事件契约（含可信本机 SSE 订阅边界） |
| `playground-workspace.ts` | 无项目自由工作区虚拟项目常量 / worktreeId 标识 / 判定（`__playground__`） |
| `thread-message*.ts` | 消息双写模型与 fingerprint 差分规划器 |
| `inbox.ts` | 统一收件箱数据模型 |
| `user-appearance-settings.ts` | 用户主题与桌面毛玻璃效果配置契约 |
| `scheduling-brain.ts` | 工作区调度大脑契约（意图类型 + 规则分类/目标选择纯函数，feature） |
| `task-workspace.ts` / `main-chat-session.ts` / `workspace-session*.ts` | 会话/执行续接逻辑 |
| `skill.ts` / `mcp.ts` / `model-profile.ts` | 能力配置契约 |
| `task-history.ts` / `timeline.ts` / `task-status-flow.ts` | 状态与历史纯函数 |
| `marketing-llms.ts` / `marketing-markdown.ts` / `marketing-head-links.ts` | AI Discovery：`/llms.txt`、`/llms-full.txt`、核心页 `.md` 与 `<head>` describedby/alternate 契约 |
| `docs-seo.ts` | 文档站 SEO 纯契约：`og:locale`、en/zh 实际翻译对的 hreflang 交替链接、可索引文档页面/站点地图条目（排除 `/docs` 重定向与旧链接） |
| `marketing-faq.ts` / `marketing-structured-data.ts` | 公开 FAQ 单一数据源与 JSON-LD（Organization / SoftwareApplication / FAQPage / CollectionPage 等） |
| `site-seo.ts` / `marketing-site-seo.ts` / `site-seo-config.ts` | sitemap、robots（含 AI crawler 分组与环境 host 判定）、站点 SEO 配置 |
| `turnstile-origin.ts` | Turnstile 来源策略：仅 http(s) 主机名可加载组件；仅打包桌面来源 `wemux-app://local` 跳过强制校验，其他非 http(s)/缺失 Origin 失败关闭 |
| `utils.ts` | 通用纯函数 |

## 对外接口

- 被 `apps/web`、`apps/server`、`apps/worker` 三端消费（`@shared/*` 别名）。
- 新增跨端字段：**先改 shared**，再同步 web/server/worker 消费方。

## 依赖方向

- 零外部副作用依赖（仅 zod 等类型校验轻依赖）。
- **不反向依赖**任何 app；web/worker 禁止 import shared 中的 DB/环境特定实现。

## 测试

- 纯函数必须可单测（`node:test` / `tsx --test`），见 `*.test.ts`。

[PROTOCOL]: 变更 shared 顶层结构或大契约时，更新本文件"主要成员"，然后检查根 AGENTS.md 与 Code Wiki（docs/wiki/06-types-and-shared.md）。
