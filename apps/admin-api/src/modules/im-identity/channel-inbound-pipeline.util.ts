// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 968 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { stripInvisibleSmugglingChars } from "../../common/utils/untrusted-content.util";
import type { ChannelRouteMode } from "./entities/channel-route-rule.entity";

/**
 * IM 入站纯中间件管道工具（零 HTTP / 零 DB / 零外部 I/O）。
 *
 * 负责六段确定性防护与治理判定：
 *  1. 机器人自身回环丢弃（`dropped_bot_echo`）——防止自发回执触发无限对话循环；
 *  2. `@all` / `@所有人` / `<!channel>` 广播静默过滤（`dropped_at_all`）；
 *  3. 群聊唤醒闸门（`@mention` / `wakePrefixes`，未命中则 `dropped_wake_gate`）；
 *  4. 通道级信任分级与锁定（`dm_verified` / `group_verified` / `unverified_external` +
 *     平台/群聊黑名单与白名单 + 群聊降级 `preview_only`）；
 *  5. 有界滑动窗口限流（按 `(platform, chatId)` 与 `(platform, senderId)` 双维度限流，
 *     桶上限 5,000，过期优先 + LRU 确定性淘汰，阻断群聊/告警风暴烧干 LLM 配额）；
 *  6. 不可信外部载荷围栏（`fenceChannelPayload`：复用隐形字符剥离，剔除 Bidi 覆写与
 *     C0 控制字符同时保留 `\t`/`\n`，转义闭合标签并封装于 `<untrusted-source source="im">`）。
 */

/** 内存滑动窗口最大桶数上限（硬上限，防止海量伪造 chatId/senderId 造成内存膨胀）。 */
export const CHANNEL_RATE_LIMIT_MAX_BUCKETS = 5_000;
/** 滑动窗口默认时长（毫秒）：60 秒。 */
export const CHANNEL_RATE_LIMIT_DEFAULT_WINDOW_MS = 60_000;
/** 单群/会话每窗口默认最大入站条数。 */
export const CHANNEL_RATE_LIMIT_DEFAULT_CHAT_MAX = 30;
/** 单发送方每窗口默认最大入站条数。 */
export const CHANNEL_RATE_LIMIT_DEFAULT_SENDER_MAX = 12;

/** C0 控制字符（排除 \t 0x09 与 \n 0x0A）及 DEL 0x7F。 */

const C0_CONTROL_EXCEPT_TAB_LF_RE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

/** 外部围栏闭合/嵌套标签（忽略大小写与标签内空白填充）。 */
const UNTRUSTED_SOURCE_TAG_RE = /<\s*(\/?)\s*untrusted-source\b/gi;
const UNTRUSTED_EXTERNAL_SOURCE_TAG_RE =
  /<\s*(\/?)\s*untrusted_external_source\b/gi;

/** 广播提及模式（群聊内任意位置或任意消息开头触发）。 */
const AT_ALL_TOKEN_BODY =
  "(?:@all(?=$|\\s|[,，。!！?？:：;；])|@所有人|@全体成员|@_all(?=$|\\s|[,，。!！?？:：;；])|<!(?:channel|here|everyone)(?:\\|[^>]*)?>|<at\\s+[^>]*user_id=[\"']all[\"'][^>]*>)";
const LEADING_AT_ALL_RE = new RegExp(`^\\s*${AT_ALL_TOKEN_BODY}`, "i");
const ANY_AT_ALL_RE = new RegExp(`(?:^|\\s)${AT_ALL_TOKEN_BODY}`, "i");

/** 通道级信任分级：私聊已验签 > 群聊已验签 > 未验签外部访客。 */
export type ChannelTrustTier =
  "dm_verified" | "group_verified" | "unverified_external";

/** 按信任分级收窄后的工具权限档位（零 DB 迁移透传给下游执行面）。 */
export type ChannelAllowedToolProfile =
  "workspace_standard" | "read_only" | "none";

/** 管道最终动作枚举。 */
export type ChannelInboundPipelineAction =
  | "allow"
  | "dropped_bot_echo"
  | "dropped_at_all"
  | "dropped_wake_gate"
  | "rate_limited"
  | "blocked_channel_lockdown";

/** 静默丢弃类动作（Webhook 应回 200 ACK 避免平台重试风暴，且零 DB / 零 LLM 成本）。 */
export type ChannelInboundDropReason =
  "dropped_bot_echo" | "dropped_at_all" | "dropped_wake_gate";

/** 通道级信任分级与锁定策略（可经 ConfigService 环境变量或单次 dry-run 入参配置）。 */
export interface ChannelTrustLockdownPolicy {
  /** 群聊强制降级锁定为只读 `preview_only`（阻断群聊直接派发员工对话）。 */
  lockdownGroupToPreviewOnly?: boolean;
  /** 禁止入站的平台黑名单（小写平台名，如 `["slack"]`）。 */
  blockedPlatforms?: readonly string[];
  /** 禁止入站的群/会话黑名单（支持 `<chatId>` 或 `<platform>:<chatId>`）。 */
  blockedChatIds?: readonly string[];
  /** 若非空，则仅放行白名单内的群/会话（支持 `<chatId>` 或 `<platform>:<chatId>`）。 */
  allowedChatIds?: readonly string[];
  /** 按信任层级覆写最高允许的路由模式。 */
  maxModeByTier?: Partial<
    Record<ChannelTrustTier, ChannelRouteMode | "blocked">
  >;
}

/** 信任分级锁定判定结果（随派发上下文透传给路由与员工对话端口）。 */
export interface ChannelTrustLockdownEnvelope {
  trustTier: ChannelTrustTier;
  maxRouteMode: ChannelRouteMode | "blocked";
  effectiveRouteMode: ChannelRouteMode | "blocked";
  downgraded: boolean;
  downgradeReason?: string;
  allowedToolProfile: ChannelAllowedToolProfile;
  allowEmployeeDispatch: boolean;
  allowDestructiveTools: boolean;
  requireApprovalForMutations: boolean;
  fencedContextRequired: boolean;
}

/** 滑动窗口限流参数。 */
export interface ChannelRateLimitConfig {
  /** 是否开启滑动窗口限流（默认 true）。 */
  enabled?: boolean;
  /** 窗口时长（毫秒，默认 60,000）。 */
  windowMs?: number;
  /** 单 `(platform, chatId)` 窗口内最大放行条数（默认 30）。 */
  maxPerChat?: number;
  /** 单 `(platform, senderId)` 窗口内最大放行条数（默认 12）。 */
  maxPerSender?: number;
}

/** 滑动窗口限流判定结果。 */
export interface ChannelRateLimitDecision {
  allowed: boolean;
  limitedBy?: "chat" | "sender";
  retryAfterMs: number;
  windowMs: number;
  chatCount: number;
  chatLimit: number;
  senderCount: number;
  senderLimit: number;
  bucketCount: number;
}

/** 不可信载荷清理与围栏统计。 */
export interface ChannelPayloadFenceResult {
  /** 剥离 Bidi/隐形字符与 C0 控制字符后的洁净文本（尚未包裹围栏标签）。 */
  sanitized: string;
  /** 已转义嵌套/闭合标签并包裹于 `<untrusted-source source="...">...</untrusted-source>` 的结果。 */
  fenced: string;
  strippedInvisibleCount: number;
  strippedControlCount: number;
  escapedTagCount: number;
}

/** 管道策略全集。 */
export interface ChannelInboundPipelinePolicy {
  /** 是否丢弃机器人自身回环消息（默认 true）。 */
  dropBotSelfEcho?: boolean;
  /** 额外标记为机器人自身的 senderId 清单。 */
  botSenderIds?: readonly string[];
  /** 是否忽略 `@all` / `@所有人` / `<!channel>` 广播消息（默认 true）。 */
  ignoreAtAll?: boolean;
  /** 群聊中是否必须 `@bot` 或命中 `wakePrefixes` 才唤醒（默认 false 保持既有显式路由兼容）。 */
  requireMentionInGroup?: boolean;
  /** 群聊唤醒前缀清单（如 `["@bot", "/ask", "!ops"]`，大小写不敏感）。 */
  wakePrefixes?: readonly string[];
  /** 群聊 `@bot` 提及别名清单（如 `["@小美", "<@U_BOT>"]`）。 */
  botMentionAliases?: readonly string[];
  /** 命中 `wakePrefixes` 时是否剥离命中的前缀（默认 true）。 */
  stripWakePrefix?: boolean;
  /** 滑动窗口限流策略。 */
  rateLimit?: ChannelRateLimitConfig;
  /** 通道级信任分级与锁定策略。 */
  trustLockdown?: ChannelTrustLockdownPolicy;
  /** 围栏 `source` 属性标签（默认 `"im"`）。 */
  fenceSource?: string;
}

/** 管道待评估入站消息。 */
export interface ChannelInboundPipelineInput {
  platform: string;
  senderId: string;
  text: string;
  chatId?: string;
  threadId?: string;
  messageId?: string;
  isBotSelf?: boolean;
  isGroupChat?: boolean;
  mentionedBot?: boolean;
  mentionedAll?: boolean;
  /** 发送方是否已完成验签绑定（dry-run 可模拟 false 以验证 unverified_external 锁定）。 */
  identityVerified?: boolean;
  /** 期望的路由模式（未传时按 `employee_chat` 评估上限）。 */
  requestedMode?: ChannelRouteMode;
}

/** 单阶段执行轨迹（便于 dry-run 逐段诊断）。 */
export interface ChannelPipelineStageTrace {
  stage:
    | "bot_echo"
    | "at_all_gate"
    | "wake_gate"
    | "trust_lockdown"
    | "rate_limit"
    | "fence";
  outcome: "pass" | "drop" | "block" | "rate_limit" | "downgrade" | "skip";
  detail: string;
}

/** 管道评估结果。 */
export interface ChannelInboundPipelineResult {
  allowed: boolean;
  action: ChannelInboundPipelineAction;
  reason?: string;
  isGroupChat: boolean;
  wokeBy?: "dm" | "mention" | "prefix" | "open_group";
  matchedWakePrefix?: string;
  /** 命中并剥离唤醒前缀后的业务意图正文（未剥离时与原正文一致）。 */
  cleanedMessage: string;
  /** 经 `<untrusted-source source="im">...</untrusted-source>` 隔离后的安全载荷；拦截/丢弃时为 null。 */
  fencedMessage: string | null;
  fencing: {
    strippedInvisibleCount: number;
    strippedControlCount: number;
    escapedTagCount: number;
  };
  trustTier: ChannelTrustTier;
  trustLockdown: ChannelTrustLockdownEnvelope;
  rateLimit?: ChannelRateLimitDecision;
  stages: ChannelPipelineStageTrace[];
}

/** 评估可选项（`consumeRateLimit: false` 供 dry-run 实现零副作用观测）。 */
export interface EvaluateChannelPipelineOptions {
  consumeRateLimit?: boolean;
  nowMs?: number;
}

function escapeXmlAttribute(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.floor(parsed);
    }
  }
  return fallback;
}

function normalizeStringList(items?: readonly string[]): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function parseCsvList(raw: string | undefined): string[] | undefined {
  if (typeof raw !== "string") return undefined;
  const list = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function parseOptionalBoolean(raw: string | undefined): boolean | undefined {
  if (typeof raw !== "string") return undefined;
  const lowered = raw.trim().toLowerCase();
  if (lowered === "true" || lowered === "1" || lowered === "yes") return true;
  if (lowered === "false" || lowered === "0" || lowered === "no") return false;
  return undefined;
}

function matchesChatScope(
  list: readonly string[],
  platform: string,
  chatId: string | undefined,
): boolean {
  if (!chatId) return false;
  const normalizedChat = chatId.trim();
  if (!normalizedChat) return false;
  const scopedKey = `${platform.toLowerCase()}:${normalizedChat}`;
  return list.some((entry) => {
    const trimmed = entry.trim();
    return (
      trimmed === normalizedChat ||
      trimmed.toLowerCase() === scopedKey.toLowerCase()
    );
  });
}

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function detectAtAllBroadcast(
  rawText: string,
  isGroupChat: boolean,
  mentionedAll?: boolean,
): boolean {
  if (mentionedAll === true) return true;
  const visible = stripInvisibleSmugglingChars(rawText);
  if (LEADING_AT_ALL_RE.test(visible)) return true;
  if (isGroupChat && ANY_AT_ALL_RE.test(visible)) return true;
  return false;
}

function matchWakePrefix(
  rawText: string,
  prefixes: readonly string[],
  stripPrefix: boolean,
): { matched: boolean; prefix?: string; cleaned: string } {
  if (prefixes.length === 0) {
    return { matched: false, cleaned: rawText };
  }
  // 去掉前导空白与隐形字符做前缀匹配，防止 `\u200B/ask` 绕过或误判。
  const trimmedLeading = rawText.replace(/^[\s\u200B-\u200F\uFEFF]+/, "");
  const lowered = trimmedLeading.toLowerCase();
  for (const prefix of prefixes) {
    const needle = prefix.trim();
    if (!needle) continue;
    const loweredNeedle = needle.toLowerCase();
    if (!lowered.startsWith(loweredNeedle)) continue;

    // 对于纯字母/数字结尾的前缀，要求后接空白/标点或结束，避免 `/ask` 误匹配 `/asking`。
    const tail = trimmedLeading.slice(needle.length);
    const endsWithWord = /[A-Za-z0-9_]$/.test(needle);
    if (
      endsWithWord &&
      tail.length > 0 &&
      !/^[\s,:：;；，。!?！？]/.test(tail)
    ) {
      continue;
    }

    if (!stripPrefix) {
      return { matched: true, prefix: needle, cleaned: rawText };
    }
    const stripped = tail.replace(/^[\s,:：]+/, "").trim();
    return {
      matched: true,
      prefix: needle,
      cleaned: stripped.length > 0 ? stripped : trimmedLeading,
    };
  }
  return { matched: false, cleaned: rawText };
}

function matchBotMentionAlias(
  rawText: string,
  aliases: readonly string[],
): boolean {
  if (aliases.length === 0) return false;
  const visible = stripInvisibleSmugglingChars(rawText);
  for (const alias of aliases) {
    const needle = alias.trim();
    if (!needle) continue;
    const re = new RegExp(escapeRegExpLiteral(needle), "i");
    if (re.test(visible)) return true;
  }
  return false;
}

/**
 * 清理外部 IM 原文并封装为 `<untrusted-source source="im">...</untrusted-source>` 围栏。
 *
 * 防护顺序不可颠倒：
 *  1. 先经 `stripInvisibleSmugglingChars` 剥离 Bidi 覆写（`\u202A-\u202E`, `\u2066-\u2069`）、
 *     零宽/Plane-14 隐形字符与 Zalgo 堆叠；
 *  2. 再统一 `\r\n` -> `\n` 并剔除 C0 控制字符及 DEL（完整保留 `\t` 与 `\n`）；
 *  3. 最后将 `<untrusted-source` / `</untrusted-source`（及 `untrusted_external_source`）
 *     的 `<` 转义为 `&lt;`，阻断隐形字符走私 + 嵌套拼接闭合围栏逃逸。
 */
export function sanitizeAndFenceChannelPayload(
  rawText: string,
  source = "im",
): ChannelPayloadFenceResult {
  const input = typeof rawText === "string" ? rawText : "";
  const normalizedLineEndings = input.replace(/\r\n/g, "\n");

  const afterInvisible = stripInvisibleSmugglingChars(normalizedLineEndings);
  const strippedInvisibleCount = Math.max(
    0,
    normalizedLineEndings.length - afterInvisible.length,
  );

  let strippedControlCount = 0;
  const sanitized = afterInvisible.replace(C0_CONTROL_EXCEPT_TAB_LF_RE, () => {
    strippedControlCount += 1;
    return "";
  });

  let escapedTagCount = 0;
  const neutralized = sanitized
    .replace(UNTRUSTED_SOURCE_TAG_RE, (_match, slash: string) => {
      escapedTagCount += 1;
      return `&lt;${slash}untrusted-source`;
    })
    .replace(UNTRUSTED_EXTERNAL_SOURCE_TAG_RE, (_match, slash: string) => {
      escapedTagCount += 1;
      return `&lt;${slash}untrusted_external_source`;
    });

  const cleanSource = stripInvisibleSmugglingChars(source)
    .replace(C0_CONTROL_EXCEPT_TAB_LF_RE, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  const safeSource = escapeXmlAttribute(cleanSource || "im");

  return {
    sanitized,
    fenced: `<untrusted-source source="${safeSource}">${neutralized}</untrusted-source>`,
    strippedInvisibleCount,
    strippedControlCount,
    escapedTagCount,
  };
}

/**
 * 便捷函数：直接返回 `<untrusted-source source="im">...</untrusted-source>` 围栏字符串。
 */
export function fenceChannelPayload(rawText: string, source = "im"): string {
  return sanitizeAndFenceChannelPayload(rawText, source).fenced;
}

/** 根据群聊/私聊形态与发送方验签态推导通道信任层级。 */
export function resolveChannelTrustTier(input: {
  isGroupChat?: boolean;
  identityVerified?: boolean;
}): ChannelTrustTier {
  if (input.identityVerified === false) {
    return "unverified_external";
  }
  return input.isGroupChat === true ? "group_verified" : "dm_verified";
}

/**
 * 评估通道级信任分级与锁定策略：
 *  - 先判平台黑名单 / 群聊黑名单 / 群聊白名单；
 *  - 再按 `dm_verified` / `group_verified` / `unverified_external` 计算最高路由模式、
 *    是否强制降级为 `preview_only`、以及工具权限档位与写操作审批护栏。
 */
export function evaluateChannelTrustLockdown(input: {
  platform: string;
  chatId?: string;
  trustTier: ChannelTrustTier;
  requestedMode?: ChannelRouteMode;
  policy?: ChannelTrustLockdownPolicy;
}): ChannelTrustLockdownEnvelope {
  const platform = (input.platform || "").trim().toLowerCase();
  const policy = input.policy;
  const requestedMode: ChannelRouteMode =
    input.requestedMode ?? "employee_chat";

  const blockedPlatforms = normalizeStringList(policy?.blockedPlatforms).map(
    (p) => p.toLowerCase(),
  );
  if (platform && blockedPlatforms.includes(platform)) {
    return {
      trustTier: input.trustTier,
      maxRouteMode: "blocked",
      effectiveRouteMode: "blocked",
      downgraded: true,
      downgradeReason: "platform_locked_down",
      allowedToolProfile: "none",
      allowEmployeeDispatch: false,
      allowDestructiveTools: false,
      requireApprovalForMutations: true,
      fencedContextRequired: true,
    };
  }

  const blockedChats = normalizeStringList(policy?.blockedChatIds);
  if (
    blockedChats.length > 0 &&
    matchesChatScope(blockedChats, platform, input.chatId)
  ) {
    return {
      trustTier: input.trustTier,
      maxRouteMode: "blocked",
      effectiveRouteMode: "blocked",
      downgraded: true,
      downgradeReason: "chat_locked_down",
      allowedToolProfile: "none",
      allowEmployeeDispatch: false,
      allowDestructiveTools: false,
      requireApprovalForMutations: true,
      fencedContextRequired: true,
    };
  }

  const allowedChats = normalizeStringList(policy?.allowedChatIds);
  if (
    allowedChats.length > 0 &&
    !matchesChatScope(allowedChats, platform, input.chatId)
  ) {
    return {
      trustTier: input.trustTier,
      maxRouteMode: "blocked",
      effectiveRouteMode: "blocked",
      downgraded: true,
      downgradeReason: "chat_not_in_allowlist",
      allowedToolProfile: "none",
      allowEmployeeDispatch: false,
      allowDestructiveTools: false,
      requireApprovalForMutations: true,
      fencedContextRequired: true,
    };
  }

  if (input.trustTier === "unverified_external") {
    return {
      trustTier: "unverified_external",
      maxRouteMode: "blocked",
      effectiveRouteMode: "blocked",
      downgraded: true,
      downgradeReason: "unverified_external_sender",
      allowedToolProfile: "none",
      allowEmployeeDispatch: false,
      allowDestructiveTools: false,
      requireApprovalForMutations: true,
      fencedContextRequired: true,
    };
  }

  const defaultMaxMode: ChannelRouteMode | "blocked" =
    input.trustTier === "group_verified" && policy?.lockdownGroupToPreviewOnly
      ? "preview_only"
      : "employee_chat";
  const maxRouteMode: ChannelRouteMode | "blocked" =
    policy?.maxModeByTier?.[input.trustTier] ?? defaultMaxMode;

  if (maxRouteMode === "blocked") {
    return {
      trustTier: input.trustTier,
      maxRouteMode: "blocked",
      effectiveRouteMode: "blocked",
      downgraded: true,
      downgradeReason: "trust_tier_blocked",
      allowedToolProfile: "none",
      allowEmployeeDispatch: false,
      allowDestructiveTools: false,
      requireApprovalForMutations: true,
      fencedContextRequired: true,
    };
  }

  const downgraded =
    maxRouteMode === "preview_only" && requestedMode === "employee_chat";
  const effectiveRouteMode: ChannelRouteMode = downgraded
    ? "preview_only"
    : requestedMode;

  return {
    trustTier: input.trustTier,
    maxRouteMode,
    effectiveRouteMode,
    downgraded,
    ...(downgraded
      ? {
          downgradeReason:
            input.trustTier === "group_verified"
              ? "group_trust_tier_preview_only"
              : "dm_trust_tier_preview_only",
        }
      : {}),
    allowedToolProfile:
      input.trustTier === "group_verified" ? "read_only" : "workspace_standard",
    allowEmployeeDispatch: effectiveRouteMode === "employee_chat",
    allowDestructiveTools: false,
    requireApprovalForMutations: true,
    fencedContextRequired: true,
  };
}

/**
 * 有界滑动窗口内存限流器（按 `(platform, chatId)` 与 `(platform, senderId)` 双维度限流）。
 *
 * 安全与确定性属性：
 *  - 硬上限 `maxBuckets`（默认 5,000），满桶时先清理已过期桶，再按 Map 活跃序（LRU）确定性淘汰最久未活跃桶；
 *  - 双维度原子准入：任一维度超限时两桶均不递增计数；
 *  - 支持 `consume: false` 只读探测，供 `POST /im-identity/pipeline/dry-run` 零副作用诊断。
 */
export class ChannelInboundRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  readonly maxBuckets: number;

  constructor(maxBuckets = CHANNEL_RATE_LIMIT_MAX_BUCKETS) {
    this.maxBuckets = normalizePositiveInt(
      maxBuckets,
      CHANNEL_RATE_LIMIT_MAX_BUCKETS,
    );
  }

  size(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }

  private readActiveTimestamps(key: string, cutoff: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing || existing.length === 0) return [];
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid] <= cutoff) {
      firstValid += 1;
    }
    return firstValid === 0 ? existing.slice() : existing.slice(firstValid);
  }

  private evictIfNeeded(cutoff: number, slotsNeeded: number): void {
    if (this.buckets.size + slotsNeeded <= this.maxBuckets) return;

    // 1. 优先回收窗口内已完全过期的空桶，避免误伤当前活跃会话。
    for (const [key, timestamps] of this.buckets) {
      if (
        timestamps.length === 0 ||
        timestamps[timestamps.length - 1] <= cutoff
      ) {
        this.buckets.delete(key);
      }
      if (this.buckets.size + slotsNeeded <= this.maxBuckets) return;
    }

    // 2. 仍触达上限时，按 Map 头部（最久未活跃 / LRU）确定性逐出。
    while (
      this.buckets.size + slotsNeeded > this.maxBuckets &&
      this.buckets.size > 0
    ) {
      const oldestKey = this.buckets.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  private touchBucket(key: string, timestamps: number[]): void {
    if (this.buckets.has(key)) {
      this.buckets.delete(key);
    }
    this.buckets.set(key, timestamps);
  }

  check(
    input: { platform: string; chatId?: string; senderId: string },
    config?: ChannelRateLimitConfig,
    options?: { consume?: boolean; nowMs?: number },
  ): ChannelRateLimitDecision {
    const windowMs = normalizePositiveInt(
      config?.windowMs,
      CHANNEL_RATE_LIMIT_DEFAULT_WINDOW_MS,
    );
    const chatLimit = normalizePositiveInt(
      config?.maxPerChat,
      CHANNEL_RATE_LIMIT_DEFAULT_CHAT_MAX,
    );
    const senderLimit = normalizePositiveInt(
      config?.maxPerSender,
      CHANNEL_RATE_LIMIT_DEFAULT_SENDER_MAX,
    );
    const nowMs =
      typeof options?.nowMs === "number" && Number.isFinite(options.nowMs)
        ? options.nowMs
        : Date.now();
    const consume = options?.consume !== false;
    const cutoff = nowMs - windowMs;

    const platform = (input.platform || "unknown").trim().toLowerCase();
    const normalizedChatId =
      typeof input.chatId === "string" && input.chatId.trim().length > 0
        ? input.chatId.trim()
        : undefined;
    const normalizedSenderId = (input.senderId || "unknown").trim();

    const chatKey = normalizedChatId
      ? `chat:${platform}:${normalizedChatId}`
      : undefined;
    const senderKey = `sender:${platform}:${normalizedSenderId}`;

    const chatActive = chatKey
      ? this.readActiveTimestamps(chatKey, cutoff)
      : [];
    const senderActive = this.readActiveTimestamps(senderKey, cutoff);

    // 若关闭限流，仍返回当前快照但不拦截、不写入。
    if (config?.enabled === false) {
      return {
        allowed: true,
        retryAfterMs: 0,
        windowMs,
        chatCount: chatActive.length,
        chatLimit,
        senderCount: senderActive.length,
        senderLimit,
        bucketCount: this.buckets.size,
      };
    }

    if (chatKey && chatActive.length >= chatLimit) {
      const oldest = chatActive[0] ?? nowMs;
      return {
        allowed: false,
        limitedBy: "chat",
        retryAfterMs: Math.max(1, oldest + windowMs - nowMs),
        windowMs,
        chatCount: chatActive.length,
        chatLimit,
        senderCount: senderActive.length,
        senderLimit,
        bucketCount: this.buckets.size,
      };
    }

    if (senderActive.length >= senderLimit) {
      const oldest = senderActive[0] ?? nowMs;
      return {
        allowed: false,
        limitedBy: "sender",
        retryAfterMs: Math.max(1, oldest + windowMs - nowMs),
        windowMs,
        chatCount: chatActive.length,
        chatLimit,
        senderCount: senderActive.length,
        senderLimit,
        bucketCount: this.buckets.size,
      };
    }

    if (!consume) {
      return {
        allowed: true,
        retryAfterMs: 0,
        windowMs,
        chatCount: chatActive.length,
        chatLimit,
        senderCount: senderActive.length,
        senderLimit,
        bucketCount: this.buckets.size,
      };
    }

    const newSlots =
      (chatKey && !this.buckets.has(chatKey) ? 1 : 0) +
      (!this.buckets.has(senderKey) ? 1 : 0);
    if (newSlots > 0) {
      this.evictIfNeeded(cutoff, newSlots);
    }

    const nextSender = [...senderActive, nowMs];
    this.touchBucket(senderKey, nextSender);

    let updatedChatCount = chatActive.length;
    if (chatKey) {
      const updatedChatTimestamps = [...chatActive, nowMs];
      // 若 maxBuckets 极小（例如测试传 maxBuckets=1），确保绝不突破硬上限。
      if (!this.buckets.has(chatKey) && this.buckets.size >= this.maxBuckets) {
        this.evictIfNeeded(cutoff, 1);
      }
      this.touchBucket(chatKey, updatedChatTimestamps);
      updatedChatCount = updatedChatTimestamps.length;
    }

    return {
      allowed: true,
      retryAfterMs: 0,
      windowMs,
      chatCount: updatedChatCount,
      chatLimit,
      senderCount: nextSender.length,
      senderLimit,
      bucketCount: this.buckets.size,
    };
  }
}

/**
 * 从配置读取器（如 `ConfigService.get`）解析环境变量驱动的默认管道策略（零 DB 迁移）。
 */
export function parseChannelInboundPipelinePolicyFromConfig(
  get: (key: string) => string | undefined,
): ChannelInboundPipelinePolicy {
  const dropBotSelfEcho = parseOptionalBoolean(
    get("IM_PIPELINE_DROP_BOT_ECHO"),
  );
  const botSenderIds = parseCsvList(get("IM_PIPELINE_BOT_SENDER_IDS"));
  const ignoreAtAll = parseOptionalBoolean(get("IM_PIPELINE_IGNORE_AT_ALL"));
  const requireMentionInGroup = parseOptionalBoolean(
    get("IM_PIPELINE_REQUIRE_MENTION_IN_GROUP"),
  );
  const wakePrefixes = parseCsvList(get("IM_PIPELINE_WAKE_PREFIXES"));
  const botMentionAliases = parseCsvList(
    get("IM_PIPELINE_BOT_MENTION_ALIASES"),
  );

  const rateLimitEnabled = parseOptionalBoolean(
    get("IM_PIPELINE_RATE_LIMIT_ENABLED"),
  );
  const rawWindowMs = get("IM_PIPELINE_RATE_LIMIT_WINDOW_MS");
  const rawChatMax = get("IM_PIPELINE_RATE_LIMIT_CHAT_MAX");
  const rawSenderMax = get("IM_PIPELINE_RATE_LIMIT_SENDER_MAX");

  const lockdownGroupToPreviewOnly = parseOptionalBoolean(
    get("IM_PIPELINE_GROUP_LOCKDOWN_PREVIEW_ONLY"),
  );
  const blockedPlatforms = parseCsvList(get("IM_PIPELINE_BLOCKED_PLATFORMS"));
  const blockedChatIds = parseCsvList(get("IM_PIPELINE_BLOCKED_CHAT_IDS"));
  const allowedChatIds = parseCsvList(get("IM_PIPELINE_ALLOWED_CHAT_IDS"));

  const rateLimit: ChannelRateLimitConfig = {
    ...(rateLimitEnabled !== undefined ? { enabled: rateLimitEnabled } : {}),
    ...(rawWindowMs
      ? {
          windowMs: normalizePositiveInt(
            rawWindowMs,
            CHANNEL_RATE_LIMIT_DEFAULT_WINDOW_MS,
          ),
        }
      : {}),
    ...(rawChatMax
      ? {
          maxPerChat: normalizePositiveInt(
            rawChatMax,
            CHANNEL_RATE_LIMIT_DEFAULT_CHAT_MAX,
          ),
        }
      : {}),
    ...(rawSenderMax
      ? {
          maxPerSender: normalizePositiveInt(
            rawSenderMax,
            CHANNEL_RATE_LIMIT_DEFAULT_SENDER_MAX,
          ),
        }
      : {}),
  };

  const trustLockdown: ChannelTrustLockdownPolicy = {
    ...(lockdownGroupToPreviewOnly !== undefined
      ? { lockdownGroupToPreviewOnly }
      : {}),
    ...(blockedPlatforms ? { blockedPlatforms } : {}),
    ...(blockedChatIds ? { blockedChatIds } : {}),
    ...(allowedChatIds ? { allowedChatIds } : {}),
  };

  return {
    ...(dropBotSelfEcho !== undefined ? { dropBotSelfEcho } : {}),
    ...(botSenderIds ? { botSenderIds } : {}),
    ...(ignoreAtAll !== undefined ? { ignoreAtAll } : {}),
    ...(requireMentionInGroup !== undefined ? { requireMentionInGroup } : {}),
    ...(wakePrefixes ? { wakePrefixes } : {}),
    ...(botMentionAliases ? { botMentionAliases } : {}),
    ...(Object.keys(rateLimit).length > 0 ? { rateLimit } : {}),
    ...(Object.keys(trustLockdown).length > 0 ? { trustLockdown } : {}),
  };
}

/** 合并基础策略与单次覆写策略（浅合并顶层 + 子对象 `rateLimit` / `trustLockdown`）。 */
export function mergeChannelInboundPipelinePolicy(
  base?: ChannelInboundPipelinePolicy,
  override?: ChannelInboundPipelinePolicy,
): ChannelInboundPipelinePolicy {
  if (!base && !override) return {};
  if (!override) return { ...base };
  if (!base) return { ...override };
  return {
    ...base,
    ...override,
    rateLimit:
      base.rateLimit || override.rateLimit
        ? { ...(base.rateLimit ?? {}), ...(override.rateLimit ?? {}) }
        : undefined,
    trustLockdown:
      base.trustLockdown || override.trustLockdown
        ? {
            ...(base.trustLockdown ?? {}),
            ...(override.trustLockdown ?? {}),
            maxModeByTier:
              base.trustLockdown?.maxModeByTier ||
              override.trustLockdown?.maxModeByTier
                ? {
                    ...(base.trustLockdown?.maxModeByTier ?? {}),
                    ...(override.trustLockdown?.maxModeByTier ?? {}),
                  }
                : undefined,
          }
        : undefined,
  };
}

/**
 * 纯函数入站管道评估器：串联 6 段确定性检查，返回每段轨迹与最终裁决。
 *
 * 阶段顺序：
 *  1. `bot_echo`（机器人自身回环直接静默丢弃，不消耗限流配额）；
 *  2. `at_all_gate`（广播 `@all`/`@所有人`/`<!channel>` 静默丢弃，不消耗限流配额）；
 *  3. `wake_gate`（群聊 `@bot` / `wakePrefixes` 唤醒门控，未命中不消耗限流配额）；
 *  4. `trust_lockdown`（通道信任分级 + 平台/群聊锁定 + 群聊降级 `preview_only`）；
 *  5. `rate_limit`（有界滑动窗口按 `(platform, chatId)` 与 `(platform, senderId)` 限流）；
 *  6. `fence`（剥离 Bidi/隐形字符与 C0 控制字符，转义围栏标签并封装 `<untrusted-source source="im">`）。
 */
export function evaluateChannelInboundPipeline(
  input: ChannelInboundPipelineInput,
  policy: ChannelInboundPipelinePolicy = {},
  rateLimiter?: ChannelInboundRateLimiter,
  options?: EvaluateChannelPipelineOptions,
): ChannelInboundPipelineResult {
  const isGroupChat = input.isGroupChat === true;
  const stages: ChannelPipelineStageTrace[] = [];
  const trustTier = resolveChannelTrustTier({
    isGroupChat,
    identityVerified: input.identityVerified ?? true,
  });
  const trustLockdown = evaluateChannelTrustLockdown({
    platform: input.platform,
    chatId: input.chatId,
    trustTier,
    requestedMode: input.requestedMode,
    policy: policy.trustLockdown,
  });
  const emptyFencing = {
    strippedInvisibleCount: 0,
    strippedControlCount: 0,
    escapedTagCount: 0,
  };

  // ── 1. Bot Self-Echo Gate ────────────────────────────────────────────────
  const botSenderIds = normalizeStringList(policy.botSenderIds);
  const isSelfEcho =
    input.isBotSelf === true ||
    (botSenderIds.length > 0 && botSenderIds.includes(input.senderId.trim()));
  if (policy.dropBotSelfEcho !== false && isSelfEcho) {
    stages.push({
      stage: "bot_echo",
      outcome: "drop",
      detail: "检测到机器人自身回环消息，静默丢弃",
    });
    return {
      allowed: false,
      action: "dropped_bot_echo",
      reason: "bot_self_echo",
      isGroupChat,
      cleanedMessage: input.text,
      fencedMessage: null,
      fencing: emptyFencing,
      trustTier,
      trustLockdown,
      stages,
    };
  }
  stages.push({
    stage: "bot_echo",
    outcome: "pass",
    detail: "非机器人自身回环消息",
  });

  // ── 2. @all Broadcast Gate ───────────────────────────────────────────────
  const hasAtAll = detectAtAllBroadcast(
    input.text,
    isGroupChat,
    input.mentionedAll,
  );
  if (policy.ignoreAtAll !== false && hasAtAll) {
    stages.push({
      stage: "at_all_gate",
      outcome: "drop",
      detail: "命中 @all / @所有人 / <!channel> 广播消息，已静默忽略",
    });
    return {
      allowed: false,
      action: "dropped_at_all",
      reason: "at_all_broadcast_ignored",
      isGroupChat,
      cleanedMessage: input.text,
      fencedMessage: null,
      fencing: emptyFencing,
      trustTier,
      trustLockdown,
      stages,
    };
  }
  stages.push({
    stage: "at_all_gate",
    outcome: "pass",
    detail: hasAtAll
      ? "检测到 @all 广播但策略允许放行（ignoreAtAll=false）"
      : "未命中 @all 广播过滤",
  });

  // ── 3. Group Wake Gate (@bot / wakePrefixes) ─────────────────────────────
  const wakePrefixes = normalizeStringList(policy.wakePrefixes);
  const mentionAliases = normalizeStringList(policy.botMentionAliases);
  const wakeGateEnabled =
    isGroupChat &&
    (policy.requireMentionInGroup === true ||
      wakePrefixes.length > 0 ||
      mentionAliases.length > 0);

  let cleanedMessage = input.text;
  let wokeBy: ChannelInboundPipelineResult["wokeBy"] = isGroupChat
    ? "open_group"
    : "dm";
  let matchedWakePrefix: string | undefined;

  if (!isGroupChat) {
    stages.push({
      stage: "wake_gate",
      outcome: "pass",
      detail: "私聊消息默认唤醒",
    });
  } else if (!wakeGateEnabled) {
    stages.push({
      stage: "wake_gate",
      outcome: "pass",
      detail: "群聊未启用强制 @bot/前缀唤醒门控",
    });
  } else {
    const prefixMatch = matchWakePrefix(
      input.text,
      wakePrefixes,
      policy.stripWakePrefix !== false,
    );
    const aliasMentioned = matchBotMentionAlias(input.text, mentionAliases);
    if (prefixMatch.matched) {
      wokeBy = "prefix";
      matchedWakePrefix = prefixMatch.prefix;
      cleanedMessage = prefixMatch.cleaned;
      stages.push({
        stage: "wake_gate",
        outcome: "pass",
        detail: `群聊命中唤醒前缀 "${prefixMatch.prefix}"`,
      });
    } else if (input.mentionedBot === true || aliasMentioned) {
      wokeBy = "mention";
      stages.push({
        stage: "wake_gate",
        outcome: "pass",
        detail:
          input.mentionedBot === true
            ? "群聊命中平台原生 @机器人 标记"
            : "群聊正文命中 @机器人 别名",
      });
    } else {
      stages.push({
        stage: "wake_gate",
        outcome: "drop",
        detail: "群聊消息未 @机器人 且未命中唤醒前缀，静默丢弃",
      });
      return {
        allowed: false,
        action: "dropped_wake_gate",
        reason: "group_wake_gate_not_matched",
        isGroupChat,
        cleanedMessage: input.text,
        fencedMessage: null,
        fencing: emptyFencing,
        trustTier,
        trustLockdown,
        stages,
      };
    }
  }

  // ── 4. Channel-Scoped Trust-Tier Lockdown ────────────────────────────────
  if (trustLockdown.effectiveRouteMode === "blocked") {
    stages.push({
      stage: "trust_lockdown",
      outcome: "block",
      detail: `通道信任锁定拦截（tier=${trustTier}, reason=${trustLockdown.downgradeReason ?? "blocked"}）`,
    });
    return {
      allowed: false,
      action: "blocked_channel_lockdown",
      reason: trustLockdown.downgradeReason ?? "channel_trust_lockdown",
      isGroupChat,
      wokeBy,
      ...(matchedWakePrefix ? { matchedWakePrefix } : {}),
      cleanedMessage,
      fencedMessage: null,
      fencing: emptyFencing,
      trustTier,
      trustLockdown,
      stages,
    };
  }
  if (trustLockdown.downgraded) {
    stages.push({
      stage: "trust_lockdown",
      outcome: "downgrade",
      detail: `通道信任分级锁定降级为只读 preview_only（tier=${trustTier}, reason=${trustLockdown.downgradeReason ?? "downgraded"}）`,
    });
  } else {
    stages.push({
      stage: "trust_lockdown",
      outcome: "pass",
      detail: `信任分级放行（tier=${trustTier}, mode=${trustLockdown.effectiveRouteMode}, profile=${trustLockdown.allowedToolProfile}）`,
    });
  }

  // ── 5. Bounded Sliding-Window Rate Limiter ───────────────────────────────
  let rateLimit: ChannelRateLimitDecision | undefined;
  if (rateLimiter && policy.rateLimit?.enabled !== false) {
    rateLimit = rateLimiter.check(
      {
        platform: input.platform,
        chatId: input.chatId,
        senderId: input.senderId,
      },
      policy.rateLimit,
      {
        consume: options?.consumeRateLimit !== false,
        nowMs: options?.nowMs,
      },
    );
    if (!rateLimit.allowed) {
      stages.push({
        stage: "rate_limit",
        outcome: "rate_limit",
        detail: `触发滑动窗口限流（维度=${rateLimit.limitedBy}, retryAfterMs=${rateLimit.retryAfterMs}）`,
      });
      return {
        allowed: false,
        action: "rate_limited",
        reason: `rate_limited_by_${rateLimit.limitedBy ?? "sender"}`,
        isGroupChat,
        wokeBy,
        ...(matchedWakePrefix ? { matchedWakePrefix } : {}),
        cleanedMessage,
        fencedMessage: null,
        fencing: emptyFencing,
        trustTier,
        trustLockdown,
        rateLimit,
        stages,
      };
    }
    stages.push({
      stage: "rate_limit",
      outcome: "pass",
      detail: `滑动窗口放行（chat=${rateLimit.chatCount}/${rateLimit.chatLimit}, sender=${rateLimit.senderCount}/${rateLimit.senderLimit}, buckets=${rateLimit.bucketCount}）`,
    });
  } else {
    stages.push({
      stage: "rate_limit",
      outcome: "skip",
      detail: rateLimiter ? "限流策略已显式关闭" : "未挂载限流器",
    });
  }

  // ── 6. Untrusted-Source Fencing ──────────────────────────────────────────
  const fenceRes = sanitizeAndFenceChannelPayload(
    cleanedMessage,
    policy.fenceSource ?? "im",
  );
  stages.push({
    stage: "fence",
    outcome: "pass",
    detail: `已封装 <untrusted-source> 围栏（剥离隐形字符=${fenceRes.strippedInvisibleCount}, C0控制符=${fenceRes.strippedControlCount}, 转义围栏标签=${fenceRes.escapedTagCount}）`,
  });

  return {
    allowed: true,
    action: "allow",
    isGroupChat,
    wokeBy,
    ...(matchedWakePrefix ? { matchedWakePrefix } : {}),
    cleanedMessage,
    fencedMessage: fenceRes.fenced,
    fencing: {
      strippedInvisibleCount: fenceRes.strippedInvisibleCount,
      strippedControlCount: fenceRes.strippedControlCount,
      escapedTagCount: fenceRes.escapedTagCount,
    },
    trustTier,
    trustLockdown,
    ...(rateLimit ? { rateLimit } : {}),
    stages,
  };
}
