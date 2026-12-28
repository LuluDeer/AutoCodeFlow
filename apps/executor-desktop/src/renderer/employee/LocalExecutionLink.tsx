/**
 * C14 员工会话产物 → 「查看本机日志」按钮（独立挂载件，只读）。
 *
 * 挂载建议（lead 负责）：`SessionPaneParts.tsx::SessionArtifactsSection` 每个产物行
 * 的按钮组里加一枚 `<LocalExecutionLink executionId={artifact.executionId} name={artifact.name} />`，
 * 与「预览 / 保存到本机 / 复制」并列。
 *
 * 行为：点一次 → 问主进程「这次执行在本机历史里吗」
 *  - 在   → 复用既有历史深链跳到**本机历史详情**（`requestTabSwitch('history',
 *           { historyExecutionId })`，封装在 ./local-execution-link 的 openLocalHistory）；
 *  - 不在 → 按钮旁如实写「该执行不在本机（可能由其它执行器运行）」，**不打开空白
 *           日志面板、不伪造任何日志行**；
 *  - 查询失败/缺桥/未配工作目录 → 错误文案，可再点重试（不把失败当成「不在本机」）。
 *
 * 纪律：不展示本机路径、不读日志正文、不 fetch 日志；请求中禁用（防重复），
 * 切换 executionId 即清掉上一次结果（避免串号，同 SessionArtifactsSection 口径）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { Button, cn } from '../ui';
import {
  canJump,
  lookupLocalExecution,
  openLocalHistory,
  resolveLookupView,
  type LocalExecutionOutcome,
} from './local-execution-link';

export interface LocalExecutionLinkProps {
  /** 产物所属执行 ID（`EmployeeArtifactView.executionId`）；缺省/非法时按钮禁用并说明原因。 */
  executionId: string | null | undefined;
  /** 产物名，仅用于 aria-label 让同名按钮可区分；不参与查询、不进事件载荷。 */
  name?: string;
  className?: string;
}

function noticeToneClass(tone: 'success' | 'neutral' | 'error'): string {
  if (tone === 'error') return 'text-danger';
  if (tone === 'success') return 'text-fg-secondary';
  return 'text-fg-subtle';
}

export function LocalExecutionLink({
  executionId,
  name,
  className,
}: LocalExecutionLinkProps): React.JSX.Element {
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<LocalExecutionOutcome | null>(null);
  // 同步闸：state 的 pending 在两次点击之间可能还没刷新，用 ref 兜重复点击。
  const inFlight = useRef(false);

  useEffect(() => {
    setOutcome(null);
    inFlight.current = false;
  }, [executionId]);

  const view = resolveLookupView({ executionId, pending, outcome });

  const onClick = async (): Promise<void> => {
    if (inFlight.current) return;
    if (!executionId || view.disabled) return;
    inFlight.current = true;
    setPending(true);
    setOutcome(null);
    try {
      const result = await lookupLocalExecution(executionId);
      setOutcome(result);
      // 只有「本机确实有这一行」才跳；ID 用主进程回的原样值（历史页按它定位）。
      if (canJump(result)) openLocalHistory(result.executionId);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={view.disabled}
        title={view.disabledReason ?? undefined}
        aria-label={name ? `${view.buttonLabel}：${name}` : view.buttonLabel}
        onClick={() => void onClick()}
        className="shrink-0"
      >
        <History className="h-3.5 w-3.5" aria-hidden="true" />
        {view.buttonLabel}
      </Button>
      {view.notice ? (
        <span
          role={view.notice.tone === 'error' ? 'alert' : undefined}
          aria-live="polite"
          className={cn('min-w-0 text-ui-xs', noticeToneClass(view.notice.tone))}
        >
          {view.notice.message}
        </span>
      ) : null}
    </div>
  );
}

export default LocalExecutionLink;
