/**
 * R81-V2 · 凭据保险库只读诊断模型（纯函数，零 React 依赖）。
 *
 * 只消费 preload 窄桥暴露的**只读**通道：status / list / sinks / useStatus。
 * 交付与写入类通道（beginUse / prepare / submit / recordOutcome / settle / cancel）
 * 不在本文件调用面内——凭据明文永远不进渲染层，诊断面只回显状态与原因。
 */

export const VAULT_READ_ONLY_METHODS = ['status', 'list', 'sinks', 'useStatus'] as const;
export type VaultReadOnlyMethod = (typeof VAULT_READ_ONLY_METHODS)[number];

/** 与主进程 SAFE_ID_PATTERN 同口径的渲染侧预检（不做权威校验，只挡明显非法输入）。 */
export const VAULT_USE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

export const VAULT_USE_STATES = [
  'claimed',
  'prepared',
  'pre_audited',
  'submission_prepared',
  'submission_claimed',
  'submitted',
  'settled_ok',
  'settled_failed',
  'revoked',
  'blocked',
  'uncertain',
] as const;

export type VaultTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export interface VaultReadOnlyBridge {
  status(): Promise<unknown>;
  list(): Promise<unknown>;
  sinks(): Promise<unknown>;
  useStatus(useId: string): Promise<unknown>;
  /** 可选：老 preload 没有该通道时整卡仍可用，只是使用列表走降级文案。 */
  useList?(input?: { sessionId?: string; limit?: number }): Promise<unknown>;
}

export interface VaultEnvelopeView<T> {
  ok: boolean;
  data?: T;
  code?: string;
  error?: string;
}

export interface VaultStatusView {
  credentials: number;
  activeUses: number;
  epoch: number;
  sinks: number;
}

export interface VaultCredentialView {
  ref: string;
  label: string | null;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface VaultSinkView {
  id: string;
  origin: string;
  label: string;
}

export interface VaultUseView {
  useId: string;
  requestId: string;
  credentialRef: string;
  sinkId: string;
  origin: string;
  actor: string;
  sessionId: string;
  state: string;
  createdAt: number | null;
  deliveredAt: number | null;
  settledAt: number | null;
  outcome: 'ok' | 'failed' | null;
  revokedReason: string | null;
  uncertainReason: string | null;
}

export interface VaultUseReasonView {
  kind: 'uncertain' | 'blocked' | 'revoked' | 'failed' | null;
  detail: string | null;
}

export interface VaultBridgeAvailability {
  available: boolean;
  missing: VaultReadOnlyMethod[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function nullableTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

/** 只读通道齐全性检查：老 preload 缺任一方法即视为不可用（降级文案，不抛错）。 */
export function vaultBridgeAvailability(bridge: unknown): VaultBridgeAvailability {
  const record = isRecord(bridge) ? bridge : null;
  const missing: VaultReadOnlyMethod[] = [];
  for (const method of VAULT_READ_ONLY_METHODS) {
    if (!record || typeof record[method] !== 'function') missing.push(method);
  }
  return { available: missing.length === 0, missing };
}

/**
 * 取运行时只读桥。scope 缺省读 window.acfCredentialVault；
 * 缺失 / 通道不全 → null（调用方渲染「不可用」而不是猜数据）。
 */
export function resolveVaultBridge(scope?: unknown): VaultReadOnlyBridge | null {
  const candidate = scope !== undefined
    ? scope
    : (typeof window === 'undefined'
      ? undefined
      : (window as unknown as { acfCredentialVault?: unknown }).acfCredentialVault);
  if (!vaultBridgeAvailability(candidate).available) return null;
  return candidate as VaultReadOnlyBridge;
}

/** preload 信封归一：{ok:true,data} | {ok:false,code,error}；非信封按数据本身处理（兼容旧桥）。 */
export function unwrapVaultEnvelope<T>(raw: unknown): VaultEnvelopeView<T> {
  if (isRecord(raw) && typeof raw.ok === 'boolean') {
    if (!raw.ok) {
      const code = boundedText(raw.code, 64) || 'vault_error';
      return { ok: false, code, error: boundedText(raw.error, 240) || code };
    }
    return { ok: true, data: raw.data as T };
  }
  return { ok: true, data: raw as T };
}

export function normalizeVaultStatus(raw: unknown): VaultStatusView | null {
  if (!isRecord(raw)) return null;
  const credentials = nonNegativeInt(raw.credentials);
  const activeUses = nonNegativeInt(raw.activeUses);
  const epoch = nonNegativeInt(raw.epoch);
  const sinks = nonNegativeInt(raw.sinks);
  if (credentials === null || activeUses === null || epoch === null || sinks === null) return null;
  return { credentials, activeUses, epoch, sinks };
}

export function normalizeVaultCredentials(raw: unknown): VaultCredentialView[] | null {
  if (!Array.isArray(raw)) return null;
  const out: VaultCredentialView[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const ref = boundedText(entry.ref, 128);
    if (!ref) continue;
    out.push({
      ref,
      label: boundedText(entry.label, 160) || null,
      createdAt: nullableTimestamp(entry.createdAt),
      updatedAt: nullableTimestamp(entry.updatedAt),
    });
  }
  return out;
}

export function normalizeVaultSinks(raw: unknown): VaultSinkView[] | null {
  if (!Array.isArray(raw)) return null;
  const out: VaultSinkView[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = boundedText(entry.id, 64);
    if (!id) continue;
    out.push({
      id,
      origin: boundedText(entry.origin, 160),
      label: boundedText(entry.label, 160),
    });
  }
  return out;
}

/** 一次使用的读面投影；useId 与 state 是渲染必需字段，缺任一即视为非法（返回 null）。 */
export function normalizeVaultUse(raw: unknown): VaultUseView | null {
  if (!isRecord(raw)) return null;
  const useId = boundedText(raw.useId, 128);
  const state = boundedText(raw.state, 32);
  if (!useId || !state) return null;
  const outcomeRaw = raw.outcome;
  const outcome = outcomeRaw === 'ok' || outcomeRaw === 'failed' ? outcomeRaw : null;
  return {
    useId,
    requestId: boundedText(raw.requestId, 128),
    credentialRef: boundedText(raw.credentialRef, 128),
    sinkId: boundedText(raw.sinkId, 64),
    origin: boundedText(raw.origin, 160),
    actor: boundedText(raw.actor, 128),
    sessionId: boundedText(raw.sessionId, 128),
    state,
    createdAt: nullableTimestamp(raw.createdAt),
    deliveredAt: nullableTimestamp(raw.deliveredAt),
    settledAt: nullableTimestamp(raw.settledAt),
    outcome,
    revokedReason: boundedText(raw.revokedReason, 64) || null,
    uncertainReason: boundedText(raw.uncertainReason, 160) || null,
  };
}

const STATE_TONES: Record<string, VaultTone> = {
  claimed: 'info',
  prepared: 'info',
  pre_audited: 'info',
  submission_prepared: 'info',
  submission_claimed: 'info',
  submitted: 'info',
  settled_ok: 'success',
  settled_failed: 'danger',
  revoked: 'warning',
  blocked: 'danger',
  uncertain: 'warning',
};

export function vaultUseStateTone(state: string): VaultTone {
  return STATE_TONES[state] ?? 'neutral';
}

/** 需要人看一眼的状态：不确定隔离、已阻断、已撤销、已失败。 */
export function vaultUseNeedsAttention(state: string): boolean {
  return state === 'uncertain' || state === 'blocked' || state === 'revoked' || state === 'settled_failed';
}

export function vaultUseStateTextKey(state: string): string {
  return state in STATE_TONES
    ? `settings.credentialVault.state.${state}`
    : 'settings.credentialVault.state.unknown';
}

/** 状态对应的人话原因（uncertain/blocked 取 uncertainReason，revoked 取 revokedReason）。 */
export function vaultUseReason(view: VaultUseView): VaultUseReasonView {
  if (view.state === 'uncertain') return { kind: 'uncertain', detail: view.uncertainReason };
  if (view.state === 'blocked') return { kind: 'blocked', detail: view.uncertainReason };
  if (view.state === 'revoked') return { kind: 'revoked', detail: view.revokedReason };
  if (view.state === 'settled_failed') return { kind: 'failed', detail: view.outcome };
  return { kind: null, detail: null };
}

export function vaultUseReasonTextKey(kind: VaultUseReasonView['kind']): string | null {
  return kind ? `settings.credentialVault.reason.${kind}` : null;
}

export function formatVaultTimestamp(value: number | null): string {
  if (value === null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.toISOString().slice(0, 19).replace('T', ' ')}Z`;
}

export interface VaultDiagnosticsSnapshot {
  overview: VaultStatusView;
  credentials: VaultCredentialView[];
  sinks: VaultSinkView[];
}

export type VaultLoadResult =
  | { ok: true; snapshot: VaultDiagnosticsSnapshot }
  | { ok: false; code: string };

export type VaultLookupResult =
  | { ok: true; use: VaultUseView }
  | { ok: false; code: string };

/** 读三张只读面：概览 / 凭据引用 / 目标壁。任一失败或形状非法即整体失败（不拼假数据）。 */
export async function loadVaultDiagnostics(bridge: VaultReadOnlyBridge): Promise<VaultLoadResult> {
  try {
    const [statusRaw, listRaw, sinksRaw] = await Promise.all([
      bridge.status(),
      bridge.list(),
      bridge.sinks(),
    ]);
    const statusEnv = unwrapVaultEnvelope<unknown>(statusRaw);
    if (!statusEnv.ok) return { ok: false, code: statusEnv.code ?? 'vault_error' };
    const overview = normalizeVaultStatus(statusEnv.data);
    if (!overview) return { ok: false, code: 'invalid_status' };

    const listEnv = unwrapVaultEnvelope<unknown>(listRaw);
    if (!listEnv.ok) return { ok: false, code: listEnv.code ?? 'vault_error' };
    const credentials = normalizeVaultCredentials(listEnv.data);
    if (!credentials) return { ok: false, code: 'invalid_list' };

    const sinksEnv = unwrapVaultEnvelope<unknown>(sinksRaw);
    if (!sinksEnv.ok) return { ok: false, code: sinksEnv.code ?? 'vault_error' };
    const sinks = normalizeVaultSinks(sinksEnv.data);
    if (!sinks) return { ok: false, code: 'invalid_sinks' };

    return { ok: true, snapshot: { overview, credentials, sinks } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? '');
    return { ok: false, code: boundedText(message, 240) || 'bridge_error' };
  }
}

/** 按 useId 查一次使用记录（只读）；空/非法 id 不发请求。 */
export async function lookupVaultUse(bridge: VaultReadOnlyBridge, useId: string): Promise<VaultLookupResult> {
  const id = typeof useId === 'string' ? useId.trim() : '';
  if (!VAULT_USE_ID_PATTERN.test(id)) return { ok: false, code: 'invalid_use_id' };
  try {
    const env = unwrapVaultEnvelope<unknown>(await bridge.useStatus(id));
    if (!env.ok) return { ok: false, code: env.code ?? 'vault_error' };
    const use = normalizeVaultUse(env.data);
    if (!use) return { ok: false, code: 'invalid_use_view' };
    return { ok: true, use };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? '');
    return { ok: false, code: boundedText(message, 240) || 'bridge_error' };
  }
}

/** 只读使用列表的默认上限（与主进程 USE_LIST_MAX 同口径）。 */
export const VAULT_USE_LIST_DEFAULT_LIMIT = 50;

export interface VaultUseListView {
  uses: VaultUseView[];
  total: number;
  truncated: boolean;
}

export type VaultUsesResult =
  | { ok: true; view: VaultUseListView }
  | { ok: false; code: string };

/** 老 preload 可能没有 useList：单独探测，不把整张诊断卡打成不可用。 */
export function vaultUseListAvailable(bridge: unknown): boolean {
  return isRecord(bridge) && typeof (bridge as { useList?: unknown }).useList === 'function';
}

/** 归一 {uses,total,truncated}；形状非法 → null（不伪造数据）。 */
export function normalizeVaultUseList(raw: unknown): VaultUseListView | null {
  if (!isRecord(raw) || !Array.isArray(raw.uses)) return null;
  const uses: VaultUseView[] = [];
  for (const entry of raw.uses) {
    const use = normalizeVaultUse(entry);
    if (use) uses.push(use);
  }
  const total = nonNegativeInt(raw.total);
  return {
    uses,
    total: total === null ? uses.length : total,
    truncated: raw.truncated === true,
  };
}

/** 读最近使用列表（只读）；缺通道 / 信封失败 / 形状非法都返回稳定 code，不抛错。 */
export async function loadVaultUses(
  bridge: VaultReadOnlyBridge,
  input?: { sessionId?: string; limit?: number },
): Promise<VaultUsesResult> {
  if (typeof bridge.useList !== 'function') return { ok: false, code: 'channel_unavailable' };
  try {
    const env = unwrapVaultEnvelope<unknown>(await bridge.useList(input));
    if (!env.ok) return { ok: false, code: env.code ?? 'vault_error' };
    const view = normalizeVaultUseList(env.data);
    if (!view) return { ok: false, code: 'invalid_use_list' };
    return { ok: true, view };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? '');
    return { ok: false, code: boundedText(message, 240) || 'bridge_error' };
  }
}

/** 需要关注的使用条数（uncertain / blocked / revoked / settled_failed）。 */
export function vaultUsesAttentionCount(uses: VaultUseView[]): number {
  let count = 0;
  for (const use of uses) {
    if (vaultUseNeedsAttention(use.state)) count += 1;
  }
  return count;
}
