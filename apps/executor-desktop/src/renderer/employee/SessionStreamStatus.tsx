/**
 * C5（Wave 30）SSE 连接状态行 —— 受控展示组件（不取数、不持有状态）。
 *
 * 一条状态、三种情况都由纯函数 `streamConnectionStatus` 判定（本组件只负责摆上去）：
 *   - 健康 / 正常首连 ⇒ 组件返回 `null`（**不占位**，恢复后整行消失）；
 *   - 重连中 ⇒ 「重连中 · 第 N 次重连，约 X 秒」；
 *   - 轮询兜底 ⇒ 「定时刷新 · 实时更新已暂停，正在定时刷新」。
 *
 * 无障碍：`role="status"` + `aria-live="polite"`（读屏会在状态变化时念一次，而不是
 * 每次渲染都打断）；`data-state` 暴露 `reconnecting/degraded` 供 UI/插件断言。
 */
import React from 'react';
import { Badge, cn } from '../ui';
import {
  EMPLOYEE_STREAM_STATUS_TESTID,
  type StreamConnectionStatus,
} from './employee-stream-connection-view';
import { tStreamConnection } from './employee-stream-connection-texts';

export interface SessionStreamStatusProps {
  /** `null` = 不占位（健康 / 首连中）。 */
  status: StreamConnectionStatus | null;
}

export function SessionStreamStatus({
  status,
}: SessionStreamStatusProps): React.JSX.Element | null {
  if (!status) return null;
  const degraded = status.kind === 'degraded';
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={tStreamConnection('employee.stream.statusLabel')}
      data-testid={EMPLOYEE_STREAM_STATUS_TESTID}
      data-state={status.kind}
      className={cn(
        'flex shrink-0 items-center gap-2 border-b border-border-subtle/70 px-4 py-1 text-ui-xs',
        degraded ? 'bg-warning-soft/30 text-warning' : 'bg-info-soft/20 text-fg-secondary',
      )}
    >
      <Badge tone={degraded ? 'warning' : 'info'}>{status.badge}</Badge>
      <span className="min-w-0 flex-1 truncate">{status.text}</span>
    </div>
  );
}
