# Wemux vs Grok Build (formerly Cursor): coding agent or delivery control plane?

## The short answer

Grok Build is a full coding agent: desktop app, terminal TUI, web, mobile apps, and Cloud Agents. Wemux is not a competing editor. It is an open-source control plane that routes coding tasks to local nodes, private servers, or on-demand official cloud nodes and keeps execution reviewable. The two can be layered. Cursor was renamed Grok Build on November 30, 2026; this page keeps its original URL so existing comparisons remain easy to find.

## What changed when Cursor became Grok Build

On November 30, 2026, Cursor became the Grok Build desktop app. The terminal product became the Grok Build TUI with Cursor's agent harness and third-party models built in, and the official announcement says the core app experience is unchanged: IDE, agent sessions, and third-party models work as before. The Slack and team integration tag moved from `@Cursor` to `@Build` starting December 7, 2026. Source: [Cursor is now Grok Build](https://grok.com/news/cursor-is-now-grok-build), checked 2027-01-01.

Three products now share a family name: Grok is the general chat assistant, Grok Build is the coding app, and Grok Bot is a separate general knowledge-work teammate on hosted cloud computers. Grok Bot has its own comparison: [Wemux vs Grok Bot](/compare/wemux-vs-grok-bot).

## Where Grok Build is strong

- **Many surfaces, one agent.** Grok Build spans the desktop Agents Window, a TUI (`grok`, with interactive, headless, and ACP modes), web at cursor.com/agents, and native iOS and Android apps, per the official [Grok Build documentation](https://docs.grok.com/build).
- **Cloud Agents on isolated VMs.** Each Cloud Agent gets an isolated cloud VM with a full development environment. The official [Cloud Agents documentation](https://docs.grok.com/build/agents-window/cloud-agent) calls them built to be multiplayer: teams can steer one agent from Slack, Microsoft Teams, Jira, Linear, or GitHub.
- **Projects for larger efforts.** A coordinator agent plans work and dispatches it to parallel Cloud Agents, aimed at multi-week work such as multi-PR features, migrations, and recurring tasks, according to the [Projects documentation](https://docs.grok.com/build/agents-window/agent/projects).
- **Self-Hosted Machines for tool execution.** File edits, terminal commands, computer use, and local MCP servers can run on workers on a team's own machines. Grok Build still runs the agent loop, inference, and planning on its side, per the [Self-Hosted Machines documentation](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted).
- **Frontier model choice.** Grok Build supports models from Anthropic, Google, SpaceXSI, and OpenAI alongside its own. It is a commercial product, and third-party models are billed separately on top of the subscription.

## Where Wemux fits differently

- **Open source, self-hosted.** The Wemux community edition is Apache-2.0 and runs the control plane, workers, web console, and an optional self-hosted cloud node runtime on infrastructure a team owns. Self-Hosted Machines keep the agent loop and planning on vendor infrastructure; a [self-hosted deployment](/use-cases/self-hosted-ai-native-organization-os) of Wemux is a different ownership boundary.
- **Hybrid execution.** Wemux routes a task to a [local node](/use-cases/local-node) on a Mac or Linux machine (Windows has limited native support, with WSL recommended), a private server, or an official hosted cloud node started on demand from the node list. Cloud nodes stop after idle and restart when needed; managed compute is included by plan as described on [Pricing](/pricing). Model keys stay on the node.
- **Several coding runtimes.** Wemux supports configurable OpenCode, Claude Code, and Codex runtimes. It does not natively run Grok Build as a runtime, so teams should not expect an embedded Grok Build agent inside Wemux.
- **Files, terminals, and handoff.** Within the same user account or shared organization workspace, bots and Drive move files between nodes: LAN transfer is preferred, object-storage relay is the fallback, and size and SHA-256 are verified. A remote terminal opens on any online node in one click from the unified node list, starting a stopped official cloud node first if needed, with reconnect and mobile shortcut keys. Active workspace sessions can also move between online nodes as an explicit, user-initiated handoff.
- **Team delivery and human review.** Shared workspaces add real-time collaboration with view, edit, and collaborate permissions. Tasks run in isolated Git worktrees and return logs, branches, and artifacts for [human review](/docs/en/docs/guides/review-results): accept the work by moving the task to Done, send it back with feedback (mention the Bot in a task comment or send a task-chat message), retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page. For the broader buying guide, see [best Cursor alternative for teams](/compare/best-cursor-alternative-for-teams).

## Side-by-side

| Dimension | Grok Build (formerly Cursor) | Wemux |
| --- | --- | --- |
| Product shape | Commercial coding agent: desktop Agents Window, `grok` TUI, web, native mobile, Cloud Agents, Projects | Open-source, self-hostable delivery control plane around coding agents |
| Open source and self-hosting | Commercial; Self-Hosted Machines move tool execution to owned hardware while agent loop, inference, and planning stay with Grok Build | Apache-2.0 community edition with control plane, workers, web console, and optional self-hosted cloud node runtime |
| Where work runs | Local desktop and TUI, isolated cloud VMs for Cloud Agents, self-hosted workers for tool execution | Local nodes on Mac or Linux (Windows limited, WSL recommended), private servers, official hosted cloud nodes on demand |
| On-demand cloud | Cloud Agents on isolated VMs, with concurrency by plan | Official cloud nodes started on demand from the node list or by dispatch; idle stop and restart; managed compute by plan, see [Pricing](/pricing) |
| Runtimes and model keys | Grok Build agent with first-party and third-party frontier models | Configurable OpenCode, Claude Code, or Codex runtime; BYOK with model keys kept on the node |
| Cross-node file transfer | Not listed as a cross-node capability in the official docs reviewed | Bot and Drive transfers between nodes for the same user or shared workspace, LAN direct with relay fallback, size and SHA-256 verified |
| Remote terminal | `grok` TUI, terminal inside Cloud Agent VMs, and terminal commands through Self-Hosted Machines | One-click remote terminal on any online node from the unified node list, with resume and mobile shortcut keys |
| Devices and team collaboration | Desktop, web, iOS and Android, TUI; Slack `@Build`, Microsoft Teams, Jira, Linear, GitHub and Bitbucket; multiplayer Cloud Agents | Web console, macOS app, Windows app; shared workspaces, permissions, group chat, and shared review; official iOS and Android installers are not yet published and are in progress |
| Human review and delivery | Agent review, PR workflow, cloud artifacts and recordings, shared steering entry points | Task-level review: accept work by moving the task to Done, send it back with feedback in task comments or task chat, retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page; isolated branches, logs and artifacts returned; human acceptance by moving the task to Done; merging stays in your Git provider |

## Can Grok Build and Wemux be used together?

Yes, in layers. A developer can use Grok Build for editing, its TUI, and Cloud Agents while the team uses Wemux to route work across machines it controls and collect review evidence. Wemux does not natively run the Grok Build agent; its supported runtimes are OpenCode, Claude Code, and Codex. Compare the delivery layer with [Wemux vs Claude Code](/compare/wemux-vs-claude-code) and [Wemux vs Codex](/compare/wemux-vs-codex).

## Available today and what is coming

Wemux ships today with local nodes, official hosted cloud nodes on demand, cross-node file transfer, remote terminal, shared workspaces, and human review. Official iOS and Android installers are not yet published; they are in progress. Wemux is available today on the web, macOS, and Windows. To connect a machine, read [connect your first local node](/blog/connect-local-node-verify-first-bot-task) or the [worker install guide](/docs/worker-install).

## Which one should you choose?

Choose Grok Build for a polished coding agent with a desktop Agents Window, terminal TUI, native mobile apps, Cloud Agents, and Projects, if a commercial vendor-hosted agent loop fits your team.

Choose Wemux for an Apache-2.0 control plane you can self-host, a mix of local nodes and on-demand official cloud, multiple coding runtimes, cross-node file transfer, remote terminals, and team review before merge.

Use both when developers prefer Grok Build as their agent but the organization needs an open delivery layer across machines, runtimes, and review.

## FAQ

### Is Cursor now Grok Build?

Yes. The official announcement dated November 30, 2026 says Cursor became the Grok Build desktop app, with the terminal product becoming the Grok Build TUI. This page keeps the original `/compare/wemux-vs-cursor` URL.

### Is Wemux an alternative to Grok Build?

Wemux is not a replacement for the Grok Build coding agent or editor. It is a control plane around coding agents that routes tasks across nodes and organizes review, and it can complement Grok Build in a layered workflow.

### Can Grok Build and Wemux be used together?

Yes, though not as a native runtime integration. Wemux does not natively run the Grok Build agent; its supported runtimes are OpenCode, Claude Code, and Codex.

### Does Wemux have cloud agents like Grok Build?

Wemux runs coding tasks on official hosted cloud nodes started on demand, alongside local nodes and private servers. That is an execution and routing layer around supported runtimes, not a copy of Grok Build Cloud Agents.

### Is Wemux open source?

Yes. The Wemux community edition is Apache-2.0 and can be self-hosted, including the control plane, workers, and web console. Official hosted cloud nodes are an optional commercial service described on [Pricing](/pricing).

## Sources and verification

Grok Build: [Cursor is now Grok Build](https://grok.com/news/cursor-is-now-grok-build), [Grok Build documentation](https://docs.grok.com/build), [Cloud Agents](https://docs.grok.com/build/agents-window/cloud-agent), [Self-Hosted Machines](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted), [Projects](https://docs.grok.com/build/agents-window/agent/projects).

Wemux: the public [GitHub repository](https://github.com/wemux-ai/wemux), `docs/FILE-TRANSFER.md`, [Pricing](/pricing), and [Download](/download).

Checked 2027-01-01. Product capabilities change; verify with each vendor before purchase.
