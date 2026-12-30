/**
 * R90-D4 · 侧栏会话固定动作纯函数（参考 R16 的 sidebar-pin-actions 范式）。
 *
 * 把「能不能固定 / 固定还是取消 / 为什么不能」从会话事实里推导出来，
 * UI 只负责按 action 渲染文案与禁用态，避免每个入口各写一遍判断。
 */

export type SessionPinActionKind = 'pin' | 'unpin' | 'unavailable';

export interface SessionPinFacts {
  /** 会话是否已归档（本地覆盖或服务端事实）。 */
  archived?: boolean;
  /** 会话是否已删除/不可见。 */
  deleted?: boolean;
  /** 服务端会话状态原文（'archived' 也视为不可固定）。 */
  status?: string | null;
}

export interface SessionPinState {
  pinned: boolean;
}

export type SessionPinUnavailableReason = 'archived' | 'deleted';

export interface SessionPinAction {
  kind: SessionPinActionKind;
  /** 执行该动作之后会话应当处于的固定态。 */
  nextPinned: boolean;
  /** i18n 文案 key（调用方直接 t(labelKey)）。 */
  labelKey: string;
  disabled: boolean;
  reason?: SessionPinUnavailableReason;
}

export const SESSION_PIN_LABEL_KEYS = {
  pin: 'workbenchPrefs.session.pin',
  unpin: 'workbenchPrefs.session.unpin',
  unavailableArchived: 'workbenchPrefs.session.pinUnavailableArchived',
  unavailableDeleted: 'workbenchPrefs.session.pinUnavailableDeleted',
} as const;

function isArchivedStatus(status: string | null | undefined): boolean {
  return typeof status === 'string' && status.trim().toLowerCase() === 'archived';
}

export function derivePinAction(
  facts: SessionPinFacts | null | undefined,
  state: SessionPinState,
): SessionPinAction {
  const archived = Boolean(facts?.archived) || isArchivedStatus(facts?.status);
  const pinned = Boolean(state.pinned);
  if (facts?.deleted) {
    return {
      kind: 'unavailable',
      nextPinned: pinned,
      labelKey: SESSION_PIN_LABEL_KEYS.unavailableDeleted,
      disabled: true,
      reason: 'deleted',
    };
  }
  if (archived) {
    return {
      kind: 'unavailable',
      nextPinned: pinned,
      labelKey: SESSION_PIN_LABEL_KEYS.unavailableArchived,
      disabled: true,
      reason: 'archived',
    };
  }
  if (pinned) {
    return {
      kind: 'unpin',
      nextPinned: false,
      labelKey: SESSION_PIN_LABEL_KEYS.unpin,
      disabled: false,
    };
  }
  return {
    kind: 'pin',
    nextPinned: true,
    labelKey: SESSION_PIN_LABEL_KEYS.pin,
    disabled: false,
  };
}
