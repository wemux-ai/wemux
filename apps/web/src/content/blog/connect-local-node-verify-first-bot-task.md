# Connect a Local Node and Verify Your First Bot Task

Pairing a worker is only half of the setup. The real proof is one small task that moves from a Bot through the control plane to your local node and comes back as reviewable evidence: logs, a branch, and a diff a person can inspect.

This guide is a practical checklist for that first loop. It uses the public install and task docs, and it treats pairing, routing, and review as steps to verify rather than assumptions.

## What you need before you start

- A machine you control with the repository, Git, and the runtime environment the task needs.
- Access to a Wemux control plane.
- A worker installed on the local machine, with an agent runtime and model configuration ready on that worker.
- A project and a Bot to run the task.

Check the [installation guide](/docs/en/docs/getting-started/installation) for current Node.js, Git, and runtime requirements. For model setup, see [OpenCode setup](/docs/en/docs/configuration/opencode) and [model selection](/docs/en/docs/configuration/models).

## Step 1: Pair the local worker node

1. Open the **Execution** page in Wemux, create an executor, and generate a connect command for a local machine.
2. Run the generated command on the target machine. The public [worker install path](/docs/worker-install) walks through the flow.
3. If you use the manual path, start the worker daemon, open the local Worker Console at `http://127.0.0.1:48121`, and enter the pairing code. See [pair a worker](/docs/en/docs/guides/pair-worker).
4. Confirm the executor appears paired or online in Execution. With the CLI, `wemux worker status` and `wemux node list` can help confirm the worker and visible nodes ([CLI reference](/docs/en/docs/guides/cli-reference)).

Do not rely on a browser session alone as proof that a node is ready. Confirm the executor state on the Execution page before routing work. If the node stays offline, check that the daemon is running, the machine can reach the control plane, and the pairing code is fresh. See [common issues](/docs/en/docs/troubleshooting/common-issues).

## Step 2: Prepare the project and Bot

- **Project.** Select or create a project with the repository URL and default branch the task should use. See [manage projects](/docs/en/docs/guides/manage-projects).
- **Bot.** Select or create a Bot for this verification. A Bot is the user-facing agent profile that receives work; some runtime and API docs still call it an agent.
- **Runtime and model.** Confirm the local node has the runtime installed and the model keys configured on the worker. Keep credentials on the worker, not in the task text.

For the first test, keep the setup intentionally small: one repository, one Bot, one local worker.

## Step 3: Create a small first task

Pick a low-risk task with an obvious definition of done, such as updating a README section, adding one focused test, or fixing a small bug.

1. Open the project **Kanban** board and choose **New Task**.
2. Write a clear title, description, acceptance criteria, and scope boundaries. See [create a task](/docs/en/docs/guides/create-task).
3. Choose **Execute Task** when you are ready to dispatch, or **New Requirement** to place it on the backlog first. See [tasks](/docs/en/docs/core-concepts/tasks).
4. Select your local worker explicitly as the executor for this verification instead of relying on the default selection.
5. Create the task and open its detail view.

## Step 4: Verify the result, not just the status

A task reaching the review column is not enough on its own. Check the evidence:

- The task record identifies the local worker or executor that ran it.
- Execution logs show the actual run.
- A branch, commits, changed files, and a diff are present.
- Test results, artifacts, or review notes match the acceptance criteria.
- The task is waiting for a human decision before merge.

Inspect the logs and branch details using the [review results guide](/docs/en/docs/guides/review-results). If something is missing, request changes, retry, or take over instead of approving on status alone.

## Step 5: Close the loop

After the result looks right, approve it or request changes with specific feedback. Merging remains a human decision through your normal Git review flow. Then write down what you verified: which worker ran the task, where logs and branches appeared, and what the review step required.

That small loop is the baseline for adding more Bots or more workers later. For the broader operating model, see [self-host an AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os) and [local node use case](/use-cases/local-node).

## Quick verification checklist

- Local node shows paired or online in Execution.
- Task explicitly identifies the local worker.
- Logs show the run and any commands or errors.
- Branch, diff, and artifacts are present.
- A person reviewed the result against the acceptance criteria.

## Troubleshooting quick checks

- **Worker shows offline:** confirm the daemon is running and the machine can reach the control plane.
- **Task never starts:** confirm the task was dispatched and routed to the local node you selected.
- **Runtime or model failure:** verify the runtime is installed and model credentials are configured on the worker.
- **No branch or diff:** inspect the execution logs and review output, then retry or take over with clearer instructions.

For more symptom-based fixes, see [common issues](/docs/en/docs/troubleshooting/common-issues).

## FAQ

### Does connecting a local node replace the need to review the task?

No. Connecting a node only makes execution capacity available. A person still reviews the logs, branch, and diff before merge.

### Where should model keys be configured?

On the worker for the runtime you use. They should not be pasted into task descriptions or treated as part of the shared task record.

### What should the first Bot task be?

Choose something small, real, and easy to judge against acceptance criteria. The goal is to verify pairing, routing, execution evidence, and review before increasing complexity.

## Next steps

Start with one repository, one local node, and one well-scoped task. Expand only after the review path holds.

- [Install a worker](/docs/worker-install)
- [Pair a worker](/docs/en/docs/guides/pair-worker)
- [Review results](/docs/en/docs/guides/review-results)
- [Local node use case](/use-cases/local-node)
- [Self-hosted AI-native organization OS](/use-cases/self-hosted-ai-native-organization-os)
- [Download the desktop app](/download)
