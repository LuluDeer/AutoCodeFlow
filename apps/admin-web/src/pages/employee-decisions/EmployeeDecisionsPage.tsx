/**
 * P1 S4 · 待裁决最小视图（列表 + 详情抽屉 + SLA 倒计时）。
 *
 * 数据只来自 GET /api/employee-decisions；不合成员工姓名、不合成主脑建议。
 * 超时判定用浏览器时钟与后端 slaAt 比较，超时行标红并置顶；SLA 每秒重算。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import { Alert, Button, Empty, Select, Space, Table } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  getEmployeeDecision,
  listEmployeeDecisions,
  slaRemainingInfo,
  type DecisionStatus,
  type EmployeeDecision,
} from '../../api/employee-decisions';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import DecisionDetailDrawer from './DecisionDetailDrawer';
import { useDecisionDeepLink } from './useDecisionDeepLink';
import { buildDecisionColumns, statusLabel } from './decisionColumns';

const PAGE_SIZE = 20;
const STATUSES: readonly DecisionStatus[] = ['proposed', 'decided', 'applied', 'superseded'];
type LoadState = 'loading' | 'ready' | 'error';
function isOverdue(row: EmployeeDecision, nowMs: number): boolean {
  return slaRemainingInfo(row.slaAt, nowMs)?.overdue === true;
}

export default function EmployeeDecisionsPage() {
  const nav = useNavigate();
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const employeeId = searchParams.get('employeeId') ?? '';
  const rawStatus = searchParams.get('status');
  const status: DecisionStatus | 'all' = rawStatus === null
    ? 'proposed'
    : STATUSES.includes(rawStatus as DecisionStatus)
      ? (rawStatus as DecisionStatus)
      : 'all';
  const rawPage = Number(searchParams.get('page') ?? '1');
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const [rows, setRows] = useState<EmployeeDecision[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selected, setSelected] = useState<EmployeeDecision | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  // 详情请求序号：快速连点不同事项时，旧响应不得覆盖新事项抽屉。
  const detailReqRef = useRef(0);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const updateParams = useCallback((patch: Record<string, string | null>) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setState('loading');
    setLoadError(null);
    try {
      const result = await listEmployeeDecisions(
        {
          ...(employeeId ? { employeeId } : {}),
          ...(status === 'all' ? {} : { status }),
          page,
          pageSize: PAGE_SIZE,
        },
        signal,
      );
      setRows(result.items);
      setTotal(result.total);
      setState('ready');
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
      setState('error');
      showApiError(error, t('empDetail.decisions.loadFail'));
    }
  }, [employeeId, status, page, t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const sortedRows = useMemo(() => {
    return [...rows].sort((a, b) => {
      const overdueDiff = Number(isOverdue(b, nowMs)) - Number(isOverdue(a, nowMs));
      if (overdueDiff !== 0) return overdueDiff;
      const leftA = a.slaAt ? Date.parse(a.slaAt) : Number.POSITIVE_INFINITY;
      const leftB = b.slaAt ? Date.parse(b.slaAt) : Number.POSITIVE_INFINITY;
      if (leftA !== leftB) return leftA - leftB;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [rows, nowMs]);

  const openDetail = useCallback(async (row: EmployeeDecision, trigger: HTMLElement | null) => {
    const req = ++detailReqRef.current;
    triggerRef.current = trigger;
    trigger?.focus();
    setSelected(row);
    setDrawerOpen(true);
    setDetailLoading(true);
    try {
      const detail = await getEmployeeDecision(row.id);
      if (detailReqRef.current !== req) return;
      setSelected(detail);
    } catch (error: unknown) {
      // 列表行已经是契约内的完整字段，详情刷新失败仍可查看/操作。
      showApiError(error, t('empDetail.decisions.detail.loadFail'));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  const deepLink = useDecisionDeepLink({
    deepLinkId: searchParams.get('decisionId') ?? '',
    rows,
    ready: state === 'ready',
    openDetail,
    updateParams,
  });

  const closeDetail = useCallback(() => {
    setDrawerOpen(false);
    deepLink.close();
    // Drawer 退场后把焦点还给触发行；Tab 顺序不会跳回页面顶部。
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }, [deepLink]);

  const columns = useMemo(() => buildDecisionColumns({ t, nowMs }), [t, nowMs]);

  const goEmployee = () => {
    nav(employeeId ? `/employees/${encodeURIComponent(employeeId)}` : '/employees');
  };

  return (
    <div className="cx-page" data-testid="employee-decisions-page" style={{ maxWidth: '100%', overflowX: 'hidden' }}>
      <PageHeader
        title={t('empDetail.decisions.title')}
        description={t('empDetail.decisions.desc')}
        breadcrumb={[{ title: t('empDetail.decisions.title') }]}
        extra={
          <Space wrap>
            <Select<DecisionStatus | 'all'>
              aria-label={t('empDetail.decisions.filter.status')}
              data-testid="decision-status-filter"
              value={status}
              style={{ width: 140 }}
              onChange={(next) => updateParams({ status: next === 'proposed' ? null : next, page: null })}
              options={[
                { value: 'proposed', label: t('empDetail.decisions.status.proposed') },
                ...STATUSES.filter((item) => item !== 'proposed').map((item) => ({
                  value: item,
                  label: statusLabel(t, item),
                })),
                { value: 'all', label: t('empDetail.decisions.filter.all') },
              ]}
            />
            <Button
              icon={<ReloadOutlined aria-hidden />}
              data-testid="decisions-refresh"
              loading={state === 'loading'}
              onClick={() => {
                deepLink.reset();
                void load();
              }}
            >
              {t('empDetail.decisions.refresh')}
            </Button>
          </Space>
        }
      />

      {deepLink.missingId && (
        <Alert
          type="warning"
          showIcon
          data-testid="decisions-deeplink-missing"
          style={{ marginBottom: 16 }}
          title={t('empDetail.decisions.deepLink.missing', { id: deepLink.missingId })}
        />
      )}

      {state === 'error' ? (
        <StateError
          error={loadError}
          title={t('empDetail.decisions.loadFail')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<EmployeeDecision>
          rowKey="id"
          size="middle"
          columns={columns}
          dataSource={sortedRows}
          loading={state === 'loading'}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (nextPage) => updateParams({ page: String(nextPage) }),
          }}
          locale={{
            emptyText: state === 'loading' ? null : (
              <div data-testid="decisions-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t('empDetail.decisions.empty')}
                >
                  <Button type="primary" data-testid="decisions-empty-go-detail" onClick={goEmployee}>
                    {employeeId
                      ? t('empDetail.decisions.empty.goDetail')
                      : t('empDetail.decisions.empty.goList')}
                  </Button>
                </Empty>
              </div>
            ),
          }}
          onRow={(row) => {
            const overdue = isOverdue(row, nowMs);
            const attrs = {
              'data-testid': 'employee-decision-row',
              'data-overdue': overdue ? 'true' : 'false',
              tabIndex: 0,
              style: overdue
                ? { color: 'var(--acf-color-danger-text)', background: 'var(--acf-color-danger-bg)', cursor: 'pointer' }
                : { cursor: 'pointer' },
              onClick: (event: ReactMouseEvent<HTMLElement>) => { void openDetail(row, event.currentTarget); },
              onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  void openDetail(row, event.currentTarget);
                }
              },
            } as HTMLAttributes<HTMLElement>;
            return attrs;
          }}
        />
      )}

      <DecisionDetailDrawer
        open={drawerOpen}
        decision={selected}
        loading={detailLoading}
        onClose={closeDetail}
        onChanged={() => void load()}
      />
    </div>
  );
}
