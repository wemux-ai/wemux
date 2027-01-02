# How to Transfer Files and Open a Remote Terminal Across AI Agent Nodes

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**

Wemux moves files between nodes owned by the same user or shared workspace. It prefers a direct LAN transfer, falls back to an object-storage relay, and checks size and SHA-256 before the file lands. A remote terminal opens on any online node.

Coding agents rarely stay on one machine. A Bot runs on an office Mac mini while the dataset sits on a Linux server. A build finishes on a cloud node and someone needs the artifact on a laptop. A run needs a shell on the worker that actually holds the repository. Wemux handles both needs inside the same control plane and the same authorization boundary as the rest of your workspace: move the file to the node where it is needed, or open a terminal on the node that has the problem.

> **A note on terms.** A **node** (or **worker**) is a machine connected to your Wemux control plane. **Drive** is workspace-level file storage. **Official hosted cloud nodes** are Wemux-operated nodes available as an optional commercial service; local nodes and private servers are machines you control.

## The short answer

Use file transfer when the file must exist on another machine. Use the remote terminal when you need a shell on an online machine. Both work only across authorized nodes in your account or shared organization workspace.

| You need to… | Use | Where it runs |
|---|---|---|
| Put a file on the node where an agent or build will use it | Cross-node file transfer | Between two authorized nodes |
| Bring an artifact back from another node | Cross-node file transfer, or Drive if the file belongs in shared storage | Between nodes, or node to Drive |
| Inspect the environment, check a path, or run a command on a node | Remote Terminal | On any online node from the unified node list |
| Share a file with people across workspace projects | Drive | Workspace-level storage |

## When you need to move files between nodes

Typical situations where local paths are not enough:

- **The agent and the input are on different machines.** The Bot runs on an office Mac mini, the test dataset or design export lives on a Linux host, and the agent needs the file in its working directory.
- **The output should not stay on the node that made it.** A cloud node or build machine produces a report, package, or test artifact that belongs on your workstation or a staging host.
- **A teammate needs the result.** A Bot or Drive transfer places a file on another node inside the shared organization workspace, and attaches it to a chat or handoff message as a transfer or Drive reference.
- **A Bot must hand work to another node.** The transferring Bot can tell you which channel was used, where the file landed, and what its checksum is.

If what you actually need is to continue an active coding session on another machine, that is a broader workflow. See [continue AI coding work on another machine](/use-cases/continue-ai-coding-work-on-another-machine). This guide focuses on two concrete primitives: the file and the terminal.

## Who is allowed to transfer

File transfer is scoped to an explicit trust boundary. The caller, the source node, and the target node must all belong to the same user account or share an organization workspace. A transfer does not create new sharing permissions, and Drive isolation and permission checks stay unchanged.

That has two consequences:

- **It is not a way to send files to customers, contractors, or other external recipients.** If someone is not in your account or shared workspace, Wemux file transfer is not the channel for them.
- **It is not a way around access controls.** A node you cannot access in the workspace is not a node you can target. Both endpoints must be visible to the same user or shared workspace.

## Two channels, one automatic choice

Wemux uses a dual-channel transfer engine. Callers can request `auto`, `lan`, or `relay`; the default is `auto`.

1. **LAN Direct (preferred).** Each online worker reports LAN candidate addresses and a token-gated transfer port when it registers and on heartbeat. When the source and target are eligible nodes, the target probes those candidates and pulls the authorized file over streaming HTTP. Bytes travel disk to disk and never enter the control plane. LAN Direct itself does not depend on object storage.
2. **Cloud relay (automatic fallback).** Managed cloud nodes, unreachable LAN probes, offline LAN endpoints, or an explicit `relay` request fall back to object-storage presigned PUT/GET. Workers stream the file to and from object storage; the control plane authorizes the caller and both nodes.

The mode you ask for changes the fallback behavior. `auto` prefers LAN and falls back to relay when LAN is unavailable or a managed cloud node is involved. `lan` forces a direct LAN transfer and returns an error instead of falling back if the LAN probe fails. `relay` forces the object-storage path. Uploads, Drive, and relay transfers need S3-compatible object storage; in a self-hosted stack, the default deployment uses RustFS and can be pointed at services such as R2 or MinIO through the object-storage settings.

```text
Bot / Drive call
  → control plane authorizes caller + source node + target node
  → LAN reachable?  → LAN Direct (disk to disk; bytes bypass the control plane)
  → otherwise       → object-storage relay (presigned PUT / GET)
```

With `auto`, you do not have to decide which path was possible. The transfer receipt tells you:

- `channel` — `lan_direct` or `cloud_relay`
- `fallbackReason` — present when an automatic choice fell back
- `targetPath` — where the file landed
- `sizeBytes` — the size that was written
- `sha256` — the checksum of the file
- `durationMs` — how long the transfer took

A Bot can read those fields and tell you which path was used. That matters for troubleshooting: a LAN transfer is a direct disk-to-disk copy on a reachable local network, while a cloud relay streams through object storage and depends on that storage being configured and reachable.

The available Bot tools are `transfer_file` for node-to-node copies, `drive.upload_file` to stream a local file into Drive, and `drive.download_file` to stream a Drive file onto a node's local path. `chat.send` and `agent.handoff` can attach Drive or transfer references with the file name, size, MIME type, and SHA-256. The public documentation notes that chat and Bot tools call the same control-plane APIs; the web console itself does not execute transfers.

## What gets checked before the file lands

The transfer is treated as incomplete until the file is verified on the destination. The public file-transfer documentation specifies these checks:

- **Size and SHA-256 are verified before the file lands.** The destination writes to a `.part` temporary file and renames it into place only after the size and SHA-256 match. A mismatch deletes the temporary file; the target path is not left with a partial or corrupted file.
- **Paths are constrained.** Source and target paths must be absolute and stay inside the worker's home, workspace, or temp roots. Paths that try to escape with `..` are rejected.
- **LAN tokens are single-use and short-lived.** A LAN transfer token lives 60–120 seconds, is bound to one transfer ID and one file, and expires immediately after use.
- **Authorization happens at the control plane.** The caller, source node, and target node are checked before the transfer proceeds; Drive isolation and permission checks remain in place for Drive paths.

What the public documentation does **not** promise matters just as much. It describes single-file transfers. It does not document folder sync, resumable transfers, a maximum file size, a throughput figure, or end-to-end encryption. Plan around the documented behavior: transfer files individually, do not assume a directory will be mirrored, and verify the receipt before deleting a source copy.

## Open a remote terminal on any online node

The unified node list is also where you reach a node's shell. From the node list, open **Remote Terminal** on any online node in one click. The terminal reconnects automatically after a dropped connection. Persistent terminal sessions use Zellij and attempt to resume after a worker restart; when Zellij is not available, the terminal falls back to a plain PTY. A mobile shortcut bar provides Ctrl+C, Tab, Esc, arrow keys, and paste for terminal input.

- **Online nodes only.** If a node is offline, the remote terminal is unavailable until the node comes back online.
- **Official cloud nodes can be woken first.** If an official hosted cloud node is offline, choose **Start Node** on its row in the node list, wait for it to come online, and then open the remote terminal. Official cloud nodes and their managed compute are an optional commercial service described on [Pricing](/pricing).
- **It is access to a machine you already authorized.** Remote Terminal is shell access to a node in your workspace, not a way to bypass permissions on a machine you do not control. It runs with the permissions that machine and account already grant.
- **It is not a general SSH replacement for arbitrary hosts.** The terminal opens on nodes connected to your Wemux control plane. Servers outside that list are outside its scope.

Remote Terminal pairs naturally with file transfer: send the artifact to the node, open a terminal there, confirm the file and run the next command.

## A worked example (concept only)

Consider a Bot running on **node A** that produces a release report. You need the report on **node B**, where a staging check will use it. Node B is on the same office network and has an active shell.

1. **Produce the output on node A.** The agent writes an absolute path such as `/home/demo/build/release-report.pdf`.
2. **Transfer the file.** From a Bot with access to both nodes, call `transfer_file` with the source path, target node, target path, and optionally a mode:

   ```text
   transfer_file(
     sourcePath="/home/demo/build/release-report.pdf",
     targetNodeId="<target-node-id>",
     targetPath="/home/demo/incoming/release-report.pdf",
     mode="auto"
   )
   ```

   The target path must be absolute and inside node B's allowed roots. If the file already lives in Drive, `drive.download_file` can stream it to the node instead; `drive.upload_file` does the reverse for a local file.

3. **Read the receipt before you rely on the file.** Check `channel` to see whether the transfer used `lan_direct` or `cloud_relay`. Compare `sizeBytes` and `sha256` with the source file. If `auto` reports `cloud_relay` for two machines on the same network, inspect `fallbackReason`.
4. **Inspect on node B.** Open **Remote Terminal** on node B from the unified node list, confirm the file exists at `targetPath`, and run the staging check or checksum command. Because the transfer already verified the checksum, this is a spot check of the destination, not the only verification.

The exact paths, node IDs, and commands above are placeholders. The important part is the pattern: produce on one node, transfer inside the workspace boundary, read the receipt, then verify on the target.

## Troubleshooting and limits

| Situation | What it means | What to do |
|---|---|---|
| Two machines are on the same network but the receipt says `cloud_relay` | The LAN probe did not succeed, or a managed cloud node or explicit `relay` mode selected the relay path | Read `fallbackReason`; check that both nodes are online and can reach each other on the LAN |
| A forced `lan` transfer fails | `lan` mode does not fall back to object storage | Confirm both nodes are online on the same reachable network, or switch the mode to `auto` or `relay` |
| Relay transfer fails on a self-hosted deployment | LAN Direct itself does not need object storage, but relay, Drive, and uploads depend on S3-compatible object storage | Configure the object-storage endpoint, bucket, and credentials as described in the self-hosting guide, and make sure workers can reach the storage |
| Path is rejected | The path is relative, escapes the allowed roots with `..`, or points outside the worker's home, workspace, or temp directories | Use an absolute path inside an allowed root on both nodes |
| Checksum mismatch | Size or SHA-256 did not match | The `.part` file is deleted and nothing is renamed into place; re-transfer and check the source and relay storage |
| Target node does not respond | Both endpoints must be online and authorized to complete the transfer | Bring the target node online, confirm it is in the same account or workspace, then retry |
| Remote Terminal will not open | The node is offline, or an official cloud node is stopped | Bring the node online, or choose **Start Node** on the official cloud node and wait for it to come online |
| You want to send a folder or a very large file | Public docs describe single-file transfers and do not state a size ceiling or directory sync | Transfer files individually and test your limits before depending on them for large media |

For node connectivity and runtime problems, see the [common issues guide](/docs/en/docs/troubleshooting/common-issues). For running Wemux on your own infrastructure, see the [self-hosted guide](/use-cases/self-hosted-ai-native-organization-os).

## FAQ

### Can I send files to someone outside my workspace?

No. Caller, source node, and target node must be in the same user account or share an organization workspace. Wemux file transfer is not an external file-sharing service and does not override Drive permissions.

### Does file data pass through the control plane?

No. In a LAN Direct transfer, bytes go disk to disk and never enter the control plane. In a relay transfer, workers stream the file to and from object storage using presigned PUT/GET requests. The control plane authorizes the caller and both nodes and coordinates the transfer, but it is not the data path.

### Can I transfer folders?

The public documentation describes single-file transfers. Directory sync is not documented, so do not plan around transferring a directory as one operation. Transfer the files you need individually.

### What happens if the checksum mismatches?

The destination deletes the `.part` temporary file and does not rename it into place. The file does not land at the target path; re-transfer and check the source and the relay storage before retrying.

### Is there a maximum file size or speed?

The public documentation does not state a maximum file size or throughput figure. LAN Direct is the preferred path when the machines can reach each other locally; relay performance depends on object storage and network conditions. Test with your own deployment before relying on it for large files.

### Does remote terminal work on a stopped cloud node?

Choose **Start Node** on the official cloud node in the node list first. Once it is online, open **Remote Terminal** on it. Official hosted cloud nodes are a commercial service; see [Pricing](/pricing) for the current terms.

### Does LAN Direct need object storage?

No. LAN Direct is a disk-to-disk transfer on a reachable local network and does not depend on object storage. Object storage is needed for cloud relay, Drive, and uploads; a self-hosted deployment without it can still use LAN Direct where the network allows, but it has no relay fallback.

## Next steps

The safest habit is simple: keep the trust boundary explicit, read the transfer receipt, and verify on the target node before acting on a file.

- [Continue AI coding work on another machine](/use-cases/continue-ai-coding-work-on-another-machine) — the broader cross-machine workflow.
- [Local nodes](/use-cases/local-node) — what a node is and when to run work on one you control.
- [Workers](/docs/en/docs/core-concepts/workers) — the machine that runs tasks and transfers.
- [Connect a local node and verify your first Bot task](/blog/connect-local-node-verify-first-bot-task) — start here if you have not paired a node yet.
- [Run Claude Code, Codex, and OpenCode in parallel](/blog/run-claude-code-and-codex-in-parallel) — when one node is not enough.
- [Human-in-the-loop AI agent review](/blog/human-in-the-loop-ai-agent-review) — what a person checks before a change is merged.
- [Wemux vs Claude Code](/compare/wemux-vs-claude-code) and [Wemux vs Codex](/compare/wemux-vs-codex) — cross-node files and terminals in context.

**Wemux — The AI-Native Organization OS. Open source, self-hosted.**
