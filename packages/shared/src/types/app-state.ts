// [INPUT]: Shared application domain, runtime, model, and workspace configuration types.
// [OUTPUT]: Cross-app AppState and AgentConfig contracts.
// [POS]: Shared state contract consumed by web, server, and worker.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { AgentAdapter, AgentType, ExecutionCenter, TaskStatus } from './core'
import type { ClusterNode } from './core'
import type { AgentSettings } from './core'
import type { WorkerUpdateSettings } from './core'
import type { McpServerPolicy } from '../mcp'
import type { WorkspaceOpenSettings } from '../workspace-open-command'
import type {
  DistributedTask,
  MainChatSession,
  Project,
  ProjectBinding,
  Task,
  TaskWorkspaceBinding,
  WorkspaceSession,
} from './task-domain'

export interface AgentConfig {
  opencodeCommand: string
  opencodeConfigContent: string
  codexConfigContent: string
  codexAuthContent: string
  claudeCodeConfigContent: string
  /** Claude Code 平台托管 OAuth 凭证（.credentials.json 内容，随配置广播到所有节点） */
  claudeCodeCredentialsContent?: string
  heartbeatSeconds: number
  maxRetries: number
  autoCleanupWorktree: boolean
  defaultModel: string
  mcpServers: McpServerPolicy[]
  agentSettings: AgentSettings
  workspaceExecutionDefaults: WorkspaceExecutionDefaults
  workerUpdateSettings: WorkerUpdateSettings
  workspaceRoot: string
  workspaceOpenSettings: WorkspaceOpenSettings
  managedCloud: ManagedCloudConfig
}

export interface WorkspaceExecutionDefaults {
  executorNodeId: string
  agentType?: AgentType
  executionModel: string
}

export interface ManagedCloudDockerTargetConfig {
  id: string
  name?: string
  enabled?: boolean
  egressMode?: 'default' | 'none'
  host?: string
  context?: string
  image?: string
  network?: string
  cpus?: string
  memory?: string
  workerHomeInContainer?: string
}

export interface ManagedCloudBoxliteTargetConfig {
  id: string
  name?: string
  enabled?: boolean
  egressMode?: 'default' | 'none'
  url?: string
  home?: string
  image?: string
  cpus?: string
  memory?: string
  workerHomeInContainer?: string
}

/** 存量兼容：旧 Cloudflare Sandbox 配置字段继续保留，避免已持久化配置反序列化丢失。 */
export interface ManagedCloudCfSandboxConfig {
  gatewayUrl: string
  apiKey: string
  instanceType: string
  workspaceHome: string
  keepAliveSeconds: string
  mountDrive: boolean
  driveMountPath: string
  bootstrapCommand: string
}

export interface ManagedCloudConfig {
  // 兼容旧配置/扩展响应：boxlite-cli / cloudflare-sandbox 保留在联合类型中，不再是推荐底座；opensandbox 为当前托管云底座。
  runtimeProvider: 'disabled' | 'unsafe-local-process' | 'docker-cli' | 'opensandbox' | 'boxlite-cli' | 'ascii-box-cli' | 'ascii-box-sdk' | 'cloudflare-sandbox'
  idleAutoStopMinutes: string
  allowLocalDocker: boolean
  allowLocalControlPlaneRuntime: boolean
  dockerImage: string
  dockerHost: string
  dockerContext: string
  dockerEgressMode: 'default' | 'none'
  dockerNetwork: string
  dockerCpus: string
  dockerMemory: string
  dockerWorkerHomeInContainer: string
  dockerPool: ManagedCloudDockerTargetConfig[]
  boxliteUrl: string
  boxliteHome: string
  boxliteImage: string
  boxliteCpus: string
  boxliteMemory: string
  boxliteWorkerHomeInContainer: string
  boxlitePool: ManagedCloudBoxliteTargetConfig[]
  asciiBoxApiKey: string
  asciiBoxBaseUrl: string
  asciiBoxTtlSeconds: string
  asciiBoxBootstrapCommand: string
  cfSandbox: ManagedCloudCfSandboxConfig
}

export interface AppDomainState {
  projects: Project[]
  tasks: Task[]
  nodes: ClusterNode[]
  projectBindings: ProjectBinding[]
  distributedTasks: DistributedTask[]
  taskWorkspaceBindings: TaskWorkspaceBinding[]
  workspaceSessions: WorkspaceSession[]
}

export interface AppUiState {
  mainChatSessions: MainChatSession[]
  selectedMainChatSessionId: string
  selectedProjectId: string
  selectedTaskId: string
  filters: {
    status: 'all' | TaskStatus
    agent: 'all' | AgentType
  }
  config: AgentConfig
  adapters: AgentAdapter[]
  executionCenter: ExecutionCenter
}

export interface AppState extends AppDomainState, AppUiState {}

export interface AppResources {
  projects: Project[]
  tasks: Task[]
  nodes: ClusterNode[]
  projectBindings: ProjectBinding[]
  distributedTasks: DistributedTask[]
  taskWorkspaceBindings: TaskWorkspaceBinding[]
  workspaceSessions: WorkspaceSession[]
  mainChatSessions: MainChatSession[]
}
