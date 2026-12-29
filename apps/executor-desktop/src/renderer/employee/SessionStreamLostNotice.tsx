/**
 * R79（Wave 64）实时流中断/恢复提示条 —— 受控展示组件（不取数、不持有状态）。
 *
 * 摆放：紧跟 SessionStreamStatus（连接健康行）之后。两者语义不同：
 *   连接行 = 「正在重连/降级轮询」；本行 = 「服务端已宣告流失去上游」+ 原因。
 * `role="status"` + `aria-live="polite"`；`data-state` 暴露 interrupted/recovered。
 */
import React from 'react';
import { Badge, Button, cn } from '../ui';
import {
  EMPLOYEE_STREAM_LOST_TESTID,
  type StreamLostNotice,
} from './employee-stream-lost-view';
import { tStreamLost } from './employee-stream-lost-texts';

export interface SessionStreamLostNoticeProps {
  notice: StreamLostNotice | null;
  /** 中断且不可自动恢复时给用户一条出路（服务端非终态）。 */
  onRetry?: () => void;
}

export function SessionStreamLostNotice({
  notice,
  onRetry,
}: SessionStreamLostNoticeProps): React.JSX.Element | null {
  if (!notice) return null;
  const interrupted = notice.kind === 'interrupted';
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={tStreamLost('employee.stream.lost.ariaLabel')}
      data-testid={EMPLOYEE_STREAM_LOST_TESTID}
      data-state={notice.kind}
      className={cn(
        'flex shrink-0 items-center gap-2 border-b border-border-subtle/70 px-4 py-1 text-ui-xs',
        interrupted ? 'bg-warning-soft/30 text-warning' : 'bg-info-soft/20 text-fg-secondary',
      )}
    >
      <Badge tone={notice.tone}>{notice.badge}</Badge>
      <span className="min-w-0 flex-1 truncate">{notice.text}</span>
      {interrupted && onRetry ? (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          {tStreamLost('employee.stream.lost.retry')}
        </Button>
      ) : null}
    </div>
  );
}