/**
 * W11-3：会议结构化结论面板（生成 / 编辑 / 定稿）。
 *
 * 打开时按 `GET /meeting-conclusions/notes/:noteId` 拉取；404 视为「尚未生成」，
 * 允许点击「生成结论」走规则提取或手动补充。全部文案走 i18n（unit `meetingNotes`）。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  finalizeMeetingConclusion,
  generateMeetingConclusion,
  getMeetingConclusion,
  upsertMeetingConclusion,
} from '../../api/meetingNotes';
import type {
  MeetingConclusion,
  MeetingConclusionItem,
  MeetingConclusionRisk,
  MeetingNote,
} from './types';

type ItemSection = 'decisions' | 'risks' | 'owners' | 'nextSteps';

interface ConclusionPanelProps {
  open: boolean;
  /** null = 未选中纪要，面板不加载。 */
  note: MeetingNote | null;
  onClose: () => void;
}

const SECTIONS: ReadonlyArray<{ key: ItemSection; labelKey: string }> = [
  { key: 'decisions', labelKey: 'meetingNotes.conclusion.decisions' },
  { key: 'risks', labelKey: 'meetingNotes.conclusion.risks' },
  { key: 'owners', labelKey: 'meetingNotes.conclusion.owners' },
  { key: 'nextSteps', labelKey: 'meetingNotes.conclusion.nextSteps' },
];

const SEVERITIES = ['low', 'medium', 'high'] as const;

export default function ConclusionPanel({ open, note, onClose }: ConclusionPanelProps) {
  const { t } = useTranslation();
  const noteId = note?.id ?? null;

  const [conclusion, setConclusion] = useState<MeetingConclusion | null>(null);
  const [summary, setSummary] = useState('');
  const [decisions, setDecisions] = useState<MeetingConclusionItem[]>([]);
  const [risks, setRisks] = useState<MeetingConclusionRisk[]>([]);
  const [owners, setOwners] = useState<MeetingConclusionItem[]>([]);
  const [nextSteps, setNextSteps] = useState<MeetingConclusionItem[]>([]);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const apply = useCallback((row: MeetingConclusion) => {
    setConclusion(row);
    setSummary(row.summary);
    setDecisions(row.decisions ?? []);
    setRisks(row.risks ?? []);
    setOwners(row.owners ?? []);
    setNextSteps(row.nextSteps ?? []);
    setDegradedReason(row.degradedReason ?? null);
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!noteId) return;
      setLoading(true);
      setLoadError(null);
      try {
        apply(await getMeetingConclusion(noteId));
      } catch (error: unknown) {
        if (signal?.aborted) return;
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status === 404) {
          setConclusion(null);
          setSummary('');
          setDecisions([]);
          setRisks([]);
          setOwners([]);
          setNextSteps([]);
          setDegradedReason(null);
        } else {
          setLoadError(error);
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [noteId, apply],
  );

  useEffect(() => {
    if (!open || !noteId) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, noteId, load]);

  const handleGenerate = useCallback(async () => {
    if (!noteId) return;
    setBusy(true);
    try {
      apply(await generateMeetingConclusion(noteId));
      message.success(t('meetingNotes.conclusion.generateSuccess'));
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setBusy(false);
    }
  }, [noteId, apply, t]);

  const handleSave = useCallback(async () => {
    if (!noteId) return;
    if (!summary.trim()) {
      message.error(t('meetingNotes.conclusion.summaryRequired'));
      return;
    }
    setBusy(true);
    try {
      apply(
        await upsertMeetingConclusion(noteId, {
          summary: summary.trim(),
          decisions: decisions.filter((item) => item.text.trim()),
          risks: risks.filter((item) => item.text.trim()),
          owners: owners.filter((item) => item.text.trim()),
          nextSteps: nextSteps.filter((item) => item.text.trim()),
          degradedReason: degradedReason || null,
        }),
      );
      message.success(t('meetingNotes.conclusion.saveSuccess'));
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setBusy(false);
    }
  }, [noteId, summary, decisions, risks, owners, nextSteps, degradedReason, apply, t]);

  const handleFinalize = useCallback(async () => {
    if (!noteId) return;
    setBusy(true);
    try {
      apply(await finalizeMeetingConclusion(noteId));
      message.success(t('meetingNotes.conclusion.finalizeSuccess'));
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setBusy(false);
    }
  }, [noteId, apply, t]);

  const readOnly = conclusion?.finalized ?? false;

  const patchItem = useCallback(
    (section: ItemSection, index: number, patch: Partial<MeetingConclusionRisk>) => {
      const setter = {
        decisions: setDecisions,
        risks: setRisks,
        owners: setOwners,
        nextSteps: setNextSteps,
      }[section];
      (setter as (fn: (prev: MeetingConclusionRisk[]) => MeetingConclusionRisk[]) => void)((prev) =>
        prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
      );
    },
    [],
  );

  const removeItem = useCallback((section: ItemSection, index: number) => {
    const setter = {
      decisions: setDecisions,
      risks: setRisks,
      owners: setOwners,
      nextSteps: setNextSteps,
    }[section];
    (setter as (fn: (prev: MeetingConclusionRisk[]) => MeetingConclusionRisk[]) => void)((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const addItem = useCallback((section: ItemSection) => {
    const item: MeetingConclusionItem = { text: '', ownerUserId: null, dueAt: null };
    if (section === 'decisions') setDecisions((prev) => [...prev, item]);
    else if (section === 'risks') setRisks((prev) => [...prev, { ...item, severity: 'medium' }]);
    else if (section === 'owners') setOwners((prev) => [...prev, item]);
    else setNextSteps((prev) => [...prev, item]);
  }, []);

  return (
    <Modal
      open={open && !!note}
      title={
        <Space>
          <span>{t('meetingNotes.conclusion.title')}</span>
          {note ? <Typography.Text type="secondary">{note.title}</Typography.Text> : null}
          {conclusion?.finalized ? <Tag color="green">{t('meetingNotes.status.final')}</Tag> : null}
        </Space>
      }
      width={860}
      onCancel={onClose}
      footer={
        <Space wrap>
          {!conclusion ? (
            <Button type="primary" loading={busy} onClick={() => void handleGenerate()}>
              {t('meetingNotes.conclusion.generate')}
            </Button>
          ) : null}
          {conclusion && !readOnly ? (
            <Button type="primary" loading={busy} onClick={() => void handleSave()}>
              {t('meetingNotes.saveLabel')}
            </Button>
          ) : null}
          {conclusion && !readOnly ? (
            <Popconfirm
              title={t('meetingNotes.conclusion.finalizeConfirm')}
              okText={t('meetingNotes.conclusion.finalize')}
              cancelText={t('meetingNotes.cancelLabel')}
              onConfirm={() => void handleFinalize()}
            >
              <Button loading={busy}>{t('meetingNotes.conclusion.finalize')}</Button>
            </Popconfirm>
          ) : null}
          <Button onClick={onClose}>{t('meetingNotes.closeLabel')}</Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {conclusion?.degraded && conclusion.degradedReason ? (
          <Alert
            type="warning"
            showIcon
            title={t('meetingNotes.conclusion.degradedHint', {
              reason: conclusion.degradedReason,
            })}
          />
        ) : null}
        {readOnly ? (
          <Alert type="info" showIcon title={t('meetingNotes.conclusion.finalizedHint')} />
        ) : null}
        {loadError ? (
          <Alert
            type="error"
            showIcon
            title={t('meetingNotes.conclusion.loadFailed')}
            description={String(loadError)}
          />
        ) : null}

        {!conclusion && !loading ? (
          <Typography.Text type="secondary">{t('meetingNotes.conclusion.empty')}</Typography.Text>
        ) : null}

        {conclusion ? (
          <>
            <div>
              <Typography.Title level={5}>{t('meetingNotes.conclusion.summary')}</Typography.Title>
              <Input.TextArea
                rows={3}
                value={summary}
                disabled={readOnly}
                onChange={(event) => setSummary(event.target.value)}
                aria-label={t('meetingNotes.conclusion.summary')}
              />
            </div>

            {SECTIONS.map(({ key, labelKey }) => {
              const items = key === 'decisions'
                ? decisions
                : key === 'risks'
                  ? risks
                  : key === 'owners'
                    ? owners
                    : nextSteps;
              return (
                <div key={key}>
                  <Space style={{ marginBottom: 8 }}>
                    <Typography.Title level={5} style={{ margin: 0 }}>
                      {t(labelKey)}
                    </Typography.Title>
                    {!readOnly ? (
                      <Button size="small" onClick={() => addItem(key)}>
                        {t('meetingNotes.conclusion.add')}
                      </Button>
                    ) : null}
                  </Space>
                  {items.length === 0 ? (
                    <Typography.Text type="secondary">{t('meetingNotes.empty')}</Typography.Text>
                  ) : (
                    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                      {items.map((item, index) => (
                        <Space key={index} wrap align="start" style={{ width: '100%' }}>
                          <Input
                            style={{ width: 340 }}
                            value={item.text}
                            disabled={readOnly}
                            placeholder={t('meetingNotes.conclusion.itemText')}
                            aria-label={`${t(labelKey)}-${t('meetingNotes.conclusion.itemText')}-${index}`}
                            onChange={(event) =>
                              patchItem(key, index, { text: event.target.value })
                            }
                          />
                          <Input
                            style={{ width: 140 }}
                            value={item.ownerUserId ?? ''}
                            disabled={readOnly}
                            placeholder={t('meetingNotes.conclusion.ownerId')}
                            aria-label={`${t(labelKey)}-${t('meetingNotes.conclusion.ownerId')}-${index}`}
                            onChange={(event) =>
                              patchItem(key, index, {
                                ownerUserId: event.target.value.trim() || null,
                              })
                            }
                          />
                          <Input
                            style={{ width: 160 }}
                            value={item.dueAt ?? ''}
                            disabled={readOnly}
                            placeholder={t('meetingNotes.conclusion.dueAt')}
                            aria-label={`${t(labelKey)}-${t('meetingNotes.conclusion.dueAt')}-${index}`}
                            onChange={(event) =>
                              patchItem(key, index, { dueAt: event.target.value.trim() || null })
                            }
                          />
                          {key === 'risks' ? (
                            <Select
                              style={{ width: 100 }}
                              value={(item as MeetingConclusionRisk).severity ?? 'medium'}
                              disabled={readOnly}
                              aria-label={`${t(labelKey)}-${t('meetingNotes.conclusion.severity')}-${index}`}
                              options={SEVERITIES.map((severity) => ({
                                value: severity,
                                label: t(`meetingNotes.conclusion.severity.${severity}`),
                              }))}
                              onChange={(severity) =>
                                patchItem(key, index, { severity })
                              }
                            />
                          ) : null}
                          {!readOnly ? (
                            <Button size="small" danger onClick={() => removeItem(key, index)}>
                              {t('meetingNotes.conclusion.remove')}
                            </Button>
                          ) : null}
                        </Space>
                      ))}
                    </Space>
                  )}
                </div>
              );
            })}

            {conclusion.finalizedAt ? (
              <Typography.Text type="secondary">
                {t('meetingNotes.conclusion.finalizedAt')}:{' '}
                {formatDateTime(conclusion.finalizedAt)}
              </Typography.Text>
            ) : null}
          </>
        ) : null}
      </Space>
    </Modal>
  );
}
