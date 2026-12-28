/**
 * C5：原生员工模块「询问本地文件」的视图模型与本地双语文案。
 *
 * 与 `proactive-texts.ts` / `artifact-texts.ts` 同款：**不进共享 texts.ts**，
 * zh/en 成对、键集由 `LocalFileAskTextKey` 收口（本模块 selftest 核对键位一致）。
 *
 * 纯函数纪律：无 React / 无 IPC / 无 window。桥调用在组件里（动态读
 * `window.electronAPI.acfConsole.employeeLocalFileAsk`），响应归一与文案映射在这里。
 *
 * 诚实语义（全部映射到显式中状态，不合并、不美化）：
 *  - `answered`    —— 只认非空 answer；
 *  - `denied` / `cancelled` —— 用户拒绝 / 取消（模型分别没有收到 / 没有执行）；
 *  - `unavailable` —— 登录态、节点离线或中台未受理（**不冒充失败也不冒充成功**）；
 *  - `unsupported` —— 平台不支持安全只读；
 *  - `failed`      —— 其他失败（可带一条已脱敏的短原因）；
 *  - `invalid`     —— 响应形状不认识（绝不把坏形状显示成回答）；
 *  - `bridge-missing` —— 客户端缺桥（提示升级客户端）。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'localFileAsk.action': '询问本地文件',
  'localFileAsk.title': '询问本地文件',
  'localFileAsk.hint':
    '每次仅一个 UTF-8 文本文件（不超过 16 KiB）。批准后文件正文与你的问题会发送给中台配置的模型；本界面不保存正文，也不显示文件路径。',
  'localFileAsk.placeholder': '输入你的问题（1–4000 字）',
  'localFileAsk.submit': '选择文件并提问',
  'localFileAsk.cancel': '取消',
  'localFileAsk.close': '关闭',
  'localFileAsk.again': '再问一次',
  'localFileAsk.counter': (n: string | number | boolean) => `${n}/4000`,
  'localFileAsk.pending': '正在处理…请在弹出的系统对话框中选择文件并确认。',
  'localFileAsk.answeredTitle': '回答',
  'localFileAsk.answeredHint': '回答只显示在当前面板；中台不会把它写入会话。',
  'localFileAsk.denied': '你拒绝了本次文件读取，模型没有收到文件内容。',
  'localFileAsk.cancelled': '已取消本次本地文件提问，没有读取任何文件。',
  'localFileAsk.unavailable':
    '当前不可用：登录态可能已失效、本机节点离线，或中台没有受理本次申请。请确认已连线后重试。',
  'localFileAsk.unsupported': '当前桌面平台不支持安全的只读文件访问，因此没有读取文件。',
  'localFileAsk.failed': '本地文件问答失败，请稍后重试。',
  'localFileAsk.failedDetail': (reason: string | number | boolean) => `本地文件问答失败：${reason}`,
  'localFileAsk.invalid': '问题需为 1–4000 字。',
  'localFileAsk.invalidResponse': '中台返回的本地文件问答结果无法识别，已停止展示。',
  'localFileAsk.label.answered': '已回答',
  'localFileAsk.label.denied': '已拒绝',
  'localFileAsk.label.cancelled': '已取消',
  'localFileAsk.label.unavailable': '不可用',
  'localFileAsk.label.unsupported': '不支持',
  'localFileAsk.label.failed': '失败',
  'localFileAsk.label.invalid': '结果异常',
  'localFileAsk.label.bridgeMissing': '桥接缺失',
  'localFileAsk.bridgeMissing': '当前客户端缺少本地文件问答桥接，请更新桌面客户端后重试。',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'localFileAsk.action': 'Ask about a local file',
  'localFileAsk.title': 'Ask about a local file',
  'localFileAsk.hint':
    'One UTF-8 text file per question (up to 16 KiB). After approval the file text and your question are sent to the model configured by the control plane. This view neither stores the text nor shows the file path.',
  'localFileAsk.placeholder': 'Type your question (1–4000 characters)',
  'localFileAsk.submit': 'Choose file and ask',
  'localFileAsk.cancel': 'Cancel',
  'localFileAsk.close': 'Close',
  'localFileAsk.again': 'Ask again',
  'localFileAsk.counter': (n: string | number | boolean) => `${n}/4000`,
  'localFileAsk.pending': 'Working… choose the file in the system dialog and confirm it.',
  'localFileAsk.answeredTitle': 'Answer',
  'localFileAsk.answeredHint':
    'The answer is shown only in this panel; the control plane does not write it into the session.',
  'localFileAsk.denied': 'You denied this file read, so the model did not receive the file.',
  'localFileAsk.cancelled': 'This local-file question was cancelled; no file was read.',
  'localFileAsk.unavailable':
    'Not available right now: the login may have expired, the personal node may be offline, or the control plane rejected this request. Reconnect and try again.',
  'localFileAsk.unsupported': 'This desktop platform cannot open files safely for reading, so no file was read.',
  'localFileAsk.failed': 'The local-file question failed. Try again later.',
  'localFileAsk.failedDetail': (reason: string | number | boolean) => `Local-file question failed: ${reason}`,
  'localFileAsk.invalid': 'The question must be 1–4000 characters.',
  'localFileAsk.invalidResponse': 'The control plane returned an unrecognized local-file result, so it is not shown.',
  'localFileAsk.bridgeMissing': 'This client is missing the local-file question bridge. Update the desktop client and retry.',
  'localFileAsk.label.answered': 'Answered',
  'localFileAsk.label.denied': 'Denied',
  'localFileAsk.label.cancelled': 'Cancelled',
  'localFileAsk.label.unavailable': 'Unavailable',
  'localFileAsk.label.unsupported': 'Unsupported',
  'localFileAsk.label.failed': 'Failed',
  'localFileAsk.label.invalid': 'Bad result',
  'localFileAsk.label.bridgeMissing': 'Bridge missing',
};

export const EMPLOYEE_LOCAL_FILE_ASK_TEXTS = { zh: ZH, en: EN } as const;

export type LocalFileAskTextKey = keyof typeof ZH;

/** 本地化取词（locale 判定与 proactive 一致：注入的 resolveRendererLocale，异常回落 zh）。 */
export function tLocalFileAsk(key: LocalFileAskTextKey, ...args: (string | number | boolean)[]): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_LOCAL_FILE_ASK_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/** 与主进程 `EMPLOYEE_LOCAL_FILE_REJECTED_STATUSES` 同源；`answered` 单独一支。 */
export const LOCAL_FILE_ASK_REJECTED_STATUSES = [
  'denied',
  'cancelled',
  'unavailable',
  'unsupported',
  'failed',
] as const;

export type LocalFileAskRejectedStatus = (typeof LOCAL_FILE_ASK_REJECTED_STATUSES)[number];

/** 归一后的展示状态（`invalid` = 响应形状不认识；`bridge-missing` = 缺桥）。 */
export type LocalFileAskOutcome =
  | { status: 'answered'; answer: string }
  | { status: LocalFileAskRejectedStatus; error?: string }
  | { status: 'invalid' }
  | { status: 'bridge-missing' };

export type LocalFileAskTone = 'success' | 'warning' | 'danger' | 'neutral';

/** 问题归一：trim 后 1..4000。渲染层先拦一次，主进程再拦一次（两层 fail-closed）。 */
export function normalizeLocalFileAskQuestion(
  value: unknown,
  max = 4_000,
): { ok: true; question: string } | { ok: false; error: string } {
  const question = typeof value === 'string' ? value.trim() : '';
  if (!question || question.length > max) {
    return { ok: false, error: tLocalFileAsk('localFileAsk.invalid') };
  }
  return { ok: true, question };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 错误原因只做展示：去控制字符、去换行、限长 300，绝不带路径或正文。 */
function shortReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ')
    .trim()
    .slice(0, 300);
  return cleaned || undefined;
}

/**
 * 响应归一（桥返回值 = 主进程统一包络）。
 *
 *  - `{ok:true,data:{status:'answered',answer}}` → answered（answer 非空且 ≤8000）；
 *  - `{ok:true,data:{status:<拒绝状态>}}` → 对应状态；
 *  - `{ok:false,error}` → failed（附短原因）；
 *  - 其他（null / 数组 / 未知 status / 空 answer）→ invalid（不冒充回答）。
 */
export function normalizeLocalFileAskResponse(value: unknown): LocalFileAskOutcome {
  if (!isRecord(value)) return { status: 'invalid' };
  if (value.ok === false) {
    const reason = shortReason(value.error);
    return reason ? { status: 'failed', error: reason } : { status: 'failed' };
  }
  if (value.ok !== true || !isRecord(value.data)) return { status: 'invalid' };
  const status = value.data.status;
  if (status === 'answered') {
    const answer = typeof value.data.answer === 'string' ? value.data.answer.trim() : '';
    if (!answer) return { status: 'invalid' };
    return { status: 'answered', answer: answer.slice(0, 8_000) };
  }
  if (
    typeof status === 'string'
    && (LOCAL_FILE_ASK_REJECTED_STATUSES as readonly string[]).includes(status)
  ) {
    return { status: status as LocalFileAskRejectedStatus };
  }
  return { status: 'invalid' };
}

/** 状态 → 中文/英文文案（`failed` 带原因时拼成「失败：<原因>」）。 */
export function localFileAskMessage(outcome: LocalFileAskOutcome): string {
  switch (outcome.status) {
    case 'answered':
      return outcome.answer;
    case 'denied':
      return tLocalFileAsk('localFileAsk.denied');
    case 'cancelled':
      return tLocalFileAsk('localFileAsk.cancelled');
    case 'unavailable':
      return tLocalFileAsk('localFileAsk.unavailable');
    case 'unsupported':
      return tLocalFileAsk('localFileAsk.unsupported');
    case 'failed':
      return outcome.error
        ? tLocalFileAsk('localFileAsk.failedDetail', outcome.error)
        : tLocalFileAsk('localFileAsk.failed');
    case 'invalid':
      return tLocalFileAsk('localFileAsk.invalidResponse');
    case 'bridge-missing':
      return tLocalFileAsk('localFileAsk.bridgeMissing');
  }
}

/** 状态 → 徽标色调（回答=success；不可用=warning；失败/缺桥=danger；其余中性）。 */
export function localFileAskTone(outcome: LocalFileAskOutcome): LocalFileAskTone {
  switch (outcome.status) {
    case 'answered':
      return 'success';
    case 'unavailable':
      return 'warning';
    case 'failed':
    case 'invalid':
    case 'bridge-missing':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** 状态 → 短标签（结果卡片标题位的徽标，不重复长句）。 */
export function localFileAskLabel(outcome: LocalFileAskOutcome): string {
  switch (outcome.status) {
    case 'answered':
      return tLocalFileAsk('localFileAsk.label.answered');
    case 'denied':
      return tLocalFileAsk('localFileAsk.label.denied');
    case 'cancelled':
      return tLocalFileAsk('localFileAsk.label.cancelled');
    case 'unavailable':
      return tLocalFileAsk('localFileAsk.label.unavailable');
    case 'unsupported':
      return tLocalFileAsk('localFileAsk.label.unsupported');
    case 'failed':
      return tLocalFileAsk('localFileAsk.label.failed');
    case 'invalid':
      return tLocalFileAsk('localFileAsk.label.invalid');
    case 'bridge-missing':
      return tLocalFileAsk('localFileAsk.label.bridgeMissing');
  }
}
