/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W16-11 事故复盘详情抽屉。
 *
 * 结构化字段编辑：执行摘要、标题/等级/状态、时间线、根因（机制 + 安全网为何失效）、
 * 新增护栏与关联任务 id；行动项支持新增、状态流转（open|in_progress|done|cancelled，
 * 取消即复盘内“删除”而非新建任务）与进度条。published 正文只读，行动项仍可推进。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Divider,
  Drawer,
  Form,
  Input,
  Popconfirm,
  Progress,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import {
  addIncidentActionItem,
  getIncidentPostmortemDetail,
  publishIncidentPostmortem,
  updateIncidentActionItem,
  updateIncidentPostmortem,
} from '../../api/incidentPostmortems';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { INCIDENT_POSTMORTEM_ITEM_STATUSES, INCIDENT_POSTMORTEM_SEVERITIES } from './labels';
import {
  GuardrailsEditor,
  RootCausesEditor,
  TimelineEditor,
} from './StructuredEditors';
import type {
  IncidentActionItemStatus,
  IncidentGuardrail,
  IncidentPostmortem,
  IncidentPostmortemSeverity,
  IncidentRootCause,
  IncidentTimelineEntry,
} from './types';

export interface IncidentPostmortemDetailDrawerProps {
  postmortemId: string | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface ActionFormValues {
  title: string;
  owner: string;
  dueAt?: Dayjs | null;
  linkedTaskId?: string;
}

function actionProgress(items: IncidentPostmortem['actionItems']): number {
  const active = items.filter((it) => it.status !== 'cancelled');
  if (active.length === 0) return 0;
  const done = active.filter((it) => it.status === 'done').length;
  return Math.round((done / active.length) * 100);
}

export default function IncidentPostmortemDetailDrawer({
  postmortemId,
  onClose,
  onChanged,
}: IncidentPostmortemDetailDrawerProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<IncidentPostmortem | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [addingItem, setAddingItem] = useState(false);
  const [actionForm] = Form.useForm<ActionFormValues>();

  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<IncidentPostmortemSeverity>('sev3');
  const [status, setStatus] = useState<'draft' | 'review'>('draft');
  const [summary, setSummary] = useState('');
  const [timeline, setTimeline] = useState<IncidentTimelineEntry[]>([]);
  const [rootCauses, setRootCauses] = useState<IncidentRootCause[]>([]);
  const [guardrails, setGuardrails] = useState<IncidentGuardrail[]>([]);
  const [linkedTaskIds, setLinkedTaskIds] = useState<string[]>([]);

  const hydrate = useCallback((row: IncidentPostmortem) => {
    setDetail(row);
    setTitle(row.title);
    setSeverity(row.severity);
    setStatus(row.status === 'review' ? 'review' : 'draft');
    setSummary(row.summary ?? '');
    setTimeline(Array.isArray(row.timeline) ? row.timeline : []);
    setRootCauses(Array.isArray(row.rootCauses) ? row.rootCauses : []);
    setGuardrails(Array.isArray(row.guardrails) ? row.guardrails : []);
    setLinkedTaskIds(Array.isArray(row.linkedTaskIds) ? row.linkedTaskIds : []);
  }, []);

  const loadDetail = useCallback(
    async (signal?: AbortSignal) => {
      if (!postmortemId) return;
      setLoading(true);
      setLoadError(null);
      try {
        const data = await getIncidentPostmortemDetail(postmortemId, signal);
        if (signal?.aborted) return;
        hydrate(data);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [postmortemId, hydrate],
  );

  useEffect(() => {
    setDetail(null);
    setLoadError(null);
    if (!postmortemId) return;
    const controller = new AbortController();
    void loadDetail(controller.signal);
    return () => controller.abort();
  }, [postmortemId, loadDetail]);

  const isPublished = detail?.status === 'published';

  const handleSave = async () => {
    if (!detail || saving || isPublished) return;
    if (!title.trim()) {
      message.warning(t('incidentPostmortems.create.titleRequired'));
      return;
    }
    setSaving(true);
    try {
      const updated = await updateIncidentPostmortem(detail.id, {
        title: title.trim(),
        severity,
        status,
        summary: summary.trim() || null,
        timeline,
        rootCauses,
        guardrails,
        linkedTaskIds,
      });
      hydrate(updated);
      message.success(t('incidentPostmortems.actionSuccess'));
      await onChanged();
    } catch (error: unknown) {
      showApiError(error, t('incidentPostmortems.actionFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    if (!detail || saving) return;
    setSaving(true);
    try {
      const published = await publishIncidentPostmortem(detail.id);
      hydrate(published);
      message.success(t('incidentPostmortems.actionSuccess'));
      await onChanged();
    } catch (error: unknown) {
      showApiError(error, t('incidentPostmortems.actionFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleAddItem = async () => {
    if (!detail || addingItem) return;
    let values: ActionFormValues;
    try {
      values = await actionForm.validateFields();
    } catch {
      return;
    }
    setAddingItem(true);
    try {
      const updated = await addIncidentActionItem(detail.id, {
        title: values.title.trim(),
        owner: values.owner.trim(),
        dueAt: values.dueAt ? values.dueAt.toISOString() : null,
        status: 'open',
        linkedTaskId: values.linkedTaskId?.trim() || null,
      });
      setDetail(updated);
      actionForm.resetFields();
      message.success(t('incidentPostmortems.actionSuccess'));
      await onChanged();
    } catch (error: unknown) {
      showApiError(error, t('incidentPostmortems.actionFailed'));
    } finally {
      setAddingItem(false);
    }
  };

  const handleItemStatus = async (itemId: string, next: IncidentActionItemStatus) => {
    if (!detail || busyItemId) return;
    setBusyItemId(itemId);
    try {
      const updated = await updateIncidentActionItem(detail.id, itemId, next);
      setDetail(updated);
      message.success(t('incidentPostmortems.actionSuccess'));
      await onChanged();
    } catch (error: unknown) {
      showApiError(error, t('incidentPostmortems.actionFailed'));
    } finally {
      setBusyItemId(null);
    }
  };

  const progress = useMemo(() => actionProgress(detail?.actionItems ?? []), [detail]);

  return (
    <Drawer
      title={t('incidentPostmortems.detail.title')}
      size={820}
      open={Boolean(postmortemId)}
      onClose={onClose}
      destroyOnHidden
      extra={
        detail ? (
          <Space>
            {detail.status !== 'published' && (
              <>
                <Button
                  loading={saving}
                  data-testid="incident-postmortem-save"
                  onClick={() => void handleSave()}
                >
                  {t('incidentPostmortems.action.save')}
                </Button>
                <Popconfirm
                  title={t('incidentPostmortems.publishConfirm')}
                  onConfirm={() => void handlePublish()}
                >
                  <Button type="primary" data-testid="incident-postmortem-publish">
                    {t('incidentPostmortems.action.publish')}
                  </Button>
                </Popconfirm>
              </>
            )}
          </Space>
        ) : null
      }
    >
      {loading && (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      )}
      {!loading && loadError !== null && (
        <StateError
          error={loadError}
          title={t('incidentPostmortems.loadFailed')}
          onRetry={() => void loadDetail()}
        />
      )}
      {!loading && loadError === null && detail && (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {isPublished && <Alert type="info" showIcon title={t('incidentPostmortems.readOnlyPublished')} />}
          <Alert type="info" showIcon title={t('incidentPostmortems.detail.templateHint')} />
          <div>
            <Tag color={detail.severity === 'sev1' ? 'red' : detail.severity === 'sev2' ? 'orange' : 'blue'}>
              {t(`incidentPostmortems.severity.${detail.severity}`)}
            </Tag>
            <Tag>{t(`incidentPostmortems.status.${detail.status}`)}</Tag>
            <Typography.Text type="secondary">
              {t('incidentPostmortems.column.createdAt')}: {formatDateTime(detail.createdAt)}
            </Typography.Text>
            {detail.publishedAt && (
              <Typography.Text type="secondary" style={{ marginLeft: 12 }}>
                {t('incidentPostmortems.column.publishedAt')}: {formatDateTime(detail.publishedAt)}
              </Typography.Text>
            )}
          </div>

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.basicInfo')}
          </Typography.Title>
          <Input
            disabled={isPublished}
            maxLength={200}
            value={title}
            placeholder={t('incidentPostmortems.create.fieldTitle')}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Space wrap>
            <Select
              style={{ minWidth: 160 }}
              disabled={isPublished}
              value={severity}
              onChange={setSeverity}
              options={INCIDENT_POSTMORTEM_SEVERITIES.map((value) => ({
                value,
                label: t(`incidentPostmortems.severity.${value}`),
              }))}
            />
            {!isPublished && (
              <Select
                style={{ minWidth: 160 }}
                value={status}
                onChange={setStatus}
                options={(['draft', 'review'] as const).map((value) => ({
                  value,
                  label: t(`incidentPostmortems.status.${value}`),
                }))}
              />
            )}
          </Space>
          <Input.TextArea
            disabled={isPublished}
            maxLength={8000}
            autoSize={{ minRows: 3, maxRows: 8 }}
            placeholder={t('incidentPostmortems.detail.summaryPrompt')}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />

          <Divider style={{ margin: '8px 0' }} />

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.timeline')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('incidentPostmortems.detail.timelineHint')}</Typography.Text>
          <TimelineEditor value={timeline} onChange={setTimeline} disabled={isPublished} />

          <Divider style={{ margin: '8px 0' }} />

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.mechanism')} / {t('incidentPostmortems.detail.whyGuardrailsFailed')}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('incidentPostmortems.detail.mechanismHint')} {t('incidentPostmortems.detail.whyGuardrailsFailedHint')}
          </Typography.Text>
          <RootCausesEditor value={rootCauses} onChange={setRootCauses} disabled={isPublished} />

          <Divider style={{ margin: '8px 0' }} />

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.guardrails')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('incidentPostmortems.detail.guardrailsHint')}</Typography.Text>
          <GuardrailsEditor value={guardrails} onChange={setGuardrails} disabled={isPublished} />

          <Divider style={{ margin: '8px 0' }} />

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.linkedTasks')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('incidentPostmortems.detail.linkedTasksHint')}</Typography.Text>
          <Select
            mode="tags"
            style={{ width: '100%' }}
            open={false}
            disabled={isPublished}
            value={linkedTaskIds}
            onChange={(values) => setLinkedTaskIds(values)}
            tokenSeparators={[',', ' ']}
            placeholder={t('incidentPostmortems.detail.linkedTasksPlaceholder')}
          />

          <Divider style={{ margin: '8px 0' }} />

          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('incidentPostmortems.detail.actionItems')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('incidentPostmortems.detail.progress')}</Typography.Text>
          <Progress percent={progress} />

          <Form<ActionFormValues> form={actionForm} layout="inline" style={{ rowGap: 8, flexWrap: 'wrap' }}>
            <Form.Item name="title" rules={[{ required: true, whitespace: true }]}>
              <Input placeholder={t('incidentPostmortems.item.title')} maxLength={200} />
            </Form.Item>
            <Form.Item name="owner" rules={[{ required: true, whitespace: true }]}>
              <Input placeholder={t('incidentPostmortems.item.owner')} maxLength={64} />
            </Form.Item>
            <Form.Item name="dueAt">
              <DatePicker showTime placeholder={t('incidentPostmortems.item.dueAt')} />
            </Form.Item>
            <Form.Item name="linkedTaskId">
              <Input
                placeholder={t('incidentPostmortems.item.linkedTaskPlaceholder')}
                maxLength={128}
              />
            </Form.Item>
            <Form.Item>
              <Button type="primary" loading={addingItem} onClick={() => void handleAddItem()}>
                {t('incidentPostmortems.action.create')}
              </Button>
            </Form.Item>
          </Form>

          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            {detail.actionItems.map((item) => (
              <div
                key={item.itemId}
                data-testid={`incident-postmortem-item-${item.itemId}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '8px 12px',
                  border: '1px solid rgba(128, 128, 128, 0.25)',
                  borderRadius: 6,
                }}
              >
                <Space orientation="vertical" size={2} style={{ flex: 1, minWidth: 220 }}>
                  <Typography.Text strong delete={item.status === 'cancelled'}>
                    {item.title}
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    {t('incidentPostmortems.item.owner')}: {item.owner}
                    {item.dueAt ? ` · ${t('incidentPostmortems.item.dueAt')}: ${formatDateTime(item.dueAt)}` : ''}
                    {item.linkedTaskId ? ` · ${item.linkedTaskId}` : ''}
                  </Typography.Text>
                </Space>
                <Select
                  style={{ minWidth: 140 }}
                  value={item.status}
                  loading={busyItemId === item.itemId}
                  onChange={(value) => void handleItemStatus(item.itemId, value)}
                  options={INCIDENT_POSTMORTEM_ITEM_STATUSES.map((value) => ({
                    value,
                    label: t(`incidentPostmortems.itemStatus.${value}`),
                  }))}
                />
              </div>
            ))}
          </Space>
        </Space>
      )}
    </Drawer>
  );
}
