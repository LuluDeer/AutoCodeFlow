import { useCallback, useEffect, useState } from 'react';

/**
 * AR-389-04（R390）：任务详情 4 Tab 与 URL `?tab=` 双向记忆。
 *
 * 背景：本页 4 个 Tab（info/glue/deps/executions）此前只存在组件 state，刷新/分享
 * 后一律回默认「任务配置」，与执行详情（`ExecutionDetailPage.tsx` 的 UI-05）口径
 * 不一致。本页已有 `?page=`（执行记录页码）的 URL 同步先例，沿用 `window.location`
 * + `replaceState` 的形态，避免在既有页面测试的 `react-router-dom` mock 中追加
 * `useSearchParams` 导出（执行详情无此顾虑）。
 *
 * 契约：
 *  - 切换 Tab：`replaceState` 写 `?tab=<key>`，**不新增历史条目**；其他查询参数
 *    （如 `?page=2`）原样保留，因此 `?tab=executions&page=2` 可共存。
 *  - 深链/刷新：初始化时从 `window.location.search` 读取，非法/缺省回落 `info`
 *    （任务配置）。
 *  - 浏览器前进/后退：监听 `popstate` 回填当前 Tab（本页自身的切换均走 replace，
 *    不产生历史条目；此处覆盖站内/站外推入的历史记录）。
 */
export const TASK_DETAIL_TAB_KEYS = ['info', 'glue', 'deps', 'executions'] as const;
export type TaskDetailTabKey = (typeof TASK_DETAIL_TAB_KEYS)[number];
export const DEFAULT_TASK_DETAIL_TAB: TaskDetailTabKey = 'info';

/** URL `?tab=` 归一：非法、空串、缺省一律回默认 Tab。 */
export function normalizeTaskDetailTab(raw: string | null | undefined): TaskDetailTabKey {
  return (TASK_DETAIL_TAB_KEYS as readonly string[]).includes(raw ?? '')
    ? (raw as TaskDetailTabKey)
    : DEFAULT_TASK_DETAIL_TAB;
}

function readTaskDetailTab(): TaskDetailTabKey {
  return normalizeTaskDetailTab(new URLSearchParams(window.location.search).get('tab'));
}

export function useTaskTabUrl(): [TaskDetailTabKey, (key: string) => void] {
  const [activeTab, setActiveTabState] = useState<TaskDetailTabKey>(readTaskDetailTab);

  const setActiveTab = useCallback((key: string) => {
    const next = normalizeTaskDetailTab(key);
    setActiveTabState(next);
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') === next) return;
    url.searchParams.set('tab', next);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    const onPopState = () => setActiveTabState(readTaskDetailTab());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return [activeTab, setActiveTab];
}
