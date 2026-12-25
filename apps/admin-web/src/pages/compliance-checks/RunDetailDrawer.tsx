/**
 * W7-9 巡检运行详情抽屉：进度聚合、逐项填写（通过 / 不通过 + note / evidence）、
 * 提交与手动完成；W9-8 追加「证据链」入口打开 EvidenceDrawer。
 *
 * 归属与终态由后端强制（非发起人 / 非 ADMIN 403；已完成运行 409）；前端只按
 * `run.status` 决定控件是否可交互，不另做归属判断。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Input,
  Progress,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import {
  completeComplianceCheckRun,
  getComplianceCheckRun,
  patchComplianceCheckResult,
} from '../../api/complianceChecks';
import {
  resultStatusColor,
  resultStatusLabel,
  runStatusLabel,
  RUN_STATUS_COLORS,
  SEVERITY_COLORS,
  severityLabel,
} from './labels';
import EvidenceDrawer from './EvidenceDrawer';
import RequestWaiverModal from './RequestWaiverModal';
import type {
  ComplianceCheckResult,
  ComplianceCheckRunDetail,
  ComplianceCheckSeverity,
} from './types';

const { Text } = Typography;

interface RunDetailDrawerProps {
  runId: string | null;
  onClose: () => void;
  onChanged: () => void;
}

interface ResultDraft {
  passed: boolean | null;
  note: string;
  evidence: string;
}

type LoadState = 'loading' | 'ready' | 'error';

function buildDrafts(run: ComplianceCheckRunDetail): Record<string, ResultDraft> {
  const out: Record<string, ResultDraft> = {};
  for (const row of run.results) {
    out[row.id] = {
      passed: row.passed,
      note: row.note ?? '',
      evidence: row.evidence ?? '',
    };
  }
  return out;
}

export default function RunDetailDrawer({ runId, onClose, onChanged }: RunDetailDrawerProps) {
  const { t } = useTranslation();
  const [run, setRun] = useState<ComplianceCheckRunDetail | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ResultDraft>>({});
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [waiverResultId, setWaiverResultId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!runId) return;
      setState('loading');
      setError(null);
      try {
        const detail = await getComplianceCheckRun(runId, signal);
        if (signal?.aborted) return;
        setRun(detail);
        setDrafts(buildDrafts(detail));
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [runId],
  );

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [runId, load]);

  const updateDraft = (resultId: string, patch: Partial<ResultDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [resultId]: {
        passed: prev[resultId]?.passed ?? null,
        note: prev[resultId]?.note ?? '',
        evidence: prev[resultId]?.evidence ?? '',
        ...patch,
      },
    }));
  };

  const applySubmitted = (next: ComplianceCheckRunDetail, resultId: string) => {
    setRun(next);
    setDrafts((prev) => {
      const merged: Record<string, ResultDraft> = { ...prev };
      for (const row of next.results) {
        if (row.id === resultId || !merged[row.id]) {
          merged[row.id] = {
            passed: row.passed,
            note: row.note ?? '',
            evidence: row.evidence ?? '',
          };
        }
      }
      return merged;
    });
  };

  const submitResult = async (result: ComplianceCheckResult) => {
    if (!run) return;
    const draft = drafts[result.id];
    if (!draft || draft.passed === null) return;
    setSubmittingId(result.id);
    try {
      const next = await patchComplianceCheckResult(run.id, result.id, {
        passed: draft.passed,
        note: draft.note.trim() || null,
        evidence: draft.evidence.trim() || null,
      });
      applySubmitted(next, result.id);
      message.success(t('complianceChecks.runs.resultSaved'));
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmittingId(null);
    }
  };

  const completeRun = async () => {
    if (!run) return;
    setCompleting(true);
    try {
      const next = await completeComplianceCheckRun(run.id);
      setRun(next);
      setDrafts(buildDrafts(next));
      message.success(t('complianceChecks.runs.completeSuccess'));
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setCompleting(false);
    }
  };

  const results = run?.results ?? [];
  const pending = results.filter((row) => row.passed === null).length;
  const filled = results.length - pending;
  const percent = results.length > 0 ? Math.round((filled / results.length) * 100) : 0;
  const passRate =
    results.length > 0 && run
      ? Math.round((run.passedItems / results.length) * 10000) / 100
      : 0;
  const editable = run?.status === 'in_progress';

  return (
    <Space orientation="vertical" size={0} style={{ width: '100%' }}>
      <Drawer
        open={runId !== null}
        onClose={onClose}
        title={run ? run.templateName : t('complianceChecks.runs.detailTitle')}
        size={720}
        destroyOnHidden
        extra={
          run ? (
            <Space orientation="horizontal" size="small">
              <Button size="small" onClick={() => setEvidenceOpen(true)}>
                {t('complianceChecks.action.evidence')}
              </Button>
              <Tag color={RUN_STATUS_COLORS[run.status]}>{runStatusLabel(t, run.status)}</Tag>
            </Space>
          ) : null
        }
      >
      {state === 'error' ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : state === 'loading' || !run ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
          <Spin />
        </div>
      ) : (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Text type="secondary">
              {t('complianceChecks.runs.startedAt')}: {formatDateTime(run.startedAt)}
            </Text>
            <Text type="secondary">
              {t('complianceChecks.runs.startedBy')}: #{run.startedByUserId}
            </Text>
            <Text type="secondary">
              {t('complianceChecks.runs.completedAt')}:{' '}
              {run.completedAt ? formatDateTime(run.completedAt) : t('complianceChecks.value.unset')}
            </Text>
          </Space>

          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Progress percent={percent} />
            <Space orientation="horizontal" size="middle" wrap>
              <Text type="secondary">
                {t('complianceChecks.runs.progressSummary', {
                  passed: run.passedItems,
                  failed: run.failedItems,
                  pending,
                  total: results.length,
                })}
              </Text>
              <Text type="secondary">
                {t('complianceChecks.runs.passRate', { rate: passRate.toFixed(2) })}
              </Text>
            </Space>
          </Space>

          {!editable ? (
            <Alert type="info" showIcon title={t('complianceChecks.runs.completedHint')} />
          ) : null}

          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {results.map((result) => {
              const draft = drafts[result.id] ?? {
                passed: result.passed,
                note: result.note ?? '',
                evidence: result.evidence ?? '',
              };
              const busy = submittingId !== null;
              return (
                <Card
                  key={result.id}
                  size="small"
                  title={
                    <Space orientation="horizontal" size="small" wrap>
                      <Text strong>{result.title}</Text>
                      <Tag>{result.itemKey}</Tag>
                      <Tag color={SEVERITY_COLORS[result.severity as ComplianceCheckSeverity]}>
                        {severityLabel(t, result.severity)}
                      </Tag>
                    </Space>
                  }
                  extra={
                    <Tag color={resultStatusColor(result.passed)}>
                      {resultStatusLabel(t, result.passed)}
                    </Tag>
                  }
                >
                  <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                    {result.description ? (
                      <Text type="secondary">{result.description}</Text>
                    ) : null}
                    <Space orientation="horizontal" size="small" wrap>
                      <Button
                        type={draft.passed === true ? 'primary' : 'default'}
                        disabled={!editable || busy}
                        onClick={() => updateDraft(result.id, { passed: true })}
                      >
                        {t('complianceChecks.runs.pass')}
                      </Button>
                      <Button
                        danger
                        type={draft.passed === false ? 'primary' : 'default'}
                        disabled={!editable || busy}
                        onClick={() => updateDraft(result.id, { passed: false })}
                      >
                        {t('complianceChecks.runs.fail')}
                      </Button>
                    </Space>
                    <Input
                      value={draft.note}
                      disabled={!editable || busy}
                      onChange={(e) => updateDraft(result.id, { note: e.target.value })}
                      placeholder={t('complianceChecks.runs.notePlaceholder')}
                      aria-label={t('complianceChecks.runs.note')}
                      maxLength={2000}
                    />
                    <Input
                      value={draft.evidence}
                      disabled={!editable || busy}
                      onChange={(e) => updateDraft(result.id, { evidence: e.target.value })}
                      placeholder={t('complianceChecks.runs.evidencePlaceholder')}
                      aria-label={t('complianceChecks.runs.evidence')}
                      maxLength={1000}
                    />
                    {editable ? (
                      <Button
                        type="primary"
                        size="small"
                        loading={submittingId === result.id}
                        disabled={draft.passed === null || busy}
                        onClick={() => void submitResult(result)}
                      >
                        {t('complianceChecks.runs.resultSubmit')}
                      </Button>
                    ) : null}
                    {result.checkedAt ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {t('complianceChecks.runs.checkedBy')}:{' '}
                        {result.checkedByUserId ?? t('complianceChecks.value.unset')} ·{' '}
                        {formatDateTime(result.checkedAt)}
                      </Text>
                    ) : null}
                    {result.passed === false ? (
                      <Button
                        size="small"
                        data-testid={`waiver-request-${result.id}`}
                        onClick={() => setWaiverResultId(result.id)}
                      >
                        {t('complianceChecks.waiver.request')}
                      </Button>
                    ) : null}
                  </Space>
                </Card>
              );
            })}
          </Space>

          {editable ? (
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              <Button
                type="primary"
                loading={completing}
                disabled={pending > 0 || submittingId !== null}
                onClick={() => void completeRun()}
              >
                {t('complianceChecks.runs.complete')}
              </Button>
              {pending > 0 ? (
                <Text type="secondary">{t('complianceChecks.runs.completeBlockedHint')}</Text>
              ) : null}
            </Space>
          ) : null}
        </Space>
      )}
      </Drawer>
      <EvidenceDrawer
        runId={evidenceOpen ? runId : null}
        onClose={() => setEvidenceOpen(false)}
      />
      <RequestWaiverModal
        open={waiverResultId !== null}
        resultId={waiverResultId}
        onClose={() => setWaiverResultId(null)}
        onCreated={() => {
          setWaiverResultId(null);
          onChanged();
        }}
      />
    </Space>
  );
}
