/**
 * R113-A3：用户拒绝/取消归因语（R9 withUserDenialFeedback + R15「Nothing is deleted」）。
 *
 * 固定归因头把「用户显式拒绝」与「工具/系统返回」分开；明确副作用边界与
 * 「不要自动重试」。纯函数，不触发任何请求、定时器或状态写入。
 */

/** 固定、语言无关的归因头（与工具输出分离，便于模型与人眼识别）。 */
export const USER_DENIAL_ATTRIBUTION = '[USER_DENIAL]';

/** 归因语里允许的用户原因最大长度（超出截断，避免注入冗长文本）。 */
export const USER_DENIAL_REASON_MAX_LENGTH = 200;

export interface UserDenialFeedbackLabels {
  deniedByUser: string;
  noSideEffect: string;
  doNotAutoRetry: string;
  reasonPrefix?: string;
}

export interface UserDenialFeedbackInput {
  /** 被拒绝的动作/工具名（仅展示，不执行）。 */
  action: string;
  /** 语言相关的列表分隔符（UI 传 common.listSep.semicolon；纯函数测试可省略走中文默认）。 */
  separator?: string;
  reason?: string | null;
  labels: UserDenialFeedbackLabels;
}

const DEFAULT_DENIAL_SEPARATOR = '；';

export interface UserDenialFeedback {
  readonly attribution: string;
  readonly text: string;
  readonly action: string;
  readonly reason: string | null;
  readonly autoRetryAllowed: false;
}

/** 用户明确拒绝后绝不允许任何自动重试（显式常量，便于守卫测试）。 */
export function shouldAutoRetryAfterUserDenial(): false {
  return false;
}

/** 控制字符/换行归一并限长；无有效内容返回 null。 */
function normalizeReason(reason: string | null | undefined): string | null {
  if (typeof reason !== 'string') return null;
  let out = '';
  for (const ch of reason) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      out += ' ';
    } else {
      out += ch;
    }
    if (out.length >= USER_DENIAL_REASON_MAX_LENGTH) break;
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildUserDenialFeedback(input: UserDenialFeedbackInput): UserDenialFeedback {
  const action = typeof input.action === 'string' ? input.action.trim() : '';
  const reason = normalizeReason(input.reason);
  const { deniedByUser, noSideEffect, doNotAutoRetry, reasonPrefix } = input.labels;
  const segments = [
    `${USER_DENIAL_ATTRIBUTION} ${deniedByUser}${action ? ` · ${action}` : ''}`,
    noSideEffect,
  ];
  if (reason) segments.push(`${reasonPrefix ?? ''}${reason}`);
  segments.push(doNotAutoRetry);
  return {
    attribution: USER_DENIAL_ATTRIBUTION,
    text: segments.join(input.separator ?? DEFAULT_DENIAL_SEPARATOR),
    action,
    reason,
    autoRetryAllowed: false,
  };
}
