/**
 * R310/R311：全局会话级免审授权盘点页（ADMIN 只读，零写入口）。
 *
 * 数据源：`GET /agent/grants`（R309 只读面）。页面只做汇总卡 + 筛选 + 服务端
 * 分页的只读盘点；不出现指纹 / 参数摘要 / 原因 / 撤销按钮——撤销动作仍归
 * 会话详情的审批 tab（SessionGrantsPanel）。
 *
 * 本文件只保留状态编排与三态装配；KPI 卡组、筛选区、表格列定义已外提至
 * `pages/agent-grants/`（size-caps 函数体上限）：
 * - `GrantKpiCards.tsx`：策略态筛选入口卡（可点 + 激活态 + aria-pressed）；
 * - `GrantFilters.tsx`：草稿输入 / 查询 / 重置 / 策略态 Tag；
 * - `GrantColumns.tsx`：表格列定义。
 *
 * 状态口径：
 * · 首屏加载 → 骨架；请求失败且无旧数据 → Result + 重试；刷新失败保留旧表格，
 *   不把旧数据当成成功态；
 * · 筛选 / 分页全量落 URL（useUrlStateSync），Back/Forward 可回放；非法数字
 *   经 utils/pageSize 回落默认值，不崩；
 * · 竞态：复用 utils/raceGuard 的单调序号守卫，过期响应不得覆盖新响应。
 */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty, Result, Table, Typography } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  agentApi,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { message } from '../utils/toast';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { useRaceGuard } from '../utils/raceGuard';
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import { useIsMobile } from '../hooks/useIsMobile';
import { useListTableCompact } from './task-list/useListTableCompact';
import PageSkeleton from '../components/PageSkeleton';
import GrantKpiCards from './agent-grants/GrantKpiCards';
import GrantFilters from './agent-grants/GrantFilters';
import { buildGrantColumns } from './agent-grants/GrantColumns';
import AgentGrantsMobileList from './agent-grants/AgentGrantsMobileList';
import { normalizePolicyState, type PolicyState } from './agent-grants/shared';
import '../i18n';

const { Text } = Typography;

export default function AgentGrantsPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const isMobile = useIsMobile();
  // AR-389-02/03：<1440 收掉发起人/批准人列；≤768 改为移动卡片（全列）。
  const isCompactTable = useListTableCompact() && !isMobile;

  // ── URL 受控状态：page / pageSize / username / toolName / policyState，缺省回落默认 ──
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() => parsePageSize(searchParams.get('pageSize')));
  const [username, setUsername] = useState<string | undefined>(() => searchParams.get('username') || undefined);
  const [toolName, setToolName] = useState<string | undefined>(() => searchParams.get('toolName') || undefined);
  const [policyState, setPolicyState] = useState<PolicyState | undefined>(
    () => normalizePolicyState(searchParams.get('policyState')));

  useUrlStateSync(
    { page, pageSize, username, toolName, policyState },
    { page: 1, pageSize: DEFAULT_PAGE_SIZE, username: undefined, toolName: undefined, policyState: undefined },
    {
      page: (v) => setPage(parsePage(v)),
      pageSize: (v) => setPageSize(parsePageSize(v)),
      username: (v) => setUsername(v || undefined),
      toolName: (v) => setToolName(v || undefined),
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

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    try {
      const res = await agentApi.getAgentGrantInventory({
        page,
        pageSize,
        ...(username ? { username } : {}),
        ...(toolName ? { toolName } : {}),
        ...(policyState ? { policyState } : {}),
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
  }, [raceGuard, page, pageSize, username, toolName, policyState]);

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
        message.warning(
          t('agents.grantInventory.exportTruncated', {
            limit: result.limit ?? 10000,
          }),
        );
      }
    } catch {
      message.error(t('agents.grantInventory.exportFail'));
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.summary;
  const hasFilter = Boolean(username || toolName || policyState);
  const fullColumns = buildGrantColumns(t);
  const columns = isCompactTable ? buildGrantColumns(t, { compact: true }) : fullColumns;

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
      <div
        className="cx-toolbar"
        style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
      >
        <div data-testid="grant-toolbar-desc">
          <Text type="secondary">{t('agents.grantInventory.description')}</Text>
        </div>
        <div data-testid="grant-toolbar-actions" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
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
        </div>
      </div>

      {(summary?.unknown ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 12 }}
          title={t('agents.grantInventory.unknownWarning')}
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
          {loading && !data ? (
            <PageSkeleton variant="table" rows={6} />
          ) : isMobile ? (
            <AgentGrantsMobileList
              rows={data?.items ?? []}
              columns={fullColumns}
              loading={loading}
              emptyText={hasFilter
                ? t('agents.grantInventory.emptyFiltered')
                : t('agents.grantInventory.empty')}
            />
          ) : (
          <Table
            rowKey="approvalKey"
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
    </div>
  );
}
