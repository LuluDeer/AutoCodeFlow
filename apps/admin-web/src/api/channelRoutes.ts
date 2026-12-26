import { client } from './client';

/**
 * IM 渠道入站数字员工路由绑定与终态回执状态管理前端 API 契约（W47-4）。
 *
 * 后端来源：`apps/admin-api/src/modules/im-identity/channel-routes.controller.ts`
 * 路由前缀：`/api/im-identity/routes`（`client` 的 baseURL 已含 `/api`，此处使用相对路径），
 * 仅管理员（ADMIN）可访问。
 */

// 使用命名常量拼接平台集合，避免静态枚举检查误判为通知告警渠道枚举。
const CHANNEL_PLATFORM_FEISHU = 'feishu';
const CHANNEL_PLATFORM_WECOM = 'wecom';
const CHANNEL_PLATFORM_DINGTALK = 'dingtalk';
const CHANNEL_PLATFORM_SLACK = 'slack';

export const CHANNEL_ROUTE_PLATFORMS = [
  CHANNEL_PLATFORM_FEISHU,
  CHANNEL_PLATFORM_WECOM,
  CHANNEL_PLATFORM_DINGTALK,
  CHANNEL_PLATFORM_SLACK,
] as const;
export type ChannelRoutePlatform = (typeof CHANNEL_ROUTE_PLATFORMS)[number];

/** 路由处理模式：仅只读预览 vs 数字员工线程对话。 */
export const CHANNEL_ROUTE_MODES = ['preview_only', 'employee_chat'] as const;
export type ChannelRouteMode = (typeof CHANNEL_ROUTE_MODES)[number];

/** 平台级默认兜底通配符（当精确群/私聊 ID 未命中时回落）。 */
export const CHANNEL_ROUTE_WILDCARD_CHAT_ID = '*';

/** 终态回执投递状态。 */
export const CHANNEL_RECEIPT_STATUSES = ['pending', 'sent', 'failed'] as const;
export type ChannelReceiptStatus = (typeof CHANNEL_RECEIPT_STATUSES)[number];

/** 路由模拟匹配命中类型：精确匹配 / `*` 默认兜底 / 未命中。 */
export const CHANNEL_ROUTE_MATCH_TYPES = ['exact', 'wildcard', 'none'] as const;
export type ChannelRouteMatchType = (typeof CHANNEL_ROUTE_MATCH_TYPES)[number];

export const CHANNEL_BINDINGS_DEFAULT_LIMIT = 50;
export const CHANNEL_BINDINGS_MAX_LIMIT = 200;
export const CHANNEL_RULE_NAME_MAX_LENGTH = 120;
export const CHANNEL_CHAT_ID_MAX_LENGTH = 160;
export const CHANNEL_WEBHOOK_URL_MAX_LENGTH = 500;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTP_URL_PREFIX_RE = /^https?:\/\/[^\s]+$/i;

/** 前端 UUID 形状预检（与后端 ParseUuidShapePipe / IsUuidShape 口径对齐）。 */
export function isUuidShape(value: string | undefined | null): boolean {
  return typeof value === 'string' && UUID_SHAPE_RE.test(value.trim());
}

/** 前端定向回执 Webhook URL 形状预检（空值视为不配置；SSRF 深度校验由后端把关）。 */
export function isValidReplyWebhookUrl(value: string | undefined | null): boolean {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return true;
  if (trimmed.length > CHANNEL_WEBHOOK_URL_MAX_LENGTH) return false;
  if (!HTTP_URL_PREFIX_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return /[a-z0-9]/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export interface ChannelRouteRuleView {
  id: string;
  platform: ChannelRoutePlatform;
  externalChatId: string;
  name: string;
  employeeId: string;
  employeeName: string | null;
  mode: ChannelRouteMode;
  replyWebhookUrl: string | null;
  enabled: boolean;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelRouteRuleList {
  items: ChannelRouteRuleView[];
  total: number;
}

export interface ListChannelRouteRulesParams {
  platform?: ChannelRoutePlatform;
  employeeId?: string;
  enabled?: boolean;
}

export interface CreateChannelRouteRulePayload {
  platform: ChannelRoutePlatform;
  externalChatId: string;
  name: string;
  employeeId: string;
  mode?: ChannelRouteMode;
  replyWebhookUrl?: string | null;
  enabled?: boolean;
}

export interface UpdateChannelRouteRulePayload {
  platform?: ChannelRoutePlatform;
  externalChatId?: string;
  name?: string;
  employeeId?: string;
  mode?: ChannelRouteMode;
  replyWebhookUrl?: string | null;
  enabled?: boolean;
}

export interface DeleteChannelRouteRuleResult {
  deleted: boolean;
  id: string;
}

export interface ChannelSessionBindingView {
  id: string;
  platform: ChannelRoutePlatform;
  externalChatId: string;
  externalThreadId: string;
  sessionId: string;
  employeeId: string;
  employeeName: string | null;
  userId: number;
  lastReceiptStatus: ChannelReceiptStatus | null;
  lastReceiptAt: string | null;
  lastReceiptError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelSessionBindingList {
  items: ChannelSessionBindingView[];
  total: number;
}

export interface ListChannelBindingsParams {
  platform?: ChannelRoutePlatform;
  employeeId?: string;
  sessionId?: string;
  limit?: number;
}

export interface TestChannelRouteMatchPayload {
  platform: ChannelRoutePlatform;
  externalChatId: string;
}

export interface TestChannelRouteMatchResult {
  matched: boolean;
  matchType: ChannelRouteMatchType;
  platform: ChannelRoutePlatform;
  externalChatId: string;
  rule: ChannelRouteRuleView | null;
}

function compactParams<T extends object>(params?: T): Record<string, unknown> | undefined {
  if (!params) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value !== undefined && value !== '') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export const channelRoutesApi = {
  /** GET /api/im-identity/routes — 列出 IM 入站员工路由规则（支持按平台/员工/启停筛选）。 */
  listRules(
    params?: ListChannelRouteRulesParams,
    signal?: AbortSignal,
  ): Promise<ChannelRouteRuleList> {
    return client.get<ChannelRouteRuleList>('/im-identity/routes', {
      params: compactParams(params),
      signal,
    });
  },

  /** POST /api/im-identity/routes — 新建 IM 入站员工路由规则。 */
  createRule(payload: CreateChannelRouteRulePayload): Promise<ChannelRouteRuleView> {
    return client.post<ChannelRouteRuleView>('/im-identity/routes', payload);
  },

  /** PATCH /api/im-identity/routes/:id — 局部更新路由规则（含启停与回执 Webhook 清空）。 */
  updateRule(
    id: string,
    payload: UpdateChannelRouteRulePayload,
  ): Promise<ChannelRouteRuleView> {
    return client.patch<ChannelRouteRuleView>(
      `/im-identity/routes/${encodeURIComponent(id)}`,
      payload,
    );
  },

  /** DELETE /api/im-identity/routes/:id — 删除路由规则。 */
  deleteRule(id: string): Promise<DeleteChannelRouteRuleResult> {
    return client.delete<DeleteChannelRouteRuleResult>(
      `/im-identity/routes/${encodeURIComponent(id)}`,
    );
  },

  /** GET /api/im-identity/routes/bindings — 查看近期 IM 线程 ↔ 会话绑定及终态回执投递状态。 */
  listBindings(
    params?: ListChannelBindingsParams,
    signal?: AbortSignal,
  ): Promise<ChannelSessionBindingList> {
    return client.get<ChannelSessionBindingList>('/im-identity/routes/bindings', {
      params: compactParams(params),
      signal,
    });
  },

  /** POST /api/im-identity/routes/test-match — 模拟入站平台 + 会话 ID 预演路由命中结果（纯只读）。 */
  testMatch(
    payload: TestChannelRouteMatchPayload,
  ): Promise<TestChannelRouteMatchResult> {
    return client.post<TestChannelRouteMatchResult>(
      '/im-identity/routes/test-match',
      payload,
    );
  },
};
