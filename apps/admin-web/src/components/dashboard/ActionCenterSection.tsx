/**
 * 区2 行动列表（V5）。
 *
 * 四条可点击行动行：待我审批 / 失败（近 30 天）/ 卡住与积压 / 运行中。
 * 每行 = 图标 + 标题与说明 + 右对齐计数 + 箭头；读不到的数字显示 `—`，
 * 未就绪的卡点数据不伪造 0。
 *
 * 诚实语义与全部 dashboard-attention-* 锚点保持：
 *   · failed 深链 `status=failed,timeout` + 30 天窗口（由父页面派生）；
 *   · stuck 深链 `?sections=stalled,backlogged,queueStall` + breakdown；
 *   · 全部已知且为 0 → 明确空态；任一读面未知 → 未知行 + 重试。
 *   · stuck 三项各自 `typeof === 'number'` 即已知；后端 `degraded` 是「任一子查询失败」
 *     的聚合标志，只说明别的字段可能为 null，不否决已知数字（R268 修正）。
 */
import { Button } from 'antd';
import {
  ClockCircleOutlined,
  CloseCircleOutlined,
  PauseCircleOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import ApprovalQueueCard from './ApprovalQueueCard';
import { useInboxCounts } from '../../api/queries';
import '../../i18n';

type Count = number | null | undefined;

interface ActionCenterSectionProps {
  running: Count;
  failed: Count;
  runningHref: string;
  failedHref: string;
  /** summary/failures 任一读失败：这两个数不能伪装成 0。 */
  readFailed: boolean;
  onRetry: () => void;
}

const UNKNOWN = '—';

function countText(value: Count): string {
  return typeof value === 'number' ? groupDigits(value) : UNKNOWN;
}

export default function ActionCenterSection({
  running,
  failed,
  runningHref,
  failedHref,
  readFailed,
  onRetry,
}: ActionCenterSectionProps) {
  const { t } = useTranslation();
  const countsQuery = useInboxCounts();
  const counts = countsQuery.data as
    | {
        pendingApprovals?: number | null;
        stalled?: number | null;
        backlogged?: number | null;
        queueStall?: number | null;
      }
    | undefined;

  const stuckKnown =
    !countsQuery.isError &&
    !countsQuery.isPending &&
    typeof counts?.stalled === 'number' &&
    typeof counts?.backlogged === 'number' &&
    typeof counts?.queueStall === 'number';
  const stuckCount = stuckKnown
    ? (counts!.stalled ?? 0) + (counts!.backlogged ?? 0) + (counts!.queueStall ?? 0)
    : null;
  const runningKnown = !readFailed && typeof running === 'number';
  const failedKnown = !readFailed && typeof failed === 'number';
  const stuckBreakdown = stuckKnown
    ? t('dashboard.attention.stuckBreakdown', {
        stalled: counts!.stalled,
        backlogged: counts!.backlogged,
        queueStall: counts!.queueStall,
        total: stuckCount,
      })
    : t('dashboard.attention.unknown');

  const hasWork =
    (failedKnown && (failed ?? 0) > 0) ||
    (stuckKnown && (stuckCount ?? 0) > 0) ||
    (runningKnown && (running ?? 0) > 0);
  const hasUnknown = readFailed || !runningKnown || !failedKnown || !stuckKnown;

  return (
    <div className="cx-action-list">
      <ApprovalQueueCard />

      <Link
        className="cx-action-row"
        data-testid="dashboard-attention-failed"
        to={failedHref}
        aria-label={t('dashboard.attention.failed', { count: failedKnown ? failed : UNKNOWN })}
      >
        <span className={`cx-action-icon${failedKnown && failed ? ' cx-action-icon--danger' : ''}`}>
          <CloseCircleOutlined />
        </span>
        <span className="cx-action-main">
          <span className="cx-action-title">{t('dashboard.trend.failed')}</span>
          <span className="cx-action-sub" data-testid="dashboard-attention-failed-window">
            {t('dashboard.window.last30d')}
          </span>
        </span>
        <span className={`cx-count${failedKnown && failed ? ' cx-count--danger' : ''}`}>{countText(failedKnown ? failed : null)}</span>
        <span className="cx-chevron">
          <RightOutlined />
        </span>
      </Link>

      <Link
        className="cx-action-row"
        data-testid="dashboard-attention-stuck"
        to="/inbox?sections=stalled,backlogged,queueStall"
        aria-label={`${t('console.dash.stuckWindow')} · ${stuckBreakdown}`}
      >
        <span className={`cx-action-icon${stuckCount ? ' cx-action-icon--warn' : ''}`}>
          <PauseCircleOutlined />
        </span>
        <span className="cx-action-main">
          <span className="cx-action-title">{t('console.dash.stuckWindow')}</span>
          <span
            className="cx-action-sub"
            data-testid="dashboard-attention-stuck-breakdown"
            title={stuckBreakdown}
          >
            {stuckBreakdown}
          </span>
        </span>
        <span className={`cx-count${stuckCount ? ' cx-count--warn' : ''}`}>{countText(stuckKnown ? stuckCount : null)}</span>
        <span className="cx-chevron">
          <RightOutlined />
        </span>
      </Link>

      <Link
        className="cx-action-row"
        data-testid="dashboard-attention-running"
        to={runningHref}
        aria-label={t('dashboard.attention.running', { count: runningKnown ? running : UNKNOWN })}
      >
        <span className="cx-action-icon cx-action-icon--accent">
          <ClockCircleOutlined />
        </span>
        <span className="cx-action-main">
          <span className="cx-action-title">{t('dashboard.kpi.running')}</span>
          <span className="cx-action-sub">{t('console.dash.flowHint')}</span>
        </span>
        <span className="cx-count cx-count--accent">{countText(runningKnown ? running : null)}</span>
        <span className="cx-chevron">
          <RightOutlined />
        </span>
      </Link>

      {hasUnknown ? (
        <div className="dash5-action-unknown" data-testid="dashboard-attention-unknown">
          <span>{t('dashboard.attention.unknown')}</span>
          <Button size="small" onClick={onRetry}>
            {t('dashboard.attention.retry')}
          </Button>
        </div>
      ) : null}

      {!hasWork && !hasUnknown ? (
        <div className="dash5-action-clear" data-testid="dashboard-attention-clear">
          <span className="cx-action-title">{t('inbox.empty.title')}</span>
          <span className="cx-action-sub">{t('dashboard.attention.allClear')}</span>
        </div>
      ) : null}
    </div>
  );
}
