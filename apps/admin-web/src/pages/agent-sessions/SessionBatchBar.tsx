/**
 * R34 / C2：Agent 会话批量操作条 + 结果 Alert + 确认框正文。
 *
 * 纯展示（不取数、不调 API）：状态与执行在 useSessionBatch，纯逻辑在
 * sessionBatch.ts。桌面表格与移动卡片共用这一条（页面放在两形态之前）。
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Typography } from 'antd';
import type { AgentBudget } from '../../api/agent';
import { budgetValues } from './sessionLabels';
import type { TFunction } from 'i18next';
import type { SessionBatchController } from './useSessionBatch';
import type { BatchAction } from './sessionBatch';
import '../../styles/ux-density-undo.css';

const { Text } = Typography;

export interface SessionBatchSkippedView {
  label: string;
  reason: string;
}

export interface SessionBatchConfirmBodyProps {
  action: BatchAction;
  eligibleCount: number;
  skipped: SessionBatchSkippedView[];
  t: TFunction;
}

/** 批量动作确认框正文：明确数量、跳过数量与逐项原因、无回滚与部分失败口径。 */
export function SessionBatchConfirmBody({
  action,
  eligibleCount,
  skipped,
  t,
}: SessionBatchConfirmBodyProps) {
  return (
    <div data-testid="session-batch-confirm" style={{ overflowWrap: 'anywhere' }}>
      <p style={{ marginBottom: 8 }}>{t('agents.batch.confirmProcess', { count: eligibleCount })}</p>
      <p style={{ marginBottom: 8 }}>
        {action === 'cancel'
          ? t('agents.batch.confirmCancelNote')
          : t('agents.batch.confirmResumeNote')}
      </p>
      {skipped.length > 0 && (
        <>
          <p style={{ marginBottom: 4 }}>{t('agents.batch.confirmSkip', { count: skipped.length })}</p>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {skipped.map((item, index) => (
              <li key={index}>{t('agents.batch.failureItem', { label: item.label, reason: item.reason })}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function SessionBatchResultAlert({ batch }: { batch: SessionBatchController }) {
  const { t, result } = batch;
  if (!result) return null;
  const failed = result.failures.length;
  const actionLabel = result.action === 'cancel'
    ? t('agents.batch.action.cancel')
    : t('agents.batch.action.resume');
  return (
    <div data-testid="session-batch-result" style={{ marginTop: 8 }}>
      <Alert
        type={failed > 0 ? 'warning' : 'success'}
        showIcon
        title={
          <span data-testid="session-batch-result-summary">
            {t('agents.batch.resultTitle', {
              action: actionLabel,
              success: result.successCount,
              failed,
            })}
            {result.skippedCount > 0
              ? ` ${t('agents.batch.resultSkipped', { count: result.skippedCount })}`
              : ''}
          </span>
        }
        description={
          failed > 0 ? (
            <>
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {result.failures.map((failure) => (
                  <li key={failure.id} data-testid={`session-batch-failure-${failure.id}`}>
                    {t('agents.batch.failureItem', { label: failure.label, reason: failure.reason })}
                  </li>
                ))}
              </ul>
              <Button
                size="small"
                data-testid="session-batch-retry-failed"
                disabled={batch.busy}
                loading={batch.busy && batch.busyAction === result.action}
                onClick={batch.retryFailed}
              >
                {t('agents.batch.retryFailed', { count: failed })}
              </Button>
            </>
          ) : undefined
        }
        action={
          <Button size="small" type="link" data-testid="session-batch-dismiss" onClick={batch.dismissResult}>
            {t('agents.batch.dismiss')}
          </Button>
        }
      />
    </div>
  );
}

/** 批量操作条：已选 N 项 / 全选本页 / 反选 / 清除选择 / 可取消 X · 可恢复 Y / 批量取消 / 批量恢复。 */
export default function SessionBatchBar({ batch, budget }: { batch: SessionBatchController; budget?: AgentBudget | null }) {
  const { t } = batch;
  const hasSelection = batch.selectedCount > 0;
  const prevCountRef = useRef(batch.selectedCount);
  const [pulseSeq, setPulseSeq] = useState(0);

  useEffect(() => {
    if (prevCountRef.current !== batch.selectedCount) {
      prevCountRef.current = batch.selectedCount;
      if (batch.selectedCount > 0) {
        setPulseSeq((n) => n + 1);
      }
    }
  }, [batch.selectedCount]);

  const countBumpClass =
    pulseSeq === 0
      ? 'acf-batch-count'
      : pulseSeq % 2 === 1
        ? 'acf-batch-count acf-batch-count--bump-a'
        : 'acf-batch-count acf-batch-count--bump-b';

  return (
    <section
      data-testid="session-batch-bar"
      data-has-selection={hasSelection ? 'true' : 'false'}
      aria-label={t('agents.batch.barLabel')}
      className={hasSelection ? 'acf-session-batch-bar acf-session-batch-bar--active' : 'acf-session-batch-bar'}
    >
      <div className="as-batch-row">
        {!hasSelection && budget && <details className="as-budget">
          <summary>{t('agents.budgetHeading')}</summary>
          <div>{t('agents.budgetLabel', budgetValues(budget))}</div>
        </details>}
        <Text
          strong
          aria-live="polite"
          data-testid="session-batch-count"
          data-count-pulse={pulseSeq}
          className={countBumpClass}
        >
          {t('agents.batch.selected', { count: batch.selectedCount })}
        </Text>
        <Button size="small" type={hasSelection ? 'default' : 'link'} data-testid="session-batch-select-all" disabled={batch.busy} onClick={batch.selectAll}>
          {t('agents.batch.selectAll')}
        </Button>
        {hasSelection && <Button size="small" data-testid="session-batch-invert" disabled={batch.busy} onClick={batch.invert}>
          {t('agents.batch.invert')}
        </Button>}
        {hasSelection && <Button
          size="small"
          data-testid="session-batch-clear"
          disabled={batch.busy || batch.selectedCount === 0}
          onClick={batch.clearSelection}
        >
          {t('agents.batch.clear')}
        </Button>}
        {/* 未选择任何行时只给选择入口：动作按钮与口径文案待有选择后再出现（避免无意义可点） */}
        {hasSelection && (
          <span className="acf-session-batch-actions" data-testid="session-batch-actions">
            <Text type="secondary" data-testid="session-batch-eligibility">
              {t('agents.batch.eligibility', { cancel: batch.cancelCount, resume: batch.resumeCount })}
            </Text>
            <Button
              danger
              size="small"
              data-testid="session-batch-cancel"
              disabled={batch.busy || batch.cancelCount === 0}
              loading={batch.busy && batch.busyAction === 'cancel'}
              onClick={() => batch.requestRun('cancel')}
            >
              {t('agents.batch.cancel')}
            </Button>
            <Button
              size="small"
              data-testid="session-batch-resume"
              disabled={batch.busy || batch.resumeCount === 0}
              loading={batch.busy && batch.busyAction === 'resume'}
              onClick={() => batch.requestRun('resume')}
            >
              {t('agents.batch.resume')}
            </Button>
          </span>
        )}
      </div>
      {batch.progress && (
        <div
          data-testid="session-batch-progress"
          data-operation-id={batch.progress.operationId}
          data-started={batch.progress.started ? 'true' : 'false'}
          data-closed={batch.progress.closed ? 'true' : 'false'}
          data-accepted={batch.progressPreStart?.acceptedCount ?? batch.progress.accepted.length}
          data-skipped={batch.progressPreStart?.skippedCount ?? batch.progress.skipped.length}
        >
          {Object.values(batch.progress.entries).map((entry) => (
            <span
              key={entry.sessionId}
              data-session-id={entry.sessionId}
              data-phase={entry.phase}
            />
          ))}
        </div>
      )}
      <SessionBatchResultAlert batch={batch} />
    </section>
  );
}
