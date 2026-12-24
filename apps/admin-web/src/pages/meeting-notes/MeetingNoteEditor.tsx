/**
 * W6-10：会议纪要编辑器（新建 / 编辑，含决议与行动项动态行）。
 *
 * 已完成的纪要（status=final）内容只读：只有「生成任务」仍可用（回填 taskId
 * 由后端独立端点承担）。生成任务要求纪要已落库；新建态按钮禁用。
 *
 * ALLOW: 表单状态 + 决议/行动项动态行 + 生成任务与导出动作集中在单一编辑器中，拆分属独立重构任务。
 */
import { useEffect, useState } from 'react';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import {
  Alert,
  Button,
  DatePicker,
  Input,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  createMeetingNote,
  createTaskForActionItem,
  finalizeMeetingNote,
  updateMeetingNote,
} from '../../api/meetingNotes';
import type {
  CreateMeetingNotePayload,
  MeetingActionItem,
  MeetingDecision,
  MeetingNote,
} from './types';

interface MeetingNoteEditorProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有纪要。 */
  note: MeetingNote | null;
  onClose: () => void;
  onSaved: () => void;
  /** 局部变更（如行动项回填 taskId）后刷新列表，不关闭编辑器。 */
  onChanged: () => void;
  onExport: (note: MeetingNote) => void;
}

export default function MeetingNoteEditor({
  open,
  note,
  onClose,
  onSaved,
  onChanged,
  onExport,
}: MeetingNoteEditorProps) {
  const { t } = useTranslation();

  const locked = note?.status === 'final';

  const [title, setTitle] = useState('');
  const [meetingAt, setMeetingAt] = useState<Dayjs | null>(null);
  const [organizer, setOrganizer] = useState('');
  const [attendees, setAttendees] = useState('');
  const [agenda, setAgenda] = useState('');
  const [content, setContent] = useState('');
  const [decisions, setDecisions] = useState<MeetingDecision[]>([]);
  const [actionItems, setActionItems] = useState<MeetingActionItem[]>([]);

  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [generating, setGenerating] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(note?.title ?? '');
    setMeetingAt(note ? dayjs(note.meetingAt) : dayjs());
    setOrganizer(note?.organizerUserId ?? '');
    setAttendees((note?.attendeeUserIds ?? []).join(', '));
    setAgenda(note?.agenda ?? '');
    setContent(note?.content ?? '');
    setDecisions(note?.decisions ?? []);
    setActionItems(note?.actionItems ?? []);
  }, [open, note]);

  const patchDecision = (index: number, patch: Partial<MeetingDecision>) => {
    setDecisions((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const patchActionItem = (index: number, patch: Partial<MeetingActionItem>) => {
    setActionItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const handleSave = async () => {
    if (!title.trim()) {
      message.error(t('meetingNotes.form.titleRequired'));
      return;
    }
    if (!meetingAt) {
      message.error(t('meetingNotes.form.meetingAtRequired'));
      return;
    }

    const payload: CreateMeetingNotePayload = {
      title: title.trim(),
      meetingAt: meetingAt.toISOString(),
      organizerUserId: organizer.trim() || undefined,
      attendeeUserIds: attendees
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      agenda: agenda.trim() || null,
      content: content.trim() || null,
      decisions: decisions
        .map((item) => ({ text: item.text.trim(), ownerUserId: item.ownerUserId?.trim() || null }))
        .filter((item) => item.text.length > 0),
      actionItems: actionItems
        .map((item) => ({
          title: item.title.trim(),
          ownerUserId: item.ownerUserId?.trim() || null,
          dueAt: item.dueAt?.trim() || null,
          taskId: item.taskId ?? null,
        }))
        .filter((item) => item.title.length > 0),
    };

    setSaving(true);
    try {
      if (note) {
        await updateMeetingNote(note.id, payload);
        message.success(t('meetingNotes.updateSuccess'));
      } else {
        await createMeetingNote(payload);
        message.success(t('meetingNotes.createSuccess'));
      }
      onSaved();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  };

  const handleFinalize = async () => {
    if (!note) return;
    setFinalizing(true);
    try {
      await finalizeMeetingNote(note.id);
      message.success(t('meetingNotes.finalizeSuccess'));
      onSaved();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setFinalizing(false);
    }
  };

  const handleGenerate = async (index: number) => {
    if (!note) return;
    setGenerating(index);
    try {
      const result = await createTaskForActionItem(note.id, index);
      patchActionItem(index, { taskId: result.taskId });
      message.success(t('meetingNotes.action.taskCreated'));
      onChanged();
    } catch (error: unknown) {
      showApiError(error, t('meetingNotes.action.generateFailed'));
    } finally {
      setGenerating(null);
    }
  };

  const footer = (
    <Space wrap>
      {note ? (
        <Button onClick={() => onExport(note)}>{t('meetingNotes.exportLabel')}</Button>
      ) : null}
      {note?.status === 'draft' ? (
        <Popconfirm
          title={t('meetingNotes.finalizeConfirm')}
          okText={t('meetingNotes.finalizeLabel')}
          cancelText={t('meetingNotes.cancelLabel')}
          onConfirm={() => void handleFinalize()}
        >
          <Button loading={finalizing}>{t('meetingNotes.finalizeLabel')}</Button>
        </Popconfirm>
      ) : null}
      <Button onClick={onClose}>{t('meetingNotes.cancelLabel')}</Button>
      <Button type="primary" loading={saving} disabled={locked} onClick={() => void handleSave()}>
        {t('meetingNotes.saveLabel')}
      </Button>
    </Space>
  );

  return (
    <Modal
      open={open}
      title={note ? t('meetingNotes.editTitle') : t('meetingNotes.createTitle')}
      onCancel={onClose}
      width={900}
      footer={footer}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {locked ? <Alert type="info" showIcon title={t('meetingNotes.finalizedHint')} /> : null}

        <div>
          <Typography.Text type="secondary">{t('meetingNotes.form.title')}</Typography.Text>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            disabled={locked}
            aria-label={t('meetingNotes.form.title')}
          />
        </div>

        <Space wrap size="middle" align="start">
          <div>
            <Typography.Text type="secondary">{t('meetingNotes.form.meetingAt')}</Typography.Text>
            <div>
              <DatePicker
                showTime
                value={meetingAt}
                onChange={(value) => setMeetingAt(value)}
                disabled={locked}
                aria-label={t('meetingNotes.form.meetingAt')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('meetingNotes.form.organizer')}</Typography.Text>
            <div>
              <Input
                value={organizer}
                onChange={(event) => setOrganizer(event.target.value)}
                placeholder={t('meetingNotes.form.organizerPlaceholder')}
                disabled={locked}
                style={{ minWidth: 220 }}
                aria-label={t('meetingNotes.form.organizer')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('meetingNotes.form.attendees')}</Typography.Text>
            <div>
              <Input
                value={attendees}
                onChange={(event) => setAttendees(event.target.value)}
                placeholder={t('meetingNotes.form.attendeesPlaceholder')}
                disabled={locked}
                style={{ minWidth: 280 }}
                aria-label={t('meetingNotes.form.attendees')}
              />
            </div>
          </div>
        </Space>

        <div>
          <Typography.Text type="secondary">{t('meetingNotes.form.agenda')}</Typography.Text>
          <Input.TextArea
            value={agenda}
            onChange={(event) => setAgenda(event.target.value)}
            placeholder={t('meetingNotes.form.agendaPlaceholder')}
            rows={4}
            disabled={locked}
            aria-label={t('meetingNotes.form.agenda')}
          />
        </div>

        <div>
          <Typography.Text type="secondary">{t('meetingNotes.form.content')}</Typography.Text>
          <Input.TextArea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={t('meetingNotes.form.contentPlaceholder')}
            rows={6}
            disabled={locked}
            aria-label={t('meetingNotes.form.content')}
          />
        </div>

        <div>
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Space size="middle">
              <Typography.Text strong>{t('meetingNotes.decision.section')}</Typography.Text>
              <Button
                size="small"
                disabled={locked}
                onClick={() => setDecisions((prev) => [...prev, { text: '', ownerUserId: null }])}
              >
                {t('meetingNotes.decision.add')}
              </Button>
            </Space>
            {decisions.length === 0 ? (
              <Typography.Text type="secondary">{t('meetingNotes.emptyDecisions')}</Typography.Text>
            ) : (
              decisions.map((item, index) => (
                <Space key={index} wrap size="small" style={{ width: '100%' }}>
                  <Input
                    value={item.text}
                    onChange={(event) => patchDecision(index, { text: event.target.value })}
                    placeholder={t('meetingNotes.decision.text')}
                    disabled={locked}
                    style={{ minWidth: 380 }}
                    aria-label={t('meetingNotes.decision.text')}
                  />
                  <Input
                    value={item.ownerUserId ?? ''}
                    onChange={(event) => patchDecision(index, { ownerUserId: event.target.value })}
                    placeholder={t('meetingNotes.decision.owner')}
                    disabled={locked}
                    style={{ width: 200 }}
                    aria-label={t('meetingNotes.decision.owner')}
                  />
                  <Button
                    size="small"
                    danger
                    disabled={locked}
                    onClick={() => setDecisions((prev) => prev.filter((_, i) => i !== index))}
                  >
                    {t('meetingNotes.decision.remove')}
                  </Button>
                </Space>
              ))
            )}
          </Space>
        </div>

        <div>
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Space size="middle">
              <Typography.Text strong>{t('meetingNotes.action.section')}</Typography.Text>
              <Button
                size="small"
                disabled={locked}
                onClick={() =>
                  setActionItems((prev) => [
                    ...prev,
                    { title: '', ownerUserId: null, dueAt: null, taskId: null },
                  ])
                }
              >
                {t('meetingNotes.action.add')}
              </Button>
            </Space>
            {actionItems.length === 0 ? (
              <Typography.Text type="secondary">{t('meetingNotes.emptyActionItems')}</Typography.Text>
            ) : (
              actionItems.map((item, index) => (
                <Space key={index} wrap size="small" style={{ width: '100%' }}>
                  <Input
                    value={item.title}
                    onChange={(event) => patchActionItem(index, { title: event.target.value })}
                    placeholder={t('meetingNotes.action.title')}
                    disabled={locked}
                    style={{ minWidth: 300 }}
                    aria-label={t('meetingNotes.action.title')}
                  />
                  <Input
                    value={item.ownerUserId ?? ''}
                    onChange={(event) => patchActionItem(index, { ownerUserId: event.target.value })}
                    placeholder={t('meetingNotes.action.owner')}
                    disabled={locked}
                    style={{ width: 180 }}
                    aria-label={t('meetingNotes.action.owner')}
                  />
                  <Input
                    value={item.dueAt ?? ''}
                    onChange={(event) => patchActionItem(index, { dueAt: event.target.value })}
                    placeholder={t('meetingNotes.action.dueAt')}
                    disabled={locked}
                    style={{ width: 220 }}
                    aria-label={t('meetingNotes.action.dueAt')}
                  />
                  {item.taskId ? (
                    <Tag color="green">{t('meetingNotes.action.taskLink') + ' ' + item.taskId}</Tag>
                  ) : (
                    <Button
                      size="small"
                      disabled={!note || generating !== null}
                      loading={generating === index}
                      onClick={() => void handleGenerate(index)}
                    >
                      {t('meetingNotes.action.generateTask')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    disabled={locked}
                    onClick={() => setActionItems((prev) => prev.filter((_, i) => i !== index))}
                  >
                    {t('meetingNotes.action.remove')}
                  </Button>
                </Space>
              ))
            )}
          </Space>
        </div>
      </Space>
    </Modal>
  );
}
