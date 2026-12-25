/**
 * C10（Wave 32）「为什么还没开始跑」成因行的**局部双语文案**。
 *
 * 与 `employee-stream-connection-texts.ts` 同款：不进共享 `texts.ts`（那是员工的
 * 主文案表，本切片的行只挂在会话面），zh/en 成对，缺键回退键名。
 *
 * 文案口径（四种成因的**下一步动作各不相同**，措辞必须能被区分）：
 *  · 「排队中」= 队列里有它的任务，等执行器取走（**什么都不用做**）；
 *  · 「队列里已没有它的任务」= 这条 job 丢了/终结了（**需要重新入队**）；
 *  · 「worker 在册但不再消费」= 执行器活着却没在消费（**等/找人看队列**，重排没用）；
 *  · 「队列状态未知」= 本次读不到（**别把它当成「在排队」或「没在跑」**）。
 * 另外两种结构成因（队列被暂停 / 没有 worker 注册）也各有处置，单独给文案：
 *  · 「队列已暂停」⇒ 恢复后才会执行；
 *  · 「没有 worker 在消费」⇒ 先确认执行器进程。
 *
 * 不写「网络错误」「服务器异常」这类归因：渲染层只知道「没读到」，
 * 不知道断的是登录态、中台还是队列。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.queue.ariaLabel': '为什么还没开始跑',
  'employee.queue.badge': '队列',
  'employee.queue.queued': '排队中，等待执行器取走',
  'employee.queue.lost': '队列里已没有它的任务，需要重新入队',
  'employee.queue.paused': '队列已暂停，恢复后才会执行',
  'employee.queue.noWorker': '没有 worker 在消费，任务会一直等着',
  'employee.queue.idle': 'worker 在册但不再消费，任务会一直等着',
  'employee.queue.unknown': '队列状态未知，暂时读不到停下来的原因',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.queue.ariaLabel': 'Why it has not started yet',
  'employee.queue.badge': 'Queue',
  'employee.queue.queued': 'Queued — waiting for an executor to pick it up',
  'employee.queue.lost': 'No task for it left in the queue — it needs to be re-queued',
  'employee.queue.noWorker': 'No worker is consuming the queue, so the task will wait',
  'employee.queue.idle':
    'A worker is registered but no longer consuming, so the task will wait',
  'employee.queue.paused': 'The queue is paused — it will run once it resumes',
  'employee.queue.unknown':
    'Queue state unknown — the reason cannot be read right now',
};

export type SessionQueueTextKey = keyof typeof ZH;

export const SESSION_QUEUE_TEXTS = { zh: ZH, en: EN } as const;

/** 与 `createCfgTexts` 同口径：无 navigator 时按 zh。 */
export function tSessionQueue(key: SessionQueueTextKey): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry: TextEntry = SESSION_QUEUE_TEXTS[locale][key];
  return typeof entry === 'function' ? entry() : (entry ?? key);
}
