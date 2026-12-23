/**
 * R34 · 批量撤销结果汇总（持久 Alert）。
 *
 * 成功数 / 失败数始终同时展示；有失败时逐条列出 toolName、approvalKey 与
 * 失败原因（getErrMsg 归一后的文案），并提供「重试失败项」入口（只重试失败 key）。
 */
import { Alert, Button } from 'antd';
import { useTranslation } from 'react-i18next';
import type { GrantBatchResult } from './grantBatch';

export interface GrantBatchResultAlertProps {
  result: GrantBatchResult;
  busy: boolean;
  onRetryFailed: () => void;
  onDismiss: () => void;
}

export default function GrantBatchResultAlert({
  result,
  busy,
  onRetryFailed,
  onDismiss,
}: GrantBatchResultAlertProps) {
  const { t } = useTranslation();
  const failed = result.failed.length;

  return (
    <Alert
      data-testid="grant-batch-result"
      data-success={result.succeeded}
      data-failed={failed}
      type={failed > 0 ? 'warning' : 'success'}
      showIcon
      closable
      onClose={onDismiss}
      style={{ marginBottom: 12 }}
      title={t('agents.grantBatch.resultTitle')}
      description={(
        <div>
          <div data-testid="grant-batch-result-counts">
            {t('agents.grantBatch.resultCounts', { success: result.succeeded, failed })}
          </div>
          {failed > 0 && (
            <>
              <ul style={{ margin: '6px 0', paddingInlineStart: 18 }}>
                {result.failed.map((item) => (
                  <li
                    key={item.approvalKey}
                    data-testid={`grant-batch-failure-${item.approvalKey}`}
                  >
                    {t('agents.grantBatch.failureLine', {
                      tool: item.toolName,
                      key: item.approvalKey,
                      reason: item.message,
                    })}
                  </li>
                ))}
              </ul>
              <Button
                size="small"
                danger
                data-testid="grant-batch-retry-failed"
                loading={busy}
                disabled={busy}
                onClick={onRetryFailed}
              >
                {t('agents.grantBatch.retryFailed')}
              </Button>
            </>
          )}
        </div>
      )}
    />
  );
}
