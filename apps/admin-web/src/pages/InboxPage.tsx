/**
 * P1-4 · 待办收件箱（统一入口）。
 *
 * 把原本分散在部署审批页、Agent 会话页、卡住徽标、积压徽标、队列停摆徽标里的
 * 待办收成一个页面：值班人一眼看到「现在有几件事在等我」，并能在本页直接
 * 批准 / 拒绝 / 接管恢复，或深链到原对象页看详情。
 *
 * 小节口径与诚实态见 `api/inbox.ts`：
 * - 每小节独立装载，失败小节保留 error 态可重试，不渲染成 0 条；
 * - 写动作走既有后端接口（ADMIN 门控 + 第二人规则由后端兜底），前端按 RBAC
 *   禁用无权限按钮；
 * - 最近失败只读跳转，不在本页处置。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Input,
  Modal,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { Link, useSearchParams } from 'react-router-dom';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import InboxFilterBar, { type InboxFilterMode } from '../components/inbox/InboxFilterBar';
import { INBOX_GROUPS, matchesInboxQuery } from '../components/inbox/InboxGroups';
import { useInboxWriteActions } from '../components/inbox/useInboxWriteActions';
import PublishApprovalCard, { PUBLISH_TOOL_NAME } from './inbox/PublishApprovalCard';
import InboxSection from './inbox/InboxSection';
import InboxGroupCard from './inbox/InboxGroupCard';
import ProactiveReportsPanel from './inbox/ProactiveReportsPanel';
import { parseInboxSectionsParam } from './inbox/inboxSectionsParam';
// QUEUE-PAGES-V5：本页私有版式词汇（分组小节 / 行内主次 / 空小节压行）
import '../styles/queue-pages-v5.css';
import './inbox/inbox-row.css';
import { showApiError } from '../utils/error';
import { useRaceGuard } from '../utils/raceGuard';
import { agentKindLabel } from '../utils/agent-label';
import { formatRelativeTime } from '../utils/timeFormat';
import { useAuthStore, isAdminUser } from '../store/auth';
import { isAdminOnlyRoute } from '../routes/route-registry';
import { useIsMobile } from '../hooks/useIsMobile';
import {
  isInboxAllClear,
  isSectionVisible,
  isSelfDeployment,
  blockedHours,
  loadInbox,
  sortInboxItemsByWaitingSince,
  truncateFailureReason,
  type InboxItem,
  type InboxSectionKey,
  type InboxSectionState,
  type InboxSections,
} from '../api/inbox';
import { formatIncidentCause, incidentCause, incidentTitleWithTaskName } from '../utils/incident';
import { isModelRouteBlockedError } from '../utils/model-route-error';

const { Text, Paragraph } = Typography;

/** 页面渲染顺序（与 api/inbox.ts 的小节键一一对应）。 */
const SECTION_ORDER: InboxSectionKey[] = [
  'deployments',
  'agentApprovals',
  'agentWaiting',
  // R279：紧跟等待输入——两者是「Agent 会话出了状况」的连续视角（还在等 / 已终止）。
  'agentFailures',
  // R280：「升级到人工」是 Agent 串出状况后的**第三站**（机器答不了，要你上）。
  'sopClarifications',
  // R286：阻塞工单紧跟在澄清之后——同一批工单的「前夜」（卡住未升级）与「当天」
  // （升级到人工），连续视角；与 `stalled` 分开是因为后者是会话维度。
  'sopBlocked',
  'stalled',
  'backlogged',
  'queueStall',
  'recentFailures',
];


/**
 * 只读参考小节（不提供处置动作，只给详情深链）。
 *
 * R279：`agentFailures` 也是只读——失败会话的处置（改配置 / 改预算 / 重跑）在会话
 * 详情页做，不在收件箱点按钮：同一行可能是配置问题、也可能是个例，收件箱不该替
 * 运营猜是哪一个（brief D4）。放行动作只有「去会话详情」。
 *
 * R280：`sopClarifications` 同样只读——答复澄清要看到 SOP 版本/上下文（该页的
 * 答复弹窗），本页只给「去哪个 SOP 看」的深链，不在这里猜答复方式。
 */
const READONLY_SECTIONS: ReadonlySet<InboxSectionKey> = new Set([
  'recentFailures',
  'agentFailures',
  'sopClarifications',
  // R286：阻塞工单同样只读——要不要取消/重派这张单取决于 SOP 版本与执行器现场，
  // 收件箱不该替运营猜处置方式；这里只给「去哪个 SOP 看」的深链。
  'sopBlocked',
]);

/** 副标题本地化组合：提交者前缀 / 工具名 + 理由；API 层只回原始字段。 */
/**
 * 主标题的本地化组合（API 层只回原始字段）。
 *
 * R280：澄清行的标题是执行器的**原始疑问**，可能是空串（`question` 未记录）——
 * 空标题会被读成「标题渲染坏了」，所以这里显式说「未记录原文」而不是留白。
 */
/** incident 行标题：uuid → 任务名（见 utils/incident）。 */
function inboxTitleText(item: InboxItem, t: ReturnType<typeof useTranslation>['t']): string {
  if (item.section === 'agentFailures') return incidentTitleWithTaskName(item.session, item.title);
  if (item.section === 'sopClarifications' && !item.title.trim()) {
    return t('inbox.sop.noQuestion');
  }
  // R286：`sopName: null`（读不到 / 空串 / 纯空白）⇒ 「（未命名 SOP）」。
  // **绝不退回 uuid**——一串十六进制对运营没有任何信息量，还会被误读成「已定位」。
  if (item.section === 'sopBlocked' && !item.title.trim()) {
    return t('inbox.sopBlocked.unnamed');
  }
  // 会话标题缺失：审批行类型不可知 ⇒ 「未命名会话」；等待会话行先回落类型标签，仍为空再回落未命名。
  // 与 AgentSessionsPage 同口径：不退回 sessionId。
  if (item.section === 'agentApprovals' && !item.title.trim()) {
    return t('agents.unnamedSession');
  }
  if (item.section === 'agentWaiting' && !item.title.trim()) {
    return agentKindLabel(item.session?.kind, t) || t('agents.unnamedSession');
  }
  return item.title;
}

function inboxSubtitleText(item: InboxItem, t: ReturnType<typeof useTranslation>['t']): string | undefined {
  if (item.section === 'deployments' && item.subtitle) {
    return t('inbox.subtitle.requester', { name: item.subtitle });
  }
  if (item.section === 'agentApprovals') {
    const reason = item.approval?.reason;
    return item.subtitle ? `${item.subtitle}${reason ? ` · ${reason}` : ''}` : undefined;
  }
  // R279/D4：失败原因**必须一眼可见**。会话没记 errorMessage 时明确说出来——
  // 留白会被读成「没有原因」和「读取失败」中不确切的那一个。
  //
  // 事件触发的 incident 会话（`kind=incident`，`context.aggregated=true`）另当别论：
  // 它的 `errorMessage` 是「AI 复盘自己为什么没跑」（如模型路由未配置），
  // 真正要处置的原因在 `context.samples[*].errorMessage`（例如 SSRF 拒绝）。
  // 直接把会话错误铺在行里，会把「执行被 SSRF 拦了」读成「AI 路由没配」——一条
  // 数字对、结论错的假事实。这里优先样本原因，会话错误只作「复盘失败」附注。
  if (item.section === 'agentFailures') {
    const cause = incidentCause(item.session);
    if (!cause) return item.subtitle ?? t('inbox.failed.noReason');
    const base = t('inbox.failed.incidentCause', { message: formatIncidentCause(cause, (address, appName) => (appName
      ? t('inbox.failed.executorOfflineWithApp', { address, app: appName })
      : t('inbox.failed.executorOffline', { address }))) });
    const agentError = item.session?.errorMessage?.trim();
    if (!agentError) return base;
    if (isModelRouteBlockedError(agentError)) {
      return `${base} · ${t('inbox.failed.analysisSkipped')}`;
    }
    return `${base} · ${t('inbox.failed.analysisFailed', {
      message: truncateFailureReason(agentError, 60) ?? agentError.slice(0, 60),
    })}`;
  }
  // R280：`SOP 名 · 第 N 轮`。SOP 名读不到（`sopName: null`）⇒ 「（未命名 SOP）」，
  // **绝不退回 uuid**——一串十六进制对运营没有任何信息量，还会被误读成「已定位」。
  if (item.section === 'sopClarifications') {
    const c = item.clarification;
    if (!c) return item.subtitle;
    const name = c.sopName ?? t('inbox.sop.unnamed');
    return `${name} · ${t('inbox.sop.round', { round: c.round })}`;
  }
  // R286：`第 N 轮` + `已阻塞 X 小时`。
  //
  // 两段各有各的「算不出」出口，都不许用别的数字顶上：
  // - `round: null` ⇒ 「第 — 轮」（它**不是**当前轮次，是触顶/卡住的那一轮；
  //   null = 没有可用澄清，编个 1 就是假事实）；
  // - 时长由 `blockedHours` 现算，`null` ⇒ 说「时刻未记录」，**不拿窗口 24 顶上**。
  if (item.section === 'sopBlocked') {
    const b = item.blockedAssignment;
    if (!b) return item.subtitle;
    const hours = blockedHours(b.blockedSince);
    const round = b.round === null
      ? t('inbox.sopBlocked.roundUnknown')
      : t('inbox.sopBlocked.round', { round: b.round });
    const since = hours === null
      ? t('inbox.sopBlocked.sinceUnknown')
      : t('inbox.sopBlocked.blockedFor', { hours });
    return `${round} · ${since}`;
  }
  return item.subtitle;
}

type InboxActingAction = 'approve' | 'reject' | 'grant' | 'deny' | 'resume';

/**
 * UX-AUDIT：详情深链若指向 ADMIN-only 路由（/agent-sessions、/sops 等），
 * 业务用户点了只会撞 403。这里统一判定并在渲染层隐藏链接，
 * 避免出现「看得见却打不开」的死路。
 */
function canFollowDetailUrl(url: string | undefined, canWrite: boolean): boolean {
  if (!url) return false;
  const pathname = url.split('?')[0];
  return canWrite || !isAdminOnlyRoute(pathname);
}

interface InboxRowActionsProps {
  item: InboxItem;
  canWrite: boolean;
  actingId: string | null;
  actingAction?: InboxActingAction | null;
  userId: number | null | undefined;
  onApprove: (item: InboxItem) => void;
  onReject: (item: InboxItem) => void;
  onDeny: (item: InboxItem) => void;
  onResume: (item: InboxItem) => void;
}

/** Agent 放行前须到审批页签核对工具参数；其余动作按小节、权限及可用性展示。 */
function InboxRowActions({
  item,
  canWrite,
  actingId,
  actingAction,
  userId,
  onApprove,
  onReject,
  onDeny,
  onResume,
}: InboxRowActionsProps) {
  const { t } = useTranslation();

  if (READONLY_SECTIONS.has(item.section)) {
    return canFollowDetailUrl(item.detailUrl, canWrite) ? (
      <Link to={item.detailUrl!} className="qp-act-link qp-tap-link">
        {t('inbox.action.viewDetail')}
      </Link>
    ) : null;
  }

  const self = isSelfDeployment(item.deployment, userId ?? null);
  const rowActing = actingId === item.id;
  const writeDisabled = !canWrite || self || rowActing;

  switch (item.section) {
    case 'deployments':
      return (
        <Space size={4} wrap>
          <Tooltip title={self ? t('inbox.selfApprovalHint') : undefined}>
            <Button
              size="small"
              type="primary"
              disabled={writeDisabled}
              loading={rowActing && actingAction === 'approve'}
              onClick={() => onApprove(item)}
            >
              {t('inbox.action.approve')}
            </Button>
          </Tooltip>
          <Tooltip title={self ? t('inbox.selfApprovalHint') : undefined}>
            <Button
              size="small"
              danger
              disabled={writeDisabled}
              loading={rowActing && actingAction === 'reject'}
              onClick={() => onReject(item)}
            >
              {t('inbox.action.reject')}
            </Button>
          </Tooltip>
          {canFollowDetailUrl(item.detailUrl, canWrite) && (
            <Link to={item.detailUrl!} className="qp-act-link qp-tap-link">
              {t('inbox.action.viewDetail')}
            </Link>
          )}
        </Space>
      );
    case 'agentApprovals': {
      // R396：卡点行（已批准但未生效）不能再「拒绝」——它已经是 granted。
      // 给的是事件时间线深链：让用户看「批了却没执行」的上下文，而不是再操作一次。
      const stalled = !!item.consumeFailureReason;
      return (
        <Space size={4} wrap>
          {canFollowDetailUrl(item.detailUrl, canWrite) && (
            <Link to={item.detailUrl!} className="qp-act-link qp-tap-link">
              {t(stalled ? 'diaginbox.action.viewEvents' : 'inbox.action.reviewApproval')}
            </Link>
          )}
          {!stalled && (
            <Button
              size="small"
              danger
              disabled={!canWrite || rowActing}
              loading={rowActing && actingAction === 'deny'}
              onClick={() => onDeny(item)}
            >
              {t('inbox.action.deny')}
            </Button>
          )}
        </Space>
      );
    }
    case 'agentWaiting':
    case 'stalled':
    case 'backlogged':
      return (
        <Space size={4} wrap>
          {item.canResume && (
            <Button
              size="small"
              type="primary"
              disabled={!canWrite || rowActing}
              loading={rowActing && actingAction === 'resume'}
              onClick={() => onResume(item)}
            >
              {t('inbox.action.resume')}
            </Button>
          )}
          {canFollowDetailUrl(item.detailUrl, canWrite) && <Link to={item.detailUrl!} className="qp-act-link qp-tap-link">{t('inbox.action.viewSession')}</Link>}
        </Space>
      );
    default:
      return null;
  }
}

interface InboxRowProps {
  item: InboxItem;
  canWrite: boolean;
  actingId: string | null;
  actingAction?: InboxActingAction | null;
  userId: number | null | undefined;
  onApprove: (item: InboxItem) => void;
  onReject: (item: InboxItem) => void;
  onGrant: (item: InboxItem) => void;
  onDeny: (item: InboxItem) => void;
  onResume: (item: InboxItem) => void;
}

/**
 * 一行待办的版式（标题 / 时间 / 副标题 + 右侧动作）。
 *
 * 为什么是模块级组件而不是页面里的局部闭包：页面组件体是 `check:size-caps` 的
 * 度量单元（单函数 > 300 行 ⇒ 红）。R279 加第八个小节后它已到 296 行——离红线
 * 只剩 4 行，下一个加个小节的人会先撞墙再拆，那时改动面已经更大。
 * 外提的是**纯版式**：动作回调仍由页面注入，`InboxRowActions` 的权限/动作块一行未动。
 */
function InboxRow({ item, canWrite, actingId, actingAction, userId, onApprove, onReject, onGrant, onDeny, onResume }: InboxRowProps) {
  const { t } = useTranslation();
  const subtitle = inboxSubtitleText(item, t);
  const title = inboxTitleText(item, t);
  // 只读参考小节（失败会话 / SOP 澄清 / 阻塞工单）没有处置动作，行整体降为次级墨色，
  // 扫读时与「需要动手」的待办行区分开（动作区仍只保留详情深链）。
  const readonly = READONLY_SECTIONS.has(item.section);
  // ADR-045：发布审批行（`sop_publish`）走专用卡——通用行只有「会话标题 · 工具名 ·
  // 理由」，主管看不到被批的是哪份方案、批下去会发生什么。判定只看工具名（逐工具
  // 审批闸，不随全局策略放宽），其余小节/行的版式与文案一行未动。
  // 分支放在模块级 `InboxRow` 里而不是页面组件体：`check:size-caps` 的度量单元是
  // 函数体（默认导出已 296 行，离 300 红线只剩 4 行）。
  if (item.section === 'agentApprovals' && item.approval?.toolName === PUBLISH_TOOL_NAME) {
    return (
      <div data-testid={`inbox-row-${item.section}`}>
        <PublishApprovalCard
          item={item}
          title={title}
          timeText={item.waitingSince ? formatRelativeTime(item.waitingSince, t) : t('inbox.noTimeInfo')}
          canWrite={canWrite}
          actingId={actingId}
          actingAction={actingAction}
          onGrant={onGrant}
          onDeny={onDeny}
        />
      </div>
    );
  }
  return (
    /*
     * QUEUE-PAGES-V5：行版式从四段内联 style 收进 `qp-row*` 类（border/gap/折行
     * 全在 CSS）。行为契约不变：`data-testid` 仍在行根，标题/时间/副标题/动作的
     * 层级与 DOM 顺序一致。
     */
    <div data-testid={`inbox-row-${item.section}`} className={`qp-row${readonly ? ' qp-row--readonly' : ''}`}>
      <div className="qp-row-main">
        <div className="qp-row-title">
          <span>{title}</span>
          <span className="qp-row-time">
            {item.section === 'stalled' ? t('inbox.inspectProgress') : item.waitingSince
              ? formatRelativeTime(item.waitingSince, t)
              : t('inbox.noTimeInfo')}
          </span>
          {item.consumeFailureReason && (
            <Tag
              color="red"
              data-testid={`inbox-stall-reason-${item.consumeFailureReason}`}
              title={t('diaginbox.stall.hint')}
            >
              {t(`diaginbox.stall.${item.consumeFailureReason}`)}
            </Tag>
          )}
        </div>
        {subtitle && <p className="qp-row-sub">{subtitle}</p>}
      </div>
      <div className="qp-row-actions">
        <InboxRowActions
          item={item}
          canWrite={canWrite}
          actingId={actingId}
          actingAction={actingAction}
          userId={userId}
          onApprove={onApprove}
          onReject={onReject}
          onDeny={onDeny}
          onResume={onResume}
        />
      </div>
    </div>
  );
}

export default function InboxPage() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const canWrite = isAdminUser(user);
  // R259：Dashboard「卡住与积压」行动行用 `?sections=stalled,backlogged,queueStall`
  // 深链过来；只渲染指定小节。未知/空值 ⇒ null（全量视图，不制造假空页）。
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionFilter = parseInboxSectionsParam(searchParams.get('sections'));

  const [sections, setSections] = useState<InboxSections | null>(null);
  const [loading, setLoading] = useState(true);
  // WEBUX-H1：顶层读失败不能只靠 toast——toast 一闪而过，页面会停在没有说明的
  // 空白/旧态。保留原始 error 交给页内 StateError（带重试 + 复制技术详情）。
  const [loadError, setLoadError] = useState<unknown>(null);
  const [filterMode, setFilterMode] = useState<InboxFilterMode>('all');
  const [query, setQuery] = useState('');
  // R12 · 375：小屏把三张分组卡做成手风琴——默认只展开第一组（首屏主操作可见），
  // 其余组折叠。桌面端 isMobile=false ⇒ 全部展开，DOM 与改动前一致。
  const isMobile = useIsMobile();
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const toggleGroup = (key: string, defaultExpanded: boolean) => {
    setGroupOverrides((prev) => ({ ...prev, [key]: !(prev[key] ?? defaultExpanded) }));
  };

  const guard = useRaceGuard();
  // UX-H1：AbortController 与序号守卫互补——序号守卫丢「晚到的旧响应」，
  // AbortController 在新 reload / 卸载时直接中止在途 HTTP 读，避免旧请求占连接、
  // 晚到抛取消错误。每轮 reload 换新 controller，旧 controller 先 abort。
  const abortRef = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    // UX-H1：并发两次拉取（手动刷新 / 动作后自动 reload / 小节重试）时，慢的旧响应
    // 后到不得覆盖新 sections。序号判据与 useAssignableExecutors、SopsPage detailSeq 同款。
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = guard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const next = await loadInbox(controller.signal);
      if (!guard.isLatest(seq)) return;
      setLoadError(null);
      setSections(next);
    } catch (err) {
      // 已被新 reload 取代 / 卸载中止：不弹错误、不写 sections。
      if (!guard.isLatest(seq) || controller.signal.aborted) return;
      showApiError(err);
      setLoadError(err);
    } finally {
      if (guard.isLatest(seq)) setLoading(false);
    }
  }, [guard]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 卸载时中止在途请求，避免组件卸载后回调写状态 / 抛取消错误。
  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  const {
    actingId,
    actingAction,
    rejectTarget,
    rejectReason,
    setRejectReason,
    setRejectTarget,
    confirmReject,
    handleApprove,
    openReject,
    handleGrant,
    handleDeny,
    handleResume,
  } = useInboxWriteActions(reload);

  // ── 渲染 ────────────────────────────────────────────────────────────────────

  const anyError = sections ? SECTION_ORDER.some((key) => sections[key].status === 'error') : false;
  // R278/D3 + R279：「清零」必须是被证实的事实。四条判据（全 ready / 计数已知 /
  // 队列未停摆 / 没有「只计入总数却没行」的待办）收在 api/inbox.isInboxAllClear
  // 里——页面只读一个布尔，判定不再散落在组件体里（check:size-caps 是结构闸）。
  const allClear = sections ? isInboxAllClear(sections) : false;
  const queueStall = sections?.queueStall.snapshot;
  // 分组标题、实际小节和筛选空态共享同一份交集。计数未知或读取失败的小节仍可见。
  const visibleGroups = sections ? INBOX_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.map((key) => sections[key]).filter((section) =>
      isSectionVisible(section)
      && (!sectionFilter || sectionFilter.has(section.key))
      && (filterMode === 'all' || (filterMode === 'readonly') === READONLY_SECTIONS.has(section.key)),
    ),
  })).filter((group) => group.sections.length > 0) : [];
  // 375 首屏默认展开组：优先第一个**有行**的分组（部署/审批都为空时自动落到
  // 等待输入组，接管/恢复主按钮仍会在首屏）；全空时展开第一组显示空态说明。
  const defaultExpandedGroupKey = visibleGroups.find((group) =>
    group.sections.some((section) => section.items.length > 0),
  )?.key ?? visibleGroups[0]?.key;

  const showFullInbox = () => {
    setFilterMode('all');
    if (sectionFilter) {
      const remainingParams = new URLSearchParams(searchParams);
      remainingParams.delete('sections');
      setSearchParams(remainingParams, { replace: true });
    }
  };

  // 行的 JSX 已外提为模块级 `InboxRow`（与 `InboxRowActions` 同理）：这里是
  // 「把已有动作回调绑到当前身份/权限上」的唯一接线点，不再持有 40 行版式。
  const renderRow = (item: InboxItem) => (
    <InboxRow
      key={item.id}
      item={item}
      canWrite={canWrite}
      actingId={actingId}
      actingAction={actingAction}
      userId={user?.id}
      onApprove={handleApprove}
      onReject={openReject}
      onGrant={handleGrant}
      onDeny={handleDeny}
      onResume={handleResume}
    />
  );

  // 搜索和排序只作用于可见小节内已读到的行，不改变小节的可见性。
  // 分组计数与 renderSection 必须共用同一套行过滤口径，避免搜索后分母仍失真。
  const filterSectionItems = (section: InboxSectionState) => query.trim()
    ? section.items.filter((item) =>
        matchesInboxQuery(
          { title: inboxTitleText(item, t), subtitle: inboxSubtitleText(item, t), approval: item.approval },
          query,
        ),
      )
    : section.items;

  const renderSection = (section: InboxSectionState) => {
    const filtered = filterSectionItems(section);

    return (
      <InboxSection
        key={section.key}
        sectionKey={section.key}
        section={section}
        rows={sortInboxItemsByWaitingSince(filtered).map(renderRow)}
        queueStall={queueStall ?? undefined}
        canFollowSessions={canFollowDetailUrl('/agent-sessions', canWrite)}
        onRetry={() => void reload()}
        mobile={isMobile}
      />
    );
  };

  return (
    <div data-testid="inbox-page" className="cx-page cx-list-page">
      <PageHeader
        title={t('inbox.title')}
        description={<span className="qp-page-desc">{t(canWrite ? 'inbox.description' : 'dashboard.createFirstHint')}</span>}
        extra={<Button icon={<ReloadOutlined aria-hidden />} onClick={() => void reload()} loading={loading}>{t('inbox.action.refresh')}</Button>}
      />

      {sections === null && loadError ? (
        <StateError
          error={loadError}
          title={t('inbox.loadFailed')}
          onRetry={() => void reload()}
        />
      ) : loading && !sections ? (
        <PageSkeleton variant="cards" rows={4} />
      ) : allClear ? (
        <div className="cx-card">
          <div className="cx-card-body">
            <div className="cx-empty">
              <p className="cx-empty-title">{t('inbox.empty.title')}</p>
              <p className="cx-empty-desc">{t('inbox.empty.description')}</p>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/*
           * QUEUE-PAGES-V5：三个分段 + 裸搜索框收进一条 `cx-toolbar`。
           *
           * 此前 `全部 / 需处理 / 只读关注`（antd Radio 组）在左、搜索框在下一行
           * 且各自带独立外边距，两个控件像两套筛选体系。现在它们是同一条工具条的
           * 两段：分段在左、搜索右对齐（`cx-toolbar-spacer`），窄屏自动换行。
           */}
          <div className="cx-card qp-panel">
            <div className="cx-toolbar">
              <div className="cx-toolbar-row">
                <InboxFilterBar value={filterMode} onChange={setFilterMode} />
                <span className="cx-toolbar-spacer" />
                <Input
                  allowClear
                  className="cx-toolbar-search"
                  aria-label={t('nav.search.aria')}
                  prefix={<SearchOutlined aria-hidden />}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
            </div>
          </div>
          {!canWrite && (
            <Space wrap data-testid="inbox-user-actions">
              <Link to="/workbench" className="qp-tap-link">{t('nav.workbench')}</Link>
              <Link to="/executions" className="qp-tap-link">{t('nav.executions')}</Link>
            </Space>
          )}
          {visibleGroups.length === 0 && (
            <div className="cx-card" data-testid="inbox-filtered-empty">
              <div className="cx-card-body cx-empty">
                <h2 className="cx-empty-title">{t('inbox.filter.empty')}</h2>
                <Button onClick={showFullInbox}>{t('inbox.filter.viewFullInbox')}</Button>
              </div>
            </div>
          )}
          {visibleGroups.map((group) => {
            // 搜索时强制展开全部组：否则命中项藏在折叠组里，等于「搜了但看不见」。
            const defaultExpanded = group.key === defaultExpandedGroupKey;
            const expanded = !isMobile
              || query.trim().length > 0
              || (groupOverrides[group.key] ?? defaultExpanded);
            const itemCount = group.sections.reduce((sum, section) => sum + filterSectionItems(section).length, 0);
            return (
              <InboxGroupCard
                key={group.key}
                group={group}
                itemCount={itemCount}
                mobile={isMobile}
                expanded={expanded}
                onToggle={() => toggleGroup(group.key, defaultExpanded)}
              >
                {group.sections.map(renderSection)}
              </InboxGroupCard>
            );
          })}
        </>
      )}

      {/* R39：数字员工主动汇报区块。与待办小节分开渲染——它读的是
          /employee-proactive 报表端点，读失败只在本区块内提示，不把整个收件箱拖进
          错误态；全清零时也要能看（汇报过什么都没发生过，与待办是否清零无关）。 */}
      <ProactiveReportsPanel />

      {anyError && <Text type="secondary" style={{ fontSize: 12 }}>{t('inbox.partialErrorHint')}</Text>}

      <Modal
        open={!!rejectTarget}
        title={t('inbox.rejectConfirm.title')}
        okText={t('inbox.rejectConfirm.okText')}
        okButtonProps={{ danger: true }}
        cancelText={t('inbox.action.cancel')}
        confirmLoading={actingId === rejectTarget?.id && actingAction === 'reject'}
        onCancel={() => setRejectTarget(null)}
        onOk={() => void confirmReject()}
      >
        <Paragraph style={{ marginTop: 8, wordBreak: 'break-word' }}>
          {rejectTarget ? rejectTarget.title : ''}
        </Paragraph>
        <Input.TextArea
          rows={3}
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder={t('inbox.rejectConfirm.reasonPlaceholder')}
        />
      </Modal>
    </div>
  );
}
