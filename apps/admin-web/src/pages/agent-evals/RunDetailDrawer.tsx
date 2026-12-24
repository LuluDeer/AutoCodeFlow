/**
 * W7-4 评测运行详情抽屉（摘要 + 逐条结果提交）。
 *
 * 运行状态非 running 时所有结果表单只读；每条结果独立保存草稿，提交后
 * 以后端返回的最新详情刷新（通过率 / 状态可能因最后一条提交而变为 completed）。
 * 运行创建者或管理员可提交 / 取消，后端负责归属校验。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Radio,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import {
  cancelEvalRun,
  getEvalRun,
  submitEvalResult,
} from '../../api/agentEvals';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  formatPassRate,
  runStatusColor,
  runStatusLabel,
} from './labels';
import type {
  EvalCaseResult,
  EvalRunDetail,
  SubmitEvalResultPayload,
} from './types';

interface RunDetailDrawerProps {
  open: boolean;
  runId: string | null;
  onClose: () => void;
  onChanged?: () => void;
}

interface ResultCardProps {
  result: EvalCaseResult;
  index: number;
  disabled: boolean;
  submitting: boolean;
  onSubmit: (resultId: string, payload: SubmitEvalResultPayload) => void;
}

function ResultCard({
  result,
  index,
  disabled,
  submitting,
  onSubmit,
}: ResultCardProps) {
  const { t } = useTranslation();
  const [actualOutput, setActualOutput] = useState(result.actualOutput ?? '');
  const [passed, setPassed] = useState<boolean>(result.passed ?? true);
  const [score, setScore] = useState<number | null>(result.score);
  const [note, setNote] = useState(result.note ?? '');

  const statusTag =
    result.passed === null ? (
      <Tag>{t('agentEvals.result.statusPending')}</Tag>
    ) : result.passed ? (
      <Tag color="green">{t('agentEvals.result.statusPassed')}</Tag>
    ) : (
      <Tag color="red">{t('agentEvals.result.statusFailed')}</Tag>
    );

  const handleSubmit = () => {
    onSubmit(result.id, {
      actualOutput: actualOutput.trim() || null,
      passed,
      score,
      note: note.trim() || null,
    });
  };

  return (
    <Card
      size="small"
      title={
        <Space wrap size="small">
          <span>{t('agentEvals.result.caseLabel', { index: index + 1 })}</span>
          <Tag>{t('agentEvals.result.weight', { weight: result.weight })}</Tag>
          {statusTag}
        </Space>
      }
      extra={
        <Typography.Text type="secondary">
          {result.settledAt
            ? `${t('agentEvals.result.settledAt')}: ${formatDateTime(result.settledAt)}`
            : t('agentEvals.result.unsettled')}
        </Typography.Text>
      }
    >
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <div>
          <Typography.Text type="secondary">
            {t('agentEvals.result.input')}
          </Typography.Text>
          <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
            {result.inputSnapshot}
          </Typography.Paragraph>
        </div>

        {result.expectedSnapshot ? (
          <div>
            <Typography.Text type="secondary">
              {t('agentEvals.result.expected')}
            </Typography.Text>
            <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
              {result.expectedSnapshot}
            </Typography.Paragraph>
          </div>
        ) : null}

        {result.rubricSnapshot ? (
          <div>
            <Typography.Text type="secondary">
              {t('agentEvals.result.rubric')}
            </Typography.Text>
            <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
              {result.rubricSnapshot}
            </Typography.Paragraph>
          </div>
        ) : null}

        <div>
          <Typography.Text type="secondary">
            {t('agentEvals.result.actualOutput')}
          </Typography.Text>
          <Input.TextArea
            rows={3}
            value={actualOutput}
            onChange={(event) => setActualOutput(event.target.value)}
            disabled={disabled}
            placeholder={t('agentEvals.result.actualOutputPlaceholder')}
            aria-label={t('agentEvals.result.actualOutput')}
          />
        </div>

        <Space wrap size="middle" align="start">
          <div>
            <Typography.Text type="secondary">
              {t('agentEvals.result.passed')}
            </Typography.Text>
            <div>
              <Radio.Group
                value={passed}
                onChange={(event) => setPassed(event.target.value === true)}
                disabled={disabled}
                aria-label={t('agentEvals.result.passed')}
              >
                <Radio value={true}>{t('agentEvals.result.passedYes')}</Radio>
                <Radio value={false}>{t('agentEvals.result.passedNo')}</Radio>
              </Radio.Group>
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">
              {t('agentEvals.result.score')}
            </Typography.Text>
            <div>
              <InputNumber
                min={0}
                max={100}
                precision={0}
                value={score}
                onChange={(value) =>
                  setScore(typeof value === 'number' ? value : null)
                }
                disabled={disabled}
                placeholder={t('agentEvals.result.scorePlaceholder')}
                style={{ width: 140 }}
                aria-label={t('agentEvals.result.score')}
              />
            </div>
          </div>
        </Space>

        <div>
          <Typography.Text type="secondary">
            {t('agentEvals.result.note')}
          </Typography.Text>
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={500}
            disabled={disabled}
            placeholder={t('agentEvals.result.notePlaceholder')}
            aria-label={t('agentEvals.result.note')}
          />
        </div>

        <Space>
          <Button
            type="primary"
            loading={submitting}
            disabled={disabled}
            onClick={handleSubmit}
          >
            {t('agentEvals.result.submit')}
          </Button>
        </Space>
      </Space>
    </Card>
  );
}

export default function RunDetailDrawer({
  open,
  runId,
  onClose,
  onChanged,
}: RunDetailDrawerProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<EvalRunDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!runId) return;
      setLoading(true);
      setError(null);
      try {
        const data = await getEvalRun(runId, signal);
        if (!signal?.aborted) setDetail(data);
      } catch (err: unknown) {
        if (!signal?.aborted) setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [runId],
  );

  useEffect(() => {
    if (!open || !runId) return;
    setDetail(null);
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, runId, load]);

  const handleSubmit = useCallback(
    async (resultId: string, payload: SubmitEvalResultPayload) => {
      if (!runId) return;
      setSubmittingId(resultId);
      try {
        const updated = await submitEvalResult(runId, resultId, payload);
        setDetail(updated);
        message.success(t('agentEvals.result.submitSuccess'));
        onChanged?.();
      } catch (err: unknown) {
        showApiError(err, t('agentEvals.result.submitFailed'));
      } finally {
        setSubmittingId(null);
      }
    },
    [runId, onChanged, t],
  );

  const handleCancel = useCallback(async () => {
    if (!runId) return;
    setCancelling(true);
    try {
      await cancelEvalRun(runId);
      message.success(t('agentEvals.run.cancelSuccess'));
      await load();
      onChanged?.();
    } catch (err: unknown) {
      showApiError(err, t('agentEvals.run.cancelFailed'));
    } finally {
      setCancelling(false);
    }
  }, [runId, load, onChanged, t]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={760}
      destroyOnHidden
      title={t('agentEvals.run.detailTitle')}
      extra={
        detail?.status === 'running' ? (
          <Popconfirm
            title={t('agentEvals.run.cancelConfirm')}
            okText={t('agentEvals.run.cancel')}
            cancelText={t('agentEvals.closeLabel')}
            onConfirm={() => void handleCancel()}
          >
            <Button danger loading={cancelling}>
              {t('agentEvals.run.cancel')}
            </Button>
          </Popconfirm>
        ) : undefined
      }
    >
      {loading && !detail ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : error && !detail ? (
        <StateError
          error={error}
          title={t('agentEvals.run.loadFailed')}
          onRetry={() => void load()}
        />
      ) : detail ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap size="middle">
            <Tag color={runStatusColor(detail.status)}>
              {runStatusLabel(t, detail.status)}
            </Tag>
            <Typography.Text type="secondary">
              {`${t('agentEvals.run.mode')}: ${t('agentEvals.run.mode.manual')}`}
            </Typography.Text>
          </Space>

          <Descriptions size="small" column={2} bordered>
            <Descriptions.Item label={t('agentEvals.run.column.progress')}>
              {t('agentEvals.run.progressText', {
                settled: detail.settledCases,
                total: detail.totalCases,
              })}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentEvals.run.column.passRate')}>
              {formatPassRate(detail.passRate, t)}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentEvals.run.column.passed')}>
              {detail.passedCases}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentEvals.run.column.failed')}>
              {detail.failedCases}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentEvals.run.startedAt')}>
              {formatDateTime(detail.startedAt)}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentEvals.run.completedAt')}>
              {detail.completedAt
                ? formatDateTime(detail.completedAt)
                : t('agentEvals.result.unsettled')}
            </Descriptions.Item>
            {detail.note ? (
              <Descriptions.Item label={t('agentEvals.run.note')} span={2}>
                {detail.note}
              </Descriptions.Item>
            ) : null}
          </Descriptions>

          <Typography.Text type="secondary">
            {t('agentEvals.run.weightedHint')}
          </Typography.Text>

          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Typography.Text strong>
              {`${t('agentEvals.run.resultsSection')} · ${t('agentEvals.run.resultsCount', { total: detail.results.length })}`}
            </Typography.Text>
            {detail.results.length === 0 ? (
              <Empty description={t('agentEvals.run.resultsEmpty')} />
            ) : (
              detail.results.map((result, index) => (
                <ResultCard
                  key={`${result.id}:${result.updatedAt}`}
                  result={result}
                  index={index}
                  disabled={detail.status !== 'running'}
                  submitting={submittingId === result.id}
                  onSubmit={handleSubmit}
                />
              ))
            )}
          </Space>
        </Space>
      ) : (
        <Empty description={t('agentEvals.run.resultsEmpty')} />
      )}
    </Drawer>
  );
}
