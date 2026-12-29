/// <reference types="vite/client" />

import type { TabSwitchDetail } from './tab-switch';
import type { ThemeMode } from './theme/theme-mode';
import type { QuickAskExpandPayload } from './quick-ask-api';
import type { LocalDoctorReport } from '../main/local-doctor';

// ─────────────────────────────────────────────────────────────────────────────
// renderer 侧的 `window.electronAPI` **全局类型契约**（R196）
//
// ## 为什么需要它（这一段是 R196 修 `no-explicit-any` 时挖出来的）
//
// 此前 `window.electronAPI` **没有任何全局声明** ⇒ 9 个文件各自写了一份
// `declare const window: Window & { electronAPI: {...} }`（Wizard / StatusWindow /
// AppsPage / HistoryPage / ConfigPage / config/use-config-io / config/use-config-source /
// config/use-config-writer / main.tsx），**彼此字段集不一致**（有的含 `getHealthPanel`、
// 有的不含；同一方法在不同文件里**签名也不同**）。
//
// 两处直接代价：
// ① **字段集不一致** ⇒ A 文件加了新字段，B 文件的声明里没有 ⇒ 用到它时又得
//    `as any` 绕过去 ⇒ **12 处 `as any`**（含 `window.electronAPI` 这类）。
// ② **局部 `declare const window` 会遮蔽全局 `Window`**（注释里已记），
//    且**同一份契约抄 9 遍** ⇒ 改 preload 的暴露面要改 9 处，漏一处就是**静默不一致**。
//
// ## 本文件的取法：**以 preload 的真实暴露面为准**（不是手抄）
//
// 字段集**从 `src/preload/index.ts` 的 `exposeInMainWorld('electronAPI', {...})` 提取**
// （62 个方法）。⚠️ renderer 是**独立 tsconfig**（不继承根配置）⇒ 不能
// `import type` preload（那会把 electron 变成编译期依赖，破坏 renderer 的独立性），
// 所以这里手写一份**形状声明**，并由 `scripts/check-renderer-api-contract.mjs` 之类
// 的**契约守卫**盯着 preload 与本文件的一致性（见下方「一致性怎么保证」）。
//
// ## 一致性怎么保证（**别让这份声明又变成第 10 份不一致的**）
//
// `src/preload/index.ts` 是**唯一真值源**；本文件是它的**类型投影**。
// ⇒ 每次改 preload 的暴露面，**必须**同步本文件；
// `npm run typecheck:renderer` 会在 renderer 侧用错字段时报红（**不是**自动的，
//   所以下面的「可选性」选择很重要：多数字段标 `?` ⇒ 少写一个不报红，
//   **多写一个会报红**（`Object literal may only specify known properties`））。
//
// ## 字段是**必选**（不是可选）
//
// 局部声明原本就是**必选**字段（各文件调用时**没有** `?.`）⇒ 全局声明保持必选，
// 这样**删掉那 9 份局部声明后，所有调用点一行都不用改**（= 纯等价替换）。
// ⚠️ 副作用：preload 若**不再暴露**某个方法，renderer 侧会**立刻**报红
// （这正是我们要的：暴露面变了就该被看见）。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * renderer 侧看到的 `window.electronAPI`。
 *
 * ⚠️ **跨 IPC 边界的返回值用 `any`**（下面若干方法）：这些数据是 **main 端 handler 的返回值**，
 * 经 `ipcRenderer.invoke` 回到 renderer ⇒ 精确类型**在 main 端才是权威**（`ipc-handlers.ts` 的
 * `ipcMain.handle(...)`）。在 renderer 侧再抄一份**必然漂移**（这正是本轮要消灭的那种重复契约），
 * 且 `invoke` 的静态返回类型本就是 `Promise<any>`。
 *
 * ⇒ renderer 侧调用后**自己**收窄（各页面已有自己的 `LogReadResultLike` 之类的局部形状）。
 */

/** 托盘/深链切 tab 的跨端 payload；TabSwitchDetail 只在 tab-switch.ts 定义一次。 */
export type SwitchTabPayload = string | (
  Pick<
    TabSwitchDetail,
    | 'historyExecutionId'
    | 'historyTaskQuery'
    | 'historyStatusFilter'
    | 'executorId'
    | 'workbenchSessionId'
    | 'employeeSessionId'
    | 'employeeId'
  > & { tab: string }
);

/** 编译期契约断言：payload 同时接受纯字符串与带 historyExecutionId 的对象。 */
type Assert<T extends true> = T;
type _SwitchTabAcceptsString = Assert<string extends SwitchTabPayload ? true : false>;
type _SwitchTabAcceptsDetail = Assert<
  { tab: string; historyExecutionId?: string } extends SwitchTabPayload ? true : false
>;
/** R31：深链对象可携带 console executorId / workbenchSessionId（preload ≤256 透传）。 */
type _SwitchTabAcceptsDeepLinkFields = Assert<
  { tab: string; executorId?: string; workbenchSessionId?: string } extends SwitchTabPayload ? true : false
>;
type _BootThemeSnapshot = Assert<
  ElectronApiBridge['bootTheme'] extends ThemeMode | null ? true : false
>;
/** R381：通用保存文本的返回形状——成功带真实路径，取消/超限/失败各自结构化。 */
export type ExportTextResult = {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  tooLarge?: boolean;
  error?: string;
};
type _ExportTextBridge = Assert<
  NonNullable<ElectronApiBridge['exportTextFile']> extends (input: infer I) => Promise<ExportTextResult>
    ? ('content' extends keyof I ? ('suggestedFilename' extends keyof I ? true : false) : false)
    : false
>;
type _Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

// ── L-BRIDGE：本地 Agent 工作台跨 IPC 契约 ──────────────────────────────────
// 这里刻意**不 import type** `./local-agent/types`（renderer 独立 tsconfig；L-UI
// 会建同形类型），preload 与 d.ts 两份同形投影由编译期断言钉住关键形状。
// retryable 只在失败支出现，且只由 503 停机拒绝置 true（与 preload/local-app-control-view.ts 同形）。
export type LocalAgentResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; retryable?: true };
export type LocalSessionStatus =
  | 'idle' | 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'cancelled';
export type LocalStepKind =
  | 'user' | 'assistant' | 'plan' | 'tool' | 'trial' | 'file' | 'verify' | 'system';
export type LocalAgentEventType = 'step' | 'status' | 'approval' | 'error' | 'done';

export interface ConnectionStatusView {
  state: 'unconfigured' | 'connecting' | 'connected' | 'unreachable' | 'auth_invalid';
  reason: 'unconfigured' | 'not_probed' | 'ok' | 'network' | 'unauthorized' | 'version' | 'timeout';
  message: string;
  checkedAt: string;
  baseUrlMasked: string;
  version: string;
}
export interface LocalProgramView {
  id: string;
  name: string;
  status: string;
  address: string;
}

/** 工作台本机程序：preload 白名单投影，不含 logPath / deployDir / appRoot 等绝对路径。 */
export interface LocalDeployedAppView {
  appId: string;
  appName: string | null;
  deploymentId: string;
  version: string | null;
  releaseKey: string;
  isCurrent: boolean;
  hasLog: boolean;
  runMode: string | null;
}
export type LocalRunningMapView = Record<string, { pid?: number; running?: boolean }>;
export interface LocalAppLogView {
  lines: string[];
  totalLines?: number;
  missing?: boolean;
  error?: string;
  truncated?: boolean;
}
export interface LocalAppControlResultView { ok: boolean; error?: string; retryable?: true }
export interface LocalExecutorStatusView { running: boolean }

export type SessionPermissionMode = 'guarded' | 'plan' | 'full_access';

export interface LocalSessionSummary {
  id: string;
  title: string;
  goal: string;
  /** 仅 basename：绝对路径不进 renderer，只在 pickWorkspace 成功后作为 path 出现。 */
  workspaceRoot: string;
  /** FNV-1a 短 hash，区分同名目录；缺字段时退回 basename 分组。 */
  workspaceHash?: string;
  /** 派生来源父会话 id；旧数据缺省。 */
  parentId?: string;
  /** 派生来源步骤 stepId（不是 seq）；仅 parentId 存在时有效，旧数据缺省。 */
  originStepId?: string;
  resumeState?: string;
  resumeQueuePosition?: number;
  resumeQueueTotal?: number;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  /** 软删除时刻；缺省=未删除。彻底删除会从磁盘移除。 */
  deletedAt?: string;
  model: string;
  /** 单会话权限模式：缺省等价 'guarded'（按需审批）；'plan' 只读规划；'full_access' 自动放行。 */
  permissionMode?: SessionPermissionMode;
  /** R27：会话级思考档位覆盖；缺省跟随模型配置，'off' 表示显式关闭。 */
  thoughtLevel?: string;
  error?: string;
  /** 失败卡事实源；preload 白名单投影，hint 无 token/URL/绝对路径。 */
  lastFailure?: {
    code: 'llm_unauthorized' | 'llm_unreachable' | 'approval_denied' | 'aborted' | 'tool_failed' | 'executor_restart' | 'unknown';
    stage: 'preflight' | 'plan' | 'trial' | 'verify' | 'run';
    stepSeq?: number;
    retryable: boolean;
    hint: string;
  };
  /** 全局并发闸排队态；preload 白名单投影，缺字段时 UI 回落旧文案。 */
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

/** 正文检索命中：只有会话 id/标题与有界片段，绝不携带完整正文、绝对路径或凭据。 */
export interface LocalSessionSearchHit {
  sessionId: string;
  title: string;
  snippet: string;
}

/**
 * 本步 LLM 用量；字段全部可选，preload 只投影实际存在的有限数字。
 * 与 main/local-agent/types.ts、renderer/local-agent/types.ts 同形。
 */
export interface LocalStepUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}
export interface LocalStep {
  seq: number;
  /** 稳定步骤身份；分叉/撤销用它锚定，seq 只用于展示排序。 */
  stepId?: string;
  kind: LocalStepKind;
  summary: string;
  detail?: string;
  timestamp: string;
  toolName?: string;
  /** preload 恒省略 toolArgs（可能含凭据/绝对路径）；UI 视为无参数。 */
  toolArgs?: Record<string, unknown>;
  /** 结构化工具步骤（preload 白名单投影；change 是 edit 的替换片段 diff）。 */
  toolPart?: {
    tool: string;
    status: 'running' | 'ok' | 'error';
    input?: string;
    output?: string;
    change?: { path: string; before: string; after: string };
  };
  /** LLM 响应携带时才存在；缺失时 UI 显示「—」，不得补 0。 */
  usage?: LocalStepUsage;
}
export interface LocalApproval {
  key: string;
  title: string;
  detail: string;
  createdAt: string;
  status: 'pending' | 'granted' | 'denied';
  scope?: 'once' | 'session' | 'workspace';
  reason?: string;
  tool?: string;
  optionIds?: string[];
  policyFingerprint?: string;
  argsDigest?: string;
  decidedBy?: string;
  decidedAt?: string;
  affectedPaths?: string[];
}
export interface LocalSession extends LocalSessionSummary {
  steps: LocalStep[];
  approvals: LocalApproval[];
}
export interface LocalModelConfig {
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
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
  apiFormat?: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
}
export interface LocalProviderView {
  id: string;
  label: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  apiKeyPlaintext: boolean;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
  enabled: boolean;
}
export interface LocalAgentEvent {
  sessionId: string;
  type: LocalAgentEventType;
  session: LocalSession;
}

/** R26-B：工作区文件变化旁路信号——只允许 sessionId，绝不携带路径/文件名。 */
export interface WorkspaceFileChangeEvent {
  sessionId: string;
}

type _LocalAgentCreateSessionShape = Assert<
  ElectronApiBridge['createSession'] extends (
    input: { goal: string; workspaceRoot: string; model: string },
  ) => Promise<LocalAgentResult<LocalSession>> ? true : false
>;
type _LocalAgentEventPayloadIsClosed = Assert<
  _Eq<keyof LocalAgentEvent, 'sessionId' | 'type' | 'session'>
>;
type _WorkspaceFileChangePayloadIsClosed = Assert<
  _Eq<keyof WorkspaceFileChangeEvent, 'sessionId'>
>;

// ── A-BRIDGE：连接中台高级操作（用户 JWT 管理面）────────────────────────────
/** 与 preload/main 同形的统一包络；error 恒不含 token/password 原文。 */
export type AcfConsoleResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type GlobalShortcutFailureReason = 'unsupported' | 'conflict' | 'invalid';
export interface GlobalShortcutStatusView {
  enabled: boolean;
  registered: boolean;
  accelerator: string;
  reason: GlobalShortcutFailureReason | null;
  detail: string | null;
}
/** 脱敏会话：恒无 token / refreshToken / user.id 等字段。 */
export interface AcfSessionView {
  username: string;
  role: string;
  expiresAt: number;
  authenticated: boolean;
}
export type AcfApprovalDecision = 'grant' | 'deny';
export type AcfSopBump = boolean | 'patch' | 'minor' | 'major';

// ── C1（R361）：本机 personal 节点（嵌套命名空间 personalNode）────────────────
/** 与主进程 PersonalNodeStatus 同形；nodeId 已截断前 8 位、令牌永不过桥。 */
export interface PersonalNodeStatusView {
  state: 'unauthenticated' | 'idle' | 'registering' | 'online' | 'offline' | 'conflict' | 'error';
  nodeId: string | null;
  fingerprintTail: string;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  clientVersion: string;
}
export interface PersonalNodeBridge {
  getStatus: () => Promise<AcfConsoleResult<PersonalNodeStatusView | null>>;
  reconnect: () => Promise<AcfConsoleResult<PersonalNodeStatusView | null>>;
  abortExecution?: (executionId: string) => Promise<AcfConsoleResult<{ aborted: boolean }>>;
  cancelAssignment?: (assignmentId?: string) => Promise<AcfConsoleResult<{ cancelled: boolean }>>;
  onChanged: (cb: (status: PersonalNodeStatusView) => void) => () => void;
}

/** 挂在 window.electronAPI.acfConsole.* —— 避免与 localAgent 的扁平同名方法冲突。 */
export interface AcfConsoleBridge {
  login: (input: {
    username: string;
    password: string;
  }) => Promise<AcfConsoleResult<AcfSessionView | null>>;
  logout: () => Promise<AcfConsoleResult<null>>;
  getSession: () => Promise<AcfConsoleResult<AcfSessionView | null>>;
  listPendingApprovals: (limit?: number) => Promise<AcfConsoleResult<unknown>>;
  decideApproval: (input: {
    sessionId: string;
    key: string;
    decision: AcfApprovalDecision;
    reason?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  listSopDrafts: () => Promise<AcfConsoleResult<unknown>>;
  publishSop: (input: {
    id: string;
    bump?: AcfSopBump;
    changelog?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  assignSop: (input: {
    id: string;
    version?: string;
    executorId?: string;
    executorAddress?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  listExecutors: () => Promise<AcfConsoleResult<unknown>>;
  listProjects: () => Promise<AcfConsoleResult<unknown>>;
  getSystemConfig: (key: string) => Promise<AcfConsoleResult<unknown>>;
  testConnection: () => Promise<AcfConsoleResult<unknown>>;
  /** 员工会话入口：nodeId 由主进程注入，渲染层不可指定。 */
  startEmployeeSession: (input: {
    employeeId: string;
    prompt: string;
    title?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  /** Round3：登录一键注册本机为我的设备。source 由主进程钉死 login，渲染层不可指定。 */
  registerForUser: (input: {
    appName: string;
    address: string;
    deviceFingerprint?: string;
    type?: string;
    version?: string;
    capabilities?: string[];
    runtime?: string[];
  }) => Promise<AcfConsoleResult<unknown>>;
  listMyExecutors: () => Promise<AcfConsoleResult<unknown>>;
  requestBinding: (input: { executorId: string }) => Promise<AcfConsoleResult<unknown>>;
  /** ADR-054 一期数字员工模块数据面（employee-desk + agent 会话面薄封装）。 */
  employeeList: (input?: {
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeDirectory: (input?: {
    q?: string;
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSetFavorite: (input: {
    employeeId: string;
    favorite: boolean;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeListAccessRequests: (input?: {
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeCreateAccessRequest: (input: {
    employeeId: string;
    reason?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeCancelAccessRequest: (input: {
    requestId: string;
    reason?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeListSessions: (input: {
    employeeId: string;
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeTaskBoard: (input: {
    employeeId: string;
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionArtifacts: (input: {
    sessionId: string;
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeMemories: (input: {
    employeeId: string;
    scope?: 'private' | 'team' | 'role' | 'task';
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionDetail: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  /** R81-V1（D-8）：会话级 read-cursor 读/写。 */
  employeeReadCursorGet: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeReadCursorAck: (input: {
    sessionId: string;
    seq: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSendMessage: (input: {
    sessionId: string;
    content: string;
    mode?: 'followup' | 'steer';
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeCancelSession: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSteerSession: (input: {
    sessionId: string;
    content: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeDecideApproval: (input: {
    sessionId: string;
    key: string;
    decision: AcfApprovalDecision;
    scope?: 'once' | 'session';
    reason?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeApprovalPhrase: (input: {
    sessionId: string;
    key: string;
    phrase: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeArtifactPreview: (input: {
    sessionId?: string;
    executionId: string;
    name: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeArtifactSave: (input: {
    sessionId?: string;
    executionId: string;
    name: string;
    sizeBytes?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeStreamStart: (input: {
    sessionId: string;
    fromSeq?: number;
  }) => Promise<AcfConsoleResult<null>>;
  employeeStreamStop: (input: { sessionId: string }) => Promise<AcfConsoleResult<null>>;
  onEmployeeStreamFrame: (cb: (payload: { sessionId: string; frame: unknown }) => void) => () => void;
  employeeAttention?: {
    get?: () => Promise<AcfConsoleResult<unknown>>;
    remember?: (input: {
      employeeName?: string;
      sessionIds?: string[];
    }) => Promise<AcfConsoleResult<unknown>>;
    onChanged?: (cb: (view: unknown) => void) => () => void;
  };
  employeeProactiveReports: (input: {
    employeeId: string;
    page?: number;
    pageSize?: number;
    status?: 'sent' | 'suppressed_rate_limited' | 'suppressed_muted';
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeProactiveMuteGet: (input: { employeeId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeProactiveMuteSet: (input: {
    employeeId: string;
    muted: boolean;
  }) => Promise<AcfConsoleResult<unknown>>;
  listMyNodes: () => Promise<AcfConsoleResult<unknown>>;
  employeeArtifactReveal: (input: {
    sessionId?: string;
    executionId: string;
    name: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeTaskBoardUpsert: (input: {
    employeeId: string;
    entityType: string;
    entityId: string;
    patch: { state: Record<string, unknown>; expectedVersion: number };
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeNotificationFeed?: (input: {
    employeeId?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  globalShortcutStatus: () => Promise<AcfConsoleResult<GlobalShortcutStatusView>>;
  globalShortcutSet: (input: { enabled: boolean }) => Promise<
    | { ok: true; data: GlobalShortcutStatusView }
    | {
        ok: false;
        error: string;
        reason?: GlobalShortcutFailureReason;
        data?: GlobalShortcutStatusView;
      }
  >;
  /** W42 DESK-1：快捷提问窗的全局快捷键槽位（默认关闭，设置页 opt-in）。 */
  quickAskShortcutStatus: () => Promise<AcfConsoleResult<GlobalShortcutStatusView>>;
  quickAskShortcutSet: (input: { enabled: boolean }) => Promise<
    | { ok: true; data: GlobalShortcutStatusView }
    | {
        ok: false;
        error: string;
        reason?: GlobalShortcutFailureReason;
        data?: GlobalShortcutStatusView;
      }
  >;
  employeeSessionSearch: (input: {
    q: string;
    role?: string;
    tool?: string;
    from?: string;
    to?: string;
    cursor?: string;
    limit?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionArchiveCreate: (input: {
    threadId: string;
    summary?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionArchiveList: (input?: {
    employeeId?: string;
    page?: number;
    pageSize?: number;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionArchiveGet: (input: { id: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionArchiveDelete: (input: { id: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionApprovals: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionTitleSet: (input: { sessionId: string; title: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionTitleRegenerate: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionPopout: (input: { sessionId: string; employeeId?: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionQueue: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionContextFolds: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionDeliverables: (input: { sessionId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeNotificationSeenGet: (input: { employeeId: string }) => Promise<AcfConsoleResult<unknown>>;
  employeeNotificationSeenSet: (input: {
    employeeId: string;
    keys?: string[];
    seenBefore?: string;
    clear?: boolean;
  }) => Promise<AcfConsoleResult<unknown>>;
  onEmployeeNotificationSeenChanged?: (handler: (payload: unknown) => void) => () => void;
  /** W42 DESK-3：本机文件夹 → 知识库同步（5 条 channel + 状态广播）。 */
  kbSyncList: () => Promise<AcfConsoleResult<unknown>>;
  kbSyncPickAndAdd: (input: {
    kbFolder?: string;
    visibility?: 'private' | 'team' | 'authenticated';
  }) => Promise<AcfConsoleResult<unknown>>;
  kbSyncRemove: (input: { id: string }) => Promise<AcfConsoleResult<unknown>>;
  kbSyncTogglePause: (input: { id: string; paused?: boolean }) => Promise<AcfConsoleResult<unknown>>;
  kbSyncNow: (input?: { id?: string }) => Promise<AcfConsoleResult<unknown>>;
  onKbSyncStatusChanged?: (handler: (payload: unknown) => void) => () => void;
  employeeAuditResource: (input: {
    resource: 'employee' | 'employee_grant' | 'employee_grant_request';
    resourceId: string;
    page?: number;
    pageSize?: number;
    action?: string;
    result?: 'success' | 'failure';
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeWorkScheduleGet: (input: {
    employeeId: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeLocalFileAsk: (input: {
    sessionId: string;
    question: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeLocalFileExcerpt: (input: {
    sessionId: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeLocalDirectoryAsk: (input: {
    sessionId: string;
    question: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeLocalExecutionLookup: (input: {
    executionId: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionCacheGet: (input: {
    sessionId: string;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionCachePut: (input: {
    detail: unknown;
  }) => Promise<AcfConsoleResult<unknown>>;
  employeeSessionCacheClear: (input?: {
    sessionId?: string;
  }) => Promise<AcfConsoleResult<unknown>>;
}

/** C-CORE 文件上下文的投影形状（相对路径 + 有界内容 + 主进程 size）。 */
export interface WorkspaceFileView {
  path: string;
  content: string;
  size: number;
}

/** R29：目录懒加载的单层条目（相对路径，绝无绝对路径；目录 size 省略）。 */
export interface WorkspaceDirEntryView {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface WorkspaceDirListingView {
  entries: WorkspaceDirEntryView[];
  truncated: boolean;
  total: number;
}

export interface WorkspaceGitFileEntryView {
  path: string;
  status: string;
  staged: boolean;
}

export interface WorkspaceGitStatusView {
  isGitRepo: boolean;
  branch: string;
  dirtyCount: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  /** 本地分支列表（git for-each-ref refs/heads/）；失败时缺字段。 */
  branches?: string[];
  /** remote 列表（git remote）；失败时缺字段。 */
  remotes?: string[];
  /** R14：Git 写操作是否开启（主进程从 ConfigStore 合并；缺字段按旧桥兼容视为可用）。 */
  writesEnabled?: boolean;
  entries: WorkspaceGitFileEntryView[];
}

/** P1 #8：主进程 Notifier 专注/勿扰模式契约。 */
export type NotifierFocusMode = 'all' | 'critical_only' | 'silent_digest';
export interface NotifierFocusModeInput {
  mode: NotifierFocusMode;
  untilMs: number | null;
}
export interface NotifierFocusModeResult {
  ok: boolean;
  mode?: NotifierFocusMode;
  untilMs?: number | null;
  error?: string;
}

/** Wave 55 DESKTOP-2：加密便携备份保险箱（scrypt + AES-256-GCM）契约。 */
export type BackupVaultErrorCode =
  | 'INVALID_FORMAT'
  | 'WRONG_PASSPHRASE_OR_TAMPERED'
  | 'CHECKSUM_MISMATCH'
  | 'WEAK_PASSPHRASE'
  | 'FILE_TOO_LARGE'
  | 'CONFIG_REJECTED'
  | 'INTERNAL_ERROR';

export interface BackupVaultEntryManifestView {
  name: string;
  sha256: string;
  bytes: number;
}

export interface BackupVaultHeaderView {
  format: 'acf-vault-backup/1';
  createdAt: string;
  appVersion: string;
  kdf: {
    algorithm: 'scrypt';
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: {
    algorithm: 'aes-256-gcm';
    authTagLength: number;
  };
  entries: BackupVaultEntryManifestView[];
  entryCount: number;
  totalPlaintextBytes: number;
}

export type BackupVaultExportResult =
  | {
      ok: true;
      fileName: string;
      entryCount: number;
      createdAt: string;
      appVersion: string;
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode; error: string };

export type BackupVaultInspectResult =
  | {
      ok: true;
      selectionId: string;
      fileName: string;
      header: BackupVaultHeaderView;
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode; error: string };

export type BackupVaultImportResult =
  | {
      ok: true;
      fileName: string;
      configApplied: boolean;
      reloadError?: string;
      restartDeferred?: boolean;
      localState?: Record<string, unknown>;
      entries?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode; error: string };

/** Wave 55 DESKTOP-3：本地文件监听触发器 IPC 契约。 */
export interface FileTriggersBridge {
  list: () => Promise<{
    ok: boolean;
    rules?: unknown[];
    statuses?: unknown[];
    history?: unknown[];
    error?: string;
  }>;
  sync: (rules: unknown[]) => Promise<{
    ok: boolean;
    summary?: {
      activeCount: number;
      pausedCount: number;
      totalCount: number;
      rejected: Array<{ id: string; code: string; error: string }>;
    };
    rules?: unknown[];
    statuses?: unknown[];
    history?: unknown[];
    error?: string;
  }>;
  simulate: (input: {
    ruleId: string;
    relativePath: string;
    eventType: 'create' | 'change' | 'delete';
    overrideRule?: unknown;
  }) => Promise<{
    ok: boolean;
    ruleId?: string;
    wouldTrigger?: boolean;
    reason?: string;
    normalizedPath?: string;
    matchedPattern?: string | null;
    ignoredByPattern?: string | null;
    cooldownRemainingMs?: number;
    remainingHourlyQuota?: number;
    renderedPayload?: string | null;
    error?: string;
  }>;
  clearHistory: () => Promise<{ ok: boolean; history?: unknown[]; error?: string }>;
  pickDirectory: () => Promise<{ ok: boolean; canceled?: boolean; path?: string | null; error?: string }>;
  onFired?: (cb: (payload: unknown) => void) => () => void;
  onHistoryUpdated?: (cb: (entry: unknown) => void) => () => void;
}

/** P0 #2：按路径读取历史日志文件的返回形状（复用主进程 readLogIncremental）。 */
export interface LogFileReadResult {
  lines: string[];
  totalLines: number;
  totalLinesEstimated?: boolean;
  truncated?: boolean;
  truncatedFrom?: number;
  missing?: boolean;
  reason?: 'missing' | 'permission';
  error?: string;
}

/** R9/R10/R12/R14 Git 写操作（含单文件 hunk 暂存/取消暂存/撤销）。 */
export type GitWriteAction =
  | 'stage'
  | 'unstage'
  | 'commit'
  | 'push'
  | 'switchBranch'
  | 'stageHunk'
  | 'unstageHunk'
  | 'revertHunk';
export interface GitWriteInput {
  sessionId: string;
  action: GitWriteAction;
  paths?: string[];
  message?: string;
  /** switchBranch 专用或 push 显式目标：本地分支名；其他 action 不得携带。 */
  branch?: string;
  /** push 显式目标专用：remote 名；必须与 branch 同时提供。 */
  remote?: string;
  /** stageHunk / unstageHunk / revertHunk 专用：工作区相对 POSIX 路径。 */
  path?: string;
  /** stageHunk / unstageHunk / revertHunk 专用：单文件 unified diff 补丁（≤64 KB）。 */
  patch?: string;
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

/** R31 Git worktree（list / create / remove）。 */
export type GitWorktreeAction = 'list' | 'create' | 'remove';
export interface GitWorktreeInput {
  sessionId: string;
  action: GitWorktreeAction;
  name?: string;
  branch?: string;
  /** remove 专用：工作区相对 POSIX 路径 `.worktrees/<name>`。 */
  path?: string;
}
export interface GitWorktreeEntry {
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
  path: string;
  branch?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}
export type GitWorktreeResult = GitWorktreeListData | GitWorktreeWriteData;

/** S9-BRIDGE：设置资源统一信封；错误串为固定码，不含路径/凭据。 */
export type SettingsBridgeEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };
export interface SettingsTargetView {
  id: string;
  label: string;
  kind: 'user' | 'workspace' | 'remote';
}
export interface SettingsResourceView {
  /** `t:<targetId>:<recordId>`；编辑/删除/开关据此隔离目标。 */
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  status: 'active' | 'inactive';
  error: string;
  source: string;
  trusted: boolean;
  config?: unknown;
}

/** R31：本地数据占用扫描（settings:storageUsage）。 */
export type StorageUsageCategory =
  | 'config' | 'sessions' | 'logs' | 'caches' | 'interpreters' | 'runtime' | 'tasks';
export interface StorageUsageCategoryUsage {
  category: StorageUsageCategory;
  bytes: number;
  files: number;
  truncated: boolean;
}
export interface StorageUsageLimits {
  maxDepth: number;
  maxEntries: number;
}
export interface LocalStorageUsage {
  categories: StorageUsageCategoryUsage[];
  totalBytes: number;
  truncated: boolean;
  scannedEntries: number;
  limits: StorageUsageLimits;
}
export interface CleanedCacheItem {
  /** 相对允许根的稳定 id，不含绝对路径。 */
  id: string;
  bytes: number;
  files: number;
}
export interface LocalStorageCleanResult {
  removedBytes: number;
  items: CleanedCacheItem[];
  skippedItems: number;
  failedItems: number;
  failedEntries: number;
  skippedEntries: number;
  truncated: boolean;
  policy: 'explicit-cache-dirs-only';
}

export interface ElectronApiBridge {
  // ── 配置 ──
  getConfig: () => Promise<Record<string, unknown>>;
  saveConfig: (cfg: Record<string, unknown>) => Promise<any>;
  saveAndCloseWizard: (cfg: Record<string, unknown>) => Promise<any>;
  testConnection: (url: string) => Promise<{ ok: boolean; message: string }>;
  testInterpreterSource: () => Promise<{
    official: { ok: boolean; ms: number; detail: string };
    mirror: { ok: boolean; ms: number; detail: string };
  }>;
  openWizard: () => Promise<any>;
  checkPort: (port: number, host?: string) => Promise<any>;
  getPythonEnvStatus: () => Promise<any>;
  exportConfig: () => Promise<any>;
  importConfig: () => Promise<any>;
  /** Wave 55 DESKTOP-2 (R9 #6)：导出 / 校验 / 导入加密便携备份保险箱。 */
  exportVault?: (input: {
    passphrase: string;
    localState?: Record<string, unknown>;
    entries?: Record<string, unknown>;
    note?: string;
  }) => Promise<BackupVaultExportResult>;
  inspectVault?: () => Promise<BackupVaultInspectResult>;
  importVault?: (input: {
    passphrase: string;
    selectionId?: string;
    applyConfig?: boolean;
  }) => Promise<BackupVaultImportResult>;
  /** Wave 55 DESKTOP-3：本地文件监听触发器管理桥。 */
  fileTriggers?: FileTriggersBridge;

  // ── 诊断 ──
  exportDiagnosticReport: () => Promise<any>;
  getHealthPanel: () => Promise<any>;
  /** Wave 56 DESKTOP-1：7 项本地工作站环境体检（脱敏报告，不含凭据）。 */
  runLocalDoctor?: () => Promise<
    | LocalDoctorReport
    | { ok: true; report: LocalDoctorReport }
    | { ok: false; error?: string }
  >;
  /** W31：本机执行器 /health 只读投影（资源/冲突态/权威运行计数）。 */
  getExecutorHealth?: () => Promise<unknown>;
  // Wave 25 C12：诊断包导出（脱敏 zip，本地保存，不上传）。
  exportDiagnosticsBundle?: () => Promise<
    | { ok: true; data: { saved: boolean; fileName?: string; bytes?: number } }
    | { ok: false; error: string }
  >;
  /** TR-08：最近一次系统通知不可用的失败（null=无失败）；旧版 preload 可能缺失。 */
  getNotifierFailure?: () => Promise<{ reason: string; time: number } | null>;
  /** P1 #8：读取 / 订阅 / 同步主进程 Notifier 专注/勿扰模式。 */
  getFocusMode?: () => Promise<NotifierFocusModeResult>;
  onFocusModeChanged?: (cb: (state: NotifierFocusModeInput) => void) => () => void;
  setFocusMode: (input: NotifierFocusModeInput) => Promise<NotifierFocusModeResult>;

  // ── 执行器 / agent ──
  getAgentStatus: () => Promise<any>;
  startExecutor: () => Promise<{ ok: boolean }>;
  stopExecutor: () => Promise<{ ok: boolean }>;
  getStatus: () => Promise<{
    running: boolean;
    status: string;
    config: Record<string, unknown>;
  }>;

  // ── 开机自启 ──
  getAutoLaunch: () => Promise<boolean>;
  setAutoLaunch: (enable: boolean) => Promise<any>;

  // ── 网络 / 窗口 ──
  getLocalIPs: () => Promise<any>;
  minimizeWindow: () => Promise<any>;
  getWindowState: () => Promise<any>;
  toggleMaximizeWindow: () => Promise<any>;
  onWindowMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
  closeWindow: () => Promise<any>;
  // ⑤ 暗色分面：上报已解析主题，主进程镜像到窗口底色。
  applyTheme: (theme: 'light' | 'dark') => Promise<{ ok: boolean; theme: 'light' | 'dark' }>;
  // ⑤ 主题后端镜像：三态模式落盘 config.theme。
  saveTheme: (mode: 'light' | 'dark' | 'system') => Promise<{ ok: boolean; theme: 'light' | 'dark' | 'system' }>;
  // P3 首帧防闪：preload 在页面脚本前同步取到的 config.theme 快照；桥缺失/非法值为 null。
  bootTheme: ThemeMode | null;

  // ── 历史 ──
  getHistory: () => Promise<any>;
  /** R396 DL-08：游标取更早执行；before 来自上一页 nextBefore（或最旧记录时间）。 */
  getHistoryBefore: (before: number | string) => Promise<any>;
  onHistoryChanged: (cb: () => void) => () => void;
  onConfigChanged: (cb: () => void) => () => void;
  clearHistory: () => Promise<any>;
  readLog: (executionId: string, fromLine?: number) => Promise<any>;
  revealExecLog: (executionId: string) => Promise<any>;
  openTaskLogFolder: () => Promise<any>;
  exportExecLog: (executionId: string) => Promise<any>;
  /** R381：通用「保存文本」；旧版 preload 无此方法，调用点必须做存在性检查并回退 Blob。 */
  exportTextFile?: (input: { content: string; suggestedFilename: string }) => Promise<ExportTextResult>;

  // ── 日志 ──
  getTodayLogs: () => Promise<{ lines: string[]; date: string }>;
  listLogFiles: () => Promise<Array<{ label: string; path: string; date: string }>>;
  readLogFile: (filePath: string, fromLine?: number) => Promise<LogFileReadResult>;
  openLogFile: (filePath: string) => Promise<{ ok: boolean; error?: string }>;

  // ── 应用 ──
  listApps: () => Promise<any>;
  readAppLog: (logPath: string, fromLine?: number) => Promise<any>;
  openAppFolder: (appId: string) => Promise<any>;
  openReleaseFolder: (appId: string, releaseKey: string) => Promise<any>;
  uninstallApp: (appId: string) => Promise<any>;
  deleteAppRelease: (appId: string, releaseKey: string, deploymentId: string) => Promise<any>;
  getRunningApps: () => Promise<any>;
  // B-BRIDGE：只收 appId+releaseKey 定位；deploymentId 由主进程从权威清单反查。
  startApp: (appId: string, releaseKey: string) => Promise<{ ok: boolean; error?: string }>;
  stopApp: (appId: string, releaseKey: string) => Promise<{ ok: boolean; error?: string }>;

  // ── 剪贴板 / 事件订阅 ──
  writeClipboardText: (text: string) => Promise<any>;
  /** W42 DESK-1 & UX-F8：Spotlight 式快捷提问窗窄桥（剪贴板文本/截图 / 拖放摘录 / Pin / 隐藏 / 展开回主窗）。 */
  quickAsk: {
    clipboardRead: () => Promise<AcfConsoleResult<{ text: string; truncated: boolean }>>;
    readClipboardImage: () => Promise<
      AcfConsoleResult<{ dataUrl: string; bytes: number; width: number; height: number } | null>
    >;
    readDroppedFileExcerpt: (
      input: File | { file?: File; filePath?: string } | string,
    ) => Promise<AcfConsoleResult<{ name: string; text: string; truncated: boolean } | null>>;
    togglePin: () => Promise<AcfConsoleResult<{ pinned: boolean }>>;
    hide: () => Promise<AcfConsoleResult<null>>;
    expand: (input: QuickAskExpandPayload) => Promise<AcfConsoleResult<{ delivered: boolean }>>;
    onExpand: (cb: (payload: QuickAskExpandPayload) => void) => () => void;
  };
  onLogLine: (cb: (line: string) => void) => () => void;
  onStatusChange: (cb: (status: string) => void) => () => void;
  // 托盘/深链切 tab：旧实现只送 string，T1/T3 深链送带 historyExecutionId 的对象。
  // 复用 tab-switch.ts 的 TabSwitchDetail，不复制第二份字段定义。
  onSwitchTab: (cb: (payload: SwitchTabPayload) => void) => () => void;

  // ── 更新 ──
  checkForUpdate: () => Promise<any>;
  /** EXEC-03：只读快照——当前安装形态是否支持应用内自更新；旧版主进程无此通道时缺失。 */
  getUpdateSupport?: () => Promise<{ ok: boolean; error?: string; development?: boolean } | null>;
  downloadUpdate: () => Promise<any>;
  cancelUpdateDownload: () => Promise<any>;
  installUpdate: () => Promise<any>;
  onUpdateAvailable: (cb: (payload: {
    version: string;
    current: string;
    previouslyDownloaded: boolean;
    releaseNotes: string;
  }) => void) => () => void;
  onUpdateProgress: (cb: (payload: {
    percent: number;
    transferred: number;
    total: number;
    bytesPerSecond: number;
  }) => void) => () => void;
  onUpdateDownloaded: (cb: (payload: { version: string }) => void) => () => void;
  onUpdateError: (cb: (payload: { message: string }) => void) => () => void;
  /** TR-05：无更新终态（主进程 update-not-available 事件；背景检查同样广播）。 */
  onUpdateNotAvailable: (cb: (payload: { version: string }) => void) => () => void;
  /** 工作台安全启动入口（独立 partition，不带任何执行器凭据）。 */
  openWorkbench: () => Promise<{ ok: boolean; error?: string }>;
  /** Agent 实时事件订阅（返回取消订阅函数）。 */
  onAgentLiveEvent: (cb: (event: unknown) => void) => () => void;

  // ── 本地 Agent 工作台（离线，不依赖中台）────────────────────────────────
  listSessions: (options?: { includeDeleted?: boolean }) => Promise<LocalAgentResult<LocalSessionSummary[]>>;
  searchSessions: (query: string) => Promise<LocalAgentResult<LocalSessionSearchHit[]>>;
  getSession: (id: string) => Promise<LocalAgentResult<LocalSession | null>>;
  createSession: (input: {
    goal: string;
    workspaceRoot: string;
    model: string;
    parentId?: string;
    originStepId?: string;
  }) => Promise<LocalAgentResult<LocalSession>>;
  sendMessage: (input: {
    id: string;
    message: string;
    injectedMessages?: string[];
  }) => Promise<LocalAgentResult<LocalSession>>;
  cancel: (id: string) => Promise<LocalAgentResult<LocalSession>>;
  decideApproval: (input: {
    id: string;
    key: string;
    decision: 'grant' | 'deny';
    scope?: 'once' | 'session' | 'workspace';
    reason?: string;
  }) => Promise<LocalAgentResult<LocalSession>>;
  deleteSession: (id: string) => Promise<LocalAgentResult<{ deleted: boolean }>>;
  renameSession: (id: string, title: string) => Promise<LocalAgentResult<LocalSession | null>>;
  setSessionPermissionMode: (input: {
    id: string;
    permissionMode: SessionPermissionMode;
  }) => Promise<LocalAgentResult<LocalSession>>;
  /** Wave 57 DESKTOP-1：结构化 Plan Exit 审批（摘要绑定 + 收窄权限范围 + 切换模式）。 */
  approveScopedPlan?: (input: ApproveScopedPlanBridgeInput) => Promise<
    LocalAgentResult<ApproveScopedPlanBridgeResult>
  >;
  /** R27：会话级思考档位；level 空串/缺省表示清除覆盖。 */
  setSessionThoughtLevel: (id: string, thoughtLevel?: string) => Promise<LocalAgentResult<LocalSession>>;
  markSessionRead: (id: string, onlyAt?: string | null) => Promise<LocalAgentResult<LocalSession>>;
  setSessionPinned: (id: string, pinned: boolean) => Promise<LocalAgentResult<LocalSession>>;
  setSessionArchived: (id: string, archived: boolean) => Promise<LocalAgentResult<LocalSession>>;
  setSessionGroup: (id: string, groupId: string | null) => Promise<LocalAgentResult<LocalSession>>;
  reorderSession: (id: string, beforeId: string | null) => Promise<LocalAgentResult<LocalSession>>;
  createTerminalSession: (input: {
    sessionId: string;
    workspaceRoot: string;
  }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  writeTerminal: (sessionId: string, data: string) => Promise<{ ok: boolean; error?: string }>;
  resizeTerminal: (sessionId: string, cols: number, rows: number) => Promise<{ ok: boolean; error?: string }>;
  killTerminal: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  /** 可选能力：缺桥时返回 void，UI 用 typeof 守卫即可。 */
  onTerminalData: (cb: (payload: { sessionId: string; data: string }) => void) => (() => void) | void;
  /** Wave 57 DESKTOP-3：读取终端 OSC 133 命令块列表（已本地脱敏）。 */
  terminalBlocks?: (sessionId: string) => Promise<LocalAgentResult<TerminalCommandBlockView[]>>;
  /** Wave 57 DESKTOP-3：读取终端最近一条失败的 OSC 133 命令块。 */
  terminalLastFailedBlock?: (sessionId: string) => Promise<LocalAgentResult<TerminalCommandBlockView | null>>;
  /** Wave 57 DESKTOP-2：本地后台作业管理（启动/状态/列表/增量输出/停止/事件订阅）。 */
  startJob?: (input: StartLocalJobBridgeInput) => Promise<LocalAgentResult<LocalJobSnapshotView | null>>;
  getJobStatus?: (jobId: string) => Promise<LocalAgentResult<LocalJobSnapshotView | null>>;
  listJobs?: (sessionId?: string | { sessionId?: string }) => Promise<LocalAgentResult<LocalJobSnapshotView[]>>;
  readJobOutput?: (input: {
    jobId: string;
    cursor?: number;
    maxBytes?: number;
  }) => Promise<LocalAgentResult<LocalJobReadOutputView | null>>;
  stopJob?: (
    input: string | { jobId: string; force?: boolean; graceMs?: number },
  ) => Promise<LocalAgentResult<LocalJobStopResultView | null>>;
  onJobChanged?: (cb: (snapshot: LocalJobSnapshotView) => void) => () => void;
  /** Wave 57：结构化 localAgent 子命名空间（Plan Exit / 后台作业 / OSC 133 命令块）。 */
  localAgent?: LocalAgentSubBridge;
  softDeleteSession: (id: string) => Promise<LocalAgentResult<{ deleted: boolean }>>;
  restoreSession: (id: string) => Promise<LocalAgentResult<{ restored: boolean }>>;
  purgeSession: (id: string) => Promise<LocalAgentResult<{ deleted: boolean }>>;
  exportSession: (id: string) => Promise<LocalAgentResult<LocalSession | null>>;
  /** 从某一步分叉出新会话并自动起跑；原会话字节不变。messageOverride=编辑该 user 步消息后分支重跑。 */
  forkSession: (input: {
    id: string;
    targetStepId: string;
    /** trim 后必须非空且 ≤ 20000 字符；仅 user step 可编辑，首个 user step 会同步更新 fork 的 goal。 */
    messageOverride?: string;
  }) => Promise<LocalAgentResult<LocalSession | null>>;
  /** 撤销某步的文件改动；renderer 只传 {sessionId, seq}，真实路径在主进程取。 */
  revertFile: (input: { sessionId: string; seq: number }) => Promise<
    LocalAgentResult<{ ok: true } | { ok: false; error: string }>
  >;
  /** checkpoint 组合回退：对话 / 文件 / 两者，原子预检 + 倒序回放 + 补偿。 */
  rewindToCheckpoint: (input: {
    id: string;
    targetStepId: string;
    scope: 'conversation' | 'workspace' | 'both';
  }) => Promise<LocalAgentResult<{
    ok: boolean;
    strategy?: string;
    scope?: string;
    sessionId?: string;
    restored?: unknown[];
    restoredCount?: number;
    failed?: Array<{ seq?: number; stepId?: string; path?: string; reason?: string }>;
    error?: string;
  }>>;
  /** W42 DESK-2：影子 git 工作区检查点（list / diff / restore）。 */
  listGitCheckpoints: (input: { sessionId: string }) => Promise<LocalAgentResult<Array<{
    ref: string; stepId: string; label: string; createdAt: string; fileCount: number;
  }>>>;
  diffGitCheckpoint: (input: { sessionId: string; ref: string }) => Promise<LocalAgentResult<{
    files: Array<{
      path: string; status: string; additions: number; deletions: number; unifiedDiff: string;
      binary?: boolean; truncated?: boolean;
    }>;
    truncated?: boolean;
  }>>;
  restoreGitCheckpoint: (input: { sessionId: string; ref: string; force?: boolean }) => Promise<LocalAgentResult<
    | { ok: true; ref: string; restoredFiles: number; deletedFiles: number; safetyRef: string }
    | { ok: false; conflicts: string[]; error?: string }
  >>;
  /** 本机模型端点探测：候选只含 baseUrl/model/source，无 apiKey。 */
  /** 最近工作区（绝对路径，最多 10），用于新建时复用；只有此通道与 pickWorkspace 回传绝对路径。 */
  readRecentWorkspaces: () => Promise<LocalAgentResult<string[]>>;
  openWorkspaceFolder: (input: { workspaceRoot: string }) => Promise<LocalAgentResult<{ ok: boolean; error?: string }>>;
  removeRecentWorkspace: (input: { workspaceRoot: string }) => Promise<LocalAgentResult<string[]>>;
  probeLocalProviders: () => Promise<LocalAgentResult<{
    candidates: Array<{ id: string; baseUrl: string; model: string; source: string }>;
    failures: Array<{ baseUrl: string; reason: string; detail?: string }>;
  }>>;
  /** W42 DESK-4：混合模型快照（已配置本机 / 本机探测 / 企业中继只读模型表）。 */
  listHybridModels: () => Promise<LocalAgentResult<{
    localConfigured: Array<{
      id: string;
      providerId: string;
      providerLabel: string;
      model: string;
      label: string;
      primary: boolean;
      enabled: boolean;
      supportsVision: boolean;
      supportsTools: boolean;
      contextWindow?: number;
      baseUrlMasked?: string;
      latencyMs?: number;
    }>;
    localDiscovered: Array<{
      id: string;
      providerId: string;
      providerLabel: string;
      model: string;
      label: string;
      baseUrl: string;
      source: 'ollama' | 'lm-studio' | 'llama-cpp' | 'vllm' | 'configured';
      capability: 'chat' | 'embedding';
      latencyMs?: number;
      supportsVision: boolean;
      supportsTools: boolean;
      contextWindow?: number;
    }>;
    enterpriseRelayModels: Array<{
      id: string;
      label: string;
      provider: string;
      supportsVision: boolean;
      supportsTools: boolean;
      contextWindow?: number;
    }>;
    probedAt: string;
  }>>;
  /** 中台连接态：只读状态 / 显式探活 / 本机程序只读列表。 */
  getConnectionStatus: () => Promise<LocalAgentResult<ConnectionStatusView>>;
  probeConnection: () => Promise<LocalAgentResult<ConnectionStatusView>>;
  listLocalPrograms: () => Promise<LocalAgentResult<LocalProgramView[]>>;
  /** 工作台本机部署程序：复用 apps:*，由 preload 做字段白名单投影。 */
  localAgentListDeployedApps: () => Promise<LocalAgentResult<LocalDeployedAppView[]>>;
  localAgentGetRunningApps: () => Promise<LocalAgentResult<LocalRunningMapView>>;
  localAgentReadAppLog: (input: {
    appId: string;
    releaseKey: string;
    fromLine?: number;
  }) => Promise<LocalAgentResult<LocalAppLogView>>;
  localAgentStartApp: (
    appId: string,
    releaseKey: string,
  ) => Promise<LocalAgentResult<LocalAppControlResultView>>;
  localAgentStopApp: (
    appId: string,
    releaseKey: string,
  ) => Promise<LocalAgentResult<LocalAppControlResultView>>;
  /** 只回进程是否运行；config / token 不进此通道。 */
  localAgentGetExecutorStatus: () => Promise<LocalAgentResult<LocalExecutorStatusView>>;
  getProviders: () => Promise<LocalAgentResult<LocalProviderView[]>>;
  saveProvider: (input: {
    id: string;
    config: LocalProviderConfig;
  }) => Promise<LocalAgentResult<{ saved: boolean }>>;
  /** 用户显式选择本地目录；path 仅此通道回传绝对路径。 */
  pickWorkspace: () => Promise<LocalAgentResult<{ path: string | null }>>;
  /** 本地会话事件：payload 严格只有 {sessionId,type,session}。 */
  onLocalAgentEvent: (cb: (event: LocalAgentEvent) => void) => () => void;
  /** R26-B：文件变化旁路信号（可选；旧 preload 缺方法时渲染层静默降级）。 */
  onWorkspaceFilesChanged?: (cb: (event: WorkspaceFileChangeEvent) => void) => () => void;

  // ── C-CORE 文件上下文（本地 Agent 工作台）────────────────────────────────
  /** 只回 ≤200 条相对路径；绝对路径/符号链接在主进程已排除，隐藏项默认排除。
   *  R20：showHidden===true 时放行 `.env`/`.github/**` 等隐藏项（`.git`/`node_modules`/`dist`/`build` 仍跳过）。
   *  R34 P2-8：旧 string=workspaceRoot 契约已删除；只接受含 sessionId 的对象，
   *  字符串输入在主进程 resolve/walk 之前即 invalid（preload 不再发送 string）。
   *  DL-18：数组上带可枚举 truncated/total；旧数组形态仍兼容。 */
  listWorkspaceFiles: (
    input: { sessionId: string; root?: string; workspaceRoot?: string; showHidden?: boolean },
  ) => Promise<LocalAgentResult<string[] & { truncated?: boolean; total?: number }>>;
  /** R29：按目录懒加载（只读，单层 ≤200 项）。可选：旧 preload 缺此方法时退回 listWorkspaceFiles 全量。 */
  listWorkspaceDir?: (input: {
    sessionId: string;
    relDir: string;
    root?: string;
    workspaceRoot?: string;
    showHidden?: boolean;
  }) => Promise<LocalAgentResult<WorkspaceDirListingView>>;
  /** 内容有界（≤2MiB）；path 为相对路径，size 为主进程原始字节数。relPath/path 别名兼容。 */
  readWorkspaceFile: (input: {
    workspaceRoot?: string;
    root?: string;
    relPath?: string;
    path?: string;
    sessionId?: string;
  }) => Promise<LocalAgentResult<WorkspaceFileView>>;
  /** 只读查询工作区 Git 分支与变更条目（最多 200 条相对路径）。 */
  getWorkspaceGitStatus: (input: {
    workspaceRoot?: string;
    sessionId?: string;
  }) => Promise<LocalAgentResult<WorkspaceGitStatusView>>;
  /** 单文件只读 Git diff：sessionId + 相对路径；超阈值返回 truncated/totalLines。 */
  getWorkspaceGitDiff: (input: {
    sessionId: string;
    path: string;
    staged?: boolean;
  }) => Promise<{
    ok: boolean;
    data?: { path: string; diff: string; truncated?: boolean; totalLines?: number };
    error?: string;
  }>;
  /** R9 Git 写操作：sessionId 定信任根，不接受 root；返回审计 step 与摘要。 */
  gitWrite: (input: GitWriteInput) => Promise<LocalAgentResult<GitWriteResult>>;
  /** R31 Git worktree：list / create / remove；sessionId 定信任根，不接受 root。 */
  gitWorktree: (input: GitWorktreeInput) => Promise<LocalAgentResult<GitWorktreeResult>>;
  /** 结果可用性：只传 sessionId + 相对路径；主进程 containment 后 shell.openPath。 */
  revealWorkspacePath: (input: {
    sessionId: string;
    relPath: string;
  }) => Promise<LocalAgentResult<{ ok: boolean; error?: string }>>;
  /** R31：用系统默认应用打开工作区普通文件；只传 sessionId + 相对路径。 */
  openWorkspaceFileExternal: (input: {
    sessionId: string;
    relPath: string;
  }) => Promise<LocalAgentResult<{ opened: boolean; error?: string }>>;

  // ── A-BRIDGE：连接中台高级操作（嵌套命名空间）────────────────────────────
  acfConsole: AcfConsoleBridge;
  /** C1（R361）：本机节点状态与重连（见上 PersonalNodeBridge）。 */
  personalNode: PersonalNodeBridge;

  // ── S9-BRIDGE：设置资源（target 为可选尾参；UI 不传时写 local-user）──────
  listSettingsTargets: () => Promise<SettingsBridgeEnvelope<SettingsTargetView[]>>;
  listMcpServers: (target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  saveMcpServer: (payload?: unknown, target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  deleteMcpServer: (id?: string, target?: string) => Promise<SettingsBridgeEnvelope<{ id: string }>>;
  listPlugins: (target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  setPluginEnabled: (id?: string, enabled?: boolean, target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  listSkills: (target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  saveSkill: (payload?: unknown, target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  deleteSkill: (id?: string, target?: string) => Promise<SettingsBridgeEnvelope<{ id: string }>>;
  listCommands: (target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  saveCommand: (payload?: unknown, target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  deleteCommand: (id?: string, target?: string) => Promise<SettingsBridgeEnvelope<{ id: string }>>;
  listHooks: (target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>;
  saveHook: (payload?: unknown, target?: string) => Promise<SettingsBridgeEnvelope<SettingsResourceView>>;
  deleteHook: (id?: string, target?: string) => Promise<SettingsBridgeEnvelope<{ id: string }>>;
  /** 工作区 hook 信任事实源（lead 决定是否接回 UI 替代 localStorage）。 */
  listHookTrust: (target?: string) => Promise<SettingsBridgeEnvelope<string[]>>;
  setHookTrust: (target?: string, id?: string, trusted?: boolean) => Promise<SettingsBridgeEnvelope<{ id: string; trusted: boolean }>>;
  /** R31：本地数据占用扫描（只读）。 */
  getStorageUsage: () => Promise<SettingsBridgeEnvelope<LocalStorageUsage>>;
  /** R31：清理明确缓存目录（仅 caches）。 */
  clearStorageCache: () => Promise<SettingsBridgeEnvelope<LocalStorageCleanResult>>;
}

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

export interface ApproveScopedPlanBridgeInput {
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

export interface ApproveScopedPlanBridgeResult {
  grant: LocalPlanApprovalGrantView | null;
  session: LocalSession | null;
}

export type LocalJobStatusView = 'running' | 'completed' | 'failed' | 'stopped';

export interface LocalJobSnapshotView {
  jobId: string;
  sessionId: string;
  label: string;
  command: string;
  args: string[];
  cwdRelative: string;
  status: LocalJobStatusView;
  pid: number | null;
  startedAt: number;
  startedAtIso: string;
  endedAt: number | null;
  endedAtIso: string | null;
  elapsedMs: number;
  exitCode: number | null;
  signal: string | null;
  errorMessage: string | null;
  outputTotalBytes: number;
  outputStartCursor: number;
  outputTruncated: boolean;
}

export interface LocalJobReadOutputView {
  jobId: string;
  sessionId: string;
  status: LocalJobStatusView;
  chunk: string;
  fromCursor: number;
  nextCursor: number;
  earliestCursor: number;
  totalBytes: number;
  droppedBeforeCursor: boolean;
  hasMore: boolean;
  eof: boolean;
}

export interface LocalJobStopResultView {
  jobId: string;
  stopped: boolean;
  alreadyTerminal: boolean;
  signalSent: 'SIGTERM' | 'SIGKILL' | null;
  status: LocalJobStatusView;
}

export interface StartLocalJobBridgeInput {
  sessionId: string;
  command: string;
  args?: readonly string[];
  cwd?: string;
  label?: string;
  env?: Readonly<Record<string, string>>;
}

export interface TerminalCommandBlockView {
  id: string;
  seq: number;
  command: string;
  outputPreview: string;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  status: 'running' | 'ok' | 'failed';
  redactionCount: number;
  outputTruncated: boolean;
}

/** Wave 58 DESKTOP-1：本地协同浏览只读快照与 URL 校验投影类型。 */
export interface LocalBrowserSnapshotBridgeView {
  id: string;
  url: string;
  finalUrl: string;
  origin: string;
  matchSource: 'default_localhost' | 'explicit_allowlist';
  capturedAt: string;
  durationMs: number;
  httpStatus: number;
  httpStatusText: string;
  contentType: string;
  bodyBytes: number;
  bodyTruncated: boolean;
  redirectsFollowed: number;
  responseHeaders: Record<string, string>;
  title: string;
  metaDescription: string;
  headings: Array<{ level: 1 | 2 | 3 | 4 | 5 | 6; text: string; id?: string }>;
  interactiveControls: Array<{
    tag: 'a' | 'button' | 'input' | 'select' | 'textarea' | 'form';
    type?: string;
    role?: string;
    label: string;
    name?: string;
    id?: string;
    href?: string;
    disabled: boolean;
  }>;
  domTextSummary: string;
  domTextTruncated: boolean;
  htmlMeta: {
    lang?: string;
    charset?: string;
    scriptCount: number;
    stylesheetCount: number;
    formCount: number;
    linkCount: number;
  };
  consoleEntries: Array<{
    level: 'error' | 'warn' | 'info';
    message: string;
    source?: string;
    line?: number;
    column?: number;
    stack?: string;
    timestamp: string;
  }>;
  networkErrors: Array<{
    url: string;
    method: string;
    status: number | null;
    statusText?: string;
    errorText?: string;
    durationMs?: number;
    timestamp: string;
  }>;
  redactionCount: number;
}

export type LocalBrowserCaptureBridgeResponse =
  | { ok: true; data: LocalBrowserSnapshotBridgeView }
  | { ok: false; error: string; errorCode?: string };

export type LocalBrowserUrlValidationBridgeView =
  | {
    ok: true;
    normalizedUrl: string;
    origin: string;
    protocol: 'http:' | 'https:';
    hostname: string;
    port: string;
    matchSource: 'default_localhost' | 'explicit_allowlist';
  }
  | {
    ok: false;
    errorCode: string;
    reason: string;
  };

/** Wave 58 DESKTOP-2：工作区声明式 Hooks 与本地脱敏 MCP 只读检查 / 干跑投影类型。 */
export type LocalHookEventBridge = 'PreToolUse' | 'PostToolUse' | 'OnSessionStop';
export type LocalHookActionBridge = 'deny_tool' | 'require_approval' | 'redact_output' | 'notify_banner';
export type LocalHookSeverityBridge = 'info' | 'warning' | 'danger';
export type LocalHookConfigStatusBridge =
  | 'loaded'
  | 'missing'
  | 'unsafe_path'
  | 'too_large'
  | 'parse_error'
  | 'invalid_schema';
export type LocalSessionStopStatusBridge = 'succeeded' | 'failed' | 'aborted' | 'stopped';

export interface LocalHookValidationIssueBridgeView {
  code: string;
  message: string;
  ruleIndex?: number;
  ruleId?: string;
  field?: string;
}

export interface LocalHookRuleBridgeView {
  id: string;
  name?: string;
  description?: string;
  event: LocalHookEventBridge;
  enabled: boolean;
  action: LocalHookActionBridge;
  matcher: {
    tool?: string;
    pathPrefix?: string;
    pathGlob?: string;
    argRegex?: string;
  };
  reason?: string;
  message?: string;
  severity: LocalHookSeverityBridge;
  pattern?: string;
  literal?: boolean;
  flags?: string;
  replacement?: string;
  sessionStatuses?: LocalSessionStopStatusBridge[];
}

export interface LoadedLocalHooksConfigBridgeView {
  workspaceRoot: string;
  configPath: string;
  status: LocalHookConfigStatusBridge;
  version: number;
  sizeBytes: number;
  rules: LocalHookRuleBridgeView[];
  issues: LocalHookValidationIssueBridgeView[];
  loadedAt: string;
}

export interface LocalMcpServerBridgeView {
  name: string;
  transport: 'stdio' | 'http' | 'sse' | 'unknown';
  enabled: boolean;
  command?: string;
  args: string[];
  url?: string;
  envKeys: string[];
  maskedEnv: Array<{ key: string; masked: '••••••••'; sensitive: boolean }>;
  hasEnvSecrets: boolean;
  headerKeys: string[];
  hasHeaderSecrets: boolean;
}

export interface WorkspaceLocalMcpInspectionBridgeView {
  workspaceRoot: string;
  sourcePath: '.acf/mcp.json' | '.mcp.json' | null;
  status: LocalHookConfigStatusBridge;
  sizeBytes: number;
  servers: LocalMcpServerBridgeView[];
  issues: LocalHookValidationIssueBridgeView[];
  inspectedAt: string;
}

export interface WorkspaceHooksAndMcpSnapshotBridgeView {
  hooks: LoadedLocalHooksConfigBridgeView;
  mcp: WorkspaceLocalMcpInspectionBridgeView;
}

export interface DryRunHookResultBridgeView {
  event: LocalHookEventBridge;
  toolName: string;
  path?: string;
  decision: 'allow' | 'require_approval' | 'deny';
  reason?: string;
  matchedRules: Array<{
    ruleId: string;
    ruleName?: string;
    event: LocalHookEventBridge;
    action: LocalHookActionBridge;
    severity: LocalHookSeverityBridge;
    reason?: string;
    message?: string;
  }>;
  notices: Array<{
    ruleId: string;
    ruleName?: string;
    event: LocalHookEventBridge;
    severity: LocalHookSeverityBridge;
    message: string;
  }>;
  redactedOutput?: string;
  redactionCount: number;
  appliedRedactionRuleIds: string[];
}

export interface LocalAgentSubBridge {
  approveScopedPlan: (input: ApproveScopedPlanBridgeInput) => Promise<
    LocalAgentResult<ApproveScopedPlanBridgeResult>
  >;
  startJob: (input: StartLocalJobBridgeInput) => Promise<LocalAgentResult<LocalJobSnapshotView | null>>;
  getJobStatus: (jobId: string) => Promise<LocalAgentResult<LocalJobSnapshotView | null>>;
  listJobs: (sessionId?: string | { sessionId?: string }) => Promise<LocalAgentResult<LocalJobSnapshotView[]>>;
  readJobOutput: (input: {
    jobId: string;
    cursor?: number;
    maxBytes?: number;
  }) => Promise<LocalAgentResult<LocalJobReadOutputView | null>>;
  stopJob: (
    input: string | { jobId: string; force?: boolean; graceMs?: number },
  ) => Promise<LocalAgentResult<LocalJobStopResultView | null>>;
  onJobChanged: (cb: (snapshot: LocalJobSnapshotView) => void) => () => void;
  terminalBlocks: (sessionId: string) => Promise<LocalAgentResult<TerminalCommandBlockView[]>>;
  terminalLastFailedBlock: (sessionId: string) => Promise<LocalAgentResult<TerminalCommandBlockView | null>>;
  /** Wave 58 DESKTOP-1：本地协同浏览只读快照、URL 校验与显式白名单管理。 */
  captureBrowserSnapshot?: (input: {
    url: string;
    allowlist?: readonly string[];
    timeoutMs?: number;
  }) => Promise<LocalBrowserCaptureBridgeResponse>;
  validateBrowserUrl?: (
    input: string | { url: string; allowlist?: readonly string[] },
  ) => Promise<LocalAgentResult<LocalBrowserUrlValidationBridgeView>>;
  getBrowserAllowlist?: () => Promise<LocalAgentResult<string[]>>;
  setBrowserAllowlist?: (entries: readonly string[]) => Promise<LocalAgentResult<string[]>>;
  formatBrowserErrorsPrompt?: (input: {
    snapshot?: LocalBrowserSnapshotBridgeView;
    locale?: 'zh' | 'en';
    maxBytes?: number;
    includeDomSummary?: boolean;
  }) => Promise<LocalAgentResult<string>>;
  /** Wave 58 DESKTOP-2：工作区声明式 Hooks 与本地脱敏 MCP 只读检查 / 演练测试。 */
  inspectWorkspaceHooksAndMcp?: (input: {
    sessionId?: string;
    workspaceRoot?: string;
    root?: string;
  }) => Promise<LocalAgentResult<WorkspaceHooksAndMcpSnapshotBridgeView | null>>;
  dryRunWorkspaceHooks?: (input: {
    sessionId?: string;
    workspaceRoot?: string;
    root?: string;
    event?: LocalHookEventBridge;
    toolName: string;
    path?: string;
    argsText?: string;
    sampleOutput?: string;
    sessionStatus?: LocalSessionStopStatusBridge;
  }) => Promise<LocalAgentResult<DryRunHookResultBridgeView | null>>;
}

// ── 本轮新增方法的编译期存在性 / 形状断言（仿 _SwitchTabAcceptsString）──────
type _AcfConsoleSessionIsDesensitized = Assert<
  _Eq<keyof AcfSessionView, 'username' | 'role' | 'expiresAt' | 'authenticated'>
>;
type _AcfConsoleIsNamespaced = Assert<
  'acfConsole' extends keyof ElectronApiBridge ? true : false
>;
type _AcfConsoleLoginTakesCredentials = Assert<
  Parameters<ElectronApiBridge['acfConsole']['login']>[0] extends {
    username: string;
    password: string;
  }
    ? true
    : false
>;
type _AcfConsoleDecideCarriesReason = Assert<
  'reason' extends keyof Parameters<ElectronApiBridge['acfConsole']['decideApproval']>[0]
    ? true
    : false
>;
/** Round3：一键注册入参不含 source（主进程钉死 login，防渲染层伪造归属）。 */
type _AcfRegisterForUserCannotSpoofSource = Assert<
  'source' extends keyof Parameters<ElectronApiBridge['acfConsole']['registerForUser']>[0]
    ? false
    : true
>;
type _AcfRequestBindingTakesExecutorId = Assert<
  'executorId' extends keyof Parameters<ElectronApiBridge['acfConsole']['requestBinding']>[0]
    ? true
    : false
>;
/** 本地审批的 scope/reason 必须过桥——真机 E2E 曾抓到 preload 漏传导致授权范围失效。 */
type _LocalDecideCarriesScope = Assert<
  'scope' extends keyof Parameters<ElectronApiBridge['decideApproval']>[0] ? true : false
>;
type _LocalDecideCarriesReason = Assert<
  'reason' extends keyof Parameters<ElectronApiBridge['decideApproval']>[0] ? true : false
>;
type _StartAppTakesIdAndReleaseKey = Assert<
  Parameters<ElectronApiBridge['startApp']>[0] extends string
    ? Parameters<ElectronApiBridge['startApp']>[1] extends string
      ? true
      : false
    : false
>;
type _StopAppTakesIdAndReleaseKey = Assert<
  Parameters<ElectronApiBridge['stopApp']>[0] extends string
    ? Parameters<ElectronApiBridge['stopApp']>[1] extends string
      ? true
      : false
    : false
>;
/** 本机程序投影不携带绝对路径，日志入口由 appId+releaseKey 在 preload 内反查。 */
type _LocalDeployedAppHasNoAbsolutePath = Assert<
  'logPath' extends keyof LocalDeployedAppView ? false : true
>;
type _LocalAppControlTakesIdAndReleaseKey = Assert<
  Parameters<ElectronApiBridge['localAgentStartApp']>[0] extends string
    ? Parameters<ElectronApiBridge['localAgentStartApp']>[1] extends string
      ? true
      : false
    : false
>;
type _WorkspaceFileListIsBounded = Assert<
  ReturnType<ElectronApiBridge['listWorkspaceFiles']> extends Promise<LocalAgentResult<string[]>>
    ? true
    : false
>;
type _WorkspaceDirListIsBounded = Assert<
  ReturnType<NonNullable<ElectronApiBridge['listWorkspaceDir']>> extends Promise<
    LocalAgentResult<WorkspaceDirListingView>
  >
    ? true
    : false
>;
type _SessionSearchIsBounded = Assert<
  ReturnType<ElectronApiBridge['searchSessions']> extends Promise<LocalAgentResult<LocalSessionSearchHit[]>>
    ? true
    : false
>;
type _WorkspaceFileContentIsBounded = Assert<
  ReturnType<ElectronApiBridge['readWorkspaceFile']> extends Promise<
    LocalAgentResult<WorkspaceFileView>
  >
    ? true
    : false
>;
/** 打开目录只接受 sessionId + 相对路径，绝不把 workspaceRoot 绝对路径交给 renderer。 */
type _RevealWorkspacePathIsRelative = Assert<
  'workspaceRoot' extends keyof Parameters<ElectronApiBridge['revealWorkspacePath']>[0] ? false : true
>;
/** S9 桥：save 的第二参是 target；返回值必须是统一信封而非裸数据。 */
type _SettingsSaveCarriesTarget = Assert<
  Parameters<ElectronApiBridge['saveMcpServer']>[1] extends string | undefined ? true : false
>;
type _SettingsListReturnsEnvelope = Assert<
  ReturnType<ElectronApiBridge['listHooks']> extends Promise<SettingsBridgeEnvelope<SettingsResourceView[]>>
    ? true
    : false
>;
type _GitWorktreeIsSessionScoped = Assert<
  'workspaceRoot' extends keyof Parameters<ElectronApiBridge['gitWorktree']>[0] ? false : true
>;
type _OpenWorkspaceFileExternalIsRelative = Assert<
  'workspaceRoot' extends keyof Parameters<ElectronApiBridge['openWorkspaceFileExternal']>[0] ? false : true
>;
type _StorageUsageReturnsEnvelope = Assert<
  ReturnType<ElectronApiBridge['getStorageUsage']> extends Promise<SettingsBridgeEnvelope<LocalStorageUsage>>
    ? true
    : false
>;

/** R16 净室：本地凭据保险库窄桥（preload 的 exposeInMainWorld('acfCredentialVault')）。 */
export interface AcfCredentialVaultEnvelope<T> {
  ok: boolean;
  data?: T;
  code?: string;
  error?: string;
}
export interface AcfCredentialVaultUseView {
  useId: string;
  requestId: string;
  credentialRef: string;
  sinkId: string;
  origin: string;
  actor: string;
  sessionId: string;
  state: string;
  createdAt: number;
  deliveredAt: number | null;
  settledAt: number | null;
  outcome: 'ok' | 'failed' | null;
  revokedReason: 'stop' | 'approval_revoked' | 'local_epoch' | null;
  uncertainReason: string | null;
}
export interface AcfCredentialVaultBridge {
  status(): Promise<AcfCredentialVaultEnvelope<{ credentials: number; activeUses: number; epoch: number; sinks: number }>>;
  list(): Promise<AcfCredentialVaultEnvelope<Array<{ ref: string; label: string | null; createdAt: number; updatedAt: number }>>>;
  sinks(): Promise<AcfCredentialVaultEnvelope<Array<{ id: string; origin: string; label: string }>>>;
  beginUse(input: {
    requestId: string;
    credentialRef: string;
    sinkId: string;
    actor: string;
    sessionId: string;
  }): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  prepare(useId: string): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  submit(useId: string): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  recordOutcome(input: {
    useId: string;
    eventId: string;
    outcome: 'ok' | 'failed';
  }): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  settle(useId: string): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  cancel(useId: string): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  useStatus(useId: string): Promise<AcfCredentialVaultEnvelope<AcfCredentialVaultUseView>>;
  useList(input?: { sessionId?: string; limit?: number }): Promise<AcfCredentialVaultEnvelope<{
    uses: AcfCredentialVaultUseView[];
    total: number;
    truncated: boolean;
  }>>;
}

declare global {
  interface Window {
    electronAPI: ElectronApiBridge;
    acfCredentialVault: AcfCredentialVaultBridge;
  }
}

export {};
