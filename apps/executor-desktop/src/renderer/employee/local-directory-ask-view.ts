/**
 * C6：原生员工模块「询问本地目录」的视图模型与本地双语文案。
 *
 * 与 `local-file-ask-view.ts` / `proactive-texts.ts` / `artifact-texts.ts` 同款：
 * **不进共享 texts.ts**，zh/en 成对、键集由 `LocalDirectoryAskTextKey` 收口
 * （本模块 selftest 核对键位一致）。
 *
 * 纯函数纪律：无 React / 无 IPC / 无 window / 无 fs。桥调用在组件里（动态读
 * `window.electronAPI.acfConsole.employeeLocalDirectoryAsk`），响应归一与文案映射
 * 在这里——所以本文件既不能读目录，也不可能泄露目录内容。
 *
 * 诚实语义（全部映射到显式状态，不合并、不美化）：
 *  - `answered`    —— 只认非空 answer；
 *  - `denied` / `cancelled` —— 用户拒绝 / 取消（模型分别没有收到 / 没有执行）；
 *  - `unavailable` —— 登录态、节点离线或中台未受理（**不冒充失败也不冒充成功**）；
 *  - `unsupported` —— **该目录没有可读文本文件**，或平台不支持安全只读目录访问；
 *  - `failed`      —— 其他失败（可带一条已脱敏的短原因）；
 *  - `invalid`     —— 响应形状不认识（绝不把坏形状显示成回答）；
 *  - `bridge-missing` —— 客户端缺桥（提示升级客户端）。
 *
 * 隐私口径：目录路径与文件名**既不由服务端回传，也不由本模块接收/拼接/展示**；
 * 错误原因经 `shortReason` 去控制字符并限长，不承载路径正文。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

/** 桥方法名（组件与 selftest 共用一处字面量，避免两边拼错）。 */
export const EMPLOYEE_LOCAL_DIRECTORY_ASK_BRIDGE = 'employeeLocalDirectoryAsk';

/** 问题长度上限（渲染层先拦一次，主进程再拦一次：两层 fail-closed）。 */
export const LOCAL_DIRECTORY_ASK_QUESTION_MAX = 4_000;

/** 回答展示上限（超长截断，不改变语义）。 */
export const LOCAL_DIRECTORY_ASK_ANSWER_MAX = 8_000;

const ZH = {
  'localDirectoryAsk.action': '询问本地目录',
  'localDirectoryAsk.title': '询问本地目录',
  'localDirectoryAsk.hint':
    '每次只读取所选目录下可读的文本文件（跳过二进制与超大文件）。批准后这些文件正文与你的问题会发送给中台配置的模型；本界面不保存正文，也不显示文件名或目录路径。',
  'localDirectoryAsk.placeholder': '输入你的问题（1–4000 字）',
  'localDirectoryAsk.submit': '选择目录并提问',
  'localDirectoryAsk.cancel': '取消',
  'localDirectoryAsk.close': '关闭',
  'localDirectoryAsk.again': '再问一次',
  'localDirectoryAsk.counter': (n: string | number | boolean) => `${n}/4000`,
  'localDirectoryAsk.pending': '正在处理…请在弹出的系统对话框中选择目录并确认。',
  'localDirectoryAsk.answeredTitle': '回答',
  'localDirectoryAsk.answeredHint': '回答只显示在当前面板；中台不会把它写入会话。',
  'localDirectoryAsk.denied': '你拒绝了本次目录读取，模型没有收到目录中的文件内容。',
  'localDirectoryAsk.cancelled': '已取消本次本地目录提问，没有读取任何文件。',
  'localDirectoryAsk.unavailable':
    '当前不可用：登录态可能已失效、本机节点离线，或中台没有受理本次申请。请确认已连线后重试。',
  'localDirectoryAsk.unsupported':
    '该目录没有可读的文本文件，或当前桌面平台不支持安全的只读目录访问，因此没有读取任何文件。',
  'localDirectoryAsk.failed': '本地目录问答失败，请稍后重试。',
  'localDirectoryAsk.failedDetail': (reason: string | number | boolean) => `本地目录问答失败：${reason}`,
  'localDirectoryAsk.invalid': '问题需为 1–4000 字。',
  'localDirectoryAsk.invalidResponse': '中台返回的本地目录问答结果无法识别，已停止展示。',
  'localDirectoryAsk.label.answered': '已回答',
  'localDirectoryAsk.label.denied': '已拒绝',
  'localDirectoryAsk.label.cancelled': '已取消',
  'localDirectoryAsk.label.unavailable': '不可用',
  'localDirectoryAsk.label.unsupported': '不支持',
  'localDirectoryAsk.label.failed': '失败',
  'localDirectoryAsk.label.invalid': '结果异常',
  'localDirectoryAsk.label.bridgeMissing': '桥接缺失',
  'localDirectoryAsk.bridgeMissing': '当前客户端缺少本地目录问答桥接，请更新桌面客户端后重试。',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'localDirectoryAsk.action': 'Ask about a local directory',
  'localDirectoryAsk.title': 'Ask about a local directory',
  'localDirectoryAsk.hint':
    'Only readable text files inside the chosen directory are read (binaries and oversized files are skipped). After approval their text and your question are sent to the model configured by the control plane. This view neither stores the text nor shows file names or the directory path.',
  'localDirectoryAsk.placeholder': 'Type your question (1–4000 characters)',
  'localDirectoryAsk.submit': 'Choose directory and ask',
  'localDirectoryAsk.cancel': 'Cancel',
  'localDirectoryAsk.close': 'Close',
  'localDirectoryAsk.again': 'Ask again',
  'localDirectoryAsk.counter': (n: string | number | boolean) => `${n}/4000`,
  'localDirectoryAsk.pending': 'Working… choose the directory in the system dialog and confirm it.',
  'localDirectoryAsk.answeredTitle': 'Answer',
  'localDirectoryAsk.answeredHint':
    'The answer is shown only in this panel; the control plane does not write it into the session.',
  'localDirectoryAsk.denied':
    'You denied this directory read, so the model did not receive any file from the directory.',
  'localDirectoryAsk.cancelled': 'This local-directory question was cancelled; no file was read.',
  'localDirectoryAsk.unavailable':
    'Not available right now: the login may have expired, the personal node may be offline, or the control plane rejected this request. Reconnect and try again.',
  'localDirectoryAsk.unsupported':
    'This directory has no readable text files, or this desktop platform cannot scan a directory safely, so no file was read.',
  'localDirectoryAsk.failed': 'The local-directory question failed. Try again later.',
  'localDirectoryAsk.failedDetail': (reason: string | number | boolean) =>
    `Local-directory question failed: ${reason}`,
  'localDirectoryAsk.invalid': 'The question must be 1–4000 characters.',
  'localDirectoryAsk.invalidResponse':
    'The control plane returned an unrecognized local-directory result, so it is not shown.',
  'localDirectoryAsk.bridgeMissing':
    'This client is missing the local-directory question bridge. Update the desktop client and retry.',
  'localDirectoryAsk.label.answered': 'Answered',
  'localDirectoryAsk.label.denied': 'Denied',
  'localDirectoryAsk.label.cancelled': 'Cancelled',
  'localDirectoryAsk.label.unavailable': 'Unavailable',
  'localDirectoryAsk.label.unsupported': 'Unsupported',
  'localDirectoryAsk.label.failed': 'Failed',
  'localDirectoryAsk.label.invalid': 'Bad result',
  'localDirectoryAsk.label.bridgeMissing': 'Bridge missing',
};

export const EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS = { zh: ZH, en: EN } as const;

export type LocalDirectoryAskTextKey = keyof typeof ZH;

/** 本地化取词（locale 判定与 local-file-ask 一致：resolveRendererLocale，异常回落 zh）。 */
export function tLocalDirectoryAsk(
  key: LocalDirectoryAskTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/** 与主进程目录通道同源的拒绝状态集合；`answered` 单独一支。 */
export const LOCAL_DIRECTORY_ASK_REJECTED_STATUSES = [
  'denied',
  'cancelled',
  'unavailable',
  'unsupported',
  'failed',
] as const;

export type LocalDirectoryAskRejectedStatus = (typeof LOCAL_DIRECTORY_ASK_REJECTED_STATUSES)[number];

/** 归一后的展示状态（`invalid` = 响应形状不认识；`bridge-missing` = 缺桥）。 */
export type LocalDirectoryAskOutcome =
  | { status: 'answered'; answer: string }
  | { status: LocalDirectoryAskRejectedStatus; error?: string }
  | { status: 'invalid' }
  | { status: 'bridge-missing' };

export type LocalDirectoryAskTone = 'success' | 'warning' | 'danger' | 'neutral';

/** 问题归一：trim 后 1..4000。空串/非字符串一律拒绝（不去猜用户想问什么）。 */
export function normalizeLocalDirectoryAskQuestion(
  value: unknown,
  max = LOCAL_DIRECTORY_ASK_QUESTION_MAX,
): { ok: true; question: string } | { ok: false; error: string } {
  const question = typeof value === 'string' ? value.trim() : '';
  if (!question || question.length > max) {
    return { ok: false, error: tLocalDirectoryAsk('localDirectoryAsk.invalid') };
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
 * 响应归一（桥返回值 = 主进程统一包络，与本地文件问答同形）。
 *
 *  - `{ok:true,data:{status:'answered',answer}}` → answered（answer 非空且 ≤8000）；
 *  - `{ok:true,data:{status:<拒绝状态>}}` → 对应状态（多余字段一律丢弃）；
 *  - `{ok:false,error}` → failed（附一条脱敏短原因）；
 *  - 其他（null / 数组 / 未知 status / 空 answer）→ invalid（不冒充回答）。
 */
export function normalizeLocalDirectoryAskResponse(value: unknown): LocalDirectoryAskOutcome {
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
    return { status: 'answered', answer: answer.slice(0, LOCAL_DIRECTORY_ASK_ANSWER_MAX) };
  }
  if (
    typeof status === 'string'
    && (LOCAL_DIRECTORY_ASK_REJECTED_STATUSES as readonly string[]).includes(status)
  ) {
    return { status: status as LocalDirectoryAskRejectedStatus };
  }
  return { status: 'invalid' };
}

/** 状态 → 中文/英文文案（`failed` 带原因时拼成「失败：<原因>」）。 */
export function localDirectoryAskMessage(outcome: LocalDirectoryAskOutcome): string {
  switch (outcome.status) {
    case 'answered':
      return outcome.answer;
    case 'denied':
      return tLocalDirectoryAsk('localDirectoryAsk.denied');
    case 'cancelled':
      return tLocalDirectoryAsk('localDirectoryAsk.cancelled');
    case 'unavailable':
      return tLocalDirectoryAsk('localDirectoryAsk.unavailable');
    case 'unsupported':
      return tLocalDirectoryAsk('localDirectoryAsk.unsupported');
    case 'failed':
      return outcome.error
        ? tLocalDirectoryAsk('localDirectoryAsk.failedDetail', outcome.error)
        : tLocalDirectoryAsk('localDirectoryAsk.failed');
    case 'invalid':
      return tLocalDirectoryAsk('localDirectoryAsk.invalidResponse');
    case 'bridge-missing':
      return tLocalDirectoryAsk('localDirectoryAsk.bridgeMissing');
  }
}

/**
 * 状态 → 徽标色调（回答=success；不可用=warning；失败/结果异常/缺桥=danger）。
 *
 * 拒绝、取消、不支持都与 local-file-ask 保持一致取中性：它们是用户或环境的
 * 明确结果，不是错误，染成红色会让「我取消了」看起来像出问题。
 */
export function localDirectoryAskTone(outcome: LocalDirectoryAskOutcome): LocalDirectoryAskTone {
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
export function localDirectoryAskLabel(outcome: LocalDirectoryAskOutcome): string {
  switch (outcome.status) {
    case 'answered':
      return tLocalDirectoryAsk('localDirectoryAsk.label.answered');
    case 'denied':
      return tLocalDirectoryAsk('localDirectoryAsk.label.denied');
    case 'cancelled':
      return tLocalDirectoryAsk('localDirectoryAsk.label.cancelled');
    case 'unavailable':
      return tLocalDirectoryAsk('localDirectoryAsk.label.unavailable');
    case 'unsupported':
      return tLocalDirectoryAsk('localDirectoryAsk.label.unsupported');
    case 'failed':
      return tLocalDirectoryAsk('localDirectoryAsk.label.failed');
    case 'invalid':
      return tLocalDirectoryAsk('localDirectoryAsk.label.invalid');
    case 'bridge-missing':
      return tLocalDirectoryAsk('localDirectoryAsk.label.bridgeMissing');
  }
}
