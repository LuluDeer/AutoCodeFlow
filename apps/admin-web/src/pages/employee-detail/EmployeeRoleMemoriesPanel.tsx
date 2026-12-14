/**
 * 员工详情「岗位共享记忆」Tab（只读）。
 *
 * 数据来自 GET /employees/:id/memories/role：内容 / 敏感级 / 创建时间，
 * 支持 q 搜索与分页。三态（loading / ready / error）在面板内闭环；
 * 403 由后端权限决定，前端只渲染「无权查看」态，不按本地角色伪造列表。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Input, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { listRoleMemories, type MemoryResponseDto } from '../../api/memories';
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

/** 敏感级 → 词条；逐分支字面量调用，避免动态 t(key) 触发 i18n 缺键守卫。 */
function sensitivityLabel(
  t: (key: string) => string,
  value: MemoryResponseDto['sensitivity'],
): string {
  switch (value) {
    case 'public':
      return t('empDetail.roleMemories.sensitivity.public');
    case 'sensitive':
      return t('empDetail.roleMemories.sensitivity.sensitive');
    default:
      return t('empDetail.roleMemories.sensitivity.internal');
  }
}

function sensitivityColor(value: MemoryResponseDto['sensitivity']): string {
  if (value === 'public') return 'green';
  if (value === 'sensitive') return 'red';
  return 'blue';
}

export default function EmployeeRoleMemoriesPanel({ employeeId }: { employeeId: string }) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [rows, setRows] = useState<MemoryResponseDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(
    async (targetPage: number, targetQuery: string) => {
      const seq = raceGuard.next();
      setState('loading');
      setLoadError(null);
      try {
        const result = await listRoleMemories(employeeId, {
          ...(targetQuery ? { q: targetQuery } : {}),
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
    void load(page, query);
  }, [load, page, query, reloadKey]);

  const applySearch = () => {
    setQuery(draft.trim());
    setPage(1);
    setReloadKey((key) => key + 1);
  };

  const retry = () => setReloadKey((key) => key + 1);

  const columns: TableProps<MemoryResponseDto>['columns'] = [
    {
      title: t('empDetail.roleMemories.col.content'),
      key: 'content',
      ellipsis: true,
      render: (_: unknown, row: MemoryResponseDto) => (
        <Tooltip title={row.content}>
          <Text ellipsis data-testid="role-memories-content">
            {row.content}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: t('empDetail.roleMemories.col.sensitivity'),
      key: 'sensitivity',
      width: 120,
      render: (_: unknown, row: MemoryResponseDto) => (
        <Tag color={sensitivityColor(row.sensitivity)} data-testid="role-memories-sensitivity">
          {sensitivityLabel(t, row.sensitivity)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.roleMemories.col.createdAt'),
      key: 'createdAt',
      width: 180,
      render: (_: unknown, row: MemoryResponseDto) => (
        <span data-testid="role-memories-created-at">{formatDateTime(row.createdAt)}</span>
      ),
    },
  ];

  if (state === 'loading') {
    return (
      <div className="emp-detail-tab-stack" data-testid="emp-tab-role-memories">
        <div role="status" data-testid="role-memories-loading" style={{ padding: 24 }}>
          {t('empDetail.roleMemories.loading')}
        </div>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="emp-detail-tab-stack" data-testid="emp-tab-role-memories">
        {isForbiddenError(loadError) ? (
          <div data-testid="role-memories-forbidden">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('empDetail.roleMemories.noAccess')}
            />
          </div>
        ) : (
          <StateError
            error={loadError}
            title={t('empDetail.roleMemories.loadFail')}
            onRetry={retry}
          />
        )}
      </div>
    );
  }

  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-role-memories">
      <Space style={{ marginBottom: 12 }} wrap>
        <Text type="secondary">{t('empDetail.roleMemories.desc')}</Text>
        <Input
          allowClear
          value={draft}
          placeholder={t('empDetail.roleMemories.searchPlaceholder')}
          data-testid="role-memories-search"
          onChange={(event) => setDraft(event.target.value)}
          onPressEnter={applySearch}
          style={{ width: 240 }}
        />
        <Button data-testid="role-memories-search-button" onClick={applySearch}>
          {t('empDetail.roleMemories.search')}
        </Button>
        <Button
          data-testid="role-memories-refresh"
          onClick={retry}
        >
          {t('empDetail.roleMemories.refresh')}
        </Button>
      </Space>

      <Table<MemoryResponseDto>
        data-testid="role-memories-table"
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (value) => t('empDetail.roleMemories.total', { total: value }),
          onChange: setPage,
        }}
        locale={{
          emptyText: (
            <div data-testid="role-memories-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('empDetail.roleMemories.empty')}
              />
            </div>
          ),
        }}
      />
    </div>
  );
}
