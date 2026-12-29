/**
 * R16 净室实现：圆桌席位监听档位、洪峰自动 passive 降级与数字员工群消息写侧校验（纯函数）。
 *
 * 只借结构与规则语义，独立命名重写，不复制参考实现。
 *
 * ## 规则
 *  - 席位监听档位：`listenMode` = passive | active（默认 active）；`notificationLevel` = all | important | none（默认 all）。
 *  - 洪峰自动降级：统计窗口内近期消息数达到阈值时，把 `active` 视作 `passive`
 *    （只降不升；`passive` 保持 `passive`）。唤醒谓词与只读预览都吃同一份降级后的花名册，
 *    因此「预览集合 === 唤醒集合」不被破坏。
 *  - 写侧 recipients-required：数字员工发出的群消息必须显式声明收件人
 *    （`toMemberIds` 数组；`[]` 表示仅告知不唤醒），缺失即拒；拒绝自唤醒
 *    （本人出现在收件人 / @ / 私语 / 回复目标中）；引用花名册外成员拒绝。
 */
import {
  selectWakeRecipientIds,
  type WakeListenMode,
  type WakeMemberKind,
  type WakeNotificationLevel,
  type WakeRosterMember,
} from "./wake-recipients.util";

export interface FloodDowngradePolicy {
  /** 窗口内消息数达到该阈值即把 active 视作 passive。 */
  threshold: number;
  /** 洪峰统计窗口（毫秒）。 */
  windowMs: number;
}

export const DEFAULT_FLOOD_DOWNGRADE_POLICY: FloodDowngradePolicy = {
  threshold: 20,
  windowMs: 60_000,
};

export function normalizeSeatListenMode(raw: unknown): WakeListenMode {
  return raw === "passive" ? "passive" : "active";
}

export function normalizeSeatNotificationLevel(
  raw: unknown,
): WakeNotificationLevel {
  if (raw === "important" || raw === "none") return raw;
  return "all";
}

export function resolveFloodPolicy(
  partial?: Partial<FloodDowngradePolicy> | null,
): FloodDowngradePolicy {
  const threshold =
    typeof partial?.threshold === "number" &&
    Number.isFinite(partial.threshold) &&
    partial.threshold > 0
      ? Math.trunc(partial.threshold)
      : DEFAULT_FLOOD_DOWNGRADE_POLICY.threshold;
  const windowMs =
    typeof partial?.windowMs === "number" &&
    Number.isFinite(partial.windowMs) &&
    partial.windowMs > 0
      ? Math.trunc(partial.windowMs)
      : DEFAULT_FLOOD_DOWNGRADE_POLICY.windowMs;
  return { threshold, windowMs };
}

/** 洪峰自动 passive 降级：只降不升（passive 保持 passive）。 */
export function resolveEffectiveListenMode(
  member: Pick<WakeRosterMember, "listenMode"> | null | undefined,
  recentMessageCount: number,
  policy?: Partial<FloodDowngradePolicy> | null,
): WakeListenMode {
  const base = normalizeSeatListenMode(member?.listenMode);
  if (base !== "active") return base;
  const resolved = resolveFloodPolicy(policy);
  const count =
    typeof recentMessageCount === "number" &&
    Number.isFinite(recentMessageCount)
      ? Math.max(0, Math.trunc(recentMessageCount))
      : 0;
  return count >= resolved.threshold ? "passive" : "active";
}

/** 对整份花名册应用洪峰降级（返回新数组，不改入参；其余字段透传）。 */
export function applyFloodDowngrade<T extends WakeRosterMember>(
  roster: readonly T[],
  recentMessageCount: number,
  policy?: Partial<FloodDowngradePolicy> | null,
): T[] {
  if (!Array.isArray(roster)) return [];
  return roster.map((m) => ({
    ...m,
    listenMode: resolveEffectiveListenMode(m, recentMessageCount, policy),
  }));
}

export type EmployeeGroupMessageViolationCode =
  "recipients_required" | "self_wake" | "unknown_recipient";

export interface EmployeeGroupMessageViolation {
  code: EmployeeGroupMessageViolationCode;
  detail: string;
}

export interface EmployeeGroupMessageInput {
  senderId: string;
  toMemberIds?: readonly string[] | null;
  mentionedMemberIds?: readonly string[] | null;
  whisperToMemberIds?: readonly string[] | null;
  replyToMemberId?: string | null;
  mentionAll?: boolean;
  important?: boolean;
}

export interface EmployeeGroupMessageAccepted {
  ok: true;
  toMemberIds: string[];
  wakeIds: string[];
}

export interface EmployeeGroupMessageRejected {
  ok: false;
  violation: EmployeeGroupMessageViolation;
}

export type EmployeeGroupMessageCheck =
  EmployeeGroupMessageAccepted | EmployeeGroupMessageRejected;

function normalizeIds(raw: readonly string[] | null | undefined): string[] {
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
 * 数字员工群消息写侧校验（纯函数）。
 *
 * - `toMemberIds` 必须是数组（`[]` = 仅告知不唤醒）；缺失即 `recipients_required`。
 * - 本人出现在收件人 / @ / 私语 / 回复目标中即 `self_wake`。
 * - 传入花名册时，引用花名册外成员即 `unknown_recipient`。
 * - 通过后 `wakeIds` 由同一 `selectWakeRecipients` 谓词计算（与预览同源）；
 *   未传花名册时以去重后的 `toMemberIds` 作为唤醒集合。
 */
export function validateEmployeeGroupMessage(
  input: EmployeeGroupMessageInput,
  roster?: readonly WakeRosterMember[] | null,
): EmployeeGroupMessageCheck {
  const senderId =
    typeof input?.senderId === "string" ? input.senderId.trim() : "";
  if (!Array.isArray(input?.toMemberIds)) {
    return {
      ok: false,
      violation: {
        code: "recipients_required",
        detail:
          "Employee group messages must declare toMemberIds explicitly (use [] for notice-only).",
      },
    };
  }
  const toMemberIds = normalizeIds(input.toMemberIds);
  const mentioned = normalizeIds(input.mentionedMemberIds);
  const whisper = normalizeIds(input.whisperToMemberIds);
  const replyTo =
    typeof input.replyToMemberId === "string"
      ? input.replyToMemberId.trim()
      : "";
  if (
    senderId &&
    (toMemberIds.includes(senderId) ||
      mentioned.includes(senderId) ||
      whisper.includes(senderId) ||
      replyTo === senderId)
  ) {
    return {
      ok: false,
      violation: {
        code: "self_wake",
        detail: "Employee group messages cannot target the sender itself.",
      },
    };
  }
  const hasRoster = Array.isArray(roster) && roster.length > 0;
  if (hasRoster) {
    const known = new Set(roster.map((m) => m.memberId));
    const referenced = [
      ...toMemberIds,
      ...mentioned,
      ...whisper,
      ...(replyTo ? [replyTo] : []),
    ];
    const unknown = referenced.find((id) => !known.has(id));
    if (unknown) {
      return {
        ok: false,
        violation: {
          code: "unknown_recipient",
          detail:
            "Employee group message references a member outside the roster.",
        },
      };
    }
  }
  const wakeIds = hasRoster
    ? selectWakeRecipientIds(
        {
          senderId,
          senderKind: "employee" satisfies WakeMemberKind,
          toMemberIds,
          mentionedMemberIds: mentioned,
          whisperToMemberIds: whisper,
          replyToMemberId: replyTo || null,
          mentionAll: input.mentionAll === true,
          important: input.important === true,
        },
        roster,
      )
    : [...toMemberIds];
  return { ok: true, toMemberIds, wakeIds };
}
