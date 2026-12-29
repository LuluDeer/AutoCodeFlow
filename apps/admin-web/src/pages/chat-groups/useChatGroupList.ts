import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { listChatGroups } from '../../api/chatGroups';
import {
  CHAT_GROUP_POLL_BASE_MS,
  CHAT_GROUP_POLL_OK,
  chatGroupPollDelay,
  chatGroupPollState,
  type ChatGroupPollState,
} from './chatGroupResilience';
import type { ChatGroupSummary } from './chatGroupTypes';

export interface ChatGroupListState {
  groups: ChatGroupSummary[];
  setGroups: Dispatch<SetStateAction<ChatGroupSummary[]>>;
  loading: boolean;
  /** 仅在「从未成功拉取过」时为 true；已有数据后的失败只降级（pollState.degraded），不清空列表。 */
  error: boolean;
  /** 轮询分级状态：连续失败次数 / 下次间隔 / 是否降级（与消息流同一套 chatGroupResilience 判据）。 */
  pollState: ChatGroupPollState;
  refreshGroups: () => Promise<void>;
}

/**
 * 群列表：首屏拉取 + 自适应间隔轮询（连续失败 5s→10s→15s 封顶，成功回基；页面隐藏停拍）。
 * 退避判据复用 chatGroupResilience（与消息流轮询同源，不另写一套）。
 */
export function useChatGroupList(): ChatGroupListState {
  const [groups, setGroups] = useState<ChatGroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [pollState, setPollState] = useState<ChatGroupPollState>(CHAT_GROUP_POLL_OK);
  const failuresRef = useRef(0);
  // 是否成功拉取过：决定一次失败是「错误态」还是「降级提示」。
  const loadedOnceRef = useRef(false);

  const refreshGroups = useCallback(async () => {
    try {
      const res = await listChatGroups();
      setGroups(Array.isArray(res?.items) ? res.items : []);
      loadedOnceRef.current = true;
      setError(false);
      failuresRef.current = 0;
      setPollState(CHAT_GROUP_POLL_OK);
    } catch {
      // 从未成功过 ⇒ 展示错误态（带重试）；已加载过 ⇒ 保留旧列表，仅降级提示。
      if (!loadedOnceRef.current) setError(true);
      failuresRef.current += 1;
      setPollState(chatGroupPollState(failuresRef.current));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const schedule = (delay: number) => {
      timer = window.setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) {
        schedule(chatGroupPollDelay(failuresRef.current));
        return;
      }
      await refreshGroups();
      if (cancelled) return;
      schedule(chatGroupPollDelay(failuresRef.current));
    };

    void refreshGroups();
    schedule(CHAT_GROUP_POLL_BASE_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refreshGroups]);

  return { groups, setGroups, loading, error, pollState, refreshGroups };
}
