import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useRaceGuard } from '../utils/raceGuard';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Drawer,
  Empty,
  Pagination,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  theme,
} from 'antd';
import { message } from '../utils/toast';
import { PlayCircleOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
// URL-SYNC-01：筛选/分页同步 URL（对齐 TaskListPage/ExecutionsPage 先例）——
// 刷新、后退、分享链接不丢状态。

import PageHeader from '../components/PageHeader';
import AgentAttentionBadges, { AttentionFilterTag, parseAgentAttention } from '../components/AgentAttentionBadges';
import { useAgentListUrlState } from '../hooks/useAgentListUrlState';
// UI-16：列表请求失败不再只弹 toast——页内原位错误块 + 重试入口
import StateError from '../components/StateError';
// UI-08：首屏数据未达时以骨架形态替代裸 spinner / 空态误报（见下方列表分支）
import PageSkeleton from '../components/PageSkeleton';
// UI-09 第三轮：≤768px 表格 → 卡片列表的结构级降级（对齐 TaskListPage/
// ApplicationListPage 的 MOBILE-CARD-01 先例；断点与 index.css ui09 媒体查询同值）
import { useIsMobile } from '../hooks/useIsMobile';
// QUEUE-PAGES-V5：本页私有版式词汇（计数格点缀 / 面板底栏 / 行内主次），只消费 --cx-* 令牌
import '../styles/queue-pages-v5.css';
// A11Y-DRAWER-01：Drawer 打开后焦点移入内容、关闭归还触发按钮
import { useDrawerA11y } from '../hooks/useDrawerA11y';
import AgentSessionCreateModal from '../components/AgentSessionCreateModal';
import AgentSessionOutcome from '../components/AgentSessionOutcome';
import AgentIncidentCause from '../components/AgentIncidentCause';
import AgentStepProgress from '../components/AgentStepProgress';
import { useAgentSessionDetail } from '../hooks/useAgentSessionDetail';
import { isSessionPathSegment } from '../utils/agentSessionUrl';
import { incidentCause, incidentTitleWithTaskName, isIncident } from '../utils/incident';
import { isModelRouteBlockedError } from '../utils/model-route-error';
import { agentApi } from '../api/agent';
// SOPS-TIME-01：startedAt 列与 SopsPage 同走 formatDateTime（locale 感知 + 空值 '—'）
import { formatDateTime } from '../utils/timeFormat';
// UX-06：裸枚举收敛到共享词表（status/kind/工具状态/角色/层级 唯一事实源）
import {
  agentApprovalStatusLabel,
  agentKindLabel,
  agentStatusLabel,
  agentStepRoleLabel,
} from '../utils/agent-label';
// P3 审计：Agent 会话/工具状态 → Tag color 映射收敛到单一事实源
import { AGENT_APPROVAL_STATUS_COLOR, AGENT_SESSION_STATUS_COLOR } from '../utils/status-color';
// A1 审批闭环：grant/deny 失败的兜底提示（__toastedByClient 去重，见 utils/error.ts）
import { showApiError } from '../utils/error';
// WEB-4：批准前的二次确认走 MODAL-01 出口（主题化/locale 化；JSX 形态的
// `<Modal>` 仍用 antd 组件，两者并存是本仓既有写法，见 SopsPage.tsx:11/26）
import { Modal as confirmModal } from '../utils/modal';
// WEB-4：审批行的入参结构化视图（只读键值列表，长值可折叠）
import ToolArgsView from '../components/ToolArgsView';
import { argsSummary } from '../utils/toolArgs';
// 工具调用表列定义已外提（本文件 size-caps 顶格）；结果列见该文件的诚实口径说明。
import { buildToolColumns } from './agent-sessions/ToolColumns';
// R295-B3：审批操作列按钮组外提（纯展示，决策语义仍留在本页 confirmGrant/decideApproval）
import ApprovalActions from '../components/agent/ApprovalActions';
// R295-B3：批准二次确认框正文外提（纯展示；Modal 装配与 onOk 仍留在 confirmGrant）
import GrantConfirmBody from '../components/agent/GrantConfirmBody';
// R296-B：审批 tab 内本会话生效免审授权只读面板（自取数、不撤销）
import SessionGrantsPanel from '../components/agent/SessionGrantsPanel';
import SessionGrantRevocationsPanel from '../components/agent/SessionGrantRevocationsPanel';
import {
  useAttentionBacklog,
  fetchBacklogRows,
  projectBacklogPage,
  backlogRetryHandler,
  isFirstPaintPending,
  type BacklogSnapshot,
} from './agent-sessions/backlog';
// R4：积压视图行对象缓存（ids 未变 ⇒ 整拍零请求）；R5：轮询行浅比较（无变化不 setItems）；
// R6：60s 低频 count 探测（ids 未变时行状态变化的补位，见 startBacklogProbe 注释）
import { commitNumber, createBacklogRowCache, startBacklogProbe, useRowsState } from '../api/backlog';
import { usePendingApprovalSessionIds } from './agent-sessions/pendingApprovals';
import { AgentSessionLiveBanner } from './agent-sessions/liveBannerModel';
// 导出转录按钮已外提（本文件 size-caps 顶格；含常驻 aria-live 播报区）
import TranscriptExportButton from './agent-sessions/TranscriptExportButton';
import type {
  AgentApproval,
  AgentBudget,
  AgentSession,
  AgentStep,
  AgentToolCall,
} from '../api/agent';

/**
 * P2 遗留补齐：Agent 会话查看页（ADMIN-only，对齐 agent.controller.ts）。
 *
 * 会话是中台 Agent 的行为留痕：列表看「Agent 最近在干什么/烧了多少」，
 * 详情看「每一步谁答的、调了什么工具、被闸门拦了几次」。除 resume 外
 * 全部只读——会话的生命周期由运行时与闸门管理，人工只做「看」和「放行」。
 *
 * A1 审批闭环（实施轮 #12 前端半边）：详情抽屉新增「审批单」页签——
 * pending 单给批准/拒绝操作，grant 且会话 waiting_input 时服务端自动
 * resume；409（并发已处置）如实提示并刷新。waiting_input 行叠加
 * 「等待审批」徽标（approval 区块存在 pending 单或 waitingFor 提到审批）。
 */

const { Text, Paragraph } = Typography;

// UX-06：状态 Tag 走共享词表（未知值回退原始 token，保留可诊断信息）
/** G4：把 createdBy 的机器形态翻成可读文本（用户 / 系统主体）。 */
function actorLabel(
  raw: string,
  t: import('i18next').TFunction,
): string {
  if (raw.startsWith('user:')) return raw.slice('user:'.length);
  if (raw.startsWith('system:')) {
    return t('agents.actorSystem', { name: raw.slice('system:'.length) });
  }
  return raw;
}

function statusTag(status: string, t: import('i18next').TFunction) {
  return (
    <Tag color={AGENT_SESSION_STATUS_COLOR[status] ?? 'default'}>{agentStatusLabel(status, t)}</Tag>
  );
}

function usageOf(s: AgentSession, t: import('i18next').TFunction): string {
  return t('agents.usageSummary', {
    steps: s.totalSteps,
    tokens: s.totalTokensIn + s.totalTokensOut,
    tools: s.totalToolCalls,
  });
}

/** 列表空态：页码越界（有数据但当前页无行）先于筛选无匹配/真·空库；错误态由调用方返回 null。 */
function AgentListEmpty({ outOfRange, hasFilters, total, onClear, onFirst }: {
  outOfRange: boolean; hasFilters: boolean; total: number; onClear: () => void; onFirst: () => void;
}) {
  const { t } = useTranslation();
  if (outOfRange) return (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('agents.empty.outOfRange', { count: total })}>
      <Button type="link" size="small" onClick={onFirst}>{t('agents.backToFirstPage')}</Button>
    </Empty>
  );
  return (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hasFilters ? t('agents.empty.noMatch') : t('agents.empty')}>
      {hasFilters ? <Button type="link" size="small" onClick={onClear}>{t('agents.clearFilters')}</Button> : null}
    </Empty>
  );
}

/**
 * S1-C3（审批信息完整性）：审批单**自带**的被批对象摘要与预览。
 *
 * 后端 `agent_approvals` 自迁移 `1790000000085` 起落两列（admin-api
 * `entities/agent-approval.entity.ts`）：
 *   · `argsDigest` = `sha256(规范化参数)`——与审批键同源，供事后对账「批的就是
 *     这次调用」（键只留 16 位前缀，不足以做校验）；
 *   · `preview` = **已脱敏 + 已截断（2KB）** 的 JSON 信封
 *     `{ truncated, omittedBytes?, args }`，`args` 是脱敏后参数的 JSON 文本。
 *
 * 这里只做**展示**（零可编辑控件，理由见 `components/ToolArgsView.tsx` 头注）。
 * 类型是本地扩展而不是改 `api/agent.ts`：新列是可选字段，旧后端/旧响应缺它们
 * 时页面必须照旧工作（灰度期前后端不同步）。
 */
type AgentApprovalWithExcerpt = AgentApproval & {
  argsDigest?: string | null;
  preview?: string | null;
};

interface ApprovalExcerpt {
  /** 信封里 args 解析出的结构化参数；被截断切断 JSON 时为 null。 */
  args: Record<string, unknown> | null;
  /** 信封里 args 的**未转义**原文：解析不出对象时直接展示（让人看到截到哪）。 */
  argsText: string | null;
  /** 服务端因超 2KB 截断过——必须显式告诉审批人「你看的不是全部」。 */
  truncated: boolean;
}

/** 解析审批单自带的 preview 信封；无预览返回 null（不臆造）。 */
function parseApprovalPreview(
  preview: string | null | undefined,
): ApprovalExcerpt | null {
  if (typeof preview !== 'string' || preview.length === 0) return null;
  try {
    const env = JSON.parse(preview) as { truncated?: unknown; args?: unknown };
    const argsText = typeof env.args === 'string' ? env.args : null;
    let args: Record<string, unknown> | null = null;
    if (argsText !== null) {
      try {
        const parsed = JSON.parse(argsText) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        // 截断会把 args 切成半个 JSON：这不是错误，是「部分可见」
        args = null;
      }
    }
    return { args, argsText, truncated: env.truncated === true };
  } catch {
    // 信封本身不可解析（未来格式变更）：原样展示，绝不吞掉
    return { args: null, argsText: preview, truncated: false };
  }
}

/**
 * 审批单「入参」列的单元格：优先展示审批单**自带的**预览（服务端落库的那一份，
 * 与批准键同源），旧单（本列上线前创建 / 后端尚未升级）回退到 approvalKey ↔
 * 工具调用行的关联视图。
 *
 * 为什么优先自带那份：工具调用行会被保留策略清理，链路长度也是问题——审批的
 * 决策依据不该依赖「另一次查询恰好还在」。
 */
function ApprovalArgsCell({
  approval,
  toolCallArgs,
}: {
  approval: AgentApprovalWithExcerpt;
  toolCallArgs: Record<string, unknown> | null | undefined;
}) {
  const { t } = useTranslation();
  const excerpt = parseApprovalPreview(approval.preview);
  const digest =
    typeof approval.argsDigest === 'string' && approval.argsDigest.length > 0
      ? approval.argsDigest
      : null;

  if (!excerpt) {
    return (
      <div>
        <ToolArgsView args={toolCallArgs} />
        <Text type="secondary" style={{ fontSize: 11 }}>
          {digest === null
            ? t('agents.approval.previewLegacy')
            : t('agents.approval.previewNoArgs')}
        </Text>
      </div>
    );
  }

  return (
    <div>
      {excerpt.args ? (
        <ToolArgsView args={excerpt.args} />
      ) : (
        <Paragraph
          type="secondary"
          style={{
            marginBottom: 0,
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
          ellipsis={{
            rows: 3,
            expandable: 'collapsible',
            symbol: (expanded) =>
              expanded ? t('agents.approval.collapse') : t('agents.approval.expand'),
          }}
        >
          {excerpt.argsText ?? t('agents.approval.argsEmpty')}
        </Paragraph>
      )}
      {excerpt.truncated && (
        <Tag color="orange" style={{ marginTop: 4 }}>
          {t('agents.approval.previewTruncated')}
        </Tag>
      )}
      {digest && (
        <div style={{ marginTop: 2 }}>
          {/* 全文放 title：16 位前缀只用于人眼比对，机器对账要用整串 */}
          <Text type="secondary" style={{ fontSize: 11, wordBreak: 'break-all' }} title={digest}>
            {t('agents.approval.argsDigest', { digest: `${digest.slice(0, 16)}…` })}
          </Text>
        </div>
      )}
    </div>
  );
}

/**
 * A1 审批闭环：waiting_input 行的「等待审批」徽标。
 *
 * waiting_input 不是「有人等审批」的充分条件：LLM 瞬时错误后自动续跑也会短暂
 * 落在该状态。只有全库待审批端点明确给出该 sessionId 才挂徽标；读不到时返回
 * false（未知不冒充有人等审批）。
 */
function needsApprovalBadge(s: AgentSession, pendingIds: ReadonlySet<string> | null): boolean {
  return s.status === 'waiting_input' && pendingIds !== null && pendingIds.has(s.id);
}

/**
 * size-caps：stepColumns / childColumns 都是纯列声明（只依赖 t、徽标集合与
 * 选会话回调），外提后主函数只留一行调用；每次调用返回新数组，与搬迁前
 * 「渲染时内联构造」行为一致。
 */
function buildStepColumns(t: import('i18next').TFunction): ColumnsType<AgentStep> {
  return [
    { title: '#', dataIndex: 'seq', width: 56 },
    {
      title: t('agents.col.role'),
      dataIndex: 'role',
      width: 90,
      render: (v: string) => agentStepRoleLabel(v, t),
    },
    {
      title: t('agents.col.content'),
      // rc-table 的 ellipsis 自动 title 取自渲染后的截断串（这里只有 200 字），
      // hover 读不到完整摘要；关掉原生 title，全文交给下方 Text 的 ellipsis.tooltip。
      // 反证用例：__tests__/agent-sessions-step-content-tooltip.test.tsx。
      ellipsis: { showTitle: false },
      render: (_, s) => {
        const full = s.summary ?? s.content ?? '';
        return (
          <Text style={{ fontSize: 12 }} ellipsis={{ tooltip: full }}>
            {full.slice(0, 200)}
          </Text>
        );
      },
    },
    {
      title: t('agents.col.model'),
      width: 150,
      render: (_, s) => (s.model ? `${s.provider ?? ''}/${s.model}` : '—'),
    },
    { title: t('agents.col.tok'), width: 90, render: (_, s) => `${s.tokensIn}/${s.tokensOut}` },
    { title: t('agents.col.latency'), dataIndex: 'latencyMs', width: 80 },
  ];
}

function buildChildColumns(
  t: import('i18next').TFunction,
  pendingApprovalIds: ReadonlySet<string> | null,
  selectSession: (id?: string) => void,
): ColumnsType<AgentSession> {
  return [
    {
      title: t('agents.col.title'),
      render: (_, s) => (
        <Space size={4} wrap>
          {statusTag(s.status, t)}
          {needsApprovalBadge(s, pendingApprovalIds) && <Tag color="orange">{t('agents.approvalBadge')}</Tag>}
          <Text strong>{s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t)}</Text>
        </Space>
      ),
    },
    {
      title: t('agents.col.kind'),
      dataIndex: 'kind',
      width: 120,
      render: (v: string) => agentKindLabel(v, t),
    },
    { title: t('agents.col.usage'), width: 200, render: (_, s) => <span style={{ whiteSpace: 'nowrap' }}>{usageOf(s, t)}</span> },
    {
      title: t('sops.col.actions'),
      width: 90,
      render: (_, s) => (
        <Button size="small" onClick={() => selectSession(s.id)}>
          {t('sops.view')}
        </Button>
      ),
    },
  ];
}

/*
 * R9（运行时审计，task-39）· 审批单处置的**在途重入闸**为什么必须存在。
 *
 * `decidingKey` 既是渲染量也是互斥量，但两个动作此前的保护强度**不同**：
 *
 *   · 「批准」走 antd Button 的 `loading`，其 `handleClick` 在 `innerLoading` 时
 *     `e.preventDefault(); return;`（`node_modules/antd/es/button/button.js`）⇒ 连点被吞；
 *   · 「拒绝」只有 `disabled={decidingKey !== null && decidingKey !== a.approvalKey}`，
 *     而**本行**在途时 `decidingKey === a.approvalKey` ⇒ 判据恒为 `false`
 *     ⇒ 按钮**全程可点**。
 *
 * 后果不是「多发一次请求」这么轻：第二次 deny 必然 409（单据已被自己处置），
 * 走 `catch` 分支弹一条**虚假的失败提示**「审批单处置失败（…）」——而用户的
 * 操作其实成功了——并额外多打两轮 refresh。这正是本仓反复记录的「静默失败 /
 * 假事实」同族（成功一次却报错一次）。
 *
 * 同仓其它写面都有这道闸（`TaskDetailPage.handleKill` 的 `if (killingId) return`、
 * `AppDeploymentPage.handleUpgrade` 的 `if (actingId) return`、`SopsPage.createDraft`
 * 的 `if (creatingDraft) return`），唯独这里没有。
 *
 * 闸放在 `setDecidingKey` **之前**：靠渲染态判据挡不住同一拍内的第二次点击
 * （两次点击读到的 `decidingKey` 都还是旧值），只有同步 ref 才可靠。
 * 两层保护（ref 闸 + 按钮 `loading`）是**刻意冗余**：任一层单独回退，双击仍只发
 * 一发（反证已逐层验过）；按钮 `loading` 同时给出可见的在途态。
 * 回归用例：`__tests__/agent-sessions-deny-double-submit.r9.test.tsx`。
 */
export default function AgentSessionsPage() {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  // UI-09 第三轮：≤768px 结构级降级开关（表格→卡片、抽屉满宽、筛选堆叠）
  const isMobile = useIsMobile();
  // A11Y-DRAWER-01：会话详情抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
  const drawerA11y = useDrawerA11y();
  const { page, pageSize, kindFilter, statusFilter, stalledOnly, sessionId, tab, approvalKey, paginate,
    filterKind, filterStatus, showStalled, clearStalled, clearFilters, selectSession, selectTab } = useAgentListUrlState();
  const [items, commitItems] = useRowsState<AgentSession>();
  const [total, setTotal] = useState(0);
  const [backlogLoaded, setBacklogLoaded] = useState(0); // 积压端点实际补齐到行的条数
  const [pendingRefreshToken, setPendingRefreshToken] = useState(0); // R198：待接管徽标的刷新信号
  const [revocationRefreshToken, setRevocationRefreshToken] = useState(0); // R308：撤销历史面板的刷新信号（撤销成功后接管 bump）
  const [loading, setLoading] = useState(false);
  // UI-16：非静默加载（首屏/手动刷新/筛选变化）失败时记录错误并原位呈现；
  // B-14 的静默轮询失败仍保持静默（列表保留旧数据，不弹错误块刷屏）。
  const [loadError, setLoadError] = useState<unknown>(null);
  const [budget, setBudget] = useState<AgentBudget | null>(null);
  const validId = sessionId !== null && isSessionPathSegment(sessionId) ? sessionId : null;
  const { detail: payload, approvals, detailState, detailError, approvalsState, refresh: refreshDetail,
    live, streamStatus } = useAgentSessionDetail(validId);
  const detail = payload?.session ?? items.find(s => s.id === validId) ?? null;
  const steps = payload?.steps ?? [];
  const toolCalls = payload?.toolCalls;
  const children = payload?.children ?? [];
  const [exporting, setExporting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [decidingKey, setDecidingKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // 徽标深链：status=pending 由既有 URL 状态真筛选；attention=backlog 走独立的 id 集合 + 客户端分页。
  const [attentionParams] = useSearchParams();
  const attentionKind = parseAgentAttention(attentionParams.get('attention'));
  const backlog = useAttentionBacklog(attentionKind);
  const pendingApprovalIds = usePendingApprovalSessionIds(pendingRefreshToken);

  // R4：积压视图的行对象缓存（组件实例级）。ids 集合（+ kind 筛选）未变
  // ⇒ 静默拍零请求；出现新 id 时只补拉一次，未变行复用旧对象引用。
  const backlogRowCache = useRef(createBacklogRowCache<AgentSession>());
  // R6：60s 低频探测拿到的新快照（含新 ids）。非 null 时**覆盖**首屏
  // `useAttentionBacklog` 的快照——探测本身就是最新读数，无需再打一次
  // `/backlogged`（否则 count 变化会额外多一发全量请求）。
  const [probeBacklog, setProbeBacklog] = useState<BacklogSnapshot | null>(null);
  // 生效快照：探测结果优先。不必再判 attention——离开积压视图时下面的 effect
  // 会把探测快照置回 null（`setState(null)` 同值直接 bail out），非积压分支
  // 也根本不读这个值（`/agent/sessions/backlogged` 的读法只在积压视图生效）。
  const effectiveBacklog = probeBacklog ?? backlog.snapshot;
  // 探测 effect 的依赖要的是「count 变了才重启定时器」；先取成原始值，
  // 避免 exhaustive-deps 对 `?.` 复杂表达式告警。
  const effectiveBacklogCount = effectiveBacklog?.count ?? null;
  // R5：轮询提交前的浅比较基准（useRowsState 内部 ref；load 的 deps 不能加 items）。
  const totalRef = useRef(0);
  const backlogLoadedRef = useRef(0);
  // 列数组 useMemo 的依赖不能含 useAgentListUrlState 每次渲染新建的 selectSession
  // （否则 memo 形同虚设）；用 ref 转发，列内点击始终走最新实现。
  const selectSessionRef = useRef(selectSession);
  selectSessionRef.current = selectSession;

  // B-14：silent 轮询不闪 loading（对齐 SopsPage 同款处理）
  //
  // RACE-POLL（审计 P2，2026-10-17）：请求序列号守卫。
  //
  // 缺陷现场：15s 静默轮询与「筛选变化触发的 load」并发在飞时没有先后判据
  // ——筛选后新请求已返回并渲染，而上一拍轮询（携带**旧** kind/status）随后
  // 返回，把列表覆盖回旧筛选的结果。用户看到「筛选没生效」，必须等下一个
  // 15s 拍或手动刷新才纠正。
  //
  // 现在每次 load 领取自增序号，只有最新一发能写 items/total/错误态/loading；
  // 过期响应一律丢弃。序号同时覆盖 silent 与非 silent 两种调用（二者共用同一
  // 条「谁是最新」的判据，否则轮询仍可能盖掉手动刷新）。
  // 判据抽在 utils/raceGuard（纯逻辑、可单测；见 race-guard.test.ts）。
  const raceGuard = useRaceGuard();
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = raceGuard.next();
    if (!opts?.silent) { setLoading(true); setLoadError(null); }
    try {
      let nextItems: AgentSession[];
      let nextTotal: number;
      let nextLoaded = 0;
      if (attentionKind === 'backlog') {
        // 积压端点只返回 id；读出失败时保持未知，绝不用普通 pending 列表冒充积压。
        if (backlog.status === 'error') throw backlog.error ?? new Error('backlog load failed');
        // R6：探测拿到的新快照优先（count/ids 都是最新读数）。
        if (backlog.status !== 'ready' || effectiveBacklog === null) return;
        const snapshot = effectiveBacklog;
        // R4：按 id 缓存行对象。ids 集合未变 ⇒ resolve 不发请求、不产生新数组；
        // 出现新 id 才补拉（后端 `/agent/sessions` 无 ids 过滤参数，仍按页拉取
        // 后按 id 合并，未变行丢弃服务端新对象、复用旧引用）。
        const resolved = await backlogRowCache.current.resolve(
          { ids: snapshot.ids, scope: kindFilter ?? '' },
          (input) => fetchBacklogRows({ ...snapshot, ids: [...input.ids] }, kindFilter),
          // 非静默（首屏/手动刷新/筛选变化）强制重拉；15s 静默轮询走缓存。
          { force: !opts?.silent },
        );
        if (!raceGuard.isLatest(seq)) return;
        // 整拍零请求且 ids 未变 ⇒ 连 setState 都不做：0 请求 / 0 提交（R4 验收 a）。
        if (resolved.unchanged) return;
        const projected = projectBacklogPage(resolved.rows, snapshot, page, pageSize);
        nextItems = projected.items;
        nextTotal = projected.total;
        nextLoaded = projected.loaded;
      } else {
        // R199：`stalled: 1` ⇒ 后端只列「running 且久无进展」的会话。
        const res = await agentApi.list({ kind: kindFilter, status: statusFilter, ...(stalledOnly ? { stalled: 1 } : {}), page, pageSize });
        if (!raceGuard.isLatest(seq)) return; // 过期响应：丢弃（不覆盖更新的筛选结果）
        nextItems = res.items;
        nextTotal = res.total;
      }
      // R5：整表替换前做行浅比较（useRowsState）；无变化不 set，antd Table 不重渲染。
      // 徽标刷新信号保持每拍递增（待接管/卡住是跨筛选口径，不能因本页行未变而停更）。
      commitItems(nextItems);
      commitNumber(totalRef, setTotal, nextTotal);
      commitNumber(backlogLoadedRef, setBacklogLoaded, nextLoaded);
      setPendingRefreshToken(n => n + 1);
      setLoadError(null);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      // B-14：后台轮询失败静默——连续弹 message 是噪音，列表保留旧数据。
      // 非 silent（首屏/手动刷新/筛选变化/积压探测）失败改为页内错误态（UI-16）。
      if (!opts?.silent) setLoadError(err ?? new Error('load failed'));
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [kindFilter, statusFilter, stalledOnly, page, pageSize, raceGuard, commitItems, attentionKind, backlog.status, effectiveBacklog, backlog.error]);

  useEffect(() => {
    void load();
  }, [load]);

  // B-14：15s 轮询自动刷新（失焦暂停，回前台下一拍恢复——对齐
  // ExecutionsPage 先例）。会话状态（running/waiting_input/终态）变化频繁，
  // 人工不刷新就看不到挂起与预算触顶。
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load({ silent: true });
    }, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  /**
   * R6：积压视图的低频 ids 探测（15s 拍零请求之后的产品化补位）。
   *
   * R4 的取舍是「ids 未变 ⇒ 整拍零请求」，代价是行**状态**变化（pending →
   * running/succeeded、用量/开始时间）在 ids 不变时不会出现。这里每 60s
   * 打一次轻量 `backloggedCount()`（只回 count/ids，不回四个大 JSON 列）：
   *
   *   · count 变化 ⇒ 换成探测到的新快照。`load` 的身份随 `effectiveBacklog`
   *     变化而重建，下面的首屏 effect 立刻以**非静默**方式（force）重跑一次
   *     ⇒ 行加载 1 次、表格按新行更新；
   *   · count 未变 ⇒ 不 setState、不请求（探测函数内部短路，见
   *     `startBacklogProbe` 的 gate 顺序）；
   *   · 页面 hidden ⇒ 本拍跳过（守卫在 `startBacklogProbe` 内部，读之前）；
   *   · 探测失败 ⇒ 静默（不弹错、不写错误态），下拍再试。
   *
   * 清理：切换 attention（离开积压视图）⇒ 清空探测快照并 clearInterval；
   * 切筛选（kindFilter）⇒ 重新起拍（旧定时器先 clean）；组件卸载 ⇒ 同上。
   */
  useEffect(() => {
    if (attentionKind !== 'backlog') {
      // 离开积压视图：丢弃探测快照，避免下次进入时用旧 count 覆盖首屏快照。
      // 同值（null）时 React 直接 bail out，不会多一次重渲染。
      setProbeBacklog(null);
      return;
    }
    return startBacklogProbe({
      read: () => agentApi.backloggedCount(),
      currentCount: () => effectiveBacklogCount,
      isHidden: () => document.visibilityState === 'hidden',
      onCountChanged: (snapshot) => setProbeBacklog(snapshot),
    });
  }, [attentionKind, kindFilter, effectiveBacklogCount]);

  useEffect(() => {
    agentApi
      .budget()
      .then(setBudget)
      .catch(() => undefined); // 预算行加载失败不影响列表
  }, []);

  const resume = useCallback(async () => {
    if (!detail) return;
    setResuming(true);
    try {
      const r = await agentApi.resume(detail.id);
      if (r.ok) message.success(t('agents.resumeOk'));
      else message.warning(r.reason ?? t('agents.resumeFailed'));
      await refreshDetail(detail.id);
      await load({ silent: true });
    } catch (err) {
      showApiError(err, t('agents.resumeFailed'));
      await refreshDetail(detail.id);
    } finally {
      setResuming(false);
    }
  }, [detail, refreshDetail, load, t]);

  // A1 审批闭环（实施轮 #12 前端半边）：审批单处置。
  //
  //   · 成功 → 按 resumed 如实提示（grant 且会话 waiting_input 时服务端已
  //     自动重新入队），随后刷新详情（审批单列表随 openDetail 一并重拉）
  //     与列表（会话状态可能已从 waiting_input 翻转）。
  //   · 409（AGENT_APPROVAL_ALREADY_DECIDED，并发处置后到者）→ 拦截器已按
  //     err.* 词条弹过具体提示；这里只刷新，让状态如实回到 granted/denied。
  //     __toastedByClient 缺失（老后端/非拦截器路径）时兜底补一条。
  //   · 其余失败 → 兜底提示；页面状态保持可重试（单据仍在列表里）。
  //
  // R9：在途重入闸 —— 论证见文件顶部「R9 · 审批单处置的在途重入闸」块注释。
  const decidingRef = useRef(false);
  const decideApproval = useCallback(async (approvalKey: string, decision: 'grant' | 'deny', scope?: 'once' | 'session') => {
    if (!detail) return;
    if (decidingRef.current) return; // R9：在途重入闸（见文件顶部块注释）
    decidingRef.current = true;
    setDecidingKey(approvalKey);
    try {
      // R295：仅 once 显式透传 scope；session / 缺省都走旧的两参 post
      // （后端缺省即 session 派生，与改造前逐字等价）。注意不能传显式 undefined
      // 当第三参——mock 调用记录仍会记成长度 3，两参断言会打红。
      const r = decision === 'grant'
        ? scope === 'once'
          ? await agentApi.grantApproval(detail.id, approvalKey, 'once')
          : await agentApi.grantApproval(detail.id, approvalKey)
        : await agentApi.denyApproval(detail.id, approvalKey);
      // 文案按 decision × resumed × scope 逐一写字面量键（模板串
      // t(`agents.approval.${decision}Ok`) 对缺键守卫是动态键：静态不可判，
      // 只能整文件进基线豁免）。四态本来就只有四种，写全字面量能让「键是否
      // 存在」继续被 i18n-key-check 静态验证，不为一行省事放宽基线。
      const once = scope === 'once';
      const okMessage = decision === 'grant'
        ? once
          ? r.resumed
            ? t('agents.approval.grantOnceOk.resumed', { key: approvalKey })
            : t('agents.approval.grantOnceOk', { key: approvalKey })
          : r.resumed
            ? t('agents.approval.grantOk.resumed', { key: approvalKey })
            : t('agents.approval.grantOk', { key: approvalKey })
        : r.resumed
          ? t('agents.approval.denyOk.resumed', { key: approvalKey })
          : t('agents.approval.denyOk', { key: approvalKey });
      message.success(okMessage);
      await refreshDetail(detail.id);
      await load({ silent: true });
    } catch (err: unknown) {
      showApiError(err, t('agents.approval.decideFailed', { key: approvalKey }));
      // 409 后到者也要刷新——审批单状态已被对方翻转，本侧列表如实跟进
      const status = (err as { __status?: unknown } | null)?.__status;
      if (status === 409) {
        await refreshDetail(detail.id);
        await load({ silent: true });
      }
    } finally {
      // R9：必须与置位成对复位——否则一次失败后「拒绝」永久不可用
      // （控制组 ③ 钉住「失败必须能重试」）。
      decidingRef.current = false;
      setDecidingKey(null);
    }
  }, [detail, refreshDetail, load, t]);

  /**
   * WEB-4：审批单 → 触发它的那次工具调用（决策依据的**唯一**来源）。
   *
   * 关联键：`agent_tool_calls.approvalId` 里存的就是 approvalKey 本身——
   * tool-executor.service.ts 的 `requestApproval` 第一行 `const approvalId =
   * approvalKey;`，随后 `persist({ status:'awaiting_approval', approvalId, args })`
   * 把**同一组参数**连同审批键一起落库。两者同源，故用 approvalKey 直接匹配
   * （同名工具的多次调用也能各自对上自己那张单）。
   *
   * 取不到就是历史数据/被保留策略清掉的行：下游如实显示「未记录入参」，不猜。
   */
  /** G5：把会话完整转录下载为 JSON（排障/工单附件）。 */
  const exportTranscript = useCallback(async () => {
    if (!detail || exporting) return;
    setExporting(true);
    try {
      const data = await agentApi.exportSession(detail.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `agent-session-${detail.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      showApiError(err, t('agents.exportFailed'));
    } finally {
      setExporting(false);
    }
  }, [detail, exporting, t]);

  const toolCallByApprovalKey = useMemo(() => {
    const map = new Map<string, AgentToolCall>();
    for (const c of toolCalls ?? []) {
      if (c.approvalId) map.set(c.approvalId, c);
    }
    return map;
  }, [toolCalls]);

  /**
   * WEB-4：批准前的二次确认。
   *
   * 为什么批准需要而拒绝不需要：grant 在服务端是**有副作用且不可撤销**的一步
   * （granted → 自动 resume 会话 → 重放该次调用 → 真正执行写工具 → 记 consumed；
   * 一张单只能领一次，执行后没有回滚入口）。deny 相反：它只是让闸门继续关着，
   * 无副作用、错了可以重新发起，所以保持单击（多余确认只会训练用户盲点「确定」）。
   *
   * 正文三件套对齐「盲签」这一缺陷本体：要动什么（工具名）、拿什么动（参数摘要）、
   * 以及代价（立即执行且不可撤销）。
   */
  const confirmGrant = useCallback((a: AgentApproval, scope?: 'once' | 'session') => {
    // S1-C3：确认框的参数摘要同样优先用审批单**自带**的预览（服务端脱敏 + 截断）——
    // 批准确认与审批单展示必须是同一份事实，否则「我确认的是这组参数」可能对不上。
    const args =
      parseApprovalPreview((a as AgentApprovalWithExcerpt).preview)?.args ??
      toolCallByApprovalKey.get(a.approvalKey)?.argsJson ??
      null;
    const { pairs, rest } = argsSummary(args, 3);
    const summaryText = pairs.length === 0
      ? t('agents.approval.argsEmpty')
      : `${pairs.join(t('agents.approval.confirmSep'))}${
        rest > 0 ? t('agents.approval.confirmMore', { count: rest }) : ''
      }`;
    confirmModal.confirm({
      title: t('agents.approval.confirmTitle', { tool: a.toolName }),
      content: (
        <GrantConfirmBody
          toolName={a.toolName}
          summaryText={summaryText}
          scope={scope}
          labels={{
            toolColon: t('agents.col.tool_colon'),
            argsColon: t('agents.col.args_colon'),
            irreversible: t('agents.approval.confirmIrreversible'),
            irreversibleSession: t('agents.approval.confirmIrreversibleSession'),
            onceScope: t('agents.approval.confirmOnceScope'),
            sessionScope: t('agents.approval.confirmSessionScope'),
          }}
        />
      ),
      okText: t('agents.approval.confirmOk'),
      cancelText: t('agents.approval.confirmCancel'),
      // onOk 返回 Promise：antd 在等待期间给确认键转圈，避免连点发出两次 grant
      onOk: () => decideApproval(a.approvalKey, 'grant', scope),
    });
  }, [toolCallByApprovalKey, decideApproval, t]);

  // R5：热点列数组 useMemo——否则每次渲染（含 15s 轮询的每拍）都新建列定义，
  // antd Table 要做整列归一化与 column 引用比较。依赖只放真正影响渲染的
  // t / pendingApprovalIds；selectSession 走 selectSessionRef 转发（URL state
  // 每次渲染新建函数，直接进依赖会让 memo 失效）。
  const sessionColumns = useMemo<ColumnsType<AgentSession>>(() => [
    /*
     * QUEUE-PAGES-V5：状态从标题格里拆出来独立成列。
     *
     * 此前 `状态 Tag + 「等待审批」Tag + 标题` 三者挤在同一个 <Space wrap> 里，
     * 窄一档就把标题挤到第二行——扫读会话名时要绕过两枚徽标。现在状态列恒占
     * 首列（宽度固定 ⇒ 所有行对齐），标题列只有名字，`ellipsis` 直接生效。
     */
    {
      title: t('sops.col.status'),
      dataIndex: 'status',
      width: 132,
      render: (v: string, s) => (
        <Space size={4} wrap>
          {statusTag(v, t)}
          {/* A1 审批闭环：waiting_input（当前唯一挂起场景 = 审批）叠加提醒徽标 */}
          {needsApprovalBadge(s, pendingApprovalIds) && (
            <span className="cx-pill cx-pill--warning" data-testid="agent-approval-pill">
              {t('agents.approvalBadge')}
            </span>
          )}
        </Space>
      ),
    },
    {
      title: t('agents.col.title'),
      ellipsis: true,
      render: (_, s) => {
        const title = s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t);
        return (
          <div style={{ minWidth: 0 }}>
            <Text strong ellipsis={{ tooltip: title }} style={{ display: 'block' }}>{title}</Text>
            {incidentCause(s) && <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
              <AgentIncidentCause session={s} prefix />
            </Text>}
          </div>
        );
      },
    },
    {
      title: t('agents.col.kind'),
      dataIndex: 'kind',
      width: 130,
      render: (v: string) => agentKindLabel(v, t),
    },
    {
      title: t('agents.col.trigger'),
      dataIndex: 'triggerSource',
      width: 180,
      ellipsis: true,
    },
    { title: t('agents.col.usage'), width: 200, render: (_, s) => <span style={{ whiteSpace: 'nowrap' }}>{usageOf(s, t)}</span> },
    { title: t('agents.col.startedAt'), dataIndex: 'startedAt', width: 170, render: (v: string | null) => formatDateTime(v) },
    {
      title: t('sops.col.actions'),
      width: 90,
      fixed: 'right' as const,
      render: (_, s) => (
        <Button size="small" onClick={() => selectSessionRef.current(s.id)}>
          {t('sops.view')}
        </Button>
      ),
    },
  ], [t, pendingApprovalIds]);

  const stepColumns = buildStepColumns(t);

  // 工具调用表列定义（含「结果」列与全文入参/异常）见 pages/agent-sessions/ToolColumns.tsx。
  const toolColumns = buildToolColumns(t);

  // A1 审批闭环：审批单表列（详情抽屉「审批单」页签）。
  //
  // WEB-4（P2，2026-10-29 web-ux）：审批的全部价值是「人替系统看一眼这次要做什么」，
  // 而此前这一页恰恰看不到要做什么——reason 在**数据层**被 `.slice(0, 160)` 截断
  // （rc-table 的 ellipsis title 取自同一串，hover 也读不到全文），入参完全缺席。
  // 现在 reason 走 Typography 的三行折叠（全文留在 DOM、可展开），并新增「入参」列
  // 按 approvalKey ↔ 工具调用行关联出该次调用的 argsJson（只读结构化视图）。
  const approvalColumns: ColumnsType<AgentApproval> = [
    {
      title: t('agents.col.tool'),
      dataIndex: 'toolName',
      width: 180,
      render: (v: string, a) => (
        <div>
          <Space size={4}>
            <Tag color={AGENT_APPROVAL_STATUS_COLOR[a.status] ?? 'default'}>
              {agentApprovalStatusLabel(a.status, t)}
            </Tag>
            <Text style={{ fontSize: 12 }}>{v}</Text>
          </Space>
          {/* ADR-045：发布审批单加一行四眼提示——批准 = 同意发布，执行者是系统代理，
              主管不得自批（服务端 release-four-eyes 强制）。判定只看工具名，
              grant/deny 流程与入参解析一行未动。 */}
          {v === 'sop_publish' ? (
            <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
              {t('agents.approval.fourEyesPublish')}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      // 三行折叠 + 展开：理由属「审批人必须能读全」的文本，不能截断（WEB-4 主诉之一）。
      // 不设 ellipsis:true——rc-table 的 ellipsis 只在 hover 给 title，而 title 又是
      // 同一串 children，等于什么都没多给。
      title: t('agents.col.reason'),
      render: (_, a) => (
        <Paragraph
          type="secondary"
          style={{ marginBottom: 0, fontSize: 12, maxWidth: 420 }}
          ellipsis={{
            rows: 3,
            expandable: 'collapsible',
            symbol: (expanded) =>
              expanded ? t('agents.approval.collapse') : t('agents.approval.expand'),
          }}
        >
          {a.reason}
        </Paragraph>
      ),
    },
    {
      // 决策依据的本体：这次调用到底要动什么（只读——批准的是当时落库的那组参数）
      //
      // S1-C3：优先用审批单**自带**的脱敏预览（服务端落库、随审批单返回）；
      // 旧单（本列上线前创建，两列 NULL = 「不知道」）回退到 approvalKey ↔ 工具
      // 调用行的关联视图——回退是降级，不是等价物（调用行可能已被保留策略清掉）。
      title: t('agents.col.args'),
      width: 300,
      render: (_, a) => (
        <ApprovalArgsCell
          approval={a as AgentApprovalWithExcerpt}
          toolCallArgs={toolCallByApprovalKey.get(a.approvalKey)?.argsJson}
        />
      ),
    },
    {
      title: t('agents.col.decidedBy'),
      width: 140,
      render: (_, a) => (a.decidedBy ?? <Text type="secondary">—</Text>),
    },
    {
      title: t('agents.col.decidedAt'),
      dataIndex: 'decidedAt',
      width: 170,
      render: (v: string | null) => formatDateTime(v),
    },
    {
      // 审批可追溯（实施轮 #15）：批准之后到底有没有真的执行、什么时候执行的。
      // 与 decidedAt 分开列：批准人与执行者不是同一主体，中间可能隔很久；
      // 「批准了但从未执行」（granted 卡住）这一行会在这里显示「—」，正是要看的东西。
      title: t('agents.col.consumedAt'),
      dataIndex: 'consumedAt',
      width: 170,
      render: (v: string | null) => formatDateTime(v),
    },
    {
      title: t('sops.col.actions'),
      width: 220,
      render: (_, a) => (
        <ApprovalActions
          approval={a}
          decidingKey={decidingKey}
          labels={{
            grantOnce: t('agents.approval.grantOnce'),
            grantSession: t('agents.approval.grantSession'),
            grant: t('agents.approval.grant'),
            deny: t('agents.approval.deny'),
          }}
          onGrant={(ap, scope) => confirmGrant(ap, scope)}
          onDeny={(ap) => void decideApproval(ap.approvalKey, 'deny')}
        />
      ),
    },
  ];

  const childColumns = buildChildColumns(t, pendingApprovalIds, selectSession);

  // B-8：running 不在可恢复集合——后端对 running 会话的 resume 返回 409
  //（重复入队会产生双份推理循环副作用），前端同步隐藏入口。
  // 观测审计 P3：budget_exceeded 同样要排除——后端固定回 ok:false
  //（预算是创建时快照，步数/令牌按会话累计），按钮只会产生一条失败提示。
  const resumable = detailState === 'ready' && detail !== null && approvalsState === 'ready' &&
    ['waiting_input', 'failed', 'pending'].includes(detail.status) && !approvals.some(a => a.status === 'pending');

  // 恢复 = 重新入队执行，不是只读刷新：failed 会话可能已经写过一部分产物。
  // 先让用户明确接受「可能的写操作 + token 成本」，取消时一次请求都不发。
  const confirmResume = useCallback(() => {
    if (!detail || !resumable || resuming) return;
    confirmModal.confirm({
      title: t('agents.resumeConfirm.title'),
      content: t('agents.resumeConfirm.description'),
      okText: t('agents.resumeConfirm.ok'),
      cancelText: t('agents.resumeConfirm.cancel'),
      onOk: () => resume(),
    });
  }, [detail, resumable, resuming, resume, t]);

  // A link from an approval item must never substitute another request, even in the same session.
  const visibleApprovals = approvalKey === null ? approvals : approvals.filter(a => a.approvalKey === approvalKey);
  const retryDetail = () => { if (validId) void refreshDetail(validId); };
  // R171（P2-1）：三页签共用兜底——读取中「读取中…」，失败「读取失败 + 重试」。
  const detailTabFallback = detailState === 'loading' ? (
    <Text type="secondary">{t('agents.detailLoading')}</Text>
  ) : (
    <Space size={8} wrap>
      <Text type="danger">{t('agents.detailReadFailed')}</Text>
      <Button size="small" onClick={retryDetail}>{t('agents.detailRetry')}</Button>
    </Space>
  );

  // UI-09 第三轮：筛选/刷新/预算节点在桌面（页头 extra 一行）与移动端
  //（页头下方纵向堆叠）两处复用——Select 窄屏放满整行，避免固定 160px
  // 与长预算文案在 375px 视口里横向挤压。
  /*
   * QUEUE-PAGES-V5：预算从页头裸文本降级为工具条注脚。
   *
   * 原文案塞在「刷新 / 新建会话」旁边，与按钮争同一行宽度，读起来像按钮的说明
   * 而不是会话的约束口径。现在它是 `cx-toolbar-note`（12px 三级色），跟着筛选条
   * 走：桌面与移动端同源（此前两处各渲染一份，字号还要按断点分叉）。
   */
  const budgetNode = budget ? (
    <span className="cx-toolbar-note">
      {t('agents.budgetLabel', {
        steps: budget.maxSteps,
        tokens: budget.maxTokens,
        tools: budget.maxToolCalls,
      })}
    </span>
  ) : null;
  const kindSelect = (
    <Select
      allowClear
      placeholder={t('agents.filter.kind')}
      style={{ width: isMobile ? '100%' : 180 }}
      value={kindFilter}
      onChange={filterKind}
      options={['ops_watch', 'incident', 'sop_authoring', 'sop_review', 'app_scaffold', 'chat'].map((k) => ({
        value: k,
        label: agentKindLabel(k, t),
      }))}
    />
  );

  const statusSelect = (
    <Select
      allowClear
      placeholder={t('agents.filter.status')}
      style={{ width: isMobile ? '100%' : 180 }}
      value={statusFilter}
      onChange={filterStatus}
      options={Object.keys(AGENT_SESSION_STATUS_COLOR).map((s) => ({ value: s, label: agentStatusLabel(s, t) }))}
    />
  );
  // 图标按钮 a11y：图标随文字按钮（有可读文案），对读屏器纯装饰 → aria-hidden
  const refreshButton = (
    <Button icon={<ReloadOutlined aria-hidden />} onClick={() => void load()}>
      {t('sops.refresh')}
    </Button>
  );
  const hasFilters = Boolean(kindFilter || statusFilter || stalledOnly || attentionKind);
  // 页码越界不是空库：接口只回 items/total，按 pageSize 推导总页数；越界要有诚实提示与回退。
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageOutOfRange = page > totalPages && total > 0 && items.length === 0;
  // 空态三态（桌面表格 locale 与移动端卡片空态同源）：错误态 → null（错误块已说明，
  // 不能同时谎报「没有会话」）；越界 → 诚实提示 + 回到第一页；其余沿用筛选无匹配/真空态。
  const emptyNode = loadError ? null : (
    <AgentListEmpty outOfRange={pageOutOfRange} hasFilters={hasFilters} total={total} onClear={clearFilters} onFirst={() => paginate(1, pageSize)} />
  );
  // 积压探测有上限：分页可达不等于「已看到全部」。总数取端点 count，探测不完整时
  // 必须显式说明，避免 pageSize=20 的页面把 35 条积压说成 20 条。
  const backlogNotice = attentionKind !== 'backlog' ? null :
    backlog.status === 'error' ? t('agents.backlog.readFailed') :
    // R6：提示口径跟生效快照（探测到的新 count），否则探测后「已补齐条数」
    // 会拿旧 count 比较，把「已经全看到」误报成「只看到这些」。
    effectiveBacklog && (effectiveBacklog.truncated || backlogLoaded < effectiveBacklog.count)
      ? t('agents.backlog.limited', {
          loaded: backlogLoaded,
          found: effectiveBacklog.count,
          probed: effectiveBacklog.probed,
        })
      : null;

  return (
    <div className="cx-page cx-list-page">
      <PageHeader
        title={t('agents.title')}
        description={<span className="qp-page-desc">{t('agents.description')}</span>}
        extra={
          <Space wrap>
            {refreshButton}
            <Button
              icon={<PlusOutlined />}
              type="primary"
              onClick={() => setCreateOpen(true)}
            >
              {t('agents.create')}
            </Button>
          </Space>
        }
      />
      {/*
       * QUEUE-PAGES-V5 · 页级顶部块：**先看规模，再筛选**。
       *
       * ① 计数：原先「待接管 5 卡住 5 积压 1 队列可能停摆」是红色文字平铺在页头
       *    下方，五个不同口径挤成一句读不出层级的话。现在它们是一个
       *    `cx-stat-grid`（`AgentAttentionBadges` 内部已改成每格一个 `cx-stat`），
       *    每格标签在上、数值在下、整格可点跳转。
       * ② 筛选：类型/状态/清除筛选 + 预算口径收进一条 `cx-toolbar`。此前移动端与
       *    桌面各写一份筛选栏（两处 60 行近似重复、字号还按断点分叉），现在同源：
       *    窄屏 `cx-toolbar-row` 自动换行、Select 占满整行由 CSS 接管。
       *
       * 之所以把两者放进同一个 `qp-top` 容器：页头之后的**第一个兄弟节点**就是
       * 「筛选栏」这个结构契约（UI-09 回归用例按 header.nextElementSibling 定位
       * 两个筛选 Select），计数格没有 Select，不会污染该定位。
       */}
      <div className="qp-top">
        <AgentAttentionBadges
          refreshToken={pendingRefreshToken}
          stalledOnly={stalledOnly}
          onShowPending={() => filterStatus('waiting_input')}
          onShowStalled={showStalled}
          onClearStalled={clearStalled}
        />
        <div className="cx-toolbar cx-toolbar--plain">
          <div className="cx-toolbar-row">
            <AttentionFilterTag attention={attentionKind} />
            {kindSelect}
            {statusSelect}
            {hasFilters && (
              <Button size="small" onClick={clearFilters}>
                {t('common.clearFilters')}
              </Button>
            )}
            {budgetNode}
          </div>
        </div>
      </div>
      <AgentSessionCreateModal open={createOpen} onClose={() => setCreateOpen(false)}
        onCreated={(id) => { selectSession(id); void load(); }} />
      {/* UI-16：非静默加载失败 → 页内原位错误块 + 重试（轮询失败仍静默，B-14 语义不变） */}
      {loadError ? (
        <StateError
          error={loadError}
          title={t('agents.loadFailed')}
          // 积压端点的失败是**缓存**在 hook 里的（load 直接重抛）：只重跑 load 一个请求
          // 都不会发。这类失败必须交回 hook 重读；其余失败（含补齐行失败）走 load 重试。
          onRetry={backlogRetryHandler(attentionKind, backlog, backlog.reload, () => void load())}
          style={{ marginBottom: 16 }}
        />
      ) : null}
      {backlogNotice ? (
        <Paragraph style={{ marginBottom: 8 }}>
          <Text type="warning" data-testid="agent-backlog-limit">{backlogNotice}</Text>
        </Paragraph>
      ) : null}
      {/* UI-08：首屏（数据未达、未出错、加载中）以骨架替代两形态——此前移动端
          卡片分支在 items=[] 时直接渲染 Empty「暂无 Agent 会话」，把「加载中」
          误报成「没有数据」；桌面表格只有内建 spinner，与全站列表页骨架形态
          不一致。数据到达后（含轮询拍）不再进此分支，筛选/空态语义不变。 */}
      {isFirstPaintPending(loading, attentionKind, backlog) && loadError === null && items.length === 0 ? (
        <PageSkeleton variant="table" rows={6} />
      ) : isMobile ? (
        // UI-09 第三轮：≤768px 卡片列表（MOBILE-CARD-01 同款结构级降级）——
        // 会话卡按首查信息组织：状态+标题 → 类型+触发来源 → 用量 → 开始时间 →
        // 操作；桌面保留 6 列表格。
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {items.length === 0 ? (
            emptyNode
          ) : (
            items.map((s) => (
              <Card key={s.id} size="small">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Text strong ellipsis style={{ display: 'block' }}>
                      {s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t)}
                    </Text>
                    {incidentCause(s) && <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
                      <AgentIncidentCause session={s} prefix />
                    </Text>}
                  </div>
                </div>
                {/* QUEUE-PAGES-V5：状态与审批提醒在同一行、标题之下——此前它们
                    夹在标题右侧，窄屏下把标题挤成两行。状态走 `cx-pill`，与桌面
                    表格的状态列同一套视觉。 */}
                <div className="cx-status-strip" style={{ marginTop: 6 }}>
                  {statusTag(s.status, t)}
                  {needsApprovalBadge(s, pendingApprovalIds) && (
                    <span className="cx-pill cx-pill--warning">{t('agents.approvalBadge')}</span>
                  )}
                  <Tag style={{ marginInlineEnd: 0 }}>{agentKindLabel(s.kind, t)}</Tag>
                  {s.triggerSource && <Tag style={{ marginInlineEnd: 0 }}>{s.triggerSource}</Tag>}
                </div>
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>{usageOf(s, t)}</div>
                <div style={{ marginTop: 4, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                  {t('agents.col.startedAt_colon')}{formatDateTime(s.startedAt)}
                </div>
                <div style={{ marginTop: 8 }}>
                  <Button size="small" onClick={() => selectSession(s.id)}>
                    {t('sops.view')}
                  </Button>
                </div>
              </Card>
            ))
          )}
          {items.length > 0 && (
            <div className="cx-panel-foot">
              <span className="cx-panel-foot-info">{t('taskList.count', { count: total })}</span>
              <Pagination
                size="small"
                current={page}
                pageSize={pageSize}
                total={total}
                showSizeChanger={false}
                onChange={paginate}
              />
            </div>
          )}
        </div>
      ) : (
        /*
         * QUEUE-PAGES-V5：一张表 = 一张卡。分页从表格内建（贴着表格底边、与内容
         * 同宽地压在最下）挪到 `cx-panel-foot`：服务端分页的页码与「共 N 条」
         * 现在是同一条底栏的两个端点，翻页时不再带着整张表一起位移。
         */
        <section className="cx-card qp-panel">
          <div className="cx-card-body cx-card-body--table">
            <Table<AgentSession>
              rowKey="id"
              loading={loading}
              columns={sessionColumns}
              dataSource={items}
              // 2026-10-23：此前无 scroll——固定列合计 770（kind 130 + trigger 180 +
              // usage 200 + startedAt 170 + 操作 90）+ 标题弹性列最小 160 ≈ 930。
              // 窄屏下 antd 会把固定列压到比内容窄（「运行中 · 1 步 · 0 令牌 · 0 工具调用」
              // 首当其冲），补 scroll.x 让横向滚动接管。
              // QUEUE-PAGES-V5：状态列独立后固定列合计 +132 ⇒ scroll.x 同步上调。
              scroll={{ x: 1092 }}
              locale={{
                // 空态区分：筛选无匹配给「清除筛选」出口（避免用户以为会话真没了）；
                // 真空态使用无数据提示，页头提供新建会话入口。
                emptyText: emptyNode,
              }}
              pagination={false}
              size="middle"
            />
          </div>
          {loadError ? null : <div className="cx-panel-foot">
            <span className="cx-panel-foot-info">{t('taskList.count', { count: total })}</span>
            <Pagination
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger
              pageSizeOptions={[10, 20, 50]}
              onChange={paginate}
              onShowSizeChange={(_, size) => paginate(1, size)}
            />
          </div>}
        </section>
      )}

      <Drawer
        title={detail ? (detail.title ? incidentTitleWithTaskName(detail, detail.title) : `${agentKindLabel(detail.kind, t)} · ${detail.id.slice(0, 8)}`) : t('agents.detailHeading')}
        // antd 6：width 已并入 size（number|string|'large'|'default'）——
        // 窄屏 '100%' 满宽，桌面 920px 固定宽
        size={isMobile ? '100%' : 920}
        open={sessionId !== null}
        onClose={() => selectSession()}
        afterOpenChange={drawerA11y.afterOpenChange}
        destroyOnHidden
        extra={
          resumable ? (
            <Button
              type="primary"
              size="small"
              icon={<PlayCircleOutlined aria-hidden />}
              loading={resuming}
              onClick={() => confirmResume()}
            >
              {t('agents.resume')}
            </Button>
          ) : null
        }
      >
        {/* A11Y-DRAWER-01：内容包一层 ref 定位容器——焦点首站查询收窄到本抽屉 */}
        <div ref={drawerA11y.contentRef}>
          {sessionId !== null && !detail && (validId === null ? <Text type="danger" role="alert">{t('agents.invalidSessionLink')}</Text> :
            detailState === 'error' ? <StateError error={detailError} title={t('agents.detailFailed')} onRetry={retryDetail} /> :
            <Text type="secondary" role="status">{t('agents.detailLoading')}</Text>)}
          {detail && (
            <>
            <Paragraph>
              <Space size={8} wrap>
                {statusTag(detail.status, t)}
                <Tag>{agentKindLabel(detail.kind, t)}</Tag>
                <Tag>{detail.triggerSource}</Tag>
                {detail.createdBy && <Tag color="blue">{t('agents.createdBy', { actor: actorLabel(detail.createdBy, t) })}</Tag>}
                <Text type="secondary">{usageOf(detail, t)}</Text>
                <TranscriptExportButton loading={exporting} onExport={() => void exportTranscript()} />
              </Space>
            </Paragraph>
            <AgentSessionLiveBanner status={streamStatus} live={live} t={t} />
            {/* R171 体量压缩：单文本 Paragraph 5 行折 1 行（等价；本文件基线只减不增）。 */}
            {detail.waitingFor && <Paragraph><Text type="warning">⏳ {detail.waitingFor}</Text></Paragraph>}
            {/* incident 会话的 errorMessage 是「AI 复盘为什么没跑」，不是事件原因；
                原因由 AgentSessionOutcome 从 context.samples 呈现，避免误导。 */}
            {detail.errorMessage
              && !(isIncident(detail) && isModelRouteBlockedError(detail.errorMessage))
              && <Paragraph><Text type="danger">{detail.errorMessage}</Text></Paragraph>}
            <AgentSessionOutcome session={detail} />
            {stalledOnly && detailState === 'ready' && <AgentStepProgress steps={steps} />}
            <Tabs
              activeKey={tab}
              onChange={selectTab}
              items={[
                {
                  key: 'steps',
                  // R171（P2-1）：非 ready 时计数显示「—」（未知），**不能**写 0。
                  label: t('agents.tab.steps', { count: detailState === 'ready' ? steps.length : '—' }),
                  children: detailState !== 'ready' ? detailTabFallback : (
                    <Table<AgentStep>
                      rowKey="id"
                      columns={stepColumns}
                      dataSource={steps}
                      pagination={false}
                      size="small"
                    />
                  ),
                },
                {
                  key: 'tools',
                  label: t('agents.tab.tools', { count: detailState === 'ready' ? (toolCalls?.length ?? 0) : '—' }),
                  children: detailState !== 'ready' ? detailTabFallback : (
                    <Table<AgentToolCall>
                      rowKey="id"
                      columns={toolColumns}
                      dataSource={toolCalls}
                      pagination={false}
                      size="small"
                    />
                  ),
                },
                {
                  // A1 审批闭环：pending 单给批准/拒绝操作；处置后详情与列表
                  // 自动刷新（见 decideApproval）。空态与其他页签一致。
                  // W1：读取失败时计数显示「—」（未知），不能显示 0——0 会被读成
                  // 「没有待审批单」，而会话可能正卡在等审批。
                  key: 'approvals',
                  label: t('agents.tab.approvals', {
                    count: approvalsState === 'ready' ? visibleApprovals.length : '—',
                  }),
                  children:
                    approvalsState === 'error' ? (
                      // W1：失败态给明确出口（重试复用 openDetail——同一 seq 机制
                      // 保证连点/切会话时只有最新一发落地）。
                      <Space size={8} wrap>
                        <Text type="danger">{t('agents.approvalsLoadFailed')}</Text>
                        <Button size="small" onClick={retryDetail}>{t('agents.approvalsRetry')}</Button>
                      </Space>
                    ) : approvalsState === 'loading' ? (
                      <Text type="secondary">{t('agents.approvalsLoading')}</Text>
                    ) : <>
                      {approvalKey !== null && <Paragraph>
                        <Text>{visibleApprovals.length ? t('agents.approval.linked') : t('agents.approval.notFound')}</Text>{' '}
                        <Button type="link" size="small" onClick={() => selectTab('approvals')}>{t('agents.approval.showAll')}</Button>
                      </Paragraph>}
                      {visibleApprovals.length > 0 ? <Table<AgentApproval>
                        rowKey="id"
                        columns={approvalColumns}
                        dataSource={visibleApprovals}
                        pagination={false}
                        size="small"
                        // WEB-4：新增「入参」列后固定列合计 ~1110，抽屉 920 会挤压
                        // 弹性列（理由）——交给横向滚动，窄屏不塌陷（对齐本页列表 scroll.x 先例）。
                        // R295：可派生单的操作列扩到 220（仅本次 / 本会话 / 拒绝三键），scroll.x 同步上调。
                        scroll={{ x: 1250 }}
                      /> : approvalKey === null && <Text type="secondary">{t('agents.approvalsEmpty')}</Text>}
                      {/* R306：授权治理是次级信息，下沉到审批单**下方**——390px 首屏先给待办
                          审批表，避免授权面板占满视口把审批行挤出（窄屏回归见 R305 交接）。
                          R301：refreshToken 取 pending 计数而非 approvals.length（后者处置后长度不变）。
                          R308：撤销（单行成功/409、批量成功）后由授权面板回调 bump 历史面板信号——
                          历史不再只在挂载时取数，切 tab 回来即是最新事实，不依赖整页重载。 */}
                      <SessionGrantsPanel sessionId={detail.id} refreshToken={approvals.filter((a) => a.status === 'pending').length} onRevocationChanged={() => setRevocationRefreshToken((n) => n + 1)} />
                      <SessionGrantRevocationsPanel sessionId={detail.id} refreshToken={revocationRefreshToken} />
                    </>,
                },
                {
                  key: 'children',
                  label: t('agents.tab.children', { count: detailState === 'ready' ? children.length : '—' }),
                  children: detailState !== 'ready' ? detailTabFallback : children.length > 0 ? (
                    <Table<AgentSession>
                      rowKey="id"
                      columns={childColumns}
                      dataSource={children}
                      pagination={false}
                      size="small"
                    />
                  ) : (
                    <Text type="secondary">{t('agents.childrenEmpty')}</Text>
                  ),
                },
                {
                  key: 'meta',
                  label: t('agents.tab.meta'),
                  children: (
                    <>
                      <Paragraph>
                        <Text type="secondary">{t('agents.scopeLabel')}</Text>
                      </Paragraph>
                      <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12, padding: 8, borderRadius: 6, background: token.colorFillTertiary, border: `1px solid ${token.colorBorderSecondary}`, fontFamily: 'var(--font-mono)' }}>
                        {JSON.stringify(detail.scopeJson ?? {}, null, 2)}
                      </pre>
                      <Paragraph>
                        <Text type="secondary">{t('agents.contextLabel')}</Text>
                      </Paragraph>
                      <pre style={{ maxHeight: 240, overflow: 'auto', fontSize: 12, padding: 8, borderRadius: 6, background: token.colorFillTertiary, border: `1px solid ${token.colorBorderSecondary}`, fontFamily: 'var(--font-mono)' }}>
                        {JSON.stringify(detail.contextJson ?? {}, null, 2)}
                      </pre>
                      {detail.resultJson && (
                        <>
                          <Paragraph>
                            <Text type="secondary">{t('agents.resultLabel')}</Text>
                          </Paragraph>
                          <pre style={{ maxHeight: 240, overflow: 'auto', fontSize: 12, padding: 8, borderRadius: 6, background: token.colorFillTertiary, border: `1px solid ${token.colorBorderSecondary}`, fontFamily: 'var(--font-mono)' }}>
                            {JSON.stringify(detail.resultJson, null, 2)}
                          </pre>
                        </>
                      )}
                    </>
                  ),
                },
              ]}
            />
            </>
          )}
        </div>
      </Drawer>
    </div>
  );
}
