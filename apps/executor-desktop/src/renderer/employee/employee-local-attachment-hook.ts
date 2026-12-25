/**
 * C5 切片 A：「附上本地文本」的渲染层 hook（React，无 electron 依赖）。
 *
 * 职责：把「点按钮 → 调桥 → 摘录归一 → 拼进草稿」投影成组件状态。
 *  - `attach()`：调桥 `window.electronAPI.acfConsole.employeeLocalFileExcerpt({sessionId})`
 *    （动态读；缺桥只提示升级客户端，不抛错），成功后把引用块**追加**到草稿末尾；
 *  - **绝不自动发送**：本 hook 不 import ./api，也不碰 outbox —— 发送仍由用户在
 *    composer 里按回车（或点发送）决定；
 *  - 请求中 `attaching=true` 用于禁用按钮，另用 ref 兜住双击竞态；
 *  - 切会话（sessionId 变化）与卸载后在途响应一律丢弃（seq + sessionId 双重校验）。
 *
 * 注入契约：`callBridge` 只给 selftest 用；生产省略即动态读桥。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EMPLOYEE_ATTACHMENT_DRAFT_MAX,
  appendExcerptToDraft,
  normalizeExcerptResponse,
} from './employee-local-attachment';
import {
  describeAppendRejected,
  describeAttachment,
  describeAttached,
  describeBridgeMissing,
  type AttachmentNotice,
} from './employee-local-attachment-texts';

type ExcerptBridge = (input: { sessionId: string }) => Promise<unknown>;

/**
 * 动态读取桥。
 *
 * 刻意不写静态类型：桥声明（electron-api.d.ts）由集成方补，本切片不越界改
 * preload / 类型文件；运行期 `typeof function` 判定本身也是 fail-closed 的。
 */
export function readExcerptBridge(): ExcerptBridge | null {
  try {
    const host = globalThis as {
      window?: { electronAPI?: { acfConsole?: { employeeLocalFileExcerpt?: unknown } } };
    };
    const fn = host.window?.electronAPI?.acfConsole?.employeeLocalFileExcerpt;
    return typeof fn === 'function' ? (fn as ExcerptBridge) : null;
  } catch {
    return null;
  }
}

export interface UseEmployeeLocalAttachmentOptions {
  /** 当前员工会话 id（UUID）；渲染层只传 id，凭据全在主进程。 */
  sessionId: string;
  /** 当前草稿（由 SessionPane 持有）。 */
  draft: string;
  /** 草稿写入口（= SessionPane 的 setDraft）。 */
  setDraft: (value: string) => void;
  /** selftest 注入：桥替身（省略即动态读 window.electronAPI.acfConsole...）。 */
  callBridge?: ExcerptBridge | null;
  /** 草稿总长上限（默认 4000，与中台 content 上限一致）。 */
  max?: number;
}

export interface UseEmployeeLocalAttachmentResult {
  /** 有在途请求（按钮应禁用）。 */
  attaching: boolean;
  /** 一条提示（null = 不显示）。 */
  notice: AttachmentNotice | null;
  /** 点按钮：请求摘录并追加到草稿；不发送。 */
  attach: () => Promise<void>;
  /** 手动清掉提示。 */
  dismiss: () => void;
}

export function useEmployeeLocalAttachment(
  options: UseEmployeeLocalAttachmentOptions,
): UseEmployeeLocalAttachmentResult {
  const { sessionId, draft, setDraft, callBridge, max = EMPLOYEE_ATTACHMENT_DRAFT_MAX } = options;
  const [attaching, setAttaching] = useState(false);
  const [notice, setNotice] = useState<AttachmentNotice | null>(null);
  const attachingRef = useRef(false);
  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const sessionRef = useRef(sessionId);
  const draftRef = useRef(draft);
  sessionRef.current = sessionId;
  draftRef.current = draft;

  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    [],
  );

  // 切会话：作废在途请求，清掉属于旧会话的提示与忙标记。
  useEffect(() => {
    seqRef.current += 1;
    attachingRef.current = false;
    setAttaching(false);
    setNotice(null);
  }, [sessionId]);

  const attach = useCallback(async (): Promise<void> => {
    if (attachingRef.current) return;
    const targetSession = sessionRef.current;
    const bridge = callBridge === undefined ? readExcerptBridge() : callBridge;
    if (!bridge) {
      setNotice(describeBridgeMissing());
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    attachingRef.current = true;
    setAttaching(true);
    setNotice(null);
    const stillCurrent = () => aliveRef.current && seq === seqRef.current;
    try {
      let raw: unknown = null;
      try {
        raw = await bridge({ sessionId: targetSession });
      } catch {
        raw = { ok: false };
      }
      if (!stillCurrent() || sessionRef.current !== targetSession) return;
      const outcome = normalizeExcerptResponse(raw);
      if (outcome.status !== 'attached') {
        setNotice(describeAttachment(outcome));
        return;
      }
      const appended = appendExcerptToDraft(draftRef.current, outcome, max);
      if (!appended.inserted) {
        setNotice(describeAppendRejected(appended.reason ?? 'invalid', max));
        return;
      }
      // 只改草稿：不触发发送、不动其它状态。
      draftRef.current = appended.draft;
      setDraft(appended.draft);
      setNotice(describeAttached(outcome.name, appended.chars ?? 0, appended.truncated === true));
    } finally {
      if (stillCurrent()) {
        attachingRef.current = false;
        setAttaching(false);
      }
    }
  }, [callBridge, max, setDraft]);

  const dismiss = useCallback(() => {
    setNotice(null);
  }, []);

  return { attaching, notice, attach, dismiss };
}
