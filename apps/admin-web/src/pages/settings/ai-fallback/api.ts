import { client } from '../../../api/client';
import type { AiPurpose } from '../../../api/ai';

/** 一条备选配置（与后端 FallbackEntry 对齐）。 */
export interface FallbackEntry {
  provider: string;
  model?: string;
  enabled: boolean;
}

/** 单个 provider 的健康 / 冷却快照。 */
export interface FallbackHealth {
  providerId: string;
  inCooldown: boolean;
  cooldownUntil: string | null;
  lastErrorKind: string | null;
  consecutiveFailures: number;
  updatedAt: string | null;
}

/** GET /ai/fallbacks 返回体。 */
export interface AiFallbackAdminView {
  fallbacks: Record<AiPurpose, FallbackEntry[]>;
  health: FallbackHealth[];
}

/** PUT /ai/fallbacks 请求体。 */
export interface SaveAiFallbackPayload {
  purpose: AiPurpose;
  fallbacks: Array<{ provider: string; model?: string; enabled?: boolean }>;
}

export const fallbackApi = {
  get: (signal?: AbortSignal) =>
    client.get<AiFallbackAdminView>('/ai/fallbacks', { signal }),
  save: (data: SaveAiFallbackPayload) =>
    client.put<AiFallbackAdminView>('/ai/fallbacks', data),
};
