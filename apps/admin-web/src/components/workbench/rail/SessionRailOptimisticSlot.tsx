/**
 * R16 · 会话栏乐观占位行插槽：把纯状态机、定时器与行渲染封装在 rail 切片内。
 */
import { useOptimisticSessionPlaceholder } from './useOptimisticSessionPlaceholder';
import { SessionRailOptimisticRow } from './SessionRailOptimisticRow';

export interface SessionRailOptimisticSlotProps {
  activeId: string | null;
  sessions: readonly { sessionId: string }[];
  state: string;
  onRetry?: () => void;
}

export function SessionRailOptimisticSlot({
  activeId,
  sessions,
  state,
  onRetry,
}: SessionRailOptimisticSlotProps) {
  const placeholder = useOptimisticSessionPlaceholder({ activeId, sessions, state, onRetry });
  return <SessionRailOptimisticRow placeholder={placeholder} />;
}
