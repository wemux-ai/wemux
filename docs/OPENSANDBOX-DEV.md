# OpenSandbox 本地开发环境

目标：开发者用一条命令在本机启动一个可复现的 OpenSandbox server（Docker runtime），供本机 Wemux worker 的 Desktop Sandbox / CLI Sandbox 以及本地开发验证使用。

> **边界说明**：本仓库只包含通用的、可公开的本地开发配置、脚本、模板与文档。官方托管云节点、生产编排、托管计费、真实凭据与私有部署配置属于独立的商业私有仓库，不在本仓库分发，也不要把它们复制进公开仓库。这里提供的 OpenSandbox server 配置与生产 Docker runtime 的安全基线保持一致，但只使用本地开发默认值。

## 前置条件

- Docker Desktop / Docker Engine，带 `docker compose`（Compose v2）
- 本机端口 `8080` 空闲；沙箱端口段 `40000-60000` 可用
- 如果还要启动 Wemux 控制面/worker：Node.js 20+、pnpm 10+
- 首次启动会拉取 `opensandbox/server:release-1.3.1`、`opensandbox/execd:release-1.3.1`、`opensandbox/egress:release-1.3.1` 以及 smoke 镜像

> Windows 说明：在 Docker Desktop 中挂载 `/var/run/docker.sock` 可以工作。该挂载只允许本地开发使用（OpenSandbox server 需要它来创建沙箱容器）；不要把它当作生产部署方案。

## 环境模板

`.env.opensandbox.example` 是**无密钥**的本地开发模板，所有值都是本地占位/默认值，不包含任何真实凭据。默认即可直接运行；如需修改端口、项目名或镜像版本，再复制一份本地覆盖文件：

```bash
cp .env.opensandbox.example .env.opensandbox
```

`.env.opensandbox` 已被 `.gitignore` 忽略，不要提交本地覆盖文件。如果本地验证的扩展链路要求非空 API key，可在 `.env.opensandbox` 中设置一个仅本地使用、非真实的占位值，并让本地调用方使用同一个值；不要使用任何真实线上密钥。关键默认值：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OPENSANDBOX_PROJECT_NAME` | `wemux-opensandbox-dev` | 独立 Compose 项目名，避免影响其他 Docker 项目 |
| `OPENSANDBOX_BIND_HOST` | `127.0.0.1` | 仅允许 loopback；脚本会拒绝非 loopback 绑定 |
| `OPENSANDBOX_PORT` | `8080` | 宿主机监听端口 |
| `OPENSANDBOX_VERSION` | `release-1.3.1` | OpenSandbox server 镜像 tag |
| `OPENSANDBOX_SERVER_API_KEY` | 空 | 本地开发默认不要求 API key |
| `OPENSANDBOX_INSECURE_SERVER` | `YES` | 显式确认本地 loopback 无 key 模式 |
| `OPENSANDBOX_SMOKE_IMAGE` | `ubuntu:24.04` | `dev:opensandbox:smoke` 使用的临时沙箱镜像 |

## 一键启动 / 停止 / 清理

```bash
# 启动 OpenSandbox server（幂等）并等待 /health 返回成功
pnpm dev:opensandbox:up

# 同时拉起现有 Postgres + RustFS 本地基础设施（仍使用各自的现有配置）
pnpm dev:opensandbox:stack

# 停止并清理 stack 启动的 OpenSandbox + Postgres + RustFS
pnpm dev:opensandbox:stack:down

# 彻底重置 stack：同时删除 OpenSandbox 与 Postgres/RustFS 数据卷
pnpm dev:opensandbox:stack:reset

# 查看容器状态并校验 health
pnpm dev:opensandbox:status

# 查看日志
pnpm dev:opensandbox:logs

# 停止并清理容器；先尽力删除仍在运行的沙箱，保留 sqlite 数据卷
pnpm dev:opensandbox:down

# 彻底重置：删除沙箱 + 停止容器 + 删除 sqlite 数据卷
pnpm dev:opensandbox:reset

# 查看渲染后的 Compose 配置
pnpm dev:opensandbox:config
```

说明：

- `pnpm dev:opensandbox` 等价于 `pnpm dev:opensandbox:up`。
- `up` 可重复执行：已运行时再次执行不会破坏数据，并会重新验证 health。
- `down` 可重复执行；`reset` 用于干净的本地状态。
- Compose 项目名固定为 `wemux-opensandbox-dev`（可通过 `OPENSANDBOX_PROJECT_NAME` 隔离多个 worktree），不会影响其他 Docker 项目或已有容器数据。
- 组合命令示例：`pnpm dev:opensandbox:stack` 启动 Postgres + RustFS + OpenSandbox，然后在另一个终端执行 `pnpm dev` 启动控制面/web/worker。
- 如果本机已经运行共享 Postgres/RustFS（已有 `wemux-postgres` / `wemux-rustfs` 容器、数据卷或默认端口被占用），不要覆盖已有容器或数据；可用 `WEMUX_INFRA_PROJECT_NAME`、`WEMUX_INFRA_CONTAINER_PREFIX`、`WEMUX_INFRA_POSTGRES_PORT`、`WEMUX_INFRA_RUSTFS_PORT`、`WEMUX_INFRA_RUSTFS_CONSOLE_PORT` 让 stack 使用完全隔离的项目名、容器名前缀、端口与数据卷。例如：

  ```bash
  WEMUX_INFRA_PROJECT_NAME=wemux-opensandbox-infra-dev \
  WEMUX_INFRA_CONTAINER_PREFIX=wemux-opensandbox-infra \
  WEMUX_INFRA_POSTGRES_PORT=15434 \
  WEMUX_INFRA_RUSTFS_PORT=19100 \
  WEMUX_INFRA_RUSTFS_CONSOLE_PORT=19101 \
  pnpm dev:opensandbox:stack
  ```

  清理隔离栈时使用同一组环境变量执行 `pnpm dev:opensandbox:stack:down`（或 `stack:reset` 连数据卷一起清理）。默认值保持不变，仍为原来的 `docker` 项目、`wemux-*` 容器、`5434/9100/9101` 端口与 `docker_wemux-*` 卷。

## 健康检查

```bash
curl http://127.0.0.1:8080/health
# {"status":"healthy"}

curl http://127.0.0.1:8080/version
# {"version":"1.3.1"}
```

验证只监听宿主 loopback：

```bash
docker ps --filter name=wemux-opensandbox-dev
# 应看到 127.0.0.1:8080->8080/tcp，而不是 0.0.0.0:8080
```

Windows PowerShell 也可以：

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8080 | Select-Object LocalAddress,LocalPort
# LocalAddress 只能是 127.0.0.1
```

容器内 OpenSandbox server 为了配合 Docker 端口转发监听 `0.0.0.0:8080`，但宿主机只发布到 `127.0.0.1:8080`。脚本会拒绝把 `OPENSANDBOX_BIND_HOST` 设为非 loopback 地址。

## 安全与生产对齐

`deploy/docker/opensandbox.sandbox.toml` 与生产 Docker runtime 基线保持一致：

- `runtime.type = "docker"`，`execd_image = "opensandbox/execd:release-1.3.1"`
- 沙箱网络 `network_mode = "bridge"`，不使用 host 网络
- 沙箱端口发布 `publish_host = "127.0.0.1"`，端口范围 `40000-60000`
- 丢弃危险 capabilities：`AUDIT_WRITE`、`MKNOD`、`NET_ADMIN`、`NET_RAW`、`SYS_ADMIN`、`SYS_MODULE`、`SYS_PTRACE`、`SYS_TIME`、`SYS_TTY_CONFIG`
  - 不要把列表改成 `ALL`：托管 worker 镜像可能需要保留 `SETUID` / `SETGID`
- `no_new_privileges = true`、`pids_limit = 512`
- `allowed_host_paths = []`：默认禁止任何宿主机目录 bind mount
- `[ingress] mode = "direct"`，`[egress] mode = "dns+nft"`（配合 `networkPolicy` 使用）
- server 容器本身启用 `no-new-privileges`、`cap_drop: ALL`、只读根文件系统、tmpfs 和 PID 限制

> 本地 Compose 需要把 Docker socket 挂给 OpenSandbox server 容器以便它通过宿主 Docker 创建沙箱容器。这等价于把 Docker daemon 的控制权限交给该容器，只适合本地开发机；生产环境应由运维按私有部署文档在宿主机上安全运行 OpenSandbox server，不要把本 Compose 当成生产配置。

## 运行并清理一个用户沙箱

一键 smoke 会通过 OpenSandbox API 创建一个临时沙箱容器、运行一条命令、打印 `docker inspect` 安全摘要、然后删除沙箱并确认容器已消失：

```bash
pnpm dev:opensandbox:smoke
```

等价的手动流程（可选，用于调试）：

```bash
# 1. 创建沙箱（临时 600 秒）
curl -sS -X POST http://127.0.0.1:8080/v1/sandboxes \
  -H 'Content-Type: application/json' \
  -d '{
    "image": {"uri": "ubuntu:24.04"},
    "timeout": 600,
    "resourceLimits": {"cpu": "500m", "memory": "512Mi"},
    "entrypoint": ["tail", "-f", "/dev/null"],
    "metadata": {"source": "wemux-local-dev", "kind": "manual"}
  }'
# 记录返回的 id

# 2. 查询 execd 访问端点（端口 44772）
curl -sS http://127.0.0.1:8080/v1/sandboxes/<sandbox-id>/endpoints/44772
# 返回 {"endpoint":"127.0.0.1:<port>", ...}

# 3. 在沙箱里执行命令（SSE 输出）
curl -sS -X POST http://127.0.0.1:<port>/command \
  -H 'Content-Type: application/json' \
  -d '{"command":"echo hello; id; head -2 /etc/os-release","timeout":15000}'

# 4. 查看沙箱容器安全配置（容器名为 sandbox-<sandbox-id>）
docker inspect sandbox-<sandbox-id> --format '{{json .HostConfig}}'

# 5. 清理沙箱并确认容器消失
curl -sS -i -X DELETE http://127.0.0.1:8080/v1/sandboxes/<sandbox-id>
docker ps -a --filter name=sandbox-<sandbox-id>
```

如果配置了 `OPENSANDBOX_SERVER_API_KEY`，curl 需要额外带 `-H "OPEN-SANDBOX-API-KEY: <your-local-key>"`；`pnpm dev:opensandbox:smoke` 会自动从环境文件读取并带请求头。脚本中的 `down` 也会先通过 API 尽力清理仍在运行的沙箱，再停止 server 容器。

## 与本地 Wemux worker 配合

Wemux worker 的 OpenSandbox Desktop / CLI sandbox 默认在 `127.0.0.1:18080` 自动查找/拉起 server。复用本 open dev 服务的 `127.0.0.1:8080` 时，在 `.env.development.local` 中设置：

```bash
WEMUX_OPENSANDBOX_DOMAIN=127.0.0.1:8080
# 可选：明确禁止 worker 自动拉起自己的 uvx server
WEMUX_OPENSANDBOX_AUTOSTART=false
```

如果本地加载了可选的私有扩展来验证托管云节点编排，可按该扩展自身的文档将控制面指向本地 OpenSandbox 地址；对应的编排实现、托管 worker 镜像构建和生产配置不在本公开仓库内。本地使用的 worker 镜像应是你自己本地构建并打 tag 的开发镜像，不要写入任何真实凭据。

## 常见问题

- **端口 8080 被占用**：修改 `.env.opensandbox` 里的 `OPENSANDBOX_PORT`（脚本会使用新端口做 health check），或停止占用端口的本地服务。
- **Docker socket 权限/路径问题**：确认 Docker Desktop 正在运行，先执行 `docker info`。Windows 上请让 Docker Desktop 使用 Linux containers。
- **启动后 health 一直失败**：执行 `pnpm dev:opensandbox:logs` 查看 OpenSandbox server 日志；首次启动会拉取镜像，耐心等待。
- **残留沙箱容器**：正常情况下 `dev:opensandbox:down`/`reset` 会通过 API 删除运行中的沙箱；若 server 被强杀，可用 `docker ps -a --filter name=sandbox-` 查看并用 `docker rm -f <container>` 清理你自己创建的沙箱容器。
- **不要提交 `.env.opensandbox`**：它是本地覆盖文件，已被 `.gitignore` 忽略；提交前保持 `.env.opensandbox.example` 无密钥。
