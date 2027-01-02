# Run AI agents on a local node, on a machine you already own

Your repository, runtime, and model keys are already on your computer. A local node for AI agents lets your agents work there too. In wemux, a local node is the worker running on a machine you control. You plan a task in the shared console, route it to that worker, and get back logs, a branch, and a diff for review without moving the job to a machine you do not own.

This page explains what a local node does, what stays on your machine, and when it makes sense for a team to use one. For the hands-on walkthrough, see [connect a local node and verify your first Bot task](/blog/connect-local-node-verify-first-bot-task).

## What is a local node?

A local node is a wemux worker installed and paired on your own computer: a laptop, a desktop workstation, or a machine in your office. The control plane holds the shared board and coordinates work. The worker is the only place where code runs.

That separation is the point. The control plane can show tasks, assign work, collect logs, and present a review page without ever executing your repository on its own servers. The local node brings the execution surface, and it can be a machine that already has the right checkout, dependencies, internal network access, and credentials.

A local node is not the same thing as a local language model. The agent runtime runs on your machine, while model inference uses whichever provider your runtime is configured for. If you configure a local model that your runtime supports, it can run locally too, but that is a separate choice.

## What a local node does during a task

When a task is routed to a local node, wemux runs the same loop it uses for any worker:

1. **Intake.** Keep the requirements, acceptance criteria, and scope on the task so the work has a clear definition of done.
2. **Route.** Send the task to the paired local worker instead of another machine.
3. **Execute.** The worker prepares an isolated Git worktree and branch, runs the configured agent runtime, executes the work, and commits changes to the task branch.
4. **Report.** Send back execution logs, branch details, changed files, and artifacts for review.
5. **Review.** A person inspects the evidence and chooses to accept the work by moving the task to Done, send it back with feedback in task comments or task chat, retry a failed, lost, or canceled run, or cancel a queued remote run. Accepted work moves forward. Unaccepted work stays on its task branch.

The control plane does not run your code. It coordinates the task, shows status, and collects review evidence. The [execution flow guide](/docs/en/docs/core-concepts/execution-flow) describes that pipeline in more detail.

## What stays local, and what goes back to the control plane?

| Part of the workflow | Where it lives | What that means |
|---|---|---|
| Source repository and checkout | Local node | The worker uses the repository and environment already on your machine. |
| Isolated worktree and branch | Local node | Each task gets its own Git worktree and branch so parallel work does not collide in a shared checkout. |
| Agent runtime and model keys | Local node | OpenCode, Claude Code, or Codex runs with your credentials; model keys stay on the worker. |
| Tasks, board, routing, approvals | Control plane | Your team shares priorities, status, and review context in one place. |
| Diffs, logs, and artifacts | Reported to control plane | Reviewers can see what ran and what changed, including from another device. |
| Model inference | Your model provider | Prompts and context needed for a task go to the provider you configured, unless you use a local model. |

The practical boundary is simple: source checkout, runtime, and model keys stay on the worker. The control plane receives the task state and the execution evidence people need to review. Model inference follows the provider configured for the chosen model.

## Why use a local node?

### The repository already lives there

Some projects are easiest to build on the workstation that already has the internal package registry, test database, browser, or toolchain. Copying that setup into another environment takes time and tends to drift out of date. A local node puts execution back on the machine that already works.

### Credentials stay on your machine

wemux uses bring-your-own-keys. You configure the model runtime on the worker, and model keys stay on that worker. The control plane coordinates the task without holding those keys. The repository checkout and the agent runtime also remain on the machine you control.

### A person still reviews the result

Local execution does not mean local-only visibility. Logs, branches, diffs, and artifacts come back to the control plane, so a reviewer can inspect the work from the console or from a phone. Every code delivery still passes through human review before it moves to the main branch.

### Standard coding agents do not need a GPU

For typical coding tasks, the worker runs the agent command-line tool locally and model inference happens at your model provider. An ordinary laptop or server can act as a worker. If you choose a locally hosted model, match the hardware to that model separately.

## Where local nodes fit in a team workflow

A local node is a good fit when:

- **The work depends on one real machine.** A private repository, an internal network resource, or a complex local development environment already lives on a workstation.
- **You want execution and keys on your own hardware.** The team needs a shared task queue and review record without handing repository access to a hosted execution environment.
- **You are starting with one developer or a small team.** One paired worker is enough to prove the task flow before adding more machines or more agents.
- **You want to mix machines later.** Workers can run on a local Mac, Linux workstation, shared office machine, home server, or a cloud VM you control. Any online worker becomes schedulable capacity, and you can route tasks to a specific worker or let wemux choose an available one.

A local node is not the answer to every constraint. A laptop that sleeps or loses its network connection stops executing local tasks. If work must continue while one machine is unavailable, pair another worker that stays online and route the task there. If your team has no machine that can stay available, start with a server or cloud VM you control as the worker.

## How to start with a local node

You do not need to configure every machine at once. Start with one machine and one small task. The short version:

1. **Install and pair the worker.** Open the execution page in wemux, add an executor, generate a connect command, and run it on the machine you want to connect. Local installs are available for macOS, Linux, and Windows, with limited native Windows support and WSL recommended. Docker is another option. The generated command pairs the machine and registers a background service.
2. **Configure a model on the worker.** Set up OpenCode, Claude Code, or Codex with your own account or API key, then choose the model in wemux. Configure the runtime on the worker machine, not in the control plane.
3. **Run one real task.** Create a task with execution enabled, choose the local worker, and confirm that logs, a branch, and reviewable output come back. Accept the work by moving the task to Done, send it back with feedback in task comments or task chat, or retry a failed run from the review view.

The [worker install guide](/docs/worker-install) has the exact commands. For the complete first-run checklist, including how to verify what came back, follow [Connect a Local Node and Verify Your First Bot Task](/blog/connect-local-node-verify-first-bot-task).

## Local node vs local model

These are two independent decisions:

- **Where the agent runs:** on your machine, as a local node.
- **Where the model runs:** at the model provider configured in your runtime, or locally if you choose a supported local model.

Running a local node gives you local execution, a local checkout, and local key storage. It does not turn a remote model into an offline model. If your constraint is network isolation for model inference, that is a separate setup with a locally hosted model and the hardware it needs.

## Local node readiness checklist

Before you route real work to a local node, check the basics:

- The worker service is running and shows online or paired in the executor list.
- Git can access the repository and the machine has enough disk space for worktrees and dependencies.
- A supported agent runtime is installed and a model is configured on the worker.
- The machine can reach the control plane over the network.
- The machine will stay awake long enough for the task, or you have another online worker ready to receive tasks when it cannot.

If a task stays queued, the worker is idle, or the node drops offline, the [troubleshooting guide](/docs/en/docs/troubleshooting/common-issues) and the first-run guide cover the common causes.

## FAQ

### What is a local node in wemux?

A local node is a wemux worker paired on a machine you control, such as your laptop or office workstation. It receives routed tasks and runs the AI agent in an isolated Git worktree, then reports logs, a branch, and artifacts for human review.

### Does a local node mean my AI model runs offline?

No. The agent runtime and repository stay on your machine, but model inference uses the provider configured for the chosen model. A local model is optional and depends on your runtime and hardware.

### What happens if my computer sleeps or goes offline?

Local execution stops on that machine while it is unavailable, and the control plane stays in place. To keep work moving, route long-running tasks to a worker that stays online, such as another machine or a cloud VM you control.

### Are model keys sent to the control plane?

No. Model keys are configured on the worker and stay there. The control plane receives task state and review evidence such as logs, branches, and artifacts.

### Can I use more than one local node?

Yes. You can pair multiple workers and route tasks to a specific one or let wemux choose an available worker. That helps when work needs different repositories, environments, or machines.

### Do I need an always-on desktop app to use a local node?

No. The browser console is enough to manage tasks, workers, and reviews. Local install registers a worker service that runs in the background; you do not need to keep a chat window open to keep the node paired.

## Next steps

- [Connect a Local Node and Verify Your First Bot Task](/blog/connect-local-node-verify-first-bot-task)
- [Install a wemux worker](/docs/worker-install)
- [Self-hosted AI agent orchestration on infrastructure you own](/use-cases/self-hosted-ai-native-organization-os)
- [AI coding delivery for real repositories](/use-cases/ai-coding-delivery)
- [Manage multiple AI coding agents without chaos](/use-cases/manage-multiple-ai-coding-agents)
- [Review results](/docs/en/docs/guides/review-results)
- [Model selection](/docs/en/docs/configuration/models)
