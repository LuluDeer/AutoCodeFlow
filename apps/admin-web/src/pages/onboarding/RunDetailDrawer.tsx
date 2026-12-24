/**
 * W6-3 入职清单详情抽屉：进度条、清单项勾选与备注、完成 / 取消。
 *
 * 归属与终态由后端强制（非员工 / 非主管 / 非 ADMIN 403；终态实例 409），
 * 前端只按 `run.status` 决定控件是否可交互，不另做归属判断。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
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
  cancelOnboardingRun,
  completeOnboardingRun,
  getOnboardingRun,
  getOnboardingRunProgress,
  patchOnboardingRunItem,
} from '../../api/onboarding';
import { RUN_STATUS_COLORS, RUN_STATUS_LABEL_KEYS } from './labels';
import type { OnboardingRunProgress, OnboardingRunView } from './types';

const { Text } = Typography;

interface RunDetailDrawerProps {
  runId: string | null;
  onClose: () => void;
  onChanged: () => void;
}

type LoadState = 'loading' | 'ready' | 'error';

export default function RunDetailDrawer({ runId, onClose, onChanged }: RunDetailDrawerProps) {
  const { t } = useTranslation();
  const [run, setRun] = useState<OnboardingRunView | null>(null);
  const [progress, setProgress] = useState<OnboardingRunProgress | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [completeLoading, setCompleteLoading] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!runId) return;
      setState('loading');
      setError(null);
      try {
        const [detail, prog] = await Promise.all([
          getOnboardingRun(runId, signal),
          getOnboardingRunProgress(runId, signal),
        ]);
        if (signal?.aborted) return;
        setRun(detail);
        setProgress(prog);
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

  const editable = run?.status === 'active';

  const toggleItem = async (key: string, done: boolean) => {
    if (!run) return;
    setSavingKey(key);
    try {
      const next = await patchOnboardingRunItem(run.id, key, { done });
      setRun(next);
      const prog = await getOnboardingRunProgress(run.id);
      setProgress(prog);
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingKey(null);
    }
  };

  const saveNote = async (key: string, note: string) => {
    if (!run) return;
    setSavingKey(key);
    try {
      const next = await patchOnboardingRunItem(run.id, key, { note: note.trim() || null });
      setRun(next);
      message.success(t('onboarding.runs.noteSaved'));
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingKey(null);
    }
  };

  const transition = async (action: 'complete' | 'cancel') => {
    if (!run) return;
    setCompleteLoading(true);
    try {
      const next =
        action === 'complete'
          ? await completeOnboardingRun(run.id)
          : await cancelOnboardingRun(run.id);
      setRun(next);
      const prog = await getOnboardingRunProgress(run.id);
      setProgress(prog);
      message.success(
        action === 'complete'
          ? t('onboarding.runs.completed')
          : t('onboarding.runs.cancelled'),
      );
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setCompleteLoading(false);
    }
  };

  const title = run ? t('onboarding.runs.detailTitle') : t('onboarding.runs.detailTitle');
  const overdueKeys = new Set(
    run && run.status === 'active'
      ? run.items
          .filter((item) => {
            if (item.done || !item.dueAt) return false;
            const at = new Date(item.dueAt).getTime();
            return !Number.isNaN(at) && at < Date.now();
          })
          .map((item) => item.key)
      : [],
  );

  return (
    <Drawer
      open={runId !== null}
      onClose={onClose}
      title={title}
      size={640}
      destroyOnHidden
      extra={
        run ? (
          <Tag color={RUN_STATUS_COLORS[run.status]}>{t(RUN_STATUS_LABEL_KEYS[run.status])}</Tag>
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
              {t('onboarding.runs.startedAt')}: {formatDateTime(run.startedAt)}
            </Text>
            <Text type="secondary">
              {t('onboarding.runs.dueAt')}: {run.dueAt ? formatDateTime(run.dueAt) : t('onboarding.value.unset')}
            </Text>
            <Text type="secondary">
              {t('onboarding.runs.employeeUserId')}: {run.employeeUserId} · {t('onboarding.runs.managerUserId')}:{' '}
              {run.managerUserId || t('onboarding.value.unset')}
            </Text>
          </Space>

          {progress ? (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Progress percent={progress.percent} status={progress.overdue > 0 && run.status === 'active' ? 'exception' : undefined} />
              <Space orientation="horizontal" size="middle" wrap>
                <Text type="secondary">
                  {t('onboarding.runs.progressSummary', {
                    done: progress.done,
                    total: progress.total,
                  })}
                </Text>
                {progress.overdue > 0 ? (
                  <Tag color="error">
                    {t('onboarding.runs.overdueCount', { count: progress.overdue })}
                  </Tag>
                ) : null}
              </Space>
            </Space>
          ) : null}

          {!editable ? (
            <Alert
              type="info"
              showIcon
              title={t('onboarding.runs.readonlyHint')}
            />
          ) : null}

          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {run.items.map((item) => (
              <Space key={item.key} orientation="vertical" size={4} style={{ width: '100%' }}>
                <Space orientation="horizontal" size="small" wrap>
                  <Checkbox
                    checked={item.done}
                    disabled={!editable || savingKey === item.key}
                    onChange={(e) => void toggleItem(item.key, e.target.checked)}
                  >
                    <Text delete={item.done}>{item.title}</Text>
                  </Checkbox>
                  <Tag>{item.key}</Tag>
                  {item.ownerRole ? <Tag color="blue">{item.ownerRole}</Tag> : null}
                  {overdueKeys.has(item.key) ? (
                    <Tag color="error">{t('onboarding.runs.overdue')}</Tag>
                  ) : null}
                  {item.dueAt ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDateTime(item.dueAt)}
                    </Text>
                  ) : null}
                </Space>
                {item.description ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {item.description}
                  </Text>
                ) : null}
                <Input
                  defaultValue={item.note ?? ''}
                  disabled={!editable || savingKey === item.key}
                  placeholder={t('onboarding.runs.notePlaceholder')}
                  aria-label={t('onboarding.runs.note')}
                  maxLength={500}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next === (item.note ?? '')) return;
                    void saveNote(item.key, next);
                  }}
                />
              </Space>
            ))}
          </Space>

          {editable ? (
            <Space orientation="horizontal" size="middle">
              <Button
                type="primary"
                loading={completeLoading}
                onClick={() => void transition('complete')}
              >
                {t('onboarding.action.complete')}
              </Button>
              <Button danger loading={completeLoading} onClick={() => void transition('cancel')}>
                {t('onboarding.action.cancelRun')}
              </Button>
            </Space>
          ) : null}
        </Space>
      )}
    </Drawer>
  );
}
