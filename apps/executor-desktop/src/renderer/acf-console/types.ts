/**
 * 连接中台高级操作（AcfConsole）的渲染层类型。
 *
 * 安全边界：渲染层只见 getSession 返回的**脱敏四字段**视图，绝不持有 access/
 * refresh token；登录密码只在提交瞬间经 IPC 传入主进程，不进任何 state。
 *
 * 这里同时定义 `window.electronAPI.acfConsole` 的最小桥接口。它是渲染层自己
 * 的局部声明——不依赖 electron-api.d.ts 的编译期改动，旧版 preload 缺方法时
 * api.ts 的 typeof 守卫会给出可读错误，页面渲染成错误条而非整树卸载。
 */

/** 契约 A-CORE：getSession 只回这四个字段；未登录时回 null。 */
export interface AcfSessionView {
  username: string;
  role: string;
  expiresAt: number;
  authenticated: boolean;
}

/** A-BRIDGE / A-CORE 共用的 IPC 包络。 */
export interface AcfEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface AcfLoginInput {
  username: string;
  password: string;
}

export type AcfDecision = 'grant' | 'deny';

export interface AcfDecisionInput {
  sessionId: string;
  key: string;
  decision: AcfDecision;
  reason?: string;
}

export interface AcfPublishInput {
  id: string;
  /** preload 契约：true = 由主进程决定最小版本递增（patch）。 */
  bump: boolean;
  changelog?: string;
}

export interface AcfAssignInput {
  id: string;
  version: string;
  executorId: string;
  executorAddress: string;
}

/** 设备关联来源（D3/D2 契约）：登录一键注册 = login；机器 token 直接注册 = direct。 */
export type AcfDeviceSource = 'login' | 'direct' | 'unknown';

/** 关联申请状态判据 token（结合 approval.status + repeat，见 view-model.bindingRequestToken）。 */
export type AcfBindingStatusToken =
  | 'none'
  | 'pending'
  | 'granted'
  | 'denied'
  | 'expired'
  | 'unknown';

/** 一键注册本机入参：渲染层只给 appName/address，其余由白名单消毒后透传。 */
export interface AcfRegisterInput {
  appName: string;
  address: string;
  deviceFingerprint?: string;
  type?: string;
  version?: string;
  capabilities?: string[];
  runtime?: string[];
}

export interface AcfBindingRequestInput {
  executorId: string;
}

/** 员工会话入参：没有 nodeId 字段——它由主进程从 personal-node 绑定注入。 */
export interface AcfEmployeeSessionStartInput {
  employeeId: string;
  prompt: string;
  title?: string;
}

/** window.electronAPI.acfConsole 的最小形状（嵌套对象，不与 localAgent 扁平方法冲突）。 */
export interface AcfConsoleBridge {
  login(input: AcfLoginInput): Promise<AcfEnvelope>;
  logout(): Promise<AcfEnvelope>;
  getSession(): Promise<AcfEnvelope<AcfSessionView | null>>;
  listPendingApprovals(limit?: number): Promise<AcfEnvelope>;
  decideApproval(input: AcfDecisionInput): Promise<AcfEnvelope>;
  listSopDrafts(): Promise<AcfEnvelope>;
  publishSop(input: AcfPublishInput): Promise<AcfEnvelope>;
  assignSop(input: AcfAssignInput): Promise<AcfEnvelope>;
  listExecutors(): Promise<AcfEnvelope>;
  listProjects(): Promise<AcfEnvelope>;
  getSystemConfig(key: string): Promise<AcfEnvelope>;
  /** D3 新增三方法：lead 集成阶段在 preload/index.ts 以字面量 channel 补齐。 */
  registerForUser(input: AcfRegisterInput): Promise<AcfEnvelope>;
  listMyExecutors(): Promise<AcfEnvelope>;
  requestBinding(input: AcfBindingRequestInput): Promise<AcfEnvelope>;
  /** 可选的新入口：旧 preload 缺此方法时只让本功能原位报错，不牵连整条桥。 */
  startEmployeeSession?(input: AcfEmployeeSessionStartInput): Promise<AcfEnvelope>;
  /** 可选探针：后端未实现时返回 ok:false，页面不依赖它。 */
  testConnection?: () => Promise<AcfEnvelope>;
}

export type BridgeMethod = keyof AcfConsoleBridge;

/** 页面状态机的三种宏观阶段。 */
export type ConsoleStage = 'unconfigured' | 'login' | 'ready';

/** 归一化后的列表视图（只保留渲染需要的字段，绝不携带 token/密码）。 */
export interface ApprovalView {
  sessionId: string;
  key: string;
  reason: string;
  toolName: string;
  createdAt: string;
  status: string;
  identity: string;
}

export interface SopDraftView {
  id: string;
  slug: string;
  title: string;
  currentVersion: string;
  status: string;
  updatedAt: string;
  createdBy: string;
}

export interface ExecutorView {
  id: string;
  name: string;
  address: string;
  status: string;
}

/** 我的设备视图：在 ExecutorView 基础上带 source 标签与绑定申请判据所需字段。 */
export interface DeviceView {
  id: string;
  name: string;
  address: string;
  status: string;
  source: AcfDeviceSource;
  /** 本设备是否已存在关联申请（来自 binding-request 返回的 approvalKey/status）。 */
  bindingStatus: AcfBindingStatusToken;
  bindingKey: string;
}

export interface ProjectView {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

/** 状态标签 token；i18n key 由页面拼 `acfConsole.status.<token>`。 */
export type AcfStatusToken =
  | 'pending'
  | 'granted'
  | 'denied'
  | 'expired'
  | 'draft'
  | 'published'
  | 'deprecated'
  | 'online'
  | 'offline'
  | 'unknown';

/* ── C1（R361）：本机 personal 节点 ─────────────────────────────────────────
 *
 * 与 A-CORE 同一条纪律：渲染层只拿脱敏状态（nodeId 前 8 位 / 指纹末 8 位 /
 * 脱敏错误串），设备令牌与全量指纹永不跨桥。
 */

export type PersonalNodeStateToken =
  | 'unauthenticated'
  | 'idle'
  | 'registering'
  | 'online'
  | 'offline'
  | 'conflict'
  | 'error';

export interface PersonalNodeStatusView {
  state: PersonalNodeStateToken;
  nodeId: string | null;
  fingerprintTail: string;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  clientVersion: string;
}

/** `window.electronAPI.personalNode` 的最小桥接口（渲染层局部声明）。 */
export interface PersonalNodeBridge {
  getStatus(): Promise<AcfEnvelope<PersonalNodeStatusView | null>>;
  reconnect(): Promise<AcfEnvelope<PersonalNodeStatusView | null>>;
  onChanged(cb: (status: PersonalNodeStatusView) => void): () => void;
}
