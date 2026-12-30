/**
 * R92-F2 · 行内审批的作答判定与键盘语义（纯函数，可单测）。
 *
 * 范式来源：
 *  - R13 审批单锁键盘：Enter 批准 / Esc 拒绝、「已撤销 / 已被替换的请求禁答」的单一锁、
 *    「记住我的选择」默认未勾选；
 *  - R15 审批剩余时间：m:ss；**过期或未知返回 null**（不显示 0:00 假倒计时）。
 *
 * 本模块不引 React / DOM：只有纯判据，组件侧消费它。
 */

export type ApprovalAnswerBlockReason =
  | 'not_pending'
  | 'expired'
  | 'revoked'
  | 'superseded'
  | 'busy'
  | 'locked';

export interface ApprovalAnswerInput {
  approvalKey: string;
  /** 审批单状态（默认按 pending 处理）。 */
  status?: string | null;
  /** 当前在途审批键（渲染量 + 互斥量，与 useDecideApproval 同一状态）。 */
  decidingKey?: string | null;
  /** 已撤销（外部投影，尚未落到 approval.status 时用）。 */
  revoked?: boolean;
  /** 已被更新的请求替换。 */
  superseded?: boolean;
  /** 到期时间（ISO 字符串或毫秒时间戳）；过期即禁答。 */
  expiresAt?: string | number | null;
  now?: number;
}

export interface ApprovalAnswerability {
  answerable: boolean;
  reason: ApprovalAnswerBlockReason | null;
}

/** 解析截止时间（ISO 字符串 / 毫秒时间戳）；无法解析 → null（未知）。 */
export function parseApprovalDeadline(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? null : ts;
}

/**
 * 单一锁：这张审批单现在能不能作答？
 * 非 pending / 已过期 / 已撤销 / 已被替换 / 本单在途 / 另一单在途 —— 一律禁答。
 */
export function canAnswerApproval(input: ApprovalAnswerInput): ApprovalAnswerability {
  const status = input.status ?? 'pending';
  if (status !== 'pending') {
    return { answerable: false, reason: status === 'expired' ? 'expired' : 'not_pending' };
  }
  if (input.revoked === true) return { answerable: false, reason: 'revoked' };
  if (input.superseded === true) return { answerable: false, reason: 'superseded' };
  const deadline = parseApprovalDeadline(input.expiresAt);
  if (deadline !== null && deadline <= (input.now ?? Date.now())) {
    return { answerable: false, reason: 'expired' };
  }
  if (input.decidingKey) {
    return input.decidingKey === input.approvalKey
      ? { answerable: false, reason: 'busy' }
      : { answerable: false, reason: 'locked' };
  }
  return { answerable: true, reason: null };
}

export type ApprovalKeyAction = 'grant' | 'deny';

export interface ApprovalKeyInput {
  /** KeyboardEvent.key */
  key: string;
  /** 焦点在输入控件 / contentEditable 里：不得抢键（输入法候选保留自己的按键）。 */
  editableTarget: boolean;
  answerable: boolean;
  /** 批准需二次确认（不可撤销 / always allow）时 Enter 不直接触发。 */
  grantRequiresConfirm?: boolean;
}

/**
 * 键盘语义：Enter = 批准、Esc = 拒绝；不可编辑目标、禁答态、需二次确认的批准
 * 一律返回 null（不触发任何动作）。
 */
export function resolveApprovalKeyAction(input: ApprovalKeyInput): ApprovalKeyAction | null {
  if (!input.answerable) return null;
  if (input.editableTarget) return null;
  if (input.key === 'Escape') return 'deny';
  if (input.key === 'Enter') return input.grantRequiresConfirm === true ? null : 'grant';
  return null;
}

/**
 * 剩余时间格式化为 m:ss；过期（≤0）或未知（无法解析）返回 null —— 不显示 0:00。
 */
export function formatApprovalTimeLeft(now: number, expiresAt: string | number | null | undefined): string | null {
  const deadline = parseApprovalDeadline(expiresAt);
  if (deadline === null || !Number.isFinite(now)) return null;
  const remaining = deadline - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  const totalSeconds = Math.floor(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}