# How to Run Claude Code, Codex, and OpenCode in Parallel Workflows

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**

Run Claude Code, Codex, and OpenCode side by side by giving each agent its own task and Git worktree. A control plane routes work to the right node, keeps logs and branches reviewable, and returns each result for human review. You accept work by moving the task to Done, and merging stays in your Git provider.

Running several coding agents looks like a throughput problem until the first week is over. Three terminal tabs can start three agents; they cannot tell you which branch is current, which task is waiting for review, or which machine actually ran the work. Parallel runtimes become useful when the unit of work is a task with an owner, an isolated branch, and a review path — not a second chat window.

This guide shows how to run Claude Code, Codex, and OpenCode as parallel runtimes in Wemux: how each runtime is made available on a node, how to point each task at the right node and engine, how to keep the work isolated, and how to review every branch before merge.

> **A note on terms.** A **runtime** is the coding agent that does the work, such as OpenCode, Claude Code, Codex, or Pi. A **node** (or **worker**) is the machine that runs it. The **control plane** is the Wemux server and console that plan, route, and record work. A **Bot** is the configured AI worker you assign tasks to.

## The short answer

Parallel runtimes work when three conditions hold: each agent gets its own task, each task runs in its own Git worktree and branch, and every result comes back to one review queue.

Wemux provides that layer around the runtimes you already use. It does not merge the runtimes into a single model. Each task runs on one selected runtime, on a node where that runtime is configured, and returns logs, a branch, and artifacts for [human review](/docs/en/docs/guides/review-results). You can run one task on each runtime at the same time, or run the same task twice and compare the branches yourself.

Two qualifications keep that promise accurate. First, worktree isolation is the default for Git repositories in a workspace that uses **worktree** mode; original-directory mode and non-Git projects do not isolate a working tree (more on that below). Second, the "approval before merge" rule is a team workflow, not an automatic lock inside Wemux: a person accepts a task by moving it to **Done**, and the actual merge happens in your Git provider under your branch protection and CI rules. Wemux does not merge branches.

## What "parallel runtimes" means (and what it does not)

Wemux runs configurable coding runtimes on its nodes:

- **OpenCode** — an open-source coding agent, licensed under MIT. It ships bundled with the Wemux worker.
- **Claude Code** — Anthropic's coding agent. It is detected on the node, can be installed or upgraded with npm from the node's **Runtime Environments** panel, and runs with your own Anthropic account, subject to Anthropic's terms.
- **Codex** — OpenAI's coding agent. It is detected and installed or upgraded the same way, and runs with your own OpenAI account, subject to OpenAI's terms.
- **Pi** — an additional runtime bundled with the worker. It needs no separate install and is selected like any other runtime.

Wemux's own code is Apache-2.0, but each runtime keeps its own license, accounts, and terms. All runtimes are bring-your-own-keys (BYOK): model credentials are configured on the node side and stay there. That includes OpenCode, which also needs model credentials configured on the node before it can run a task. Wemux ships no built-in API keys and does not provide model access in the community edition.

You can route different tasks to different runtimes inside the same workspace. Three layers decide which runtime and model a run uses:

- **Global defaults** live under **Models → Defaults**: **Default Workspace Execution** (Worker, Coding Bot, Default Model) and per-runtime **Runtime Defaults**.
- **Bot-level defaults** live in a Bot's **Model / Runtime** settings: **Preferred Runtime**, **Preferred Model**, and **Default executor**. These are defaults, not hard locks.
- **Per-run choices** are made when you create a workspace or task workspace, and from the **node / Coding Bot / Model** selectors at the bottom of a workspace session.

For setup details, see the [model and runtime configuration docs](/docs/en/docs/configuration/models) and the [OpenCode configuration guide](/docs/en/docs/configuration/opencode).

What parallel runtimes are **not**:

- **Not one model calling several tools.** Each task runs on its selected runtime. Wemux orchestrates the runtime; it does not rewrite or embed it.
- **Not an automatic best-answer contest.** If you run the same problem on two runtimes, Wemux does not score the results or select a winner. You compare the branches and decide.
- **Not a promise of unlimited throughput.** More agents help only when tasks are small enough to run independently and reviewers can keep up. Workers also have a concurrency setting, described below.

## Pick the runtime per job

There is no universally "best" runtime, and Wemux does not rank them. Choose by the accounts and model access your team already has, the instruction files and tooling each runtime works well with, and the nature of the task. Model catalogs change frequently; use what your runtime and accounts support, and check the vendor's documentation for current models.

| Runtime | A sensible fit | Availability, accounts, and model keys | License and terms |
|---|---|---|---|
| **OpenCode** | Provider-agnostic BYOK setups; teams that want an open-source runtime in the mix | Bundled with the worker; configure model credentials with your own keys on the node | MIT |
| **Claude Code** | Teams already standardized on Claude Code accounts and workflows | Detected on the node; install or upgrade with npm from **Runtime Environments**; sign in with your own Anthropic account; BYOK on the node | Proprietary tool of Anthropic; its own terms |
| **Codex** | Teams already working in Codex accounts and workflows | Detected on the node; install or upgrade with npm from **Runtime Environments**; sign in with your own OpenAI account; BYOK on the node | Proprietary tool of OpenAI; its own terms |
| **Pi** | Teams that want an additional runtime available with no separate CLI install | Bundled with the worker; BYOK with model credentials configured on the node | Bundled with the worker; see its documentation for terms |

A practical split for a first parallel run: let one runtime handle a contained documentation or test task, a second handle a feature-sized change, and a third investigate a failing test or refactor. That gives you real evidence about each runtime's fit without putting every agent on the same files.

## Prerequisites

- **A Wemux control plane.** Use the hosted console at [wemux.ai](https://wemux.ai/) or self-host the Apache-2.0 [community edition](/use-cases/self-hosted-ai-native-organization-os).
- **At least one connected node.** macOS and Linux are the recommended local targets; native Windows has limited support with WSL recommended. The [installation guide](/docs/en/docs/getting-started/installation) and [connect-your-first-local-node walkthrough](/blog/connect-local-node-verify-first-bot-task) cover pairing. Read more about [local nodes](/use-cases/local-node).
- **Git repositories prepared on the nodes.** Parallel isolation depends on Git and worktree mode, so start with a Git repository on each node, with whatever Git credentials that repository requires.
- **The runtimes available and authenticated on each node.** OpenCode and Pi ship with the worker. Codex and Claude Code are detected on the node and can be installed or upgraded with npm from the node's **Runtime Environments** panel; sign in to each with your own accounts. A node runs tasks for the runtimes it actually has.
- **Model profiles configured.** In the **Models** area, create a model profile or import the existing configuration from a Worker. Set global defaults under **Models → Defaults**, or set a Bot's **Preferred Model**. Keys are configured on the worker side and stay there.

## Run the runtimes in parallel

The console is organized around three layers: global defaults, Bot defaults, and the choice made for a workspace or session. In the current console, the **New Task** dialog does not have runtime, model, or executor selectors; those are chosen where the work runs. The invariant is simple: a Bot carries a preferred runtime and model, and each workspace or session runs on the node, Coding Bot, and model you select for it.

1. **Install and sign in to each runtime on the nodes that will run it.** Open the node's **Runtime Environments** panel and confirm availability. OpenCode and Pi are already bundled. For Codex and Claude Code, use the panel's install or upgrade action (npm) and sign in with your own account on that machine. Configure model credentials for every runtime you plan to use, including OpenCode.
2. **Set defaults where they help.** Under **Models → Defaults**, set **Default Workspace Execution** (Worker, Coding Bot, Default Model) and any **Runtime Defaults**. For each Bot you plan to use, open its **Model / Runtime** settings and set **Preferred Runtime**, **Preferred Model**, and optionally a **Default executor**. For example: a `Docs Builder` Bot with OpenCode, a `Feature Builder` with Claude Code, and a `Test Investigator` with Codex.
3. **Write three small, independent tasks.** Each task needs a **Title**, a **Description**, an assignee, and **Acceptance Criteria** that a reviewer can check. Good first tasks look like this:

   | Task | Runtime | Independent deliverable | Acceptance check |
   |---|---|---|---|
   | Fix broken README examples and a stale API note | OpenCode | Docs-only diff | Docs build passes; no application code changed |
   | Add input validation and unit tests for one endpoint | Claude Code | One module plus its tests | New tests pass; no unrelated files touched |
   | Investigate one failing test and fix the root cause | Codex | One isolated module | Test passes; root cause noted in the PR description |

4. **Choose the worker, Bot, and model for each run.** When you create the workspace for a task — or its task workspace — pick the **Worker** (node), **Coding Bot**, and **Model**. If the Bot's preferred runtime is the engine you want, selecting that Bot carries the preference; otherwise override the **Coding Bot** or **Model** from the node / Coding Bot / Model selectors at the bottom of the workspace session. To move a task after it exists, use **Scheduling → Select node** in the task details on the **Execution** page. If you leave the choice open, Wemux falls back to defaults and scheduling.
5. **Dispatch and let the workers run.** For a Git project in the default **worktree** workspace mode, each task runs in its own isolated Git worktree on its own task branch. Workers default to a **Max Concurrency** of 5 and queue additional tasks; you can adjust it from the Worker console under **Connection Settings → Base Configuration → Max Concurrency** (minimum 1). Actual throughput also depends on node resources and the runtimes in use. The agent runs with your credentials on that machine; the control plane does not execute your repository code.
6. **Collect the evidence.** When a run succeeds, the task moves to **In Review** and is flagged as waiting for your confirmation. Logs, branch details, and artifacts are available in the task view. You now have three independent results to inspect instead of three terminal scrollbacks.

### Three useful parallel patterns

| Pattern | How to set it up | What to remember |
|---|---|---|
| **Independent tasks** | Three tasks with disjoint files and separate acceptance criteria, each on its own runtime | The default starting point; easiest to review and merge |
| **Builder and reviewer** | One task implements a change; a second task asks a different runtime to review the branch or diff | A second model can catch different issues, but it is not a guarantee; a person still accepts the result |
| **Same problem, two runtimes** | Start the same task description on two runtimes from the same base commit | Wemux does not pick a winner; you compare both branches and keep one |

## Avoid collisions

Parallel work breaks when tasks share mutable state. These rules keep several runtimes from trampling each other:

- **One task, one worktree, one branch — in worktree mode.** Do not use **original-dir** workspace mode for parallel work: it runs tasks in the same original directory on task branches, without isolating the working tree. Non-Git projects have no worktree or branch at all.
- **Keep tasks small and independently verifiable.** A task that can be described in a few sentences and checked with a test or a diff is easier to route and review.
- **Avoid overlapping files.** If two tasks must change the same module, sequence them: merge the first, then start the second from the updated base.
- **Isolate ports, dev databases, and local state.** Two tasks that start the same server or write to the same local database can interfere even in separate worktrees.
- **Share repository rules, not local secrets.** Keep `AGENTS.md` and test commands consistent in the repository. Do not copy `.env` files or keys between tasks; model keys stay on the node where they are configured.
- **Respect worker concurrency.** A worker's default **Max Concurrency** is 5, with tasks queued beyond it. Raise it only when the machine has headroom and you can review the extra output.
- **Match the runtime to the node's environment.** If only one machine has a private dependency or network access, route every task that needs it there instead of duplicating credentials.

## Review and merge one branch at a time

When a run succeeds, the task moves to **In Review** and is flagged as waiting for human confirmation (the console shows "Bot is waiting for your confirmation"). That flag is a reminder to look, not acceptance. The **Confirm** action — or simply opening the task in Kanban — clears the reminder; it does not mark the task Done and does not merge anything.

Open the task and inspect the evidence before deciding:

- **Execution logs** — the commands that ran, compiler output, errors, warnings, and test results.
- **Branch details** — the branch name, commits, files changed, and lines added or removed (for Git projects running in worktree mode).
- **Artifacts** — build packages, test reports, screenshots, and generated documentation where applicable.

The current console does not have separate **Approve** or **Request Changes** buttons in the task view. Acceptance is expressed through status: after inspecting the evidence, move the task to **Done** from the status control or the Kanban board; a linked pull request that is merged can also sync the task to Done. If the work needs revision, leave specific feedback in the task comments mentioning the Bot, or send a message in task chat, so it keeps working. For a failed or canceled Bot run, **Retry** in the task's execution log re-queues that round to continue the task. On the **Execution** page, the distributed-task details offer **Retry** for a failed, lost, or canceled remote run and **Cancel** while a remote run is queued, assigned, or preparing; cancelling marks the distributed run cancelled and returns the task to **To Do**. Retry re-queues the existing task content and does not take new instructions. The [human-in-the-loop review guide](/blog/human-in-the-loop-ai-agent-review) covers how to choose between these decisions.

**Wemux does not merge branches.** Done is a task status, not a merge. After accepting the work, open the branch in your Git provider, create a pull request, and review and merge as normal under your team's branch protection, required checks, and code ownership rules. If a linked pull request is merged externally, Wemux can sync the merged state and mark the task Done. Wemux provides the review surface and the evidence; your Git and CI workflow still ship the code.

Merge one branch at a time. Two branches can each pass their own tests and still conflict once combined. Merge the first, re-run the test suite on the updated base, then merge the next. The [review results guide](/docs/en/docs/guides/review-results) remains the reference for logs, branches, and artifacts; where it lists legacy action labels such as **Approve** or **Request Changes**, prefer the status-based flow described here.

## Common failure modes

| Symptom | Likely cause | What to do |
|---|---|---|
| Task cannot start or the runtime is unavailable | The chosen node does not have that runtime installed, authenticated, or detected | Check the node's **Runtime Environments** panel, install or sign in to the runtime on that machine, or choose a capable worker |
| Task fails at the model step | No model profile selected, or model credentials not configured on the worker | Configure the model on the worker side and select it as the Bot's **Preferred Model** or per-run **Model** |
| Node shows offline | The machine is asleep, the worker service is stopped, or it cannot reach the control plane | Wake the machine and check the worker service and network; if the run has already failed or been lost, Retry once the node is online |
| Two tasks conflict | Tasks touched the same files, port, or database — or ran in original-dir mode | Sequence the overlapping tasks, keep parallel tasks on disjoint paths, and use worktree mode |
| Tasks sit queued | The worker's **Max Concurrency** (default 5) is already fully used | Wait for a slot, reduce tasks in flight, add a node, or adjust Max Concurrency when the machine has headroom |
| A task is Done but nothing merged | Done is a task status; Wemux does not merge branches | Open the branch in your Git provider and merge through your normal pull request flow |
| Reviews pile up | More tasks are completing than the team can inspect | Reduce tasks in flight; parallel speed is bounded by review capacity |
| A bad change reaches the branch | The worktree was treated as a security boundary | A worktree isolates changes and branches, not people or processes; use least-privilege accounts, containers, or VMs for untrusted code |

More first-line fixes are in the [common issues guide](/docs/en/docs/troubleshooting/common-issues).

## FAQ

### Can Wemux run Claude Code and Codex at the same time?

Yes. OpenCode, Claude Code, Codex, and Pi are available runtimes. Each task runs on the runtime selected for its workspace or session, on a node where that runtime is available and authenticated, in its own worktree and branch when the project is a Git repository in worktree mode. Run them side by side by giving different tasks different Bots, workspaces, or per-run runtime choices.

### Does Wemux include model keys?

No. Model access is bring-your-own-keys for every runtime, including OpenCode. Credentials are configured on the worker side and stay on the node; Wemux ships no built-in API keys. Hosted model gateway services, where offered, are separate commercial services.

### Is a Git worktree a security boundary?

No. A worktree is code and branch isolation. It keeps one task's changes apart from the mainline and from other tasks, but it is not a network, process, or permission sandbox. Runtimes run under the OS user and credentials on the node. For untrusted code, use a least-privilege account, a container or VM, and revocable credentials. And remember that worktree isolation only applies to Git projects in worktree mode; original-dir mode shares the original directory, and non-Git projects have no worktree or branch.

### Do I need three separate machines?

No. One node can host several runtimes and run multiple tasks. Its worker defaults to a **Max Concurrency** of 5 and queues tasks beyond that; you can change the limit in the Worker console under **Connection Settings → Base Configuration → Max Concurrency** (minimum 1). Real throughput also depends on the machine's resources and the runtimes in use. More nodes help when you want to distribute load, isolate environments, or keep credentials on specific machines.

### Which runtime should my team choose?

There is no universal ranking. Start with the accounts and model access you already have, the runtimes your engineers already trust, and the task at hand. Wemux lets you use more than one in the same workspace, so you can evaluate them on real repository work instead of a demo.

## Next steps

Start with two parallel tasks on one repository: a small docs or test change on one runtime, and one contained feature or bug fix on another. Once both return reviewable evidence and the merge path feels calm, add a third runtime and more tasks.

- [Manage multiple AI coding agents and human tasks](/blog/manage-multiple-ai-coding-agents-and-human-tasks) — the operating cadence behind parallel work.
- [Manage multiple AI coding agents](/use-cases/manage-multiple-ai-coding-agents) — the multi-agent orchestration use case.
- [Wemux vs Claude Code](/compare/wemux-vs-claude-code) and [Wemux vs Codex](/compare/wemux-vs-codex) — how the control plane fits around each runtime.
- [Move files and open a remote terminal across nodes](/blog/cross-node-file-transfer-and-remote-terminal) — when the result needs to move to another machine.
- [Human-in-the-loop AI agent review](/blog/human-in-the-loop-ai-agent-review) — how to inspect evidence and decide before merge.
- [Workers](/docs/en/docs/core-concepts/workers) — what a node is and what it runs.

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**
