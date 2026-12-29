# Run AI coding tasks on a local node

A local node is a Wemux worker that runs on a machine you control and is paired to a Wemux control plane. It gives you execution capacity on the workstation that already has the repository, toolchain, and model access, while the control plane handles task intake, routing, status, and review.

Wemux is worker-first: the control plane coordinates work, and the worker executes code in an isolated Git worktree. For the underlying model, see [workers](/docs/en/docs/core-concepts/workers) and the [execution flow](/docs/en/docs/core-concepts/execution-flow).

## Who this use case is for

This page is for people and teams that want AI coding tasks to run where the real repository and environment already exist.

Typical fit signals:

- Your project needs local toolchains, credentials, or model keys that should stay on your machine.
- You want each task to come back as logs, a branch, and a diff that a person can review.
- You want to prove one workstation before adding more workers or team capacity.
- You are already using Git branches and review and do not want unreviewed AI changes landing on the main branch.

## What a local node does

A paired local node:

- Receives tasks assigned by the control plane.
- Prepares an isolated Git worktree and branch for the task.
- Runs an agent runtime such as OpenCode, Claude Code, or Codex with the credentials and model configuration on that machine.
- Reports execution logs, branch output, artifacts, and results back for human review.
- Stays under your control: you decide when the worker is running and which tasks route to it.

The control plane does not execute your code. Model keys and runtime credentials stay on the worker, and code runs in your own repositories. If you also want the control plane in your own environment, see [self-host an AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os).

## Set up a local node

1. **Install and start the worker.** Follow the public [worker install path](/docs/worker-install) or the [installation guide](/docs/en/docs/getting-started/installation).
2. **Pair the machine.** In the Wemux Execution page, create an executor and generate a connect command, then run it on the target machine. If you use the manual path, open the local Worker Console at `http://127.0.0.1:48121` and enter the pairing code. See [pair a worker](/docs/en/docs/guides/pair-worker).
3. **Confirm the node is connected.** The node should show as paired or online in Execution. From the CLI, `wemux worker status` and `wemux node list` help verify the worker and visible nodes ([CLI reference](/docs/en/docs/guides/cli-reference)).
4. **Configure the runtime and model on the worker.** Keep model keys on the machine and select a supported runtime. See [OpenCode setup](/docs/en/docs/configuration/opencode) and [model selection](/docs/en/docs/configuration/models).
5. **Route a small task to the local node.** Choose the local worker explicitly for the first task, then inspect the logs, branch, and diff before approving anything. See [create a task](/docs/en/docs/guides/create-task) and [review results](/docs/en/docs/guides/review-results).

## Operating rules

- **Keep the machine available.** A sleeping, shut-down, or offline worker cannot execute tasks. Keep it awake and connected while work is expected to run.
- **Verify the executor.** Check which node ran the task instead of assuming a default selection picked the machine you intended.
- **One task, one isolated worktree.** Parallel work needs separate branches and worktrees so changes do not collide.
- **Keep secrets on the worker.** Do not paste tokens, API keys, or private credentials into task descriptions.
- **Review before merge.** Logs and a branch are evidence for a person to inspect, not an automatic approval.

## When another worker helps

A local node is a strong default for personal repositories and a primary workstation. If tasks must continue while that machine sleeps, or several people need shared execution capacity, pair more workers on machines you control and route work deliberately. For the broader operating model, see [AI coding delivery](/use-cases/ai-coding-delivery) and [AI-native organization OS](/use-cases/ai-native-organization-os).

## Related reading

- [Connect a local node and verify your first Bot task](/blog/connect-local-node-verify-first-bot-task)
- [Self-hosted AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os)
- [AI coding workflow for remote teams](/use-cases/ai-coding-workflow-for-remote-teams)
- [Manage multiple AI coding agents without losing delivery control](/use-cases/manage-multiple-ai-coding-agents)
- [Why AI coding needs real workstations](/blog/why-ai-coding-needs-real-workstations)
- [Real workstations topic](/topics/real-workstations)

## FAQ

### Is a local node the same thing as the control plane?

No. The control plane coordinates tasks, routing, status, and review. The local node is the worker that actually executes code on your machine inside an isolated worktree. The control plane never executes your code.

### Do model keys leave the local machine?

In a worker-based deployment, model keys are configured on the worker and used there by the runtime. Model inference goes to the provider or local model your runtime is configured to use. The control plane does not need your model keys.

### Can I pair more than one local node?

Yes. Install and pair a worker on each machine you want to use, then route tasks to the worker that has the right repository, environment, or capacity. See [pair a worker](/docs/en/docs/guides/pair-worker).

## Next steps

Start with one small task on one local node. Confirm that logs, a branch, and a review path come back before adding more workers or Bots.

- [Install a worker](/docs/worker-install)
- [Pair a worker](/docs/en/docs/guides/pair-worker)
- [Create your first task](/docs/en/docs/getting-started/first-task)
- [Download the desktop app](/download)
