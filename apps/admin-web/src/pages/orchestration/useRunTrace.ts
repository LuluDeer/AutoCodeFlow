import { useEffect, useReducer, useState } from 'react';
// RunDetail 现等价于生成 OrchestrationRunDto（waitingOn / waitingNodes 已进合同）。
import type { RunDetail, TraceSpan } from './api';
import { getOrchestrationApi } from './view';

interface RunTrace {
  runId: string;
  graphId?: string;
  run: RunDetail | null;
  spans: TraceSpan[];
  error: unknown;
  loading: boolean;
}

/** 同一 run 内切换节点不重读；详情与 trace 必须来自同一次有效请求。 */
export function useRunTrace(runId?: string, graphId?: string) {
  const [snapshot, setSnapshot] = useState<RunTrace>();
  const [revision, refetch] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!runId) {
      setSnapshot(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    // 同一运行写后刷新时保留触发按钮，确认框才能归还焦点。切换运行则清空。
    setSnapshot((prev) => prev?.runId === runId && prev.graphId === graphId
      ? { ...prev, loading: true, error: null }
      : undefined);
    void (async () => {
      try {
        const api = await getOrchestrationApi();
        if (signal.aborted) return;
        const [detail, trace] = await Promise.all([api.getRun(runId, signal), api.getTrace(runId, signal)]);
        if (signal.aborted) return;
        if (detail.id !== runId || (graphId !== undefined && detail.graphId !== graphId)) {
          throw new Error();
        }
        const run = { ...detail, nodeRuns: detail.nodeRuns?.filter((node) => node.runId === runId) };
        const spans = trace.filter((span) => !span.runId || span.runId === runId);
        setSnapshot({ runId, graphId, run, spans, loading: false, error: null });
      } catch (error: unknown) {
        if (signal.aborted) return;
        setSnapshot({ runId, graphId, run: null, spans: [], loading: false, error });
      }
    })();
    return () => controller.abort();
  }, [runId, graphId, revision]);

  // 在新 effect 执行前的那一帧也不能露出上一条运行的表单或错误。
  const current = snapshot?.runId === runId && snapshot?.graphId === graphId ? snapshot : undefined;
  return {
    run: current?.run ?? null,
    spans: current?.spans ?? [],
    loading: current?.loading ?? Boolean(runId),
    error: current?.error,
    refetch,
  };
}
