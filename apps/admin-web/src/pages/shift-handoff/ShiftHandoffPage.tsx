/**
 * W6-2 班次交接页面（/shift-handoff）。
 *
 * 三段：列表（状态 / 团队 / 只看与我相关 + 分页）、新建（自动预览快照）、
 * 详情抽屉（快照分区 + 发布 / 接收）。
 *
 * 契约口径：归属与鉴权全部由后端收口（越权读改 404、非接班人 ack 403），页面
 * 只按同一判据决定展示哪些按钮；所有可见文案走 i18n（unit shiftHandoff）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, Empty, Input, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { useAuthStore, isAdminUser } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { shiftHandoffsApi } from '../../api/shiftHandoff';
import type { ShiftHandoffStatus, ShiftHandoffView } from './types';
import CreateHandoffModal from './CreateHandoffModal';
import HandoffDetailDrawer from './HandoffDetailDrawer';
import { STATUS_COLOR, STATUS_OPTIONS, statusLabel } from './labels';

const { Text } = Typography;
const PAGE_SIZE = 20;

type LoadState = 'loading' | 'ready' | 'error';

export default function ShiftHandoffPage() {
  const { t } = useTranslation();
  const me = useAuthStore((state) => state.user);
  const admin = isAdminUser(me);
  const currentUserId = me ? String(me.id) : '';

  const [rows, setRows] = useState<ShiftHandoffView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<ShiftHandoffStatus | 'all'>('all');
  const [teamKey, setTeamKey] = useState('');
  const [teamKeyApplied, setTeamKeyApplied] = useState('');
  const [mine, setMine] = useState(false);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selected, setSelected] = useState<ShiftHandoffView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setLoadError(null);
      try {
        const result = await shiftHandoffsApi.list({
          ...(status === 'all' ? {} : { status }),
          ...(teamKeyApplied ? { teamKey: teamKeyApplied } : {}),
          ...(mine ? { mine: true } : {}),
          page,
          pageSize: PAGE_SIZE,
        });
        if (signal?.aborted) return;
        setRows(result.items);
        setTotal(result.total);
        setState('ready');
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
        setState('error');
        showApiError(error, t('shiftHandoff.loadFailed'));
      }
    },
    [status, teamKeyApplied, mine, page, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openDetail = useCallback(
    async (row: ShiftHandoffView) => {
      setSelected(row);
      setDrawerOpen(true);
      setDetailLoading(true);
      try {
        setSelected(await shiftHandoffsApi.get(row.id));
      } catch (error: unknown) {
        // 列表行已是契约内完整字段，详情刷新失败仍可查看。
        showApiError(error, t('shiftHandoff.detail.loadFail'));
      } finally {
        setDetailLoading(false);
      }
    },
    [t],
  );

  const columns: ColumnsType<ShiftHandoffView> = [
    {
      title: t('shiftHandoff.column.shift'),
      dataIndex: 'shiftLabel',
      render: (value: string, row) => (
        <Space orientation="vertical" size={0}>
          <span>{value}</span>
          {row.teamKey ? <Tag>{row.teamKey}</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('shiftHandoff.column.status'),
      dataIndex: 'status',
      width: 110,
      render: (value: ShiftHandoffStatus) => (
        <Tag color={STATUS_COLOR[value]}>{statusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('shiftHandoff.column.handoffAt'),
      dataIndex: 'handoffAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('shiftHandoff.column.from'),
      dataIndex: 'fromUserId',
      width: 100,
      render: (value: string) => `#${value}`,
    },
    {
      title: t('shiftHandoff.column.to'),
      dataIndex: 'toUserId',
      width: 120,
      render: (value: string | null) =>
        value ? `#${value}` : <Text type="secondary">{t('shiftHandoff.unassigned')}</Text>,
    },
    {
      title: t('shiftHandoff.column.snapshot'),
      key: 'snapshot',
      width: 280,
      render: (_, row) => (
        <Space size={4} wrap>
          <Tag>
            {t('shiftHandoff.snapshot.tasks', { count: row.context?.openTasks?.count ?? 0 })}
          </Tag>
          <Tag>
            {t('shiftHandoff.snapshot.approvals', {
              count: row.context?.pendingApprovals?.count ?? 0,
            })}
          </Tag>
          <Tag>
            {t('shiftHandoff.snapshot.sessions', {
              count: row.context?.activeSessions?.count ?? 0,
            })}
          </Tag>
          {(row.context?.degraded?.length ?? 0) > 0 ? <Tag color="warning">!</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('shiftHandoff.column.actions'),
      key: 'actions',
      width: 100,
      render: (_, row) => (
        <Button size="small" onClick={() => void openDetail(row)}>
          {t('shiftHandoff.action.detail')}
        </Button>
      ),
    },
  ];

  return (
    <div data-testid="shift-handoff-page">
      <PageHeader
        title={t('shiftHandoff.title')}
        description={t('shiftHandoff.description')}
        extra={
          <Space wrap>
            <Button icon={<PlusOutlined />} type="primary" onClick={() => setCreateOpen(true)}>
              {t('shiftHandoff.form.createTitle')}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={state === 'loading'}
              onClick={() => void load()}
            >
              {t('shiftHandoff.refresh')}
            </Button>
          </Space>
        }
      />

      <Space wrap style={{ marginBottom: 16 }}>
        <Select<ShiftHandoffStatus | 'all'>
          aria-label={t('shiftHandoff.filter.status')}
          value={status}
          style={{ width: 150 }}
          onChange={(next) => {
            setStatus(next);
            setPage(1);
          }}
          options={[
            { value: 'all', label: t('shiftHandoff.filter.all') },
            ...STATUS_OPTIONS.map((item) => ({ value: item, label: statusLabel(t, item) })),
          ]}
        />
        <Input
          aria-label={t('shiftHandoff.filter.teamKey')}
          placeholder={t('shiftHandoff.filter.teamKeyPlaceholder')}
          value={teamKey}
          style={{ width: 200 }}
          onChange={(event) => setTeamKey(event.target.value)}
          onPressEnter={() => {
            setTeamKeyApplied(teamKey.trim());
            setPage(1);
          }}
        />
        <Button
          onClick={() => {
            setTeamKeyApplied(teamKey.trim());
            setPage(1);
          }}
        >
          {t('shiftHandoff.filter.apply')}
        </Button>
        <Checkbox
          checked={mine}
          onChange={(event) => {
            setMine(event.target.checked);
            setPage(1);
          }}
        >
          {t('shiftHandoff.filter.mine')}
        </Checkbox>
        <Button
          onClick={() => {
            setTeamKey('');
            setTeamKeyApplied('');
            setStatus('all');
            setMine(false);
            setPage(1);
          }}
        >
          {t('shiftHandoff.filter.reset')}
        </Button>
      </Space>

      {state === 'error' ? (
        <StateError
          error={loadError}
          title={t('shiftHandoff.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<ShiftHandoffView>
          rowKey="id"
          size="middle"
          columns={columns}
          dataSource={rows}
          loading={state === 'loading'}
          locale={{
            emptyText:
              state === 'loading' ? null : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('shiftHandoff.empty')} />
              ),
          }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (nextPage) => setPage(nextPage),
          }}
        />
      )}

      <CreateHandoffModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void load()}
      />

      <HandoffDetailDrawer
        open={drawerOpen}
        handoff={selected}
        loading={detailLoading}
        currentUserId={currentUserId}
        isAdmin={admin}
        onClose={() => setDrawerOpen(false)}
        onChanged={() => void load()}
      />
    </div>
  );
}
