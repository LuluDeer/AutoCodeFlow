/**
 * R87-A3：从 api/inbox.ts 抽出的纯函数（收件箱失败原因/澄清/阻塞工单的截断、深链与时长）。
 * 抽到独立模块以守 check-size-caps 的 900 行阈值；inbox.ts 继续 export * 保持既有 import 不变。
 */
/**
 * 失败小节的时间窗（小时）默认值。
 *
 * 后端 `AGENT_FAILED_SESSION_WINDOW_HOURS` 的默认值就是 24（brief D1）；这里是
 * **配置读不到时的回落**，不是事实 ⇒ 后端不给 `failedWindowHours` 时用它，
 * 而不是把窗口当成 0/无限（前者会漏数、后者会把全 history 塞进「今天要处理的」）。
 */
export const AGENT_FAILED_WINDOW_HOURS_DEFAULT = 24;

/** 失败原因行内展示的截断长度（D4：一眼可见原因，又不让一行吃掉整块屏）。 */
export const FAILED_REASON_MAX_CHARS = 120;

/**
 * 失败原因截断（纯函数）。
 *
 * `null` / 空白 ⇒ `undefined`（**不编造原因**，页面自行显示「未记录失败原因」）；
 * 超长 ⇒ 截到 `limit` 并加省略号——省略号是「后面还有」的可视证据，
 * 不是装饰：没有它，截断后的文本会被读成「原因就这么短」。
 */
export function truncateFailureReason(
  text: string | null | undefined,
  limit: number = FAILED_REASON_MAX_CHARS,
): string | undefined {
  const raw = (text ?? '').trim();
  if (!raw) return undefined;
  return raw.length <= limit ? raw : `${raw.slice(0, limit)}…`;
}

/** 时间窗起点（ISO）。纯函数：注入 `now` 让单测能钉住窗口边界。 */
export function failedWindowSince(hours: number, now: number = Date.now()): string {
  const safeHours = Number.isFinite(hours) && hours > 0 ? hours : AGENT_FAILED_WINDOW_HOURS_DEFAULT;
  return new Date(now - safeHours * 3_600_000).toISOString();
}

/** 澄清问题行内展示的截断长度（brief §四：`question` 截断 120 字符 + 省略号）。 */
export const CLARIFICATION_QUESTION_MAX_CHARS = 120;

/**
 * 澄清问题截断（纯函数，与 `truncateFailureReason` 同款口径）。
 *
 * 省略号是「后面还有」的可视证据，不是装饰：没有它，截断后的文本会被读成
 * 「执行器就问了这么一句」。原文**不丢**（保留在 `item.clarification.question`），
 * 服务端也刻意不截断（服务端截断会让「点开看全文」永远拿不到全文）。
 */
export function truncateClarificationQuestion(
  text: string | null | undefined,
  limit: number = CLARIFICATION_QUESTION_MAX_CHARS,
): string {
  const raw = (text ?? '').trim();
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}…`;
}

/**
 * 待答复澄清的深链。
 *
 * 指向 `SopsPage` 的查询参数深链：`/sops?sop=<sopId>&assignment=<assignmentId>`。
 * 携带 `assignmentId` 时 `SopsPage` 自动打开该 SOP 抽屉并直达「指派与澄清」Tab、
 * 高亮目标指派及其澄清；未传 `assignmentId` 时回落为 `/sops?sop=<sopId>`。
 */
export function sopClarificationUrl(sopId: string, assignmentId?: string): string {
  const params = new URLSearchParams({ sop: sopId });
  if (assignmentId) params.set('assignment', assignmentId);
  return `/sops?${params}`;
}

/**
 * R286：`sopBlocked` 的筛选窗口（小时）。**只用于请求，不用于行内时长**。
 *
 * 与后端默认值一致（24）；显式传而不是省略，是为了让「窗口是 24」这件事在
 * 调用点可见——若有天后端改默认值，这里是显式的 24 而非静默跟随。
 */
export const SOP_BLOCKED_WINDOW_HOURS = 24;

/**
 * 阻塞工单的深链。
 *
 * 指向 `SopsPage` 的查询参数深链：`/sops?sop=<sopId>&assignment=<assignmentId>`。
 * 携带 `assignmentId` 时 `SopsPage` 自动打开该 SOP 抽屉并切到「指派与澄清」Tab、
 * 高亮并滚动定位到该条指派；未传 `assignmentId` 时回落为 `/sops?sop=<sopId>`。
 */
export function sopAssignmentUrl(sopId: string, assignmentId?: string): string {
  const params = new URLSearchParams({ sop: sopId });
  if (assignmentId) params.set('assignment', assignmentId);
  return `/sops?${params}`;
}

/**
 * 某条阻塞工单**已经卡了多久**（整小时，向下取整）。
 *
 * 为什么必须现算而不是用查询窗口：`hours=N` 是**筛选条件**（`updatedAt <= now − N`），
 * 拿它当行内时长会把「卡了 30 小时」显示成「已阻塞 24 小时」——数字对不上事实，
 * 而且错的方向恰是「让人以为没那么严重」。
 *
 * 返回 `null` = **算不出来**（时间不可解析 / 在未来 / 时钟偏差）。调用方必须
 * 渲染「时刻未记录」而不是 0 小时，也不是窗口值：
 * - `blockedSince` 在契约上恒有值，但接口是 `string`，脏数据或跨端时钟漂移
 *   仍可能给出解析不出的值——那种行说「多长时间」就一定是编的；
 * - 未来时间（`< 0`）同样算不出：说「已阻塞 -2 小时」是坏文案，说 0 是假事实。
 *
 * 谓词保证 `updatedAt <= now − hours` ⇒ 正常行的结果必然 `>= hours`，
 * 不会出现「24 小时窗口里显示已阻塞 3 小时」。
 */
export function blockedHours(
  blockedSince: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (!blockedSince) return null;
  const ts = new Date(blockedSince).getTime();
  if (!Number.isFinite(ts)) return null;
  const diff = now - ts;
  if (diff < 0) return null;
  return Math.floor(diff / 3_600_000);
}
