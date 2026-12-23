/**
 * Composer 发送/停止按钮的禁用判据（纯函数）。
 *
 * `canSubmitOverride` 的语义是「composer 自己判定当前可提交」；只有未提供时
 * 才回落到调用方的 `sendDisabled`。运行态由 `canCancel` 单独决定。
 */
export interface ComposerActionState {
  active: boolean;
  canCancel: boolean;
  canSubmitOverride?: boolean;
  sendDisabled: boolean;
}

export function composerActionDisabled({
  active,
  canCancel,
  canSubmitOverride,
  sendDisabled,
}: ComposerActionState): boolean {
  if (active) return !canCancel;
  if (canSubmitOverride === undefined) return sendDisabled;
  return !canSubmitOverride;
}
