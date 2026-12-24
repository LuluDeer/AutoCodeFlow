/**
 * W6-10：会议纪要与行动项面板（列表 + 行内动作 + 编辑器 / 导出弹窗）。
 *
 * 数据只来自 \`GET /api/meeting-notes\`（后端按当前 JWT 用户隔离可见面）；
 * 越权 / 不可见由后端 404，页面统一 showApiError。所有文案走 i18n（unit \`meetingNotes\`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import {
  deleteMeetingNote,
  exportMeetingNote,
  finalizeMeetingNote,
  listMeetingNotes,
} from '../../api/meetingNotes';
import MeetingNoteEditor from './MeetingNoteEditor';
import ConclusionPanel from './ConclusionPanel';
import type { MeetingNote, MeetingNoteExport, MeetingNoteStatus } from './types';

type StatusFilter = MeetingNoteStatus | 'all';

export default function MeetingNotesPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<MeetingNote[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<MeetingNoteStatus | undefined>(undefined);
  const [mine, setMine] = useState(false);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<MeetingNote | null>(null);

  const [exporting, setExporting] = useState<MeetingNoteExport | null>(null);
  const [exportLoading, setExportLoading] = useState<string | null>(null);

  const [conclusionNote, setConclusionNote] = useState<MeetingNote | null>(null);
  const [conclusionOpen, setConclusionOpen] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listMeetingNotes({ page, pageSize, status, mine }, signal);
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, status, mine],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openConclusion = useCallback((note: MeetingNote) => {
    setConclusionNote(note);
    setConclusionOpen(true);
  }, []);

  const openEdit = useCallback((note: MeetingNote) => {
    setEditing(note);
    setEditorOpen(true);
  }, []);

  const handleFinalize = useCallback(
    async (note: MeetingNote) => {
      try {
        await finalizeMeetingNote(note.id);
        message.success(t('meetingNotes.finalizeSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [load, t],
  );

  const handleDelete = useCallback(
    async (note: MeetingNote) => {
      try {
        await deleteMeetingNote(note.id);
        message.success(t('meetingNotes.deleteSuccess'));
        setEditorOpen(false);
        setEditing(null);
        await load();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [load, t],
  );

  const handleExport = useCallback(
    async (note: MeetingNote) => {
      setExportLoading(note.id);
      try {
        const data = await exportMeetingNote(note.id);
        setExporting(data);
      } catch (error: unknown) {
        showApiError(error, t('meetingNotes.exportFailed'));
      } finally {
        setExportLoading(null);
      }
    },
    [t],
  );

  const handleCopy = useCallback(async () => {
    if (!exporting) return;
    const ok = await copyText(exporting.content);
    if (ok) message.success(t('meetingNotes.exportCopied'));
  }, [exporting, t]);

  const handleDownload = useCallback(() => {
    if (!exporting) return;
    const blob = new Blob([exporting.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exporting.fileName;
    link.click();
    URL.revokeObjectURL(url);
  }, [exporting]);

  const columns = useMemo<ColumnsType<MeetingNote>>(
    () => [
      {
        title: t('meetingNotes.column.meetingAt'),
        dataIndex: 'meetingAt',
        width: 190,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('meetingNotes.column.title'),
        dataIndex: 'title',
        ellipsis: true,
      },
      {
        title: t('meetingNotes.column.organizer'),
        dataIndex: 'organizerUserId',
        width: 140,
        render: (value: string) => '#' + value,
      },
      {
        title: t('meetingNotes.column.status'),
        dataIndex: 'status',
        width: 110,
        render: (value: MeetingNoteStatus) => (
          <Tag color={value === 'final' ? 'green' : 'gold'}>
            {t(value === 'final' ? 'meetingNotes.status.final' : 'meetingNotes.status.draft')}
          </Tag>
        ),
      },
      {
        title: t('meetingNotes.column.actionItems'),
        dataIndex: 'actionItems',
        width: 140,
        render: (items: MeetingNote['actionItems']) => {
          const done = items.filter((item) => !!item.taskId).length;
          return t('meetingNotes.actionItems.progress', { done, total: items.length });
        },
      },
      {
        title: t('meetingNotes.column.actions'),
        key: 'actions',
        width: 360,
        render: (_: unknown, record: MeetingNote) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => openEdit(record)}>
              {t('meetingNotes.editLabel')}
            </Button>
            <Button size="small" onClick={() => openConclusion(record)}>
              {t('meetingNotes.conclusion.label')}
            </Button>
            {record.status === 'draft' ? (
              <Popconfirm
                title={t('meetingNotes.finalizeConfirm')}
                okText={t('meetingNotes.finalizeLabel')}
                cancelText={t('meetingNotes.cancelLabel')}
                onConfirm={() => void handleFinalize(record)}
              >
                <Button size="small">{t('meetingNotes.finalizeLabel')}</Button>
              </Popconfirm>
            ) : null}
            <Button
              size="small"
              loading={exportLoading === record.id}
              onClick={() => void handleExport(record)}
            >
              {t('meetingNotes.exportLabel')}
            </Button>
            <Popconfirm
              title={t('meetingNotes.deleteConfirm')}
              okText={t('meetingNotes.deleteLabel')}
              cancelText={t('meetingNotes.cancelLabel')}
              onConfirm={() => void handleDelete(record)}
            >
              <Button size="small" danger>
                {t('meetingNotes.deleteLabel')}
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [t, openEdit, openConclusion, handleFinalize, handleDelete, handleExport, exportLoading],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Select<StatusFilter>
          value={status ?? 'all'}
          onChange={(value) => {
            setStatus(value === 'all' ? undefined : value);
            setPage(1);
          }}
          options={[
            { value: 'all', label: t('meetingNotes.filter.allStatus') },
            { value: 'draft', label: t('meetingNotes.status.draft') },
            { value: 'final', label: t('meetingNotes.status.final') },
          ]}
          style={{ minWidth: 150 }}
          aria-label={t('meetingNotes.filter.status')}
        />
        <Space size="small">
          <Switch
            checked={mine}
            onChange={(checked) => {
              setMine(checked);
              setPage(1);
            }}
            aria-label={t('meetingNotes.filter.mine')}
          />
          <Typography.Text>{t('meetingNotes.filter.mine')}</Typography.Text>
        </Space>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('meetingNotes.refreshLabel')}
        </Button>
        <Button type="primary" onClick={openCreate}>
          {t('meetingNotes.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<MeetingNote>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1000 }}
          locale={{ emptyText: <Empty description={t('meetingNotes.empty')} /> }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      )}

      <MeetingNoteEditor
        open={editorOpen}
        note={editing}
        onClose={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onSaved={() => {
          setEditorOpen(false);
          setEditing(null);
          void load();
        }}
        onChanged={() => void load()}
        onExport={(note) => void handleExport(note)}
      />

      <ConclusionPanel
        open={conclusionOpen}
        note={conclusionNote}
        onClose={() => {
          setConclusionOpen(false);
          setConclusionNote(null);
        }}
      />

      <Modal
        open={!!exporting}
        title={t('meetingNotes.exportTitle')}
        onCancel={() => setExporting(null)}
        width={820}
        footer={
          <Space>
            <Button onClick={() => void handleCopy()}>{t('meetingNotes.exportCopy')}</Button>
            <Button type="primary" onClick={handleDownload}>
              {t('meetingNotes.exportDownload')}
            </Button>
            <Button onClick={() => setExporting(null)}>{t('meetingNotes.closeLabel')}</Button>
          </Space>
        }
      >
        <Input.TextArea value={exporting?.content ?? ''} readOnly rows={18} />
      </Modal>
    </Space>
  );
}
