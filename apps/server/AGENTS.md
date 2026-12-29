# apps/server - 控制面（L2）

> 职责边界、主要成员、对外接口与依赖方向。本文件是 L2 文档层级，变更时更新此头部，然后检查根 `AGENTS.md`。

## 定位

Hono 控制面：HTTP / WebSocket / SSE、鉴权、调度、状态聚合、聊天编排、计费、外部集成、收件箱与自动化。

## 职责边界

- **做**：编排与调度、状态聚合、产物登记、GitHub 资源同步、任务/工作区控制面、worker 请求派发。
- **不做**：不执行代码任务；不保存任务 patch / 测试文件；不做 worker 本地仓库执行。
- 路由层只做协议与校验；业务逻辑下沉 services / control-plane / repositories / integrations。

## 主要成员（src/）

| 成员 | 职责 |
|------|------|
| `routes/` | HTTP / WS 路由：项目/任务/工作区/会话/团队/设置/收件箱/自动化/计费/admin、executor runtime-environments 探测与升级任务（权限/白名单/防重）等 |
| `services/` | 业务服务：聊天编排、调度、收件箱（inbox-*）、自动化（automation-*）、GitHub、Agent 事件和运行时能力等 |
| `services/managed-cloud-lifecycle.ts` | 公开仓托管云启停协调：同一用户 ensure/start 并发合并、重连保持运行中容器、删除失败不得标记已回收 |
| `services/file-transfer-service.ts` | 跨节点双通道文件传输编排：LAN Direct P2P 优先，对象存储预签名直传/直下兜底；文件字节不进 Server 内存 |
| `control-plane/` | 执行器控制面：`executor-ws-service`（连接）、`executor-registry`、`executor-cleanup`（删除引用清理）、`scheduler`（调度）、`task-dispatch`（暂停接单节点保留队列不派发）、`task-intake-ack`（暂停接单拒绝只退回队列、不把任务标失败）、`task-chat-service`、`governance-service` |
| `services/computer-*.ts` + `storage/postgres/computer-store*.ts` + `storage/postgres/computer-approval-store.ts` | Computer 注册表/审批闭环（P1.1）与远程桌面/租约（P1.2）；P2 新增 BOT 绑定（`computer-binding-service`）、电脑工具编排与审批/事件（`computer-tool-service`、`computer-approval-service`、`computer-event-service`）、`executor.computer.*` 与 owner 事件 WS；A4 通过 `computer_approval_requests` 持久化待处理/已决议电脑工具审批（DB 强制每 BOT 最多 1 条 pending、原子决议/幂等、超时清理、跨实例轮询唤醒）；`computer.read_window`/`computer.act_window` 用 `list_windows` 预检目标窗口并随调用下发 `targetPolicy` 供 worker 在动作前对实时窗口复核 |
| `services/bot-placement-service.ts` + `services/bot-attribution-service.ts` + `storage/postgres/bot-policy-store.ts` + `routes/bot-routes.ts` | A1/A2/A3 BOT 契约、策略、统一执行放置与归属审计：`bot_runtime_policies` 读写、有效策略解析、`BotDto` 投影、`/api/bots` CRUD 别名、`/api/bots/:botId/placement-policy`、`/api/bots/:botId/{work-items,approvals,audit}` 投影查询，以及主聊天/渠道/工作区/任务/事件收件箱共用的 `resolveBotExecutionPlacement`（默认 `cloud-headless`、托管云 ensure/start、电脑绑定与失败即拒绝；工作项写入 `botId` + placement 快照并写 `audit_logs` 放置事件） |
| `integrations/` | 外部集成：telegram / feishu / github / opencode / mcp / agent / coding-agent |
| `repositories/` + `storage/` | 数据访问层；`storage/postgres`（Drizzle schema/migration）、conversation/distributed-task/execution-event/governance 等 store |
| `lib/` | filesystem-paths、runtime-paths、system-skills |
| `cluster/` | 集群相关 |
| `commercial-extension-loader.ts` + `extension-registry.ts` | 可选扩展运行时装配边界；没有扩展挂载时保持空注册表 |

## 对外接口

- 对 web：REST API + WS（main-chat/task-chat/workspace-session-history）+ SSE（inbox）。
- 对 worker：executor WebSocket 协议（发起 `task.assign` / `executor.*.request`，接收 ack/event/result/heartbeat）。
- 发起 worker 请求时**必须携带真实执行 `workspaceId`**；涉及用户私有 runtime/auth 时携带 `actingUserId` / `requestedByUserId`。

## 依赖方向

- 依赖 `packages/shared`（`@shared/*`）；使用 Postgres（Drizzle）+ S3 兼容对象存储。
- 被 `apps/web` 依赖；通过 executor 协议驱动 `apps/worker`。
- 扩展组合构建可从被忽略的独立挂载加载实现；核心只能依赖 gate/registry，不能静态 import 扩展模块。

## 数据与存储

- **唯一 DDL 路径**：改 `storage/postgres/schema.ts` / `schema-core.ts` → `pnpm db:generate` → 提交 `drizzle/000x_*.sql`；启动自动 migrate，老库自动 baseline。
- 禁止新增启动手写 `schemaStatements` / `migrationStatements`；web/worker/shared 禁止 import DB 客户端。

## 测试

- 路由/服务层单测：`pnpm exec tsx --test apps/server/src/**/*.test.ts`。

[PROTOCOL]: 模块结构或对外契约变化时，更新本文件"主要成员"，然后检查根 AGENTS.md 与 Code Wiki（docs/wiki/）。
