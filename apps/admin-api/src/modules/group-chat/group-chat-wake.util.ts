/**
 * Wave 62 群聊唤醒/预览/可见性纯函数（无 IO / 无时钟 / 无随机）。
 *
 * 复用 employee-roundtable 的既有纯函数：
 *  - `selectWakeRecipients`（唯一唤醒谓词，push 集 === pull 集）；
 *  - `previewRoundtableRecipients`（只读受众预览，直接调用同一谓词）；
 *  - `resolveEffectiveListenMode`（洪峰窗口内 active → passive 只降不升）。
 *
 * roster 的 `memberId` 即群成员 `memberKey`（`user:<id>` | `employee:<uuid>`）。
 */
import {
  previewRoundtableRecipients,
  type RoundtableRecipientPreview,
  type RoundtableRosterMember,
} from "../employee-roundtable/roundtable-delivery-envelope";
import {
  normalizeSeatNotificationLevel,
  normalizeSeatListenMode,
  resolveEffectiveListenMode,
  type FloodDowngradePolicy,
} from "../employee-roundtable/seat-listening.util";
import {
  selectWakeRecipients,
  type WakeListenMode,
  type WakeMemberKind,
  type WakeMessage,
  type WakeNotificationLevel,
} from "../employee-roundtable/wake-recipients.util";

/** 群成员（持久化行 / 输入的公共投影形状）。 */
export interface GroupRosterInput {
  memberKey: string;
  memberType: WakeMemberKind;
  displayName?: string | null;
  roleLabel?: string | null;
  listenMode?: WakeListenMode | null;
  notificationLevel?: WakeNotificationLevel | null;
  active?: boolean;
  sortOrder?: number | null;
}

/** 用于唤醒/预览的花名册成员（与 RoundtableRosterMember 同形 + memberKey）。 */
export interface GroupRosterMember extends RoundtableRosterMember {
  memberKey: string;
  memberType: WakeMemberKind;
}

/**
 * 把群成员投影为花名册，并按近期消息数应用洪峰降级（active → passive）。
 * 返回新数组，不改入参；重复 memberKey 只保留首个。
 */
export function buildGroupRoster(
  members: readonly GroupRosterInput[],
  recentMessageCount: number,
  policy?: Partial<FloodDowngradePolicy> | null,
): GroupRosterMember[] {
  if (!Array.isArray(members)) return [];
  const out: GroupRosterMember[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < members.length; index += 1) {
    const m = members[index];
    if (!m || typeof m.memberKey !== "string") continue;
    const memberKey = m.memberKey.trim();
    if (!memberKey || seen.has(memberKey)) continue;
    seen.add(memberKey);
    const rawListen = normalizeSeatListenMode(m.listenMode);
    const effectiveListen = resolveEffectiveListenMode(
      { listenMode: rawListen },
      recentMessageCount,
      policy,
    );
    out.push({
      memberId: memberKey,
      memberKey,
      memberType: m.memberType === "employee" ? "employee" : "human",
      kind: m.memberType === "employee" ? "employee" : "human",
      listenMode: effectiveListen,
      notificationLevel: normalizeSeatNotificationLevel(m.notificationLevel),
      active: m.active !== false,
      displayName: typeof m.displayName === "string" ? m.displayName : "",
      roleLabel: typeof m.roleLabel === "string" ? m.roleLabel : "",
      sortOrder: typeof m.sortOrder === "number" ? m.sortOrder : index,
    });
  }
  return out;
}

/** 只读受众预览结果（对外 DTO 形状）。 */
export interface GroupRecipientPreviewView {
  directed: boolean;
  everyone: boolean;
  recipientIds: string[];
  activeIds: string[];
  blockedCount: number;
  incomplete: boolean;
  unknownMemberKeys: string[];
}

/** 把圆桌预览结果映射成群聊预览形状（字段名 unknownMemberIds → unknownMemberKeys）。 */
export function toGroupRecipientPreview(
  preview: RoundtableRecipientPreview,
): GroupRecipientPreviewView {
  return {
    directed: preview.directed === true,
    everyone: preview.everyone === true,
    recipientIds: [...preview.recipientIds],
    activeIds: Array.isArray(preview.activeIds) ? [...preview.activeIds] : [],
    blockedCount: preview.blockedCount,
    incomplete: preview.incomplete === true,
    unknownMemberKeys: [...preview.unknownMemberIds],
  };
}

export interface GroupRecipientResolution {
  /** 谓词选中的全部唤醒对象（human + employee，按花名册顺序去重）。 */
  wakeKeys: string[];
  /** 仅 employee 子集（驱动回帖）。 */
  employeeWakeKeys: string[];
  /** 与 wakeKeys 同源的只读预览。 */
  preview: GroupRecipientPreviewView;
}

/**
 * 计算一条群消息的唤醒集合 + 受众预览（同一份 roster、同一个谓词）。
 * preview.recipientIds 与 wakeKeys 恒等。
 */
export function resolveGroupRecipients(
  message: WakeMessage,
  roster: readonly GroupRosterMember[],
): GroupRecipientResolution {
  const safeRoster = Array.isArray(roster) ? roster : [];
  const wake = selectWakeRecipients(message, safeRoster);
  const wakeKeys = wake.map((m) => m.memberId);
  const preview = previewRoundtableRecipients(safeRoster, {
    senderId: message.senderId,
    senderKind: message.senderKind,
    mentionedMemberIds: message.mentionedMemberIds ?? null,
    mentionAll: message.mentionAll === true,
    replyToMemberId: message.replyToMemberId ?? null,
    whisperToMemberIds: message.whisperToMemberIds ?? null,
    toMemberIds: message.toMemberIds ?? null,
    important: message.important === true,
  });
  const employeeWakeKeys = wake
    .filter((m) => m.memberType === "employee")
    .map((m) => m.memberId);
  return {
    wakeKeys,
    employeeWakeKeys,
    preview: toGroupRecipientPreview(preview),
  };
}

/** 私语可见性：非私语消息人人可见；私语消息仅 sender 与列出的收件人可见。 */
export function isGroupMessageVisibleTo(
  message: {
    senderKey: string;
    whisperToMemberKeys?: readonly string[] | null;
  },
  memberKey: string,
): boolean {
  const whisper = Array.isArray(message.whisperToMemberKeys)
    ? message.whisperToMemberKeys
    : [];
  if (whisper.length === 0) return true;
  return message.senderKey === memberKey || whisper.includes(memberKey);
}

/** 当前成员未读数：可见、非本人发送、seq > lastReadSeq。 */
export function countGroupUnreadForMember(
  messages: readonly {
    seq: number;
    senderKey: string;
    whisperToMemberKeys?: readonly string[] | null;
  }[],
  memberKey: string,
  lastReadSeq: number,
): number {
  if (!Array.isArray(messages)) return 0;
  const floor =
    typeof lastReadSeq === "number" && Number.isFinite(lastReadSeq)
      ? lastReadSeq
      : 0;
  let count = 0;
  for (const m of messages) {
    if (!m || typeof m.seq !== "number") continue;
    if (m.seq <= floor) continue;
    if (m.senderKey === memberKey) continue;
    if (!isGroupMessageVisibleTo(m, memberKey)) continue;
    count += 1;
  }
  return count;
}
