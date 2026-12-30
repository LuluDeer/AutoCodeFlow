import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Space, Tag, Typography } from 'antd';
import {
  FileAddOutlined, FileTextOutlined, RobotOutlined, VideoCameraOutlined,
} from '@ant-design/icons';
import ActionableEmptyState from '../../components/feedback/ActionableEmptyState';
import {
  sopAssignmentStatusLabel,
  sopStatusLabel,
  sopVerificationStatusLabel,
} from '../../utils/sop-label';
import {
  SOP_ASSIGNMENT_STATUS_COLOR,
  SOP_STATUS_COLOR,
  SOP_VERIFICATION_STATUS_COLOR,
} from '../../utils/status-color';
import { sopsApi } from '../../api/sops';
import type { Sop, SopAssignment, SopClarification, SopMedia } from '../../api/sops';
import { ASSIGN_SOP_FIELD_ID } from './assign-field-ids';
import { REPLY_SOP_FIELD_ID } from './reply-field-ids';

const { Text } = Typography;
export function shouldShowSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

export function statusTag(status: Sop['status'], t: (key: string) => string) {
  // UX-06 第二扫：不再裸渲染 {status}（draft/published/deprecated → sops.status.*）
  const color = SOP_STATUS_COLOR[status] ?? 'default';
  return <Tag color={color}>{sopStatusLabel(status, t)}</Tag>;
}

export function assignmentStatusTag(status: SopAssignment['status'], t: (key: string) => string) {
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
export interface CandidatePackageInfo {
  /** 展示/复制的包引用：字符串原样；对象取 packageId（缺失时退化为 name@version）。 */
  packageRef: string;
  /** 对象形态且带非空 packageId 时才能转应用；字符串形态恒为 null。 */
  packageId: string | null;
  deploymentNote: string | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function candidatePackageInfo(a: SopAssignment): CandidatePackageInfo | null {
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

export function renderCandidatePackageCell(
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
export function verificationStatusTag(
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
export const SOPS_FIELD_ID = {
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
export const FIELD_ITEM_STYLE = { marginBottom: 0 } as const;

/** UX-OPT-7：SOP 真正零数据空态的一键起步引导（模块级函数，避免拉长主组件）。 */
export function renderSopsZeroEmpty(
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

export type SopStatusFilter = 'all' | Sop['status'];

const SOP_ROW_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, .ant-popover, .ant-popconfirm';

export function isInteractiveRowClick(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(SOP_ROW_INTERACTIVE_SELECTOR) !== null;
}

export function filterSopsByQuery(items: Sop[], rawQuery: string): Sop[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (s) => s.slug.toLowerCase().includes(q) || (s.title ?? '').toLowerCase().includes(q),
  );
}

const ASSIGNMENT_DETAIL_CONCURRENCY = 4;

export async function fetchAssignmentDetailsBounded(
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
