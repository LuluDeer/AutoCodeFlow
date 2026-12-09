/**
 * R310：全局会话级免审授权盘点页（ADMIN 只读，零写入口）。
 *
 * 数据源：`GET /agent/grants`（R309 只读面）。页面只做汇总卡 + 筛选 + 服务端
 * 分页的只读盘点；不出现指纹 / 参数摘要 / 原因 / 撤销按钮——撤销动作仍归
 * 会话详情的审批 tab（SessionGrantsPanel）。
 *
 * 状态口径：
 * · 首屏加载 → 骨架；请求失败且无旧数据 → Result + 重试；刷新失败保留旧表格，
 *   不把旧数据当成成功态；
 * · 筛选 / 分页全量落 URL（useUrlStateSync），Back/Forward 可回放；非法数字
 *   经 utils/pageSize 回落默认值，不崩；
 * · 竞态：复用 utils/raceGuard 的单调序号守卫，过期响应不得覆盖新响应；
 * · 时间格式化统一走 utils/timeFormat 的 formatDateTime。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert, Button, Empty, Input, Result, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import {
  agentApi,
  type AgentGrantInventoryItem,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { agentSessionUrl } from '../utils/agentSessionUrl';
import { formatDateTime } from '../utils/timeFormat';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { useRaceGuard } from '../utils/raceGuard';
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import PageSkeleton from '../components/PageSkeleton';
import '../i18n';

const { Text } = Typography;

/** 24h 窗口（与后端 summary.expiringSoon 同口径）：到期时刻落在未来 0..24h 内标 warning。 */
const EXPIRE_WINDOW_MS = 24 * 60 * 60 * 1000;

function within24h(iso: string): boolean {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  const diff = ts - Date.now();
  return diff >= 0 && diff <= EXPIRE_WINDOW_MS;
}

/** 发起人存储形如 `user:alice`：展示剥前缀，原值放 Tooltip 兜底。 */
function displayCreator(value: string | null): { display: string; raw: string | null } {
  if (!value) return { display: '—', raw: null };
  const display = value.startsWith('user:') ? value.slice('user:'.length) : value;
  return { display: display || '—', raw: value };
}

export default function AgentGrantsPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();

  // ── URL 受控状态：page / pageSize / username / toolName，缺省回落默认 ──────
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() => parsePageSize(searchParams.get('pageSize')));
  const [username, setUsername] = useState<string | undefined>(() => searchParams.get('username') || undefined);
  const [toolName, setToolName] = useState<string | undefined>(() => searchParams.get('toolName') || undefined);

  useUrlStateSync(
    { page, pageSize, username, toolName },
    { page: 1, pageSize: DEFAULT_PAGE_SIZE, username: undefined, toolName: undefined },
    {
      page: (v) => setPage(parsePage(v)),
      pageSize: (v) => setPageSize(parsePageSize(v)),
      username: (v) => setUsername(v || undefined),
      toolName: (v) => setToolName(v || undefined),
    },
  );

  // 筛选草稿：键入不直接进 URL；查询 / 回车才提交并回第 1 页。
  const [usernameDraft, setUsernameDraft] = useState(username ?? '');
  const [toolNameDraft, setToolNameDraft] = useState(toolName ?? '');
  useEffect(() => { setUsernameDraft(username ?? ''); }, [username]);
  useEffect(() => { setToolNameDraft(toolName ?? ''); }, [toolName]);

  // ── 拉数状态：loading / error / data 三态；失败保留旧 data，不当成功 ────────
  const raceGuard = useRaceGuard();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [data, setData] = useState<AgentGrantInventoryResponse | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    try {
      const res = await agentApi.getAgentGrantInventory({
        page,
        pageSize,
        ...(username ? { username } : {}),
        ...(toolName ? { toolName } : {}),
      });
      if (!raceGuard.isLatest(seq)) return; // 过期响应：丢弃，不覆盖更新的结果
      setData(res);
      setError(null);
    } catch (err) {
      if (!raceGuard.isLatest(seq)) return;
      setError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [raceGuard, page, pageSize, username, toolName]);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const handleSearch = () => {
    const nextUsername = usernameDraft.trim();
    const nextToolName = toolNameDraft.trim();
    setUsername(nextUsername || undefined);
    setToolName(nextToolName || undefined);
    setPage(1);
  };

  const handleReset = () => {
    setUsernameDraft('');
    setToolNameDraft('');
    setUsername(undefined);
    setToolName(undefined);
    // 重置不动 pageSize（任务口径：只清过滤与页码）。
    setPage(1);
  };

  const summary = data?.summary;
  const cards: Array<{ key: string; label: string; value: number }> = [
    { key: 'total', label: t('agents.grantInventory.card.total'), value: summary?.total ?? 0 },
    { key: 'current', label: t('agents.grantInventory.card.current'), value: summary?.current ?? 0 },
    { key: 'stale', label: t('agents.grantInventory.card.stale'), value: summary?.stale ?? 0 },
    { key: 'expiringSoon', label: t('agents.grantInventory.card.expiringSoon'), value: summary?.expiringSoon ?? 0 },
  ];

  const columns: ColumnsType<AgentGrantInventoryItem> = [
    {
      title: t('agents.grantInventory.col.session'),
      key: 'session',
      width: 240,
      render: (_, row) => {
        const title = row.sessionTitle?.trim() || row.sessionId.slice(0, 8);
        const href = agentSessionUrl(row.sessionId, { tab: 'approvals' });
        return (
          <Link to={href}>
            <div style={{ minWidth: 0 }}>
              <Text ellipsis={{ tooltip: row.sessionTitle || undefined }} style={{ display: 'block' }}>
                {title}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>{row.sessionId.slice(0, 8)}</Text>
            </div>
          </Link>
        );
      },
    },
    {
      title: t('agents.grantInventory.col.createdBy'),
      dataIndex: 'sessionCreatedBy',
      width: 160,
      render: (value: string | null) => {
        const { display, raw } = displayCreator(value);
        if (!raw) return <Text type="secondary">—</Text>;
        return <Tooltip title={raw}><Text>{display}</Text></Tooltip>;
      },
    },
    {
      title: t('agents.grantInventory.col.tool'),
      dataIndex: 'toolName',
      width: 180,
      render: (toolName: string) => <Text code>{toolName}</Text>,
    },
    {
      title: t('agents.grantInventory.col.policyState'),
      key: 'policyState',
      width: 170,
      render: (_, row) => {
        const state = row.policyState;
        const tone = state === 'current' ? 'green' : state === 'stale' ? 'orange' : 'default';
        const label = state === 'current'
          ? t('agents.grantInventory.policy.current')
          : state === 'stale'
            ? t('agents.grantInventory.policy.stale')
            : t('agents.grantInventory.policy.unknown');
        return (
          <Space size={4} wrap>
            <Tag color={tone}>{label}</Tag>
            {row.usable === false && <Tag>{t('agents.grantInventory.usableFalse')}</Tag>}
          </Space>
        );
      },
    },
    {
      title: t('agents.grantInventory.col.expiresAt'),
      dataIndex: 'expiresAt',
      width: 180,
      render: (value: string | null) => {
        if (!value) return <Text type="secondary">—</Text>;
        return <Text type={within24h(value) ? 'warning' : undefined}>{formatDateTime(value)}</Text>;
      },
    },
    {
      title: t('agents.grantInventory.col.decidedBy'),
      dataIndex: 'decidedBy',
      width: 140,
      render: (value: string | null) => value ?? '—',
    },
    {
      title: t('agents.grantInventory.col.action'),
      key: 'action',
      width: 110,
      render: (_, row) => (
        <Link to={agentSessionUrl(row.sessionId, { tab: 'approvals' })}>
          {t('agents.grantInventory.viewSession')}
        </Link>
      ),
    },
  ];

  // 首拍失败且无旧数据：整页错误态 + 重试；刷新在途 / 刷新失败保留旧表格。
  if (error && !data) {
    return (
      <div className="cx-page">
        <Result
          status="error"
          title={t('agents.grantInventory.error.title')}
          extra={(
            <Button type="primary" onClick={() => setReloadToken((n) => n + 1)}>
              {t('agents.grantInventory.error.retry')}
            </Button>
          )}
        />
      </div>
    );
  }

  return (
    <div className="cx-page">
      <div className="cx-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Text type="secondary">{t('agents.grantInventory.description')}</Text>
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => setReloadToken((n) => n + 1)}
        >
          {t('agents.grantInventory.refresh')}
        </Button>
      </div>

      {(summary?.unknown ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 12 }}
          title={t('agents.grantInventory.unknownWarning')}
        />
      )}

      <div className="cx-grid" style={{ marginTop: 12 }}>
        {cards.map((card) => (
          <div key={card.key} className="cx-kpi cx-col-3">
            <div className="cx-kpi-label"><span>{card.label}</span></div>
            <div className="cx-kpi-value"><span className="ui09-kpi-stat">{card.value}</span></div>
          </div>
        ))}
      </div>

      <section className="cx-card cx-res-panel">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSearch();
          }}
        >
          <div className="cx-toolbar-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Input
              placeholder={t('agents.grantInventory.filter.usernamePlaceholder')}
              value={usernameDraft}
              allowClear
              style={{ width: 220, maxWidth: '100%' }}
              onChange={(e) => setUsernameDraft(e.target.value)}
            />
            <Input
              placeholder={t('agents.grantInventory.filter.toolNamePlaceholder')}
              value={toolNameDraft}
              allowClear
              style={{ width: 220, maxWidth: '100%' }}
              onChange={(e) => setToolNameDraft(e.target.value)}
            />
            <Button type="primary" htmlType="submit">{t('agents.grantInventory.filter.search')}</Button>
            <Button onClick={handleReset}>{t('agents.grantInventory.filter.reset')}</Button>
          </div>
        </form>

        <div className="cx-card-body cx-card-body--table">
          {loading && !data ? (
            <PageSkeleton variant="table" rows={6} />
          ) : (
          <Table<AgentGrantInventoryItem>
            rowKey="approvalKey"
            size="middle"
            loading={loading}
            dataSource={data?.items ?? []}
            columns={columns}
            scroll={{ x: 1100 }}
            pagination={{
              current: page,
              pageSize,
              total: data?.total ?? 0,
              showSizeChanger: true,
              pageSizeOptions: [20, 50, 100],
              showTotal: (count) => t('agents.grantInventory.count', { count }),
              onChange: (nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPageSize(parsePageSize(nextPageSize));
                  setPage(1);
                } else {
                  setPage(parsePage(nextPage));
                }
              },
            }}
            locale={{
              emptyText: (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('agents.grantInventory.empty')} />
              ),
            }}
          />
          )}
        </div>
      </section>
    </div>
  );
}
