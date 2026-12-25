/**
 * C4：outbox 补发专用的直发 hook（从 SessionPane 抽出，避免主组件函数体超限）。
 *
 * 刻意不经 `run()` 的 busy 闸：run 的 busy 读渲染闭包，FIFO 连续补发时闭包值仍为
 * 上一轮的 'send'，会被误判 false 停住队列。成功后内部 await refresh()，与手动发送
 * 的落库刷新一致；失败把脱敏后的错误交给 onError（不吞）。
 */
import { useCallback, type MutableRefObject } from 'react';
import * as api from './api';

export interface EmployeeSendDirectArgs {
  sessionId: string;
  refresh: () => Promise<void>;
  onError: (message: string) => void;
  alive: MutableRefObject<boolean>;
}

export function useEmployeeSendDirect({
  sessionId,
  refresh,
  onError,
  alive,
}: EmployeeSendDirectArgs): (text: string) => Promise<boolean> {
  return useCallback(
    async (text: string): Promise<boolean> => {
      try {
        await api.sendMessage(sessionId, text);
        await refresh();
        return true;
      } catch (err) {
        if (alive.current) onError(api.employeeErrorMessage(err));
        return false;
      }
    },
    [sessionId, refresh, onError, alive],
  );
}
