/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W16-1 数据保留与法律保留面板（仅 ADMIN）。
 *
 * 三块：保留策略表（编辑天数 / 启停）、法律保留列表 + 新建/解除表单、
 * 立即扫描（支持 dry-run 并展示各数据类删除与保全跳过计数）。
 * 所有文案走 i18n（unit `dataRetention`）。
 */
import { useCallback, useEffect, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  createLegalHold,
  listLegalHolds,
  listRetentionPolicies,
  releaseLegalHold,
  runRetentionSweep,
  upsertRetentionPolicy,
} from '../../api/dataRetention';
import type {
  LegalHold,
  LegalHoldSubjectType,
  RetentionPolicy,
  RetentionSweepResult,
} from './types';

const SUBJECT_TYPES: LegalHoldSubjectType[] = [
  'data_class',
  'user',
  'task',
  'employee',
];

interface PolicyDraft {
  retentionDays: number;
  enabled: boolean;
  maxBytes: string | null;
}

interface HoldFormValues {
  subjectType: LegalHoldSubjectType;
  subjectId: string;
  reason: string;
}

export default function DataRetentionPanel() {
  const { t } = useTranslation();
  const [holdForm] = Form.useForm<HoldFormValues>();

  const [policies, setPolicies] = useState<RetentionPolicy[]>([]);
  const [holds, setHolds] = useState<LegalHold[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [creatingHold, setCreatingHold] = useState(false);
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const [dryRun, setDryRun] = useState(true);
  const [sweeping, setSweeping] = useState(false);
  const [sweepResult, setSweepResult] = useState<RetentionSweepResult | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [policyRows, holdRows] = await Promise.all([
        listRetentionPolicies(signal),
        listLegalHolds(signal),
      ]);
      if (signal?.aborted) return;
      setPolicies(policyRows);
      setHolds(holdRows);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const startEdit = (record: RetentionPolicy) => {
    setEditing(record.dataClass);
    setDraft({
      retentionDays: record.retentionDays,
      enabled: record.enabled,
      maxBytes: record.maxBytes,
    });
  };

  const savePolicy = async (dataClass: string) => {
    if (!draft) return;
    if (!Number.isInteger(draft.retentionDays) || draft.retentionDays < 1 || draft.retentionDays > 36500) {
      message.error(t('dataRetention.policies.daysRequired'));
      return;
    }
    setSavingPolicy(true);
    try {
      await upsertRetentionPolicy(dataClass, {
        retentionDays: draft.retentionDays,
        enabled: draft.enabled,
        maxBytes: draft.maxBytes && draft.maxBytes.trim() ? draft.maxBytes.trim() : null,
      });
      message.success(t('dataRetention.policies.saved'));
      setEditing(null);
      setDraft(null);
      await load();
    } catch (error: unknown) {
      showApiError(error, t('dataRetention.actionFailed'));
    } finally {
      setSavingPolicy(false);
    }
  };

  const submitHold = async (values: HoldFormValues) => {
    setCreatingHold(true);
    try {
      await createLegalHold({
        subjectType: values.subjectType,
        subjectId: values.subjectId.trim(),
        reason: values.reason.trim(),
      });
      message.success(t('dataRetention.holds.create.created'));
      holdForm.resetFields();
      await load();
    } catch (error: unknown) {
      showApiError(error, t('dataRetention.actionFailed'));
    } finally {
      setCreatingHold(false);
    }
  };

  const releaseHold = async (id: string) => {
    setReleasingId(id);
    try {
      await releaseLegalHold(id);
      message.success(t('dataRetention.holds.released'));
      await load();
    } catch (error: unknown) {
      showApiError(error, t('dataRetention.actionFailed'));
    } finally {
      setReleasingId(null);
    }
  };

  const runSweep = async () => {
    setSweeping(true);
    try {
      const result = await runRetentionSweep(dryRun);
      setSweepResult(result);
      message.success(t('dataRetention.sweep.done'));
      if (!dryRun) await load();
    } catch (error: unknown) {
      showApiError(error, t('dataRetention.actionFailed'));
    } finally {
      setSweeping(false);
    }
  };

  const policyColumns: ColumnsType<RetentionPolicy> = [
    {
      title: t('dataRetention.policies.columns.dataClass'),
      dataIndex: 'dataClass',
      render: (value: string) => (
        <Typography.Text code>
          {t(`dataRetention.dataClass.${value}`, { defaultValue: value })}
        </Typography.Text>
      ),
    },
    {
      title: t('dataRetention.policies.columns.retentionDays'),
      dataIndex: 'retentionDays',
      render: (value: number, record: RetentionPolicy) =>
        editing === record.dataClass && draft ? (
          <InputNumber
            min={1}
            max={36500}
            value={draft.retentionDays}
            onChange={(next) =>
              setDraft({ ...draft, retentionDays: Number(next ?? 0) })
            }
            data-testid={`retention-days-${record.dataClass}`}
          />
        ) : (
          value
        ),
    },
    {
      title: t('dataRetention.policies.columns.maxBytes'),
      dataIndex: 'maxBytes',
      render: (value: string | null) => value ?? '—',
    },
    {
      title: t('dataRetention.policies.columns.enabled'),
      dataIndex: 'enabled',
      render: (value: boolean, record: RetentionPolicy) =>
        editing === record.dataClass && draft ? (
          <Switch
            checked={draft.enabled}
            onChange={(checked: boolean) => setDraft({ ...draft, enabled: checked })}
            checkedChildren={t('dataRetention.policies.enabled')}
            unCheckedChildren={t('dataRetention.policies.disabled')}
          />
        ) : (
          <Tag color={value ? 'green' : 'default'}>
            {t(value ? 'dataRetention.policies.enabled' : 'dataRetention.policies.disabled')}
          </Tag>
        ),
    },
    {
      title: t('dataRetention.policies.columns.updatedAt'),
      dataIndex: 'updatedAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('dataRetention.policies.columns.actions'),
      key: 'actions',
      render: (_, record: RetentionPolicy) =>
        editing === record.dataClass ? (
          <Space size={4}>
            <Button
              size="small"
              type="primary"
              loading={savingPolicy}
              onClick={() => void savePolicy(record.dataClass)}
            >
              {t('dataRetention.policies.save')}
            </Button>
            <Button
              size="small"
              onClick={() => {
                setEditing(null);
                setDraft(null);
              }}
            >
              {t('dataRetention.policies.cancel')}
            </Button>
          </Space>
        ) : (
          <Button size="small" onClick={() => startEdit(record)}>
            {t('dataRetention.policies.edit')}
          </Button>
        ),
    },
  ];

  const holdColumns: ColumnsType<LegalHold> = [
    {
      title: t('dataRetention.holds.columns.subjectType'),
      dataIndex: 'subjectType',
      render: (value: LegalHoldSubjectType) =>
        t(`dataRetention.holds.subjectType.${value}`),
    },
    {
      title: t('dataRetention.holds.columns.subjectId'),
      dataIndex: 'subjectId',
      render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
    },
    { title: t('dataRetention.holds.columns.reason'), dataIndex: 'reason' },
    {
      title: t('dataRetention.holds.columns.status'),
      dataIndex: 'status',
      render: (value: LegalHold['status']) => (
        <Tag color={value === 'active' ? 'red' : 'default'}>
          {t(`dataRetention.holds.status.${value}`)}
        </Tag>
      ),
    },
    { title: t('dataRetention.holds.columns.createdBy'), dataIndex: 'createdByUserId' },
    {
      title: t('dataRetention.holds.columns.createdAt'),
      dataIndex: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('dataRetention.holds.columns.actions'),
      key: 'actions',
      render: (_, record: LegalHold) =>
        record.status === 'active' ? (
          <Button
            size="small"
            danger
            loading={releasingId === record.id}
            data-testid={`legal-hold-release-${record.id}`}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('dataRetention.holds.releaseConfirm'),
                okText: t('dataRetention.holds.releaseConfirmOk'),
                cancelText: t('dataRetention.policies.cancel'),
                event,
                noDefaultButton: true,
              }).then((confirmed) => {
                if (confirmed) releaseHold(record.id);
              });
            }}
          >
            {t('dataRetention.holds.release')}
          </Button>
        ) : null,
    },
  ];

  const sweepColumns: ColumnsType<RetentionSweepResult['results'][number]> = [
    {
      title: t('dataRetention.sweep.columns.dataClass'),
      dataIndex: 'dataClass',
      render: (value: string) =>
        t(`dataRetention.dataClass.${value}`, { defaultValue: value }),
    },
    { title: t('dataRetention.sweep.columns.deleted'), dataIndex: 'deleted' },
    { title: t('dataRetention.sweep.columns.skippedByHold'), dataIndex: 'skippedByHold' },
    {
      title: t('dataRetention.sweep.columns.cutoff'),
      dataIndex: 'cutoff',
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
  ];

  if (loadError) {
    return <StateError error={loadError} title={t('dataRetention.loadFailed')} onRetry={() => void load()} />;
  }

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Space wrap>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          {t('dataRetention.refreshLabel')}
        </Button>
      </Space>

      <Card title={t('dataRetention.policies.title')} size="small">
        <Table
          rowKey="dataClass"
          size="small"
          loading={loading}
          pagination={false}
          columns={policyColumns}
          dataSource={policies}
          locale={{ emptyText: t('dataRetention.policies.empty') }}
        />
      </Card>

      <Card title={t('dataRetention.holds.title')} size="small">
        <Form
          form={holdForm}
          layout="inline"
          onFinish={(values) => void submitHold(values)}
          style={{ marginBottom: 16 }}
        >
          <Form.Item
            name="subjectType"
            rules={[{ required: true }]}
          >
            <Select
              style={{ width: 200 }}
              options={SUBJECT_TYPES.map((value) => ({
                value,
                label: t(`dataRetention.holds.subjectType.${value}`),
              }))}
            />
          </Form.Item>
          <Form.Item
            name="subjectId"
            rules={[{ required: true, message: t('dataRetention.holds.create.subjectIdRequired') }]}
          >
            <Input
              placeholder={t('dataRetention.holds.create.subjectId')}
              style={{ width: 220 }}
              maxLength={128}
            />
          </Form.Item>
          <Form.Item
            name="reason"
            rules={[{ required: true, message: t('dataRetention.holds.create.reasonRequired') }]}
            style={{ flex: 1 }}
          >
            <Input placeholder={t('dataRetention.holds.create.reason')} maxLength={2000} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={creatingHold}>
              {t('dataRetention.holds.create.submit')}
            </Button>
          </Form.Item>
        </Form>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          pagination={false}
          columns={holdColumns}
          dataSource={holds}
          locale={{ emptyText: t('dataRetention.holds.empty') }}
        />
      </Card>

      <Card title={t('dataRetention.sweep.title')} size="small">
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Space wrap>
            <Checkbox
              checked={dryRun}
              onChange={(event) => setDryRun(event.target.checked)}
              data-testid="retention-sweep-dry-run"
            >
              {t('dataRetention.sweep.dryRun')}
            </Checkbox>
            <Button
              type="primary"
              danger={!dryRun}
              loading={sweeping}
              onClick={(event) => {
                if (dryRun) {
                  void runSweep();
                  return;
                }
                void dangerPopconfirm({
                  title: t('dataRetention.sweep.realConfirm'),
                  okText: t('dataRetention.sweep.realConfirmOk'),
                  cancelText: t('dataRetention.policies.cancel'),
                  event,
                  noDefaultButton: true,
                }).then((confirmed) => {
                  if (confirmed) void runSweep();
                });
              }}
              data-testid="retention-sweep-run"
            >
              {sweeping ? t('dataRetention.sweep.running') : t('dataRetention.sweep.run')}
            </Button>
          </Space>
          {dryRun ? (
            <Alert type="info" showIcon title={t('dataRetention.sweep.dryRunHint')} />
          ) : null}
          {sweepResult ? (
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Space wrap>
                <Statistic
                  title={t('dataRetention.sweep.totalDeleted')}
                  value={sweepResult.totalDeleted}
                />
                <Statistic
                  title={t('dataRetention.sweep.totalSkippedByHold')}
                  value={sweepResult.totalSkippedByHold}
                />
              </Space>
              <Table
                rowKey="dataClass"
                size="small"
                pagination={false}
                columns={sweepColumns}
                dataSource={sweepResult.results}
              />
            </Space>
          ) : (
            <Typography.Text type="secondary">
              {t('dataRetention.sweep.noResult')}
            </Typography.Text>
          )}
        </Space>
      </Card>
    </Space>
  );
}
