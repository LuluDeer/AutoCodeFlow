import type { HTMLAttributes } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert, Button, Drawer, Empty, Form, Input, Modal,
  Pagination, Segmented, Space, Table, Tabs, Tag, Typography, theme,
} from 'antd';
// TOAST-01：与全站一致走 utils/toast 出口（App 实例优先，暗色主题下样式正确；
// 此前直接用 antd message 是本文件的历史偏离）。
import { message } from '../utils/toast';
// 归档被 409 拒绝时的二段确认（取消指派 → 重试归档）
import { Modal as confirmModal } from '../utils/modal';
// 归档/恢复的 409（有未结束指派）要透出后端文案而非通用失败
import { showApiError } from '../utils/error';
import {
  FileAddOutlined, FileTextOutlined, ReloadOutlined,
  RobotOutlined, SearchOutlined, VideoCameraOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';

import PageHeader from '../components/PageHeader';
// QUEUE-PAGES-V5：本页私有版式词汇（页头描述限宽 / 面板底栏 / 行内操作主次）
import '../styles/queue-pages-v5.css';
// UI-08：首屏数据未达时以 Skeleton 替代表格 Spin（ApplicationListPage 同款）
import PageSkeleton from '../components/PageSkeleton';
import ActionableEmptyState from '../components/feedback/ActionableEmptyState';
import StateError from '../components/StateError';
// UX-06 第二扫：SOP 域裸枚举收敛到唯一事实源（状态/工单状态/机器验收状态）
import {
  sopAssignmentStatusLabel,
  sopStatusLabel,
  sopVerificationStatusLabel,
} from '../utils/sop-label';
// P3 审计：SOP 状态/工单状态/机器验收状态 → Tag color 映射收敛到 utils/status-color 单一事实源
import {
  SOP_ASSIGNMENT_STATUS_COLOR,
  SOP_STATUS_COLOR,
  SOP_VERIFICATION_STATUS_COLOR,
} from '../utils/status-color';
// UI-09 第三轮：≤768px 表格 → 卡片列表的结构级降级（对齐 TaskListPage/
// ApplicationListPage 的 MOBILE-CARD-01 先例；断点与 index.css ui09 媒体查询同值）
import { useIsMobile } from '../hooks/useIsMobile';
// A11Y-DRAWER-01：SOP 详情抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
import { useDrawerA11y } from '../hooks/useDrawerA11y';
// UIUX-F-3：列表 load 序号守卫（与 AgentSessionsPage 共用同一实现）
import { useRaceGuard } from '../utils/raceGuard';
import { scrollToSectionWhenReady } from '../utils/scroll-when-ready';
import { sopsApi } from '../api/sops';
import { applicationsApi } from '../api/applications';
import { useAuthStore, isAdminUser } from '../store/auth';
// P3-1 / R289：弹窗、指派操作单元格与澄清列表外提至 pages/sops/（守页面体量棘轮）
import { useAssignableExecutors } from './sops/useAssignableExecutors';
import AssignSopModal from './sops/AssignSopModal';
import AssignmentActionCell from './sops/AssignmentActionCell';
import AssignmentClarificationsList from './sops/AssignmentClarificationsList';
import CancelAssignmentModal from './sops/CancelAssignmentModal';
import EditDraftModal from './sops/EditDraftModal';
import PublishSopModal from './sops/PublishSopModal';
import { SopDetailHeaderActions, SopRowActions } from './sops/SopToolActions';
import { SopToolModals } from './sops/SopToolModals';
import { SopVersionsTab } from './sops/SopVersionsTab';
import { useSopToolModals } from './sops/useSopToolModals';
import { useCancelAssignment } from './sops/useCancelAssignment';
// Round13-B：澄清答复的提交前判据（sop_amended 必须有修订内容，与后端同口径）
import { planClarificationReply } from './sops/reply-plan';
import ReplyClarificationModal from './sops/ReplyClarificationModal';
import { ASSIGN_SOP_FIELD_ID } from './sops/assign-field-ids';
import { REPLY_SOP_FIELD_ID } from './sops/reply-field-ids';
import {
  REASSIGNABLE_ASSIGNMENT_STATUSES,
  assignmentRowDomId,
  dispatchInboxRefresh,
  extractApiErrorCode,
  resolveSopDeepLink,
  type SopDeepLinkTarget,
} from './sops/sop-deeplink';
// SOPS-TIME-01：时间列统一走 formatDateTime（locale 感知 + 空值回退 '—'）
import { formatDateTime } from '../utils/timeFormat';
import type { Sop, SopAssignment, SopClarification, SopMedia, SopVersion } from '../api/sops';

/**
 * P5/P6：SOP 管理页（ADMIN-only）。
 *
 * 列表 + 详情抽屉（版本历史 / 指派与澄清）。front-matter 是「文档 + 契约」
 * 的机器侧（设计文档 04 §1），发布/指派动作只对 published 状态开放。
 */

const { Text, Paragraph } = Typography;

/** UI-08：首屏 Skeleton 渲染判据——初次加载（无数据）且未出错时以骨架屏替代表格 Spin */
function shouldShowSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

function statusTag(status: Sop['status'], t: (key: string) => string) {
  // UX-06 第二扫：不再裸渲染 {status}（draft/published/deprecated → sops.status.*）
  const color = SOP_STATUS_COLOR[status] ?? 'default';
  return <Tag color={color}>{sopStatusLabel(status, t)}</Tag>;
}

function assignmentStatusTag(status: SopAssignment['status'], t: (key: string) => string) {
  // UX-06 第二扫：不再裸渲染 {status}（7 值工单状态机 → sops.assignmentStatus.*）
  return <Tag color={SOP_ASSIGNMENT_STATUS_COLOR[status] ?? 'default'}>{sopAssignmentStatusLabel(status, t)}</Tag>;
}

/**
 * 候选包交付回报识别：`completed` 只代表包已生成并进入 executor_packages 通道，
 * 后端把 `pending_deploy` / `autoDeployed: false` / `deploymentNote` 写进 resultJson，
 * 此处据此把「包在哪、下一步怎么上线」如实展示给管理员。
 *
 * `packageRef` 有两种上报形态（都要兼容，不能把对象 String 成 `[object Object]`）：
 *   · 字符串（旧）：只有包名/引用，**没有**稳定 packageId，无法「转为应用」，只展示；
 *   · 对象 `{ packageId, name, version }`（桌面 agent，agent-host.ts:1332）：
 *     带稳定 packageId，ADMIN 才可据此调用候选包转应用接口。
 */
interface CandidatePackageInfo {
  /** 展示/复制的包引用：字符串原样；对象取 packageId（缺失时退化为 name@version）。 */
  packageRef: string;
  /** 对象形态且带非空 packageId 时才能转应用；字符串形态恒为 null。 */
  packageId: string | null;
  deploymentNote: string | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function candidatePackageInfo(a: SopAssignment): CandidatePackageInfo | null {
  const result = a.resultJson;
  if (!result || typeof result !== 'object') return null;
  if (result.deploymentStatus !== 'pending_deploy' && result.autoDeployed !== false) return null;
  const raw = result.packageRef as unknown;
  if (raw === undefined || raw === null) return null;
  let packageRef: string | null;
  let packageId: string | null = null;
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    packageId = nonEmptyString(rec.packageId);
    const name = nonEmptyString(rec.name);
    const version = nonEmptyString(rec.version);
    packageRef = packageId
      ?? (name ? (version ? `${name}@${version}` : name) : null);
  } else {
    packageRef = String(raw).trim() || null;
  }
  if (!packageRef) return null;
  const deploymentNote = nonEmptyString(result.deploymentNote);
  return { packageRef, packageId, deploymentNote };
}

function renderCandidatePackageCell(
  info: CandidatePackageInfo,
  t: (key: string) => string,
  promote: { onPromote: (info: CandidatePackageInfo) => void; busy: boolean } | null = null,
) {
  const displayRef = info.packageRef.length > 16 ? `${info.packageRef.slice(0, 16)}…` : info.packageRef;
  return (
    <Space orientation="vertical" size={4} style={{ maxWidth: 260 }}>
      <Tag color="warning">{t('sops.candidatePackage.pendingDeployTag')}</Tag>
      <Text type="secondary" style={{ fontSize: 12 }}>
        {info.deploymentNote ?? t('sops.candidatePackage.notAutoDeployed')}
      </Text>
      <div>
        <Text copyable={{ text: info.packageRef }} title={info.packageRef} style={{ fontSize: 12 }}>
          {displayRef}
        </Text>
      </div>
      <div style={{ fontSize: 12 }}>
        {t('sops.candidatePackage.nextStep')}{' '}
        <Link to="/applications">{t('sops.candidatePackage.goApplications')}</Link>
      </div>
      {promote && info.packageId && (
        <div>
          <Button
            size="small"
            disabled={promote.busy}
            onClick={(e) => {
              // 按钮位于指派行内：不得触发行的展开/导航等旁路副作用。
              e.stopPropagation();
              e.preventDefault();
              promote.onPromote(info);
            }}
          >
            {t('sops.candidatePackage.promoteBtn')}
          </Button>
        </div>
      )}
    </Space>
  );
}

/**
 * DEEPLINK-NORETRY（运行时审计）：深链单取失败后**不得**自动重试。
 *
 * 旧实现 catch 里复位 `deepLinkApplied.current = null`（本意是「让重试按钮能
 * 重新走到这条拉取路径」）。但去重键一旦清空，深链 effect 的**任何**依赖变化都
 * 会重跑——而依赖里有 `items`（列表行）与 `openDetail`（`useCallback([t])`）。
 * 真实时序必然命中：深链 effect 与列表 `load()` 同时起跑，单取先失败（列表还在
 * 飞），随后 `load()` 落地 ⇒ `items` 变化 ⇒ **用户没点任何东西却自动重打一发
 * 单取**。若第二发成功，抽屉自动打开、StateError 一闪而过，重试入口消失——
 * 正是这条错误态要解决的问题本身；若第二发也失败，只是白打一发。
 *
 * 现在去重键 = `deepLink.key`：只有换另一条深链才换键，catch 不再复位 ref。
 * R20/task-82 B 起失败会清掉 URL 里的 sop/assignment（见 loadDeepLinkTarget），
 * effect 随后走「无深链」分支复位 ref；用户点「重试」由 failedDeepLink 记住的
 * 目标重放，不依赖 URL、也不经过本 effect。反证见
 * `__tests__/sops-deeplink-failure-auto-retry.test.tsx`。
 */

/**
 * 机器验收状态 Tag（切片 D1）：unverified=灰/passed=绿/failed=红/unclear=橙；
 * null（迁移前存量行）走中性 default + 「无验收」文案。
 */
function verificationStatusTag(
  status: SopAssignment['verificationStatus'],
  t: (key: string) => string,
) {
  const color = status ? (SOP_VERIFICATION_STATUS_COLOR[status] ?? 'default') : 'default';
  return <Tag color={color}>{sopVerificationStatusLabel(status, t)}</Tag>;
}

/**
 * A11Y-SOPS-01（2026-10-29 第 4 轮 INDEX §3-4）：四个弹窗的字段 id。
 *
 * 弹窗此前只有 placeholder、没有可见标签——输入后字段名即消失，读屏只报
 * 「编辑框 / 组合框」，视觉用户也失去「这一格填什么」。这与 WEB-6
 * （AgentSessionsPage 新建会话弹窗）是同一病因的另一型：那里标签是
 * `<Text>` 纯视觉文本，这里连纯视觉文本都没有。
 *
 * 改法与 WEB-6 同源：`<Form.Item label htmlFor={…}>` 渲染 `<label for>`，
 * 控件吃同一个 `id` —— **可见标签与可访问名同一个 DOM 节点、同一个 t()
 * 词条**，不新增 `aria-label`（那会让读屏与视觉各读一份，迟早漂移）。
 * `Form component={false}` 不产 <form>，状态仍由 useState 持有，提交载荷零变化。
 *
 * id 集中在此常量：改一处漏一处，`getByLabelText` 的用例会立刻转红。
 */
const SOPS_FIELD_ID = {
  draftSlug: 'sops-draft-slug',
  draftTitle: 'sops-draft-title',
  draftFrontMatter: 'sops-draft-front-matter',
  draftBody: 'sops-draft-body',
  // 答复弹窗的四个 id 与指派弹窗的两个 id 的**消费点**已随弹窗外提到
  // pages/sops/（ReplyClarificationModal.tsx / AssignSopModal.tsx），
  // 但 id 值仍是同一份事实源（reply-field-ids.ts / assign-field-ids.ts）——
  // 此处保留引用，以便「四个弹窗 12 个字段 id」的清单仍在一处可读。
  ...REPLY_SOP_FIELD_ID,
  ...ASSIGN_SOP_FIELD_ID,
  publishBump: 'sops-publish-bump',
  publishChangelog: 'sops-publish-changelog',
} as const;

/**
 * 弹窗字段标签的间距口径：改造前是 `Space size="small"`（8px gap），
 * Form.Item 默认 24px 会把弹窗撑长，故统一压回 0 交给 Space 的 gap 管。
 */
const FIELD_ITEM_STYLE = { marginBottom: 0 } as const;

/** UX-OPT-7：SOP 真正零数据空态的一键起步引导（模块级函数，避免拉长主组件）。 */
function renderSopsZeroEmpty(
  t: ReturnType<typeof useTranslation>['t'],
  actions: {
    onNewDraft: () => void;
    onFromVideo: () => void;
    onWorkbench: () => void;
  },
) {
  return (
    <ActionableEmptyState
      testId="sops-empty-starters"
      dataKind="zero"
      icon={<FileTextOutlined aria-hidden />}
      title={t('sops.empty')}
      description={t('sops.emptyStarter.desc')}
      startersLabel={t('sops.emptyStarter.guide')}
      starters={[
        {
          key: 'new-draft',
          title: t('sops.emptyStarter.draft.title'),
          description: t('sops.emptyStarter.draft.desc'),
          badge: t('sops.emptyStarter.draft.badge'),
          icon: <FileAddOutlined />,
          testId: 'sops-starter-new-draft',
          onClick: actions.onNewDraft,
        },
        {
          key: 'from-video',
          title: t('sops.emptyStarter.video.title'),
          description: t('sops.emptyStarter.video.desc'),
          icon: <VideoCameraOutlined />,
          testId: 'sops-starter-from-video',
          onClick: actions.onFromVideo,
        },
        {
          key: 'workbench',
          title: t('sops.emptyStarter.workbench.title'),
          description: t('sops.emptyStarter.workbench.desc'),
          icon: <RobotOutlined />,
          testId: 'sops-starter-workbench',
          onClick: actions.onWorkbench,
        },
      ]}
    />
  );
}

type SopStatusFilter = 'all' | Sop['status'];

const SOP_ROW_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, .ant-popover, .ant-popconfirm';

function isInteractiveRowClick(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(SOP_ROW_INTERACTIVE_SELECTOR) !== null;
}

function filterSopsByQuery(items: Sop[], rawQuery: string): Sop[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (s) => s.slug.toLowerCase().includes(q) || (s.title ?? '').toLowerCase().includes(q),
  );
}

function SopsFilterToolbar({
  statusFilter, searchQuery, isEn, t, onStatusChange, onSearchChange, onReset,
}: {
  statusFilter: SopStatusFilter; searchQuery: string; isEn: boolean;
  t: ReturnType<typeof useTranslation>['t'];
  onStatusChange: (next: SopStatusFilter) => void;
  onSearchChange: (next: string) => void;
  onReset: () => void;
}) {
  const searchPlaceholder = isEn ? 'Search slug or title (current page)' : '搜索标识或标题（当前页）';
  return (
    <div className="cx-toolbar" data-testid="sops-toolbar">
      <div className="cx-toolbar-row">
        <Segmented<SopStatusFilter>
          data-testid="sops-status-filter"
          value={statusFilter}
          onChange={onStatusChange}
          options={[
            { value: 'all', label: isEn ? 'All' : '全部' },
            { value: 'draft', label: t('sops.status.draft') },
            { value: 'published', label: t('sops.status.published') },
            { value: 'deprecated', label: t('sops.status.deprecated') },
          ]}
        />
        <Input
          className="cx-toolbar-search"
          allowClear
          data-testid="sops-search-input"
          prefix={<SearchOutlined aria-hidden />}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
        />
        {(statusFilter !== 'all' || searchQuery.trim().length > 0) && (
          <Button onClick={onReset}>{t('common.clearFilters')}</Button>
        )}
      </div>
    </div>
  );
}

const ASSIGNMENT_DETAIL_CONCURRENCY = 4;

async function fetchAssignmentDetailsBounded(
  asg: readonly SopAssignment[],
  isLatest: () => boolean,
): Promise<{
  clarifications: Record<string, SopClarification[]>;
  media: Record<string, SopMedia[]>;
  mediaError: unknown;
}> {
  const clarifications: Record<string, SopClarification[]> = {};
  const media: Record<string, SopMedia[]> = {};
  let mediaError: unknown = null;
  let cursor = 0;
  const worker = async () => {
    while (cursor < asg.length && isLatest()) {
      const a = asg[cursor++];
      const [clarRes, mediaRes] = await Promise.allSettled([
        sopsApi.assignment(a.id),
        sopsApi.assignmentMedia(a.id),
      ]);
      if (!isLatest()) return;
      if (clarRes.status === 'fulfilled') clarifications[a.id] = clarRes.value.clarifications;
      if (mediaRes.status === 'fulfilled') {
        media[a.id] = mediaRes.value;
      } else {
        media[a.id] = [];
        if (mediaError === null) mediaError = mediaRes.reason ?? new Error('media load failed');
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(ASSIGNMENT_DETAIL_CONCURRENCY, asg.length) }, worker),
  );
  return { clarifications, media, mediaError };
}

export default function SopsPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const { token } = theme.useToken();
  const navigate = useNavigate();
  // UI-09 第三轮：≤768px 结构级降级开关（表格→卡片、抽屉满宽）
  const isMobile = useIsMobile();
  // A11Y-DRAWER-01：详情抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
  const drawerA11y = useDrawerA11y();
  const [items, setItems] = useState<Sop[]>([]);
  const itemsSigRef = useRef(''); // R5：轮询浅比较签名（列表列字段）
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState<SopStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  // 2026-10-23：归档/恢复逐行 loading（同一时刻只允许一个动作在飞）。
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<Sop | null>(null);
  // 2026-10-23：详情抽屉的 Tab 改为**受控**。原因：归档被 409 拒绝时，
  // 「先看看这些未结束指派」需要直接把抽屉打开到「指派」Tab——非受控 Tab
  // 只能停在默认的第一个 Tab，用户还得自己再点一次。
  const [detailTab, setDetailTab] = useState('contract');
  const [versions, setVersions] = useState<SopVersion[]>([]);
  const [assignments, setAssignments] = useState<SopAssignment[]>([]);
  // R149-F4：详情抽屉的两个取数面此前既无 loading 也无错误态——失败只弹一条
  // 一闪而过的 toast（且文案说的是「列表」），三个 Tab 停在「暂无数据」。
  // versions/assignments 来自同一个 Promise.all，故共用一份 loading/error。
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);
  const {
    runnerTarget, diffTarget, debugTarget, openRunner, closeRunner, openDebugger, closeDebugger,
    openRowDiff, openDetailDiff, openDetailVersionCompare, openDetailWorkingCopyDiff, closeDiff,
  } = useSopToolModals({ detail, versions, detailLoading, detailError });
  // 指派媒体逐条读取失败：局部错误态（不再写 [] 伪装成「没有媒体」）
  const [mediaError, setMediaError] = useState<unknown>(null);
  const [clarifications, setClarifications] = useState<Record<string, SopClarification[]>>({});
  const [draftOpen, setDraftOpen] = useState(false);
  const [draft, setDraft] = useState({ slug: '', title: '', frontMatterYaml: '', bodyMarkdown: '' });
  // SOP-DRAFT-EDIT-UI：草稿内容编辑弹窗的 target（null = 关闭）。仅 status==='draft' 可达。
  const [editTarget, setEditTarget] = useState<Sop | null>(null);
  // SOPS-DRAFT-01：新建草稿提交中——Modal confirmLoading + 防重复提交
  const [creatingDraft, setCreatingDraft] = useState(false);
  // P6 升级环收口：人工回复澄清（escalated_to_human / pending）
  const [replyTarget, setReplyTarget] = useState<{ assignmentId: string; clarificationId: string } | null>(null);
  const [reply, setReply] = useState<{ resolution: 'answered' | 'sop_amended'; answer: string; amendedYaml: string; amendedBody: string }>({
    resolution: 'answered',
    answer: '',
    amendedYaml: '',
    amendedBody: '',
  });
  const [replying, setReplying] = useState(false);
  // 指派对话框（P5 核心动作此前无 UI 入口）：版本 + 租约内可接单执行器
  const [assignTarget, setAssignTarget] = useState<Sop | null>(null);
  const [assignForm, setAssignForm] = useState<{ version: string; executorId: string }>({ version: '', executorId: '' });
  // P3-1：可接指派执行器的三态取数（loading / ready / error）——外提在
  // pages/sops/useAssignableExecutors.ts。此前这里是「一个数组 + 一条 toast」，
  // 于是「读取失败」与「读到空列表」被压成同一个信号（读取失败 ≠ 数据为空）。
  const assignable = useAssignableExecutors();
  const [assigning, setAssigning] = useState(false);
  // SOP-PUBLISH-UI-01（P1 审计）：发布对话框。后端 `POST /sop/:id/publish` 早已
  // 存在，但 sopsApi.publish 在本仓**零调用方**——UI 创建的 SOP 永远无法发布
  // （只能 curl）。契约（PublishSopDto）：bump ∈ patch/minor/major（缺省 patch）、
  // changelog ≤2000 字；成功返回 { sop, version }。发布是重要动作，弹窗即确认：
  // 明确选定版本档位并点「确认发布」后才发请求。
  const [publishTarget, setPublishTarget] = useState<Sop | null>(null);
  const [publishForm, setPublishForm] = useState<{ bump: 'patch' | 'minor' | 'major'; changelog: string }>({
    bump: 'patch',
    changelog: '',
  });
  const [publishing, setPublishing] = useState(false);
  // 指派媒体（截图/录屏——执行器回传的证据，此前在 UI 不可见）
  const [media, setMedia] = useState<Record<string, SopMedia[]>>({});
  // R289：深链高亮指派
  const [highlightedAssignmentId, setHighlightedAssignmentId] = useState<string | null>(null);
  // 深链带了 assignment 但当前 SOP 的指派列表里找不到（已终态/已归档/链接过期）⇒ 顶部中性提示。
  const [assignmentLinkMissing, setAssignmentLinkMissing] = useState(false);
  // PROMOTE-CANDIDATE-PACKAGE：候选包 → 应用（ADMIN only）。只建/更新应用行，
  // **不**走部署路径——部署仍需在应用页发起并走审批，故成功后只给直达链接。
  const isAdmin = useAuthStore((s) => isAdminUser(s.user));
  const [promotingPackageId, setPromotingPackageId] = useState<string | null>(null);
  const [promotedApp, setPromotedApp] = useState<{ id: string; name: string } | null>(null);

  // B-14：silent 轮询不闪 loading（定时器每 15s 触发，spinner 抖动是纯噪音）
  // UX-05（对齐 ExecutorPackagesPage/TaskTemplatesPage 先例）：首次/手动加载失败
  // 必须落到页内错误块——此前只弹一条一闪而过的 toast，表格停在「暂无数据」
  // 空态，把读取失败谎报成「还没有任何 SOP」。
  const [loadError, setLoadError] = useState<unknown>(null);
  // 静默轮询失败 ≠ 列表是最新的：保留旧数据但打上陈旧标记（非阻断提示 + 重试）
  const [loadStale, setLoadStale] = useState<unknown>(null);
  // UIUX-F-3（审计 P2-2，对齐 AgentSessionsPage 同名实现的 RACE-POLL 守卫）：
  // load 有三个并发入口——翻页 effect、15s 静默轮询、写后手动刷新。无「谁是
  // 最新」判据时，第 1 页的慢响应可晚于第 2 页到达：分页器停在第 2 页而表格
  // 显示第 1 页；轮询旧页响应也能盖掉刚翻到的新页。序号守卫同款：过期响应
  // 一律丢弃，silent 与非 silent 共用同一判据（否则轮询仍可能盖掉手动刷新）。
  const raceGuard = useRaceGuard();
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = raceGuard.next();
    if (!opts?.silent) setLoading(true);
    try {
      const res = await sopsApi.list(
        statusFilter === 'all' ? { page, pageSize } : { status: statusFilter, page, pageSize },
      );
      if (!raceGuard.isLatest(seq)) return; // 过期响应：丢弃（不覆盖更新的一页）
      const nextSig = JSON.stringify(res.items, ['id', 'status', 'title', 'slug', 'currentVersion', 'updatedAt']); // R5 浅比较
      if (nextSig !== itemsSigRef.current) { itemsSigRef.current = nextSig; setItems(res.items); }
      setTotal(res.total);
      // 成功即清错误（后台静默拍自愈同效）
      setLoadError(null);
      setLoadStale(null);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      // B-14：后台轮询失败静默——不弹 toast 打断用户，但必须标记「数据可能不是最新」，
      // 并给重试入口；此前旧数据被无声保留，用户以为看到的是实时状态。
      if (!opts?.silent) {
        setLoadError(err);
        message.error(t('sops.loadFailed'));
      } else {
        setLoadStale(err);
      }
    } finally {
      if (raceGuard.isLatest(seq) && !opts?.silent) setLoading(false);
    }
  }, [page, pageSize, statusFilter, t, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  // B-14：15s 轮询自动刷新（失焦暂停，定时器保留、回前台下一拍恢复——
  // 对齐 ExecutionsPage 15s 兜底轮询先例）。SOP 列表/工单状态是协作面的
  // 只读投影，人工不刷新就看不到澄清升级与执行进展。
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load({ silent: true });
    }, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  // SOPS-RACE-01：openDetail 无取消机制，快速连点两行时旧详情的响应可晚于
  // 新详情 resolve，把 versions/assignments/澄清覆盖成旧行的数据。每次调用
  // 自增 fetchSeq，仅最后一次请求允许 setState（与 AppDeploymentPage 同款）。
  const detailSeq = useRef(0);
  const assignmentHydratedSeq = useRef(-1);

  const hydrateAssignments = useCallback(async (asg: SopAssignment[], seq: number) => {
    if (asg.length === 0 || assignmentHydratedSeq.current === seq) return;
    assignmentHydratedSeq.current = seq;
    const res = await fetchAssignmentDetailsBounded(asg, () => seq === detailSeq.current);
    if (seq !== detailSeq.current) return;
    setClarifications(res.clarifications);
    setMedia(res.media);
    if (res.mediaError !== null) setMediaError(res.mediaError);
  }, []);

  const openDetail = useCallback(async (sop: Sop, tab = 'contract', targetAssignmentId?: string | null) => {
    setDetailTab(tab);
    const seq = ++detailSeq.current;
    assignmentHydratedSeq.current = -1;
    setDetail(sop);
    setVersions([]);
    setAssignments([]);
    setClarifications({});
    setMedia({});
    setHighlightedAssignmentId(null);
    setAssignmentLinkMissing(false);
    setDetailLoading(true);
    setDetailError(null);
    setMediaError(null);
    try {
      const [vs, asg] = await Promise.all([sopsApi.versions(sop.id), sopsApi.assignments(sop.id)]);
      if (seq !== detailSeq.current) return;
      setVersions(vs);
      setAssignments(asg);
      if (targetAssignmentId && asg.some((a) => a.id === targetAssignmentId)) {
        setHighlightedAssignmentId(targetAssignmentId);
        setAssignmentLinkMissing(false);
        scrollToSectionWhenReady(assignmentRowDomId(targetAssignmentId));
      } else {
        setHighlightedAssignmentId(null);
        // 深链目标不在当前指派列表：不静默——给一条中性提示，避免误以为列表漏载。
        setAssignmentLinkMissing(!!targetAssignmentId);
      }
      if (tab === 'assignments') void hydrateAssignments(asg, seq);
    } catch (err: unknown) {
      if (seq !== detailSeq.current) return;
      setDetailError(err);
      message.error(t('sops.detailLoadFailed'));
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }, [hydrateAssignments, t]);

  useEffect(() => {
    if (detailTab === 'assignments' && detail && !detailLoading && detailError === null) {
      void hydrateAssignments(assignments, detailSeq.current);
    }
  }, [detailTab, detail, detailLoading, detailError, assignments, hydrateAssignments]);

  // R65 / R289：深链 /sops?sop=<id>[&assignment=<aid>]，携带 assignment 自动切指派 Tab 并高亮定位。
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLink = resolveSopDeepLink(searchParams);
  const deepLinkApplied = useRef<string | null>(null);
  // 深链单取失败此前只重置 ref 就静默吞掉：用户点了链接却停在列表，没有错误也没有重试。
  const [deepLinkError, setDeepLinkError] = useState<unknown>(null);
  // R20/task-82 B：失败后 URL 会清掉 sop/assignment，重试不能再从 URL 取 id；
  // 记住失败目标，重试按钮用它重放同一发请求。
  const failedDeepLink = useRef<SopDeepLinkTarget | null>(null);

  const loadDeepLinkTarget = useCallback(async (target: SopDeepLinkTarget) => {
    if (!target.sopId) return;
    try {
      const sop = await sopsApi.get(target.sopId);
      failedDeepLink.current = null;
      setDeepLinkError(null);
      await openDetail(sop, target.initialTab, target.assignmentId);
    } catch (err: unknown) {
      failedDeepLink.current = target;
      setDeepLinkError(err);
      showApiError(err, t('sops.deepLinkLoadFailed'));
      // R20/task-82 B：加载失败 ⇒ 抽屉没有打开，URL 不能继续声称 `?sop=<id>`。
      // 旧行为保留参数，刷新会重复打同一发失败请求（404 等永久失败尤甚），且与
      // R19 closeDetail「URL 必须反映抽屉状态」的口径矛盾——判定为无意遗留，不是
      // 「刷新重试」的有意设计：页内 StateError 已有显式重试入口，不需要整页刷新。
      // 函数式更新只删这两个键，project（全局项目上下文）等其它参数原样保留；
      // 错误提示由上方 StateError 继续呈现。
      setSearchParams((prev) => {
        if (!prev.has('sop') && !prev.has('assignment')) return prev;
        const next = new URLSearchParams(prev);
        next.delete('sop');
        next.delete('assignment');
        return next;
      }, { replace: true });
    }
  }, [openDetail, setSearchParams, t]);

  useEffect(() => {
    if (!deepLink.sopId || !deepLink.key) {
      // R19/task-75：关闭抽屉清掉 sop 后（URL 已无深链）重置去重键，同会话再次
      // 打开同一深链仍能生效；这里不能放在 closeDetail 里同步清，否则那一次
      // render 仍是「detail=null + 旧 sop 参数」，effect 会立刻把抽屉重新拉开。
      deepLinkApplied.current = null;
      return;
    }
    // DEEPLINK-NORETRY：见模块头注。
    const appliedKey = deepLink.key;
    if (deepLinkApplied.current === appliedKey) return;
    deepLinkApplied.current = appliedKey;
    if (detail?.id === deepLink.sopId) {
      void openDetail(detail, deepLink.initialTab, deepLink.assignmentId);
      return;
    }
    const fromList = items.find((it) => it.id === deepLink.sopId);
    if (fromList) {
      void openDetail(fromList, deepLink.initialTab, deepLink.assignmentId);
      return;
    }
    void loadDeepLinkTarget({
      sopId: deepLink.sopId,
      assignmentId: deepLink.assignmentId,
      key: deepLink.key,
      initialTab: deepLink.initialTab,
    });
  }, [deepLink.sopId, deepLink.assignmentId, deepLink.key, deepLink.initialTab, items, detail, openDetail, loadDeepLinkTarget]);

  // R19/task-75：关闭抽屉必须同时清掉深链参数（sop / assignment），否则 URL 一直
  // 保留深链，reload 后上面的 effect 会把抽屉重新拉起。函数式更新只删这两个键：
  // project（全局项目上下文）等其它查询参数原样保留。antd Drawer 的三条关闭路径
  // （关闭按钮 / 遮罩 / ESC）全部汇入 onClose；全页 detail→null 也只有本函数这一处。
  const closeDetail = useCallback(() => {
    detailSeq.current += 1;
    assignmentHydratedSeq.current = -1;
    setDetail(null);
    setHighlightedAssignmentId(null);
    if (!searchParams.has('sop') && !searchParams.has('assignment')) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('sop');
      next.delete('assignment');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  // 打开指派对话框：拉当前租约内可接单的执行器。
  // P3-1：取数段外提成 useAssignableExecutors（reloadAssignable）——三态
  // （loading / ready / error）由 hook 持有，取数失败**不再**用一条会消失的
  // toast 糊过去，而是由弹窗内原位错误块 + 「重新加载」如实呈现。
  const openAssign = useCallback((sop: Sop, prefillVersion?: string) => {
    setAssignTarget(sop);
    setAssignForm({ version: prefillVersion || sop.currentVersion || '', executorId: '' });
    assignable.reload();
  }, [assignable]);

  const submitAssign = useCallback(async () => {
    if (!assignTarget || !assignForm.executorId) return;
    setAssigning(true);
    try {
      await sopsApi.assign(assignTarget.id, {
        version: assignForm.version || undefined,
        executorId: assignForm.executorId,
      });
      message.success(t('sops.assignOk'));
      setAssignTarget(null);
      if (detail) await openDetail(detail);
      void load();
    } catch (err: unknown) {
      // 能力不满足 / 版本不存在 / 未发布等后端口径经 showApiError 透出（有 errorCode
      // 走本地化字典，无码回落后端 message）；拦截器已弹过的会按标去重，不再双 toast。
      showApiError(err, t('sops.assignFailed'));
    } finally {
      setAssigning(false);
    }
  }, [assignTarget, assignForm, detail, openDetail, load, t]);

  // SOP-PUBLISH-UI-01：提交发布。成功后列表与抽屉同步刷新——与 mutateArchive
  // 同款口径：抽屉正开着同一张时用发布返回的**最新 sop** 重开（状态 Tag、
  // 版本号、版本历史立即反映，不必等 15s 轮询）。
  const submitPublish = useCallback(async () => {
    if (!publishTarget) return;
    setPublishing(true);
    try {
      const res = await sopsApi.publish(publishTarget.id, {
        bump: publishForm.bump,
        // 空白 changelog 不发字段（后端落 null），与「可选」语义一致
        changelog: publishForm.changelog.trim() || undefined,
      });
      message.success(t('sops.publish.ok', { version: res.version.version }));
      setPublishTarget(null);
      await load();
      if (detail?.id === res.sop.id) void openDetail(res.sop);
    } catch (err: unknown) {
      // 内容缺失 / 内容未变更（400）等后端口径经 showApiError 透出（有
      // errorCode 走本地化字典，没有回落后端 message），不吞成通用失败。
      showApiError(err, t('sops.publish.fail'));
    } finally {
      setPublishing(false);
    }
  }, [publishTarget, publishForm, detail?.id, load, openDetail, t]);

  /**
   * 查看澄清附件：平台路径 /api/sop/media/<id>（R35-A1 更正——旧记的
   * /api/agent-collab/media/<id> 从不是一条路由）→ 取尾部 id 经鉴权 blob 打开。
   * 取 id 而非直链：下载端点要 ADMIN JWT 头，裸 URL 给浏览器只会 401。
   */
  const viewClarificationMedia = useCallback(async (platformPath: string) => {
    const id = /media\/([^/]+)$/.exec(platformPath)?.[1];
    if (!id) return;
    try {
      await sopsApi.viewMedia(id);
    } catch (err: unknown) {
      // MEDIA-ERR-01：viewMedia 已把 blob 错误体解析成带 errorCode 的对象；
      // 走 showApiError 与全站同口径（本地化文案 / 后端 message），不再吞成泛化提示。
      showApiError(err, t('sops.mediaViewFailed'));
    }
  }, [t]);

  // 提交人工答复——置于 load/openDetail 之后（依赖它们刷新详情与列表）
  const submitReply = useCallback(async () => {
    if (!replyTarget) return;
    // Round13-B：**提交前判据**（`sop_amended` 必须有修订内容）。
    // 判据与载荷组装外提到 pages/sops/reply-plan.ts（纯函数、可单测）——这里只做
    // 分支与提示。此前该路径零校验：弹窗 placeholder 写着「与 front-matter 至少
    // 提供其一」，但后端 `replyClarification` 对两个空字段直接抛
    // `SOP_CLARIFICATION_AMENDMENT_MISSING`（HTTP 400）⇒ 用户白填一遍。
    const plan = planClarificationReply(reply);
    if (!plan.ok) {
      // 只提示、不关弹窗、不清草稿——用户可以就地补填后重试。
      message.warning(t('sops.replyAmendmentRequired'));
      return;
    }
    setReplying(true);
    try {
      await sopsApi.replyClarification(
        replyTarget.assignmentId,
        replyTarget.clarificationId,
        plan.payload,
      );
      message.success(t('sops.replyOk'));
      // 接管未送达（9.13 残差）：执行器已按升级收尾的指派不再消费答复——
      // 接管只更新澄清行，恢复路径是重派。不提示会让运维误以为已送达。
      const target = assignments.find((x) => x.id === replyTarget.assignmentId);
      if (target && REASSIGNABLE_ASSIGNMENT_STATUSES.includes(target.status)) {
        message.warning(t('sops.replyNotDelivered'), 6);
      }
      setReplyTarget(null);
      dispatchInboxRefresh();
      if (detail) await openDetail(detail, 'assignments', highlightedAssignmentId);
      void load();
    } catch (err: unknown) {
      showApiError(err, t('sops.replyFailed'));
    } finally {
      setReplying(false);
    }
  }, [reply, replyTarget, assignments, detail, highlightedAssignmentId, openDetail, load, t]);

  // R289：单条取消指派状态机外提至 CancelAssignmentModal.tsx
  const cancelFlow = useCancelAssignment({
    onOptimisticUpdate: useCallback((updated: SopAssignment) => {
      setAssignments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    }, []),
    onRefreshDetail: useCallback(async () => {
      if (detail) await openDetail(detail, 'assignments', highlightedAssignmentId);
    }, [detail, highlightedAssignmentId, openDetail]),
    onRefreshList: useCallback(() => { void load({ silent: true }); }, [load]),
  });

  /** 该指派是否存在仍挂着升级（escalated_to_human）的澄清——升级终态时接管答复不投递。 */
  const hasEscalatedClarification = useCallback(
    (assignmentId: string) => (clarifications[assignmentId] ?? []).some((c) => c.resolution === 'escalated_to_human'),
    [clarifications],
  );

  const createDraft = useCallback(async () => {
    // SOPS-DRAFT-01：slug 是 SOP 的唯一标识，后端规则 ^[a-z0-9][a-z0-9-]{0,127}$
    // （sop.controller.ts DraftSopDto）。前端先校验再发请求——空 slug/非法字符
    // 就地提示，不发注定失败的请求。
    const slug = draft.slug.trim();
    if (!slug) {
      message.warning(t('sops.slugRequired'));
      return;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(slug)) {
      message.warning(t('sops.slugInvalid'));
      return;
    }
    // 排查清单 #3：DraftSopDto 的 title 只有 @IsString()+@MaxLength(255)——
    // **空串也能过校验**，此前空标题草稿被静默创建，列表里只留一个空行。
    // 前端先行拦截（trim 后必填），超长由输入框 maxLength 兜住。
    const title = draft.title.trim();
    if (!title) {
      message.warning(t('sops.titleRequired'));
      return;
    }
    // 防重复提交：Modal okButton 走 confirmLoading，回调再挡一层（连点/回车）
    if (creatingDraft) return;
    setCreatingDraft(true);
    try {
      await sopsApi.draft({
        slug,
        title,
        frontMatterYaml: draft.frontMatterYaml || undefined,
        bodyMarkdown: draft.bodyMarkdown || undefined,
      });
      message.success(t('sops.draftCreated'));
      setDraftOpen(false);
      setDraft({ slug: '', title: '', frontMatterYaml: '', bodyMarkdown: '' });
      void load();
    } catch (err: unknown) {
      // 后端拒绝原因（slug 重复/标题非法/权限）必须透出，不吞成一条通用失败。
      showApiError(err, t('sops.draftFailed'));
    } finally {
      setCreatingDraft(false);
    }
  }, [draft, creatingDraft, load, t]);

  // 2026-10-23：归档 / 恢复。此前 `deprecated` 是死状态——SOP 只增不减，
  // 测试残留（实测 16 条 headless-smoke-*）永远留在列表里。
  // 语义：归档不删数据（版本/指派/澄清全保留），只停止派新单。
  const mutateArchive = useCallback(
    async (record: Sop, action: 'deprecate' | 'restore') => {
      setArchivingId(record.id);
      try {
        if (action === 'deprecate') {
          await sopsApi.deprecate(record.id);
          message.success(t('sops.archive.ok', { slug: record.slug }));
        } else {
          await sopsApi.restore(record.id);
          message.success(t('sops.restore.ok', { slug: record.slug }));
        }
        await load();
        // 抽屉正开着同一张 SOP 时同步刷新（否则状态 Tag 停留在旧值）
        if (detail?.id === record.id) void openDetail(record);
      } catch (err: unknown) {
        // 409「有未结束指派」是**可行动**的失败：此前只能去改库（cancelled 是
        // 零写入点的死状态）。这里直接给出下一步——确认后取消全部未结束指派
        // 并立即重试归档。
        // client 拦截器 reject 的是响应体本身（errorCode 在顶层，HTTP 状态挂
        // __status），不是原始 Axios Error；extractApiErrorCode 兼容两种形态。
        const code = extractApiErrorCode(err);
        const status = (err as { __status?: unknown } | null)?.__status
          ?? (err as { response?: { status?: unknown } } | null)?.response?.status;
        if (code === 'SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS' && status === 409) {
          // 2026-10-23：给两条路——**先看清楚再决定**（打开详情抽屉的指派 Tab），
          // 或直接取消并归档。只有「取消」一条路等于逼用户盲签：他不知道
          // 这些工单是谁的、跑到哪一步、取消会不会丢掉正在跑的结果。
          let openDetailAfterClose = false;
          confirmModal.confirm({
            title: t('sops.archive.cancelAssignmentsTitle', { slug: record.slug }),
            content: (
              <>
                <p style={{ marginBottom: 8 }}>{t('sops.archive.cancelAssignmentsDesc')}</p>
                <Button
                  size="small"
                  onClick={() => {
                    openDetailAfterClose = true;
                    // 直接打开详情（不赌 afterClose），再关掉确认框
                    void openDetail(record, 'assignments');
                    confirmModal.destroyAll?.();
                  }}
                >
                  {t('sops.archive.viewAssignments')}
                </Button>
              </>
            ),
            okText: t('sops.archive.cancelAssignmentsOk'),
            okButtonProps: { danger: true },
            cancelText: t('sops.cancel'),
            // 「先查看」不依赖 afterClose：antd 的关闭动画时机在 jsdom 下不可靠
            // （实测 afterClose 未触发，抽屉不打开）。点击时直接 openDetail，
            // 再让确认框自行关闭——打开抽屉与关闭弹窗互不依赖。
            afterClose: () => {
              if (openDetailAfterClose) {
                void openDetail(record, 'assignments');
              }
            },
            onOk: async () => {
              try {
                const r = await sopsApi.cancelAssignments(record.id);
                message.success(
                  t('sops.archive.cancelAssignmentsDone', { count: r.cancelled }),
                );
                dispatchInboxRefresh();
                // 取消后立即重试归档（用户上一步的意图不该丢）
                await sopsApi.deprecate(record.id);
                message.success(t('sops.archive.ok', { slug: record.slug }));
                await load();
                if (detail?.id === record.id) void openDetail(record);
              } catch (e: unknown) {
                showApiError(e, t('sops.archive.fail'));
              }
            },
          });
          return;
        }
        // 其余 409 / 失败要把后端口径原样透出——这类失败有明确下一步，
        // 吞成「操作失败」等于让运维去翻日志。
        // 用 if 分支而不是三元表达式：i18n 缺键守卫（i18n-key-check）只认
        // **静态字面量键**，`t(cond ? 'a' : 'b')` 会被判成「动态键」并拒绝。
        // 两处都是编译期已知的键，写成两个 t() 调用即可静态校验。
        if (action === 'deprecate') {
          showApiError(err, t('sops.archive.fail'));
        } else {
          showApiError(err, t('sops.restore.fail'));
        }
      } finally {
        setArchivingId(null);
      }
    },
    [detail?.id, load, openDetail, t],
  );

  /*
   * QUEUE-PAGES-V5：行内操作分主次。
   *
   * 此前「详情」「归档」两个并排按钮，且归档是 danger 主色——一列下来整张表被
   * 红框按住，危险动作和查看动作同等显眼。现在：
   * · 「详情」仍是唯一的行内主按钮；
   * · 归档/恢复降为低强调 text 链接（危险语义由 Popconfirm 的确认键承担，
   *   那里才是真正发生写操作的地方）；
   * · `data-testid` 与 Popconfirm 的二次确认流程一行未动
   *   （`sop-archive-<slug>` / `sop-restore-<slug>` 仍是可点节点）。
   */
  // R5：列数组 useMemo 的依赖必须稳定——renderSopActions 包成 useCallback，
  // 否则每次渲染都新建，sopColumns 的 memo 会跟着失效。
  const renderSopActions = useCallback((record: Sop, compact = true) => (
    <SopRowActions
      record={record}
      archiving={archivingId === record.id}
      compact={compact}
      onView={(r) => void openDetail(r)}
      onRun={openRunner}
      onDiff={openRowDiff}
      onArchiveAction={(r, act) => void mutateArchive(r, act)}
    />
  ), [archivingId, mutateArchive, openDetail, openRowDiff, openRunner]);

  const sopColumns = useMemo<ColumnsType<Sop>>(() => [
    { title: t('sops.col.slug'), dataIndex: 'slug', width: 200 },
    { title: t('sops.col.title'), dataIndex: 'title', ellipsis: true },
    { title: t('sops.col.status'), dataIndex: 'status', width: 120, render: (s: Sop['status']) => statusTag(s, t) },
    { title: t('sops.col.version'), dataIndex: 'currentVersion', width: 100, render: (v: string | null) => v ?? '—' },
    { title: t('sops.col.updatedAt'), dataIndex: 'updatedAt', width: 170, render: (v: string) => formatDateTime(v) },
    {
      title: t('sops.col.actions'),
      width: 200,
      fixed: 'right' as const,
      render: (_, record) => renderSopActions(record, true),
    },
  ], [t, renderSopActions]);

  /**
   * PROMOTE-CANDIDATE-PACKAGE：把候选包变成应用行。
   *
   * 后端按 name 建新应用或更新同名应用，返回与 `GET /applications/:id` 同形的行；
   * 前端只拿 id/name 用于「直达新应用」链接，不在这里推断部署状态（未部署是
   * 契约保证，不是本地猜测）。
   */
  const promoteCandidate = async (packageId: string) => {
    setPromotingPackageId(packageId);
    try {
      const app = await applicationsApi.promoteCandidatePackage({ packageId });
      setPromotedApp({ id: app.id, name: app.name });
    } catch (err) {
      showApiError(err, t('sops.candidatePackage.promoteFail'));
    } finally {
      setPromotingPackageId(null);
    }
  };

  const confirmPromoteCandidate = (info: CandidatePackageInfo) => {
    if (!info.packageId) return;
    const packageId = info.packageId;
    confirmModal.confirm({
      title: t('sops.candidatePackage.promoteConfirmTitle'),
      content: t('sops.candidatePackage.promoteConfirmBody'),
      okText: t('sops.candidatePackage.promoteConfirmOk'),
      cancelText: t('sops.candidatePackage.promoteConfirmCancel'),
      onOk: () => promoteCandidate(packageId),
    });
  };

  const assignmentColumns: ColumnsType<SopAssignment> = [
    {
      title: t('sops.col.id'),
      dataIndex: 'id',
      width: 170,
      render: (v: string) => (
        <Space size={4}>
          <Text copyable={{ text: v }}>{v.slice(0, 8)}…</Text>
          {highlightedAssignmentId === v && <Tag color="processing">{t('sops.assignmentCancel.targetTag')}</Tag>}
        </Space>
      ),
    },
    { title: t('sops.col.version'), dataIndex: 'sopVersion', width: 90 },
    { title: t('sops.col.status'), dataIndex: 'status', width: 140, render: (s: SopAssignment['status']) => assignmentStatusTag(s, t) },
    {
      title: t('sops.col.verification'),
      dataIndex: 'verificationStatus',
      width: 110,
      render: (v: SopAssignment['verificationStatus']) => verificationStatusTag(v, t),
    },
    {
      title: t('sops.col.clarifications'),
      width: 100,
      render: (_, a) => `${a.clarificationRound}/${a.maxRounds}`,
    },
    { title: t('sops.col.updatedAt'), dataIndex: 'updatedAt', width: 165, render: (v: string) => formatDateTime(v) },
    ...(assignments.some((a) => candidatePackageInfo(a) !== null) ? ([{
      title: t('sops.col.candidatePackage'),
      key: 'candidatePackage',
      width: 260,
      render: (_: unknown, a: SopAssignment) => {
        const info = candidatePackageInfo(a);
        return info
          ? renderCandidatePackageCell(
            info,
            t,
            isAdmin ? { onPromote: confirmPromoteCandidate, busy: promotingPackageId !== null } : null,
          )
          : null;
      },
    }] as ColumnsType<SopAssignment>) : []),
    {
      title: t('sops.col.actions'),
      width: 185,
      render: (_, a) => {
        if (!detail) return null;
        return (
          <AssignmentActionCell
            assignment={a}
            hasEscalatedClarification={hasEscalatedClarification(a.id)}
            assignDisabled={detail.status !== 'published'}
            onCancel={cancelFlow.open}
            onReassign={(target) => openAssign(detail, target.sopVersion)}
          />
        );
      },
    },
  ];

  // SOP-PUBLISH-UI-01：发布入口门控——已归档的 SOP 走「恢复」路径（恢复已
  // 发布过的直接回 published），不再提供发布入口；工作副本缺 front-matter 或
  // 正文时后端必 400（SOP_CONTENT_MISSING），按钮前置禁用并给原因。
  const publishable = !!detail
    && detail.status !== 'deprecated'
    && !!detail.frontMatterJson
    && !!detail.bodyMarkdown;
  const visibleItems = useMemo(() => filterSopsByQuery(items, searchQuery), [items, searchQuery]);
  const hasFilter = statusFilter !== 'all' || searchQuery.trim().length > 0;
  const isZeroData = !loading && !loadError && !hasFilter && items.length === 0 && total === 0;
  const zeroEmptyActions = {
    onNewDraft: () => setDraftOpen(true),
    onFromVideo: () => navigate('/sops/from-video'),
    onWorkbench: () => navigate('/workbench'),
  };
  const handleStatusFilterChange = (next: SopStatusFilter) => { setStatusFilter(next); setPage(1); };
  const handleResetFilters = () => { setStatusFilter('all'); setSearchQuery(''); setPage(1); };

  return (
    <div className="cx-page cx-list-page">

      <PageHeader
        title={t('sops.title')}
        description={<span className="qp-page-desc">{t('sops.description')}</span>}
        /* QUEUE-PAGES-V5：描述限宽后与操作区稳定同排；主操作只留「新建草稿」一个主按钮。 */
        extra={
          <Space wrap>
            <Button icon={<ReloadOutlined aria-hidden />} loading={loading} onClick={() => void load()}>{t('sops.refresh')}</Button>
            <Button icon={<VideoCameraOutlined aria-hidden />} onClick={() => navigate('/sops/from-video')}>{t('sops.fromVideo')}</Button>
            <Button type="primary" onClick={() => setDraftOpen(true)}>{t('sops.newDraft')}</Button>
          </Space>
        }
      />
      {loadError !== null && (
        <StateError error={loadError} title={t('sops.loadFailed')} onRetry={() => void load()} />
      )}
      {loadStale !== null && loadError === null && (
        <Alert type="warning" showIcon title={t('sops.listStale')} action={<Button size="small" onClick={() => void load()}>{t('sops.refresh')}</Button>} data-testid="sop-list-stale" />
      )}
      {deepLinkError !== null && (
        <StateError error={deepLinkError} title={t('sops.deepLinkLoadFailed')} onRetry={() => {
          const target = failedDeepLink.current;
          if (!target) return;
          setDeepLinkError(null);
          void loadDeepLinkTarget(target);
        }} />
      )}
      {isMobile ? (
        <div className="qp-mobile-stack">
          {!isZeroData && (
            <section className="cx-card qp-panel">
              <SopsFilterToolbar statusFilter={statusFilter} searchQuery={searchQuery} isEn={isEn} t={t}
                onStatusChange={handleStatusFilterChange} onSearchChange={setSearchQuery} onReset={handleResetFilters} />
            </section>
          )}
          {shouldShowSkeleton(loading, loadError, items.length) && <PageSkeleton variant="cards" />}
          {isZeroData && renderSopsZeroEmpty(t, zeroEmptyActions)}
          {!loading && !loadError && visibleItems.length === 0 && !isZeroData && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('sops.empty')} />
          )}
          {visibleItems.map((sop) => (
            <article key={sop.id} className="cx-card qp-mobile-card">
              <div className="qp-mobile-card-head">
                <Text strong ellipsis style={{ flex: 1, minWidth: 0 }}>{sop.slug}</Text>
                <span className="cx-status-strip">{statusTag(sop.status, t)}</span>
              </div>
              {sop.title && <div className="qp-mobile-card-meta">{sop.title}</div>}
              <div className="qp-mobile-card-meta">
                {t('sops.col.version_colon')}{sop.currentVersion ?? '—'} · {t('sops.col.updatedAt_colon')}{formatDateTime(sop.updatedAt)}
              </div>
              <div className="qp-mobile-card-actions">{renderSopActions(sop, false)}</div>
            </article>
          ))}
          {items.length > 0 && (
            <div className="cx-panel-foot">
              <span className="cx-panel-foot-info">{t('taskList.count', { count: total })}</span>
              <Pagination size="small" current={page} pageSize={pageSize} total={total}
                showSizeChanger={false} onChange={(p, ps) => { setPage(p); setPageSize(ps); }} />
            </div>
          )}
        </div>
      ) : (
        /* QUEUE-PAGES-V5：一张表 = 一张卡；分页挪到 `cx-panel-foot`（与「共 N 条」同一条底栏）。 */
        <section className="cx-card qp-panel">
          {!isZeroData && (
            <SopsFilterToolbar statusFilter={statusFilter} searchQuery={searchQuery} isEn={isEn} t={t}
              onStatusChange={handleStatusFilterChange} onSearchChange={setSearchQuery} onReset={handleResetFilters} />
          )}
          <div className="cx-card-body cx-card-body--table">
            {isZeroData ? (
              <div className="qp-empty-pad">{renderSopsZeroEmpty(t, zeroEmptyActions)}</div>
            ) : (
              <Table<Sop>
                rowKey="id"
                loading={loading}
                columns={sopColumns}
                dataSource={visibleItems}
                pagination={false}
                size="middle"
                /* 2026-10-23：此前无 scroll——列宽合计 ≈930，抽屉/小窗下会把操作列挤到看不见。 */
                scroll={{ x: 940 }}
                onRow={(record) => ({
                  style: { cursor: 'pointer' },
                  onClick: (e) => { if (!isInteractiveRowClick(e.target)) void openDetail(record); },
                })}
                /* UX-05 + UI-08：加载失败不渲染「暂无数据」空态（上方 StateError 已如实呈现）；
                   首屏（无数据未出错）以骨架替代 Spin，翻页/刷新仍走表格 loading。 */
                locale={loadError ? { emptyText: null }
                  : (shouldShowSkeleton(loading, loadError, items.length) ? { emptyText: <PageSkeleton variant="table" /> } : undefined)}
              />
            )}
          </div>
          {/* R5 缺陷（D 组 P2-4）：loadError 非空时整条底栏不渲染——错误被读成
              空数据时，「共 0 条」+ 分页器会二次谎报「确实没有 SOP」。移动端
              原本只在 items>0 时显示底栏，保持不变。 */}
          {loadError === null && !isZeroData && (
            <div className="cx-panel-foot">
              <span className="cx-panel-foot-info">{t('taskList.count', { count: total })}</span>
              <Pagination current={page} pageSize={pageSize} total={total} showSizeChanger
                pageSizeOptions={[10, 20, 50]} onChange={(p, ps) => { setPage(p); setPageSize(ps); }} />
            </div>
          )}
        </section>
      )}

      <Drawer
        title={detail ? `${detail.slug} ${detail.currentVersion ?? ''}` : ''}
        // SOP-PUBLISH-UI-01：发布入口放抽屉 extra——三个 Tab 都可达（契约 Tab
        // 正是「要发布的工作副本」的上下文）；已归档/缺内容的行禁用并给原因。
        extra={
          detail && (
            <SopDetailHeaderActions
              detail={detail}
              versions={versions}
              detailLoading={detailLoading}
              detailError={detailError}
              publishable={publishable}
              onRun={openRunner}
              onDiff={openDetailDiff}
              onDebug={openDebugger}
              onPublish={(target) => {
                // 每次打开重置表单（上次输入的 changelog 不残留到别的 SOP）
                setPublishForm({ bump: 'patch', changelog: '' });
                setPublishTarget(target);
              }}
            />
          )
        }
        // antd 6：width 已并入 size（number|string|'large'|'default'）——
        // 窄屏 '100%' 满宽，桌面 860px 固定宽
        size={isMobile ? '100%' : 860}
        open={detail !== null}
        onClose={closeDetail}
        afterOpenChange={drawerA11y.afterOpenChange}
        destroyOnHidden
      >
        {/* A11Y-DRAWER-01：内容包一层 ref 定位容器——焦点首站查询收窄到本抽屉 */}
        <div ref={drawerA11y.contentRef}>
        {/* R149-F4：versions/assignments 是同一次 Promise.all 取数，失败即在抽屉内
            常驻错误块 + 重试（就地重取当前 Tab）。不给「关闭重开」：关闭会丢 Tab 与
            滚动上下文，重开的仍是同一条链路，恢复成本更高且不解决任何问题。
            放在 Tabs 之上而不是每个 Tab 内：一份失败只报告一次，且在「契约」Tab 上
            也看得见（否则用户要先切 Tab 才知道是读取失败）。 */}
        {detailError !== null && (
          <StateError error={detailError} title={t('sops.detailLoadFailed')} onRetry={() => { if (detail) void openDetail(detail, detailTab); }} style={{ marginBottom: 16 }} />
        )}
        {detail && (
          <Tabs
            activeKey={detailTab}
            onChange={setDetailTab}
            items={[
              {
                key: 'contract',
                label: t('sops.tab.contract'),
                children: (
                  <>
                    {/* SOP-DRAFT-EDIT-UI：空正文草稿此前创建后无编辑入口、永久无法发布。
                        只对 draft 工作副本给入口；published/deprecated 编辑是后续独立决策。 */}
                    {detail.status === 'draft' && (
                      <Button size="small" style={{ marginBottom: 12 }} data-testid={`sop-edit-draft-${detail.slug}`} onClick={() => setEditTarget(detail)}>
                        {t('sops.editDraft.btn')}
                      </Button>
                    )}
                    <Paragraph><Text type="secondary">{t('sops.frontMatterLabel')}</Text></Paragraph>
                    <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 12, padding: 8, borderRadius: 6, background: token.colorFillTertiary, border: `1px solid ${token.colorBorderSecondary}`, fontFamily: 'var(--font-mono)' }}>
                      {JSON.stringify(detail.frontMatterJson, null, 2)}
                    </pre>
                    <Paragraph><Text type="secondary">{t('sops.bodyLabel')}</Text></Paragraph>
                    <pre style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 12, padding: 8, borderRadius: 6, background: token.colorFillTertiary, border: `1px solid ${token.colorBorderSecondary}`, fontFamily: 'var(--font-mono)' }}>
                      {detail.bodyMarkdown ?? ''}
                    </pre>
                  </>
                ),
              },
              {
                key: 'versions',
                label: t('sops.tab.versions'),
                children: (
                  <SopVersionsTab sop={detail} versions={versions} loading={detailLoading} error={detailError}
                    onCompareRevisions={openDetailVersionCompare} onCompareWorkingCopy={openDetailWorkingCopyDiff} />
                ),
              },
              {
                key: 'assignments',
                label: t('sops.tab.assignments'),
                children: (
                  <>
                    <Space style={{ marginBottom: 12 }}>
                      <Button type="primary" size="small" disabled={detail.status !== 'published'} onClick={() => openAssign(detail)}>{t('sops.assign')}</Button>
                      <Text type="secondary">{t('sops.assignHint')}</Text>
                    </Space>
                    {assignmentLinkMissing && (
                      <Alert type="info" showIcon style={{ marginBottom: 8 }} title={t('sops.assignmentDeepLinkMissing')} data-testid="sop-assignment-deeplink-missing" />
                    )}
                    <Table<SopAssignment>
                      rowKey="id" columns={assignmentColumns} dataSource={assignments} pagination={false} size="small"
                      scroll={{ x: assignments.some((a) => candidatePackageInfo(a) !== null) ? 1110 : 850 }} loading={detailLoading}
                      locale={{ emptyText: detailError ? null : undefined }}
                      onRow={(record) => {
                        const isHighlighted = highlightedAssignmentId === record.id;
                        return {
                          id: assignmentRowDomId(record.id),
                          'data-highlighted': isHighlighted ? 'true' : undefined,
                          style: isHighlighted ? { backgroundColor: token.colorPrimaryBg } : undefined,
                        } as HTMLAttributes<HTMLElement>;
                      }}
                    />
                    {mediaError !== null && (
                      <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={t('sops.mediaLoadFailed')}
                        action={<Button size="small" onClick={() => { if (detail) void openDetail(detail, detailTab); }}>{t('sops.retry')}</Button>} data-testid="sop-media-error" />
                    )}
                    <AssignmentClarificationsList assignments={assignments} clarifications={clarifications} media={media} highlightedAssignmentId={highlightedAssignmentId}
                      onReply={(assignmentId, clarificationId) => {
                        setReplyTarget({ assignmentId, clarificationId });
                        setReply({ resolution: 'answered', answer: '', amendedYaml: '', amendedBody: '' });
                      }}
                      onViewMedia={(platformPath) => void viewClarificationMedia(platformPath)} />
                  </>
                ),
              },
            ]}
          />
        )}
        </div>
      </Drawer>

      {/* A11Y-SOPS-01：label[for] 与控件 id 同源；maxLength 对齐 DTO 上限，超长在输入端截断。 */}
      <Modal title={t('sops.newDraft')} open={draftOpen} onOk={() => void createDraft()}
        onCancel={() => setDraftOpen(false)} confirmLoading={creatingDraft} width={720} okText={t('sops.create')}>
        <Form layout="vertical" component={false}>
          <Space orientation="vertical" style={{ width: '100%' }} size="small">
            <Form.Item label={t('sops.field.draftSlug')} htmlFor={SOPS_FIELD_ID.draftSlug} style={FIELD_ITEM_STYLE}>
              <Input id={SOPS_FIELD_ID.draftSlug} placeholder={t('sops.field.draftSlug.placeholder')} value={draft.slug} maxLength={128}
                onChange={(e) => setDraft({ ...draft, slug: e.target.value })} />
            </Form.Item>
            <Form.Item label={t('sops.field.draftTitle')} htmlFor={SOPS_FIELD_ID.draftTitle} style={FIELD_ITEM_STYLE}>
              <Input id={SOPS_FIELD_ID.draftTitle} placeholder={t('sops.col.title')} value={draft.title} maxLength={255}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </Form.Item>
            <Form.Item label={t('sops.field.draftFrontMatter')} htmlFor={SOPS_FIELD_ID.draftFrontMatter} style={FIELD_ITEM_STYLE}>
              <Input.TextArea id={SOPS_FIELD_ID.draftFrontMatter} rows={10} placeholder={t('sops.frontMatterPlaceholder')}
                value={draft.frontMatterYaml} onChange={(e) => setDraft({ ...draft, frontMatterYaml: e.target.value })} />
            </Form.Item>
            <Form.Item label={t('sops.field.draftBody')} htmlFor={SOPS_FIELD_ID.draftBody} style={FIELD_ITEM_STYLE}>
              <Input.TextArea id={SOPS_FIELD_ID.draftBody} rows={6} placeholder={t('sops.bodyPlaceholder')}
                value={draft.bodyMarkdown} onChange={(e) => setDraft({ ...draft, bodyMarkdown: e.target.value })} />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
      {/* Round13-B：答复弹窗外提至 pages/sops/ReplyClarificationModal.tsx（本页棘轮顶格） */}
      <ReplyClarificationModal open={replyTarget !== null} draft={reply} onDraftChange={setReply} submitting={replying}
        onSubmit={() => void submitReply()} onCancel={() => setReplyTarget(null)} />
      {/* P3-1：指派对话框外提（页面体量棘轮顶格；读取失败 ≠ 数据为空） */}
      <AssignSopModal open={assignTarget !== null} form={assignForm} onFormChange={setAssignForm} versions={versions}
        assignable={assignable} submitting={assigning} onSubmit={() => void submitAssign()} onCancel={() => setAssignTarget(null)} />
      <CancelAssignmentModal target={cancelFlow.target} reason={cancelFlow.reason} onReasonChange={cancelFlow.setReason}
        submitting={cancelFlow.submitting} onSubmit={() => void cancelFlow.submit()} onCancel={cancelFlow.close} />
      {/* SOP-PUBLISH-UI-01：发布确认弹窗外提至 pages/sops/PublishSopModal.tsx（守页面体量棘轮）。 */}
      <PublishSopModal target={publishTarget} form={publishForm} onFormChange={setPublishForm} submitting={publishing}
        onSubmit={() => void submitPublish()} onCancel={() => setPublishTarget(null)} />
      {/* SOP-DRAFT-EDIT-UI：表单状态与提交全在 EditDraftModal；页面只管 target 与回调。 */}
      <EditDraftModal target={editTarget} onClose={() => setEditTarget(null)}
        onSaved={(updated) => {
          setEditTarget(null);
          // updateDraft 返回最新工作副本：用其重开抽屉，发布门控才能从禁用转可用。
          if (detail?.id === updated.id) void openDetail(updated, detailTab);
          void load();
        }} />
      <SopToolModals runnerTarget={runnerTarget} diffTarget={diffTarget} debugTarget={debugTarget} onCloseRunner={closeRunner} onCloseDiff={closeDiff} onCloseDebug={closeDebugger} onNavigate={(path) => navigate(path)} />
      {/* PROMOTE-CANDIDATE-PACKAGE：成功态只给「去应用页发起部署」的直达入口，
          明确不宣称已部署——部署仍要走审批。 */}
      <Modal
        open={promotedApp !== null}
        title={t('sops.candidatePackage.promoteOkTitle')}
        onCancel={() => setPromotedApp(null)}
        okText={t('sops.candidatePackage.promoteLater')}
        onOk={() => setPromotedApp(null)}
        cancelButtonProps={{ style: { display: 'none' } }}
      >
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          <Text>{t('sops.candidatePackage.promoteOkBody', { name: promotedApp?.name ?? '' })}</Text>
          {promotedApp && (
            <Link to={`/applications/${promotedApp.id}`} onClick={() => setPromotedApp(null)}>
              {t('sops.candidatePackage.promoteOpenApp')}
            </Link>
          )}
        </Space>
      </Modal>
    </div>
  );
}
