# Self-host an AI-native organization OS

A self-hosted AI-native organization OS runs the operating layer for people, Bots, tasks, workers, and human review on infrastructure you control. With Wemux, the community edition is open source under Apache-2.0 and self-hostable, while code still executes on workers in isolated Git worktrees.

For the concept first, read [what is an AI-native organization operating system?](/blog/what-is-an-ai-native-organization-os) and the [AI-native organization OS use case](/use-cases/ai-native-organization-os).

## What you run yourself

A self-hosted Wemux deployment usually includes:

- **Control plane.** The web console and server handle auth, tasks, workspaces, Bots, routing, scheduling, and review orchestration.
- **Postgres.** The primary persistent store for users, projects, tasks, workspaces, sessions, and review state.
- **S3-compatible object storage.** Used for non-code files such as avatars, images, and Drive files. Task patches and test files are not uploaded to the control plane.
- **Workers.** Worker daemons run on machines you choose, such as a workstation, private server, or cloud VM. Workers prepare repositories, create isolated worktrees, run agent runtimes, and return logs, branches, and artifacts.
- **Model configuration on workers.** Bring your own keys (BYOK) configure OpenCode, Claude Code, or Codex on the worker. No built-in model API keys ship with the community edition.

The control plane coordinates work; it does not execute your code.

## Why teams choose self-hosting

- **Own the operating layer.** Keep users, tasks, workspaces, and review history in your own environment.
- **Keep execution near the code.** Workers run in the repositories and runtime environments that already exist, with credentials and model keys staying on the worker.
- **Use your own infrastructure.** Run the stack with Docker Compose or on a host you manage, using your own Postgres and object storage.
- **Keep the human gate.** Every task still comes back as logs, a branch, and a diff for human review before merge.

## How the workflow runs

1. **Plan.** Capture work as tasks on a shared kanban board and group context in workspaces.
2. **Assign.** Give work to a Bot with the right role, runtime, and model configuration.
3. **Route.** Send the task to an online worker that has the repository and environment it needs.
4. **Execute.** The worker prepares an isolated Git worktree and branch, runs the agent runtime, and records logs, artifacts, and branch output.
5. **Review.** A person inspects the evidence and decides to approve, request changes, retry, or take over before anything is merged.

See [tasks](/docs/en/docs/core-concepts/tasks), [workspaces](/docs/en/docs/getting-started/workspaces), [workers](/docs/en/docs/core-concepts/workers), and [review results](/docs/en/docs/guides/review-results) for the public product docs behind each step.

## Deploy and verify a self-hosted stack

The public [self-hosting guide](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md) covers deployment in detail. A practical first pass looks like this:

1. **Provision dependencies.** Prepare Postgres and S3-compatible object storage, then choose a deployment path such as the Docker Compose production stack or a managed host you operate.
2. **Configure secrets and public URLs.** Set the database connection, object storage credentials, auth/token/encryption secrets, and the public base URL. Generate separate secrets and keep them stable across upgrades.
3. **Start the control plane and check readiness.** Server startup applies Drizzle migrations. Confirm the readiness and health endpoints documented in the self-hosting guide respond before continuing, and back up Postgres and object storage before future upgrades.
4. **Install and pair a worker.** Open Execution, create an executor, generate a connect command, and run it on the worker machine. For the public path, see [install a Wemux worker](/docs/worker-install) and [installation](/docs/en/docs/getting-started/installation).
5. **Configure a runtime and model on the worker.** Follow [OpenCode setup](/docs/en/docs/configuration/opencode) and [model selection](/docs/en/docs/configuration/models), or configure Claude Code or Codex with your own account.
6. **Prove one task.** Create a small task with clear acceptance criteria, route it to the worker, and verify logs, branch output, artifacts, and review ([create a task](/docs/en/docs/guides/create-task), [review results](/docs/en/docs/guides/review-results)).

## Operating responsibilities

Self-hosting shifts operational ownership to your team:

- **Backups and recovery.** Back up Postgres and object storage, and test restores.
- **Network and TLS.** Put the control plane behind HTTPS and make sure workers can reach it.
- **Secret management.** Protect database, object storage, auth, token, encryption, and runtime credentials.
- **Upgrades.** Review release notes, back up data, and redeploy. Keep existing secrets and data so users and sessions remain valid.
- **Runtime licenses.** Wemux is Apache-2.0, while agent CLIs carry their own licenses and accounts. Review those terms before enabling a runtime.

Some optional commercial services described in the README are separate from the public repository. A self-hosted community setup does not depend on them.

## Useful public references

- [Worker install quick path](/docs/worker-install)
- [Self-hosting deployment guide](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md)
- [Pair a worker](/docs/en/docs/guides/pair-worker)
- [CLI reference](/docs/en/docs/guides/cli-reference)
- [Common issues](/docs/en/docs/troubleshooting/common-issues)
- [Local node use case](/use-cases/local-node)
- [Connect a local node and verify your first Bot task](/blog/connect-local-node-verify-first-bot-task)

## FAQ

### Is Wemux really open source and self-hostable?

Yes. The community edition in the public repository is Apache-2.0 licensed. The control plane, worker daemon, web console, workspaces, tasks, and review flow can run on infrastructure you control.

### Does self-hosting mean the server executes my code?

No. Wemux is worker-first. The control plane coordinates tasks and state, while paired workers execute code on machines you choose in isolated Git worktrees.

### Where should model keys live in a self-hosted setup?

Configure model keys on the worker side for the runtime you use. The control plane does not need built-in model keys, and the community edition ships none.

## Next steps

Run the deployment guide on one environment, pair one worker, and verify one task before scaling out.

- [Read the self-hosting guide](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md)
- [Install a worker](/docs/worker-install)
- [Pair a worker](/docs/en/docs/guides/pair-worker)
- [Browse the AI-native organization OS topic](/topics/ai-native-organization-os)
