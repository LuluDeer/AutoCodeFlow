/**
 * 员工详情「会话归档」Tab（只读）。
 *
 * 数据来自 GET /employee-session-archives?employeeId=：线程短 id / 确定性摘要 /
 * 归档时间，支持分页；点行内按钮开抽屉，再从 GET /:id 读取摘要全文。
 * 可见面由后端决定（本人 / ADMIN）；403 只渲染「无权查看」，不伪造数据。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Empty, Space, Table, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  getSessionArchive,
  listSessionArchives,
  type EmployeeSessionArchiveDto,
} from '../../api/session-archives';
import StateError from '../../components/StateError';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';

const { Text } = Typography;
const PAGE_SIZE = 20;
type LoadState = 'loading' | 'ready' | 'error';

/** client 拦截器把 HTTP 状态码挂在 reject 值的 `__status` 上。 */
function isForbiddenError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const value = error as { __status?: unknown; response?: { status?: unknown } };
  return (value.__status ?? value.response?.status) === 403;
}

/** UUID 短码：首 8 + 末 4，完整值放 Tooltip。 */
function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export default function EmployeeSessionArchivesPanel({ employeeId }: { employeeId: string }) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();
  const detailGuard = useRaceGuard();
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [rows, setRows] = useState<EmployeeSessionArchiveDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmployeeSessionArchiveDto | null>(null);
  const [detailState, setDetailState] = useState<LoadState>('loading');
  const [detailError, setDetailError] = useState<unknown>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  const load = useCallback(
    async (targetPage: number) => {
      const seq = raceGuard.next();
      setState('loading');
      setLoadError(null);
      try {
        const result = await listSessionArchives({
          employeeId,
          page: targetPage,
          pageSize: PAGE_SIZE,
        });
        if (!raceGuard.isLatest(seq)) return;
        setRows(result.data ?? []);
        setTotal(result.total ?? 0);
        setState('ready');
      } catch (err: unknown) {
        if (!raceGuard.isLatest(seq)) return;
        setLoadError(err);
        setState('error');
      }
    },
    [employeeId, raceGuard],
  );

  useEffect(() => {
    void load(page);
  }, [load, page, reloadKey]);

  useEffect(() => {
    if (!selectedId) return;
    const seq = detailGuard.next();
    setDetailState('loading');
    setDetailError(null);
    setDetail(null);
    void (async () => {
      try {
        const result = await getSessionArchive(selectedId);
        if (!detailGuard.isLatest(seq)) return;
        setDetail(result);
        setDetailState('ready');
      } catch (err: unknown) {
        if (!detailGuard.isLatest(seq)) return;
        setDetailError(err);
        setDetailState('error');
      }
    })();
  }, [selectedId, detailGuard, detailReloadKey]);

  const retry = () => setReloadKey((key) => key + 1);
  const closeDetail = () => {
    setSelectedId(null);
    setDetail(null);
  };

  const columns: TableProps<EmployeeSessionArchiveDto>['columns'] = [
    {
      title: t('empDetail.archives.col.threadId'),
      key: 'threadId',
      width: 160,
      render: (_: unknown, row: EmployeeSessionArchiveDto) => (
        <Tooltip title={row.threadId}>
          <span data-testid="archive-thread-id">{shortId(row.threadId)}</span>
        </Tooltip>
      ),
    },
    {
      title: t('empDetail.archives.col.summary'),
      key: 'summary',
      ellipsis: true,
      render: (_: unknown, row: EmployeeSessionArchiveDto) => (
        <Tooltip title={row.summary}>
          <Text ellipsis data-testid="archive-summary">
            {row.summary}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: t('empDetail.archives.col.archivedAt'),
      key: 'archivedAt',
      width: 180,
      render: (_: unknown, row: EmployeeSessionArchiveDto) => (
        <span data-testid="archive-archived-at">{formatDateTime(row.archivedAt)}</span>
      ),
    },
    {
      title: t('empDetail.archives.col.actions'),
      key: 'actions',
      width: 120,
      render: (_: unknown, row: EmployeeSessionArchiveDto) => (
        <Button
          type="link"
          size="small"
          data-testid="archive-open-detail"
          onClick={() => setSelectedId(row.id)}
        >
          {t('empDetail.archives.openDetail')}
        </Button>
      ),
    },
  ];

  const detailBody = () => {
    if (detailState === 'loading') {
      return (
        <div role="status" data-testid="archive-detail-loading" style={{ padding: 16 }}>
          {t('empDetail.archives.detailLoading')}
        </div>
      );
    }
    if (detailState === 'error') {
      return (
        <StateError
          error={detailError}
          title={t('empDetail.archives.detailLoadFail')}
          onRetry={() => setDetailReloadKey((key) => key + 1)}
        />
      );
    }
    return (
      <pre
        data-testid="archive-detail-summary"
        style={{
          whiteSpace: 'pre-wrap',
          margin: 0,
          wordBreak: 'break-word',
          overflowWrap: 'break-word',
        }}
      >
        {detail?.summary ?? ''}
      </pre>
    );
  };

  if (state === 'loading') {
    return (
      <div className="emp-detail-tab-stack" data-testid="emp-tab-archives">
        <div role="status" data-testid="archives-loading" style={{ padding: 24 }}>
          {t('empDetail.archives.loading')}
        </div>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="emp-detail-tab-stack" data-testid="emp-tab-archives">
        {isForbiddenError(loadError) ? (
          <div data-testid="archives-forbidden">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('empDetail.archives.noAccess')}
            />
          </div>
        ) : (
          <StateError
            error={loadError}
            title={t('empDetail.archives.loadFail')}
            onRetry={retry}
          />
        )}
      </div>
    );
  }

  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-archives">
      <Space style={{ marginBottom: 12 }} wrap>
        <Text type="secondary">{t('empDetail.archives.desc')}</Text>
        <Button data-testid="archives-refresh" onClick={retry}>
          {t('empDetail.archives.refresh')}
        </Button>
      </Space>

      <Table<EmployeeSessionArchiveDto>
        data-testid="archives-table"
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (value) => t('empDetail.archives.total', { total: value }),
          onChange: setPage,
        }}
        locale={{
          emptyText: (
            <div data-testid="archives-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('empDetail.archives.empty')}
              />
            </div>
          ),
        }}
      />

      <Drawer
        title={t('empDetail.archives.detailTitle')}
        open={selectedId !== null}
        onClose={closeDetail}
        size={560}
        destroyOnHidden
      >
        {detailBody()}
      </Drawer>
    </div>
  );
}
