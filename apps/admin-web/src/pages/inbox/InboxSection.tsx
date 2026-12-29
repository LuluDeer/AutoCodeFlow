/**
 * QUEUE-PAGES-V5 · 收件箱「一个小节」的版式（页面外提）。
 *
 * ## 为什么外提
 *
 * `InboxPage` 的组件体是 `check:size-caps` 的度量单元（阈值 300 行）。本轮把
 * 「十个卡中卡」重构为「三张分组卡 + 小节分隔线」后，小节版式本身变长（标题行 /
 * 计数 pill / 四类告警 / 队列停摆块 / 空小节压行），继续留在页面里必然顶破棘轮。
 * 外提的是**纯版式 + 已有的纯函数判定调用**：数据装载、竞态守卫、写动作、
 * 深链参数一概不动。
 *
 * ## 判据一行没变
 *
 * · 四条告警来自 `sectionNotices`（`api/inbox.ts` 纯函数）；
 * · 空小节措辞仍由 `emptySectionText` 唯一裁决（四种形态互斥，见其注释）；
 * · 队列停摆块的 `reason` 仍是后端枚举 → i18n 映射，`workersKnown === false`
 *   时不得断言「没有 worker」；
 * · `data-testid` 全部沿用（`inbox-section-*` / `inbox-count-*` /
 *   `inbox-backlog-bounded` / `NOTICE_TESTID`）。
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Alert, Button, Typography } from 'antd';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import StateError from '../../components/StateError';
import {
  NOTICE_TESTID,
  SECTION_PAGE_SIZE,
  boundedCountText,
  emptySectionReason,
  noticeTitle,
  queueStallPendingLabel,
  sectionCountLabel,
  sectionNotices,
  sectionWindowLabel,
  type InboxSectionKey,
  type InboxSectionState,
  type InboxSections,
} from '../../api/inbox';

const { Paragraph, Text } = Typography;

/**
 * 小节 pill 的语气映射（替代 antd Tag 的 10 个色彩 token）。
 *
 * 只表达**这一类待办要不要人动手**，不表达严重程度：需要处置的是 warning/danger，
 * 只读参考的是 info，其余中性。色彩收敛到 `cx-pill` 的四个变体后，十个彩色 Tag
 * 变成同一套语气，读者不必为「geekblue 和 magenta 谁更要紧」做无解的判断。
 */
export const SECTION_PILL: Record<InboxSectionKey, 'warning' | 'danger' | 'info' | 'accent'> = {
  deployments: 'warning',
  agentApprovals: 'warning',
  agentWaiting: 'accent',
  agentFailures: 'danger',
  sopClarifications: 'info',
  sopBlocked: 'info',
  stalled: 'danger',
  backlogged: 'warning',
  queueStall: 'danger',
  recentFailures: 'info',
};

/** `queueStall` 小节快照：直接复用 api 层的类型，避免两处形状漂移。 */
export type QueueStallSnapshot = InboxSections['queueStall']['snapshot'] & {};

/**
 * R12 · 375 收件箱分页：每小节的「每页」条数。
 *
 * 只在小屏生效（由页面 `useIsMobile()` 决定）；桌面端仍一次渲染全部行，
 * 页高与列表内容与改动前逐字一致。选 10 是因为「每页 10–20 条」的验收下限，
 * 同时保证首组展开时（部署 + 审批两节最多 20 行）页高不超过 3000px。
 */
const MOBILE_SECTION_PAGE_SIZE = 10;

export interface InboxSectionProps {
  hidden: boolean;
  standalone: boolean;
  sectionKey: InboxSectionKey;
  section: InboxSectionState;
  /** 已按搜索词过滤 + 按等待时长排序、且绑好动作回调的行节点。 */
  rows: ReactNode[];
  queueStall: QueueStallSnapshot | undefined;
  /** 队列停摆块里的「去会话列表」是否可展示（ADMIN-only 路由）。 */
  canFollowSessions: boolean;
  onRetry: () => void;
  /** 小屏分页：true 时只渲染前 N 行 + 「加载更多」；桌面端 false/缺省。 */
  mobile?: boolean;
}

/**
 * 空列表时的措辞（四种形态的唯一翻译出口，判定在 `api/inbox.emptySectionReason`）。
 *
 * ①「本类暂无待办」只有在**确认清零**时才说；②③ 是「有 N 条但不在下方」的两种成因
 * （口径差 / 未被装配出来），④ 是「读不到」——四种说成一句话就是结论错。
 */
export function emptySectionText(
  section: InboxSectionState,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  const reason = emptySectionReason(section);
  switch (reason.kind) {
    case 'unknown':
      return t('inbox.empty.unknownSection');
    case 'budgetExcluded':
      return t('inbox.failed.pendingBeyondRows', { n: reason.n });
    case 'beyondRows':
      // 措辞按小节选：失败会话那边是「预算耗尽」，澄清这边是「行没装配出来」——
      // 同一句数字、两种成因，说错成因等于给运营一条错线索。
      if (section.key === 'sopClarifications') return t('inbox.sop.pendingBeyondRows', { n: reason.n });
      // R286：阻塞工单的成因不同（行没装配出来），措辞不能复用澄清那句。
      if (section.key === 'sopBlocked') return t('inbox.sopBlocked.pendingBeyondRows', { n: reason.n });
      return t('inbox.empty.pendingBeyondRows', { n: reason.n });
    default:
      return t('inbox.empty.section');
  }
}

/**
 * 一个小节 = 标题行（名称 pill + 计数）+ 告警 + 内容。
 *
 * 版式要点（与原实现逐条对应）：
 * · 不再用 `<Card>`：外层分组已经是一张 `cx-card`，卡中卡会得到两层边框；
 * · 空小节压成一行（`qp-section--empty`），不再整块 `ant-empty` 插图占半屏，
 *   但**措辞判定不变**——`emptySectionText` 仍然是唯一出口；
 * · `inbox-count-*` 仍包住 `sectionCountLabel + sectionWindowLabel`，
 *   `inbox-backlog-bounded` 仍只对积压小节渲染（`N+` 下界语义）。
 */
export default function InboxSection({
  hidden,
  standalone,
  sectionKey,
  section,
  rows,
  queueStall,
  canFollowSessions,
  onRetry,
  mobile = false,
}: InboxSectionProps) {
  const { t } = useTranslation();
  // 小屏分页：默认展示第一页；「加载更多」按页追加。切换筛选导致 rows 变短时
  // slice 自动截断，不会出现空白页；切回更长列表时保留用户已展开的进度。
  const [visibleCount, setVisibleCount] = useState(MOBILE_SECTION_PAGE_SIZE);
  const visibleRows = mobile ? rows.slice(0, visibleCount) : rows;
  const remaining = rows.length - visibleRows.length;

  const Heading = standalone ? 'h2' : 'h3';
  const titleNode = (
    <div className="cx-section-head">
      <Heading className={standalone ? 'cx-card-title' : 'cx-section-title'}>
        <span className={standalone ? undefined : `cx-pill cx-pill--${SECTION_PILL[sectionKey]}`}>
          {t(`inbox.section.${sectionKey}`)}
        </span>
      </Heading>
      <span className="qp-count">
        {/* R396：积压是**下界**时必须是 `N+`，不能把探到的 N 冒充总数。
            `section.truncated` 与 `counts.backlogTruncated` 同源（后端 findBacklogged()）。 */}
        {sectionKey === 'backlogged' && (
          <span data-testid="inbox-backlog-bounded">
            {boundedCountText(section.total, section.truncated === true)}
          </span>
        )}
        <span data-testid={`inbox-count-${sectionKey}`}>
          {sectionCountLabel(section, t)}
          {sectionWindowLabel(section, t)}
        </span>
      </span>
    </div>
  );

  // 结构观测失败时，服务仍可能按已读到的暂停状态返回 stalled:true。
  const queueVerdictIncomplete = queueStall?.degraded || queueStall?.workersKnown === false;
  const queueStalled = !queueVerdictIncomplete && queueStall?.stalled;
  // 普通用户视角后端有意省略 pendingJobs（隐私口径）：null ⇒ 不渲染数字句，
  // 停摆提示改用不依赖数字的文案。
  const queueStallPending = queueStall ? queueStallPendingLabel(queueStall) : null;

  // 这是**版式**判定（要不要压成一行），不是口径判定：口径仍由 emptySectionText 决定。
  const isEmpty = section.status === 'ready'
    && sectionKey !== 'queueStall'
    && section.items.length === 0;

  return (
    <section
      hidden={hidden}
      className={`qp-section${isEmpty ? ' qp-section--empty' : ''}`}
      data-testid={`inbox-section-${sectionKey}`}
    >
      {titleNode}
      {/* R278/D2+D3：截断 / 未知 / 降级 / 上限四条告警的判定全在 api/inbox.ts 的纯函数里。 */}
      {sectionNotices(section, SECTION_PAGE_SIZE).map((notice) => (
        <Alert
          key={notice}
          type="warning"
          showIcon
          style={{ marginBottom: 8 }}
          data-testid={NOTICE_TESTID[notice](sectionKey)}
          title={noticeTitle(notice, section, t)}
        />
      ))}
      {section.status === 'loading' ? (
        <Text role="status" type="secondary">{t('feedback.loading.page')}</Text>
      ) : section.status === 'error' ? (
        <>
          <StateError
            error={section.error}
            title={
              sectionKey === 'agentApprovals' && section.items.length
                ? t('inbox.approvalsIncomplete')
                : t('inbox.loadFailed')
            }
            onRetry={onRetry}
          />
          {visibleRows}
        </>
      ) : sectionKey === 'queueStall' ? (
        queueStall ? (
          <Alert
            type={queueVerdictIncomplete ? 'warning' : queueStalled ? 'error' : 'success'}
            showIcon
            title={queueVerdictIncomplete ? t('inbox.queueStall.degraded')
              : queueStalled ? t('inbox.queueStall.stalled') : t('inbox.queueStall.ok')}
            description={
              <div>
                {queueStalled && (
                  <Paragraph style={{ margin: '4px 0' }}>
                    {queueStall.reason === 'paused'
                      ? queueStallPending === null
                        ? t('inbox.queueStall.pausedHintNoCount')
                        : t('agents.queueStall.pausedHint', { pending: queueStallPending })
                      : queueStallPending === null
                        ? t('inbox.queueStall.noWorkerHintNoCount')
                        : t('agents.queueStall.noWorkerHint', { pending: queueStallPending })}
                  </Paragraph>
                )}
                {queueStallPending !== null && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {t('inbox.queueStall.pendingJobs', { n: queueStallPending })}
                    {queueStall.degradedCounts ? ` · ${t('agents.queueStall.countsPartialHint')}` : ''}
                  </Text>
                )}
                {/* WEBUX：/agent-sessions 是 ADMIN-only 路由；业务用户看到链接只会撞 403。 */}
                {canFollowSessions && (
                  <div style={{ marginTop: 8 }}>
                    <Link to="/agent-sessions" className="qp-tap-link">{t('inbox.queueStall.viewSessions')}</Link>
                  </div>
                )}
              </div>
            }
          />
        ) : (
          <p className="qp-section-hint">{t('inbox.empty.unknownSection')}</p>
        )
      ) : section.items.length === 0 ? (
        <p className="qp-section-hint">
          {/*
            空态措辞仍由 `emptySectionText` 唯一裁决（四种形态互斥）：
            · 总数读不到 / 降级 ⇒ **不能**说「本类暂无待办」（`agentFailures` 的
              专属措辞由标题上方的 unknown 告警承担，见 `noticeTitle`）；
            · R279 第五种情形：**计数 > 0 但一行都没有**（`budget_exceeded` 只进
              计数、不进行列表）⇒ 既不能说「暂无」，也不能只说「读不到」。
            版式改动（整块 ant-empty → 一行说明）不改变这套判定。
          */}
          {emptySectionText(section, t)}
        </p>
      ) : (
        <>
          {visibleRows}
          {mobile && remaining > 0 && (
            <div className="qp-section-more">
              <Button
                size="small"
                type="link"
                className="qp-load-more"
                data-testid={`inbox-load-more-${sectionKey}`}
                onClick={() => setVisibleCount((count) => count + MOBILE_SECTION_PAGE_SIZE)}
              >
                {t('inbox.mobile.loadMore')}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
