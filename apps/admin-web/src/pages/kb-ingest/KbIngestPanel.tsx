/**
 * W6-7：知识库网页导入面板（URL 输入 + 来源列表 + 重同步 / 删除）。
 *
 * 数据只来自 `/api/kb-docs/sources`（后端按当前 JWT 用户隔离来源行）；
 * 越权 / 不存在由后端统一 404，页面统一 showApiError。文案走 i18n（unit `kbIngest`）。
 *
 * 「打开文档」跳知识库列表页：知识库页目前不支持按 docId 深链，故这里给入口
 * 而不是伪造一个会被忽略的 query 参数（后者会让用户以为已定位到具体文档）。
 */
import { useCallback, useEffect, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Checkbox,
  Empty,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { kbIngestApi, type KbSource, type KbSourceStatus } from '../../api/kbIngest';

/** 状态 → Tag 颜色（pending 中性、ready 成功、failed 失败）。 */
const STATUS_COLOR: Record<KbSourceStatus, string> = {
  pending: 'default',
  ready: 'green',
  failed: 'red',
};

type StatusFilter = KbSourceStatus | 'all';

export default function KbIngestPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);

  const [rows, setRows] = useState<KbSource[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [status, setStatus] = useState<StatusFilter>('all');

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [importing, setImporting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [purgeDoc, setPurgeDoc] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await kbIngestApi.listSources(
          status === 'all' ? undefined : { status },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setLoadError(err);
        showApiError(err, t('kbIngest.loadFailed'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [status, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleImport = useCallback(async () => {
    const target = url.trim();
    if (!target) return;
    setImporting(true);
    try {
      const result = await kbIngestApi.ingest({
        url: target,
        title: title.trim() || undefined,
      });
      // changed=false：内容指纹未变，只刷新了抓取时间（不产生新版本）。
      message.success(
        result.changed ? t('kbIngest.importSuccess') : t('kbIngest.importUnchanged'),
      );
      setUrl('');
      setTitle('');
      await load();
    } catch (err: unknown) {
      // 抓取失败已在后端写进来源行（failed + errorMessage），列表会显示原因；
      // 这里仍要弹一次，否则用户只看到"没反应"。
      showApiError(err, t('kbIngest.loadFailed'));
      await load();
    } finally {
      setImporting(false);
    }
  }, [url, title, load, t]);

  const handleResync = useCallback(
    async (row: KbSource) => {
      setBusyId(row.id);
      try {
        const result = await kbIngestApi.resync(row.id);
        message.success(
          result.changed ? t('kbIngest.resyncSuccess') : t('kbIngest.importUnchanged'),
        );
        await load();
      } catch (err: unknown) {
        showApiError(err, t('kbIngest.loadFailed'));
        await load();
      } finally {
        setBusyId(null);
      }
    },
    [load, t],
  );

  const handleDelete = useCallback(
    async (row: KbSource) => {
      setBusyId(row.id);
      try {
        await kbIngestApi.remove(row.id, admin && purgeDoc);
        message.success(t('kbIngest.deleteSuccess'));
        setPurgeDoc(false);
        await load();
      } catch (err: unknown) {
        showApiError(err, t('kbIngest.loadFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [admin, purgeDoc, load, t],
  );

  const columns: ColumnsType<KbSource> = [
    {
      title: t('kbIngest.column.url'),
      dataIndex: 'url',
      key: 'url',
      render: (_value: string, row: KbSource) => (
        <Space orientation="vertical" size={0} style={{ minWidth: 0 }}>
          <Typography.Text strong ellipsis={{ tooltip: row.url }} style={{ maxWidth: 420 }}>
            {row.title || row.url}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis={{ tooltip: row.url }} style={{ maxWidth: 420 }}>
            {row.url}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('kbIngest.column.status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (value: KbSourceStatus) => (
        <Tag color={STATUS_COLOR[value]}>{t(`kbIngest.status.${value}`)}</Tag>
      ),
    },
    {
      title: t('kbIngest.column.lastFetchedAt'),
      dataIndex: 'lastFetchedAt',
      key: 'lastFetchedAt',
      width: 180,
      render: (value: string | null) =>
        value ? formatDateTime(value) : t('kbIngest.neverFetched'),
    },
    {
      title: t('kbIngest.column.error'),
      dataIndex: 'errorMessage',
      key: 'errorMessage',
      render: (value: string | null) =>
        value ? (
          <Typography.Text type="danger" style={{ fontSize: 12 }}>
            {value}
          </Typography.Text>
        ) : (
          '—'
        ),
    },
    {
      title: t('kbIngest.column.actions'),
      key: 'actions',
      width: 260,
      render: (_value: unknown, row: KbSource) => (
        <Space size={4} wrap>
          <Button
            size="small"
            loading={busyId === row.id}
            onClick={() => void handleResync(row)}
          >
            {t('kbIngest.resyncLabel')}
          </Button>
          <Popconfirm
            title={t('kbIngest.deleteConfirm')}
            okText={t('kbIngest.confirmDeleteLabel')}
            cancelText={t('kbIngest.cancelLabel')}
            onConfirm={() => void handleDelete(row)}
          >
            <Button size="small" danger loading={busyId === row.id}>
              {t('kbIngest.deleteLabel')}
            </Button>
          </Popconfirm>
          {row.docId && (
            <Link to="/knowledge-base">
              <Button
                size="small"
                type="link"
                title={t('kbIngest.docIdTooltip', { id: row.docId })}
              >
                {t('kbIngest.openDocLabel')}
              </Button>
            </Link>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Input
          style={{ width: 420 }}
          placeholder={t('kbIngest.urlPlaceholder')}
          aria-label={t('kbIngest.urlLabel')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onPressEnter={() => void handleImport()}
        />
        <Input
          style={{ width: 220 }}
          placeholder={t('kbIngest.titlePlaceholder')}
          aria-label={t('kbIngest.titleLabel')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button type="primary" loading={importing} onClick={() => void handleImport()}>
          {importing ? t('kbIngest.importing') : t('kbIngest.importLabel')}
        </Button>
        <Select<StatusFilter>
          style={{ width: 150 }}
          aria-label={t('kbIngest.statusFilter')}
          value={status}
          onChange={(next) => setStatus(next)}
          options={[
            { value: 'all', label: t('kbIngest.status.all') },
            { value: 'pending', label: t('kbIngest.status.pending') },
            { value: 'ready', label: t('kbIngest.status.ready') },
            { value: 'failed', label: t('kbIngest.status.failed') },
          ]}
        />
        {admin && (
          <Checkbox checked={purgeDoc} onChange={(e) => setPurgeDoc(e.target.checked)}>
            {t('kbIngest.purgeLabel')}
          </Checkbox>
        )}
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} title={t('kbIngest.loadFailed')} />
      ) : (
        <Table<KbSource>
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          locale={{ emptyText: <Empty description={t('kbIngest.empty')} /> }}
          pagination={false}
        />
      )}
    </Space>
  );
}
