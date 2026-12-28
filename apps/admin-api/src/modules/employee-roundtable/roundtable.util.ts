import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  DEFAULT_ROUNDTABLE_MAX_ROUNDS,
  MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
  MAX_ROUNDTABLE_ROLE_LABEL_LENGTH,
  MAX_ROUNDTABLE_TITLE_LENGTH,
  MAX_ROUNDTABLE_TOPIC_LENGTH,
  MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
  ROUNDTABLE_MINUTES_SCHEMA_VERSION,
} from "./dto/roundtable.dto";
import type { RoundtableParticipant } from "./entities/roundtable-participant.entity";
import type {
  RoundtableDispatchStatus,
  RoundtableMinutes,
  RoundtableMinutesActionItem,
  RoundtableMinutesParticipantStat,
  RoundtableModeratorMode,
  RoundtableRoom,
} from "./entities/roundtable-room.entity";
import type {
  RoundtableTurn,
  RoundtableTurnStance,
} from "./entities/roundtable-turn.entity";

/** Minimal participant projection required by pure routing functions. */
export interface ParticipantRoutingTarget {
  employeeId: string;
  displayName: string;
  roleLabel: string;
  sortOrder: number;
}

/** Room projection accepted by `synthesizeRoundtableMinutes`. */
export type RoundtableMinutesRoomInput = Pick<
  RoundtableRoom,
  "id" | "title" | "topic" | "moderatorMode" | "currentRound" | "maxRounds"
>;

/** Participant projection accepted by `synthesizeRoundtableMinutes`. */
export type RoundtableMinutesParticipantInput = Pick<
  RoundtableParticipant,
  | "employeeId"
  | "displayName"
  | "roleLabel"
  | "dispatchStatus"
  | "lastLatencyMs"
  | "turnCount"
  | "sortOrder"
> & { id?: string; createdAt?: Date | string };

/** Turn projection accepted by `synthesizeRoundtableMinutes`. */
export type RoundtableMinutesTurnInput = Pick<
  RoundtableTurn,
  | "id"
  | "roundNo"
  | "speakerType"
  | "employeeId"
  | "speakerLabel"
  | "content"
  | "stance"
  | "createdAt"
>;

/** Context passed into the deterministic specialist fallback generator. */
export interface SpecialistFallbackContext {
  room: Pick<
    RoundtableRoom,
    "title" | "topic" | "moderatorMode" | "currentRound" | "maxRounds"
  >;
  participant: ParticipantRoutingTarget;
  transcript: ReadonlyArray<
    Pick<
      RoundtableTurn,
      "roundNo" | "speakerType" | "speakerLabel" | "content" | "stance"
    >
  >;
  latestHumanMessage: string;
  roundNo: number;
  targetIndex: number;
  targetCount: number;
}

/** Deterministic specialist reply output. */
export interface GeneratedSpecialistReply {
  content: string;
  stance: RoundtableTurnStance;
}

const RISK_SIGNAL_RE =
  /\b(risk|blocker|rollback|outage|incident|cve|vulnerability|breach|timeout|deadlock|latency|failover|regression|downtime|degrad\w*|corrupt\w*|leak|exposure|blast radius|single point)\b|风险|阻塞|回滚|故障|漏洞|超时|延迟|降级|单点|隐患|中断/i;

const ACTION_SIGNAL_RE =
  /\b(action|next step|mitigate|verify|rollback|canary|patch|monitor|audit|enforce|rotate|isolate|gate|runbook|checklist|alert|test|benchmark|throttle|cap|freeze)\b|建议|执行|验证|监控|修复|回滚|灰度|演练|隔离|限流|核查|阻断|切换/i;

const HIGH_PRIORITY_SIGNAL_RE =
  /\b(sev1|p0|critical|urgent|blocker|security|vulnerability|rollback|outage|data loss|breach|immediate)\b|高危|紧急|阻塞|安全|回滚|故障|立刻|立即/i;

const SUPPORT_SIGNAL_RE =
  /\b(approve|approved|agree|aligned|ready|greenlight|support|proceed|safe to ship|acceptable|confirmed)\b|同意|赞成|通过|就绪|可行|支持|放行/i;

const CONCERN_SIGNAL_RE =
  /\b(concern|blocker|hold|veto|reject|unsafe|risk|warning|caution|cannot ship|fail|failing|degraded)\b|担忧|反对|风险|阻塞|不可行|警告|谨慎|失败/i;

/** Strips ASCII control characters cleanly without control-character regexes. */
export function stripControlChars(
  input: string,
  opts: { preserveNewlines?: boolean } = {},
): string {
  const preserveNewlines = opts.preserveNewlines === true;
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 0x7f) {
      if (!preserveNewlines) out += " ";
      continue;
    }
    if (code < 0x20) {
      if (preserveNewlines && (code === 0x0a || code === 0x09)) {
        out += input[i];
      } else if (preserveNewlines && code === 0x0d) {
        if (input.charCodeAt(i + 1) !== 0x0a) {
          out += "\n";
        }
      } else if (!preserveNewlines) {
        out += " ";
      }
      continue;
    }
    out += input[i];
  }
  return out;
}

/** Scrubs secrets BEFORE truncation for single-line text fields. */
export function scrubSingleLineText(raw: string, maxLength: number): string {
  const cleaned = stripControlChars(raw, { preserveNewlines: false })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return sanitizeSecrets(cleaned, { maxLength }).trim();
}

/** Scrubs secrets BEFORE truncation for multi-line operational text fields. */
export function scrubMultiLineText(raw: string, maxLength: number): string {
  const cleaned = stripControlChars(raw, { preserveNewlines: true }).trim();
  if (!cleaned) return "";
  return sanitizeSecrets(cleaned, { maxLength }).trim();
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIsoString(value: Date | string | null | undefined): string {
  const ms = toTimestampMs(value);
  return new Date(ms).toISOString();
}

/** Deterministic comparator for roundtable participants (`sortOrder ASC`). */
export function compareParticipantsDeterministically<
  T extends Pick<RoundtableParticipant, "sortOrder" | "employeeId"> & {
    createdAt?: Date | string;
    id?: string;
  },
>(a: T, b: T): number {
  const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
  if (orderDiff !== 0) return orderDiff;
  const createdDiff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  const empDiff = String(a.employeeId ?? "").localeCompare(
    String(b.employeeId ?? ""),
  );
  if (empDiff !== 0) return empDiff;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

/** Deterministic chronological comparator for roundtable turns. */
export function compareTurnsChronologically<
  T extends Pick<RoundtableTurn, "roundNo" | "createdAt" | "id">,
>(a: T, b: T): number {
  const roundDiff = (a.roundNo ?? 0) - (b.roundNo ?? 0);
  if (roundDiff !== 0) return roundDiff;
  const createdDiff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[a-zA-Z0-9_-]/.test(ch);
}

function isPrecededByEmailChar(content: string, atIndex: number): boolean {
  if (atIndex <= 0) return false;
  const prev = content[atIndex - 1];
  return /[a-zA-Z0-9._%+-]/.test(prev);
}

/**
 * Extracts `@mentioned` participant employee IDs from message content.
 *
 * Matches (case-insensitive, longest candidate first):
 *  - `@<employeeId>`
 *  - `@"<displayName>"` or `@"<roleLabel>"`
 *  - `@<displayName>` or `@<roleLabel>`
 *
 * Ignores email addresses (e.g. `ops@example.com`). Returns unique `employeeId`s
 * in order of first mention appearance.
 */
export function extractMentionedParticipants(
  content: string,
  participants: readonly ParticipantRoutingTarget[],
): string[] {
  if (!content || participants.length === 0) return [];

  const sortedParticipants = [...participants].sort(
    compareParticipantsDeterministically,
  );

  interface MatchCandidate {
    tokenLower: string;
    employeeId: string;
  }

  const candidates: MatchCandidate[] = [];
  for (const p of sortedParticipants) {
    const tokens = [p.employeeId, p.displayName, p.roleLabel]
      .map((t) => (typeof t === "string" ? t.trim() : ""))
      .filter((t) => t.length > 0);
    for (const token of tokens) {
      candidates.push({
        tokenLower: token.toLowerCase(),
        employeeId: p.employeeId,
      });
    }
  }
  // Longest token first prevents `@SRE` from shadowing `@SRE Lead`.
  candidates.sort((a, b) => b.tokenLower.length - a.tokenLower.length);

  const lower = content.toLowerCase();
  const matched: string[] = [];
  const seen = new Set<string>();

  let pos = 0;
  while (pos < lower.length) {
    const atIdx = lower.indexOf("@", pos);
    if (atIdx < 0) break;
    pos = atIdx + 1;

    if (isPrecededByEmailChar(content, atIdx)) {
      continue;
    }

    const quoted = lower[atIdx + 1] === '"';
    const sliceStart = quoted ? atIdx + 2 : atIdx + 1;

    for (const candidate of candidates) {
      if (!lower.startsWith(candidate.tokenLower, sliceStart)) continue;
      const afterIdx = sliceStart + candidate.tokenLower.length;
      if (quoted) {
        if (lower[afterIdx] !== '"') continue;
      } else {
        const nextChar = content[afterIdx];
        // Enforce boundary for ASCII alphanumerics so `@sre` doesn't match `@sre2`
        const lastTokenChar =
          candidate.tokenLower[candidate.tokenLower.length - 1];
        if (
          /[a-zA-Z0-9_-]/.test(lastTokenChar) &&
          !isWordBoundaryChar(nextChar)
        ) {
          continue;
        }
      }

      if (!seen.has(candidate.employeeId)) {
        seen.add(candidate.employeeId);
        matched.push(candidate.employeeId);
      }
      pos = quoted ? afterIdx + 1 : afterIdx;
      break;
    }
  }

  return matched;
}

/**
 * Selects which seated digital employees should respond in the upcoming turn,
 * enforcing the bounded `currentRound < maxRounds` invariant.
 *
 * Modes:
 *  - `mention`: dispatches explicitly `@mentioned` participants (in mention
 *    order). If no participant was mentioned, falls back to a single lead
 *    participant (`sorted[currentRound % sorted.length]`) so the room stays
 *    responsive without broadcasting to every specialist.
 *  - `round_robin`: strict deterministic single-speaker rotation
 *    (`sorted[currentRound % sorted.length]`).
 *  - `debate`: bounded multi-perspective panel dispatch across all seated
 *    participants (rotating starting speaker by `currentRound % sorted.length`,
 *    prioritizing any explicitly mentioned participants first).
 */
export function selectDispatchTargets<T extends ParticipantRoutingTarget>(
  mode: RoundtableModeratorMode,
  participants: readonly T[],
  mentionedIds: readonly string[],
  currentRound: number,
  maxRounds = DEFAULT_ROUNDTABLE_MAX_ROUNDS,
): T[] {
  if (!Array.isArray(participants) || participants.length === 0) {
    return [];
  }
  const safeCurrent = Number.isInteger(currentRound) ? currentRound : 0;
  const safeMax = Number.isInteger(maxRounds) ? maxRounds : 0;
  if (safeCurrent < 0 || safeMax <= 0 || safeCurrent >= safeMax) {
    return [];
  }

  const sorted = [...participants].sort(compareParticipantsDeterministically);
  const byEmployeeId = new Map<string, T>();
  for (const p of sorted) {
    if (!byEmployeeId.has(p.employeeId)) {
      byEmployeeId.set(p.employeeId, p);
    }
  }

  const validMentioned: T[] = [];
  const mentionedSet = new Set<string>();
  for (const id of mentionedIds ?? []) {
    const match = byEmployeeId.get(id);
    if (match && !mentionedSet.has(match.employeeId)) {
      mentionedSet.add(match.employeeId);
      validMentioned.push(match);
    }
  }

  const startIdx = safeCurrent % sorted.length;

  if (mode === "mention") {
    if (validMentioned.length > 0) {
      return validMentioned;
    }
    return [sorted[startIdx]];
  }

  if (mode === "round_robin") {
    return [sorted[startIdx]];
  }

  // `debate`: rotated full-panel dispatch bounded by `currentRound < maxRounds`
  const rotated = [...sorted.slice(startIdx), ...sorted.slice(0, startIdx)];
  if (validMentioned.length === 0) {
    return rotated;
  }
  const rest = rotated.filter((p) => !mentionedSet.has(p.employeeId));
  return [...validMentioned, ...rest];
}

/**
 * Generates a grounded, deterministic specialist turn strictly from shared
 * roundtable context (zero private memory access) for air-gapped or AI-offline
 * deployments and unit tests.
 */
export function synthesizeDeterministicSpecialistReply(
  ctx: SpecialistFallbackContext,
): GeneratedSpecialistReply {
  const roleLabel =
    scrubSingleLineText(
      ctx.participant.roleLabel,
      MAX_ROUNDTABLE_ROLE_LABEL_LENGTH,
    ) || "Specialist";
  const displayName =
    scrubSingleLineText(
      ctx.participant.displayName,
      MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
    ) || roleLabel;
  const topicSnippet = scrubSingleLineText(ctx.room.topic, 160) || "scope";
  const promptSnippet =
    scrubSingleLineText(ctx.latestHumanMessage, 200) || topicSnippet;
  const roleLower = `${roleLabel} ${displayName}`.toLowerCase();
  const combinedSignal = `${ctx.room.topic} ${ctx.latestHumanMessage}`;

  let stance: RoundtableTurnStance;
  if (ctx.room.moderatorMode === "debate" && ctx.targetCount >= 2) {
    if (ctx.targetIndex === 0) {
      stance = "proposal";
    } else if (ctx.targetIndex === 1) {
      stance = "concern";
    } else if (ctx.targetIndex % 2 === 0) {
      stance = "support";
    } else {
      stance = "proposal";
    }
  } else if (CONCERN_SIGNAL_RE.test(ctx.latestHumanMessage)) {
    stance = "concern";
  } else if (SUPPORT_SIGNAL_RE.test(ctx.latestHumanMessage)) {
    stance = "support";
  } else if (
    /(security|secops|audit|risk|compliance|安全|风控|审计)/i.test(roleLower) &&
    RISK_SIGNAL_RE.test(combinedSignal)
  ) {
    stance = "concern";
  } else {
    stance = "proposal";
  }

  let focusArea = "change readiness, verification gates, and rollback safety";
  let concreteAction =
    "run a bounded canary check with explicit rollback triggers and post-change verification";

  if (/(security|secops|audit|compliance|安全|审计)/i.test(roleLower)) {
    focusArea =
      "least-privilege blast radius, credential hygiene, and auditability";
    concreteAction =
      "verify permission scope boundaries, confirm secret scrubbing, and log an auditable approval gate before rollout";
  } else if (
    /(sre|ops|reliability|infra|incident|运维|稳定性)/i.test(roleLower)
  ) {
    focusArea = "SLO error budget, failover path, and rapid rollback readiness";
    concreteAction =
      "pin health-check thresholds, stage automated rollback triggers, and monitor latency/error-rate burn during rollout";
  } else if (/(dba|database|storage|data|数据库|存储)/i.test(roleLower)) {
    focusArea = "schema compatibility, lock contention, and data integrity";
    concreteAction =
      "validate backward-compatible DDL execution, verify backup snapshot recency, and inspect query lock impact";
  } else if (/(qa|release|test|verify|发布|测试)/i.test(roleLower)) {
    focusArea = "regression coverage, smoke assertions, and release sign-off";
    concreteAction =
      "execute targeted smoke assertions against critical paths and record pass/fail evidence prior to promotion";
  }

  const priorCount = ctx.transcript.filter(
    (t) => t.speakerType === "employee",
  ).length;
  const continuityClause =
    priorCount > 0
      ? `Building on ${priorCount} prior specialist turn(s) in this room, `
      : "";

  const stanceClause =
    stance === "concern"
      ? `Risk & Concern (${roleLabel}): potential operational risk around ${focusArea} requires mitigation before proceeding.`
      : stance === "support"
        ? `Assessment (${roleLabel}): aligned with the current plan given guardrails on ${focusArea}.`
        : `Proposal (${roleLabel}): prioritize ${focusArea} for "${promptSnippet}".`;

  const rawReply =
    `[Round ${ctx.roundNo}/${ctx.room.maxRounds} · ${displayName}] ${continuityClause}${stanceClause} ` +
    `Action: ${concreteAction} (topic: ${topicSnippet}).`;

  return {
    content: scrubMultiLineText(rawReply, MAX_ROUNDTABLE_TURN_CONTENT_LENGTH),
    stance,
  };
}

function extractConciseSentence(raw: string, maxLength = 220): string {
  const scrubbed = scrubSingleLineText(raw, maxLength * 2);
  if (!scrubbed) return "";
  const firstBreak = scrubbed.search(/(?<=[.!?。！？])\s+/);
  const candidate =
    firstBreak > 24 && firstBreak <= maxLength
      ? scrubbed.slice(0, firstBreak).trim()
      : scrubbed;
  return scrubSingleLineText(candidate, maxLength);
}

function escapeMarkdownTableCell(raw: string): string {
  return scrubSingleLineText(raw, 240).replace(/\|/g, "\\|");
}

function normalizeDispatchStatus(
  status: string | null | undefined,
): RoundtableDispatchStatus {
  if (
    status === "idle" ||
    status === "queued" ||
    status === "speaking" ||
    status === "replied" ||
    status === "failed"
  ) {
    return status;
  }
  return "idle";
}

/**
 * Pure deterministic synthesizer for structured Roundtable Decision Minutes.
 *
 * Guarantees:
 *  - Deterministic ordering & stable action-item IDs;
 *  - Every string field and the rendered Markdown are scrubbed via
 *    `sanitizeSecrets` BEFORE hashing;
 *  - `contentSha256` equals SHA-256 hex of UTF-8 `markdown`;
 *  - `scrubbed` is always `true`.
 */
export function synthesizeRoundtableMinutes(
  room: RoundtableMinutesRoomInput,
  participants: readonly RoundtableMinutesParticipantInput[],
  turns: readonly RoundtableMinutesTurnInput[],
  opts: { generatedAt?: Date | string } = {},
): RoundtableMinutes {
  const generatedAt = toIsoString(opts.generatedAt ?? new Date());
  const title =
    scrubSingleLineText(room.title, MAX_ROUNDTABLE_TITLE_LENGTH) ||
    "Untitled Roundtable";
  const topic =
    scrubMultiLineText(room.topic, MAX_ROUNDTABLE_TOPIC_LENGTH) || title;

  const sortedParticipants = [...participants].sort(
    compareParticipantsDeterministically,
  );
  const sortedTurns = [...turns].sort(compareTurnsChronologically);

  const participantByEmployeeId = new Map<
    string,
    RoundtableMinutesParticipantInput
  >();
  for (const p of sortedParticipants) {
    participantByEmployeeId.set(p.employeeId, p);
  }

  const stanceCountsByEmployee = new Map<
    string,
    {
      turns: number;
      support: number;
      concern: number;
      proposal: number;
      neutral: number;
    }
  >();
  for (const p of sortedParticipants) {
    stanceCountsByEmployee.set(p.employeeId, {
      turns: 0,
      support: 0,
      concern: 0,
      proposal: 0,
      neutral: 0,
    });
  }

  const consensus: string[] = [];
  const consensusSet = new Set<string>();
  const dissents: string[] = [];
  const dissentSet = new Set<string>();
  const risks: string[] = [];
  const riskSet = new Set<string>();
  const actionItems: RoundtableMinutesActionItem[] = [];
  const actionKeySet = new Set<string>();

  const pushUnique = (target: string[], seen: Set<string>, item: string) => {
    const clean = scrubSingleLineText(item, 280);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      target.push(clean);
    }
  };

  for (const turn of sortedTurns) {
    const speakerLabel =
      scrubSingleLineText(
        turn.speakerLabel,
        MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
      ) || turn.speakerType;
    const cleanContent = scrubMultiLineText(
      turn.content,
      MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
    );
    if (!cleanContent) continue;

    const stance: RoundtableTurnStance = turn.stance ?? "neutral";

    if (turn.speakerType === "employee" && turn.employeeId) {
      const stats = stanceCountsByEmployee.get(turn.employeeId);
      if (stats) {
        stats.turns += 1;
        stats[stance] += 1;
      }
    }

    if (turn.speakerType === "moderator" && turn.roundNo === 0) {
      continue;
    }

    const concise = extractConciseSentence(cleanContent, 220);
    const attributed = `[R${turn.roundNo} · ${speakerLabel}] ${concise}`;

    if (stance === "support") {
      pushUnique(consensus, consensusSet, attributed);
    } else if (stance === "concern") {
      pushUnique(dissents, dissentSet, attributed);
      pushUnique(risks, riskSet, attributed);
    } else if (
      turn.speakerType === "employee" &&
      stance === "proposal" &&
      !CONCERN_SIGNAL_RE.test(cleanContent)
    ) {
      pushUnique(consensus, consensusSet, attributed);
    }

    if (stance !== "concern" && RISK_SIGNAL_RE.test(cleanContent)) {
      pushUnique(risks, riskSet, attributed);
    }

    const isActionableTurn =
      stance === "proposal" ||
      (turn.speakerType !== "moderator" && ACTION_SIGNAL_RE.test(cleanContent));

    if (isActionableTurn) {
      const actionMatch = cleanContent.match(
        /(?:action|next step|建议|执行)\s*[:：]\s*([^\n]+)/i,
      );
      const rawActionTitle = actionMatch
        ? actionMatch[1]
        : extractConciseSentence(cleanContent, 200);
      const actionTitle = scrubSingleLineText(rawActionTitle, 200);
      const actionKey = actionTitle.toLowerCase();
      if (actionTitle && !actionKeySet.has(actionKey)) {
        actionKeySet.add(actionKey);
        const priority: "high" | "medium" | "low" =
          stance === "concern" || HIGH_PRIORITY_SIGNAL_RE.test(cleanContent)
            ? "high"
            : stance === "proposal"
              ? "medium"
              : "low";
        const owner = turn.employeeId
          ? participantByEmployeeId.get(turn.employeeId)
          : undefined;
        actionItems.push({
          id: `act-${actionItems.length + 1}`,
          title: actionTitle,
          ownerEmployeeId: owner?.employeeId ?? turn.employeeId ?? null,
          ownerLabel: owner
            ? scrubSingleLineText(
                `${owner.displayName} (${owner.roleLabel})`,
                160,
              )
            : speakerLabel,
          priority,
          sourceTurnId: turn.id ?? null,
        });
      }
    }
  }

  const participantStats: RoundtableMinutesParticipantStat[] =
    sortedParticipants.map((p) => {
      const observed = stanceCountsByEmployee.get(p.employeeId);
      const observedTurns = observed?.turns ?? 0;
      return {
        employeeId: p.employeeId,
        displayName:
          scrubSingleLineText(
            p.displayName,
            MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
          ) || p.employeeId,
        roleLabel:
          scrubSingleLineText(p.roleLabel, MAX_ROUNDTABLE_ROLE_LABEL_LENGTH) ||
          "Specialist",
        turnCount: Math.max(p.turnCount ?? 0, observedTurns),
        dispatchStatus: normalizeDispatchStatus(p.dispatchStatus),
        lastLatencyMs:
          typeof p.lastLatencyMs === "number" && p.lastLatencyMs >= 0
            ? Math.round(p.lastLatencyMs)
            : null,
        stances: {
          support: observed?.support ?? 0,
          concern: observed?.concern ?? 0,
          proposal: observed?.proposal ?? 0,
          neutral: observed?.neutral ?? 0,
        },
      };
    });

  const nonOpeningTurnCount = sortedTurns.filter(
    (t) => !(t.speakerType === "moderator" && t.roundNo === 0),
  ).length;
  const roundsCompleted = Math.max(
    room.currentRound ?? 0,
    ...sortedTurns.map((t) => t.roundNo ?? 0),
    0,
  );

  const summary = scrubSingleLineText(
    `Roundtable "${title}" (${room.moderatorMode} mode) completed ${roundsCompleted} round(s) ` +
      `with ${participantStats.length} digital employee(s) and ${nonOpeningTurnCount} discussion turn(s); ` +
      `captured ${consensus.length} consensus point(s), ${dissents.length} dissent(s), ` +
      `${risks.length} risk(s), and ${actionItems.length} action item(s).`,
    600,
  );

  const mdLines: string[] = [
    `# Roundtable Decision Minutes: ${title}`,
    "",
    `- **Room ID**: \`${room.id}\``,
    `- **Topic**: ${topic.replace(/\n+/g, " ")}`,
    `- **Moderator Mode**: \`${room.moderatorMode}\``,
    `- **Rounds Completed**: ${roundsCompleted} / ${room.maxRounds}`,
    `- **Generated At**: ${generatedAt}`,
    `- **Secret Scrubbed**: true`,
    "",
    "## Executive Summary",
    "",
    summary,
    "",
    "## Consensus",
    "",
    ...(consensus.length > 0
      ? consensus.map((line) => `- ${line}`)
      : ["- None recorded."]),
    "",
    "## Dissents & Open Trade-offs",
    "",
    ...(dissents.length > 0
      ? dissents.map((line) => `- ${line}`)
      : ["- None recorded."]),
    "",
    "## Identified Risks",
    "",
    ...(risks.length > 0
      ? risks.map((line) => `- ${line}`)
      : ["- None recorded."]),
    "",
    "## Action Items",
    "",
    ...(actionItems.length > 0
      ? [
          "| ID | Priority | Owner | Action |",
          "| --- | --- | --- | --- |",
          ...actionItems.map(
            (item) =>
              `| ${escapeMarkdownTableCell(item.id)} | ${item.priority} | ${escapeMarkdownTableCell(item.ownerLabel)} | ${escapeMarkdownTableCell(item.title)} |`,
          ),
        ]
      : ["- None recorded."]),
    "",
    "## Participant Telemetry",
    "",
    "| Participant | Role | Turns | Dispatch Status | Last Latency (ms) | Stances (S/C/P/N) |",
    "| --- | --- | ---: | --- | ---: | --- |",
    ...participantStats.map(
      (stat) =>
        `| ${escapeMarkdownTableCell(stat.displayName)} | ${escapeMarkdownTableCell(stat.roleLabel)} | ${stat.turnCount} | ${stat.dispatchStatus} | ${stat.lastLatencyMs ?? "—"} | ${stat.stances.support}/${stat.stances.concern}/${stat.stances.proposal}/${stat.stances.neutral} |`,
    ),
    "",
  ];

  // Final defense-in-depth scrub across the rendered Markdown BEFORE hashing
  const markdown = sanitizeSecrets(mdLines.join("\n"));
  const contentSha256 = createHash("sha256")
    .update(markdown, "utf8")
    .digest("hex");

  return {
    schemaVersion: ROUNDTABLE_MINUTES_SCHEMA_VERSION,
    roomId: room.id,
    title,
    topic,
    moderatorMode: room.moderatorMode,
    roundsCompleted,
    generatedAt,
    summary,
    consensus,
    dissents,
    risks,
    actionItems,
    participantStats,
    markdown,
    contentSha256,
    scrubbed: true,
  };
}
