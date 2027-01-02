# How to Connect a Local Node and Verify Your First Bot Task

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**

To connect a local node for AI agents in Wemux, generate a connect command in the console, run it on the machine you control, confirm the node is online, and route a small task to it. Verification means the task returns logs, a Git branch, and a review path you can inspect.

This walkthrough covers each step, including the model setup that is easy to miss, and shows what to check before you call the first Bot task verified.

> **A note on terms.** Wemux's public documentation mostly says agent for the AI worker and worker, executor, or node for the machine that runs a task; newer pages on wemux.ai use Bot. This guide uses Bot for the AI worker and local node (worker in the docs) for the machine you connect. Button and status labels are quoted as the public docs show them.

## What you need before you start

1. **A Wemux control plane.** Use the web console at [wemux.ai](https://wemux.ai/) or self-host Wemux from the [Apache-2.0 repository](https://github.com/wemux-ai/wemux). To run the open-source stack locally, the repository's Quick Start lists Node.js 20+, pnpm 10+, and Docker for Postgres:

   ```bash
   git clone https://github.com/wemux-ai/wemux.git
   cd wemux
   pnpm install
   pnpm dev:infra:up
   cp .env.development.local.example .env.development.local
   # edit DATABASE_URL / OBJECT_STORAGE_* to match your setup
   pnpm dev:server    # API on :8989
   pnpm dev:client    # web console
   ```

   For a production-style setup, follow the [self-hosting guide](https://github.com/wemux-ai/wemux/blob/main/docs/SELF-HOSTING.md). For this first run, the browser console is enough; a desktop app is not required.

2. **A machine to connect as your local node (worker).** The installation guide lists Node.js 22+, Git, and OpenCode as prerequisites for the worker. macOS and Linux are the recommended local targets; the Worker Install page marks native Windows as limited support and recommends WSL or a macOS/Linux target instead. You do not need a GPU: the repository FAQ says the node runs the agent command-line tool locally, while model inference happens at your model provider. Where the task executes and where the model runs are two different places.

3. **A model configured on the node.** Wemux uses bring-your-own-keys (BYOK). The repository README says model keys are configured on the node side and never leave it, and that no built-in API keys ship with Wemux. Configure a supported runtime on the node, then select the model in the console's model center. The self-hosting troubleshooting notes that an OpenCode task needs a model configured on the worker; without one, Wemux prompts you to configure it first.

4. **A project with a small, checkable task.** For verification, use a disposable repository or a tiny documentation change. You want to be able to read the result in a couple of minutes.

## Step 1: Generate a connect command in Wemux

In the Wemux console, open the **Execution** page and choose the option to add an executor: the [Worker Install guide](/docs/worker-install) shows `/execution` → **New Executor** → **Generate Connect Command**. Depending on your version, other public guides call the same step "Add Executor" or "Add Worker."

Choose **Local** or **Docker**. For Local, pick macOS/Linux or Windows first. The exact command is produced in that dialog. For a self-hosted macOS/Linux node, the documented shape is:

```bash
curl -fsSL https://<server>/install | bash -s -- \
  --pairing-code '<PAIRING_CODE>' \
  --server-url 'https://<server>'
```

Copy the complete generated command instead of assembling it by hand. Windows gets a generated PowerShell command, and Docker has its own install endpoint; both come from the same dialog.

Pairing codes expire after five minutes, so generate the command when you are ready to run it. If a code is rejected, generate a fresh one and check that it belongs to the right project.

**Expected result:** you have a complete generated command and a fresh pairing code for the machine you are about to connect.

## Step 2: Run the command on the machine you want to connect

Run the generated command on the target machine. According to the Worker Install guide, the installer downloads the worker build for your deployment, pairs the machine, registers a background service, and starts it. On macOS and Linux the service is set up with auto-restart and auto-update; the Docker path uses the container restart policy. The [Pair a Worker guide](/docs/en/docs/guides/pair-worker) describes the same pairing sequence for a manual worker install.

You can inspect the installed service with:

```bash
$HOME/.wemux-worker/bin/wemux service status
$HOME/.wemux-worker/bin/wemux service logs --follow
```

Pairing is a deliberate step: the machine joins because you ran a command containing a code generated in your console. Once pairing succeeds, the Worker Install page notes that old pairing codes are ignored, while later restarts can reuse the same connect command.

**Expected result:** the background service is running and the machine has completed pairing. If it does not show up in the console next, check the service status and logs first.

## Step 3: Confirm the node is online

Return to the console and refresh the executor list. The Worker Install guide's success checklist asks for the paired machine to show **online or paired**. The core concepts page describes four worker states:

| State | Meaning |
|---|---|
| Connected | The daemon is running and communicating with the control plane |
| Idle | Connected and ready to accept tasks |
| Busy | Executing a task |
| Offline | The daemon is not running or cannot be reached |

If you self-host, verify the control plane first. The repository's deployment notes use `/api/ready` as the readiness check: it should return HTTP 200 with `"ok": true`. The self-hosting guide also documents `/api/health` for basic health and `/api/health/detailed` for diagnostics.

```bash
curl -fsS https://<your-domain>/api/ready
```

For the local development stack, the API listens on port 8989.

**Expected result:** the paired machine appears in the executor list as online or paired, and when healthy it shows Connected or Idle rather than Offline.

If the machine does not appear, check the service status and logs on the node, confirm the node can reach the control plane over the network, and make sure the pairing code has not expired.

## Step 4: Create a small first Bot task

Now give the node something small enough to verify by reading. In your project's **Kanban** board, the [Create Your First Task guide](/docs/en/docs/getting-started/first-task) walks through the same dialog:

1. Click **New Task**.
2. Choose **Execute Task** to dispatch immediately, or **New Requirement** to add it to the backlog without execution. For verification, choose **Execute Task**.
3. Fill in a **Title**, a **Description** in plain language, and **Acceptance Criteria** that state what done looks like. Good first tasks are specific: a README correction with the expected wording, or a small test with the exact command that must pass.
4. Under execution options, choose **Specify Executor** and select the node you just connected rather than **Auto-select**. That way you know which machine ran the work.
5. Click **Create**. The task enters the queue and is dispatched to the node.

The documented task lifecycle is **Backlog → In Progress → Review → Done**, with **Cancelled** as the exit path. Work stops at **Review** for a person; it does not flow straight to done.

**Expected result:** the task leaves the backlog, is dispatched to the node you selected, and moves through In Progress toward Review.

## Step 5: Verify what came back

A task leaving the queue is not the same as verification passing. The Worker Install guide sets the bar in its success checklist: "The first task returns logs, branch output, and a review path." Open the task card in the **Review** column and check each item:

| Check | Where to look | What passing looks like |
|---|---|---|
| Node is online | Console node or executor list | Your machine shows online or paired |
| Task moved | Kanban board | Backlog → In Progress → Review |
| Logs exist | Task detail drawer, execution logs | Real terminal output: commands run, test results, errors if any |
| A branch exists | Branch details | A task branch, its commits, files changed, lines added and removed |
| Output is inspectable | Artifacts and execution logs | Files such as build output, test reports, screenshots, or docs when applicable, plus the execution logs and branch changes to inspect |
| A human decision happened | Review actions | You accepted the work by moving the task to Done, sent it back with feedback, retried a failed or canceled run, or canceled a queued remote run |

The Tasks concept page lists **Assigned Worker** as a task property: the executor machine handling the task. Together with the execution logs, branch details, and artifacts, that is how you confirm the work actually ran on the node you chose instead of assuming it did.

Logs, branch details, and artifacts are the evidence. Read them as an aid, not as approval: they show what ran and what changed, and the final call stays with a person.

If the work is good, move the task to **Done** using the status control or the Kanban board; a linked pull request that is merged can also sync the task to Done. The [review guide](/docs/en/docs/guides/review-results) then describes **Open Branch** to view the work in your Git provider, create a pull request, and review and merge as normal; the worktree is cleaned up afterward. There is no separate Approve button. If something is off, leave specific feedback in a task comment mentioning the Bot (`@Bot`) or send a message in task chat; an ordinary comment that does not mention the Bot does not wake it or change the task status. **Retry** re-runs a failed or canceled Bot run from the task execution log with the same instructions and cannot attach new instructions. To stop a queued, assigned, or preparing remote run, cancel it on the **Execution** page.

**Expected result:** you can read the logs, inspect the branch and changes, and record a human review decision. Those three pieces are the evidence that the first Bot task ran on your local node and came back reviewable.

### Where the task runs, and what comes back

The repository README states that tasks execute on your workers in isolated Git worktrees, and that only diffs, logs, and artifacts are reported back to the control plane. Agent runtimes run with your credentials on your machine, model keys stay on the worker, and the control plane never executes your code.

Keep three locations separate:

- **The local node** is where the task executes.
- **The control plane** coordinates tasks and keeps the review record. You can reach it through the browser console at wemux.ai, or run it on infrastructure you own by self-hosting. Self-hosting is about where the control plane and its data live; it is not a synonym for local task execution.
- **Model inference** happens at your model provider, as the repository FAQ notes, not necessarily on the node.

That is why the verification in Step 5 checks both the output and the machine it came from, rather than assuming one choice covers everything.

## First-run troubleshooting

| Symptom | What the public docs suggest |
|---|---|
| Pairing code not accepted | Codes expire after five minutes. Generate a new one, confirm it belongs to the right project, and check for typos or extra spaces. |
| Node shows offline | Confirm the worker service is running and that the machine can reach the control plane over the network. |
| Task is queued but the node stays idle | Confirm the node is paired to the right project and shows Connected or Idle, review its logs, and make sure a model is configured on it. |
| Task stays In Progress for too long | Read the execution logs, check the node's resources, and confirm the worker can reach the model provider. If a Bot run is stuck, cancel that run from the task execution log and retry it, or send corrected instructions in task comments mentioning the Bot (`@Bot`) or in task chat. |

## FAQ

### What counts as a verified first task?

Not a green status alone. The Worker Install checklist looks for three things back from the first task: logs, branch output, and a review path. You should be able to read what ran, inspect the branch and changes, and make a human review decision.

### Do I need a powerful machine or a GPU to connect a local node?

No. The repository FAQ says the node runs the agent command-line tool locally while model inference happens at your model provider, so an ordinary laptop or server can act as a node.

### What stays on the node, and what goes back to the control plane?

The repository README states that tasks execute on your workers in isolated Git worktrees, and only diffs, logs, and artifacts are reported back to the control plane. Agent runtimes use your credentials on your machine, and model keys stay on the worker.

### Do I need the desktop app?

No. wemux.ai's web console runs in the browser without a download, and self-hosted users can use the Web UI. This walkthrough uses the browser console only.

## What this guide does not claim

- **No remote desktop.** Connecting a node lets that machine receive and run tasks routed to it. It is not a remote desktop session, and nothing here describes controlling another screen.
- **No automatic enrollment.** The documented flow is explicit pairing with a generated connect command and code. Do not expect a machine to join just because Wemux is open in a browser or a client is installed.
- **No managed cloud capacity.** This walkthrough uses a machine you control as the execution node. Hosted or managed cloud capacity is outside its scope and is not part of what you verify here.
- **No frozen interface.** wemux.ai labels the product as Alpha with rapid iteration, so screens and labels may change. This walkthrough reflects the public docs and pages as of December 29, 2026.

## Further reading

- [Local node use case](/use-cases/local-node): why you would use a computer you control as an execution node, who it suits, and how it compares with other execution options.
- [Self-hosted AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os): what it means to run the control plane and its data on infrastructure you own.

## Next steps

- [Create your first task](/docs/en/docs/getting-started/first-task): the official step-by-step reference for the first task dialog.
- [Pair a worker](/docs/en/docs/guides/pair-worker): the manual pairing sequence and its troubleshooting table.
- [Install a worker](/docs/worker-install): the short path from connect command to first task, including Docker and Windows commands.
- [Run your team and agents on one AI-native organization OS](/use-cases/ai-native-organization-os): the bigger picture of managing a team, agent roles, tasks, and review in one system.
- [What is an AI-native organization OS?](/blog/what-is-an-ai-native-organization-os): the plain-language definition, if the terms are new to you.

**Your agents do the work. You make the call.** This software is helping build itself.
