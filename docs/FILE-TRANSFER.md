# Cross-node file transfer

Wemux moves files between worker nodes with a dual-channel engine. Chat and Bot tools call the same control-plane APIs; the web console does not execute transfers.

## Channels

1. **LAN Direct P2P (preferred)**  
   Each online worker reports LAN candidate addresses and a token-gated transfer port on register/heartbeat. When source and target belong to the same user or organization, the target probes those candidates and pulls the authorized file over streaming HTTP. Bytes go disk-to-disk and never enter the control plane.

2. **Cloud relay (automatic fallback)**  
   Managed-cloud nodes, unreachable LAN probes, offline LAN endpoints, or an explicit `relay` mode fall back to object-storage presigned PUT/GET. Workers stream to and from object storage. Drive isolation and permission checks stay unchanged.

```text
Bot / MCP
   │ transfer_file / drive.upload_file / drive.download_file
   ▼
Control plane  ── authorize caller + both nodes
   │
   ├─ LAN reachable? ──► source issues one-time token
   │                      target probes LAN and streams the file
   │
   └─ otherwise ───────► presigned object storage
                          source PUT stream, target GET stream
```

## Security

- Caller, source node, and target node must be visible to the same user or share an organization workspace.
- LAN tokens live 60–120 seconds, bind to one `transferId` and one file, and expire immediately after use.
- Paths must be absolute, stay inside worker home / workspace / temp roots, and reject `..`.
- Size and SHA-256 are checked before the `.part` file is renamed into place. Mismatches delete the temporary file.

## Bot tools

| Tool | Purpose |
|---|---|
| `drive.upload_file` | Stream a local binary file into Drive |
| `drive.download_file` | Stream a Drive file onto a local path |
| `transfer_file` | Copy a file from one node to another (`auto` / `lan` / `relay`) |
| `chat.send` / `agent.handoff` | Attach Drive or transfer refs (`fileId`, name, size, MIME, SHA-256) |

`transfer_file` returns `channel` (`lan_direct` or `cloud_relay`), optional `fallbackReason`, `targetPath`, `sizeBytes`, `sha256`, and `durationMs` so a Bot can tell the user which path was used.
