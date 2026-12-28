/**
 * R39：能力**版本页签**的窄契约（发布 / 撤下 / 回滚）。
 *
 * ## 为什么不写进 src/api/capabilities.ts
 * 版本表的字段形状由 admin-api 的版本实体定（`contentHash`/`publishedBy`/`yankedAt`），
 * 但它是**本页签独占**的读面：塞进共享 api 模块就会变成第三个消费方都要跟着漂移的
 * 公共类型，而 packages 里的生成类型这一轮不重跑（openapi 生成链禁止触发）。
 * 折中口径：接口类型声明在页面目录内（谁用谁声明），HTTP 出口复用共享 `client`
 * （鉴权、401 刷新、错误 toast、码化文案全在拦截器里，重写一份必然漂移）。
 *
 * ## 契约（后端已冻结，字段名照抄）
 * ```
 * GET  /capabilities/:id/versions?includeYanked=false  → { items, total }
 * POST /capabilities/:id/publish        { version?, changelog? } → 单个版本项；重复版本 409
 * POST /capabilities/:id/versions/:version/yank { reason? }      → 版本项（幂等）
 * POST /capabilities/:id/rollback       { to }                   → { capability, version }
 * ```
 * 路径参数是能力**行 id**（不是 key）：版本表挂在能力行上，用 key 再去换 id 只会多
 * 一次往返，并在 key 改名时引入 404。
 */
import { client } from '../../api/client';

/** 一个历史版本（时间字段是 ISO 字符串，渲染层负责本地化）。 */
export interface CapabilityVersion {
  id: string;
  capabilityId: string;
  version: string;
  /** sha256 内容指纹；列表只露前 12 位，完整值放 title。 */
  contentHash: string;
  changelog?: string | null;
  publishedBy?: string | null;
  publishedAt: string;
  /** null = 未撤下；非 null = 撤下时刻（幂等撤下不刷新它）。 */
  yankedAt?: string | null;
  yankReason?: string | null;
}

export interface CapabilityVersionPage {
  items: CapabilityVersion[];
  total: number;
}

export interface PublishVersionPayload {
  /** 缺省由服务端推导（通常在当前版本上做一次修订号递增）。 */
  version?: string;
  changelog?: string;
}

export interface YankVersionPayload {
  reason?: string;
}

export interface RollbackResult {
  capability: { id: string; version: string } & Record<string, unknown>;
  version: CapabilityVersion;
}

/** 可写动作的最小请求体：空值不携带，避免后端把 undefined 与空串当两种语义。 */
function compact<T extends Record<string, unknown>>(body: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) (out as Record<string, unknown>)[key] = trimmed;
    } else if (value !== undefined && value !== null) {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}

export const versionsApi = {
  list: (
    capabilityId: string,
    options: { includeYanked?: boolean } = {},
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    params.set('includeYanked', String(options.includeYanked ?? false));
    return client.get<CapabilityVersionPage>(
      `/capabilities/${encodeURIComponent(capabilityId)}/versions?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  publish: (capabilityId: string, payload: PublishVersionPayload = {}) =>
    client.post<CapabilityVersion>(
      `/capabilities/${encodeURIComponent(capabilityId)}/publish`,
      compact({ version: payload.version, changelog: payload.changelog }),
    ),

  /** 撤下幂等：后端对已撤版本返回同一行，不视为错误。 */
  yank: (capabilityId: string, version: string, payload: YankVersionPayload = {}) =>
    client.post<CapabilityVersion>(
      `/capabilities/${encodeURIComponent(capabilityId)}/versions/${encodeURIComponent(version)}/yank`,
      compact({ reason: payload.reason }),
    ),

  rollback: (capabilityId: string, to: string) =>
    client.post<RollbackResult>(
      `/capabilities/${encodeURIComponent(capabilityId)}/rollback`,
      { to },
    ),
};
