/**
 * C5 切片 A：「附上本地文本」的渲染层双语文案与状态 → 文案映射。
 *
 * 与 local-file-ask-view.ts 同款：zh/en 成对、键集由 LocalAttachmentTextKey 收口
 * （本模块 selftest 核对键位一致），**不进共享 texts.ts**，避免跨模块键位互相拖累。
 *
 * 纯函数纪律：无 React / 无 IPC / 无 window。
 */
import { resolveRendererLocale } from '../i18n';
import {
  EMPLOYEE_ATTACHMENT_DRAFT_MAX,
  EMPLOYEE_ATTACHMENT_TEXT_MAX,
  countCodePoints,
  type AttachmentOutcome,
  type AttachmentRejectReason,
} from './employee-local-attachment';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

/** 提示色调（与 Badge/InlineError 的既有 tone 语义一致）。 */
export type AttachmentNoticeTone = 'success' | 'warning' | 'danger' | 'neutral';

/** 展示给用户的一条提示。 */
export interface AttachmentNotice {
  tone: AttachmentNoticeTone;
  message: string;
}

const ZH = {
  'localAttachment.action': '附上本地文本',
  'localAttachment.attaching': '等待系统对话框…',
  'localAttachment.attached': (name: string | number | boolean, chars: string | number | boolean, truncated: string | number | boolean) =>
    `已附入「${name}」前 ${chars} 字符${truncated === true ? '（已截断）' : ''}，发送前请确认内容。`,
  'localAttachment.denied': '你在系统确认框里拒绝了本次文件读取，没有读取任何文件内容。',
  'localAttachment.cancelled': '已取消，没有读取任何文件内容。',
  'localAttachment.unsupported':
    '该文件不是可摘录的 UTF-8 文本（可能为空、是二进制，或含无法解码的字节），未附入任何内容。',
  'localAttachment.unavailable':
    '当前不可用：登录态可能已失效、本机节点离线，或中台没有受理本次申请。请确认已连线后重试。',
  'localAttachment.failed': '本地文本摘录失败，请稍后重试。',
  'localAttachment.failedDetail': (reason: string | number | boolean) => `本地文本摘录失败：${reason}`,
  'localAttachment.invalid': '中台返回的摘录结果无法识别，未附入任何内容。',
  'localAttachment.bridgeMissing': '当前客户端缺少本地文本摘录桥接，请更新桌面客户端后重试。',
  'localAttachment.noSpace': (limit: string | number | boolean) =>
    `草稿剩余空间不足（整条消息上限 ${limit} 字），已取消附加，原有内容未改动。`,
  'localAttachment.noText': '摘录内容为空，未附入任何内容。',
  'localAttachment.hint': `只附入前 ${EMPLOYEE_ATTACHMENT_TEXT_MAX} 个字符；确认框由系统弹出，本界面不显示文件路径。`,
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'localAttachment.action': 'Attach local text',
  'localAttachment.attaching': 'Waiting for the system dialog…',
  'localAttachment.attached': (name: string | number | boolean, chars: string | number | boolean, truncated: string | number | boolean) =>
    `Attached the first ${chars} characters of “${name}”${truncated === true ? ' (truncated)' : ''}; review it before sending.`,
  'localAttachment.denied': 'You denied this file read, so no file text was read.',
  'localAttachment.cancelled': 'Cancelled; no file text was read.',
  'localAttachment.unsupported':
    'That file is not excerptable UTF-8 text (it may be empty, binary, or contain undecodable bytes), so nothing was attached.',
  'localAttachment.unavailable':
    'Not available right now: the login may have expired, the personal node may be offline, or the control plane rejected this request. Reconnect and try again.',
  'localAttachment.failed': 'The local-text excerpt failed. Try again later.',
  'localAttachment.failedDetail': (reason: string | number | boolean) => `Local-text excerpt failed: ${reason}`,
  'localAttachment.invalid': 'The control plane returned an unrecognized excerpt, so nothing was attached.',
  'localAttachment.bridgeMissing': 'This client is missing the local-text excerpt bridge. Update the desktop client and retry.',
  'localAttachment.noSpace': (limit: string | number | boolean) =>
    `Not enough room left in the draft (message limit ${limit} characters), so nothing was attached and your text is unchanged.`,
  'localAttachment.noText': 'The excerpt was empty, so nothing was attached.',
  'localAttachment.hint': `Only the first ${EMPLOYEE_ATTACHMENT_TEXT_MAX} characters are attached; the confirmation dialog is native and this view never shows the file path.`,
};

export const EMPLOYEE_LOCAL_ATTACHMENT_TEXTS = { zh: ZH, en: EN } as const;

export type LocalAttachmentTextKey = keyof typeof ZH;

/** 本地化取词（locale 判定与 local-file-ask 一致，异常回落 zh）。 */
export function tLocalAttachment(
  key: LocalAttachmentTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language) === 'en' ? 'en' : 'zh';
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_LOCAL_ATTACHMENT_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/**
 * 已附入 → 提示（字符数用**实际插入的**数量，预算截断时不会虚报）。
 */
export function describeAttached(
  name: string,
  chars: number,
  truncated: boolean,
): AttachmentNotice {
  return { tone: 'success', message: tLocalAttachment('localAttachment.attached', name, chars, truncated) };
}

/**
 * 摘录结果 → 提示。
 *
 * 诚实语义：成功只说「已附入」并提示发送前确认；失败/不可用给可操作文案，
 * 绝不把失败说成已附加，也不显示路径或正文。
 */
export function describeAttachment(outcome: AttachmentOutcome): AttachmentNotice {
  switch (outcome.status) {
    case 'attached':
      return {
        tone: 'success',
        message: tLocalAttachment(
          'localAttachment.attached',
          outcome.name,
          countCodePoints(outcome.text),
          outcome.truncated,
        ),
      };
    case 'denied':
      return { tone: 'neutral', message: tLocalAttachment('localAttachment.denied') };
    case 'cancelled':
      return { tone: 'neutral', message: tLocalAttachment('localAttachment.cancelled') };
    case 'unsupported':
      return { tone: 'warning', message: tLocalAttachment('localAttachment.unsupported') };
    case 'unavailable':
      return { tone: 'warning', message: tLocalAttachment('localAttachment.unavailable') };
    case 'failed':
      return {
        tone: 'danger',
        message: outcome.error
          ? tLocalAttachment('localAttachment.failedDetail', outcome.error)
          : tLocalAttachment('localAttachment.failed'),
      };
    case 'invalid':
    default:
      return { tone: 'danger', message: tLocalAttachment('localAttachment.invalid') };
  }
}

/** 追加被拒（预算不足/空内容/形状坏）→ 提示。 */
export function describeAppendRejected(
  reason: AttachmentRejectReason,
  limit: number = EMPLOYEE_ATTACHMENT_DRAFT_MAX,
): AttachmentNotice {
  switch (reason) {
    case 'no-space':
      return { tone: 'danger', message: tLocalAttachment('localAttachment.noSpace', limit) };
    case 'no-text':
      return { tone: 'warning', message: tLocalAttachment('localAttachment.noText') };
    case 'invalid':
    default:
      return { tone: 'danger', message: tLocalAttachment('localAttachment.invalid') };
  }
}

/** 缺桥（客户端未更新）→ 提示。 */
export function describeBridgeMissing(): AttachmentNotice {
  return { tone: 'danger', message: tLocalAttachment('localAttachment.bridgeMissing') };
}
