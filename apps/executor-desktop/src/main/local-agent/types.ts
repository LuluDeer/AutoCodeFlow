/**
 * 离线本地 Agent 工作台共享类型。
 * 形状严格对齐 artifacts/overhaul/contracts/local-workbench-ipc.md §1。
 * renderer 可复刻同形（不得从 main 目录跨层 import 运行时代码）。
 */
import type { LocalPlanApprovalGrant } from './local-plan-exit';

export type LocalSessionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

/** 单会话权限模式：缺省等价 'guarded'（按需审批）；'plan' 只读规划；'full_access' 自动放行。 */
export type SessionPermissionMode = 'guarded' | 'plan' | 'full_access';
export const SESSION_PERMISSION_MODES: readonly SessionPermissionMode[] = [
  'guarded',
  'plan',
  'full_access',
] as const;

/** 稳定失败码：UI 按码选 CTA，绝不从文案反推。 */
export type LocalFailureCode =
  | 'llm_unauthorized'
  | 'llm_unreachable'
  | 'approval_denied'
  | 'aborted'
  | 'tool_failed'
  | 'executor_restart'
  | 'unknown';

/** 失败所处阶段；与步骤 kind 对得上，缺字段时 UI 回落 run。 */
export type LocalFailureStage = 'preflight' | 'plan' | 'trial' | 'verify' | 'run';

/**
 * 终态失败结构。hint 为固定可行动短句，不含 token / URL / 绝对路径。
 * 与 renderer/local-agent/types.ts、renderer/electron-api.d.ts 三处同形。
 */
export interface LocalFailure {
  code: LocalFailureCode;
  stage: LocalFailureStage;
  stepSeq?: number;
  retryable: boolean;
  hint: string;
}

export interface LocalSessionSummary {
  id: string;              // uuid
  title: string;           // 用户首条 prompt 截断 80 字
  goal: string;            // 完整首条 prompt
  workspaceRoot: string;   // 本地工作目录（绝对路径，仅 renderer 展示 basename）
  /** 派生来源父会话 id；旧数据不含该字段。 */
  parentId?: string;
  /** 派生来源步骤锚点：对应父会话 step 的 stepId（不是 seq）；仅 parentId 存在时有效，旧数据缺省。 */
  originStepId?: string;
  status: LocalSessionStatus;
  createdAt: string;       // ISO
  updatedAt: string;
  model: string;           // provider/model 标签
  /** 单会话权限模式：缺省等价 'guarded'（按需审批）；'plan' 只读规划；'full_access' 自动放行。 */
  permissionMode?: SessionPermissionMode;
  /** Wave 57 DESKTOP-1：结构化 Plan Exit 审批授予范围（含 SHA-256 计划摘要与收窄工具/路径/副作用上限）。 */
  activePlanGrant?: LocalPlanApprovalGrant;
  /** R27：会话级思考档位覆盖；缺省跟随模型配置，'off' 表示显式关闭。 */
  thoughtLevel?: string;
  /** 审批记忆规则：tool 命中后不再弹出审批；session 随会话落盘，workspace 另存工作区规则文件。 */
  approvalRules?: LocalApprovalRule[];
  error?: string;
  /** 失败卡的唯一事实源；成功/运行中的会话不带该字段。 */
  lastFailure?: LocalFailure;
  /** 单次运行世代：startRun 递增，取消/重启后旧的落盘写入因 epoch 失配被丢弃。 */
  runEpoch?: number;
  /** 全局并发闸排队态：只有 status=queued 且仍在待恢复队列时存在。 */
  resumeState?: 'queued';
  /** 待恢复队列位置（1 起）；与 resumeState 同存同灭。 */
  resumeQueuePosition?: number;
  /** 入队时可见的排队总数；位置刷新后同步更新。 */
  resumeQueueTotal?: number;
  /** 最近一次「已读到」的光标（ISO）；null=已读，缺省=旧数据未读状态未知。 */
  unreadAt?: string | null;
  /** 侧栏置顶；缺省 false。 */
  pinned?: boolean;
  /** 侧栏归档；缺省 false。 */
  archived?: boolean;
  /** 侧栏分组；缺字段视为未分组。 */
  groupId?: string | null;
  /** 侧栏手动排序序号；越小越靠前，缺省按 updatedAt。 */
  order?: number;
}

/** 终端 PTY 会话创建输入；真实 workspaceRoot 必须由主进程按 sessionId 校验。 */
export interface TerminalSessionInput {
  sessionId: string;
  workspaceRoot: string;
}

/** 终端 PTY 会话创建返回。 */
export interface TerminalSessionResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
}

/** 终端输出广播载荷（不含 env/cwd/token）。 */
export interface TerminalDataPayload {
  sessionId: string;
  data: string;
}

export interface LocalSession extends LocalSessionSummary {
  steps: LocalStep[];
  approvals: LocalApproval[];
}

export interface LocalApprovalRule {
  tool: string;
  /** R93：精确规则指纹 = SHA-256(tool + '\n' + 归一化参数) 前 16 位；按 tool 名存的旧规则（无此字段）读取即丢弃。 */
  fingerprint: string;
  decision: 'grant' | 'deny';
  scope: string;           // 'session' | 'workspace'（保留 string 兼容旧数据）
}

export interface LocalToolPart {
  tool: string;
  status: 'running' | 'ok' | 'error';
  input?: string;          // 已脱敏、截断
  output?: string;         // 已脱敏、截断 2000 字
  /** edit 成功的替换片段：before/after 原文已脱敏、各 ≤2KB；edit 失败不带该字段。 */
  change?: { path: string; before: string; after: string };
}

/**
 * 本步 LLM 调用的用量；字段全部可选——响应没带就缺字段，UI 显示「—」，绝不补 0。
 * 与 renderer/local-agent/types.ts、renderer/electron-api.d.ts 三处同形。
 */
export interface LocalStepUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** 仅当上游响应明确给出成本时使用；本地不按模型价目推算。 */
  costUsd?: number;
}

export interface LocalStep {
  seq: number;
  /** 稳定身份锚点：由 runner/service 分配，normalize 白名单保留；seq 可重排，stepId 不变。 */
  stepId?: string;
  kind: 'user' | 'assistant' | 'plan' | 'tool' | 'trial' | 'file' | 'verify' | 'system';
  summary: string;
  detail?: string;
  timestamp: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolPart?: LocalToolPart;
  /** 结论步的结构化产物清单：run 结束由 runner 从 runtime file 事件回写，去重有界。 */
  writtenFiles?: string[];
  usage?: LocalStepUsage;
}

export interface LocalApproval {
  key: string;
  title: string;
  detail: string;
  createdAt: string;
  status: 'pending' | 'granted' | 'denied';
  /** 缺省 once：仅本次生效；session/workspace 写入记忆规则。 */
  scope?: 'once' | 'session' | 'workspace';
  /** 拒绝理由，回写到触发步骤 detail + toolPart.output。 */
  reason?: string;
  /** 规则匹配用的工具标识（如 local.trialRun）。 */
  tool?: string;
  /** R16：宿主声明的可选审批选项 id（读侧只按此渲染；缺失时显示降级态、不猜按钮）。 */
  optionIds?: string[];
  /** R16：审批策略指纹（宿主按当时生效策略计算，摘要展示用）。 */
  policyFingerprint?: string;
  /** R16：请求参数摘要（规范化后 SHA-256 前 16 位）。 */
  argsDigest?: string;
  /** R93：本审批单对应的规则指纹（批准 session/workspace 时按它落规则；同 tool 不同参不命中）。 */
  ruleFingerprint?: string;
  /** R16：裁决人（local=本机操作者，rule=审批规则自动裁决）。 */
  decidedBy?: string;
  /** R16：裁决时刻（ISO）。 */
  decidedAt?: string;
  /** R16：宿主给出的受影响路径（相对路径、去重、有界）。 */
  affectedPaths?: string[];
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
  /** 可选思考 Token 预算（适用于按 token 预算控制思考的模型，如 extended thinking）。 */
  thinkingBudget?: number;
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsJsonSchema?: boolean;
  supportsWebSearch?: boolean;
}

export interface LocalProviderConfig {
  kind: 'openai-compatible';
  label?: string;
  baseUrl: string;         // OpenAI 兼容 /v1/chat/completions
  apiKey?: string;         // 存 ConfigStore 时用 safeStorage 加密；渲染层只见掩码
  model: string;
  models?: string[];       // 单供应商多模型列表（model 为默认主模型）
  modelConfigs?: Record<string, LocalModelConfig>; // 按模型 ID 独立存储的参数与能力
  apiFormat?: ProviderApiFormat;
  contextWindow?: number;  // 默认回退上下文窗口（兼容旧数据）
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ProviderReasoningEffort;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface LocalProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  models?: string[];
}
