/**
 * 离线本地 Agent 工作台共享类型。
 * 形状严格对齐 artifacts/overhaul/contracts/local-workbench-ipc.md §1。
 * renderer 可复刻同形（不得从 main 目录跨层 import 运行时代码）。
 */

export type LocalSessionStatus =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface LocalSession {
  id: string;              // uuid
  title: string;           // 用户首条 prompt 截断 80 字
  goal: string;            // 完整首条 prompt
  workspaceRoot: string;   // 本地工作目录（绝对路径，仅 renderer 展示 basename）
  status: LocalSessionStatus;
  createdAt: string;       // ISO
  updatedAt: string;
  model: string;           // provider/model 标签
  steps: LocalStep[];
  approvals: LocalApproval[];
  /** 审批记忆规则：tool 命中后不再弹出审批；session 随会话落盘，workspace 另存工作区规则文件。 */
  approvalRules?: LocalApprovalRule[];
  error?: string;
}

export interface LocalApprovalRule {
  tool: string;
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
  kind: 'user' | 'assistant' | 'plan' | 'tool' | 'trial' | 'file' | 'verify' | 'system';
  summary: string;
  detail?: string;
  timestamp: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolPart?: LocalToolPart;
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
}

export interface LocalProviderConfig {
  kind: 'openai-compatible';
  baseUrl: string;         // OpenAI 兼容 /v1/chat/completions
  apiKey?: string;         // 存 ConfigStore 时用 safeStorage 加密；渲染层只见掩码
  model: string;
  temperature?: number;
  maxTokens?: number;
}
