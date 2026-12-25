/**
 * C4：outbox 补发专用的直发 hook（从 SessionPane 抽出，避免主组件函数体超限）。
 *
 * 刻意不经 `run()` 的 busy 闸：run 的 busy 读渲染闭包，FIFO 连续补发时闭包值仍为
 * 上一轮的 'send'，会被误判 false 停住队列。成功后内部 await refresh()，与手动发送
 * 的落库刷新一致；失败把脱敏后的错误交给 onError（不吞）。
 *
 * C6：第二个参数是**幂等键**。outbox 补发传的是队列条目的稳定 id（重试原样复用）；
 * 调用方没传时这里现场生成一个——直发没有队列条目可复用，但「请求已落库、响应在回程
 * 丢了」同样会发生，带键至少让同一次发送的重发能被服务端识别为同一条。
 */
import { useCallback, type MutableRefObject } from 'react';
import * as api from './api';
import { newOutboxClientMessageId } from './employee-outbox';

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
}: EmployeeSendDirectArgs): (
  text: string,
  clientMessageId?: string | null,
) => Promise<boolean> {
  return useCallback(
    async (text: string, clientMessageId?: string | null): Promise<boolean> => {
      // 幂等键：优先用调用方给的（同一条消息的重试必须相同），缺席才现场生成。
      // trim 后为空按「没给」处理——空串不能让服务端把它当成一个真实的键。
      const key =
        typeof clientMessageId === 'string' && clientMessageId.trim()
          ? clientMessageId.trim()
          : newOutboxClientMessageId(Date.now());
      try {
        await api.sendMessage(sessionId, text, key);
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
