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
}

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
  model: string;
  steps: LocalStep[];
  approvals: LocalApproval[];
  error?: string;
  lastFailure?: LocalFailure;
  /** 全局并发闸排队态；renderer 据此显示「待恢复（第 N 位）」。 */
  resumeState?: 'queued';
  resumeQueuePosition?: number;
  resumeQueueTotal?: number;
}

/** `localAgent:listSessions` 只回摘要，不携带 steps/approvals 明细。 */
export type LocalSessionSummary = Omit<LocalSession, 'steps' | 'approvals'>;

export interface LocalProviderConfig {
  kind: 'openai-compatible';
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
}

/** `localAgent:getProviders` 的脱敏视图。 */
export interface LocalProviderView {
  id: string;
  label: string;
  model: string;
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  /** 密钥以明文落盘（无系统钥匙串时的 ADR-012 兼容降级）；UI 需明确提示。 */
  apiKeyPlaintext: boolean;
  enabled: boolean;
}

export interface LocalCreateSessionInput {
  goal: string;
  workspaceRoot: string;
  model: string;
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

export interface LocalSaveProviderInput {
  id: string;
  config: LocalProviderConfig;
}

export interface LocalAgentEvent {
  sessionId: string;
  type: 'step' | 'status' | 'approval' | 'error' | 'done';
  session: LocalSession;
}

export interface IpcEnvelope<T> {
  ok?: boolean;
  error?: string;
  data?: T;
}

/** renderer 侧只声明本页用到的最小桥面；L-BRIDGE 负责 preload 实际暴露。 */
export interface LocalForkSessionInput {
  id: string;
  targetStepId: string;
}

export interface LocalAgentBridge {
  listSessions: () => Promise<IpcEnvelope<LocalSessionSummary[]>>;
  getSession: (id: string) => Promise<IpcEnvelope<LocalSession | null>>;
  createSession: (input: LocalCreateSessionInput) => Promise<IpcEnvelope<LocalSession>>;
  /** 从这里重试：通道 localAgent:forkSession；lead 接线前按可选方法守卫降级。 */
  forkSession?: (input: LocalForkSessionInput) => Promise<IpcEnvelope<LocalSession>>;
  sendMessage: (input: LocalSendMessageInput) => Promise<IpcEnvelope<LocalSession>>;
  cancel: (id: string) => Promise<IpcEnvelope<LocalSession>>;
  decideApproval: (input: LocalDecisionInput) => Promise<IpcEnvelope<LocalSession>>;
  deleteSession: (id: string) => Promise<IpcEnvelope<{ deleted: boolean }>>;
  getProviders: () => Promise<IpcEnvelope<LocalProviderView[]>>;
  saveProvider: (input: LocalSaveProviderInput) => Promise<IpcEnvelope<{ saved: boolean }>>;
  pickWorkspace: () => Promise<IpcEnvelope<{ path: string | null }>>;
  onLocalAgentEvent: (cb: (event: LocalAgentEvent) => void) => () => void;
  // Round2 C-FILES：可选方法，旧 preload 缺失时 typeof 守卫降级，不计入 bridgeOk。
  listWorkspaceFiles?: (input: WorkspaceFileListInput) => Promise<IpcEnvelope<string[]>>;
  readWorkspaceFile?: (input: WorkspaceFileReadInput) => Promise<IpcEnvelope<WorkspaceFileRead>>;
  getConfig?: () => Promise<Record<string, unknown> | undefined>;
}
