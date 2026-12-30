/**
 * 未保存态护栏（R102-P2）：清理/切换上下文前用 `assertUnchanged` 断言
 * 「待切换目标、草稿修订号、基线指纹」与提示弹出时捕获的快照完全一致；
 * 任一不一致即 fail-closed，不执行清理，避免确认期间发生的并发编辑被静默丢弃。
 *
 * 结构借鉴 R6 过期清理前的 assertUnchanged 断言范式（只借思路，不复制代码）。
 */

export interface UnsavedGuardState {
  /** 待切换/清理目标的稳定键（如 `eventType::channel`）。 */
  targetKey: string;
  /** 草稿修订号：每次草稿被编辑、重置或随基线重同步时递增。 */
  draftRevision: number;
  /** 基线指纹：服务端基线草稿的稳定序列化；基线变化说明提示已过期。 */
  baselineKey: string;
}

export interface UnsavedGuardSnapshot extends UnsavedGuardState {
  readonly targetKey: string;
  readonly draftRevision: number;
  readonly baselineKey: string;
}

export type UnsavedGuardFailureReason =
  | 'invalid-snapshot'
  | 'target-changed'
  | 'draft-changed'
  | 'baseline-changed';

export type UnsavedGuardVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: UnsavedGuardFailureReason };

function isUsableState(value: unknown): value is UnsavedGuardState {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<UnsavedGuardState>;
  return (
    typeof v.targetKey === 'string' &&
    v.targetKey.length > 0 &&
    typeof v.draftRevision === 'number' &&
    Number.isFinite(v.draftRevision) &&
    typeof v.baselineKey === 'string'
  );
}

/** 冻结一份快照，防止调用方后续改写导致断言形同虚设。 */
export function createUnsavedGuardSnapshot(state: UnsavedGuardState): UnsavedGuardSnapshot {
  return Object.freeze({
    targetKey: state.targetKey,
    draftRevision: state.draftRevision,
    baselineKey: state.baselineKey,
  });
}

/**
 * 清理前断言：`expected` 是提示弹出时捕获的快照，`current` 是用户确认时的现状。
 * 任一字段缺失/非法，或与快照不一致，都返回 `{ ok: false }`（fail-closed，不清理）。
 */
export function assertUnchanged(
  expected: UnsavedGuardSnapshot | null | undefined,
  current: UnsavedGuardState | null | undefined,
): UnsavedGuardVerdict {
  if (!isUsableState(expected) || !isUsableState(current)) {
    return { ok: false, reason: 'invalid-snapshot' };
  }
  if (expected.targetKey !== current.targetKey) {
    return { ok: false, reason: 'target-changed' };
  }
  if (expected.draftRevision !== current.draftRevision) {
    return { ok: false, reason: 'draft-changed' };
  }
  if (expected.baselineKey !== current.baselineKey) {
    return { ok: false, reason: 'baseline-changed' };
  }
  return { ok: true };
}

/** 稳定的基线指纹：固定键序序列化，避免对象键顺序造成假变化。 */
export function baselineFingerprint(draft: unknown): string {
  if (!draft || typeof draft !== 'object') return '';
  const record = draft as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    ordered[key] = record[key];
  }
  return JSON.stringify(ordered);
}
