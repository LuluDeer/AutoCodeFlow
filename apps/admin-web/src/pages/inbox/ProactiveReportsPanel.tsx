/**
 * R39 · 收件箱「数字员工主动汇报」区块。
 *
 * ## 为什么要有这个区块
 *
 * 后端在 R38 已上线主动汇报（每天/异常时记一条 `employee_proactive_report`，
 * 被限流或用户静音时**照样落库**、只标记抑制原因）。但员工端没有任何入口能看：
 * 汇报了什么、哪些被抑制、为什么被抑制——数据有、面没有，等于零。这里把三件事
 * 收成一屏：选员工 → 看记录（含抑制行）→ 一键静音。
 *
 * ## 口径（照抄后端契约，不自行解释）
 *
 * · 记录状态严格三态：`sent` / `suppressed_rate_limited` / `suppressed_muted`；
 * · **只有 `sent` 的行可以展开看正文**。抑制行不是「发送失败了」这么简单——它的
 *   正文从来没有到达过任何人，把它做成「已发送」的样式或允许展开，就是在向运营
 *   谎报「你已经被告知过」。抑制行只展示标题 + 原因，整行降为次级墨色；
 * · 静音开关按「员工 × 当前用户」一格，读不到时不猜测：开关禁用并说明「状态未知」，
 *   而不是把一个未知状态画成「未静音」；
 * · 写失败（PUT 失败）必须把开关**回滚**到点击前的状态并提示——乐观切换只在成功
 *   时成立，否则用户会以为已经静音，而通知其实还在推。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Pagination, Select, Space, Switch, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { employeesApi, type Employee } from '../../api/employees';
import { showApiError } from '../../utils/error';
import { formatRelativeTime } from '../../utils/timeFormat';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  getProactiveMute,
  listProactiveReports,
  setProactiveMute,
  type ProactiveReport,
  type ProactiveReportPage,
  type ProactiveReportStatus,
} from './employeeProactiveApi';

const { Text } = Typography;

/** 每页条数：与后端默认一致，翻页只在超过一页时出现。 */
const PAGE_SIZE = 20;

/** 状态 → 徽标语气（三态覆盖，穷尽 switch 由 tsc 兜底）。 */
function statusPill(
  status: ProactiveReportStatus,
): 'success' | 'warning' | 'info' {
  switch (status) {
    case 'sent':
      return 'success';
    case 'suppressed_rate_limited':
      return 'warning';
    case 'suppressed_muted':
      return 'info';
  }
}

/** 状态 → 文案。字面量键走 switch，禁止 `t(\`inbox.proactive.status.\${status}\`)` 拼键。 */
function statusLabel(
  t: ReturnType<typeof useTranslation>['t'],
  status: ProactiveReportStatus,
): string {
  switch (status) {
    case 'sent':
      return t('inbox.proactive.status.sent');
    case 'suppressed_rate_limited':
      return t('inbox.proactive.status.rateLimited');
    case 'suppressed_muted':
      return t('inbox.proactive.status.muted');
  }
}

/**
 * 该行是否可展开正文。
 *
 * 导出的判据（而不是内联在 JSX 里）是为了让它可被单测钉住：抑制行**永远**返回
 * false，哪怕它的 `body` 字段里有内容（后端对抑制行也写了正文）。
 */
// eslint-disable-next-line react-refresh/only-export-components -- R39: 纯判据导出给边界单测（同 WorkbenchTimeline.parseApprovalPreview）
export function canExpandReport(status: ProactiveReportStatus): boolean {
  return status === 'sent';
}

/** 单条汇报行：标题 + 状态徽标 + 时间 + （仅 sent）展开正文。 */
function ReportRow({
  row,
  expanded,
  onToggle,
}: {
  row: ProactiveReport;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  const expandable = canExpandReport(row.status);
  // 抑制行整行降为次级墨色（qp-row--readonly 是收件箱既有的只读行修饰类），
  // 扫读时与「已经通知到你」的已发送行分开。
  const className =
    row.status === 'sent' ? 'qp-row' : 'qp-row qp-row--readonly';
  return (
    <div
      className={className}
      data-testid="inbox-proactive-row"
      data-status={row.status}
    >
      <div className="qp-row-main">
        <div className="qp-row-title">
          <span>{row.title}</span>
          <span className={`cx-pill cx-pill--${statusPill(row.status)}`}>
            {statusLabel(t, row.status)}
          </span>
          <span className="qp-row-time">
            {formatRelativeTime(row.createdAt, t)}
          </span>
        </div>
        {row.status !== 'sent' && (
          <p className="qp-row-sub">
            {row.suppressReason
              ? t('inbox.proactive.suppressReason', {
                  reason: row.suppressReason,
                })
              : t('inbox.proactive.suppressReasonUnknown')}
          </p>
        )}
        {expandable && expanded && <p className="qp-row-body">{row.body}</p>}
      </div>
      <div className="qp-row-actions">
        {expandable ? (
          <Button
            type="link"
            size="small"
            aria-expanded={expanded}
            onClick={() => onToggle(row.id)}
          >
            {expanded
              ? t('inbox.proactive.collapse')
              : t('inbox.proactive.expand')}
          </Button>
        ) : (
          <Text className="qp-row-time">
            {t('inbox.proactive.notExpandable')}
          </Text>
        )}
      </div>
    </div>
  );
}

/**
 * 主动汇报面板：员工下拉 + 静音开关 + 记录列表 + 分页。
 *
 * 数据自装（不接受外部注入）：收件箱主聚合 `loadInbox` 与本区块的服务端端点不同、
 * 失败语义也不同（这个小节读失败不该把整个收件箱拖进 error 态），因此它自带
 * 装载 / 错误 / 重试，与收件箱其它小节互不牵连。
 */
export default function ProactiveReportsPanel() {
  const { t } = useTranslation();
  const guard = useRaceGuard();

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [pickerError, setPickerError] = useState<unknown>(null);
  // 员工列表重试计数：下拉读失败时页内给「重试」，不用整页刷新（会丢掉用户已选的员工）。
  const [pickerRetry, setPickerRetry] = useState(0);
  // 「还在读」与「读到了但没有员工」是两件事：共用一句「无员工」会说假话（首帧必闪）。
  const [pickerLoading, setPickerLoading] = useState(true);
  const [employeeId, setEmployeeId] = useState('');

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<ProactiveReportStatus | undefined>(
    undefined,
  );
  const [reports, setReports] = useState<ProactiveReportPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // 静音三态：known=false 是「读不到」，不是「未静音」。
  const [muted, setMuted] = useState(false);
  const [muteKnown, setMuteKnown] = useState(false);
  const [muteSaving, setMuteSaving] = useState(false);

  // 员工列表：一次 100 条，够覆盖当前规模；不在这里做搜索分页（下拉可搜）。
  useEffect(() => {
    let alive = true;
    void (async () => {
      setPickerLoading(true);
      try {
        const envelope = await employeesApi.list({ page: 1, pageSize: 100 });
        if (!alive) return;
        setEmployees(envelope.items);
        setPickerError(null);
        // 默认选中第一个：区块刚出现时就有内容，不然「有数据没入口」变成「有入口没默认」。
        setEmployeeId((prev) => prev || envelope.items[0]?.id || '');
      } catch (err) {
        if (!alive) return;
        setPickerError(err);
      } finally {
        if (alive) setPickerLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [pickerRetry]);

  const loadReports = useCallback(
    async (
      id: string,
      nextPage: number,
      nextStatus?: ProactiveReportStatus,
    ) => {
      if (!id) return;
      const seq = guard.next();
      setLoading(true);
      setLoadError(null);
      try {
        const result = await listProactiveReports(id, {
          page: nextPage,
          pageSize: PAGE_SIZE,
          status: nextStatus,
        });
        if (!guard.isLatest(seq)) return;
        setReports(result);
      } catch (err) {
        if (!guard.isLatest(seq)) return;
        setLoadError(err);
        setReports(null);
      } finally {
        if (guard.isLatest(seq)) setLoading(false);
      }
    },
    [guard],
  );

  useEffect(() => {
    if (!employeeId) return;
    void loadReports(employeeId, page, status);
  }, [employeeId, page, status, loadReports]);

  // 静音开关随员工变化重读；读失败保留「状态未知」而不是画成未静音。
  useEffect(() => {
    if (!employeeId) return;
    let alive = true;
    setMuteKnown(false);
    void (async () => {
      try {
        const res = await getProactiveMute(employeeId);
        if (!alive) return;
        setMuted(res.muted);
        setMuteKnown(true);
      } catch {
        // 静默：页内已有「状态未知」的可见文案，再弹 toast 是同一件事说两遍。
        if (alive) setMuteKnown(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [employeeId]);

  const toggleMute = useCallback(
    async (next: boolean) => {
      if (!employeeId) return;
      const previous = muted;
      // 乐观切换：开关立刻跟手，避免「点了半秒没反应」被当成没点上。
      setMuted(next);
      setMuteSaving(true);
      try {
        const res = await setProactiveMute(employeeId, next);
        // 以服务端回执为准（幂等写），前端不自行推断最终状态。
        setMuted(res.muted);
        setMuteKnown(true);
      } catch (err) {
        setMuted(previous);
        showApiError(err);
      } finally {
        setMuteSaving(false);
      }
    },
    [employeeId, muted],
  );

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectEmployee = useCallback((value: string) => {
    setEmployeeId(value);
    setPage(1);
    setReports(null);
    setExpandedIds(new Set());
  }, []);

  const selectStatus = useCallback((value?: ProactiveReportStatus) => {
    setStatus(value);
    setPage(1);
    setExpandedIds(new Set());
  }, []);

  const retry = useCallback(() => {
    if (employeeId) void loadReports(employeeId, page);
  }, [employeeId, loadReports, page]);

  const muteChipLabel = !muteKnown
    ? t('inbox.proactive.mute.unknown')
    : muted
      ? t('inbox.proactive.mute.on')
      : t('inbox.proactive.mute.off');

  return (
    <section className="cx-card" data-testid="inbox-proactive">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('inbox.proactive.title')}</h2>
          <p className="qp-page-desc">{t('inbox.proactive.description')}</p>
        </div>
      </div>
      <div className="cx-card-body">
        {pickerError ? (
          <Space wrap>
            <Text type="danger">{t('inbox.proactive.employeesFailed')}</Text>
            <Button size="small" onClick={() => setPickerRetry((n) => n + 1)}>
              {t('inbox.action.refresh')}
            </Button>
          </Space>
        ) : pickerLoading ? (
          <p className="cx-empty-desc">
            {t('inbox.proactive.loadingEmployees')}
          </p>
        ) : employees.length === 0 ? (
          <p className="cx-empty-desc">{t('inbox.proactive.noEmployee')}</p>
        ) : (
          <>
            <div className="cx-toolbar">
              <div className="cx-toolbar-row">
                <Select
                  showSearch
                  style={{ minWidth: 220 }}
                  aria-label={t('inbox.proactive.selectEmployee')}
                  data-testid="inbox-proactive-employee"
                  value={employeeId || undefined}
                  filterOption={(input, option) =>
                    String(option?.label ?? '')
                      .toLowerCase()
                      .includes(input.toLowerCase())
                  }
                  options={employees.map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                  onChange={selectEmployee}
                />
                <Select
                  allowClear
                  style={{ minWidth: 160 }}
                  aria-label={t('inbox.proactive.selectStatus')}
                  data-testid="inbox-proactive-status"
                  placeholder={t('inbox.proactive.status.all')}
                  value={status}
                  options={[
                    { value: 'sent', label: statusLabel(t, 'sent') },
                    {
                      value: 'suppressed_rate_limited',
                      label: statusLabel(t, 'suppressed_rate_limited'),
                    },
                    {
                      value: 'suppressed_muted',
                      label: statusLabel(t, 'suppressed_muted'),
                    },
                  ]}
                  onChange={selectStatus}
                />
                <span className="cx-toolbar-spacer" />
                <Space size={8} data-testid="inbox-proactive-mute">
                  <Switch
                    checked={muted}
                    loading={muteSaving}
                    disabled={!muteKnown || muteSaving}
                    aria-label={t('inbox.proactive.mute.label')}
                    onChange={(next) => void toggleMute(next)}
                  />
                  <Text className="qp-row-time">{muteChipLabel}</Text>
                </Space>
              </div>
            </div>

            {loadError ? (
              <Space wrap>
                <Text type="danger">{t('inbox.proactive.loadFailed')}</Text>
                <Button size="small" onClick={retry}>
                  {t('inbox.action.refresh')}
                </Button>
              </Space>
            ) : loading && !reports ? (
              <p className="cx-empty-desc">{t('inbox.proactive.loading')}</p>
            ) : !reports || reports.items.length === 0 ? (
              <p className="cx-empty-desc">{t('inbox.proactive.empty')}</p>
            ) : (
              <>
                {reports.items.map((row) => (
                  <ReportRow
                    key={row.id}
                    row={row}
                    expanded={expandedIds.has(row.id)}
                    onToggle={toggleExpanded}
                  />
                ))}
                {reports.total > PAGE_SIZE && (
                  <Pagination
                    size="small"
                    current={reports.page}
                    pageSize={reports.pageSize}
                    total={reports.total}
                    showSizeChanger={false}
                    onChange={setPage}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
