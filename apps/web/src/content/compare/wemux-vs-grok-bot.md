# Wemux vs Grok Bot: general AI teammate or open-source delivery control plane?

## The short answer

Grok Bot and Wemux do different jobs. Grok Bot gives each member a general AI teammate on a hosted cloud computer for everyday knowledge work. Wemux is an open-source, self-hostable control plane for software delivery that routes coding tasks across local nodes, private servers, or on-demand cloud nodes for human review. They can be used side by side.

## What Grok Bot is best at

Grok Bot is a proactive AI teammate with access to a real computer in the cloud, as described on the official [Grok Bot product page](https://grok.com/product/bot). It is built for general knowledge work, not coding first. Official documentation was checked 2027-01-01.

- **A dedicated cloud computer for every member.** Each member gets a Firecracker microVM with a browser, filesystem, terminal, and persistent storage, running on SpaceXSI's US cloud. The computer sleeps when idle and wakes on the next tool call. Routines run on SpaceXSI servers by schedule or event, so closing the app, laptop, or phone does not stop background turns or routines. See [How Grok Bot works](https://docs.grok.com/grok-bot/how-grok-bot-works).
- **Broad knowledge work with connectors.** Grok Bot handles decks, marketing campaigns, scheduling, email, documents, spreadsheets, customer support, finance, and operations. It connects to tools such as Slack, Notion, Google Drive, Gmail, Calendar, and Granola, and supports custom MCP servers and APIs. Coding work can be handed to Grok Build Cloud Agents, with the results attached to the bot's reply.
- **Team collaboration across many surfaces.** Team Bots can be shared with a team or selected members. Direct conversations stay private, while Slack channels, group chats, and group DMs share one cloud computer. The feature requires a Team or Enterprise plan with more than one member and offers owner, manager, and collaborator roles; shared memory and skills need owner or manager review. Grok Bot is reachable from desktop and mobile apps, Slack, Microsoft Teams, meetings, X mentions, and group chats, per the [teams and enterprises documentation](https://docs.grok.com/grok-bot/teams-and-enterprises).
- **Approval and enterprise controls.** Auto-review has an independent model inspect high-risk tool calls before they run, such as shell commands, connectors, computer use, routine changes, or starting a Cloud Agent, and can allow, ask, or block. Ask-first rules, approval cards, and vault references for credentials add control. Enterprise adds enforced Auto-review, audit logs, Action Recording, SSO and SCIM, customer-managed keys, and network allowlists, according to the official [security overview](https://docs.grok.com/grok-bot/security).
- **Hosted deployment with a vendor-operated single tenant.** The default is multi-tenant SpaceXSI cloud. Enterprise customers can choose a single tenant, a dedicated application stack in a separate AWS account and VPC, but SpaceXSI operates and upgrades it. The official documentation states that on-premises deployment and custom images are not supported, and mobile is not available in single tenant. See [single tenant](https://docs.grok.com/grok-bot/single-tenant).

Grok Bot picks the model for each task and there is no model picker; the model may be a SpaceX model or a third-party subprocessor model. It is sold as part of The X Subscription rather than as a standalone product, with details on the official Grok pages.

## Where Wemux fits differently

Wemux is an Apache-2.0, self-hostable AI-native organization OS focused on how software work is planned, routed, executed, and reviewed. It is not a general personal assistant, and it does not try to be one.

- **Open source and self-hosted end to end.** A team can run the Wemux control plane, workers, web console, and an optional self-hosted cloud node runtime on its own infrastructure. That is a different ownership model from Grok Bot's vendor-hosted cloud computers and vendor-operated single tenant. See the [self-hosted control plane](/use-cases/self-hosted-ai-native-organization-os) guide.
- **Built for coding delivery.** Wemux routes tasks to a [local node](/use-cases/local-node) on a Mac or Linux machine (Windows has limited native support, with WSL recommended), to private servers, or to official hosted cloud nodes started on demand. It supports OpenCode, Claude Code, and Codex as configurable runtimes with bring-your-own model keys kept on the node. Official cloud nodes stop after idle and restart when needed; managed compute is included by plan as described on [Pricing](/pricing).
- **Cross-node collaboration.** Within the same account or shared organization workspace, bots and Drive move files between nodes: direct LAN transfer is preferred, object-storage relay is the fallback, and size and SHA-256 are verified. A remote terminal opens on any online node in one click from the unified node list, with reconnect and mobile shortcut keys. An active workspace session can also be handed off to another online node when the project is cross-node compatible. None of that replaces Grok Bot; it is infrastructure for engineering teams.
- **Task-level human review.** Every task runs in an isolated Git worktree on its branch. Logs, branches, and artifacts come back for [human review](/docs/en/docs/guides/review-results): accept the work by moving the task to Done, send it back with feedback (mention the Bot in a task comment or send a task-chat message), retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page. Acceptance happens when a person moves the task to Done, and merging stays in your Git provider. Shared workspaces support real-time collaboration with view, edit, and collaborate permissions, group chat, and board-level task tracking.
- **Clear product boundary.** Wemux is built for software delivery, not general personal assistance: it does not book travel, manage your calendar, or sit in meetings. Grok Bot and Wemux can be used side by side, but Wemux does not run Grok Bot and there is no native integration. Wemux is the delivery layer for [AI coding delivery](/use-cases/ai-coding-delivery), not a hosted cloud teammate for every business function.

## Side-by-side

| Dimension | Grok Bot | Wemux |
| --- | --- | --- |
| Product shape | Proactive general AI teammate on a vendor-hosted cloud computer | Open-source, self-hostable control plane for software delivery |
| Main work | General knowledge work such as decks, marketing, email, calendar, support, and operations; coding can be delegated to Grok Build Cloud Agents | Planning, routing, executing, and reviewing AI coding tasks on a shared board with team review |
| Where agents run | Dedicated vendor-hosted cloud computer per member: Firecracker microVM in US, with browser, filesystem, terminal, and persistent storage; sleeps when idle and wakes on use | Local nodes on Mac or Linux (Windows limited, WSL recommended), private servers, official hosted cloud nodes on demand, and optional self-hosted cloud nodes in the community edition |
| Self-hosting | Multi-tenant SpaceXSI cloud, or SpaceXSI-operated single tenant in a separate AWS account and VPC; on-premises deployment and custom images are not supported | Apache-2.0 community edition self-hosted end to end; official hosted cloud nodes are an optional commercial service, see [Pricing](/pricing) |
| Models and runtimes | Grok Bot picks the model for each task; no model picker; team model allowlist does not apply | Configurable OpenCode, Claude Code, or Codex runtime; BYOK with model keys kept on the node; Wemux does not run Grok Bot |
| Collaboration | Team Bots, shared cloud computers in Slack channels and group chats, meetings, desktop and mobile apps, X, and handoffs between bots | Shared workspaces with real-time collaboration, view, edit, and collaborate permissions, group chat, cross-node file transfer, remote terminal, and session handoff between online nodes |
| Devices | Desktop macOS, Windows, Linux; iPhone and iPad iOS 18+; Android 9+; single tenant is desktop only with no mobile | Web console, macOS app, and Windows app today; official iOS and Android installers are not yet published and are in progress |
| Approval and control | Auto-review by an independent model, approval cards, ask-first rules, vault credential references; Enterprise adds enforced policies, audit logs, Action Recording, SSO and SCIM, customer-managed keys, and network allowlists | Task-level review: accept work by moving the task to Done, send it back with feedback in task comments or task chat, retry a failed, lost, or canceled run, or cancel a queued, assigned, or preparing remote run in the Execution page; isolated branches, logs and artifacts returned; human acceptance by moving the task to Done; merging stays in your Git provider; isolated Git worktrees; workspace member permissions |
| Delivery and review | Delegates coding to Grok Build Cloud Agents and attaches results to the reply; it is not a worktree, task-board, and PR approval control plane for a team's own nodes | Task to node routing, isolated execution, logs and branches returned, team review and retry, and continuation across machines |

## Can Grok Bot and Wemux be used together?

Yes, as complementary tools. A company can use Grok Bot for cross-functional knowledge work while its engineering team uses Wemux to route coding tasks, review results, and collaborate across machines. There is no native integration: Wemux does not run Grok Bot, and Grok Bot does not manage Wemux nodes. Teams that also evaluate coding agents can read [Wemux vs Grok Build (formerly Cursor)](/compare/wemux-vs-cursor), [Wemux vs Claude Code](/compare/wemux-vs-claude-code), and [Wemux vs Codex](/compare/wemux-vs-codex).

## Available today and what is coming

Wemux ships today with local nodes, official hosted cloud nodes on demand, cross-node file transfer, remote terminal, shared workspaces, and human review. Official iOS and Android installers are not yet published; they are in progress. Wemux is available today on the web, macOS, and Windows. To connect a machine, [connect your first local node](/blog/connect-local-node-verify-first-bot-task) or read the [worker install guide](/docs/worker-install). Grok Bot availability and plans are described on its official pages; this page does not restate its pricing.

## Which one should you choose?

Choose Grok Bot if your main need is a general AI teammate for knowledge work across email, documents, meetings, Slack, and mobile, and you want a zero-operations vendor-hosted cloud computer with an enterprise single tenant operated by the vendor.

Choose Wemux if you need an open-source, self-hostable control plane, a hybrid fleet of local nodes and on-demand official cloud, several coding runtimes with your own model keys, task-level human review, cross-node file transfer, and remote terminals.

Use both when business teams want Grok Bot for general work and engineering wants a dedicated software delivery layer it owns and self-hosts.

## FAQ

### Is Wemux an alternative to Grok Bot?

Not as a general AI teammate. Wemux is a control plane for coding delivery that can be used alongside Grok Bot. It does not replace Grok Bot's knowledge-work features and does not run Grok Bot.

### Can Grok Bot run on my own servers?

According to the official documentation, Grok Bot runs on multi-tenant SpaceXSI cloud by default. Enterprise single tenant is a separate AWS account and VPC, but SpaceXSI operates and upgrades it, not the customer. On-premises deployment and custom images are not supported. Wemux, by contrast, is Apache-2.0 and can be self-hosted end to end.

### Is Grok Bot the same as Grok Build?

No. Grok Bot is a general AI teammate for knowledge work. Grok Build is the coding app formerly called Cursor, with desktop, TUI, mobile apps, and Cloud Agents. Grok Bot can hand coding work to Grok Build Cloud Agents and attach the results to its reply. The coding comparison is on [Wemux vs Grok Build (formerly Cursor)](/compare/wemux-vs-cursor).

### Can Wemux run Grok Bot?

No. Wemux does not run Grok Bot, and there is no native Grok Bot runtime integration. Wemux's supported runtimes are OpenCode, Claude Code, and Codex.

### Is Wemux open source and self-hostable?

Yes. The Wemux community edition is available under Apache-2.0 and can be self-hosted, including the control plane, workers, and web console. Official hosted cloud nodes are an optional commercial service described on [Pricing](/pricing).

## Sources and verification

Grok Bot sources: [product page](https://grok.com/product/bot), [overview](https://docs.grok.com/grok-bot/overview), [how Grok Bot works](https://docs.grok.com/grok-bot/how-grok-bot-works), [teams and enterprises](https://docs.grok.com/grok-bot/teams-and-enterprises), [single tenant](https://docs.grok.com/grok-bot/single-tenant), and [security](https://docs.grok.com/grok-bot/security). Checked 2027-01-01.

Wemux sources: the public [GitHub repository](https://github.com/wemux-ai/wemux), `docs/FILE-TRANSFER.md`, the [pricing page](/pricing), and the [download page](/download). Capability statements on this page describe what is available today.

Checked 2027-01-01. Product capabilities change; verify with each vendor before purchase.
