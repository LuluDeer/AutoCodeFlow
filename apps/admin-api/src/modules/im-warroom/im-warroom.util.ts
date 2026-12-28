// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 925 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { stripInvisibleSmugglingChars } from "../../common/utils/untrusted-content.util";
import {
  DEFAULT_DEBOUNCE_WINDOW_MS,
  DEFAULT_MAX_BATCH_MESSAGES,
  MAX_BATCH_MESSAGES_CAP,
  MAX_DEBOUNCE_WINDOW_MS,
  MIN_DEBOUNCE_WINDOW_MS,
  MIN_MAX_BATCH_MESSAGES,
  type ImWarRoomPlatform,
} from "./entities/im-warroom-channel-binding.entity";

/** 审批卡片风险等级枚举。 */
export const IM_WARROOM_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;

export type ImWarRoomRiskLevel = (typeof IM_WARROOM_RISK_LEVELS)[number];

/** 交互式审批卡片平台渲染格式标识。 */
export type ImWarRoomCardFormat =
  | "slack_block_kit"
  | "lark_interactive_card"
  | "feishu_interactive_card"
  | "dingtalk_action_card"
  | "wecom_template_card"
  | "generic_approval_card";

/** 突发缓冲批次冲刷原因。 */
export type ImWarRoomFlushReason = "debounce_elapsed" | "max_batch_reached";

/** 卡片动作校验失败原因枚举。 */
export type CardActionNonceVerifyFailure =
  "invalid_input" | "expired" | "signature_mismatch";

const C0_CONTROL_EXCEPT_TAB_LF_RE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const SINGLE_LINE_CONTROL_RE = /[\u0000-\u001F\u007F\r\n]+/g;
const UNTRUSTED_SOURCE_TAG_RE = /<\s*(\/?)\s*untrusted-source\b/gi;
const UNTRUSTED_EXTERNAL_SOURCE_TAG_RE =
  /<\s*(\/?)\s*untrusted_external_source\b/gi;

/** 广播提及模式（严禁作为有效机器人直接 @提及 放行，防群聊风暴）。 */
const BROADCAST_MENTION_RE =
  /(?:^|[\s([{"'，。：:])(?:@all|@everyone|@here|@channel|@_all|@所有人|@全体成员)(?=$|[\s.,!?;:)\]}"'，。！？：；/])|<!(?:channel|here|everyone)(?:\|[^>]*)?>|<at\s+[^>]*user_id=["']all["'][^>]*>/gi;

const CARD_NONCE_SIGNING_DOMAIN = "acf-im-warroom-card-v1";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// ─── Text Scrubbing & Fence Neutralization Helpers ───────────────────────────

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 清洗单行元数据文本（去隐形字符、控制字符与换行、脱敏密钥、按长度截断）。 */
export function scrubSingleLineValue(
  raw: string | null | undefined,
  maxLength: number,
): string {
  if (typeof raw !== "string") return "";
  const stripped = stripInvisibleSmugglingChars(raw)
    .replace(SINGLE_LINE_CONTROL_RE, " ")
    .trim();
  if (!stripped) return "";
  const scrubbed = sanitizeSecrets(stripped, { maxLength });
  return scrubbed.trim();
}

/** 清洗多行消息正文（先去隐形字符/控制字符，再脱敏，再中和不可信围栏闭合标签）。 */
export function scrubAndNeutralizeImText(
  raw: string,
  maxLength = 8000,
): {
  scrubbedText: string;
  neutralizedText: string;
  secretsRedacted: boolean;
  fenceEscapesNeutralized: number;
} {
  const input = typeof raw === "string" ? raw : "";
  const normalized = stripInvisibleSmugglingChars(input.replace(/\r\n/g, "\n"))
    .replace(C0_CONTROL_EXCEPT_TAB_LF_RE, "")
    .trim();

  const preTruncate =
    normalized.length > maxLength ? normalized.slice(0, maxLength) : normalized;
  const scrubbed = sanitizeSecrets(preTruncate);
  const secretsRedacted = scrubbed !== preTruncate;

  const { neutralized, count } = neutralizeUntrustedFenceEscapes(scrubbed);
  return {
    scrubbedText: scrubbed,
    neutralizedText: neutralized,
    secretsRedacted,
    fenceEscapesNeutralized: count,
  };
}

/** 中和内嵌 `<untrusted-source>` / `</untrusted-source>` 及同族标签，阻断提示词围栏逃逸。 */
export function neutralizeUntrustedFenceEscapes(input: string): {
  neutralized: string;
  count: number;
} {
  if (!input) return { neutralized: "", count: 0 };
  let count = 0;
  const neutralized = input
    .replace(UNTRUSTED_SOURCE_TAG_RE, (_match, slash: string) => {
      count += 1;
      return `&lt;${slash}untrusted-source`;
    })
    .replace(UNTRUSTED_EXTERNAL_SOURCE_TAG_RE, (_match, slash: string) => {
      count += 1;
      return `&lt;${slash}untrusted_external_source`;
    });
  return { neutralized, count };
}

/** 将已清洗合并的对话记录封装于 `<untrusted-source source="im-channel">...</untrusted-source>`。 */
export function wrapImChannelUntrustedSource(transcriptBody: string): string {
  const { neutralized } = neutralizeUntrustedFenceEscapes(transcriptBody);
  return `<untrusted-source source="im-channel">\n${neutralized}\n</untrusted-source>`;
}

// ─── Burst Correlation & Channel Debounce Buffer ─────────────────────────────

export interface ImBufferMessageInput {
  id?: string;
  senderId: string;
  senderName?: string;
  channelId: string;
  threadKey?: string | null;
  text: string;
  timestampMs: number;
  mentionsBot?: boolean;
}

export interface CorrelateAndBufferOptions {
  debounceWindowMs?: number;
  maxBatchMessages?: number;
  requireMention?: boolean;
  botHandle?: string | null;
}

export interface CorrelatedImMessageItem {
  id: string;
  senderId: string;
  senderName: string;
  channelId: string;
  threadKey: string | null;
  timestampMs: number;
  mentionedBot: boolean;
  scrubbedText: string;
  secretsRedacted: boolean;
  fenceEscapesNeutralized: number;
}

export interface CorrelatedImBatch {
  correlationKey: string;
  channelId: string;
  threadKey: string | null;
  messageCount: number;
  senderIds: string[];
  firstTimestampMs: number;
  lastTimestampMs: number;
  windowSpanMs: number;
  mentionedBot: boolean;
  flushReason: ImWarRoomFlushReason;
  secretsRedactedCount: number;
  fenceEscapesNeutralized: number;
  fencedTranscript: string;
  messages: CorrelatedImMessageItem[];
}

export interface CorrelateAndBufferResult {
  batches: CorrelatedImBatch[];
  totalInputMessages: number;
  keptMessageCount: number;
  droppedUnmentionedCount: number;
  secretsRedactedCount: number;
  fenceEscapesNeutralized: number;
  config: {
    debounceWindowMs: number;
    maxBatchMessages: number;
    requireMention: boolean;
    botHandle: string | null;
  };
}

interface NormalizedBufferEntry {
  index: number;
  id: string;
  senderId: string;
  senderName: string;
  channelId: string;
  threadKey: string | null;
  correlationKey: string;
  rawText: string;
  timestampMs: number;
  mentionedBot: boolean;
}

function clampInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}

function normalizeBotHandle(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripInvisibleSmugglingChars(raw)
    .replace(SINGLE_LINE_CONTROL_RE, "")
    .trim()
    .replace(/^@+/, "")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 64);
}

/** 判定单条入站消息是否显式提及目标机器人（显式忽略 @all/@here/@所有人 广播）。 */
export function detectDirectBotMention(
  text: string,
  botHandle: string | null,
  explicitMention?: boolean,
): boolean {
  if (explicitMention === true) return true;
  if (!botHandle || typeof text !== "string" || !text.trim()) return false;

  const strippedText = stripInvisibleSmugglingChars(text).replace(
    BROADCAST_MENTION_RE,
    " ",
  );
  const escaped = escapeRegExp(botHandle);

  const atMentionRe = new RegExp(
    `(?:^|[\\s([{"'，。：:])@${escaped}(?=$|[\\s.,!?;:)\\]}"'，。！？：；/])`,
    "i",
  );
  if (atMentionRe.test(strippedText)) return true;

  const slackMentionRe = new RegExp(`<@${escaped}(?:\\|[^>]*)?>`, "i");
  if (slackMentionRe.test(strippedText)) return true;

  const xmlAtMentionRe = new RegExp(
    `<at\\b[^>]*>\\s*@?${escaped}\\s*</at>`,
    "i",
  );
  return xmlAtMentionRe.test(strippedText);
}

/**
 * 纯函数：IM War-Room 突发消息防抖缓冲、线程关联与不可信载荷围栏封装（借鉴 R1 + R6）。
 *
 * 规则：
 *  1. 按 `(timestampMs ASC, originalIndex ASC)` 稳定排序，抵御网络抖动乱序；
 *  2. 以 `(threadKey || channelId)` 作为关联键分流，在同一防抖滑动窗口 `debounceWindowMs`
 *     与单批上限 `maxBatchMessages` 内聚合突发连发消息；
 *  3. 当 `requireMention: true` 时：
 *     - 整批无有效机器人直接提及的突发闲聊直接静默丢弃；
 *     - 线程内已有有效提及则保留同批上下文，非线程顶层群聊仅保留提及者本人或显式提及消息，
 *       过滤无关发言者的旁白闲聊；
 *  4. 逐条执行 `sanitizeSecrets` 脱敏与 `<untrusted-source>` 围栏逃逸中和，
 *     并将合并对话记录封装在 `<untrusted-source source="im-channel">...</untrusted-source>` 内。
 */
export function correlateAndBufferImMessages(
  messages: readonly ImBufferMessageInput[],
  options: CorrelateAndBufferOptions = {},
): CorrelateAndBufferResult {
  const debounceWindowMs = clampInt(
    options.debounceWindowMs,
    DEFAULT_DEBOUNCE_WINDOW_MS,
    MIN_DEBOUNCE_WINDOW_MS,
    MAX_DEBOUNCE_WINDOW_MS,
  );
  const maxBatchMessages = clampInt(
    options.maxBatchMessages,
    DEFAULT_MAX_BATCH_MESSAGES,
    MIN_MAX_BATCH_MESSAGES,
    MAX_BATCH_MESSAGES_CAP,
  );
  const requireMention = options.requireMention !== false;
  const botHandle = normalizeBotHandle(options.botHandle);

  const normalizedEntries: NormalizedBufferEntry[] = messages.map(
    (msg, idx) => {
      const channelId =
        scrubSingleLineValue(msg.channelId, 160) || "unknown-channel";
      const threadKeyRaw = scrubSingleLineValue(msg.threadKey, 160);
      const threadKey = threadKeyRaw.length > 0 ? threadKeyRaw : null;
      const senderId =
        scrubSingleLineValue(msg.senderId, 160) || `sender-${idx + 1}`;
      const senderName = scrubSingleLineValue(msg.senderName, 160) || senderId;
      const id = scrubSingleLineValue(msg.id, 128) || `msg-${idx + 1}`;
      const timestampMs =
        typeof msg.timestampMs === "number" &&
        Number.isFinite(msg.timestampMs) &&
        msg.timestampMs >= 0
          ? Math.trunc(msg.timestampMs)
          : 0;
      const rawText = typeof msg.text === "string" ? msg.text : "";
      const mentionedBot = detectDirectBotMention(
        rawText,
        botHandle,
        msg.mentionsBot,
      );

      return {
        index: idx,
        id,
        senderId,
        senderName,
        channelId,
        threadKey,
        correlationKey: threadKey ?? channelId,
        rawText,
        timestampMs,
        mentionedBot,
      };
    },
  );

  // 稳定按时间戳升序排列，避免同毫秒或乱序送达破坏防抖合并。
  normalizedEntries.sort(
    (a, b) => a.timestampMs - b.timestampMs || a.index - b.index,
  );

  // 按关联键 (threadKey || channelId) 分桶，保留首次出现顺序。
  const entriesByCorrelation = new Map<string, NormalizedBufferEntry[]>();
  for (const entry of normalizedEntries) {
    const bucket = entriesByCorrelation.get(entry.correlationKey);
    if (bucket) {
      bucket.push(entry);
    } else {
      entriesByCorrelation.set(entry.correlationKey, [entry]);
    }
  }

  interface RawBurstWindow {
    correlationKey: string;
    channelId: string;
    threadKey: string | null;
    entries: NormalizedBufferEntry[];
    flushReason: ImWarRoomFlushReason;
  }

  const rawWindows: RawBurstWindow[] = [];

  for (const [correlationKey, bucket] of entriesByCorrelation.entries()) {
    let current: NormalizedBufferEntry[] = [];
    for (const entry of bucket) {
      if (current.length === 0) {
        current.push(entry);
        continue;
      }
      const prev = current[current.length - 1];
      const withinDebounce =
        entry.timestampMs - prev.timestampMs <= debounceWindowMs;
      if (withinDebounce && current.length < maxBatchMessages) {
        current.push(entry);
      } else {
        const flushReason: ImWarRoomFlushReason =
          withinDebounce && current.length >= maxBatchMessages
            ? "max_batch_reached"
            : "debounce_elapsed";
        rawWindows.push({
          correlationKey,
          channelId: current[0].channelId,
          threadKey: current[0].threadKey,
          entries: current,
          flushReason,
        });
        current = [entry];
      }
    }
    if (current.length > 0) {
      rawWindows.push({
        correlationKey,
        channelId: current[0].channelId,
        threadKey: current[0].threadKey,
        entries: current,
        flushReason:
          current.length >= maxBatchMessages
            ? "max_batch_reached"
            : "debounce_elapsed",
      });
    }
  }

  // 全局按窗口起始时间排序输出，确保批次元数据顺序稳定可预测。
  rawWindows.sort(
    (a, b) =>
      a.entries[0].timestampMs - b.entries[0].timestampMs ||
      a.entries[0].index - b.entries[0].index,
  );

  let droppedUnmentionedCount = 0;
  let keptMessageCount = 0;
  let totalSecretsRedacted = 0;
  let totalFenceEscapesNeutralized = 0;
  const batches: CorrelatedImBatch[] = [];

  for (const window of rawWindows) {
    const mentionedSenders = new Set(
      window.entries.filter((e) => e.mentionedBot).map((e) => e.senderId),
    );
    const burstHasMention = mentionedSenders.size > 0;

    let selectedEntries: NormalizedBufferEntry[];
    if (!requireMention) {
      selectedEntries = window.entries;
    } else if (!burstHasMention) {
      droppedUnmentionedCount += window.entries.length;
      continue;
    } else if (window.threadKey !== null) {
      // 同一线程内已有机器人提及：保留该线程突发窗口内的全部上下文消息。
      selectedEntries = window.entries;
    } else {
      // 顶层频道无线程隔离：保留显式提及或同一提及者的连发消息，丢弃旁观者未提及闲聊。
      selectedEntries = window.entries.filter(
        (e) => e.mentionedBot || mentionedSenders.has(e.senderId),
      );
      droppedUnmentionedCount += window.entries.length - selectedEntries.length;
    }

    if (selectedEntries.length === 0) continue;

    let batchSecretsRedacted = 0;
    let batchFenceEscapes = 0;
    const senderOrder: string[] = [];
    const seenSenders = new Set<string>();
    const renderedMessages: CorrelatedImMessageItem[] = [];
    const transcriptLines: string[] = [];

    for (const entry of selectedEntries) {
      if (!seenSenders.has(entry.senderId)) {
        seenSenders.add(entry.senderId);
        senderOrder.push(entry.senderId);
      }

      const scrubbed = scrubAndNeutralizeImText(entry.rawText);
      if (scrubbed.secretsRedacted) batchSecretsRedacted += 1;
      batchFenceEscapes += scrubbed.fenceEscapesNeutralized;

      renderedMessages.push({
        id: entry.id,
        senderId: entry.senderId,
        senderName: entry.senderName,
        channelId: entry.channelId,
        threadKey: entry.threadKey,
        timestampMs: entry.timestampMs,
        mentionedBot: entry.mentionedBot,
        scrubbedText: scrubbed.scrubbedText,
        secretsRedacted: scrubbed.secretsRedacted,
        fenceEscapesNeutralized: scrubbed.fenceEscapesNeutralized,
      });

      const tsIso = new Date(entry.timestampMs).toISOString();
      const speaker =
        entry.senderName === entry.senderId
          ? entry.senderName
          : `${entry.senderName} (${entry.senderId})`;
      const safeSpeaker = neutralizeUntrustedFenceEscapes(speaker).neutralized;
      transcriptLines.push(
        `[${tsIso}] ${safeSpeaker}: ${scrubbed.neutralizedText}`,
      );
    }

    const firstTimestampMs = selectedEntries[0].timestampMs;
    const lastTimestampMs =
      selectedEntries[selectedEntries.length - 1].timestampMs;
    const headerMeta = window.threadKey
      ? `channel=${window.channelId} thread=${window.threadKey}`
      : `channel=${window.channelId}`;
    const safeHeader = neutralizeUntrustedFenceEscapes(headerMeta).neutralized;
    const fencedTranscript = wrapImChannelUntrustedSource(
      `${safeHeader}\n${transcriptLines.join("\n")}`,
    );

    keptMessageCount += renderedMessages.length;
    totalSecretsRedacted += batchSecretsRedacted;
    totalFenceEscapesNeutralized += batchFenceEscapes;

    batches.push({
      correlationKey: window.correlationKey,
      channelId: window.channelId,
      threadKey: window.threadKey,
      messageCount: renderedMessages.length,
      senderIds: senderOrder,
      firstTimestampMs,
      lastTimestampMs,
      windowSpanMs: Math.max(0, lastTimestampMs - firstTimestampMs),
      mentionedBot: burstHasMention,
      flushReason: window.flushReason,
      secretsRedactedCount: batchSecretsRedacted,
      fenceEscapesNeutralized: batchFenceEscapes,
      fencedTranscript,
      messages: renderedMessages,
    });
  }

  return {
    batches,
    totalInputMessages: messages.length,
    keptMessageCount,
    droppedUnmentionedCount,
    secretsRedactedCount: totalSecretsRedacted,
    fenceEscapesNeutralized: totalFenceEscapesNeutralized,
    config: {
      debounceWindowMs,
      maxBatchMessages,
      requireMention,
      botHandle,
    },
  };
}

// ─── HMAC-SHA256 Nonce Signing & Constant-Time Anti-Replay Verification ─────

export interface SignCardActionNonceInput {
  actionNonce: string;
  approvalId?: string | null;
  platform: ImWarRoomPlatform;
  channelId: string;
  expiresAt: Date | string | number;
  secret: string;
}

export interface VerifyCardActionNonceInput extends SignCardActionNonceInput {
  hmacSignature: string;
  nowMs?: number;
}

export interface VerifyCardActionNonceResult {
  valid: boolean;
  reason: CardActionNonceVerifyFailure | null;
  expired: boolean;
  expiresAt: string | null;
}

/** 生成 52 字符 URL-safe 高熵交互卡片单次凭证（`wrn_<48 hex>`）。 */
export function generateCardActionNonce(): string {
  return `wrn_${randomBytes(24).toString("hex")}`;
}

function parseTimestampMs(raw: Date | string | number): number | null {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.trunc(raw) : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function buildCanonicalCardNonceString(input: {
  actionNonce: string;
  approvalId?: string | null;
  platform: ImWarRoomPlatform;
  channelId: string;
  expiresAtIso: string;
}): string {
  return [
    CARD_NONCE_SIGNING_DOMAIN,
    input.actionNonce.trim(),
    (input.approvalId ?? "").trim(),
    input.platform,
    input.channelId.trim(),
    input.expiresAtIso,
  ].join("\n");
}

/**
 * 使用 HMAC-SHA256 签发交互式审批卡片动作凭证签名，绑定 nonce / approvalId / platform / channelId / expiresAt。
 */
export function signCardActionNonce(input: SignCardActionNonceInput): string {
  const expiresMs = parseTimestampMs(input.expiresAt);
  if (expiresMs === null) {
    throw new Error("expiresAt must be a valid timestamp");
  }
  if (!input.secret || !input.secret.trim()) {
    throw new Error("signing secret must be non-empty");
  }
  if (!input.actionNonce || !input.actionNonce.trim()) {
    throw new Error("actionNonce must be non-empty");
  }
  if (!input.channelId || !input.channelId.trim()) {
    throw new Error("channelId must be non-empty");
  }

  const canonical = buildCanonicalCardNonceString({
    actionNonce: input.actionNonce,
    approvalId: input.approvalId,
    platform: input.platform,
    channelId: input.channelId,
    expiresAtIso: new Date(expiresMs).toISOString(),
  });

  return createHmac("sha256", input.secret)
    .update(canonical, "utf8")
    .digest("hex");
}

/**
 * 使用 `crypto.timingSafeEqual` 常数时间校验交互式审批卡片 HMAC-SHA256 签名并检查 TTL 过期。
 * 先验签再判过期，防止伪造请求通过报错差异探测过期时间。
 */
export function verifyCardActionNonce(
  input: VerifyCardActionNonceInput,
): VerifyCardActionNonceResult {
  const expiresMs = parseTimestampMs(input.expiresAt);
  if (
    expiresMs === null ||
    !input.secret ||
    !input.secret.trim() ||
    !input.actionNonce ||
    !input.actionNonce.trim() ||
    !input.channelId ||
    !input.channelId.trim() ||
    typeof input.hmacSignature !== "string"
  ) {
    return {
      valid: false,
      reason: "invalid_input",
      expired: false,
      expiresAt: expiresMs !== null ? new Date(expiresMs).toISOString() : null,
    };
  }

  const expiresAtIso = new Date(expiresMs).toISOString();
  const expectedHex = signCardActionNonce({
    actionNonce: input.actionNonce,
    approvalId: input.approvalId,
    platform: input.platform,
    channelId: input.channelId,
    expiresAt: expiresAtIso,
    secret: input.secret,
  });

  const normalizedSig = input.hmacSignature
    .trim()
    .replace(/^sha256=/i, "")
    .toLowerCase();

  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const providedBuf = Buffer.from(normalizedSig, "utf8");
  const signatureOk =
    SHA256_HEX_RE.test(normalizedSig) &&
    expectedBuf.length === providedBuf.length &&
    timingSafeEqual(expectedBuf, providedBuf);

  if (!signatureOk) {
    return {
      valid: false,
      reason: "signature_mismatch",
      expired: false,
      expiresAt: expiresAtIso,
    };
  }

  const nowMs =
    typeof input.nowMs === "number" && Number.isFinite(input.nowMs)
      ? input.nowMs
      : Date.now();
  if (nowMs >= expiresMs) {
    return {
      valid: false,
      reason: "expired",
      expired: true,
      expiresAt: expiresAtIso,
    };
  }

  return {
    valid: true,
    reason: null,
    expired: false,
    expiresAt: expiresAtIso,
  };
}

// ─── Portable Interactive Approval Card Builder ──────────────────────────────

export interface BuildInteractiveApprovalCardInput {
  platform: ImWarRoomPlatform;
  approvalId?: string | null;
  title: string;
  summary: string;
  riskLevel?: ImWarRoomRiskLevel;
  actionNonce: string;
  hmacSignature: string;
  expiresAt: Date | string | number;
}

export interface BuiltInteractiveApprovalCard {
  platform: ImWarRoomPlatform;
  format: ImWarRoomCardFormat;
  approvalId: string | null;
  actionNonce: string;
  hmacSignature: string;
  expiresAt: string;
  riskLevel: ImWarRoomRiskLevel;
  title: string;
  summary: string;
  secretsRedacted: boolean;
  payloadSha256: string;
  cardPayload: Record<string, unknown>;
}

/** 递归按键名字典序稳定序列化 JSON，确保相同语义对象产出恒定 SHA-256 摘要。 */
export function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const v = record[key];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${stableJsonStringify(v)}`);
  }
  return `{${pairs.join(",")}}`;
}

/** 计算交互式卡片 JSON 载荷的确定性 SHA-256 十六进制摘要（64 字符）。 */
export function computeCardPayloadSha256(
  cardPayload: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(stableJsonStringify(cardPayload), "utf8")
    .digest("hex");
}

function larkHeaderTemplate(riskLevel: ImWarRoomRiskLevel): string {
  switch (riskLevel) {
    case "critical":
      return "red";
    case "high":
      return "orange";
    case "medium":
      return "yellow";
    case "low":
      return "blue";
  }
}

function riskBadgeText(riskLevel: ImWarRoomRiskLevel): string {
  return riskLevel.toUpperCase();
}

/**
 * 纯函数：生成跨平台交互式审批卡片 JSON 与确定性 `payloadSha256`。
 *
 * 安全约束：
 *  - `title` 与 `summary` 入卡前强制经 `sanitizeSecrets` 脱敏，零密钥明文泄露；
 *  - 按钮回调载荷仅携带不透明 `nonce` 与服务端 HMAC 签名标签，绝不嵌入任何签名密钥。
 */
export function buildInteractiveApprovalCard(
  input: BuildInteractiveApprovalCardInput,
): BuiltInteractiveApprovalCard {
  const expiresMs = parseTimestampMs(input.expiresAt);
  if (expiresMs === null) {
    throw new Error("expiresAt must be a valid timestamp");
  }
  const expiresAtIso = new Date(expiresMs).toISOString();
  const riskLevel: ImWarRoomRiskLevel = input.riskLevel ?? "medium";
  const approvalId =
    typeof input.approvalId === "string" && input.approvalId.trim().length > 0
      ? scrubSingleLineValue(input.approvalId, 64)
      : null;

  const rawTitleNormalized = stripInvisibleSmugglingChars(input.title ?? "")
    .replace(SINGLE_LINE_CONTROL_RE, " ")
    .trim()
    .slice(0, 200);
  const title = sanitizeSecrets(rawTitleNormalized) || "Approval Required";

  const rawSummaryNormalized = stripInvisibleSmugglingChars(
    (input.summary ?? "").replace(/\r\n/g, "\n"),
  )
    .replace(C0_CONTROL_EXCEPT_TAB_LF_RE, "")
    .trim()
    .slice(0, 2000);
  const summary = sanitizeSecrets(rawSummaryNormalized);

  const secretsRedacted =
    title !== rawTitleNormalized || summary !== rawSummaryNormalized;

  const approveCallback = {
    nonce: input.actionNonce,
    signature: input.hmacSignature,
    decision: "approved" as const,
    approvalId,
    expiresAt: expiresAtIso,
  };
  const rejectCallback = {
    nonce: input.actionNonce,
    signature: input.hmacSignature,
    decision: "rejected" as const,
    approvalId,
    expiresAt: expiresAtIso,
  };

  let format: ImWarRoomCardFormat;
  let cardPayload: Record<string, unknown>;

  switch (input.platform) {
    case "slack": {
      format = "slack_block_kit";
      cardPayload = {
        blocks: [
          {
            type: "header",
            text: {
              type: "plain_text",
              text: `[${riskBadgeText(riskLevel)}] ${title}`.slice(0, 150),
              emoji: false,
            },
          },
          {
            type: "section",
            fields: [
              {
                type: "mrkdwn",
                text: `*Risk Level*\n${riskBadgeText(riskLevel)}`,
              },
              {
                type: "mrkdwn",
                text: `*Approval ID*\n\`${approvalId ?? "unassigned"}\``,
              },
              { type: "mrkdwn", text: `*Expires At*\n${expiresAtIso}` },
              { type: "mrkdwn", text: `*Nonce*\n\`${input.actionNonce}\`` },
            ],
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: summary || "_No summary provided._",
            },
          },
          {
            type: "actions",
            block_id: `im_warroom_approval_${input.actionNonce}`,
            elements: [
              {
                type: "button",
                action_id: "im_warroom_approve",
                style: "primary",
                text: { type: "plain_text", text: "Approve", emoji: false },
                value: stableJsonStringify(approveCallback),
              },
              {
                type: "button",
                action_id: "im_warroom_reject",
                style: "danger",
                text: { type: "plain_text", text: "Reject", emoji: false },
                value: stableJsonStringify(rejectCallback),
              },
            ],
          },
        ],
      };
      break;
    }

    case "lark":
    case "feishu": {
      format =
        input.platform === "lark"
          ? "lark_interactive_card"
          : "feishu_interactive_card";
      cardPayload = {
        msg_type: "interactive",
        card: {
          config: { wide_screen_mode: true, enable_forward: false },
          header: {
            template: larkHeaderTemplate(riskLevel),
            title: {
              tag: "plain_text",
              content: `[${riskBadgeText(riskLevel)}] ${title}`,
            },
          },
          elements: [
            {
              tag: "markdown",
              content: [
                summary || "No summary provided.",
                "",
                `**Risk:** ${riskBadgeText(riskLevel)} | **Approval:** \`${approvalId ?? "unassigned"}\` | **Expires:** ${expiresAtIso}`,
              ].join("\n"),
            },
            { tag: "hr" },
            {
              tag: "action",
              actions: [
                {
                  tag: "button",
                  type: "primary",
                  text: { tag: "plain_text", content: "Approve" },
                  value: approveCallback,
                },
                {
                  tag: "button",
                  type: "danger",
                  text: { tag: "plain_text", content: "Reject" },
                  value: rejectCallback,
                },
              ],
            },
            {
              tag: "note",
              elements: [
                {
                  tag: "plain_text",
                  content: `Single-use signed card · nonce ${input.actionNonce}`,
                },
              ],
            },
          ],
        },
      };
      break;
    }

    case "dingtalk": {
      format = "dingtalk_action_card";
      const markdownBody = [
        `### [${riskBadgeText(riskLevel)}] ${title}`,
        "",
        summary || "No summary provided.",
        "",
        `- **Approval ID:** ${approvalId ?? "unassigned"}`,
        `- **Expires At:** ${expiresAtIso}`,
        `- **Nonce:** ${input.actionNonce}`,
      ].join("\n");
      cardPayload = {
        msgtype: "actionCard",
        actionCard: {
          title: `[${riskBadgeText(riskLevel)}] ${title}`,
          text: markdownBody,
          btnOrientation: "1",
          btns: [
            {
              title: "Approve",
              actionURL: `autocodeflow://im-warroom/card-actions/${encodeURIComponent(input.actionNonce)}?decision=approved`,
              value: approveCallback,
            },
            {
              title: "Reject",
              actionURL: `autocodeflow://im-warroom/card-actions/${encodeURIComponent(input.actionNonce)}?decision=rejected`,
              value: rejectCallback,
            },
          ],
        },
      };
      break;
    }

    case "wecom": {
      format = "wecom_template_card";
      cardPayload = {
        msgtype: "template_card",
        template_card: {
          card_type: "button_interaction",
          source: { desc: "AutoCodeFlow War-Room" },
          main_title: {
            title: `[${riskBadgeText(riskLevel)}] ${title}`,
            desc: `Expires ${expiresAtIso}`,
          },
          sub_title_text: summary || "No summary provided.",
          horizontal_content_list: [
            { keyname: "Risk Level", value: riskBadgeText(riskLevel) },
            { keyname: "Approval ID", value: approvalId ?? "unassigned" },
            { keyname: "Nonce", value: input.actionNonce },
          ],
          task_id: input.actionNonce,
          button_list: [
            {
              text: "Approve",
              style: 1,
              key: `approve:${input.actionNonce}`,
              value: approveCallback,
            },
            {
              text: "Reject",
              style: 3,
              key: `reject:${input.actionNonce}`,
              value: rejectCallback,
            },
          ],
        },
      };
      break;
    }

    case "generic": {
      format = "generic_approval_card";
      cardPayload = {
        schema: "autocodeflow.im.approval_card.v1",
        platform: "generic",
        approvalId,
        riskLevel,
        title,
        summary,
        actionNonce: input.actionNonce,
        expiresAt: expiresAtIso,
        actions: [
          {
            id: "approve",
            decision: "approved",
            label: "Approve",
            style: "primary",
            payload: approveCallback,
          },
          {
            id: "reject",
            decision: "rejected",
            label: "Reject",
            style: "danger",
            payload: rejectCallback,
          },
        ],
      };
      break;
    }
  }

  const payloadSha256 = computeCardPayloadSha256(cardPayload);

  return {
    platform: input.platform,
    format,
    approvalId,
    actionNonce: input.actionNonce,
    hmacSignature: input.hmacSignature,
    expiresAt: expiresAtIso,
    riskLevel,
    title,
    summary,
    secretsRedacted,
    payloadSha256,
    cardPayload,
  };
}
