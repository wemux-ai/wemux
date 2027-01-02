# Human-in-the-Loop AI Agent Review: How Approval Before Merge Works

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**

Human-in-the-loop review keeps a person accountable for what AI agents ship. Each agent works in an isolated Git worktree and returns logs, a branch, and artifacts. A reviewer accepts work by moving the task to Done, comments to request changes, retries a failed run, or cancels a queued task. Merges happen in your Git provider.

The harder AI coding gets, the less useful "just trust the agent" becomes as a control strategy. An agent that can edit files, run tests, and commit to a branch is doing real delivery work. That is exactly why the handoff point needs an explicit structure: what evidence comes back, who inspects it, how a reviewer expresses a decision, and where the data lives.

Wemux treats human-in-the-loop review as an architecture, not a confirmation dialog. This guide explains how the review loop works in the current console: evidence comes back with the task, acceptance is a status decision, feedback travels through task comments that mention the Bot or through task chat, and merging stays in your Git provider. It also covers the evidence to inspect, how to vary review depth by risk, and what self-hosting does — and does not — change about control.

> **A note on terms.** A **task** is the unit of work with a description and acceptance criteria. A **node** (or **worker**) is the machine that executes it. The **control plane** plans, routes, and records work but does not execute repository code. A **worktree** is a separate Git checkout on its own task branch, not a security sandbox.

## The short answer

Autonomous execution is not merge authority. In Wemux, an agent works inside a task boundary and, for a Git project in worktree mode, a separate Git branch. The person reviewing the result still owns the decision to accept it.

The review surface has three parts: **isolation** (each task runs in its own Git worktree and task branch by default for Git projects), **evidence** (execution logs, branch details, artifacts, task comments, and per-round activity records come back with the task), and **decision** (a person accepts the work, sends it back with feedback, retries a failed, lost, or canceled run, or cancels a remote run that has not started).

Two boundaries keep this honest:

- **Approval is a status decision, not a separate approval object.** The current console has no separate **Approve** button. You accept work by moving the task to **Done** (a linked pull request that is merged can also sync the task to Done). The confirmation prompt that appears when a run succeeds is a reminder, not an approval record.
- **Wemux does not merge and does not enforce a merge gate.** Done is a task status. Merging happens in your Git provider under your branch protection, required checks, and review rules. "Approval before merge" is a team policy that Wemux supports with evidence and status; if you need it enforced, enforce it in the Git provider.

## Why "trust the agent" is not a review policy

A policy has to answer five questions:

1. **What is the agent allowed to do without asking?** Within a task, the runtime executes commands and tests autonomously. Wemux does not prompt a person to approve every command by default. Codex and Claude Code offer their own configurable approval or permission modes, and certain sensitive tool categories have separate confirmations, but the delivery checkpoint is the task.
2. **What must come back for a human to judge?** Not a claim that it is done, but the diff, the logs, the tests, and any artifacts.
3. **Who decides, and how is the decision recorded?** A person inspects the task and changes its status. The task status is the record of acceptance — there is no separate approval signature.
4. **What must be inspected before that decision?** The evidence should match the task's acceptance criteria, and the reviewer should know where to look for gaps.
5. **When does the work actually ship?** Only after a person accepts it, and only through the team's normal Git and CI path.

Without this structure, review collapses into one of two failure modes. Either the reviewer rubber-stamps output they did not inspect, or every task waits in a pile because nobody defined what good looks like. Clear evidence and explicit decisions prevent both.

## The review loop, step by step

```text
Task intake → Choose worker, Bot, model → Worker executes in isolated Git worktree → Evidence returns + confirmation prompt → Human review
                                                                                                          ↳ Send feedback / Retry / Cancel → merge in Git provider
```

The task statuses you move through during review are **Backlog**, **Todo**, **In Progress**, **In Review**, **Done**, and **Blocked**. A **Cancelled** status exists in the data model and can be set through the MCP task tools, but the task view does not offer a task-level Cancel action; the Cancel action described below belongs to a remote run on the **Execution** page. Here is how work moves through the main states.

1. **Define the task.** A useful task has a **Title**, a **Description**, an assignee, and **Acceptance Criteria** that a reviewer can check. Scope boundaries — what is explicitly not part of the task — keep branches from growing sideways.
2. **Choose where and how it runs.** When creating the workspace or task workspace, select the **Worker** (node), **Coding Bot**, and **Model**; these can also be overridden from the node / Coding Bot / Model selectors at the bottom of a workspace session. Bot-level and global defaults fill in what you leave open. The node must have the repository, environment, and runtime the task needs.
3. **Execute on the worker.** For a Git repository in the default **worktree** workspace mode, the worker creates an isolated Git worktree with its own task branch, runs the agent runtime with your credentials on that machine, executes commands and tests, and commits changes to the task branch. The control plane coordinates and records the work; it does not run your code. Two settings remove that isolation: **original-dir** mode runs tasks in the original directory on task branches, and a non-Git project has no worktree or branch.
4. **The run succeeds and prompts a human.** A successful run moves the task to **In Review** and flags it as waiting for human confirmation (the interface shows "Bot is waiting for your confirmation"). This is a reminder to review, not an acceptance. The **Confirm** action (确认继续) only clears the reminder flag; it does not move the task to Done and does not merge anything. Opening the task in Kanban also clears the flag.
5. **Inspect the evidence against the acceptance criteria.** Read the diff and logs, not just the summary. The next section lists what to check.
6. **Decide.** Accept the work by moving the task to **Done** (a linked pull request that is merged can also sync the task to Done). If it needs revision, leave specific feedback in the task comments mentioning the Bot, or send a message in task chat, so it keeps working. For a failed or canceled Bot run, **Retry** in the task's execution log re-queues that round to continue the task. On the **Execution** page, a failed, lost, or canceled remote run can be re-queued with **Retry**, and a remote run that is queued, assigned, or preparing can be abandoned with **Cancel**. The next section explains each decision; a note after the table explains why **Take Over** is not one of them.
7. **Merge in your Git provider.** Wemux does not merge branches. After you accept the work, open the branch in your Git provider, create a pull request, and review and merge as normal. If a linked pull request is merged in the Git provider, Wemux can sync the merged state and mark the task Done.

Two practical notes. First, the merge step is the only step that ships code, and it lives outside Wemux's task status. Second, the pull-request Review area in the console can start an AI review or open the workspace, but it is not an approval or merge button either.

## Four decisions a reviewer makes

The current console does not provide separate **Approve** or **Request Changes** buttons in the task view. The four decisions are still real; they are expressed through task status, comments, task chat, the execution log, and the distributed-run actions on the **Execution** page. Some older pages and guides still describe that earlier interface; where they do, prefer the status-based flow below.

| Decision | How to do it in the current console | Choose it when | What happens next |
|---|---|---|---|
| **Accept** | After inspecting the evidence, change the task status to **Done** (status control or Kanban board). A linked pull request that is merged also syncs the task to Done | The diff is in scope, tests pass, and the evidence meets the acceptance criteria | The task is marked **Done**. Wemux does not merge; merging stays in your Git provider |
| **Send back with feedback** | Leave specific feedback in task comments mentioning the Bot, or send a message in task chat | The work is incomplete, off-scope, or needs a concrete change you can describe | The Bot continues on the task with your feedback, and the result comes back for review. There is no Request Changes button, and an ordinary comment that does not mention the Bot does not wake it |
| **Retry** | In the task's execution log, use **Retry** on a failed or canceled Bot run. On the **Execution** page, re-queue a failed, lost, or canceled remote run with **Retry** | A Bot run failed or was canceled, or a remote run failed, was lost, or was canceled | The run is re-queued to continue the same task with the same instructions. Retry cannot attach new instructions: to change scope, edit the task or send a new message. Retry is not the path for a finished task that simply needs edits |
| **Cancel** | In the **Execution** page's distributed-task details, use **Cancel** while a remote run is queued, assigned, or preparing | The remote run is no longer needed, or was started with the wrong scope and should be replaced | The distributed run is marked cancelled and the task returns to **To Do**; nothing is accepted or merged. Cancel is not available while the run is executing or syncing back |

**Take Over is not a review decision.** It sits next to Cancel and Retry in the Execution page's distributed-task details, and it is an execution-routing recovery action: it hands a remote task back to the primary node (the control-plane node), which re-queues it to run there. It is disabled while a task is executing, syncing back, or completed, so it cannot stop an agent mid-run, and it does not hand the work to a person. To finish a change yourself, inspect the branch and edit it in your own environment.

A simple way to choose: if the work is right, move it to **Done**. If the Bot finished but the result needs changes, comment mentioning the Bot or send a message in task chat. If a Bot run failed or was canceled, **Retry** it from the task's execution log; if a remote run failed, was lost, or was canceled, re-queue it with **Retry** on the **Execution** page. If a remote run is still queued, assigned, or preparing and you no longer need it, **Cancel** it there.

## Evidence to inspect before accepting

The task view brings several kinds of evidence together. Each answers a different question.

| Evidence | What to look at | What it tells you |
|---|---|---|
| **Execution logs** | Commands run, compiler output, test results, warnings, errors | What actually executed, and whether verification really ran |
| **Branch details** (Git projects in worktree mode) | Branch name, commits, files changed, lines added and removed | The scope and shape of the change |
| **Artifacts** | Build packages, test reports, screenshots, generated documentation | The outputs the task produced, when applicable |
| **Task comments and task chat** | The feedback left for the Bot, its replies, and the conversation around the task | What was asked, what was clarified, and whether the Bot addressed the feedback |
| **Per-round activity records** | Each Bot run or execution round, its status, and any retry or cancellation | Whether the current result came from the original run or a retry, and what was canceled |
| **Acceptance criteria** | The original definition of done | The standard the evidence must be measured against |

Treat any summary the agent writes as an orientation aid, not as proof. Two practical checks catch most problems: does the diff stay inside the task's scope, and do the logs show the tests you actually wanted passing?

A review checklist that works for most tasks:

- [ ] **Scope:** the changed files belong to this task; there are no unrelated edits, debug leftovers, or committed secrets.
- [ ] **Acceptance criteria:** each criterion is met and can be pointed to in the diff, logs, or artifacts.
- [ ] **Verification:** the relevant tests or checks ran, and the logs show the result; if something could not be verified, note it in the task comments before accepting.
- [ ] **Risk surface:** a change to authentication, payments, permissions, migrations, or infrastructure has an owner and a rollback plan.
- [ ] **Artifacts:** screenshots or reports exist where the task claims a visible or build output.
- [ ] **Merge readiness:** the branch is ready for your Git provider: CI passes, required approvals are in place, and the pull request description matches the diff.

## Risk-tiered review depth

Not every change deserves the same scrutiny. The review checkpoint stays the same; the depth of review varies with risk. The tiers below are a **team policy suggestion**, not a built-in Wemux feature. The documented review flow does not classify tasks or approve them for you; people decide which tier a change belongs to and whether to escalate.

| Tier | Typical changes | Suggested handling |
|---|---|---|
| **Low** | Documentation, copy fixes, test-only changes, a small change behind a disabled flag | One reviewer checks scope and CI; keep the review short |
| **Medium** | Normal product changes, caching, prompt or model configuration, auto-update behavior | One careful reviewer reads the diff and tests, and confirms the rollback path |
| **High** | Authentication, payments, data migrations, permission changes, infrastructure, secret handling | Two reviewers including the owning engineer, an explicit rollback or migration plan, and post-merge monitoring |

The tier should influence how long a review takes and who must participate, not whether a review happens. A documentation typo and a permissions rewrite can both be accepted by a person; they should not be accepted on the same evidence or at the same depth. For high-risk changes, encode the tier in your Git provider's branch protection and required-review rules so it is enforced at merge time, not just remembered by reviewers.

## Where the human control sits in a self-hosted setup

Self-hosting changes where the control plane and data live. It does not change the review model, and it is not the same thing as running a local node. Self-hosting is about owning the server and storage; a local node is about which machine executes the code. Teams can self-host the control plane while still using local nodes, private servers, or an optional self-hosted cloud-node runtime.

| Question | What the current documentation and console show |
|---|---|
| **Who executes code?** | The worker on the node, in an isolated Git worktree for Git projects in worktree mode. The control plane never executes your repository code. |
| **Where do model keys live?** | On the worker side, configured with your own credentials (BYOK) for every runtime, including OpenCode. Keys stay on the node, and no built-in API keys ship with Wemux. |
| **Where do the control plane and data live?** | The Apache-2.0 community edition can self-host the control plane, workers, and web console on infrastructure you control. It uses your own PostgreSQL and S3-compatible object storage for uploads, Drive, and relay transfers; the default production stack uses RustFS, and R2 or MinIO are alternatives. LAN Direct transfers do not depend on object storage. An optional self-hosted cloud-node runtime (OpenSandbox, docker-cli, or ascii-box) is included but off by default in production; enabling it requires `WEMUX_MANAGED_CLOUD_ENABLED=1` and a configured provider. |
| **What still leaves a self-hosted instance?** | Anonymous aggregate usage reporting is on by default. The first report is sent about 45 seconds after startup, then every 24 hours. The payload contains the schema version, a random install ID, a timestamp, the Wemux version, operating system, deployment mode when explicitly configured, and five cumulative counters (users, teams, tasks, conversations, and agent runs). The public schema excludes repository names, task titles, session content, usernames, emails, IP addresses, code, diffs, file contents, model keys, and credentials. Disable it with `WEMUX_USAGE_REPORTING_DISABLED=1` (or `true`), or redirect it to your own endpoint with `WEMUX_USAGE_REPORTING_ENDPOINT`. Internal product telemetry stays in your PostgreSQL database. |
| **What remains commercial?** | The hosted model gateway, the official hosted cloud-node pool, billing and credits, and partner systems are separate commercial services not included in the open-source repository. Official cloud nodes are optional. |

The useful way to read this: self-hosting puts the control plane, the task record, and the review evidence on infrastructure you control. It does not mean the model runs on your machine — inference happens at your model provider — and it does not mean every packet stays local. The anonymous usage report is disclosed, documented, and can be turned off. Teams with stricter network policies should read the telemetry and self-hosting documentation before deployment.

## What human-in-the-loop review does not solve

Honest limits are part of a review architecture:

- **It does not guarantee that the agent is correct.** A reviewer can miss things, and acceptance is a human judgment based on the evidence available at the time.
- **A Git worktree is not a security sandbox.** It isolates changes and branches, and only for Git projects running in worktree mode. It does not isolate the process, network, or file system. The agent runs under the worker's OS user. For untrusted code or sensitive repositories, use a least-privilege account, a container or virtual machine, network restrictions, and credentials you can revoke. Avoid original-dir mode for parallel or untrusted work.
- **It does not enforce approval before merge.** Wemux does not block a merge, does not merge for you, and does not keep a separate signed approval. Done is a task status. If your team requires "no merge without human approval," configure branch protection, required pull-request reviews, and required status checks in your Git provider.
- **It does not replace code review, CI, or branch protection.** Wemux is the task-level evidence and status layer inside the delivery flow. Your Git provider and CI remain the enforcement points that decide what reaches the main branch.
- **It does not approve every command.** The documented human checkpoint is at task delivery. Within a task the runtime executes autonomously; Codex and Claude Code can be configured with their own approval or permission modes, and certain sensitive tool categories have separate confirmations, but per-command human approval is not the default.
- **It is not an automatic risk classifier.** The risk tiers above are a suggested team policy. The documented flow does not quietly label a task "low risk" and skip the person.
- **It is not a compliance certification.** This article describes how the workflow operates; it does not claim certifications that Wemux has not published.

## FAQ

### Is human-in-the-loop the same as manual approval for every command?

No. In Wemux, the documented review checkpoint is at task delivery. The agent works autonomously inside the task using the node's credentials, and a person reviews the logs, branch, and artifacts before accepting the result. Codex and Claude Code offer their own configurable approval or permission modes, and certain sensitive tools have separate confirmations, but Wemux does not prompt for every command by default.

### Can we self-host the review flow?

Yes. The Apache-2.0 community edition can be self-hosted, including the control plane, workers, and web console. You need your own PostgreSQL and S3-compatible object storage for uploads, Drive, and relay transfers. An optional self-hosted cloud-node runtime is included but off by default in production; official hosted cloud nodes are a separate commercial service.

### Where are model keys stored?

On the worker node. Model access is BYOK for every runtime, including OpenCode; keys are configured on the worker side, do not leave the node, and Wemux ships no built-in API keys.

### Does Wemux replace CI or branch protection?

No. Wemux is a task-level evidence and status layer. Marking a task Done accepts the work; it does not enforce a merge gate. Required checks, branch protection, and required reviews continue to be enforced by your existing Git and CI setup. If you need approval-before-merge to be mandatory, put that rule in branch protection.

### Does approval merge the branch automatically?

No. Wemux does not perform merges. After accepting the work by moving the task to Done, open the branch in your Git provider, create a pull request, and merge it through your normal process. If a linked pull request is merged in the Git provider, Wemux can sync the merged state and mark the task Done.

### Is a Git worktree a security boundary?

No. A worktree isolates code changes and branches for review, and only in worktree mode for Git projects. It is not a network, process, or permission sandbox. Run agents with the least privilege they need and use containers or virtual machines when stronger isolation is required. Original-dir mode shares the original directory, and non-Git projects have no worktree or branch.

## Next steps

Pick one repository and make the review checkpoint explicit for a week: define acceptance criteria for every task, read the diff before moving it to Done, and leave specific feedback when the Bot needs to revise. The goal is not slower delivery; it is delivery you can explain.

- [Review results](/docs/en/docs/guides/review-results) — the public guide to execution logs, branch details, and artifacts.
- [Execution flow](/docs/en/docs/core-concepts/execution-flow) — how a task moves from intake to delivery.
- [Workers](/docs/en/docs/core-concepts/workers) — where code actually runs.
- [Self-hosted AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os) — what self-hosting covers.
- [AI coding delivery](/use-cases/ai-coding-delivery) — the delivery model around agents.
- [Manage multiple AI coding agents and human tasks](/blog/manage-multiple-ai-coding-agents-and-human-tasks) — an operating cadence for parallel work.
- [AI-native organization OS rollout path](/blog/ai-native-organization-os-rollout-path) — how review fits into a staged rollout.
- [Wemux vs Devin](/compare/wemux-vs-devin) — human control in context.
- [Run Claude Code, Codex, and OpenCode in parallel](/blog/run-claude-code-and-codex-in-parallel) and [move files and open a remote terminal across nodes](/blog/cross-node-file-transfer-and-remote-terminal) — the workflows that feed this review checkpoint.

**Your agents do the work. You make the call.**
