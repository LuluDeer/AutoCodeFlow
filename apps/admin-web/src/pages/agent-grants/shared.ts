/**
 * R310/R311 · 免审授权盘点页共享类型与纯函数（被 KPI 卡 / 筛选区 / 列定义复用）。
 *
 * 这里不放 state、不放 effect、不放 JSX——纯口径与类型，便于各子组件独立成体。
 */
import type { TFunction } from 'i18next';
import type { AgentGrantInventoryItem } from '../../api/agent';

/** 策略态筛选合法值；深链非法值回落未筛选（不留脏 state、不回写抖动）。 */
export type PolicyState = 'current' | 'stale' | 'unknown';
export const POLICY_STATES: readonly PolicyState[] = ['current', 'stale', 'unknown'];

export const normalizePolicyState = (
  raw: string | null | undefined,
): PolicyState | undefined =>
  raw && (POLICY_STATES as readonly string[]).includes(raw)
    ? (raw as PolicyState)
    : undefined;

/** 24h 窗口（与后端 summary.expiringSoon 同口径）：到期时刻落在未来 0..24h 内标 warning。 */
export const EXPIRE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function within24h(iso: string): boolean {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  const diff = ts - Date.now();
  return diff >= 0 && diff <= EXPIRE_WINDOW_MS;
}

/** 发起人存储形如 `user:alice`：展示剥前缀，原值放 Tooltip 兜底。 */
export function displayCreator(value: string | null): { display: string; raw: string | null } {
  if (!value) return { display: '—', raw: null };
  const display = value.startsWith('user:') ? value.slice('user:'.length) : value;
  return { display: display || '—', raw: value };
}

/** 策略态 → 展示文案（Tag / 列复用同一口径）。 */
export function policyLabelMap(t: TFunction): Record<PolicyState, string> {
  return {
    current: t('agents.grantInventory.policy.current'),
    stale: t('agents.grantInventory.policy.stale'),
    unknown: t('agents.grantInventory.policy.unknown'),
  };
}

/** 行内撤销被禁用的原因（仅这两种形态禁用；正常盘点行都可撤）。 */
export type GrantRevokeBlockReason = 'expired' | 'malformed';

/**
 * R31 · 行内撤销的防御性门槛（与后端语义对齐）。
 *
 * 后端 `GET /agent/grants` 只盘点 active 会话级授权（scope=session / status=granted /
 * 未撤销 / 未过期），`POST /agent/sessions/:id/grants/:approvalKey/revoke` 也只校验
 * scope=session、status=granted、revokedAt IS NULL，**不看** policyState / usable：
 * · usable=false（stale）与 usable=null（unknown）仍可撤销（回收失效授权是合理的，
 *   与 SessionGrantsPanel 的撤销口径一致），因此不按 usable 禁用；
 * · 只有本地时钟已过 expiresAt（列表快照已陈旧）或行缺少 sessionId/approvalKey
 *   （畸形投影，必然无法构成有效撤销请求）时禁用，并给出 title 原因。
 */
export function grantRevokeBlockReason(
  row: Pick<AgentGrantInventoryItem, 'approvalKey' | 'sessionId' | 'expiresAt'>,
  now: number = Date.now(),
): GrantRevokeBlockReason | null {
  if (!row.approvalKey?.trim() || !row.sessionId?.trim()) return 'malformed';
  if (row.expiresAt) {
    const expiresAt = Date.parse(row.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt <= now) return 'expired';
  }
  return null;
}

/** 禁用原因 → 本地化 title（中英成对，见 agentSessions.{zh,en}.ts）。 */
export function grantRevokeBlockedTitle(t: TFunction, reason: GrantRevokeBlockReason): string {
  return reason === 'expired'
    ? t('agents.grantInventory.revokeDisabledExpired')
    : t('agents.grantInventory.revokeDisabledMalformed');
}
