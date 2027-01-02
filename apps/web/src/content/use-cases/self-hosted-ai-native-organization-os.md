# Self-hosted AI agent orchestration on infrastructure you own

Self-hosted AI agent orchestration puts the coordination layer for people and AI agents on infrastructure you control. With wemux, that is a self-hosted AI-native organization OS: the shared task board, workspaces, worker pairing, and review flow run on servers and storage you choose, not only the model API call. The community edition is open source under Apache-2.0 and can run on infrastructure you choose.

This guide explains what you run, what stays on your workers, how the pieces connect, and where the boundaries of self-hosting are.

## What does a self-hosted AI-native organization OS mean?

An AI-native organization OS is the shared layer where a team plans tasks, assigns agents, routes execution to real machines, and reviews results. Self-hosting means that layer runs on servers and storage you operate instead of a vendor's.

In wemux, the workflow has four parts:

- **People** plan work on a shared kanban board, set priorities, and keep final approval.
- **Agents** are configured for different kinds of work, such as implementation, testing, review, and documentation.
- **Workers** run on paired machines, prepare isolated Git worktrees, and execute tasks with the agent runtime.
- **Review** brings logs, branches, diffs, and artifacts back to a person before anything is merged.

The control plane coordinates that loop. It never executes your code. Workers are the only execution entry point, and they can run on machines you already own.

## What you run when you self-host wemux

| Layer | What you run | What it does |
|---|---|---|
| Control plane and web console | The wemux server and web app on your server | Holds projects, tasks, the kanban board, workspaces, chat, routing, and approvals |
| Data stores | PostgreSQL and S3-compatible object storage such as MinIO, or another S3-compatible service | Stores application data, files, and review evidence on infrastructure you control |
| Workers | Paired machines on your laptop, workstation, home server, or a VM, with a Docker worker option | Execute code in isolated Git worktrees and report logs, branches, and artifacts |
| Agent runtimes | OpenCode, Claude Code, or Codex installed on workers, with your own accounts or keys | Run the AI agent on the worker |
| Channel integrations (optional) | Feishu, Slack, DingTalk, WeCom, WeChat, or WhatsApp, using your own app credentials | Let work arrive from chat tools you already operate |

The production-style stack in the repository includes the control plane, PostgreSQL, and MinIO. A local development quick start can run the server and console on your machine, then pair a worker on the same machine or another one.

## Why teams choose to self-host

### Keep task data and review evidence on infrastructure you control

Tasks, workspaces, logs, diffs, and artifacts are the record of how work gets done. Self-hosting keeps the control plane's database and object storage in your environment, under your backup and access policies.

### Fit the tools you already run

Teams often have a server, a PostgreSQL practice, an object store, and a network layout that already work. Running wemux on that foundation fits existing operational habits instead of adding a second set of them.

### Keep model accounts on the worker side

wemux uses bring-your-own-keys. You configure OpenCode, Claude Code, or Codex on each worker with your own accounts or keys, then choose the model in the console. Model keys stay on the worker and are not sent to the control plane. No built-in API keys ship with wemux.

### Run open source under Apache-2.0

The community edition is open source under the Apache-2.0 license. You can inspect the code, adapt it to your environment, and contribute improvements through the public repository. Some agent runtimes have their own licenses and accounts; the wemux license does not replace them.

## How self-hosting wemux fits together

### 1. Deploy the control plane and data stores

For a production-style setup on your own server, the repository provides a Docker Compose production stack with the control plane, PostgreSQL, and MinIO. Compose configuration and environment variables cover the database connection, object storage, public URL, and application secrets. On first start, the server applies database migrations and prepares the stack.

If you prefer a platform deployment, the repository also includes a Railway template and infrastructure-as-code setup. Prefer Docker Compose when you want the stack directly on infrastructure you manage; choose the deployment path that matches your team's operational experience.

Before you expose the instance, set your own strong secrets, configure the public base URL, and put TLS in front of the server. Treat database credentials, object storage keys, and application secrets as infrastructure secrets: keep them out of version control and back them up securely. The [public self-hosting guide](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md) has the complete commands, variables, and upgrade notes.

### 2. Verify the control plane is ready

The deployment guide uses `/api/ready` as the readiness check. It should return HTTP 200 with `"ok": true` once PostgreSQL and the storage change listener are available. `/api/health` provides more detail for troubleshooting, and `/api/health/detailed` returns a fuller diagnostic view that can be protected with `WEMUX_HEALTH_TOKEN`.

### 3. Pair workers on machines you control

Workers do not have to run on the same machine as the control plane. In your self-hosted console, open the execution page, add an executor, and generate a connect command. Run that generated command on the target machine. It downloads the worker for your deployment, pairs the machine, registers a background service, and starts it.

Local installs cover macOS and Linux, with limited native Windows support and WSL recommended. A Docker worker option is also available. When the machine shows online or paired in the executor list, it is ready for work. The [worker install guide](/docs/worker-install) lists the exact commands and success checklist.

A single local node is enough to start. You can add workers for different repositories or environments later. For a closer look at the tradeoffs of running execution on your own hardware, see [local node](/use-cases/local-node).

### 4. Configure models on each worker

Model keys are configured on the worker side. Install and authenticate your runtime of choice, then select the model in the console's model center. OpenCode setup is covered in the [OpenCode guide](/docs/en/docs/configuration/opencode), with model choices in the [model selection guide](/docs/en/docs/configuration/models). If a task says no model is configured, the worker needs its runtime and credentials set up before it can run.

### 5. Route one task and review the result

Create a project, define a task with clear acceptance criteria, and route it to the paired worker. The worker prepares an isolated worktree and branch, runs the agent, commits the changes, and reports logs, branch details, and artifacts. You inspect the result and choose to accept the work by moving the task to Done, send it back with feedback in task comments or task chat, retry a failed, lost, or canceled run, or cancel a queued remote run. For the full first-run walkthrough, use [Connect a Local Node and Verify Your First Bot Task](/blog/connect-local-node-verify-first-bot-task).

The [execution flow guide](/docs/en/docs/core-concepts/execution-flow) and [review guide](/docs/en/docs/guides/review-results) explain what each step returns.

### 6. Operate it like any other service

Self-hosting means you also own the operational basics:

- **Backups:** back up PostgreSQL and object storage before upgrades and on a regular schedule.
- **Upgrades:** deploy the new version, restart the stack, and let startup migrations run. Keep existing secrets and data stores so sessions and stored data remain valid.
- **Monitoring:** watch `/api/ready`, the worker connection, and server logs. A reachable server with no online worker can accept tasks but cannot execute them.
- **Access:** restrict who can reach the console and API, and protect the server with TLS.

The repository guide includes upgrade and health-check notes for both Docker Compose and Railway deployments.

## Where your data goes in a self-hosted setup

Self-hosting does not mean nothing leaves your network. It means the control plane and data stores are yours, and the other flows are explicit:

| Data | Where it goes |
|---|---|
| Projects, tasks, workspaces, approvals, logs, diffs, artifacts | Your control plane's PostgreSQL and object storage |
| Repository checkout, Git worktrees, runtime, model keys | The worker machine |
| Prompts and context for a task | The model provider configured for the chosen model, unless you run a supported local model |
| Optional channel messages | Flow between the chat provider you connect and your wemux instance, using your own app credentials |
| Anonymous community usage report | The wemux community endpoint, by default on self-hosted instances, unless disabled or redirected |

### About anonymous usage reporting

The community edition sends a small anonymous aggregate report once a day and at startup. The public telemetry documentation lists the payload: an install ID, wemux version, operating system and architecture, an optional deployment mode, and five cumulative counters for users, organizations, tasks, conversations, and agent runs.

The report does not include repository names, project names, task titles, session contents, user names, email addresses, model keys, credentials, environment variables, code, diffs, or file contents. You can disable it with `WEMUX_USAGE_REPORTING_DISABLED=1`, or point it at your own endpoint with `WEMUX_USAGE_REPORTING_ENDPOINT`. The reporter and the field allowlist are in the public repository, and the [telemetry documentation](https://github.com/wemux-ai/wemux/blob/main/docs/TELEMETRY.md) describes how to audit them.

## What self-hosting does not remove

Self-hosting gives you ownership of the coordination layer, with a few boundaries worth knowing before you deploy:

- **You still run a server.** TLS, backups, upgrades, access control, and monitoring are your responsibility.
- **Workers need a network path to the control plane.** A local worker that cannot reach the console cannot receive tasks.
- **Model calls still reach a model provider.** Keys stay on the worker, but prompts and task context go to the provider you configured. A fully offline model setup needs a locally hosted model and suitable hardware.
- **Agent runtimes have their own terms.** OpenCode, Claude Code, and Codex each have their own licenses and accounts. wemux orchestrates them; it does not replace their terms.
- **A sleeping machine is still offline.** If a worker sleeps or disconnects, local tasks stop on that worker. Pair another online worker when work must keep moving.

## Is self-hosting right for your team?

Self-hosting fits teams that already operate servers and want the coordination layer for AI work on their own infrastructure. It is a particularly good match when you want tasks and review evidence in your own database, repos and model keys on your own machines, and a workflow that runs on the open-source community edition.

It is an infrastructure commitment as well as a software choice. If nobody on the team can own backups, upgrades, and access control, start with a development deployment and one local worker, document who operates it, and prove one real task flow before moving important work onto it.

## FAQ

### Is the wemux community edition open source?

Yes. The control plane, worker, web console, and core collaboration features are open source under the Apache-2.0 license on [GitHub](https://github.com/wemux-ai/wemux). Some agent runtimes you connect have their own licenses and accounts.

### Do I need Docker to self-host wemux?

The production-style stack uses Docker Compose with PostgreSQL and MinIO. The repository also includes a Railway template and infrastructure-as-code path, and local development can run the server and console with Node.js and pnpm, using Docker for local infrastructure such as PostgreSQL and object storage. Pick the path that matches your team's environment.

### Where do model API keys live?

On the worker. You configure the runtime with your own account or key, and model keys stay on the worker rather than going to the control plane. Prompts and context for a task still go to the model provider you configured.

### Does a self-hosted instance send any data to wemux.ai?

By default, the community edition sends an anonymous aggregate usage report once a day and at startup. It contains counts and environment details such as version and operating system, not repository names, task titles, session contents, identities, keys, code, or diffs. Set `WEMUX_USAGE_REPORTING_DISABLED=1` to turn it off, or point `WEMUX_USAGE_REPORTING_ENDPOINT` at your own endpoint.

### Can I use the AI coding runtimes I already have?

Yes. wemux orchestrates OpenCode, Claude Code, and Codex runtimes on your workers, using your own accounts and model keys. Each runtime keeps its own license and service terms.

### Do I need a local node if I self-host the control plane?

You need at least one paired worker to execute tasks. It can run on the same server as the control plane or on a separate machine you control. Starting with one local node is the shortest path to a verified task flow.

## Next steps

- [Self-hosting guide on GitHub](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md)
- [Install a wemux worker](/docs/worker-install)
- [Connect a Local Node and Verify Your First Bot Task](/blog/connect-local-node-verify-first-bot-task)
- [Local node](/use-cases/local-node)
- [AI-native organization OS in practice](/use-cases/ai-native-organization-os)
- [What is an AI-native organization operating system?](/blog/what-is-an-ai-native-organization-os)
- [AI-native organization OS: a practical rollout path](/blog/ai-native-organization-os-rollout-path)
- [wemux source on GitHub](https://github.com/wemux-ai/wemux)
