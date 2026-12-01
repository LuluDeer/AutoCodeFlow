/**
 * 执行详情页首的**失败诊断卡** —— 从 `ExecutionDetailPage` 外提。
 *
 * 为什么单独成文件：`ExecutionDetailPage` 在 `scripts/source-size-baseline.json`
 * 里是**逐文件棘轮**（ceiling.nonCommentLines 677，只减不增），本轮实测 701
 * 已越线。本卡是页内唯一一块**自带状态、且与查询/路由/日志流零耦合**的自包含
 * 展示块（`copyFeedback` 是它唯一的本地状态；复制文本用的也是纯函数
 * `buildFailureDiagnosisText`）。
 *
 * 纯搬移：`data-testid`（failure-diagnosis-card / diagfail-*）、i18n key、
 * 图标、`Tag` 颜色推导（`failureReasonColor`）、旧浏览器 `execCommand` 兜底
 * 路径、toast 文案全部逐字保留；页面侧只把同一批 props 传进来。
 */
import { Button, Card, Space, Tag, Typography } from 'antd';
import {
  AppstoreOutlined,
  CopyOutlined,
  ExperimentOutlined,
  FieldTimeOutlined,
  LinkOutlined,
  RedoOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import {
  buildFailureDiagnosisText,
  failureReasonColor,
} from '../../utils/failure-reason-label';

const { Text } = Typography;

export interface FailureDiagnosisCardProps {
  taskId: string;
  execId: string;
  statusLabel: string;
  errorCode: string;
  categoryLabel: string;
  reasonText: string;
  actionText: string;
  timeText: string;
  aiAnalysis: string | null | undefined;
  canAnalyze: boolean;
  analyzing: boolean;
  canRetrigger: boolean;
  retriggering: boolean;
  onAnalyze: () => void;
  onViewLogs: () => void;
  onViewTimeline: () => void;
  onOpenTask: () => void;
  onRetrigger: () => void;
}

/** 页首诊断卡：把分类、原因、下一步、AI 根因与复制入口放在同一视野。 */
export default function FailureDiagnosisCard({
  taskId,
  execId,
  statusLabel,
  errorCode,
  categoryLabel,
  reasonText,
  actionText,
  timeText,
  aiAnalysis,
  canAnalyze,
  analyzing,
  canRetrigger,
  retriggering,
  onAnalyze,
  onViewLogs,
  onViewTimeline,
  onOpenTask,
  onRetrigger,
}: FailureDiagnosisCardProps) {
  const { t } = useTranslation();
  const [copyFeedback, setCopyFeedback] = useState<'ok' | 'error' | null>(null);

  function legacyCopy(text: string): void {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    if (!ok) throw new Error('clipboard execCommand returned false');
  }

  async function copyDiagnosis(): Promise<void> {
    const text = buildFailureDiagnosisText({
      errorCode,
      categoryLabel,
      reasonText,
      actionText,
      taskId,
      execId,
      timeText,
      aiAnalysis,
    }, t);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        legacyCopy(text);
      }
      setCopyFeedback('ok');
      message.success(t('diagfail.copied'));
    } catch {
      setCopyFeedback('error');
      message.error(t('diagfail.copyFailed'));
    }
  }

  return (
    <Card
      data-testid="failure-diagnosis-card"
      style={{ marginBottom: 16 }}
      title={
        <Space size={8} wrap>
          <ExperimentOutlined />
          <span>{t('diagfail.title')}</span>
          <Tag color={failureReasonColor(errorCode)} data-testid="diagfail-category-tag">
            {categoryLabel || statusLabel}
          </Tag>
        </Space>
      }
      extra={
        <Space size={8} wrap>
          <Button
            size="small"
            icon={<CopyOutlined />}
            data-testid="diagfail-copy"
            onClick={() => void copyDiagnosis()}
          >
            {t('diagfail.copy')}
          </Button>
          {copyFeedback && (
            <Text
              data-testid="diagfail-copy-feedback"
              type={copyFeedback === 'ok' ? 'success' : 'danger'}
            >
              {copyFeedback === 'ok' ? t('diagfail.copied') : t('diagfail.copyFailed')}
            </Text>
          )}
        </Space>
      }
    >
      <div style={{ marginBottom: 8 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('diagfail.subtitle')}</Text>
      </div>
      <div style={{ marginBottom: 8 }}>
        <Text strong>{t('diagfail.reasonLabel.colon')}</Text>
        <Text data-testid="diagfail-reason-text">{reasonText}</Text>
      </div>
      <div style={{ marginBottom: 8 }}>
        <Text strong>{t('diagfail.actionLabel.colon')}</Text>
        <Text data-testid="diagfail-action-text">{actionText}</Text>
      </div>
      <Space size={8} wrap style={{ marginBottom: 8 }}>
        <Text type="secondary">{t('diagfail.errorCodeLabel')}:</Text>
        <Text code data-testid="diagfail-error-code">{errorCode}</Text>
        <Text type="secondary">{t('diagfail.taskIdLabel')}:</Text>
        <Text code>{taskId}</Text>
        <Text type="secondary">{t('diagfail.executionIdLabel')}:</Text>
        <Text code>{execId}</Text>
        <Text type="secondary">{t('diagfail.timeLabel')}:</Text>
        <Text>{timeText}</Text>
      </Space>
      <Space size={4} wrap>
        <Button type="link" size="small" icon={<LinkOutlined />} onClick={onViewLogs}>
          {t('diagfail.viewLogs')}
        </Button>
        <Button type="link" size="small" icon={<FieldTimeOutlined />} onClick={onViewTimeline}>
          {t('diagfail.viewTimeline')}
        </Button>
        <Button type="link" size="small" icon={<AppstoreOutlined />} onClick={onOpenTask}>
          {t('diagfail.openTask')}
        </Button>
        {canRetrigger && (
          <Button type="link" size="small" icon={<RedoOutlined />} loading={retriggering} onClick={onRetrigger}>
            {t('diagfail.retrigger')}
          </Button>
        )}
      </Space>
      <div data-testid="diagfail-ai-section" style={{ marginTop: 8 }}>
        {aiAnalysis ? (
          <>
            <Text strong>{t('diagfail.aiTitle.colon')}</Text>
            <Text
              data-testid="diagfail-ai-text"
              style={{ display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 4, maxHeight: 160, overflow: 'auto' }}
            >
              {aiAnalysis}
            </Text>
            <Button type="link" size="small" icon={<FieldTimeOutlined />} onClick={onViewTimeline} style={{ paddingInline: 0 }}>
              {t('diagfail.aiView')}
            </Button>
          </>
        ) : (
          <Space size={8} wrap>
            <Text strong>{t('diagfail.aiTitle.colon')}</Text>
            <Text type="secondary">{t('diagfail.aiEmpty')} {t('diagfail.aiHint')}</Text>
            {canAnalyze && (
              <Button size="small" icon={<RobotOutlined />} loading={analyzing} onClick={onAnalyze}>
                {t('diagfail.aiGenerate')}
              </Button>
            )}
          </Space>
        )}
      </div>
    </Card>
  );
}
