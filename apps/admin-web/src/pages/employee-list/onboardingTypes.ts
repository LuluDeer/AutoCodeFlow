/**
 * W63-5 · 一句话雇员工抽屉的前端视图模型（合同 docs/plan/digital-employee-closeloop-v1.md §3）。
 *
 * 类型放 pages 目录而不是 api 目录：`scripts/check-web-type-drift.mjs` 只扫
 * `src/api/*.ts` 的顶格类型声明，与 chatGroupTypes.ts / roundtablesTypes.ts 既有做法一致。
 *
 * 后端字段全部按合同归一：草稿卡里每个区块都可能因 AI 缺席/解析失败而降级，
 * `normalizeOnboardingDraft` 把不可信响应收敛成**有界合法形状**，UI 不猜字段、不渲染 undefined。
 */

export type OnboardingDraftSource = 'ai' | 'heuristic';

export interface OnboardingTriggerConfig {
  kind: string;
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}

export interface OnboardingGrantRequest {
  capabilityKey: string;
  reason: string;
}

export interface OnboardingDraft {
  draftId: string;
  name: string;
  title: string;
  personaPrompt: string;
  capabilitySet: string[];
  triggerConfig: OnboardingTriggerConfig[];
  memoryPolicy: Record<string, unknown>;
  approvalPolicy: Record<string, unknown>;
  grantRequests: OnboardingGrantRequest[];
  risks: string[];
  source: OnboardingDraftSource;
}

export interface OnboardingDraftRequest {
  description: string;
  projectId?: string;
}

export interface OnboardingApplyRequest {
  confirmName?: string;
  acceptCapabilityKeys?: string[];
}

export interface OnboardingApplyResult {
  employeeId: string;
  versionId: string;
  pendingGrants: string[];
}

const TRIGGER_DEFAULT_TIMEZONE = 'UTC';
const MAX_CAPABILITY_KEY_LENGTH = 80;
const MAX_RISK_ITEMS = 8;
const MAX_RISK_LENGTH = 300;

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringArray(value: unknown, max = 64): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed === '' || trimmed.length > MAX_CAPABILITY_KEY_LENGTH) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeTrigger(raw: unknown): OnboardingTriggerConfig[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const row = raw as Record<string, unknown>;
  const expression = asString(row.expression).trim();
  const timezone = asString(row.timezone).trim() || TRIGGER_DEFAULT_TIMEZONE;
  const kind = asString(row.kind).trim() || 'cron';
  if (expression === '') return [];
  const params = row.params === undefined ? undefined : asRecord(row.params);
  return [params === undefined ? { kind, expression, timezone } : { kind, expression, timezone, params }];
}

function normalizeGrantRequest(raw: unknown): OnboardingGrantRequest[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const row = raw as Record<string, unknown>;
  const capabilityKey = asString(row.capabilityKey).trim();
  if (capabilityKey === '') return [];
  return [{ capabilityKey, reason: asString(row.reason).trim() }];
}

/**
 * 把 `POST /employee-onboarding/draft` 的响应收敛成有界草稿卡。
 *
 * 返回 null = 结构不可用（缺 draftId / 缺岗位名），调用方应显示错误而不是渲染半张卡。
 */
export function normalizeOnboardingDraft(raw: unknown): OnboardingDraft | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const draftId = asString(row.draftId).trim();
  const name = asString(row.name).trim();
  if (draftId === '' || name === '') return null;
  const risks = Array.isArray(row.risks)
    ? row.risks
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, MAX_RISK_LENGTH))
        .filter((item) => item !== '')
        .slice(0, MAX_RISK_ITEMS)
    : [];
  const triggerConfig = Array.isArray(row.triggerConfig)
    ? row.triggerConfig.flatMap(normalizeTrigger).slice(0, 16)
    : [];
  const grantRequests = Array.isArray(row.grantRequests)
    ? row.grantRequests.flatMap(normalizeGrantRequest).slice(0, 32)
    : [];
  return {
    draftId,
    name,
    title: asString(row.title).trim(),
    personaPrompt: asString(row.personaPrompt).trim(),
    capabilitySet: asStringArray(row.capabilitySet, 64),
    triggerConfig,
    memoryPolicy: asRecord(row.memoryPolicy),
    approvalPolicy: asRecord(row.approvalPolicy),
    grantRequests,
    risks,
    source: row.source === 'heuristic' ? 'heuristic' : 'ai',
  };
}

/**
 * 组装 apply 请求体。
 *
 * - `acceptCapabilityKeys` 显式传数组（后端语义：与草稿能力集取交集；空数组 = 一个都不接受）；
 * - 只保留草稿里真实存在的能力 key，避免用户勾选态与草稿漂移后把未知 key 送上去 400；
 * - `confirmName` 去掉首尾空白后非空才带，空串由调用方在 UI 侧拦下。
 */
export function buildOnboardingApplyPayload(
  draft: OnboardingDraft,
  confirmName: string,
  acceptedCapabilityKeys: readonly string[],
): OnboardingApplyRequest {
  const allowed = new Set(draft.capabilitySet);
  const accepted: string[] = [];
  for (const key of acceptedCapabilityKeys) {
    if (allowed.has(key) && !accepted.includes(key)) accepted.push(key);
  }
  const payload: OnboardingApplyRequest = { acceptCapabilityKeys: accepted };
  const name = confirmName.trim();
  if (name !== '') payload.confirmName = name;
  return payload;
}

/** 草稿令牌相关错误原因（后端 AppError params.reason，稳定机器串）。 */
export type OnboardingDraftErrorReason = 'DRAFT_EXPIRED' | 'DRAFT_INVALID';

function readErrorBody(err: unknown): Record<string, unknown> | null {
  if (err === null || typeof err !== 'object') return null;
  const raw = err as Record<string, unknown>;
  // 兼容两种形态：拦截器 reject 的 err.response?.data 对象，以及原始 axios error。
  const response = raw['response'];
  if (response !== null && typeof response === 'object') {
    const data = (response as Record<string, unknown>)['data'];
    if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
  }
  return raw;
}

/**
 * 从 apply 失败的 reject 值里读出草稿错误原因
 * （errorCode=VALIDATION_FAILED + params.reason）。
 *
 * 读不到 / 不是草稿类错误一律返回 null —— 调用方据此只对「已过期」给恢复入口，
 * 其余错误保持原有展示。
 */
export function onboardingDraftErrorReason(err: unknown): OnboardingDraftErrorReason | null {
  const body = readErrorBody(err);
  if (!body || body['errorCode'] !== 'VALIDATION_FAILED') return null;
  const params = body['params'];
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return null;
  const reason = (params as Record<string, unknown>)['reason'];
  if (reason === 'DRAFT_EXPIRED' || reason === 'DRAFT_INVALID') return reason;
  return null;
}

/** apply 响应归一：缺 employeeId 视为失败（不能让抽屉跳到一个假详情页）。 */
export function normalizeOnboardingApplyResult(raw: unknown): OnboardingApplyResult | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const employeeId = asString(row.employeeId).trim();
  if (employeeId === '') return null;
  return {
    employeeId,
    versionId: asString(row.versionId).trim(),
    pendingGrants: asStringArray(row.pendingGrants, 32),
  };
}
