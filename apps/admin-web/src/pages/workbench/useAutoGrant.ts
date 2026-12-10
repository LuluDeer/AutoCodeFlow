import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkbenchSessionDetail } from './types-public';

/**
 * 工作台会话级「自动允许」策略：仅前端策略，后端仍逐单收到 grant。
 * 从 WorkbenchPage 抽出，持有去重集合 / 重试出口 / 处置回调；策略随会话切换重置。
 */
export type AutoGrantDecision = 'grant' | 'deny' | 'withdraw' | 'grant-session';

export interface UseAutoGrantOptions {
  detail: WorkbenchSessionDetail | null;
  sessionId: string | null;
  actionError: string | null;
  decideApproval: (approvalKey: string, decision: 'grant' | 'deny' | 'withdraw') => Promise<void>;
}

export function useAutoGrant({ detail, sessionId, actionError, decideApproval }: UseAutoGrantOptions) {
  const [sessionAutoGrant, setSessionAutoGrant] = useState(false);
  const [autoGrantFailedKeys, setAutoGrantFailedKeys] = useState<string[]>([]);
  const [actingKey, setActingKey] = useState<string | null>(null);
  const autoGrantKeysRef = useRef<Set<string>>(new Set());
  const autoGrantAttemptRef = useRef<Set<string>>(new Set());
  const lastActionErrorRef = useRef<string | null>(null);

  useEffect(() => {
    autoGrantKeysRef.current = new Set();
    autoGrantAttemptRef.current = new Set();
    setAutoGrantFailedKeys([]);
    setSessionAutoGrant(false);
  }, [sessionId]);

  const handleDecide = useCallback(
    (key: string, decision: AutoGrantDecision) => {
      if (decision === 'grant-session') {
        setSessionAutoGrant(true);
        autoGrantAttemptRef.current.add(key);
      }
      setActingKey(key);
      void decideApproval(key, decision === 'grant-session' ? 'grant' : decision).finally(
        () => setActingKey(null),
      );
    },
    [decideApproval],
  );

  // 自动允许只处理「新出现且还没处置过」的待审批单；已处置的 key 永不重试，
  // 避免后端 409 循环。用户可随时点 Timeline 上的停止按钮关闭策略。
  useEffect(() => {
    if (!sessionAutoGrant || !detail) return;
    const pending = detail.approvalItems.filter(
      (item) => item.status === 'pending' && item.canDecide && !autoGrantKeysRef.current.has(item.approvalKey),
    );
    if (pending.length === 0) return;
    for (const item of pending) {
      autoGrantKeysRef.current.add(item.approvalKey);
      autoGrantAttemptRef.current.add(item.approvalKey);
    }
    pending.forEach((item) => handleDecide(item.approvalKey, 'grant'));
    // handleDecide 每次渲染重建但闭包语义稳定；列进依赖会让每个 SSE 帧重跑 effect。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionAutoGrant, detail]);

  // 自动允许失败不能永久停在「自动允许中」：把本轮已尝试的 key 从去重集合中摘掉，
  // 关掉策略并给出重试出口；重试时这些 key 会被重新处理。
  useEffect(() => {
    const previous = lastActionErrorRef.current;
    lastActionErrorRef.current = actionError;
    if (!actionError || previous === actionError) return;
    if (autoGrantAttemptRef.current.size === 0) return;
    const failed = [...autoGrantAttemptRef.current];
    autoGrantAttemptRef.current.clear();
    for (const key of failed) autoGrantKeysRef.current.delete(key);
    setAutoGrantFailedKeys(failed);
    setSessionAutoGrant(false);
  }, [actionError]);

  const retryAutoGrant = useCallback(() => {
    setAutoGrantFailedKeys([]);
    setSessionAutoGrant(true);
  }, []);

  const disableAutoGrant = useCallback(() => setSessionAutoGrant(false), []);

  return {
    sessionAutoGrant,
    autoGrantFailedKeys,
    actingKey,
    handleDecide,
    retryAutoGrant,
    disableAutoGrant,
  };
}
