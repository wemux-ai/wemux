# T-87 阶段 0 技术验证原型（文档 / 表格 / 轻量多维表格）

> 仅用于测试环境的阶段 0 技术验证（不接生产、不部署、不发布、不采购）。验证结论与证据见仓库外 `../t87-phase0-evidence/REPORT.md`（生成时的工作目录：`C:\Users\X\work\wemux-repos\t87-phase0-evidence`）。

## 这组文件验证什么

1. **文档**：`@blocknote/core` + `@blocknote/react` + `@blocknote/mantine`（MPL-2.0，核心包）+ `yjs` / `@hocuspocus/server` / `@hocuspocus/provider`（MIT）+ `y-prosemirror`（MIT）
   - 服务端：`apps/server/src/services/collab-doc-service.ts`（Drive ACL + workspace 成员 + 只读连接、`doc_updates` 追加日志、`doc_snapshots` 定期压缩、按文档 id 的 Postgres advisory lock 串行化 seq）
   - Hono WS 路由：`apps/server/src/routes/collab-doc-ws-route.ts`（`/api/collab/docs/:fileId/ws`，把 Hono/node-ws 接到 Hocuspocus `handleConnection`）
   - 浏览器：`spikes/t87-phase0/web/views/DocsView.tsx`（BlockNote `withCollaboration` + Hocuspocus Provider）
2. **表格**：`@univerjs/presets` + `@univerjs/preset-sheets-core`（Apache-2.0，开源核心，无 `@univerjs-pro/*`、无 Server SDK/AI SDK）+ `xlsx`（SheetJS CE 0.18.5，Apache-2.0）+ `exceljs`（MIT，Node 侧备用/对比）
   - 服务端快照持久化：`apps/server/src/services/sheet-service.ts` + `sheet_snapshots` 表（复用 Drive ACL + workspace 隔离 + 乐观版本）
   - 浏览器：`spikes/t87-phase0/web/views/SheetsView.tsx`（Univer 加载/编辑/保存/重载快照；SheetJS CE 导入导出 xlsx/csv）
   - 适配器：`spikes/t87-phase0/shared/sheet-io.ts`
3. **轻量多维表格（base）**：基于现有 Postgres/Drizzle
   - Drizzle 表：`apps/server/src/storage/postgres/schema-core.ts` 末尾新增 `bases` / `base_fields` / `base_records` / `base_views` / `base_confirmations` / `base_audit_events`（以及 `doc_updates` / `doc_snapshots` / `sheet_snapshots`）；迁移 `apps/server/src/storage/postgres/drizzle-core/0007_t87_phase0_docs_sheets_base.sql`
   - 存储层：`apps/server/src/repositories/base-store.ts`
   - 业务层：`apps/server/src/services/base-service.ts`（Drive ACL、workspace 隔离、字段类型校验、筛选/排序/分页、审计、Agent 删除/覆盖二次确认）
   - MCP 工具：`apps/server/src/integrations/mcp/wemux-mcp-base-tools.ts`（已注册进 `wemux-mcp-tools.ts`）：`base.list/describe/query_records/create_record/update_record/replace_record/delete_record/create_field/create_view/audit_list`
   - 原型 HTTP：`apps/server/src/routes/base-routes.ts`；浏览器：`web/views/BaseView.tsx`

## 目录

- `proto-server.ts`：把真实的路由/服务（`registerCollabDocWsRoute`、`registerBaseRoutes`）挂在一个测试用 Hono 服务器上（含节点 ws）。
- `tests/base.test.ts`：base CRUD、字段校验、视图/筛选/排序/分页、Drive ACL、workspace/个人空间隔离、审计、Agent 确认流程、MCP（InMemoryTransport 真实 MCP Client/Server）。
- `tests/collab-doc.test.ts`：Hono + Hocuspocus 真实双客户端同步、鉴权拒绝、只读权限、Postgres 更新日志与快照压缩、断开重连。
- `tests/sheets.test.ts`：快照持久化 + ACL/隔离；SheetJS CE 与 ExcelJS 的 xlsx/csv 往返 + 交叉读取。
- `browser-e2e.ts`：无头 Chrome（playwright-core 驱动本机 Chrome）跑三块原型页面：双 BlockNote 客户端协同与重连、Univer 快照保存/重载 + SheetJS 导入导出、base UI 新增/编辑/删除 + Agent 确认弹窗批准 + 审计。
- `license-report.mjs`：扫描上述新增包及其传递依赖的许可证清单。

## 运行方式（使用隔离测试库）

需要一个测试用 Postgres 数据库 `wemux_t87`（脚本会从 `WEMUX_ENV_FILE` 读取本地开发 env，并把 `DATABASE_URL` 的库名替换为 `wemux_t87`；默认 env 文件为 `../wemux/.env.development.local`）。先建库并应用迁移：

```powershell
# 示例：建库（用本机开发库连接）
CREATE DATABASE wemux_t87;
# 应用迁移（迁移文件：apps/server/src/storage/postgres/drizzle-core）
$env:DATABASE_URL = "postgres://<user>:<pass>@127.0.0.1:5434/wemux_t87"
pnpm exec drizzle-kit migrate
```

运行测试（仓库根目录）：

```powershell
node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/base.test.ts
node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/collab-doc.test.ts
node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/sheets.test.ts
$env:T87_EVIDENCE_DIR = "C:\Users\X\work\wemux-repos\t87-phase0-evidence"
node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/browser-e2e.ts
```

注意：`--test-force-exit` 用于测试进程关闭后强制退出（Hocuspocus/WS 与 provider 可能留下重连计时器）；这是测试夹具，不是产品代码行为。浏览器 E2E 通过 URL 查询参数传 token/user/workspace，仅用于本地原型，不应照搬到生产。
