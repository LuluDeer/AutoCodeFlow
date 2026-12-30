/**
 * R93-G3 · 授权范围（GrantScope）与可触达清单（reach）—— R8 permission-grant 范式。
 *
 * 我方等价三档（对应参考实现 session | always | denied）：
 *   · 'once'    = 仅本次放行（本次调用）
 *   · 'session' = 本会话同参免审（本会话内对同一工具 + 同参数始终允许）
 *   · 'denied'  = 拒绝
 * 取值未知一律 null（不猜）—— 调用方据此不渲染范围徽标。
 *
 * reach = 这次授权能触达的资源清单：能力子集（capabilitySubset）、项目 / 资源
 * （scopeJson.projects / scopeJson.resources）、设备（deviceBinding）。**数据拿不到
 * 就是空数组**，调用方不渲染该段（不补空、不猜测）。
 *
 * 纯函数：不读时间、不碰 DOM、不引 i18n。
 */
export type GrantScope = 'once' | 'session' | 'denied';

export const GRANT_SCOPE_VALUES: readonly GrantScope[] = ['once', 'session', 'denied'];

/** 归一 scope 取值：只认 once / session / denied（deny 视为 denied），其余 null。 */
export function normalizeGrantScope(value: unknown): GrantScope | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'once') return 'once';
  if (normalized === 'session') return 'session';
  if (normalized === 'denied' || normalized === 'deny') return 'denied';
  return null;
}

/** 从审批单事实推导授权范围（状态已终结 → denied；否则看 scope；未知 → null）。 */
export interface GrantScopeFacts {
  status?: string | null;
  scope?: string | null;
}

export function deriveGrantScope(facts: GrantScopeFacts | null | undefined): GrantScope | null {
  if (!facts) return null;
  const status = typeof facts.status === 'string' ? facts.status.trim().toLowerCase() : '';
  if (status === 'denied' || status === 'rejected' || status === 'expired' || status === 'revoked') {
    return 'denied';
  }
  return normalizeGrantScope(facts.scope);
}

export interface GrantReachFacts {
  capabilitySubset?: readonly string[] | null;
  scopeJson?: Record<string, unknown> | null;
  deviceBinding?: readonly string[] | null;
}

export type GrantReachKind = 'capability' | 'project' | 'resource' | 'device';

export interface GrantReachItem {
  kind: GrantReachKind;
  value: string;
}

/** reach 列表上限：超过即截断（列表是展示性摘要，不承载完整授权事实）。 */
export const GRANT_REACH_MAX_ITEMS = 20;

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const text = String(raw).trim();
    if (text) out.push(text);
  }
  return out;
}

/** 从授权数据推导可触达清单（去重、去空、限长；没有数据 → []）。 */
export function deriveGrantReach(facts: GrantReachFacts | null | undefined): GrantReachItem[] {
  if (!facts) return [];
  const items: GrantReachItem[] = [];
  const seen = new Set<string>();
  const push = (kind: GrantReachKind, values: readonly string[]): void => {
    for (const value of values) {
      if (items.length >= GRANT_REACH_MAX_ITEMS) return;
      const key = `${kind}:${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ kind, value });
    }
  };
  push('capability', readStringList(facts.capabilitySubset));
  const scope = facts.scopeJson && typeof facts.scopeJson === 'object' ? facts.scopeJson : null;
  if (scope) {
    push('project', readStringList(scope.projects));
    push('resource', readStringList(scope.resources));
  }
  push('device', readStringList(facts.deviceBinding));
  return items.slice(0, GRANT_REACH_MAX_ITEMS);
}
