import { client } from './client';

/** 标准模型别名档位（与后端 SESSION_MODEL_ALIAS_KEYS 对齐）。 */
export const SESSION_MODEL_ALIAS_KEYS = [
  'fast',
  'balanced',
  'reasoning',
] as const;

export type SessionModelAlias = (typeof SESSION_MODEL_ALIAS_KEYS)[number];
export type ModelTier = SessionModelAlias;

/** 单个模型或档位的能力标签（绝不含密钥或连接凭据）。 */
export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  contextWindow: number | null;
  tier: ModelTier;
}

/** 别名档位解析到的真实目标摘要。 */
export interface ModelAliasTarget {
  provider: string;
  providerLabel: string;
  model: string;
}

/** 标准别名档位选项（fast / balanced / reasoning）。 */
export interface ModelAliasOption {
  alias: SessionModelAlias;
  label: string;
  description: string;
  tier: ModelTier;
  configured: boolean;
  healthy: boolean;
  target: ModelAliasTarget | null;
  capabilities: ModelCapabilities;
}

/** 可选具体 Provider / 模型条目。 */
export interface AvailableModelItem {
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  healthy: boolean;
  inCooldown: boolean;
  isDefault: boolean;
  capabilities: ModelCapabilities;
}

/** 未设置会话偏好时的系统默认落点摘要。 */
export interface DefaultModelSelection {
  alias: SessionModelAlias | null;
  provider: string | null;
  model: string | null;
}

/** `GET /api/agent/models/available` 响应体。 */
export interface AvailableModelsResponse {
  aliases: ModelAliasOption[];
  models: AvailableModelItem[];
  defaultSelection: DefaultModelSelection;
  restrictedByPolicy: boolean;
}

/** `GET / PUT /api/agent/sessions/:sessionId/model-preference` 响应体。 */
export interface SessionModelPreference {
  sessionId: string;
  alias: SessionModelAlias | null;
  provider: string | null;
  model: string | null;
  isDefault: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
  lastFallbackReason: string | null;
}

/**
 * `PUT /api/agent/sessions/:sessionId/model-preference` 请求体。
 * 与后端二选一约束对齐：仅传 `alias` 或同时传 `provider` + `model`。
 */
export type SetSessionModelPreferencePayload =
  | { alias: SessionModelAlias }
  | { provider: string; model: string };

/** `DELETE /api/agent/sessions/:sessionId/model-preference` 响应体。 */
export interface ClearSessionModelPreferenceResponse {
  sessionId: string;
  cleared: boolean;
  hadPreference: boolean;
}

function sessionModelPreferencePath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/model-preference`;
}

/** 格式化上下文窗口 token 数（如 128000 → `128K`，1000000 → `1M`）。 */
export function formatContextWindow(
  tokens: number | null | undefined,
): string | null {
  if (tokens == null || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(Math.round(tokens));
}

/**
 * 将后端持久化的 `lastFallbackReason` 机读原因码格式化为清晰的双语说明。
 * 未知原因原样透出，避免静默吞掉诊断细节。
 */
export function formatModelFallbackReason(
  rawReason: string,
  isEn: boolean,
): string {
  const reason = rawReason.trim();
  if (!reason) return '';

  const parts = reason.split(':');
  const code = parts[0];
  const detail = parts.slice(1).join(':');

  switch (code) {
    case 'provider_unhealthy': {
      const provider = parts[1] || detail;
      return isEn
        ? `Provider "${provider}" was in failure cooldown; fell back to the default model.`
        : `模型提供商「${provider}」处于故障冷却中，上次已自动回落至默认模型。`;
    }
    case 'capability_missing': {
      const cap = parts[1];
      const target = parts.slice(2).join(':');
      if (cap === 'vision') {
        return isEn
          ? `Model "${target || 'selected'}" does not support image/vision input; fell back automatically.`
          : `所选模型${target ? `「${target}」` : ''}不支持图像视觉输入，上次已自动回落。`;
      }
      if (cap === 'tools') {
        return isEn
          ? `Model "${target || 'selected'}" does not support tool calling; fell back automatically.`
          : `所选模型${target ? `「${target}」` : ''}不支持工具调用，上次已自动回落。`;
      }
      if (cap === 'context_window') {
        return isEn
          ? `Input exceeded context window of "${target || 'selected model'}"; fell back automatically.`
          : `上下文长度超出所选模型${target ? `「${target}」` : ''}窗口上限，上次已自动回落。`;
      }
      return isEn
        ? `Selected model lacked required capability (${detail || reason}); fell back automatically.`
        : `所选模型不满足所需能力（${detail || reason}），上次已自动回落。`;
    }
    case 'policy_disallowed':
      return isEn
        ? `Model "${detail}" is restricted by enterprise policy; fell back automatically.`
        : `所选模型「${detail}」受企业策略限制，上次已自动回落。`;
    case 'model_disallowed':
      return isEn
        ? `Model "${detail}" is no longer enabled on its provider; fell back automatically.`
        : `所选模型「${detail}」在对应提供商下已不可用，上次已自动回落。`;
    case 'provider_disabled':
    case 'provider_denied':
    case 'provider_missing':
    case 'provider_missing_key':
    case 'provider_invalid_url':
      return isEn
        ? `Provider "${detail || 'selected'}" is unavailable (${code}); fell back automatically.`
        : `所选模型提供商「${detail}」当前不可用（${code}），上次已自动回落。`;
    case 'alias_unconfigured':
    case 'alias_target_empty':
      return isEn
        ? `Tier alias "${detail}" is not mapped to an active model; fell back automatically.`
        : `快捷档位「${detail}」尚未映射到可用模型，上次已自动回落。`;
    default:
      return isEn
        ? `Auto-fallback occurred on last run: ${reason}`
        : `上次运行时触发自动回落：${reason}`;
  }
}

/** 查询当前用户（及可选数字员工范围）可用的标准档位与具体模型清单。 */
export async function listAvailableModels(
  employeeId?: string | null,
  signal?: AbortSignal,
  options?: { skipGlobalToast?: boolean },
): Promise<AvailableModelsResponse> {
  const cleanEmployeeId = employeeId?.trim();
  const res = await client.get<AvailableModelsResponse>('/agent/models/available', {
    params: cleanEmployeeId ? { employeeId: cleanEmployeeId } : undefined,
    signal,
    ...options,
  });
  // 防御：模型目录是工作台可选挂件，契约异常（例如代理/旧夹具回 `{items,total}`）
  // 不得让 SessionModelSelector 在渲染期读 catalog.models.length 炸掉整页主链。
  if (!res || !Array.isArray(res.aliases) || !Array.isArray(res.models)) {
    return {
      aliases: [],
      models: [],
      defaultSelection: { alias: null, provider: null, model: null },
      restrictedByPolicy: false,
    };
  }
  return res;
}

/** 读取指定会话当前的模型偏好配置。 */
export function getSessionModelPreference(
  sessionId: string,
  signal?: AbortSignal,
  options?: { skipGlobalToast?: boolean },
): Promise<SessionModelPreference> {
  return client.get<SessionModelPreference>(
    sessionModelPreferencePath(sessionId),
    { signal, ...options },
  );
}

/** 保存或更新指定会话的模型偏好（档位 alias 或显式 provider + model）。 */
export function setSessionModelPreference(
  sessionId: string,
  payload: SetSessionModelPreferencePayload,
): Promise<SessionModelPreference> {
  return client.put<SessionModelPreference>(
    sessionModelPreferencePath(sessionId),
    payload,
  );
}

/** 清除会话级模型偏好，恢复系统默认配置。 */
export function clearSessionModelPreference(
  sessionId: string,
): Promise<ClearSessionModelPreferenceResponse> {
  return client.delete<ClearSessionModelPreferenceResponse>(
    sessionModelPreferencePath(sessionId),
  );
}

export const sessionModelPrefApi = {
  listAvailable: listAvailableModels,
  getPreference: getSessionModelPreference,
  setPreference: setSessionModelPreference,
  clearPreference: clearSessionModelPreference,
};
