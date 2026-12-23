/**
 * R8 / D14「编辑用户消息」纯逻辑 helper。
 *
 * 不依赖 React / DOM：node selftest 通过 transpile 直接加载。
 * 这里只负责预填、可编辑判定、校验与 fork 输入构造；发请求由上层接线。
 */
import type { LocalSessionStatus } from './types';

/** 编辑后消息的字符上限（trim 后的长度，按 JS 字符串长度计）。 */
export const USER_MESSAGE_EDIT_MAX_CHARS = 20000;

/** 会话处于这些状态时存在在途执行，不允许编辑用户消息。 */
export const USER_MESSAGE_EDIT_BLOCKED_STATUSES: readonly LocalSessionStatus[] = [
  'running',
  'waiting_approval',
  'queued',
];

export type UserMessageEditValidation =
  | { ok: true; text: string }
  | { ok: false; code: 'empty' | 'too_long'; message?: string };

/** `api.forkSession` 的 renderer 入参形状（原会话不变，fork 自动起跑）。 */
export interface UserMessageForkInput {
  id: string;
  targetStepId: string;
  messageOverride: string;
}

/** 只描述 helper 需要的字段，方便旧消息 / 精简 step 直接传入。 */
export interface UserMessageEditStepLike {
  kind?: string;
  stepId?: string;
  summary?: string;
  detail?: string;
}

/**
 * 编辑框预填文本：detail（trim 后非空）优先，否则 summary。
 * 保留原文（含内部换行），不在这里 trim；两者皆空返回 ''。
 */
export function userMessageEditText(step: UserMessageEditStepLike | null | undefined): string {
  if (!step) return '';
  const detail = typeof step.detail === 'string' ? step.detail : '';
  if (detail.trim() !== '') return detail;
  const summary = typeof step.summary === 'string' ? step.summary : '';
  return summary.trim() !== '' ? summary : '';
}

/**
 * 仅 user 消息、有稳定 stepId、没有 busy、且会话不在活跃态时可编辑。
 * 未知状态按不可编辑处理（fail-closed）；无 stepId 的旧消息不可编辑。
 */
export function canEditUserMessage(
  step: Pick<UserMessageEditStepLike, 'kind' | 'stepId'> | null | undefined,
  sessionStatus: LocalSessionStatus | string | null | undefined,
  busy?: boolean,
): boolean {
  if (!step || step.kind !== 'user') return false;
  if (typeof step.stepId !== 'string' || step.stepId.trim() === '') return false;
  if (busy) return false;
  if (typeof sessionStatus !== 'string') return false;
  if (USER_MESSAGE_EDIT_BLOCKED_STATUSES.includes(sessionStatus as LocalSessionStatus)) return false;
  return sessionStatus === 'idle'
    || sessionStatus === 'succeeded'
    || sessionStatus === 'failed'
    || sessionStatus === 'cancelled';
}

/** 校验编辑文本：trim 外层、保留内部换行，trim 后非空且 ≤ 20000 字符。 */
export function validateUserMessageEdit(text: string): UserMessageEditValidation {
  const raw = typeof text === 'string' ? text : '';
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, code: 'empty', message: 'Message text is empty' };
  }
  if (trimmed.length > USER_MESSAGE_EDIT_MAX_CHARS) {
    return {
      ok: false,
      code: 'too_long',
      message: `Message text exceeds ${USER_MESSAGE_EDIT_MAX_CHARS} characters`,
    };
  }
  return { ok: true, text: trimmed };
}

/**
 * 校验并构造 forkSession 入参。任何无效输入都抛带明确原因的 Error。
 * 返回的 messageOverride 是 trim 外层后的文本（内部换行原样保留）。
 */
export function buildUserMessageForkInput(
  sessionId: string,
  stepId: string,
  text: string,
): UserMessageForkInput {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (id === '') {
    throw new Error('buildUserMessageForkInput: invalid sessionId (empty)');
  }
  const targetStepId = typeof stepId === 'string' ? stepId.trim() : '';
  if (targetStepId === '') {
    throw new Error('buildUserMessageForkInput: invalid stepId (empty)');
  }
  const validation = validateUserMessageEdit(text);
  if (!validation.ok) {
    throw new Error(
      validation.code === 'empty'
        ? 'buildUserMessageForkInput: invalid message text (empty)'
        : `buildUserMessageForkInput: invalid message text (too_long, max ${USER_MESSAGE_EDIT_MAX_CHARS})`,
    );
  }
  return { id, targetStepId, messageOverride: validation.text };
}
