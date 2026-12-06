/**
 * Agent 会话详情抽屉的实时横幅模型。
 *
 * 从 AgentSessionsPage 外提的原因：页面已贴近 size cap，且这里的 chip 组合是纯函数，
 * 可直接断言「polling 不重复 fallback」「截断标记随语言切换」。文案一律走 t()。
 */
import { useRef } from 'react';
import { Typography, Space, Tag } from 'antd';
import type { TFunction } from 'i18next';
import { SrAnnouncement } from '../../components/a11y/SrAnnouncement';
import type {
  AgentSessionStreamStatus,
  AgentLiveState,
} from '../../hooks/useAgentSessionLiveSession';
import {
  agentApprovalStatusLabel,
  agentToolStatusLabel,
} from '../../utils/agent-label';

/** SSE 流状态 → 复用已有 workbench/dashboard 流状态键（不改 locales）。 */
const STREAM_STATUS_T: Record<AgentSessionStreamStatus, string> = {
  live: 'dashboard.stream.live',
  reconnecting: 'dashboard.stream.reconnecting',
  polling: 'workbench.stream.fallback',
  connecting: 'dashboard.stream.connecting',
};
const STREAM_STATUS_COLOR: Record<AgentSessionStreamStatus, string> = {
  live: 'green', reconnecting: 'orange', polling: 'orange', connecting: 'blue',
};
const STREAM_DISCONNECTED = new Set<AgentSessionStreamStatus>(['reconnecting', 'polling']);
const FALLBACK_KEY = 'workbench.stream.fallback';

/**
 * 服务端来源 chip 的 key 前缀。
 *
 * `tc.key` / `a.key` 来自 SSE 增量帧（**服务端可控**），而固定键是本地常量
 * （status / fallback / phase / truncated / tool-count / approval-count）。
 * 两者共处一个命名空间时，服务端只要回 `tc.key === 'status'`（或
 * `a.key === 'tool-count'`）就会与固定键撞车 ⇒ `chips.map` 出现 duplicate key，
 * React 复用错节点、chip 渲染错乱/丢项；顺带还会让服务端 chip 误吃
 * `role="status"`（组件按 `c.key === 'status'` 判角色）。故服务端来源一律加前缀，
 * 固定键保持裸值不变（既有 spec 断言固定键）。
 */
const TOOL_CHIP_PREFIX = 'tool:';
const APPROVAL_CHIP_PREFIX = 'approval:';

/** 实时横幅的一枚 chip；text 已按当前语言求值，页面只负责画。 */
interface LiveChip { key: string; text: string; color?: string }

/**
 * `名称 · 状态标签`；状态为空/undefined 时**只渲染名称**。
 * 旧写法 `${name} · ${status ? label : status}` 在 status 为空串时会渲染出
 * 尾随分隔符（`grep · `），读屏还会把孤立的「·」读成标点。
 */
function chipText(name: string, statusLabel: string): string {
  return statusLabel ? `${name} · ${statusLabel}` : name;
}

/** 把 SSE 增量整理成 chips + 正文：数据驱动，页面不重复判定同一状态。 */
export function liveBannerModel(
  status: AgentSessionStreamStatus,
  live: AgentLiveState,
  t: TFunction,
): { chips: LiveChip[]; body: string } {
  const chips: LiveChip[] = [
    { key: 'status', text: t(STREAM_STATUS_T[status]), color: STREAM_STATUS_COLOR[status] },
  ];
  // polling 的首枚 chip 已经是 fallback；再追加一枚同 key chip 只会制造双份标签。
  if (STREAM_DISCONNECTED.has(status) && STREAM_STATUS_T[status] !== FALLBACK_KEY) {
    chips.push({ key: 'fallback', text: t(FALLBACK_KEY) });
  }
  if (live.phase) chips.push({ key: 'phase', text: live.phase });
  if (live.truncated) chips.push({ key: 'truncated', text: t('agents.live.truncated') });
  if (live.toolCalls.length) {
    chips.push({ key: 'tool-count', text: t('agents.tab.tools', { count: live.toolCalls.length }) });
    for (const tc of live.toolCalls) {
      // 服务端 key 加前缀（见 TOOL_CHIP_PREFIX）：固定键与数据键分命名空间。
      const statusLabel = tc.status ? agentToolStatusLabel(tc.status, t) : '';
      chips.push({ key: `${TOOL_CHIP_PREFIX}${tc.key}`, text: chipText(tc.toolName, statusLabel) });
    }
  }
  if (live.approvals.length) {
    chips.push({ key: 'approval-count', text: t('agents.tab.approvals', { count: live.approvals.length }) });
    for (const a of live.approvals) {
      // 同上：approval 的 key 也来自服务端。
      const statusLabel = a.status ? agentApprovalStatusLabel(a.status, t) : '';
      chips.push({ key: `${APPROVAL_CHIP_PREFIX}${a.key}`, text: chipText(a.key, statusLabel) });
    }
  }
  const role = t('agents.role.assistant');
  const body = [
    live.reasoning && `${role} · reasoning:\n${live.reasoning}`,
    live.content && `${role}:\n${live.content}`,
  ].filter(Boolean).join('\n');
  return { chips, body };
}

/**
 * 「恢复实时」的播报锚点：从 polling/reconnecting 回到 live 的瞬间，chips 可能只剩
 * 一枚 status chip 且 body 为空——旧实现此时 `return null`，播报区随 DOM 一起消失，
 * 「已恢复实时」永远播不出去。故播报区必须常驻（见下方组件）。
 *
 * 样式与常驻形态取 `components/a11y/SrAnnouncement`（全仓唯一一份 sr-only
 * live region 契约），本文件不再自带 `LIVE_ANNOUNCEMENT_STYLE` 常量。
 */
const LIVE_ANNOUNCEMENT_TESTID = 'agent-live-stream-announcement';

/** 实时状态横幅：把 SSE 增量与连接状态折叠进详情抽屉顶部。 */
export function AgentSessionLiveBanner({ status, live, t }: {
  status: AgentSessionStreamStatus;
  live: AgentLiveState;
  t: TFunction;
}) {
  const { chips, body } = liveBannerModel(status, live, t);
  // 首拍不播报（prevStatus 初值即当前 status）；只在 status **迁移**时写入新文案。
  // 其余渲染保留上次文本、不清空：清空后再写会让部分读屏器把「空 → 有」当成
  // 首次内容而漏播（不用 setTimeout 清空，避免测试与竞态不稳定）。
  const prevStatus = useRef(status);
  const announcement = useRef('');
  if (prevStatus.current !== status) {
    prevStatus.current = status;
    announcement.current = t(STREAM_STATUS_T[status]);
  }
  // 播报区非空 ⇒ 保持挂载：恢复 live 那一刻即使 chips 只剩 1 枚且无正文也不卸载。
  if (!announcement.current && chips.length === 1 && !body) return null;
  return (
    <Typography.Paragraph style={{ marginBottom: 8 }}>
      <SrAnnouncement testId={LIVE_ANNOUNCEMENT_TESTID}>
        {announcement.current}
      </SrAnnouncement>
      <Space size={8} wrap>
        {chips.map((c) => <Tag key={c.key} color={c.color} role={c.key === 'status' ? 'status' : undefined}>{c.text}</Tag>)}
      </Space>
      {body && (
        <pre style={{ maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 12, padding: 8, borderRadius: 6, background: 'var(--color-fill-quaternary, rgba(127,127,127,0.08))', fontFamily: 'var(--font-mono)' }}>
          {body}
        </pre>
      )}
    </Typography.Paragraph>
  );
}
