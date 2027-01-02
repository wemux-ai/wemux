# Run your team and agents on one AI-native organization OS

Your team and your agents can work in one system: projects, tasks, agent sessions, and documents shared in one place, not scattered across tools. Wemux is the AI-native organization OS for teams that want to plan work on a distributed kanban board, command agent teams, route workers, track execution, and review results across teams, projects, and organizations.

## Who this use case is for

This page is for teams that already use AI agents for real work and have started to feel the coordination cost. The agents can produce useful output, but the work around them is spread across chat threads, personal machines, and ad hoc handoffs.

Typical signs:

- Tasks live in chat messages instead of a shared queue with priorities and status.
- Long jobs stop when one person's computer goes offline.
- Nobody can quickly tell which agent session is current, which worker ran it, or which result is waiting for review.
- Results arrive without unified logs, artifacts, or a clear approval step.

If that sounds familiar, the gap is not a smarter model. The gap is the operating layer around the agents.

## What an AI operating system for teams needs to do

An AI operating system for teams is less about generating output and more about keeping work organized from intake to approval. In practice, that means five jobs:

1. **Plan.** Capture work as tasks on a board that the whole team can see, with priorities and status that persist over time.
2. **Assign.** Give each kind of work to an agent configured for it, instead of one assistant doing everything.
3. **Route.** Send execution to an online machine that fits the job.
4. **Track.** Keep sessions, logs, branches, and artifacts visible while work is running.
5. **Review.** Bring results back to a human who confirms, retries, redirects, or takes over.

Wemux is built around this loop: humans direct, agents execute, and key results come back for approval.

## How multi-agent team workflows run in Wemux

### 1. Plan tasks on a distributed kanban board

Work starts as a task, not as a private conversation. The kanban board keeps tasks, status, and collaboration visible to the team, so priorities do not depend on who last read a chat thread.

### 2. Command agent teams with dedicated roles

Wemux lets you configure dedicated agents for each kind of work:

- **Developer Agent**: builds features, fixes bugs, and prepares patches.
- **Tester Agent**: runs environments, inspects browsers, and logs issues.
- **Reviewer Agent**: reviews changes, flags risks, and produces checklists.
- **Doc Writer Agent**: updates docs, release notes, and change summaries.
- **Researcher Agent**: researches options, competitors, and supporting materials.
- **Operator Agent**: supports launches, operations, growth, and recurring workflows.

A single workspace can hold a main session and related sessions, such as a reviewer fork or tester and docs subagents, so the team can see how the pieces of one task relate to each other.

### 3. Route work to the right worker

Agents can keep running on your Mac, in the cloud, or on a private server. Workers can run on your main machine, a cloud server, a spare computer, a team machine, or a home server, and any online worker becomes schedulable execution capacity.

That makes it practical to run long jobs on cloud machines, keep private repos on local hardware, and send shared tasks to team workers. For setup, see [how to install a Wemux worker](/docs/worker-install).

### 4. Track execution in one control plane

The global work status view keeps kanban tasks, agent sessions, worker nodes, branch isolation, and human approvals in one control plane. Humans see the process and keep final judgment.

### 5. Accept, send back, or retry

AI-generated code runs in temporary isolated branches, so it does not directly contaminate the mainline repository. Every code delivery still needs human acceptance: a reviewer moves the task to Done to accept it, and merging stays in your Git provider. If work starts drifting, a person can send feedback in task comments mentioning the Bot or in task chat, retry a failed run, or switch the assigned agent.

From mobile, you can create tasks, assign agents, inspect logs, track status, review results, send feedback, and retry failed runs while away from your desk.

## Beyond software development

Development is the first workflow, not the only one. The same board-driven process of kanban, agents, and execution workers can support other knowledge work:

- **Software development**: requirements, bugs, refactors, testing, and review.
- **Product planning**: ideas, PRDs, UI/UX work, and user feedback.
- **Content writing**: docs, blogs, release notes, and research summaries.
- **Operations**: launch checklists, growth experiments, and customer feedback triage.

## Open source and self-hosted

Wemux is open source under the Apache-2.0 license. The control plane, execution nodes, workspaces, chat, and channel integrations are fully self-hostable, model keys stay on your machines, and code runs in your own repositories. You can configure OpenCode, Claude Code, or Codex runtimes on your own machines. The community edition is free to self-host. The source is on [GitHub](https://github.com/wemux-ai/wemux).

## Related reading

- [Manage multiple AI coding agents without losing delivery control](/use-cases/manage-multiple-ai-coding-agents)
- [AI coding workflow for remote teams](/use-cases/ai-coding-workflow-for-remote-teams)
- [AI chat vs AI delivery](/compare/ai-chat-vs-ai-delivery)
- [What is an AI-native organization operating system?](/blog/what-is-an-ai-native-organization-os)
- [AI-native organization OS topic hub](/topics/ai-native-organization-os)
- [Multi-agent orchestration topic](/topics/multi-agent-orchestration)
- [AI coding delivery stack](/blog/from-ai-demo-to-ai-delivery-stack)
- [best AI coding platform for teams](/compare/best-ai-coding-platform-for-teams)

## FAQ

### Does Wemux replace the AI tools we already use?

No. Wemux organizes tasks, agents, workers, logs, and approvals into one workflow while still letting you connect different agents or models.

### Is an AI-native organization OS only for software teams?

No. Development is the first workflow, but writing, research, testing, operations, launch checklists, and feedback triage can use the same board-driven process.

### Do agents make the final decision?

No. Agents execute and produce results, but accepting work (moving it to Done), sending it back with feedback, retrying failed runs, and canceling queued remote runs stay under human control.

## Next steps

Start with one real task and one worker, then add more agents and machines as the workflow proves itself.

- [Download the desktop app](/download)
- [Install a worker](/docs/worker-install)
- [See pricing](/pricing)
