/**
 * R16 · 工作台会话栏「群聊」入口。
 *
 * 紧凑一行：群聊标题 + 活跃群数量 + 未读合计（>0 才显示徽标，不显示假 0）。
 * 点击进入 /chat-groups；有未读时直达首个有未读的群（?groupId=...）。
 * 加载失败 / 空列表一律静默隐藏（不抛错、不显示假数据）。
 */
import { useEffect, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { listChatGroups } from '../../../api/chatGroups';
import type { ChatGroupSummary } from '../../../pages/chat-groups/chatGroupTypes';
import './chat-groups-entry.css';

export interface ChatGroupsRailEntryProps {
  /** 测试/外部注入的数据加载器（缺省走 listChatGroups）。 */
  loadGroups?: () => Promise<ChatGroupSummary[]>;
  /** 测试/外部注入的导航回调（缺省：Router 内 navigate，否则整页跳转）。 */
  onNavigate?: (path: string) => void;
}

interface ChatGroupsRailSummary {
  groups: ChatGroupSummary[];
  groupCount: number;
  unreadTotal: number;
}

/** 目标路径：有未读的活跃群优先直达（?groupId=），否则进群列表。 */
export function chatGroupsRailTargetPath(groups: readonly ChatGroupSummary[]): string {
  const unread = groups.find((g) => g.status !== 'archived' && (g.unreadCount ?? 0) > 0);
  return unread ? `/chat-groups?groupId=${encodeURIComponent(unread.id)}` : '/chat-groups';
}

/** 汇总活跃群数量与未读合计；无活跃群返回 null（入口隐藏）。 */
export function summarizeChatGroups(groups: readonly ChatGroupSummary[]): ChatGroupsRailSummary | null {
  const active = groups.filter((g) => g.status !== 'archived');
  if (active.length === 0) return null;
  const unreadTotal = active.reduce((sum, g) => sum + Math.max(0, Math.trunc(g.unreadCount ?? 0)), 0);
  return { groups: active, groupCount: active.length, unreadTotal };
}

type NavigateFn = (path: string) => void;

function ChatGroupsRailEntryBody({
  loadGroups,
  onNavigate,
  navigate,
}: ChatGroupsRailEntryProps & { navigate?: NavigateFn }) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<ChatGroupsRailSummary | null>(null);

  useEffect(() => {
    let alive = true;
    const loader =
      loadGroups ?? (() => listChatGroups().then((res) => res.items));
    Promise.resolve()
      .then(() => loader())
      .then((groups) => {
        if (!alive) return;
        setSummary(summarizeChatGroups(Array.isArray(groups) ? groups : []));
      })
      .catch(() => {
        if (alive) setSummary(null);
      });
    return () => {
      alive = false;
    };
  }, [loadGroups]);

  if (!summary) return null;

  const { groups, groupCount, unreadTotal } = summary;
  const targetPath = chatGroupsRailTargetPath(groups);
  const title = t('chatGroups.rail.title');
  const unreadAria = t('chatGroups.rail.unreadAria', { count: unreadTotal });
  const ariaLabel = unreadTotal > 0 ? unreadAria : title;

  const handleClick = () => {
    if (onNavigate) {
      onNavigate(targetPath);
      return;
    }
    if (navigate) {
      navigate(targetPath);
      return;
    }
    if (typeof window !== 'undefined') window.location.assign(targetPath);
  };

  return (
    <div
      className="cxwb-session-group cxwb-chat-groups-group"
      data-testid="workbench-rail-chat-groups-section"
    >
      <button
        type="button"
        className="cxwb-chat-groups-entry"
        data-testid="workbench-rail-chat-groups"
        aria-label={ariaLabel}
        onClick={handleClick}
      >
        <span className="cxwb-chat-groups-entry-title">{title}</span>
        <span className="cxwb-rail-count" data-testid="workbench-rail-chat-groups-count">
          {groupCount}
        </span>
        {unreadTotal > 0 ? (
          <span
            className="cxwb-chat-groups-unread"
            data-testid="workbench-rail-chat-groups-unread"
          >
            {unreadTotal}
          </span>
        ) : null}
      </button>
    </div>
  );
}

function ChatGroupsRailEntryWithRouter(props: ChatGroupsRailEntryProps) {
  const navigate = useNavigate();
  return <ChatGroupsRailEntryBody {...props} navigate={navigate} />;
}

/** 工作台会话栏里的群聊入口（Router 上下文内用 navigate，外可注入 onNavigate/loadGroups）。 */
export function ChatGroupsRailEntry(props: ChatGroupsRailEntryProps) {
  const inRouter = useInRouterContext();
  const hasInjectedLoader = Boolean(props.loadGroups || props.onNavigate);
  // 不在 Router 且未注入测试替身时：不发起网络请求（无关测试的渲染环境无路由上下文）。
  if (!inRouter && !hasInjectedLoader) return null;
  if (inRouter) return <ChatGroupsRailEntryWithRouter {...props} />;
  return <ChatGroupsRailEntryBody {...props} />;
}

export default ChatGroupsRailEntry;
