// ALLOW: Wave 44–58 功能与测试集中本文件（AgentGrantsPage@L56 函数体 324 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * R310/R311：全局会话级免审授权盘点页（ADMIN）。R31 起提供行内撤销。
 *
 * 数据源：`GET /agent/grants`（R309 只读面）。页面做汇总卡 + 筛选 + 服务端
 * 分页盘点，并在操作列提供行内撤销（复用会话级撤销端点
 * `POST /agent/sessions/:id/grants/:approvalKey/revoke`，二次确认 + 可选原因）。
 * R34 起支持当前页多选后的批量撤销（无后端批量端点：逐项串行调同一撤销 API，
 * 逐条展示失败并可只重试失败项）；跨会话的授权治理仍由会话详情审批 tab 承担。
 *
 * 本文件只保留状态编排与三态装配；KPI 卡组、筛选区、表格列定义已外提至
 * `pages/agent-grants/`（size-caps 函数体上限）：
 * - `GrantKpiCards.tsx`：策略态筛选入口卡（可点 + 激活态 + aria-pressed）；
 * - `GrantFilters.tsx`：草稿输入 / 查询 / 重置 / 策略态 Tag；
 * - `GrantColumns.tsx`：表格列定义。
 *
 * 状态口径：
 * · 首屏加载 → 骨架；请求失败（有无旧数据同口径）→ Result + 重试；刷新在途
 *   保留旧表格，失败后立即切错误态，不把旧数据当成成功态；
 * · 筛选 / 分页全量落 URL（useUrlStateSync），Back/Forward 可回放；非法数字
 *   经 utils/pageSize 回落默认值，不崩；
 * · 竞态：复用 utils/raceGuard 的单调序号守卫，过期响应不得覆盖新响应。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty, Result, Space, Table, Tabs } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  agentApi,
  type AgentGrantInventoryItem,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { message } from '../utils/toast';
import { getErrMsg, showApiError } from '../utils/error';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { useRaceGuard } from '../utils/raceGuard';
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import { useIsMobile } from '../hooks/useIsMobile';
import { useListTableCompact } from './task-list/useListTableCompact';
import PageSkeleton from '../components/PageSkeleton';
import PageHeader from '../components/PageHeader';
import GrantKpiCards from './agent-grants/GrantKpiCards';
import GrantFilters from './agent-grants/GrantFilters';
import { buildGrantColumns } from './agent-grants/GrantColumns';
import AgentGrantsMobileList from './agent-grants/AgentGrantsMobileList';
import GrantBatchBar from './agent-grants/GrantBatchBar';
import GrantBatchResultAlert from './agent-grants/GrantBatchResultAlert';
import DurableApprovalsPanel from './agent-grants/DurableApprovalsPanel';
import { useGrantBatchRevoke } from './agent-grants/useGrantBatchRevoke';
import { normalizePolicyState, type PolicyState } from './agent-grants/shared';
import '../i18n';

/** 无数据时的稳定空数组（避免每次渲染新建数组导致批量 hook 依赖抖动）。 */
const EMPTY_GRANT_ITEMS: AgentGrantInventoryItem[] = [];

export default function AgentGrantsPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const [activeTab, setActiveTab] = useState<'session' | 'durable'>('session');
  const [searchParams] = useSearchParams();
  const isMobile = useIsMobile();
  // AR-389-02/03：<1440 收掉发起人/批准人列；≤768 改为移动卡片（全列）。
  const isCompactTable = useListTableCompact() && !isMobile;

  // ── URL 受控状态：page / pageSize / username / toolName / policyState，缺省回落默认 ──
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() => parsePageSize(searchParams.get('pageSize')));
  const [username, setUsername] = useState<string | undefined>(() => searchParams.get('username') || undefined);
  const [toolName, setToolName] = useState<string | undefined>(() => searchParams.get('toolName') || undefined);
  const [policyState, setPolicyState] = useState<PolicyState | undefined>(() => normalizePolicyState(searchParams.get('policyState')));

  useUrlStateSync(
    { page, pageSize, username, toolName, policyState },
    { page: 1, pageSize: DEFAULT_PAGE_SIZE, username: undefined, toolName: undefined, policyState: undefined },
    {
      page: (v) => setPage(parsePage(v)), pageSize: (v) => setPageSize(parsePageSize(v)),
      username: (v) => setUsername(v || undefined), toolName: (v) => setToolName(v || undefined),
      policyState: (v) => setPolicyState(normalizePolicyState(v)),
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
  const batch = useGrantBatchRevoke({
    items: data?.items ?? EMPTY_GRANT_ITEMS,
    scopeKey: JSON.stringify([page, pageSize, username ?? null, toolName ?? null, policyState ?? null]),
    onReload: () => setReloadToken((n) => n + 1),
  });
  const { pruneSelection } = batch;

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    try {
      const res = await agentApi.getAgentGrantInventory({
        page, pageSize, ...(username ? { username } : {}), ...(toolName ? { toolName } : {}), ...(policyState ? { policyState } : {}),
      });
      if (!raceGuard.isLatest(seq)) return; // 过期响应：丢弃，不覆盖更新的结果
      setData(res);
      pruneSelection(res.items);
      setError(null);
    } catch (err) {
      if (!raceGuard.isLatest(seq)) return;
      setError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [raceGuard, page, pageSize, username, toolName, policyState, pruneSelection]);

  // 切换策略态筛选时回第 1 页，保留 username/toolName；undefined = 回到全部。
  const applyPolicyState = useCallback((next: PolicyState | undefined) => {
    setPolicyState(next);
    setPage(1);
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const handleSearch = () => {
    setUsername(usernameDraft.trim() || undefined);
    setToolName(toolNameDraft.trim() || undefined);
    setPage(1);
  };

  const handleReset = () => {
    setUsernameDraft('');
    setToolNameDraft('');
    setUsername(undefined);
    setToolName(undefined);
    // 重置一并清策略态筛选：否则管理员点了重置仍只看 stale，易误判表里没数据。
    setPolicyState(undefined);
    // 重置不动 pageSize（任务口径：只清过滤与页码）。
    setPage(1);
  };

  // R314：导出当前已应用筛选下的 CSV（不带 page/pageSize）；blob 下载由浏览器承接，
  // 不跳页不改 URL。导出中 loading + 防重入；失败 toast 兜底。
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const result = await agentApi.downloadGrantInventoryCsv({
        ...(username ? { username } : {}),
        ...(toolName ? { toolName } : {}),
        ...(policyState ? { policyState } : {}),
      });
      if (result?.truncated) {
        message.warning(t('agents.grantInventory.exportTruncated', { limit: result.limit ?? 10000 }));
      }
    } catch {
      message.error(t('agents.grantInventory.exportFail'));
    } finally {
      setExporting(false);
    }
  };

  // R31 · 行内撤销。revokingRef 做同步防重（同一行重复 onOk / 连点只发一次请求），
  // revokingKeys 驱动逐行 loading + disabled。成功才 reload（KPI 随同一次拉数刷新）；
  // 任何失败（409 竞争 / 403 / 404 / 网络）都不乐观改行状态、不 reload，错误内联可见。
  const [revokingKeys, setRevokingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const revokingRef = useRef<Set<string>>(new Set());
  const [revokeError, setRevokeError] = useState<{
    approvalKey: string;
    toolName: string;
    message: string;
  } | null>(null);

  const handleRevoke = useCallback(async (row: AgentGrantInventoryItem, reason?: string) => {
    if (revokingRef.current.has(row.approvalKey)) return;
    const fallback = t('agents.grantInventory.revokeFailed');
    const fn = agentApi.revokeSessionGrant;
    if (typeof fn !== 'function') {
      // 测试替身 / 旧版本缺方法时也不抛到渲染层，按失败反馈且不改行状态。
      setRevokeError({ approvalKey: row.approvalKey, toolName: row.toolName, message: fallback });
      message.error(fallback);
      return;
    }
    revokingRef.current.add(row.approvalKey);
    setRevokingKeys(new Set(revokingRef.current));
    setRevokeError(null);
    try {
      await fn(row.sessionId, row.approvalKey, reason);
      message.success(t('agents.grantInventory.revokeOk', { tool: row.toolName }));
      setReloadToken((n) => n + 1);
    } catch (err: unknown) {
      setRevokeError({
        approvalKey: row.approvalKey,
        toolName: row.toolName,
        message: getErrMsg(err, fallback),
      });
      showApiError(err, fallback);
    } finally {
      revokingRef.current.delete(row.approvalKey);
      setRevokingKeys(new Set(revokingRef.current));
    }
  }, [t]);

  const summary = data?.summary;
  const hasFilter = Boolean(username || toolName || policyState);
  const fullColumns = buildGrantColumns(t, { onRevoke: handleRevoke, revokingKeys });
  const columns = isCompactTable ? buildGrantColumns(t, { compact: true, onRevoke: handleRevoke, revokingKeys }) : fullColumns;

  // 请求已结束但失败：整页错误态 + 重试；刷新在途才保留旧表格，失败后不再把旧数据当成功结果。
  if (activeTab === 'session' && error && !loading) {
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

  const sessionGrantsContent = (
    <>
      {(summary?.unknown ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 12 }}
          title={t('agents.grantInventory.unknownWarning')}
        />
      )}

      {revokeError && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setRevokeError(null)}
          style={{ marginTop: 12 }}
          data-testid="grant-revoke-error"
          title={t('agents.grantInventory.revokeErrorTitle', { tool: revokeError.toolName })}
          description={revokeError.message}
        />
      )}

      <GrantKpiCards summary={summary} policyState={policyState} onSelect={applyPolicyState} />

      <section className="cx-card cx-res-panel">
        <GrantFilters
          usernameDraft={usernameDraft}
          toolNameDraft={toolNameDraft}
          onUsernameDraft={setUsernameDraft}
          onToolNameDraft={setToolNameDraft}
          onSearch={handleSearch}
          onReset={handleReset}
          policyState={policyState}
          onClearPolicy={() => applyPolicyState(undefined)}
        />

        <div className="cx-card-body cx-card-body--table">
          <GrantBatchBar {...batch.barProps} />
          {batch.resultProps && <GrantBatchResultAlert {...batch.resultProps} />}
          {loading && !data ? (
            <PageSkeleton variant="table" rows={6} />
          ) : isMobile ? (
            <AgentGrantsMobileList
              rows={data?.items ?? []}
              columns={fullColumns}
              loading={loading}
              selection={batch.mobileSelection}
              emptyText={hasFilter
                ? t('agents.grantInventory.emptyFiltered')
                : t('agents.grantInventory.empty')}
            />
          ) : (
            <Table
              rowKey="approvalKey"
              rowSelection={batch.rowSelection}
              size="middle"
              loading={loading}
              dataSource={data?.items ?? []}
              columns={columns}
              scroll={{ x: isCompactTable ? 670 : 1100 }}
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
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={hasFilter
                      ? t('agents.grantInventory.emptyFiltered')
                      : t('agents.grantInventory.empty')}
                  />
                ),
              }}
            />
          )}
        </div>
      </section>
    </>
  );

  return (
    <div className="cx-page agent-grants-page">
      <PageHeader
        title={t('nav.agentGrants')}
        description={(
          <span data-testid="grant-toolbar-desc">{t('agents.grantInventory.description')}</span>
        )}
        extra={
          activeTab === 'session' ? (
            <Space wrap data-testid="grant-toolbar-actions">
              <Button
                icon={<DownloadOutlined />}
                loading={exporting}
                disabled={exporting}
                onClick={() => void handleExport()}
              >
                {t('agents.grantInventory.exportCsv')}
              </Button>
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => setReloadToken((n) => n + 1)}
              >
                {t('agents.grantInventory.refresh')}
              </Button>
            </Space>
          ) : null
        }
      />

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'session' | 'durable')}
        destroyOnHidden
        items={[
          {
            key: 'session',
            label: isEn ? 'Session Grants' : '会话授权记录',
            children: sessionGrantsContent,
          },
          {
            key: 'durable',
            label: isEn ? 'Durable Approvals' : '永久范围审批票据',
            children:
              activeTab === 'durable' ? (
                <DurableApprovalsPanel onChanged={() => setReloadToken((n) => n + 1)} />
              ) : null,
          },
        ]}
      />
    </div>
  );
}
