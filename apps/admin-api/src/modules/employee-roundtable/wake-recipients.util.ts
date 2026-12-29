/**
 * R16 净室实现：群聊单一唤醒谓词（纯函数，无 IO / 无时钟 / 无随机）。
 *
 * 只借结构与真值表思路，不复制代码；同一函数同时服务推送（push）与拉取（pull）
 * 两条路径——两边各自过滤会漂移，这里只有一处判据。
 *
 * ## 输入契约
 *
 * - `message`：一条群消息。显式定向信号为
 *   - `mentionedMemberIds`：显式 @ 的成员；
 *   - `mentionAll`：显式 @all（全体）；
 *   - `replyToMemberId`：回复某条消息的发送者；
 *   - `whisperToMemberIds`：私语收件人（仅这些人可见/可唤醒）；
 *   - `toMemberIds`：消息信封收件人。`undefined` = 未指定（普通群发）；
 *     `[]` = **仅告知不唤醒**（空收件人，硬截止）；非空 = 仅这些收件人可唤醒；
 *   - `important`：重要消息标记（供 `notification_level=important` 的成员判断）。
 * - `roster`：群成员。每人有 `kind`（human / employee）、`listenMode`
 *   （passive / active，缺省 passive）、`notificationLevel`（all / important / none，
 *   缺省 all）、`active`（缺省 true）。
 *
 * ## 真值表（按优先级）
 *
 * 1. 自发不唤醒：`memberId === senderId` 永不入选（即使 @自己 / 回复自己 / 收件人含自己）。
 * 2. 成员必须在花名册内且 `active !== false`；未知 id、禁用的成员一律不唤醒。
 * 3. `notificationLevel === "none"` 永不唤醒（静音优先于一切定向信号）。
 * 4. `whisperToMemberIds` 非空：仅私语收件人可唤醒（其余人连 @all 也不唤醒）。
 * 5. `toMemberIds` 为数组时：
 *    - 空数组 → 无人唤醒（仅告知）；
 *    - 非空 → 仅这些收件人可唤醒，且「被显式列入收件人」本身即定向唤醒。
 * 6. 显式定向（@、回复、@all、私语、非空 toMemberIds）优先于监听模式：
 *    passive 成员也会被唤醒。
 * 7. 非定向的普通群消息：
 *    - 发送方是员工（employee）→ 无人唤醒（员工群发必须显式收件人 / @ / 回复 / @all）；
 *    - 发送方是真人（human）→ 仅 `listenMode=active` 且
 *      （`notificationLevel=all`，或 `important && message.important === true`）的成员唤醒。
 *
 * 输出保持花名册顺序并按 memberId 去重（同一 id 只返回首个）。
 */

/** 成员的监听模式：passive 只听定向信号；active 还听普通群消息。 */
export type WakeListenMode = "passive" | "active";

/** 成员的通知档位：all 全部；important 仅重要/定向；none 静音不唤醒。 */
export type WakeNotificationLevel = "all" | "important" | "none";

/** 花名册成员类别（数字员工群发不得无故唤醒）。 */
export type WakeMemberKind = "human" | "employee";

/** 群成员（花名册条目）。 */
export interface WakeRosterMember {
  memberId: string;
  kind: WakeMemberKind;
  /** 缺省 passive。 */
  listenMode?: WakeListenMode | null;
  /** 缺省 all；none 表示静音。 */
  notificationLevel?: WakeNotificationLevel | null;
  /** 缺省 true；false 表示成员已停用/退群。 */
  active?: boolean;
}

/** 待判定的群消息。 */
export interface WakeMessage {
  senderId: string;
  senderKind: WakeMemberKind;
  mentionedMemberIds?: readonly string[] | null;
  mentionAll?: boolean;
  replyToMemberId?: string | null;
  whisperToMemberIds?: readonly string[] | null;
  /**
   * 信封收件人：
   *  - `undefined` / `null`：未指定（普通群发）；
   *  - `[]`：仅告知不唤醒（硬截止）；
   *  - 非空：仅这些成员可唤醒，且被列入本身即定向唤醒。
   */
  toMemberIds?: readonly string[] | null;
  important?: boolean;
}

function toIdSet(raw: readonly string[] | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (typeof item === "string" && item.trim() !== "") {
      out.add(item);
    }
  }
  return out;
}

function normalizeListenMode(
  raw: WakeListenMode | null | undefined,
): WakeListenMode {
  return raw === "active" ? "active" : "passive";
}

function normalizeNotificationLevel(
  raw: WakeNotificationLevel | null | undefined,
): WakeNotificationLevel {
  if (raw === "important" || raw === "none") return raw;
  return "all";
}

/**
 * 选出本次消息应被唤醒的群成员（push 目标集 === pull 目标集）。
 *
 * 纯函数：相同输入（含成员顺序）恒得相同输出；不修改入参。
 */
export function selectWakeRecipients<T extends WakeRosterMember>(
  message: WakeMessage,
  roster: readonly T[],
): T[] {
  if (!message || !Array.isArray(roster) || roster.length === 0) {
    return [];
  }
  const senderId = typeof message.senderId === "string" ? message.senderId : "";
  const senderKind: WakeMemberKind =
    message.senderKind === "employee" ? "employee" : "human";

  const mentionIds = toIdSet(message.mentionedMemberIds);
  const whisperIds = toIdSet(message.whisperToMemberIds);
  const toList = Array.isArray(message.toMemberIds)
    ? toIdSet(message.toMemberIds)
    : null;
  const mentionAll = message.mentionAll === true;
  const important = message.important === true;
  const replyToId =
    typeof message.replyToMemberId === "string" &&
    message.replyToMemberId.trim() !== ""
      ? message.replyToMemberId
      : null;

  // 规则 5：空收件人信封 = 仅告知不唤醒（硬截止，优先级高于 @/回复/@all）。
  if (message.toMemberIds !== undefined && message.toMemberIds !== null) {
    if (toList === null || toList.size === 0) {
      return [];
    }
  }
  // 规则 4：私语只对私语收件人生效；非空时其余人即使被 @all 也不唤醒。
  const whisperOnly = whisperIds.size > 0;

  const out: T[] = [];
  const seen = new Set<string>();
  for (const member of roster) {
    if (!member || typeof member.memberId !== "string") continue;
    const memberId = member.memberId;
    if (memberId.trim() === "" || seen.has(memberId)) continue;
    seen.add(memberId);

    // 规则 1：自发不唤醒。
    if (memberId === senderId) continue;
    // 规则 2：成员必须在册且启用。
    if (member.active === false) continue;
    // 规则 3：静音成员永不唤醒。
    const notification = normalizeNotificationLevel(member.notificationLevel);
    if (notification === "none") continue;

    // 规则 4：私语收件人限定。
    if (whisperOnly && !whisperIds.has(memberId)) continue;

    // 规则 5：非空收件人限定。
    const inToRecipients = toList !== null && toList.has(memberId);
    if (toList !== null && !inToRecipients) continue;

    // 规则 6：显式定向信号。
    const directed =
      whisperOnly ||
      inToRecipients ||
      mentionIds.has(memberId) ||
      replyToId === memberId ||
      mentionAll;
    if (directed) {
      out.push(member);
      continue;
    }

    // 规则 7：非定向普通群消息。
    if (senderKind === "employee") continue;
    if (normalizeListenMode(member.listenMode) !== "active") continue;
    if (notification === "all") {
      out.push(member);
      continue;
    }
    // notification === "important"
    if (important) {
      out.push(member);
    }
  }
  return out;
}

/** 便捷投影：只取成员 id（保持选择顺序）。 */
export function selectWakeRecipientIds(
  message: WakeMessage,
  roster: readonly WakeRosterMember[],
): string[] {
  return selectWakeRecipients(message, roster).map((m) => m.memberId);
}
