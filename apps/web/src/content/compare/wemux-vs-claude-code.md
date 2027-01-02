# Wemux vs Claude Code: coding agent or orchestration layer?

## The short answer

Claude Code is a strong coding agent that now spans the terminal, IDE, desktop, web, and mobile. Wemux is not a rival coding agent. It is an open-source, runtime-agnostic control plane that can use Claude Code as one engine alongside Codex and OpenCode, route work across local nodes, private servers, and on-demand official cloud nodes, and keep human review central. Claude Code can be the engine; Wemux can be the orchestration and delivery layer around it.

## Where Claude Code is strong

Claude Code is no longer a terminal-only tool. According to the official [Claude Code overview](https://code.claude.com/docs/en/overview) and [platforms documentation](https://code.claude.com/docs/en/platforms), it runs as a terminal CLI, an IDE extension for VS Code and JetBrains, a desktop app, and on the web, with mobile access through the Claude iOS and Android apps. The official docs were checked 2027-01-01.

- **Cloud sessions on managed infrastructure.** Sessions can start from the browser at claude.ai/code, mobile, desktop, or the terminal. They run on Anthropic-managed infrastructure by default, and Team or Enterprise organizations can choose a self-hosted environment for cloud sessions. The `claude --cloud` and `--teleport` commands move work between terminal and cloud sessions.
- **Remote Control for local sessions.** From claude.ai/code or the Claude mobile app, Remote Control drives a session already running on the developer's machine. Execution and files stay local. Desktop also supports SSH sessions.
- **Projects and shared sessions.** Projects use one conversation to coordinate multiple cloud sessions, and cloud or Remote Control sessions can be shared by link. Scheduled tasks, GitHub Actions and GitLab CI integrations, Code Review, and Claude Tag for Team and Enterprise round out team workflows, per the official [Claude Code on the web documentation](https://code.claude.com/docs/en/claude-code-on-the-web).
- **One vendor-consistent runtime.** Claude Code is available across every surface listed above and carries Anthropic's models throughout. Teams standardized on Anthropic can adopt it broadly with little operational overhead.

## Where Wemux fits differently

Wemux does not try to beat Claude Code at coding. It addresses the coordination layer a team needs once several agents, machines, and reviewers are involved.

- **Claude Code as one configurable engine.** Wemux supports OpenCode, Claude Code, and Codex as configurable runtimes on its nodes. A team can run Claude Code with its own model keys, which stay on the node; see [model and runtime setup](/docs/en/docs/configuration/models). The same workspace can also route work to Codex or OpenCode, so a team is not locked to one runtime for every task.
- **Open-source, self-hostable control plane.** The Wemux community edition is Apache-2.0, including the control plane, workers, web console, and an optional self-hosted cloud node runtime. Claude Code cloud sessions run on Anthropic-managed infrastructure by default, with a self-hosted environment option on Team and Enterprise plans. Wemux's [self-hosted control plane](/use-cases/self-hosted-ai-native-organization-os) is open source end to end and is not tied to a single agent vendor.
- **Hybrid execution across nodes.** Wemux routes tasks to a [local node](/use-cases/local-node) on a Mac or Linux machine (Windows has limited native support, with WSL recommended), to private servers, or to official hosted cloud nodes started on demand from the node list. Cloud nodes stop after idle and start again when needed; managed compute is included by plan as described on [Pricing](/pricing).
- **Cross-node files and terminals.** Within the same user account or shared organization workspace, bots and Drive transfer files between nodes: direct LAN transfer is preferred, object-storage relay is the fallback, and size and SHA-256 are verified. From the unified node list, a remote terminal opens on any online node in one click, starting a stopped official cloud node first when needed, with reconnect and mobile shortcut keys.
- **Team delivery system.** Tasks live on a shared board with agent roles, isolated Git worktrees, logs, branches, and artifacts returned for [review workflow](/docs/en/docs/guides/review-results) decisions: accept the work by moving the task to Done, send it back with feedback (mention the Bot in a task comment or send a task-chat message), retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page. Shared workspaces add real-time collaboration, view, edit, and collaborate permissions, and group chat with agents. For teams comparing several agents at once, see [manage multiple AI coding agents](/use-cases/manage-multiple-ai-coding-agents).

## Side-by-side

| Dimension | Claude Code | Wemux |
| --- | --- | --- |
| Product shape | Anthropic coding agent across terminal, IDE, desktop, web, and mobile | Open-source control plane that orchestrates coding runtimes for team delivery |
| Open source and self-hosting | Commercial agent; cloud sessions default to Anthropic-managed infrastructure, with an organization self-hosted environment option on Team and Enterprise | Apache-2.0 community edition self-hosted end to end, with an optional self-hosted cloud node runtime |
| Where work runs | Local CLI, IDE, and desktop; cloud sessions; Remote Control for local sessions; SSH from desktop | Local nodes on Mac or Linux (Windows limited, WSL recommended), private servers, official hosted cloud nodes on demand |
| On-demand cloud | Cloud sessions launched from any supported surface and counted against plan usage | Official cloud nodes started on demand from the node list or by dispatch; idle stop and restart; managed compute by plan, see [Pricing](/pricing) |
| Runtimes and model keys | Claude Code runtime with Anthropic models across surfaces | Configurable OpenCode, Claude Code, or Codex runtime; BYOK with model keys kept on the node |
| Cross-node file transfer | Not listed as a cross-node capability in the official docs reviewed | Bot and Drive transfers between nodes for the same user or shared workspace, LAN direct with relay fallback, size and SHA-256 verified |
| Remote terminal | Native CLI terminal, SSH sessions from desktop, and Remote Control from browser or mobile | One-click remote terminal on any online node from the unified node list, with resume and mobile shortcut keys |
| Devices and team collaboration | CLI, VS Code, JetBrains, desktop, web, iOS and Android; shared session links, Projects, Claude Tag on Team and Enterprise | Web console, macOS app, Windows app; shared workspaces with permissions and group chat; official iOS and Android installers are not yet published and are in progress |
| Human review and delivery | Diff review, permission prompts, Code Review, PR workflows, and scheduled tasks | Task-level review: accept work by moving the task to Done, send it back with feedback in task comments or task chat, retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page; isolated branches, logs and artifacts returned; human acceptance by moving the task to Done; merging stays in your Git provider |

## Does Wemux replace Claude Code?

No. Wemux is a control plane around agent runtimes, not a substitute for the agent itself. Can Wemux run Claude Code? Yes. Claude Code is one of the publicly supported runtimes, together with OpenCode and Codex, and its model keys stay on the node. Teams that already like Claude Code can keep it and gain cross-machine routing, shared review, file transfer, and remote terminals. Teams comparing other options can read [Wemux vs Grok Build (formerly Cursor)](/compare/wemux-vs-cursor), [Wemux vs Codex](/compare/wemux-vs-codex), and [Wemux vs Grok Bot](/compare/wemux-vs-grok-bot).

## Available today and what is coming

Wemux ships today with local nodes, official hosted cloud nodes on demand, cross-node file transfer, remote terminal, shared workspaces, and human review. Official iOS and Android installers are not yet published; they are in progress. Wemux is available today on the web, macOS, and Windows. To add a machine, [connect your first local node](/blog/connect-local-node-verify-first-bot-task) or follow the [worker install guide](/docs/worker-install).

## Which one should you choose?

Choose Claude Code if your team is standardized on Anthropic, wants one coding agent across every major surface, and is comfortable with Anthropic-managed cloud sessions or its Team and Enterprise self-hosted environment option.

Choose Wemux if you need an open-source, self-hostable control plane, a mix of local nodes and on-demand official cloud, several runtimes in one workspace, cross-node file transfer, remote terminals, and shared human review.

Use both when developers want Claude Code as their primary engine and the organization needs a vendor-neutral orchestration layer around it.

## FAQ

### Is Wemux better than Claude Code?

They solve different layers. Claude Code is the coding agent; Wemux is the control plane that can orchestrate Claude Code and other runtimes across machines and teams. The right choice depends on whether you need that orchestration layer.

### Can Wemux run Claude Code?

Yes. Claude Code is one of Wemux's configurable runtimes, alongside OpenCode and Codex. It runs on Wemux nodes with bring-your-own model keys, and model credentials stay on the node.

### Does Wemux replace Claude Code?

No. Wemux is designed to run around existing coding agents, not replace them. Claude Code can remain the engine while Wemux handles routing, collaboration, and review.

### Is Wemux open source and self-hostable?

Yes. The Wemux community edition is Apache-2.0 and can be self-hosted, including the control plane, workers, and web console. Official hosted cloud nodes are an optional commercial service described on [Pricing](/pricing).

### How is Wemux different from Claude Code cloud sessions?

Claude Code cloud sessions are hosted sessions of a single vendor's agent, running on Anthropic-managed infrastructure by default with an organization self-hosted environment option on Team and Enterprise. Wemux is an open-source control plane that routes multiple runtimes across local nodes, private servers, and on-demand official cloud, and adds cross-node file transfer, remote terminals, and team review.

## Sources and verification

Claude Code sources: [overview](https://code.claude.com/docs/en/overview), [platforms](https://code.claude.com/docs/en/platforms), and [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web). Checked 2027-01-01.

Wemux sources: the public [GitHub repository](https://github.com/wemux-ai/wemux), `docs/FILE-TRANSFER.md`, the [pricing page](/pricing), and the [download page](/download). Capability statements on this page describe what is available today.

Checked 2027-01-01. Product capabilities change; verify with each vendor before purchase.
