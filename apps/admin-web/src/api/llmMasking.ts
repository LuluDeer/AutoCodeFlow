/**
 * 企业级 LLM 网关可逆 PII / 密钥脱敏策略与实时演练沙箱 API 客户端。
 *
 * 后端路由前缀 `/api/ai/llm-gateway/masking-policy`（`client` baseURL 已含 `/api`）：
 * - `GET  /ai/llm-gateway/masking-policy`         读取当前生效脱敏策略及 SHA-256 指纹
 * - `PUT  /ai/llm-gateway/masking-policy`         校验并保存脱敏策略（写审计日志）
 * - `POST /ai/llm-gateway/masking-policy/preview` 实时 Try Masking 演练沙箱
 *
 * 对象契约接口定义在 `pages/settings/llm-gateway/LlmMaskingSandboxTab.tsx`，
 * 避免在 `src/api/*.ts` 新增手写顶层 interface 触发 web-type-drift 棘轮。
 */
import { client } from './client';
import type {
  MaskingGlossaryEntry,
  MaskingPolicyOverride,
  MaskingPolicyView,
  MaskingPreviewRequest,
  MaskingPreviewResponse,
  UpdateMaskingPolicyPayload,
} from '../pages/settings/llm-gateway/LlmMaskingSandboxTab';

export type {
  MaskingCategoryPolicy,
  MaskingGlossaryEntry,
  MaskingPolicyOverride,
  MaskingPolicyView,
  MaskingPreviewRequest,
  MaskingPreviewResponse,
  MaskingStats,
  PartialMaskingCategoryPolicy,
  UpdateMaskingPolicyPayload,
} from '../pages/settings/llm-gateway/LlmMaskingSandboxTab';

/** 全局脱敏执行模式（与后端 `MASKING_MODES` 一致）。 */
export const MASKING_MODES = ['mask', 'warn', 'block'] as const;
export type MaskingMode = (typeof MASKING_MODES)[number];

/** 单类 PII / 密钥可选动作（与后端 `MASKING_CATEGORY_ACTIONS` 一致）。 */
export const MASKING_CATEGORY_ACTIONS = ['mask', 'warn', 'block', 'off'] as const;
export type MaskingCategoryAction = (typeof MASKING_CATEGORY_ACTIONS)[number];

/** 自定义术语表动作（与后端 `MASKING_GLOSSARY_ACTIONS` 一致）。 */
export const MASKING_GLOSSARY_ACTIONS = ['mask', 'block'] as const;
export type MaskingGlossaryAction = (typeof MASKING_GLOSSARY_ACTIONS)[number];

/** 6 类内置敏感检测类别（与后端 `MASKING_CATEGORIES` 一致）。 */
export const MASKING_CATEGORIES = [
  'secret',
  'email',
  'phone',
  'cnId',
  'bankCard',
  'privateIp',
] as const;
export type MaskingCategory = (typeof MASKING_CATEGORIES)[number];

/** 脱敏统计分桶（6 类内置 + customGlossary，与后端 `MASKING_STAT_BUCKETS` 一致）。 */
export const MASKING_STAT_BUCKETS = [
  ...MASKING_CATEGORIES,
  'customGlossary',
] as const;
export type MaskingStatBucket = (typeof MASKING_STAT_BUCKETS)[number];

const MASKING_BASE = '/ai/llm-gateway/masking-policy';

function sanitizeGlossary(
  entries: MaskingGlossaryEntry[] | undefined,
): MaskingGlossaryEntry[] {
  if (!Array.isArray(entries)) return [];
  const cleaned: MaskingGlossaryEntry[] = [];
  for (const item of entries) {
    const term = item.term.trim();
    if (!term) continue;
    const prefix = item.replacementPrefix?.trim();
    cleaned.push(
      prefix
        ? { term, replacementPrefix: prefix, action: item.action }
        : { term, action: item.action },
    );
  }
  return cleaned;
}

function sanitizeAllowlist(patterns: string[] | undefined): string[] {
  if (!Array.isArray(patterns)) return [];
  return patterns.map((p) => p.trim()).filter((p) => p.length > 0);
}

function sanitizePolicyOverride(
  override: MaskingPolicyOverride | undefined,
): MaskingPolicyOverride | undefined {
  if (!override) return undefined;
  const out: MaskingPolicyOverride = {};
  if (typeof override.enabled === 'boolean') out.enabled = override.enabled;
  if (override.mode) out.mode = override.mode;
  if (override.categories) out.categories = override.categories;
  if (override.customGlossary) {
    out.customGlossary = sanitizeGlossary(override.customGlossary);
  }
  if (override.allowlistPatterns) {
    out.allowlistPatterns = sanitizeAllowlist(override.allowlistPatterns);
  }
  if (typeof override.maxReplacementsPerRequest === 'number') {
    out.maxReplacementsPerRequest = Math.floor(override.maxReplacementsPerRequest);
  }
  return out;
}

/** 读取当前生效的 LLM 网关脱敏策略与 SHA-256 指纹（ADMIN）。 */
export function getLlmMaskingPolicy(
  signal?: AbortSignal,
): Promise<MaskingPolicyView> {
  return client.get<MaskingPolicyView>(MASKING_BASE, { signal });
}

/** 校验并更新 LLM 网关脱敏策略（ADMIN，写入 system_configs 与审计日志）。 */
export function updateLlmMaskingPolicy(
  payload: UpdateMaskingPolicyPayload,
): Promise<MaskingPolicyView> {
  const body: UpdateMaskingPolicyPayload = {
    enabled: Boolean(payload.enabled),
    mode: payload.mode,
    categories: payload.categories,
    customGlossary: sanitizeGlossary(payload.customGlossary),
    allowlistPatterns: sanitizeAllowlist(payload.allowlistPatterns),
    ...(typeof payload.maxReplacementsPerRequest === 'number'
      ? { maxReplacementsPerRequest: Math.floor(payload.maxReplacementsPerRequest) }
      : {}),
  };
  return client.put<MaskingPolicyView>(MASKING_BASE, body);
}

/** 实时 Try Masking 沙箱演练（不发上游、不落库、不记录样本明文）。 */
export function previewLlmMasking(
  payload: MaskingPreviewRequest,
  signal?: AbortSignal,
): Promise<MaskingPreviewResponse> {
  const reply = payload.sampleAssistantReply;
  const body: MaskingPreviewRequest = {
    sampleText: payload.sampleText,
    ...(typeof reply === 'string' && reply.length > 0
      ? { sampleAssistantReply: reply }
      : {}),
    ...(payload.policyOverride
      ? { policyOverride: sanitizePolicyOverride(payload.policyOverride) }
      : {}),
  };
  return client.post<MaskingPreviewResponse>(`${MASKING_BASE}/preview`, body, {
    signal,
  });
}
