/**
 * 事件聚合会话（`kind=incident`）的读取口径。
 *
 * 后端把 `execution.failed` / `executor.offline` 等事件聚合成一个 incident 会话，
 * `context.samples` 才是**事件本身**的原因；会话的 `errorMessage` 是「AI 复盘为什么
 * 没跑」（常见：模型路由未配置）。两者不能混用，否则会把「SSRF 拦截」说成「模型未配」。
 *
 * 本模块只做纯读取，不引入 i18n；文案由调用方拼。
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface IncidentLike {
  contextJson?: Record<string, unknown> | null;
}

/** `context.aggregated === true` 才认；普通会话恰好带 samples 不改语义。 */
export function isIncident(session: IncidentLike | null | undefined): boolean {
  const ctx = session?.contextJson;
  return Boolean(ctx && ctx.aggregated === true);
}

/** 聚合样本（只读快照；非 incident / 无样本 → 空数组）。 */
export function incidentSamples(session: IncidentLike | null | undefined): Json[] {
  if (!isIncident(session)) return [];
  const samples = session?.contextJson?.samples;
  return Array.isArray(samples) ? samples.filter(isRecord) : [];
}

export type IncidentCause =
  | { kind: 'message'; text: string }
  | { kind: 'executor_offline'; address: string; appName: string | null };

/** 行内原因上限：与失败原因同口径（120 字符 + 省略号）。 */
export const INCIDENT_CAUSE_MAX_CHARS = 120;

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

/** 原因 → 可读文案；`executor.offline` 用地址/应用名，不编造 errorMessage。 */
/**
 * 文案由调用方渲染：收件箱与 Agent 会话分属两个 i18n 单元，工具里写死
 * 任一单元的 key 都会让另一条路由出现裸 key，且 `t(变量)` 过不了缺键守卫。
 */
export function formatIncidentCause(
  cause: IncidentCause,
  renderLabel: (address: string, appName: string | null) => string,
  limit: number = INCIDENT_CAUSE_MAX_CHARS,
): string {
  if (cause.kind === 'message') return clip(cause.text, limit);
  return clip(renderLabel(cause.address, cause.appName), limit);
}

/**
 * 第一条可描述的原因：
 * - `execution.failed` 样本带 `errorMessage`；
 * - `executor.offline` 样本只有 `address`（+ 可选 `appName`），此时**不能**回落
 *   到会话 errorMessage（那是复盘失败）。
 */
export function incidentCause(session: IncidentLike | null | undefined): IncidentCause | null {
  for (const sample of incidentSamples(session)) {
    const message = sample.errorMessage;
    if (typeof message === 'string' && message.trim()) {
      return { kind: 'message', text: message.trim() };
    }
    const address = sample.address;
    if (typeof address === 'string' && address.trim()) {
      const appName = typeof sample.appName === 'string' && sample.appName.trim()
        ? sample.appName.trim()
        : null;
      return { kind: 'executor_offline', address: address.trim(), appName };
    }
  }
  return null;
}

/**
 * 标题里的内部 id → 人类可读名：
 * 后端 incident 标题是「执行失败 × 3（<taskId>，近 5 分钟）」，样本里有 `taskName`
 * 就只替换那一段；没有就保留原标题（不猜、不改计数与时间窗）。
 */
export function incidentTitleWithTaskName(
  session: IncidentLike | null | undefined,
  title: string,
): string {
  // 不只看第一条：混合事件聚合时首条可能是 `executor.offline`（没有 taskId），
  // 真正带 taskId/taskName 的样本在后面。找第一条能命中标题的即可。
  for (const sample of incidentSamples(session)) {
    const taskId = sample.taskId;
    const taskName = sample.taskName;
    if (typeof taskId !== 'string' || !taskId
      || typeof taskName !== 'string' || !taskName.trim()
      || !title.includes(taskId)) {
      continue;
    }
    return title.replace(taskId, taskName.trim());
  }
  return title;
}
