/**
 * 三态未保存离开守卫模型（R108-V2）：「保存并离开 / 放弃并离开 / 停留」。
 *
 * 复用 R102-P2 `assertUnchanged` 的 fail-closed 快照断言：弹出确认框时冻结
 * 快照，用户点确认时重新读取现状；期间草稿修订号/基线/目标任一变化即判 stale，
 * 不保存、不离开、不丢弃编辑。另提供单飞锁避免「保存并离开」重复触发。
 *
 * 结构借鉴 R16 三态保存/放弃/停留与 R15 ConfirmLeave 单飞范式（只借思路）。
 */
import {
  assertUnchanged,
  createUnsavedGuardSnapshot,
  type UnsavedGuardFailureReason,
  type UnsavedGuardSnapshot,
  type UnsavedGuardState,
} from './unsavedGuard';

export type UnsavedDialogAction = 'save-and-leave' | 'discard-and-leave' | 'stay';

export type UnsavedDialogDecision =
  | { readonly kind: 'proceed-after-save' }
  | { readonly kind: 'proceed' }
  | { readonly kind: 'stay' }
  | { readonly kind: 'stale'; readonly reason: UnsavedGuardFailureReason };

export interface UnsavedDialogFlight {
  isInFlight(): boolean;
  runExclusive<T>(
    task: () => Promise<T> | T,
  ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: 'in-flight' }>;
}

/** 弹出确认框时冻结快照；非法状态返回 null（后续任何离开动作都判 stale）。 */
export function captureUnsavedDialogSnapshot(
  state: UnsavedGuardState | null | undefined,
): UnsavedGuardSnapshot | null {
  if (
    !state ||
    typeof state.targetKey !== 'string' ||
    state.targetKey.length === 0 ||
    typeof state.draftRevision !== 'number' ||
    !Number.isFinite(state.draftRevision) ||
    typeof state.baselineKey !== 'string'
  ) return null;
  return createUnsavedGuardSnapshot(state);
}

/** 三态决议：stay 永远允许；两个离开动作必须通过 assertUnchanged 才放行。 */
export function resolveUnsavedDialogDecision(
  expected: UnsavedGuardSnapshot | null | undefined,
  current: UnsavedGuardState | null | undefined,
  action: UnsavedDialogAction,
): UnsavedDialogDecision {
  if (action === 'stay') return { kind: 'stay' };
  const verdict = assertUnchanged(expected, current);
  if (!verdict.ok) return { kind: 'stale', reason: verdict.reason };
  return action === 'save-and-leave'
    ? { kind: 'proceed-after-save' }
    : { kind: 'proceed' };
}

/** 单飞执行器：保存并离开期间重复触发直接拒绝，不重复保存也不重复导航。 */
export function createUnsavedDialogFlight(): UnsavedDialogFlight {
  let inFlight = false;
  return {
    isInFlight: () => inFlight,
    async runExclusive<T>(task: () => Promise<T> | T) {
      if (inFlight) return { ok: false, reason: 'in-flight' as const };
      inFlight = true;
      try {
        return { ok: true as const, value: await task() };
      } finally {
        inFlight = false;
      }
    },
  };
}