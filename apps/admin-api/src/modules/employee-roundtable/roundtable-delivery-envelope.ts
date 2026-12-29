/**
 * R16 净室实现：群聊受众预览与投递信封（纯函数，无 IO / 无时钟 / 无随机）。
 *
 * 只借结构与事实建模思路，独立命名重写，不复制参考实现。两件事：
 *  1. 受众预览 `previewRoundtableRecipients` 直接调用同一个 `selectWakeRecipients`
 *     谓词（单一事实源），保证「预览集合 === 唤醒集合」；
 *  2. 投递信封 `buildRoundtableDeliveryEnvelope` 把来源事实（发送者、消息 id、序号、
 *     回复目标、私语范围、监听档位、群规原文、then / in_reply_to）与正文分离。
 *     `mode === "notice"` 表示非请求的系统告知（不产生待办 / 工作项）。
 *
 * 信封只承载事实与索引，不写行为脚本、不传权限、不含任何收件人指令。
 */
import {
  selectWakeRecipients,
  type WakeListenMode,
  type WakeMemberKind,
  type WakeMessage,
  type WakeNotificationLevel,
  type WakeRosterMember,
} from "./wake-recipients.util";
import {
  applyFloodDowngrade,
  normalizeSeatListenMode,
  normalizeSeatNotificationLevel,
  type FloodDowngradePolicy,
} from "./seat-listening.util";

export const ROUNDTABLE_DELIVERY_ENVELOPE_SCHEMA_VERSION =
  "roundtable-delivery-envelope.v1" as const;

/** 圆桌固定群规原文（与既有 specialist 系统提示的隔离约束同源）。 */
export const ROUNDTABLE_SHARED_GROUP_RULES =
  "Rely strictly on the shared room transcript; never claim access to external private memories or credentials.";

/** 请求：需要收件人回应；告知：系统通告，不产生待办 / 工作项。 */
export type RoundtableEnvelopeMode = "request" | "notice";

export type RoundtableEnvelopeSenderKind =
  "human" | "employee" | "moderator" | "system";

/** 圆桌座席投影出的群成员（稳定 memberId = employeeId，与唤醒谓词同口径）。 */
export interface RoundtableRosterMember extends WakeRosterMember {
  displayName: string;
  roleLabel: string;
  sortOrder: number;
}

export interface RoundtableRosterParticipant {
  employeeId: string;
  displayName?: string | null;
  roleLabel?: string | null;
  sortOrder?: number | null;
  /** R16 持久化席位监听档位（迁移 460）；缺省回退 options / active。 */
  listenMode?: WakeListenMode | null;
  /** R16 持久化席位通知档位；缺省回退 options / all。 */
  notificationLevel?: WakeNotificationLevel | null;
}

export interface RoundtableRosterOptions {
  /** 缺省 active：在座员工都是讨论参与者，普通真人消息也送达。 */
  listenMode?: WakeListenMode;
  /** 缺省 all。 */
  notificationLevel?: WakeNotificationLevel;
  /** R16 洪峰窗口内近期消息数：达到阈值时 active 自动降为 passive。 */
  recentMessageCount?: number;
  /** R16 洪峰降级策略覆写（缺省 threshold=20 / windowMs=60s）。 */
  floodPolicy?: Partial<FloodDowngradePolicy> | null;
}

/**
 * 把圆桌座席投影成群聊花名册（仅数字员工座席，按 sortOrder → employeeId 确定性排序）。
 * 圆桌座席视作主动参与讨论的成员（active）：普通真人消息默认送达全体在座员工；
 * 如需被动旁听，可由调用方显式传 `listenMode: "passive"`。
 */
export function buildRoundtableRoster(
  participants: readonly RoundtableRosterParticipant[],
  options: RoundtableRosterOptions = {},
): RoundtableRosterMember[] {
  if (!Array.isArray(participants)) return [];
  const listenMode: WakeListenMode =
    options.listenMode === "passive" ? "passive" : "active";
  const notificationLevel: WakeNotificationLevel =
    options.notificationLevel === "important" ||
    options.notificationLevel === "none"
      ? options.notificationLevel
      : "all";
  const seen = new Set<string>();
  const rows: RoundtableRosterMember[] = [];
  const sorted = [...participants]
    .filter(
      (p) =>
        Boolean(p) &&
        typeof p.employeeId === "string" &&
        p.employeeId.trim() !== "",
    )
    .sort((a, b) => {
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return String(a.employeeId).localeCompare(String(b.employeeId));
    });
  for (const p of sorted) {
    if (seen.has(p.employeeId)) continue;
    seen.add(p.employeeId);
    // R16：席位持久化档位优先；未设置时回退 options 缺省。
    const seatListen =
      p.listenMode === undefined || p.listenMode === null
        ? listenMode
        : normalizeSeatListenMode(p.listenMode);
    const seatNotification =
      p.notificationLevel === undefined || p.notificationLevel === null
        ? notificationLevel
        : normalizeSeatNotificationLevel(p.notificationLevel);
    rows.push({
      memberId: p.employeeId,
      kind: "employee" satisfies WakeMemberKind,
      listenMode: seatListen,
      notificationLevel: seatNotification,
      active: true,
      displayName: typeof p.displayName === "string" ? p.displayName : "",
      roleLabel: typeof p.roleLabel === "string" ? p.roleLabel : "",
      sortOrder: p.sortOrder ?? 0,
    });
  }
  return applyFloodDowngrade(
    rows,
    typeof options.recentMessageCount === "number"
      ? options.recentMessageCount
      : 0,
    options.floodPolicy,
  );
}

/** 受众预览输入：与 `WakeMessage` 同形，外加可选的发送者类型。 */
export interface RoundtableRecipientPreviewInput {
  senderId: string;
  senderKind: WakeMemberKind;
  mentionedMemberIds?: readonly string[] | null;
  mentionAll?: boolean;
  replyToMemberId?: string | null;
  whisperToMemberIds?: readonly string[] | null;
  toMemberIds?: readonly string[] | null;
  important?: boolean;
}

/** 只读受众预览结果。 */
export interface RoundtableRecipientPreview {
  /** 消息是否有显式定向信号（@ / 回复 / 私语 / 非空收件人信封 / @all）。 */
  directed: boolean;
  /** 是否面向全体的普通群发（名单不完整时恒为 false，不展示全员）。 */
  everyone: boolean;
  /** 谓词选中的唤醒对象（与 `selectWakeRecipients` 同源）。 */
  recipientIds: string[];
  /** 在册且启用的成员 id；名单不完整（incomplete=true）时缺省，避免误导。 */
  activeIds?: string[];
  /** 在册但未被唤醒的成员数（静音 / 停用 / 非定向 / 发送者本人）。 */
  blockedCount: number;
  /** 引用了花名册之外的成员（或花名册为空）时为 true。 */
  incomplete: boolean;
  /** 引用了但不在花名册内的成员 id（去重，升序稳定）。 */
  unknownMemberIds: string[];
}

function toIdList(raw: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 只读受众预览：直接复用 `selectWakeRecipients`（不复制判定分支）。
 * 名单不完整（引用未知成员 / 花名册为空）时 `incomplete=true` 且缺省 `activeIds`，
 * `everyone` 强置 false —— 前端据此不展示「全员」。
 */
export function previewRoundtableRecipients(
  roster: readonly RoundtableRosterMember[],
  message: RoundtableRecipientPreviewInput,
): RoundtableRecipientPreview {
  const safeRoster = Array.isArray(roster) ? roster : [];
  const rosterIds = new Set(safeRoster.map((m) => m.memberId));

  const mentioned = toIdList(message.mentionedMemberIds);
  const whisper = toIdList(message.whisperToMemberIds);
  const hasToEnvelope =
    message.toMemberIds !== undefined && message.toMemberIds !== null;
  const toMembers = toIdList(message.toMemberIds);
  const replyTo =
    typeof message.replyToMemberId === "string" &&
    message.replyToMemberId.trim() !== ""
      ? message.replyToMemberId.trim()
      : null;

  const referenced = new Set<string>([...mentioned, ...whisper, ...toMembers]);
  if (replyTo) referenced.add(replyTo);
  const unknownMemberIds = [...referenced]
    .filter((id) => !rosterIds.has(id))
    .sort();
  const incomplete = unknownMemberIds.length > 0 || safeRoster.length === 0;

  const wakeMessage: WakeMessage = {
    senderId: message.senderId,
    senderKind: message.senderKind,
    mentionedMemberIds: mentioned,
    mentionAll: message.mentionAll === true,
    replyToMemberId: replyTo,
    whisperToMemberIds: whisper,
    toMemberIds: hasToEnvelope ? toMembers : null,
    important: message.important === true,
  };
  const recipientIds = selectWakeRecipients(wakeMessage, safeRoster).map(
    (m) => m.memberId,
  );

  const directed =
    mentioned.length > 0 ||
    whisper.length > 0 ||
    hasToEnvelope ||
    replyTo !== null ||
    message.mentionAll === true;
  // 私语 / 收件人信封把消息限制在子集内，即使同时 @all 也不算「全员可见」。
  const restrictedToSubset = whisper.length > 0 || hasToEnvelope;
  const everyone =
    !incomplete &&
    !restrictedToSubset &&
    (message.mentionAll === true ||
      (!directed && message.senderKind === "human"));

  const preview: RoundtableRecipientPreview = {
    directed,
    everyone,
    recipientIds,
    blockedCount: Math.max(0, safeRoster.length - recipientIds.length),
    incomplete,
    unknownMemberIds,
  };
  if (!incomplete) {
    preview.activeIds = safeRoster
      .filter((m) => m.active !== false)
      .map((m) => m.memberId);
  }
  return preview;
}

export interface RoundtableDeliveryEnvelopeSender {
  kind: RoundtableEnvelopeSenderKind;
  id: string | null;
  label: string;
}

export interface RoundtableDeliveryEnvelopeRecipient {
  memberId: string;
  displayName: string;
  roleLabel: string;
  listenMode: WakeListenMode;
  notificationLevel: WakeNotificationLevel;
}

export interface RoundtableDeliveryEnvelopeReplyTo {
  messageId: string | null;
  senderId: string | null;
}

/**
 * 结构化投递信封：只含来源事实与索引，与正文分离。
 * 字段命名稳定（`schemaVersion` 版本化），供 prompt 注入与审计回读。
 */
export interface RoundtableDeliveryEnvelope {
  schemaVersion: typeof ROUNDTABLE_DELIVERY_ENVELOPE_SCHEMA_VERSION;
  mode: RoundtableEnvelopeMode;
  roomId: string;
  roomTitle: string | null;
  messageId: string | null;
  seq: number;
  sender: RoundtableDeliveryEnvelopeSender;
  recipient: RoundtableDeliveryEnvelopeRecipient;
  replyTo: RoundtableDeliveryEnvelopeReplyTo | null;
  mentionedMemberIds: string[];
  mentionAll: boolean;
  whisperToMemberIds: string[] | null;
  toMemberIds: string[] | null;
  groupRules: string | null;
  then: string | null;
  inReplyTo: string | null;
  important: boolean;
}

export interface RoundtableDeliveryEnvelopeInput {
  roomId: string;
  roomTitle?: string | null;
  messageId?: string | null;
  seq?: number | null;
  senderKind: RoundtableEnvelopeSenderKind;
  senderId?: string | null;
  senderLabel: string;
  recipientId: string;
  recipientDisplayName?: string | null;
  recipientRoleLabel?: string | null;
  listenMode?: WakeListenMode | null;
  notificationLevel?: WakeNotificationLevel | null;
  replyToMessageId?: string | null;
  replyToSenderId?: string | null;
  mentionedMemberIds?: readonly string[] | null;
  mentionAll?: boolean;
  whisperToMemberIds?: readonly string[] | null;
  toMemberIds?: readonly string[] | null;
  groupRules?: string | null;
  then?: string | null;
  inReplyTo?: string | null;
  important?: boolean;
  mode?: RoundtableEnvelopeMode;
}

function optionalText(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() !== "" ? raw : null;
}

export function buildRoundtableDeliveryEnvelope(
  input: RoundtableDeliveryEnvelopeInput,
): RoundtableDeliveryEnvelope {
  const replyToMessageId = optionalText(input.replyToMessageId);
  const replyToSenderId = optionalText(input.replyToSenderId);
  const replyTo =
    replyToMessageId || replyToSenderId
      ? { messageId: replyToMessageId, senderId: replyToSenderId }
      : null;
  const seq =
    typeof input.seq === "number" && Number.isFinite(input.seq)
      ? Math.max(0, Math.trunc(input.seq))
      : 0;
  return {
    schemaVersion: ROUNDTABLE_DELIVERY_ENVELOPE_SCHEMA_VERSION,
    mode: input.mode === "notice" ? "notice" : "request",
    roomId: input.roomId,
    roomTitle: optionalText(input.roomTitle),
    messageId: optionalText(input.messageId),
    seq,
    sender: {
      kind: input.senderKind,
      id: optionalText(input.senderId),
      label: input.senderLabel,
    },
    recipient: {
      memberId: input.recipientId,
      displayName: optionalText(input.recipientDisplayName) ?? "",
      roleLabel: optionalText(input.recipientRoleLabel) ?? "",
      listenMode: input.listenMode === "passive" ? "passive" : "active",
      notificationLevel:
        input.notificationLevel === "important" ||
        input.notificationLevel === "none"
          ? input.notificationLevel
          : "all",
    },
    replyTo,
    mentionedMemberIds: toIdList(input.mentionedMemberIds),
    mentionAll: input.mentionAll === true,
    whisperToMemberIds: Array.isArray(input.whisperToMemberIds)
      ? toIdList(input.whisperToMemberIds)
      : null,
    toMemberIds: Array.isArray(input.toMemberIds)
      ? toIdList(input.toMemberIds)
      : null,
    groupRules: optionalText(input.groupRules),
    then: optionalText(input.then),
    inReplyTo: optionalText(input.inReplyTo),
    important: input.important === true,
  };
}

/** 系统告知信封：固定 `mode: "notice"`，非请求、不产生待办 / 工作项。 */
export function buildRoundtableNoticeEnvelope(
  input: Omit<RoundtableDeliveryEnvelopeInput, "mode">,
): RoundtableDeliveryEnvelope {
  return buildRoundtableDeliveryEnvelope({ ...input, mode: "notice" });
}

/** 只有 `mode: "request"` 才可触发收件人待办 / 工作项；`notice` 永不可执行。 */
export function isActionableRoundtableEnvelope(
  envelope: Pick<RoundtableDeliveryEnvelope, "mode">,
): boolean {
  return envelope.mode === "request";
}
