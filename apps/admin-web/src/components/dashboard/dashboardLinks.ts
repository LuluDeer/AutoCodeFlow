/**
 * Dashboard 深链口径：失败卡 summary=failed+timeout 的近 30 天窗口与项目上下文。
 *
 * 外提自 DashboardPage（页面体量已近基线），同时让窗口派生成为可独立单测的纯函数。
 * 后端 MetricsService.AGGREGATION_WINDOW_DAYS = 30，summary 的 failed 桶来自
 * `createdAt >= Date.now() - 30d` 且 `synthetic=false`；这里用同一次 Date.now()
 * 派生 from/to，使卡片 N 与深链筛选口径可对齐（落地页需消费 from/to）。
 */
export const SUMMARY_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export interface SummaryWindowParams {
  from: string;
  to: string;
}

/** 与 summary 同一 `Date.now()` 派生的 ISO 窗口边界（UTC，跨时区稳定）。 */
export function summaryWindowParams(now: number = Date.now()): SummaryWindowParams {
  const to = new Date(now).toISOString();
  const from = new Date(now - SUMMARY_WINDOW_DAYS * DAY_MS).toISOString();
  return { from, to };
}

interface ExecutionsHrefOptions {
  status?: string;
  projectId?: string;
  /** 传 SUMMARY_WINDOW_DAYS 时把 summary 同窗口的 from/to 写进深链。 */
  windowDays?: number;
  now?: number;
}

/**
 * 执行页深链。默认只带 status/project（「全部记录」保持裸 /executions）；
 * 只有失败口径卡显式传 windowDays 才补 from/to，避免把「全部」偷换成近 30 天。
 */
export function buildExecutionsHref(options: ExecutionsHrefOptions = {}): string {
  const { status, projectId, windowDays, now } = options;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (projectId) params.set('project', projectId);
  if (windowDays) {
    const { from, to } = summaryWindowParams(now);
    params.set('from', from);
    params.set('to', to);
  }
  const qs = params.toString();
  return `/executions${qs ? `?${qs}` : ''}`;
}

/** 任务入口深链：快捷区数字是 project-scoped，跳转必须带同一个 project。 */
export function buildTasksHref(projectId?: string): string {
  const params = new URLSearchParams();
  if (projectId) params.set('project', projectId);
  const qs = params.toString();
  return `/tasks${qs ? `?${qs}` : ''}`;
}
