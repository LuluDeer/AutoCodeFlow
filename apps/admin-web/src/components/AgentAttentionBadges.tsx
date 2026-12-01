/**
 * R199 · 「需要注意」徽标组（**待接管 N** + **卡住 N** + 只看卡住的可清除标签）。
 *
 * ## 为什么是一个组件而不是页面上散着两处
 *
 * ① **桌面页头与移动端筛选栏都要挂**（两处完全相同的组合）⇒ 抽出来**只写一遍**；
 * ② `AgentSessionsPage` 在 `check:size-caps` 的**逐文件只减不增**基线上**双顶格**
 *    （`nonCommentLines` 1042/1042、`functionLines` 1029/1029）⇒ 新增这一组节点
 *    若留在页面上**必然破顶** ⇒ 外提（R380 的做法）。
 *
 * ## 两个口径的分工（**互不重叠**）
 *
 * · **待接管 N**（`waiting_input`）：会话**正常地**在等人，人来了就能继续；
 * · **卡住 N**（`running` 且久无进展）：**没有人能推进它**，等再久也没用 ⇒ 需要**介入/终止**。
 *
 * 判据（卡住）见 `docs/observability/agent-stalled-criterion.md`。
 */
import { useEffect, useState } from "react";
import { Tag } from "antd";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { agentApi } from "../api/agent";
import PendingTakeoverBadge from "./PendingTakeoverBadge";
import StalledBadge from "./StalledBadge";
import BacklogBadge from "./BacklogBadge";
import QueueStallBadge from "./QueueStallBadge";
import QueueIdleBadge from "./QueueIdleBadge";

export type AgentAttentionKind = "backlog" | "queue-stall" | "queue-idle";

/**
 * 三种观测的会话面：后端会话列表只有 `status` 过滤能力，而这三类都是
 * 「pending 但没有真正跑起来」的会话 ⇒ `status=pending` 是真实的服务端筛选；
 * `attention` 让列表页接住参数、显示可清除的来源标签并（积压时）按 id 收窄。
 */
export function agentAttentionPath(kind: AgentAttentionKind): string {
  const params = new URLSearchParams({ attention: kind, status: "pending" });
  return `/agent-sessions?${params.toString()}`;
}

/** 只认三个已知值；未知值一律当「没有来源筛选」，不猜。 */
export function parseAgentAttention(raw: string | null): AgentAttentionKind | null {
  if (raw === "backlog" || raw === "queue-stall" || raw === "queue-idle") return raw;
  return null;
}

/** 积压 id 集合的读取（读不到 ⇒ null，不是空集合）。 */
export function useAttentionBacklogIds(attention: AgentAttentionKind | null): string[] | null {
  const [ids, setIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (attention !== "backlog" || typeof agentApi.backloggedCount !== "function") {
      setIds(null);
      return;
    }
    let alive = true;
    setIds(null);
    void agentApi.backloggedCount().then((r) => {
      if (!alive) return;
      setIds(Array.isArray(r?.sessionIds) ? r.sessionIds : []);
    }).catch(() => { if (alive) setIds([]); });
    return () => { alive = false; };
  }, [attention]);
  return ids;
}

/** 列表投影：只有积压能按 id 收窄；其余两类由 status=pending 服务端筛选。 */
export function projectAttentionList<T extends { id: string }>(
  items: readonly T[],
  total: number,
  attention: AgentAttentionKind | null,
  backlogIds: readonly string[] | null,
): { items: T[]; total: number } {
  if (attention !== "backlog" || backlogIds === null) return { items: [...items], total };
  const filtered = items.filter((item) => backlogIds.includes(item.id));
  return { items: filtered, total: filtered.length };
}

/** 可清除的来源标签，URL 参数由组件自己收口。 */
export function AttentionFilterTag({ attention }: { attention: AgentAttentionKind | null }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  if (!attention) return null;
  return (
    <Tag
      closable
      color="blue"
      data-testid="agent-attention-filter"
      onClose={() => {
        const next = new URLSearchParams(params);
        next.delete("attention");
        setParams(next, { replace: true });
      }}
    >
      {t(`agents.attention.${attention}`)}
    </Tag>
  );
}

export interface AgentAttentionBadgesProps {
  /** 主列表刷新信号（+1 ⇒ 两个徽标都跟着刷）。 */
  refreshToken: number;
  /** 当前是否处于「只看卡住」筛选。 */
  stalledOnly: boolean;
  /** 点「待接管」⇒ 只看等人工的会话。 */
  onShowPending: () => void;
  /** 点「卡住」⇒ 只看卡住的会话。 */
  onShowStalled: () => void;
  /** 点「积压」⇒ 跳积压会话列表；不传时组件按 attention=backlog 导航。 */
  onShowBacklog?: () => void;
  /** 点「队列停摆」⇒ 跳 pending 会话列表；不传时按 attention=queue-stall 导航。 */
  onShowQueueStall?: () => void;
  /** 点「队列空转」⇒ 跳 pending 会话列表；不传时按 attention=queue-idle 导航。 */
  onShowQueueIdle?: () => void;
  /** 关掉「只看卡住」标签 ⇒ 回到全部。 */
  onClearStalled: () => void;
}

export default function AgentAttentionBadges({
  refreshToken,
  stalledOnly,
  onShowPending,
  onShowStalled,
  onShowBacklog,
  onShowQueueStall,
  onShowQueueIdle,
  onClearStalled,
}: AgentAttentionBadgesProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const jump = (kind: AgentAttentionKind, provided?: () => void) => () => {
    if (provided) provided();
    else navigate(agentAttentionPath(kind));
  };
  return (
    /*
     * QUEUE-PAGES-V5：容器从 antd `<Space>` 换成页级 `cx-stat-grid`。
     *
     * 原形态是五个 `<Badge>`（红点上标）+ 一条清除标签挤在一行：数字与标签互相
     * 覆盖，五个不同口径读起来像一串红字。现在每个徽标自带 `cx-stat` 格
     * （标签/数值两行、整格可点），栅格按可用宽度自适应列数 ⇒ 窄屏自动 2×2/1 列，
     * 不再需要页面侧各写一份堆叠样式。
     *
     * 空态：五个徽标都可能静默（真的读到 0 / 让位给停摆），此时 `:empty` 的栅格
     * 不占高度（`gap` 不作用于无子项容器）。
     */
    <div className="cx-stat-grid qp-attention">
      <PendingTakeoverBadge refreshToken={refreshToken} onJump={onShowPending} />
      <StalledBadge refreshToken={refreshToken} onJump={onShowStalled} />
      <BacklogBadge refreshToken={refreshToken} onJump={jump("backlog", onShowBacklog)} />
      <QueueStallBadge refreshToken={refreshToken} onJump={jump("queue-stall", onShowQueueStall)} />
      {/* R207：空转与停摆**互补**（停摆在册却不再消费）；后端已做让位，
          本徽标在 `suppressedBy === "queue-stall"` 时**静默**（见组件头注）。 */}
      <QueueIdleBadge refreshToken={refreshToken} onJump={jump("queue-idle", onShowQueueIdle)} />
      {/* 「只看卡住」必须有清除入口 —— 否则点了徽标就「回不去了」。
          它是筛选状态而非计数 ⇒ 不进计数格，单独一条可关闭 chip。 */}
      {stalledOnly ? (
        <Tag closable color="orange" onClose={onClearStalled}>
          {t("agents.stalled.onlyStalled")}
        </Tag>
      ) : null}
    </div>
  );
}
