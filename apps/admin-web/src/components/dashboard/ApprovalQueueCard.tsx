/**
 * 区2 行动行 · 待我审批（V5）。
 *
 * 诚实三态不变：pendingApprovals == null（读不到）→ 未知（绝不显示 0）；读到 0 → 暂无；
 * 读到 N → 数字 + 收件箱入口。后端 `degraded` 是「任一子查询失败」的聚合标志，
 * 只说明别的字段可能为 null，不否决本字段的已知数字（R268 修正）。
 * 计数与摘要分开取：摘要列表的 items.length
 * 永远不顶替独立 pendingApprovals 计数。
 *
 * 视觉：不再自带 Card，只输出一条 `.cx-action-row`（图标 / 标题+说明 / 计数+入口），
 * 由 ActionCenterSection 的 `.cx-action-list` 统一提供行分隔线。
 * 空态不显示「卡点单数量待后端提供」占位——该提示只在「确实有 N 单待审批、
 * 但卡点总数未提供」时出现，避免把未知噪声塞进空态。
 */
import type { ReactNode } from 'react';
import { Button, Skeleton } from 'antd';
import { AuditOutlined, RightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useInboxCounts, usePendingApprovals } from '../../api/queries';
import '../../i18n';

const SUMMARY_LIMIT = 5;

export default function ApprovalQueueCard() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const counts = useInboxCounts();
  const pending = usePendingApprovals(SUMMARY_LIMIT);
  const goInbox = () => nav('/inbox');

  const items = pending.data?.items ?? [];
  const hasCounts = counts.data !== undefined;
  // 后端 AgentInboxCountsResponseDto 目前只有 stalled/backlogged/queueStall，
  // 没有 Inbox 审批小节用的 stalledTotal。字段到位后这里自动显示；未到位时
  // 显示「待后端提供」，不再用单一 pending 值冒充审批总口径。
  const stalledTotal = (counts.data as { stalledTotal?: number | null } | undefined)?.stalledTotal;
  const stalledHint = typeof stalledTotal === 'number'
    ? t('dashboard.cockpit.approval.stalledHint', { count: stalledTotal })
    : t('dashboard.cockpit.approval.stalledUnknown');
  const unknown = counts.isError
    || (hasCounts && counts.data?.pendingApprovals == null)
    || (!hasCounts && !counts.isPending);
  const loading = !unknown && (counts.isPending || !hasCounts);

  let sub: ReactNode = null;
  let tail: ReactNode;

  if (unknown) {
    sub = <span>{t('dashboard.cockpit.approval.unknownTooltip')}</span>;
    tail = (
      <span className="dash5-unknown" data-testid="boss-approval-unknown">
        {t('dashboard.cockpit.approval.unknown')}
      </span>
    );
  } else if (loading) {
    tail = (
      <span className="dash5-loading" data-testid="boss-approval-loading">
        <Skeleton active title={false} paragraph={{ rows: 1, width: '100%' }} />
      </span>
    );
  } else if (counts.data.pendingApprovals === 0) {
    tail = (
      <span className="dash5-ok" data-testid="boss-approval-empty">
        {t('dashboard.cockpit.approval.empty')}
      </span>
    );
  } else {
    sub = (
      <>
        <span data-testid="boss-approval-stalled">{stalledHint}</span>
        {items.length > 0 ? (
          <span>
            {' · '}
            {t('dashboard.cockpit.approval.queueHint', { count: Math.min(items.length, SUMMARY_LIMIT) })}
          </span>
        ) : null}
      </>
    );
    tail = (
      <>
        <span className="cx-count cx-count--warn" data-testid="boss-approval-count">
          {t('dashboard.cockpit.approval.count', { count: counts.data.pendingApprovals })}
        </span>
        <Button
          type="primary"
          size="small"
          data-testid="boss-approval-link"
          onClick={event => {
            event.stopPropagation();
            goInbox();
          }}
        >
          {t('dashboard.cockpit.approval.openInbox')}
        </Button>
      </>
    );
  }

  return (
    <div
      className="cx-action-row dash5-approval-row"
      data-testid="boss-approval-card"
      role="link"
      tabIndex={0}
      aria-label={t('dashboard.cockpit.approval.title')}
      onClick={goInbox}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          goInbox();
        }
      }}
    >
      <span className="cx-action-icon cx-action-icon--warn">
        <AuditOutlined />
      </span>
      <span className="cx-action-main">
        <span className="cx-action-title">{t('dashboard.cockpit.approval.title')}</span>
        {sub ? <span className="cx-action-sub">{sub}</span> : null}
      </span>
      <span className="dash5-action-tail">{tail}</span>
      <span className="cx-chevron" aria-hidden="true"><RightOutlined /></span>
    </div>
  );
}
