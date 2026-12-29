/**
 * 本地 Agent 工作台的 renderer 自持类型。
 *
 * 与 artifacts/overhaul/contracts/local-workbench-ipc.md §1 的主进程类型同形。
 * 刻意不 import main/** 或 electron-api.d.ts：L-UI / L-CORE / L-BRIDGE 并行切片
 * 之间只靠 IPC 载荷对齐，renderer 不依赖主进程源码与桥类型声明。
 */

export type LocalSessionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type ApprovalScope = 'once' | 'session' | 'workspace';

/** 与 main/local-agent/types.ts 同形；稳定码，UI 按码选 CTA。 */
export type LocalFailureCode =
  | 'llm_unauthorized'
  | 'llm_unreachable'
  | 'approval_denied'
  | 'aborted'
  | 'tool_failed'
  | 'executor_restart'
  | 'unknown';

export type LocalFailureStage = 'preflight' | 'plan' | 'trial' | 'verify' | 'run';

export interface LocalFailure {
  code: LocalFailureCode;
  stage: LocalFailureStage;
  stepSeq?: number;
  retryable: boolean;
  hint: string;
}

/** 连接中台后可用的免本地配置模型选项（C-CORE llmFor 在 relayDeps 齐全时忽略具体 model）。 */
export const RELAY_MODEL_ID = '__relay__';

/** 工具结构化载荷：与 C-CORE `LocalStep.toolPart` 同形，input/output 已脱敏。 */
export interface LocalToolPart {
  tool: string;
  status: 'running' | 'ok' | 'error';
  input?: string;
  output?: string;
  /** preload 截断标记：input 仅为前 2,000 个字符（码点）。 */
  inputTruncated?: true;
  /** preload 截断标记：output 仅为前 2,000 个字符（码点）。 */
  outputTruncated?: true;
  /** 截断前 output 的码点数；未截断时不带。 */
  outputChars?: number;
  /** edit 成功的替换片段（before/after 已脱敏、各 ≤2KB）；缺字段表示无 diff。 */
  change?: { path: string; before: string; after: string };
}

/**
 * 本步 LLM 用量；字段全部可选：响应没带就是缺字段，UI 显示「—」。
 * 与 main/local-agent/types.ts、renderer/electron-api.d.ts 三处同形。
 */
export interface LocalStepUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

/**
 * P1 S3：聊天消息展示类型（本地派生，不改 IPC 载荷）。
 * - text：无标记旧消息，逐字节保持原渲染；
 * - receipt：结论/产物步骤，一句话结论 + 产物入口；
 * - ask：含 S2 `[[ask|decisionId=...]]` 标记，展示请示卡。
 */
export type MessageDisplayKind = 'text' | 'receipt' | 'ask';

/** S2 ask JSON 载荷的渲染侧形状（与 deriveAskMessage 输出同形，未知字段忽略）。 */
export interface AskMessagePayload {
  displayKind?: 'ask';
  decisionId?: string;
  question?: string;
  options?: Array<{ key?: string; label?: string }>;
  status?: 'proposed' | 'decided' | 'applied' | 'superseded' | string;
  slaAt?: string | null;
}

/** 一条消息经视图模型派生后的展示元数据。 */
export interface MessageViewMeta {
  displayKind: MessageDisplayKind;
  decisionId?: string;
  ask?: AskMessagePayload;
}

export interface LocalStep {
  seq: number;
  /** 稳定身份锚点；旧 preload 未投影时缺省，「从这里重试」按钮依赖它。 */
  stepId?: string;
  kind: 'user' | 'assistant' | 'plan' | 'tool' | 'trial' | 'file' | 'verify' | 'system';
  summary: string;
  detail?: string;
  timestamp: string;
  toolName?: string;
  // L-BRIDGE 安全投影：toolArgs 恒省略；渲染层缺省视为「无参数」。
  toolArgs?: Record<string, unknown>;
  toolPart?: LocalToolPart;
  /** 结论步的结构化产物清单（preload 白名单：相对路径、去重、最多 50 条）。 */
  writtenFiles?: string[];
  usage?: LocalStepUsage;
}

export interface LocalApproval {
  key: string;
  title: string;
  detail: string;
  createdAt: string;
  status: 'pending' | 'granted' | 'denied';
  scope?: ApprovalScope;
  reason?: string;
  tool?: string;
  /** R16：宿主声明的可选审批选项 id（缺失 = 宿主未给出，卡片显示降级态、不猜按钮）。 */
  optionIds?: string[];
  policyFingerprint?: string;
  argsDigest?: string;
  decidedBy?: string;
  decidedAt?: string;
  affectedPaths?: string[];
}

/** 单会话权限模式：guarded=按需审批（默认），plan=计划只读，full_access=全部允许。 */
export type SessionPermissionMode = 'guarded' | 'plan' | 'full_access';

export interface LocalSession {
  id: string;
  title: string;
  goal: string;
  // L-BRIDGE 安全投影：会话里只有 basename；绝对路径只在 pickWorkspace 成功回传中可见。
  workspaceRoot: string;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  /** 软删除时刻；缺省=未删除。 */
  deletedAt?: string;
  /** 单会话权限模式；缺省等同于 'guarded'。 */
  permissionMode?: SessionPermissionMode;
  /** R27：会话级思考档位覆盖；缺省跟随模型配置，'off' 表示显式关闭。 */
  thoughtLevel?: string;
  model: string;
  /** 派生子会话的父会话 id；普通会话缺省。主进程按父会话解析可信工作目录/模型/权限。 */
  parentId?: string;
  /** 派生子会话的来源步骤锚点（父会话 stepId）；旧数据/旧桥缺省，UI 不伪造来源。 */
  originStepId?: string;
  steps: LocalStep[];
  approvals: LocalApproval[];
  error?: string;
  lastFailure?: LocalFailure;
  /** 全局并发闸排队态；renderer 据此显示「待恢复（第 N 位）」。 */
  resumeState?: 'queued';
  resumeQueuePosition?: number;
  resumeQueueTotal?: number;
  /** 侧栏状态：精确未读 marker / 置顶 / 归档 / 分组 / 排序。 */
  unreadAt?: string | null;
  pinned?: boolean;
  archived?: boolean;
  groupId?: string | null;
  order?: number;
}

/** `localAgent:listSessions` 只回摘要，不携带 steps/approvals 明细。 */
export type LocalSessionSummary = Omit<LocalSession, 'steps' | 'approvals'>;

/** `localAgent:searchSessions` 的命中片段：有界、脱敏、可按 sessionId 去重。 */
export interface LocalSessionSearchHit {
  sessionId: string;
  title: string;
  snippet: string;
}

export type ProviderApiFormat = 'openai-completions' | 'openai-responses' | 'anthropic-messages';
/** 思考/推理强度：覆盖主流档位（off/minimal/low/medium/high/xhigh/max）并允许自定义档位值。 */
export type ProviderReasoningEffort = string;

/** 单个模型的独立配置（同一供应商下的不同模型各自独立，互不污染）。 */
export interface LocalModelConfig {
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: ProviderReasoningEffort;
  /** 可选思考 Token 预算（适用于按 token 预算控制思考的模型）。 */
  thinkingBudget?: number;
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsJsonSchema?: boolean;
  supportsWebSearch?: boolean;
}

export interface LocalProviderConfig {
  kind: 'openai-compatible';
  label?: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: ProviderApiFormat;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ProviderReasoningEffort;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

/** `localAgent:getProviders` 的脱敏视图。 */
export interface LocalProviderView {
  id: string;
  label: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: ProviderApiFormat;
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  /** 密钥以明文落盘（无系统钥匙串时的 ADR-012 兼容降级）；UI 需明确提示。 */
  apiKeyPlaintext: boolean;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ProviderReasoningEffort;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
  enabled: boolean;
}

export interface LocalProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  models?: string[];
}

export interface LocalCreateSessionInput {
  goal: string;
  workspaceRoot: string;
  model: string;
  /** 仅非空字符串按子会话处理；主进程按父会话解析可信工作目录/模型/权限，renderer 不猜。 */
  parentId?: string;
  /** 仅在 parentId 非空时由主进程校验：必须精确命中父会话某个 stepId；缺省表示不指定来源。 */
  originStepId?: string;
}

export interface LocalSendMessageInput {
  id: string;
  message: string;
  /** 勾选的工作区文件注入文案，形如「参考工作区文件：<relpath>」。 */
  injectedMessages?: string[];
}

export interface LocalDecisionInput {
  id: string;
  key: string;
  decision: 'grant' | 'deny';
  scope?: ApprovalScope;
  reason?: string;
}

/** C-CORE `localAgent:listWorkspaceFiles` 回相对路径字符串数组；renderer 归一成条目。 */
export interface WorkspaceFileEntry {
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface WorkspaceFileListInput {
  sessionId: string;
  root?: string;
  workspaceRoot?: string;
  /**
   * R20：只允许布尔 true 开启。为 true 时主进程额外列出以 `.` 开头的普通文件
   * （`.env` / `.github/config.yml` 等），仍排除 `.git` / `node_modules` / `dist` / `build`；
   * 缺省 / false / 旧桥缺字段一律按 false 降级，行为与 R20 之前逐字一致。
   */
  showHidden?: boolean;
}

/** R29：目录懒加载的单层条目（只含相对路径；目录 size 省略）。 */
export interface WorkspaceDirEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface WorkspaceDirListing {
  entries: WorkspaceDirEntry[];
  truncated: boolean;
  total: number;
}

export interface WorkspaceDirListInput {
  sessionId: string;
  /** 空串 = 工作区根目录；非空必须是相对 POSIX 路径（不接受绝对路径 / `..`）。 */
  relDir: string;
  root?: string;
  workspaceRoot?: string;
  showHidden?: boolean;
}

export interface WorkspaceFileReadInput {
  sessionId: string;
  path?: string;
  relPath?: string;
  root?: string;
  workspaceRoot?: string;
}

/** C-CORE `localAgent:readWorkspaceFile` 的 data 载荷。 */
export interface WorkspaceFileRead {
  path: string;
  content: string;
  size: number;
}

/** R9/R10/R12 Git 写操作（stage / unstage / commit / push / switchBranch）。与 electron-api.d.ts 同形。 */
export type GitWriteAction = 'stage' | 'unstage' | 'commit' | 'push' | 'switchBranch';

export interface GitWriteInput {
  sessionId: string;
  action: GitWriteAction;
  paths?: string[];
  message?: string;
  /** switchBranch 专用或 push 显式目标：本地分支名；其他 action 不得携带。 */
  branch?: string;
  /** push 显式目标专用：remote 名；必须与 branch 同时提供。 */
  remote?: string;
}

export interface GitWriteResult {
  action: GitWriteAction;
  paths?: string[];
  commit?: string;
  /** push 目标（origin/main）或 switchBranch 目标（本地分支名）。 */
  target?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

/** R31 Git worktree（list / create / remove）。与 electron-api.d.ts 同形。 */
export type GitWorktreeAction = 'list' | 'create' | 'remove';

export interface GitWorktreeInput {
  sessionId: string;
  action: GitWorktreeAction;
  /** create / remove 专用：worktree 名称 slug（1..64）。 */
  name?: string;
  /** create 专用：新分支名；remove 不接受。 */
  branch?: string;
  /** remove 专用：工作区相对 POSIX 路径 `.worktrees/<name>`。 */
  path?: string;
}

export interface GitWorktreeEntry {
  /** 已脱敏：`<workspace>` / 相对路径 / `<path>`，绝不含绝对 root。 */
  path: string;
  branch: string;
  head: string;
  bare: boolean;
  detached: boolean;
}

export interface GitWorktreeListData {
  action: 'list';
  worktrees: GitWorktreeEntry[];
  summary: string;
}

export interface GitWorktreeWriteData {
  action: 'create' | 'remove';
  name: string;
  /** 工作区相对 POSIX 路径 `.worktrees/<name>`（不含绝对 root）。 */
  path: string;
  branch?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

export type GitWorktreeResult = GitWorktreeListData | GitWorktreeWriteData;

export interface LocalSaveProviderInput {
  id: string;
  config: LocalProviderConfig;
}

export interface LocalAgentEvent {
  sessionId: string;
  type: 'step' | 'status' | 'approval' | 'error' | 'done';
  session: LocalSession;
}

/** R26-B：工作区变化旁路信号，只有会话 id，不含任何绝对路径/文件名。 */
export interface WorkspaceFileChangeEvent {
  sessionId: string;
}

export interface IpcEnvelope<T> {
  ok?: boolean;
  error?: string;
  data?: T;
}

/** 终端 PTY 创建回执（与 ElectronApiBridge 同形，不套 IpcEnvelope）。 */
export interface TerminalSessionResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
}

/** renderer 侧只声明本页用到的最小桥面；L-BRIDGE 负责 preload 实际暴露。 */
export interface LocalForkSessionInput {
  id: string;
  targetStepId: string;
  /** 编辑用户消息后从该步分支重跑；trim 后必须非空且 ≤ 20000 字符，仅 user step 可编辑。 */
  messageOverride?: string;
}

/** Wave 57 DESKTOP-1：结构化 Plan Exit 审批入参与回执类型（与主进程同形，不含绝对路径）。 */
export interface LocalPlanApprovalGrantView {
  version: 1;
  planDigest: string;
  approvedStepIds: string[];
  skippedStepIds: string[];
  targetMode: 'guarded' | 'full_access';
  allowedScope: {
    tools: string[];
    pathPrefixes: string[];
    maxSideEffects: number;
  };
  sessionId?: string;
  approvedAt: string;
}

export interface ApproveScopedPlanInput {
  sessionId: string;
  steps: ReadonlyArray<{
    id: string;
    text: string;
    tools?: readonly string[];
    pathPrefixes?: readonly string[];
    estimatedSideEffects?: number;
  }>;
  planDigest: string;
  approvedStepIds: readonly string[];
  targetMode: 'guarded' | 'full_access';
  allowedScope?: {
    tools?: readonly string[];
    pathPrefixes?: readonly string[];
    maxSideEffects?: number;
  };
}

export interface ApproveScopedPlanResult {
  grant: LocalPlanApprovalGrantView;
  session: LocalSession;
}

export interface LocalAgentBridge {
  listSessions: () => Promise<IpcEnvelope<LocalSessionSummary[]>>;
  /** 可选能力：旧 preload 缺桥时命令中心退回本地 sessions 检索。 */
  searchSessions?: (query: string) => Promise<IpcEnvelope<LocalSessionSearchHit[]>>;
  getSession: (id: string) => Promise<IpcEnvelope<LocalSession | null>>;
  createSession: (input: LocalCreateSessionInput) => Promise<IpcEnvelope<LocalSession>>;
  /** 从这里重试：通道 localAgent:forkSession；lead 接线前按可选方法守卫降级。 */
  forkSession?: (input: LocalForkSessionInput) => Promise<IpcEnvelope<LocalSession>>;
  /** 单会话权限模式切换：通道 localAgent:setSessionPermissionMode；缺桥时由本地元数据兜底。 */
  setSessionPermissionMode?: (input: {
    id: string;
    permissionMode: SessionPermissionMode;
  }) => Promise<IpcEnvelope<LocalSession>>;
  /** Wave 57 DESKTOP-1：结构化 Plan Exit 审批（通道 localAgent:approveScopedPlan）。 */
  approveScopedPlan?: (input: ApproveScopedPlanInput) => Promise<IpcEnvelope<{
    grant: LocalPlanApprovalGrantView | null;
    session: LocalSession | null;
  }>>;
  /** Wave 57：结构化 localAgent 子命名空间（可选，旧 preload 缺席时优雅降级）。 */
  localAgent?: {
    approveScopedPlan?: (input: ApproveScopedPlanInput) => Promise<IpcEnvelope<{
      grant: LocalPlanApprovalGrantView | null;
      session: LocalSession | null;
    }>>;
  };
  /** R27：会话级思考档位；level 空串/缺省表示清除覆盖。 */
  setSessionThoughtLevel?: (id: string, thoughtLevel?: string) => Promise<IpcEnvelope<LocalSession>>;
  /** 侧栏状态：精确未读 marker / 置顶 / 归档 / 分组 / 排序（可选能力）。 */
  markSessionRead?: (id: string, onlyAt?: string | null) => Promise<IpcEnvelope<LocalSession>>;
  setSessionPinned?: (id: string, pinned: boolean) => Promise<IpcEnvelope<LocalSession>>;
  setSessionArchived?: (id: string, archived: boolean) => Promise<IpcEnvelope<LocalSession>>;
  setSessionGroup?: (id: string, groupId: string | null) => Promise<IpcEnvelope<LocalSession>>;
  reorderSession?: (id: string, beforeId: string | null) => Promise<IpcEnvelope<LocalSession>>;
  /** 终端 PTY：cwd 由主进程按 sessionId 校验；输出走 onTerminalData。 */
  createTerminalSession?: (input: {
    sessionId: string;
    workspaceRoot: string;
  }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  writeTerminal?: (sessionId: string, data: string) => Promise<{ ok: boolean; error?: string }>;
  resizeTerminal?: (sessionId: string, cols: number, rows: number) => Promise<{ ok: boolean; error?: string }>;
  killTerminal?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  onTerminalData?: (cb: (payload: { sessionId: string; data: string }) => void) => (() => void) | void;
  sendMessage: (input: LocalSendMessageInput) => Promise<IpcEnvelope<LocalSession>>;
  cancel: (id: string) => Promise<IpcEnvelope<LocalSession>>;
  decideApproval: (input: LocalDecisionInput) => Promise<IpcEnvelope<LocalSession>>;
  deleteSession: (id: string) => Promise<IpcEnvelope<{ deleted: boolean }>>;
  getProviders: () => Promise<IpcEnvelope<LocalProviderView[]>>;
  saveProvider: (input: LocalSaveProviderInput) => Promise<IpcEnvelope<{ saved: boolean }>>;
  testProvider?: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    apiFormat?: ProviderApiFormat;
    headers?: Record<string, string>;
  }) => Promise<IpcEnvelope<LocalProviderTestResult>>;
  pickWorkspace: () => Promise<IpcEnvelope<{ path: string | null }>>;
  onLocalAgentEvent: (cb: (event: LocalAgentEvent) => void) => () => void;
  /** R26-B：可选通道；旧 preload 缺方法时静默无操作，不打断文件树既有刷新路径。 */
  onWorkspaceFilesChanged?: (cb: (event: WorkspaceFileChangeEvent) => void) => () => void;
  // Round2 C-FILES：可选方法，旧 preload 缺失时 typeof 守卫降级，不计入 bridgeOk。
  listWorkspaceFiles?: (input: WorkspaceFileListInput) => Promise<IpcEnvelope<string[]>>;
  /** R29：可选；缺桥时 useWorkspaceFileContext 退回 listWorkspaceFiles 全量模式。 */
  listWorkspaceDir?: (input: WorkspaceDirListInput) => Promise<IpcEnvelope<WorkspaceDirListing>>;
  readWorkspaceFile?: (input: WorkspaceFileReadInput) => Promise<IpcEnvelope<WorkspaceFileRead>>;
  /** R9 Git 写操作：新桥提供；缺桥时 UI 用 typeof 守卫降级。 */
  gitWrite?: (input: GitWriteInput) => Promise<IpcEnvelope<GitWriteResult>>;
  /** R31 Git worktree：新桥提供；缺桥时 UI 用 typeof 守卫降级。 */
  gitWorktree?: (input: GitWorktreeInput) => Promise<IpcEnvelope<GitWorktreeResult>>;
  /** R31：用系统默认应用打开工作区普通文件；只传 sessionId + 相对路径。 */
  openWorkspaceFileExternal?: (input: {
    sessionId: string;
    relPath: string;
  }) => Promise<IpcEnvelope<{ opened: boolean; error?: string }>>;
  getConfig?: () => Promise<Record<string, unknown> | undefined>;
}
