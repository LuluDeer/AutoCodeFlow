/**
 * N6 · IM webhook adapter（纯判定 / 解析层）。
 *
 * 验签边界（避免两套验签）：本文件**不做 HMAC**。调用方必须先以
 * verifyWebhookSignature（common/utils/webhook-hmac.util.ts）对 rawBody +
 * 签名头 + 时间戳头完成校验，通过后才能调用下面的函数；challenge 回显同样
 * 只在验签通过后执行，绝不把 echostr / challenge 变成未验签的反射面。
 *
 * 本文件零 HTTP / 零 DB / 零加解密 I/O：只接普通对象，只返回普通值；
 * 同输入必同输出，不读环境、不发请求、不落库。
 */

import type { ChannelRoutePlatform } from "./entities/channel-route-rule.entity";

/** challenge 回显串上限（企微 echostr / 飞书 challenge / Slack url_verification 同口径，超限 fail-closed）。 */
export const IM_CHALLENGE_MAX = 256;
/** sender id 上限（与 sender-validator 的 IM_SENDER_ID_MAX 同口径）。 */
export const IM_ADAPTER_SENDER_ID_MAX = 128;
/** 外部群聊/线程/消息 ID 上限（与 channel_route_rules.external_chat_id 同口径）。 */
export const IM_ADAPTER_EXTERNAL_ID_MAX = 160;
/** 提取文本上限（与 ImIntakeDto.message 的 MaxLength(500) 同口径）。 */
export const IM_ADAPTER_TEXT_MAX = 500;

/** 禁止 challenge 回显中包含 CR / LF / NUL，防止响应拆分或控制符注入。 */

const CHALLENGE_FORBIDDEN_CONTROL_RE = /[\r\n\0]/;

/** Slack 广播提及标签（<!channel> / <!here> / <!everyone>）。 */
const SLACK_BROADCAST_RE = /<!(?:channel|here|everyone)(?:\|[^>]*)?>/i;

/** Express req.query 的最小形状：值可能是重复参数数组或嵌套对象。 */
export type ImWebhookQuery = Record<string, unknown> | null | undefined;

/** 从平台 payload 提取出的最小可用消息形状（不回传原始 body）。 */
export interface ImWebhookMessage {
  platform: ChannelRoutePlatform;
  senderId: string;
  text: string;
  chatId?: string;
  threadId?: string;
  messageId?: string;
  /** 是否为群聊/频道消息（私聊为 false；平台未明示时省略）。 */
  isGroupChat?: boolean;
  /** 平台原生 @机器人 标记（如钉钉 isInAtList、Slack app_mention、飞书 mentions）。 */
  mentionedBot?: boolean;
  /** 平台原生 @所有人 / 频道广播标记。 */
  mentionedAll?: boolean;
  /** 是否为机器人自身回环消息（如 Slack bot_id / bot_message、飞书 sender_type=app）。 */
  isBotSelf?: boolean;
  /** 可选发送方展示名（如钉钉 senderNick）。 */
  senderDisplay?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(query: ImWebhookQuery, key: string): boolean {
  return (
    isPlainObject(query) && Object.prototype.hasOwnProperty.call(query, key)
  );
}

function ownValue(query: ImWebhookQuery, key: string): unknown {
  return isPlainObject(query)
    ? (query as Record<string, unknown>)[key]
    : undefined;
}

function nonEmptyString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  if (value.trim().length === 0) return null;
  if (value.length > max) return null;
  return value;
}

function optionalString(
  value: unknown,
  max = IM_ADAPTER_SENDER_ID_MAX,
): string | undefined {
  const result = nonEmptyString(value, max);
  return result === null ? undefined : result;
}

function hasBodyUrlVerificationChallenge(body: unknown): boolean {
  return (
    isPlainObject(body) &&
    body.type === "url_verification" &&
    Object.prototype.hasOwnProperty.call(body, "challenge")
  );
}

/**
 * 是否为平台首轮校验请求：
 *  - 查询串带企微 `echostr` 或飞书 `challenge`；
 *  - 或 JSON body 为 Slack / 飞书 v2 事件回调的 `{ type: "url_verification", challenge: "..." }`。
 *
 * 空串也算 challenge 请求（不能因值为空就分流到消息提取分支）；非字符串值、
 * 两平台键共存或 query 与 body 同时带 challenge 均视为畸形，判否，交给
 * `buildChallengeResponse` fail-closed。
 */
export function isChallengeRequest(
  query: ImWebhookQuery,
  body?: unknown,
): boolean {
  const wecom = hasOwn(query, "echostr");
  const feishu = hasOwn(query, "challenge");
  const bodyChallenge = hasBodyUrlVerificationChallenge(body);
  const sources = (wecom ? 1 : 0) + (feishu ? 1 : 0) + (bodyChallenge ? 1 : 0);
  if (sources !== 1) return false;
  if (bodyChallenge) {
    return typeof (body as Record<string, unknown>).challenge === "string";
  }
  return typeof ownValue(query, wecom ? "echostr" : "challenge") === "string";
}

/**
 * 回显平台校验串。只回显、不验签（验签由调用方先做，见文件头）。
 * 缺失、非字符串、空/纯空白、超长（>IM_CHALLENGE_MAX）、含控制符（CR/LF/NUL）、
 * 双平台键共存或 query+body 冲突 ⇒ null。
 */
export function buildChallengeResponse(
  query: ImWebhookQuery,
  body?: unknown,
): string | null {
  const wecom = hasOwn(query, "echostr");
  const feishu = hasOwn(query, "challenge");
  const bodyChallenge = hasBodyUrlVerificationChallenge(body);
  const sources = (wecom ? 1 : 0) + (feishu ? 1 : 0) + (bodyChallenge ? 1 : 0);
  if (sources !== 1) return null;
  const value = bodyChallenge
    ? (body as Record<string, unknown>).challenge
    : ownValue(query, wecom ? "echostr" : "challenge");
  if (typeof value !== "string") return null;
  if (value.trim().length === 0) return null;
  if (value.length > IM_CHALLENGE_MAX) return null;
  if (CHALLENGE_FORBIDDEN_CONTROL_RE.test(value)) return null;
  return value;
}

/** 飞书 `event.message.content`：v1 为纯文本，v2 为 `{"text":"..."}` JSON 串。 */
function feishuText(raw: unknown): string | null {
  const rawText = nonEmptyString(raw, IM_ADAPTER_TEXT_MAX * 4);
  if (rawText === null) return null;
  let text = rawText;
  if (rawText.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (isPlainObject(parsed)) {
        const inner = nonEmptyString(parsed.text, IM_ADAPTER_TEXT_MAX);
        if (inner !== null) text = inner;
      }
    } catch {
      // 非合法 JSON：按原文当纯文本处理（飞书 v1 形态）。
    }
  }
  return nonEmptyString(text, IM_ADAPTER_TEXT_MAX);
}

/** 飞书 senderId：优先 user_id，其次 open_id，最后 message.sender_id（v1）。 */
function feishuSenderId(
  event: Record<string, unknown>,
  message: Record<string, unknown>,
): string | null {
  const sender = isPlainObject(event.sender) ? event.sender : null;
  const ids =
    sender && isPlainObject(sender.sender_id) ? sender.sender_id : null;
  const candidates: unknown[] = [
    ids ? ids.user_id : undefined,
    ids ? ids.open_id : undefined,
    message.sender_id,
  ];
  for (const candidate of candidates) {
    const id = nonEmptyString(candidate, IM_ADAPTER_SENDER_ID_MAX);
    if (id !== null) return id;
  }
  return null;
}

/** 企微：只读 FromUserName / content，绝不读其他平台字段。 */
function extractWecom(body: unknown): ImWebhookMessage | null {
  if (!isPlainObject(body)) return null;
  const senderId = nonEmptyString(body.FromUserName, IM_ADAPTER_SENDER_ID_MAX);
  const text = nonEmptyString(body.content, IM_ADAPTER_TEXT_MAX);
  if (senderId === null || text === null) return null;
  const message: ImWebhookMessage = {
    platform: "wecom",
    senderId,
    text,
  };
  const chatId = optionalString(body.ChatId, IM_ADAPTER_EXTERNAL_ID_MAX);
  const threadId = optionalString(body.ThreadId, IM_ADAPTER_EXTERNAL_ID_MAX);
  const messageId = optionalString(body.MsgId, IM_ADAPTER_EXTERNAL_ID_MAX);
  if (chatId !== undefined) message.chatId = chatId;
  if (threadId !== undefined) message.threadId = threadId;
  if (messageId !== undefined) message.messageId = messageId;
  if (body.ChatType === "group") {
    message.isGroupChat = true;
  } else if (body.ChatType === "single") {
    message.isGroupChat = false;
  }
  return message;
}

/** 飞书：只读 event.message.content / event.sender.sender_id，绝不读其他平台字段。 */
function extractFeishu(body: unknown): ImWebhookMessage | null {
  if (!isPlainObject(body)) return null;
  if (!isPlainObject(body.event)) return null;
  const event = body.event;
  if (!isPlainObject(event.message)) return null;
  const message = event.message;
  const text = feishuText(message.content);
  if (text === null) return null;
  const senderId = feishuSenderId(event, message);
  if (senderId === null) return null;
  const result: ImWebhookMessage = {
    platform: "feishu",
    senderId,
    text,
  };
  const chatId = optionalString(message.chat_id, IM_ADAPTER_EXTERNAL_ID_MAX);
  const threadId =
    optionalString(message.thread_id, IM_ADAPTER_EXTERNAL_ID_MAX) ??
    optionalString(message.root_id, IM_ADAPTER_EXTERNAL_ID_MAX);
  const messageId = optionalString(
    message.message_id,
    IM_ADAPTER_EXTERNAL_ID_MAX,
  );
  if (chatId !== undefined) result.chatId = chatId;
  if (threadId !== undefined) result.threadId = threadId;
  if (messageId !== undefined) result.messageId = messageId;

  if (message.chat_type === "group") {
    result.isGroupChat = true;
  } else if (message.chat_type === "p2p") {
    result.isGroupChat = false;
  }

  const sender = isPlainObject(event.sender) ? event.sender : null;
  if (
    sender &&
    (sender.sender_type === "app" || sender.sender_type === "bot")
  ) {
    result.isBotSelf = true;
  }

  if (Array.isArray(message.mentions) && message.mentions.length > 0) {
    let hasAtAll = false;
    let hasOtherMention = false;
    for (const item of message.mentions) {
      if (!isPlainObject(item)) continue;
      const mentionId = isPlainObject(item.id) ? item.id : null;
      if (item.key === "@_all" || mentionId?.open_id === "all") {
        hasAtAll = true;
      } else {
        hasOtherMention = true;
      }
    }
    if (hasAtAll) result.mentionedAll = true;
    if (hasOtherMention) result.mentionedBot = true;
  }

  return result;
}

/**
 * 钉钉：只读 `senderStaffId` / `senderId`、`conversationId`、`msgId`、`text.content`、
 * `isInAtList`、`conversationType`，绝不混读企微 / 飞书 / Slack 字段。
 */
function extractDingtalk(body: unknown): ImWebhookMessage | null {
  if (!isPlainObject(body)) return null;
  if (!isPlainObject(body.text)) return null;
  const rawText = nonEmptyString(body.text.content, IM_ADAPTER_TEXT_MAX);
  if (rawText === null) return null;
  const text = rawText.trim();
  if (text.length === 0) return null;

  const senderStaffId = nonEmptyString(
    body.senderStaffId,
    IM_ADAPTER_SENDER_ID_MAX,
  );
  const rawSenderId = nonEmptyString(body.senderId, IM_ADAPTER_SENDER_ID_MAX);
  const senderId = senderStaffId ?? rawSenderId;
  if (senderId === null) return null;

  const result: ImWebhookMessage = {
    platform: "dingtalk",
    senderId,
    text,
  };

  const chatId = optionalString(
    body.conversationId,
    IM_ADAPTER_EXTERNAL_ID_MAX,
  );
  const threadId =
    optionalString(body.rootMsgId, IM_ADAPTER_EXTERNAL_ID_MAX) ??
    optionalString(body.threadId, IM_ADAPTER_EXTERNAL_ID_MAX);
  const messageId = optionalString(body.msgId, IM_ADAPTER_EXTERNAL_ID_MAX);
  const senderDisplay = optionalString(
    body.senderNick,
    IM_ADAPTER_SENDER_ID_MAX,
  );

  if (chatId !== undefined) result.chatId = chatId;
  if (threadId !== undefined) result.threadId = threadId;
  if (messageId !== undefined) result.messageId = messageId;
  if (senderDisplay !== undefined) result.senderDisplay = senderDisplay;

  if (body.conversationType === "2" || body.conversationType === 2) {
    result.isGroupChat = true;
  } else if (body.conversationType === "1" || body.conversationType === 1) {
    result.isGroupChat = false;
  }

  if (typeof body.isInAtList === "boolean") {
    result.mentionedBot = body.isInAtList;
  }
  if (body.isAtAll === true) {
    result.mentionedAll = true;
  }

  const chatbotUserId = optionalString(
    body.chatbotUserId,
    IM_ADAPTER_SENDER_ID_MAX,
  );
  if (
    body.senderType === "bot" ||
    (chatbotUserId !== undefined &&
      (chatbotUserId === rawSenderId || chatbotUserId === senderStaffId))
  ) {
    result.isBotSelf = true;
  }

  return result;
}

/**
 * Slack Events API：只读 `event.user` / `event.channel` / `event.thread_ts` / `event.ts` /
 * `event.text` 与机器人回环标记 `event.bot_id` / `event.subtype === "bot_message"`。
 *
 * 严格隔离：`url_verification` / 非 `event_callback` 封包、缺少 `event.channel` 或
 * 非字符串 `event.text` 一律返回 null（不与飞书 `event.message` 混读）。
 */
function extractSlack(body: unknown): ImWebhookMessage | null {
  if (!isPlainObject(body)) return null;
  if (body.type !== undefined && body.type !== "event_callback") return null;
  if (!isPlainObject(body.event)) return null;
  const event = body.event;

  const chatId = optionalString(event.channel, IM_ADAPTER_EXTERNAL_ID_MAX);
  const text = nonEmptyString(event.text, IM_ADAPTER_TEXT_MAX);
  if (chatId === undefined || text === null) return null;

  const botId = optionalString(event.bot_id, IM_ADAPTER_SENDER_ID_MAX);
  const isBotSelf =
    botId !== undefined ||
    event.subtype === "bot_message" ||
    isPlainObject(event.bot_profile);

  const userId = nonEmptyString(event.user, IM_ADAPTER_SENDER_ID_MAX);
  const senderId = userId ?? (isBotSelf ? (botId ?? "bot:unknown") : null);
  if (senderId === null) return null;

  const result: ImWebhookMessage = {
    platform: "slack",
    senderId,
    text,
    chatId,
  };

  const ts = optionalString(event.ts, IM_ADAPTER_EXTERNAL_ID_MAX);
  const threadTs = optionalString(event.thread_ts, IM_ADAPTER_EXTERNAL_ID_MAX);
  const clientMsgId = optionalString(
    event.client_msg_id,
    IM_ADAPTER_EXTERNAL_ID_MAX,
  );
  const threadId = threadTs ?? ts;
  const messageId = ts ?? clientMsgId;
  if (threadId !== undefined) result.threadId = threadId;
  if (messageId !== undefined) result.messageId = messageId;

  if (event.channel_type === "im") {
    result.isGroupChat = false;
  } else if (
    event.channel_type === "channel" ||
    event.channel_type === "group" ||
    event.channel_type === "mpim"
  ) {
    result.isGroupChat = true;
  } else if (chatId.startsWith("D")) {
    result.isGroupChat = false;
  } else if (chatId.startsWith("C") || chatId.startsWith("G")) {
    result.isGroupChat = true;
  }

  if (event.type === "app_mention") {
    result.mentionedBot = true;
  }
  if (SLACK_BROADCAST_RE.test(text)) {
    result.mentionedAll = true;
  }
  if (isBotSelf) {
    result.isBotSelf = true;
  }

  return result;
}

/**
 * 从平台 payload 提取 senderId + 文本 + 通道上下文。平台严格隔离：
 *  - `wecom`: FromUserName / content / ChatId / MsgId
 *  - `feishu`: event.message.content / event.sender.sender_id / chat_id / thread_id / message_id
 *  - `dingtalk`: senderStaffId / senderId / conversationId / msgId / text.content / isInAtList / conversationType
 *  - `slack`: event.user / event.channel / event.thread_ts / event.ts / event.text / event.bot_id / subtype
 * 未知平台、字段缺失、类型错误、超长一律返回 null（fail-closed），不抛异常。
 */
export function extractImMessage(
  platform: string,
  body: unknown,
): ImWebhookMessage | null {
  if (platform === "wecom") return extractWecom(body);
  if (platform === "feishu") return extractFeishu(body);
  if (platform === "dingtalk") return extractDingtalk(body);
  if (platform === "slack") return extractSlack(body);
  return null;
}
