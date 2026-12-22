import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkbenchSessionDetail } from './types-public';
import type { WorkbenchApprovalScope } from '../../api/workbench';
import { isApprovalNoteTooLong, normalizeApprovalNote } from '../../components/workbench/approvalNote';

/**
 * 工作台会话级「自动允许」策略：仅前端策略，后端逐单收到显式 scope 的 grant。
 * R32：手动「批准一次」→ scope 'once'；「同参免审（本会话）」/自动允许 → scope 'session'；
 * deny/withdraw 不带 scope。自动允许只处理后端明确投影 sessionGrantEligible === true 的待批单。
 * 从 WorkbenchPage 抽出，持有去重集合 / 重试出口 / 处置回调；策略随会话切换重置。
 */
export type AutoGrantDecision = 'grant' | 'deny' | 'withdraw' | 'grant-session';

export interface UseAutoGrantOptions {
  detail: WorkbenchSessionDetail | null;
  sessionId: string | null;
  decideApproval: (
    approvalKey: string,
    decision: 'grant' | 'deny' | 'withdraw',
    options?: { note?: string; scope?: WorkbenchApprovalScope },
  ) => Promise<boolean | void>;
}

export function useAutoGrant({ detail, sessionId, decideApproval }: UseAutoGrantOptions) {
  const [autoGrantSessionId, setAutoGrantSessionId] = useState<string | null>(null);
  const sessionAutoGrant = sessionId !== null && autoGrantSessionId === sessionId;
  const [autoGrantFailedKeys, setAutoGrantFailedKeys] = useState<string[]>([]);
  const [actingKey, setActingKey] = useState<string | null>(null);
  const inFlightRef = useRef(new Set<string>());
  const autoGrantKeysRef = useRef(new Map<string, 'submitted' | 'failed'>());
  const policyGenerationRef = useRef(0);

  useEffect(() => {
    inFlightRef.current = new Set();
    autoGrantKeysRef.current = new Map();
    setActingKey(null);
    setAutoGrantFailedKeys([]);
    setAutoGrantSessionId(null);
  }, [sessionId]);

  const handleDecide = useCallback(
    (key: string, decision: AutoGrantDecision, note?: string) => {
      const inFlight = inFlightRef.current;
      if (!sessionId || detail?.sessionId !== sessionId || inFlight.has(key)) return;
      // R34：附言只来自显式人工动作。trim 后为空视为没有附言；trim 后仍 >500 不发送。
      // 自动 effect 调用 handleDecide(key, 'grant-session') 不带第三参 → 永不携带 note。
      const trimmedNote = normalizeApprovalNote(note);
      if (trimmedNote && isApprovalNoteTooLong(trimmedNote)) return Promise.resolve(false);
      const automatic = decision === 'grant-session';
      if (automatic) {
        // 手动开启策略和后续快照共用同一份登记，避免首张单被 effect 再批一次。
        if (autoGrantKeysRef.current.get(key) === 'submitted') return;
        autoGrantKeysRef.current.set(key, 'submitted');
        if (!sessionAutoGrant) {
          policyGenerationRef.current += 1;
          setAutoGrantFailedKeys([]);
          setAutoGrantSessionId(sessionId);
        }
      }
      const generation = policyGenerationRef.current;
      inFlight.add(key);
      setActingKey(key);
      // R32：父层按 decision 映射 scope——grant（批准一次）显式 once，不再走后端默认派生；
      // grant-session 显式 session；deny/withdraw 不带 scope。
      const scope: WorkbenchApprovalScope | undefined = decision === 'grant'
        ? 'once'
        : automatic ? 'session' : undefined;
      // R34：无附言时调用形态与 R32 逐字一致（scope 对象 / 两参调用）；
      // 有附言时并入同一 options 对象，scope 语义不变。
      const options: { note?: string; scope?: WorkbenchApprovalScope } = {
        ...(scope ? { scope } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
      const request = Object.keys(options).length > 0
        ? decideApproval(key, automatic ? 'grant' : decision, options)
        : decideApproval(key, automatic ? 'grant' : decision);
      void request.then((applied) => {
        if (inFlightRef.current !== inFlight) return;
        if (applied && !automatic && autoGrantKeysRef.current.get(key) === 'failed') {
          autoGrantKeysRef.current.set(key, 'submitted');
          setAutoGrantFailedKeys((failed) => failed.filter((item) => item !== key));
        }
        if (!automatic || applied !== false) return;
        // 成功和在途的单据仍需去重，已停止策略的迟到失败只保留普通错误提示。
        autoGrantKeysRef.current.set(key, 'failed');
        if (generation !== policyGenerationRef.current) return;
        setAutoGrantFailedKeys((failed) => [...failed, key]);
        setAutoGrantSessionId(null);
      }).finally(() => {
        inFlight.delete(key);
        // 会话切换后旧请求不得清掉新卡片的忙碌状态。
        if (inFlightRef.current === inFlight) setActingKey(inFlight.values().next().value ?? null);
      });
      // 带附言时把 decideApproval 的结果 promise 交给调用方（UI 据此在 true 时清空附言）；
      // 无附言保持旧 void 返回，兼容既有 act(() => handleDecide(...)) 调用方。
      return trimmedNote ? request : undefined;
    },
    [decideApproval, detail?.sessionId, sessionAutoGrant, sessionId],
  );

  // 自动允许只处理「新出现且还没处置过」的待审批单；已处置的 key 永不重试，
  // 避免后端 409 循环。用户可随时点 Timeline 上的停止按钮关闭策略。
  useEffect(() => {
    if (!sessionAutoGrant || !detail) return;
    for (const item of detail.approvalItems) {
      if (
        item.status === 'pending'
        && item.canDecide
        && item.sessionGrantEligible === true
        && !autoGrantKeysRef.current.has(item.approvalKey)
      ) {
        handleDecide(item.approvalKey, 'grant-session');
      }
    }
  }, [sessionAutoGrant, detail, handleDecide]);

  const retryAutoGrant = useCallback(() => {
    policyGenerationRef.current += 1;
    for (const key of autoGrantFailedKeys) autoGrantKeysRef.current.delete(key);
    setAutoGrantFailedKeys([]);
    setAutoGrantSessionId(sessionId);
  }, [autoGrantFailedKeys, sessionId]);

  const disableAutoGrant = useCallback(() => {
    policyGenerationRef.current += 1;
    setAutoGrantFailedKeys([]);
    setAutoGrantSessionId(null);
  }, []);

  return {
    sessionAutoGrant,
    autoGrantFailedKeys,
    actingKey,
    handleDecide,
    retryAutoGrant,
    disableAutoGrant,
  };
}
