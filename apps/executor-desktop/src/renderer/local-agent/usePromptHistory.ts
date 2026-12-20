/**
 * Composer 提示历史的 React hook：把纯存储底座（prompt-history.ts）投影为组件状态。
 *
 * 边界说明：
 *  - **同一 hook 实例**的 append/previous/next/clear 都同步维护本地 state，
 *    因此同一 Composer 里「追加后立刻上一次」能拿到最新值，不依赖重新渲染。
 *  - workspaceKey 变化（切换工作区 / 会话）时 useEffect 重读该 key 的历史；
 *    切换后 append 也按新 key 落盘（闭包捕获当前 workspaceKey）。
 *  - **不监听 storage 事件**：同一标签页内的所有写入都经本 hook（单一所有者），
 *    跨标签页的 localStorage 改动不会自动反映到已挂载实例，直到下一次
 *    workspaceKey 变化或 reload。多标签页实时同步不是本底座的目标。
 *  - localStorage 不可用时底层退化为内存 Map，hook 无感知、不崩。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  appendPromptHistory,
  clearPromptHistory,
  navigatePromptHistory,
  readPromptHistory,
} from './prompt-history';

export interface PromptHistoryNavResult {
  index: number | null;
  text: string | null;
}

export interface UsePromptHistoryResult {
  items: readonly string[];
  append(text: string): void;
  previous(currentIndex: number | null): PromptHistoryNavResult;
  next(currentIndex: number | null): PromptHistoryNavResult;
  clear(): void;
}

export function usePromptHistory(workspaceKey: string | null): UsePromptHistoryResult {
  const [items, setItems] = useState<readonly string[]>(() => (
    workspaceKey ? readPromptHistory(workspaceKey) : []
  ));

  // workspaceKey 变化时重读：切到另一个工作区不能显示上一个工作区的历史。
  useEffect(() => {
    setItems(workspaceKey ? readPromptHistory(workspaceKey) : []);
  }, [workspaceKey]);

  const append = useCallback((text: string) => {
    if (!workspaceKey) return;
    setItems(appendPromptHistory(workspaceKey, text));
  }, [workspaceKey]);

  const previous = useCallback((currentIndex: number | null) => (
    navigatePromptHistory(items, currentIndex, -1)
  ), [items]);

  const next = useCallback((currentIndex: number | null) => (
    navigatePromptHistory(items, currentIndex, 1)
  ), [items]);

  const clear = useCallback(() => {
    if (!workspaceKey) return;
    clearPromptHistory(workspaceKey);
    setItems([]);
  }, [workspaceKey]);

  return { items, append, previous, next, clear };
}
