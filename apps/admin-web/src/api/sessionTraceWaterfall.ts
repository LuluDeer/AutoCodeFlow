/**
 * 端到端会话执行瀑布图与瓶颈剖析器 API 客户端（对接 W49-8，零迁移）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET /api/agent/sessions/:sessionId/trace-waterfall`
 *
 * 契约类型声明位于 `components/workbench/SessionTraceWaterfallChart.tsx` 并在此处重导出，
 * 遵循 `check-web-type-drift` 守卫约束（不在 `src/api/*.ts` 顶格手写类型声明）。
 */
import { client } from './client';
import type { SessionTraceWaterfallResponse } from '../components/workbench/SessionTraceWaterfallChart';

export type {
  SessionTraceWaterfallChartProps,
  SessionTraceWaterfallResponse,
  TraceWaterfallApprovalDetail,
  TraceWaterfallBreakdown,
  TraceWaterfallLlmDetail,
  TraceWaterfallLlmSegmentKind,
  TraceWaterfallSegment,
  TraceWaterfallSpan,
  TraceWaterfallSpanKind,
  TraceWaterfallSpanStatus,
  TraceWaterfallSubagentDetail,
  TraceWaterfallToolDetail,
} from '../components/workbench/SessionTraceWaterfallChart';

function sessionTraceWaterfallPath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/trace-waterfall`;
}

/** 获取指定会话的统一时间轴瀑布图、阶段耗时拆解与头号瓶颈剖析（严格只读）。 */
export function getSessionTraceWaterfall(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionTraceWaterfallResponse> {
  return client.get<SessionTraceWaterfallResponse>(
    sessionTraceWaterfallPath(sessionId),
    signal ? { signal } : undefined,
  );
}

export const sessionTraceWaterfallApi = {
  getWaterfall: getSessionTraceWaterfall,
};
