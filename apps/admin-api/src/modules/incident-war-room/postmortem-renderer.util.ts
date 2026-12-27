import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  INCIDENT_POSTMORTEM_SCHEMA_VERSION,
  MAX_ACTION_ITEM_OWNER_NOTE_LENGTH,
  MAX_ACTION_ITEM_TARGET_REF_LENGTH,
  MAX_ACTION_ITEM_TITLE_LENGTH,
  MAX_EVENT_DETAIL_LENGTH,
  MAX_EVENT_SOURCE_REF_LENGTH,
  MAX_EVENT_TITLE_LENGTH,
  MAX_WAR_ROOM_SUMMARY_LENGTH,
  MAX_WAR_ROOM_TITLE_LENGTH,
  type IncidentActionItemDto,
  type IncidentPostmortemExportDto,
  type IncidentPostmortemJsonDto,
  type PostmortemTimelineEntryDto,
} from "./dto/incident-war-room.dto";
import type {
  IncidentActionItem,
  IncidentWarRoom,
} from "./entities/incident-war-room.entity";
import type { IncidentWarRoomEvent } from "./entities/incident-war-room-event.entity";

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
        // Normalize CRLF/CR to LF cleanly without duplicating newlines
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

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Deterministic chronological comparator for war-room timeline events. */
export function compareWarRoomEventsChronologically(
  a: Pick<IncidentWarRoomEvent, "id" | "occurredAt" | "createdAt">,
  b: Pick<IncidentWarRoomEvent, "id" | "occurredAt" | "createdAt">,
): number {
  const occDiff = toTimestampMs(a.occurredAt) - toTimestampMs(b.occurredAt);
  if (occDiff !== 0) return occDiff;
  const createdDiff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

/** Formats non-negative duration milliseconds into deterministic human text. */
export function formatDurationHuman(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || parts.length > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(" ");
}

function escapeMdCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " <br/> ")
    .replace(/`/g, "'");
}

function scrubIdList(raw: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const scrubbed = scrubSingleLineText(item, 128);
    if (!scrubbed || seen.has(scrubbed)) continue;
    seen.add(scrubbed);
    out.push(scrubbed);
  }
  return out;
}

function scrubActionItem(item: IncidentActionItem): IncidentActionItemDto {
  const out: IncidentActionItemDto = {
    id: scrubSingleLineText(String(item.id ?? ""), 64) || "unknown",
    title:
      scrubSingleLineText(
        String(item.title ?? ""),
        MAX_ACTION_ITEM_TITLE_LENGTH,
      ) || "(untitled)",
    kind: item.kind,
    status: item.status === "done" ? "done" : "open",
  };
  if (item.ownerNote) {
    const ownerNote = scrubSingleLineText(
      item.ownerNote,
      MAX_ACTION_ITEM_OWNER_NOTE_LENGTH,
    );
    if (ownerNote) out.ownerNote = ownerNote;
  }
  if (item.targetRef) {
    const targetRef = scrubSingleLineText(
      item.targetRef,
      MAX_ACTION_ITEM_TARGET_REF_LENGTH,
    );
    if (targetRef) out.targetRef = targetRef;
  }
  return out;
}

function formatResourceListLine(label: string, ids: readonly string[]): string {
  if (ids.length === 0) {
    return `- **${label}**: _None_`;
  }
  return `- **${label}** (${ids.length}): ${ids
    .map((id) => `\`${escapeMdCell(id)}\``)
    .join(", ")}`;
}

function formatEventActor(entry: PostmortemTimelineEntryDto): string {
  const parts: string[] = [];
  if (entry.actorUserId !== null) {
    parts.push(`user:${entry.actorUserId}`);
  }
  if (entry.actorEmployeeId !== null) {
    parts.push(`employee:${entry.actorEmployeeId}`);
  }
  return parts.length > 0 ? parts.join(" / ") : "system";
}

export interface RenderIncidentPostmortemInput {
  warRoom: IncidentWarRoom;
  events: readonly IncidentWarRoomEvent[];
  generatedAt?: Date;
}

/**
 * Deterministic Auto-Postmortem Markdown & JSON generator.
 *
 * Determinism guarantees:
 *  - `generatedAt` is attached ONLY to the response envelope and is excluded
 *    from the canonical `markdown` body and `postmortem` JSON payload;
 *  - When `resolvedAt` is null, duration is anchored to the deterministic max
 *    of `(createdAt, updatedAt, ...events.occurredAt)` instead of wall-clock
 *    `Date.now()`, so repeated exports of unchanged state produce byte-identical
 *    `markdown` and identical 64-character SHA-256 `contentSha256`;
 *  - All free-text fields pass through `sanitizeSecrets` (redaction before
 *    truncation), followed by a final defense-in-depth `sanitizeSecrets` pass
 *    over the rendered Markdown document.
 */
export function renderIncidentPostmortem(
  input: RenderIncidentPostmortemInput,
): IncidentPostmortemExportDto {
  const { warRoom } = input;
  const generatedAtIso = (input.generatedAt ?? new Date()).toISOString();

  const safeTitle =
    scrubSingleLineText(warRoom.title ?? "", MAX_WAR_ROOM_TITLE_LENGTH) ||
    "Untitled Incident";
  const safeSummary = scrubMultiLineText(
    warRoom.summary ?? "",
    MAX_WAR_ROOM_SUMMARY_LENGTH,
  );

  const sortedEvents = [...input.events].sort(
    compareWarRoomEventsChronologically,
  );

  const timeline: PostmortemTimelineEntryDto[] = sortedEvents.map((ev) => ({
    id: ev.id,
    occurredAt: toIsoString(ev.occurredAt),
    eventKind: ev.eventKind,
    title:
      scrubSingleLineText(ev.title ?? "", MAX_EVENT_TITLE_LENGTH) ||
      "(untitled event)",
    detail: scrubMultiLineText(ev.detail ?? "", MAX_EVENT_DETAIL_LENGTH),
    sourceRef: ev.sourceRef
      ? scrubSingleLineText(ev.sourceRef, MAX_EVENT_SOURCE_REF_LENGTH) || null
      : null,
    actorUserId: ev.actorUserId ?? null,
    actorEmployeeId: ev.actorEmployeeId ?? null,
  }));

  const linkedResources = {
    executionIds: scrubIdList(warRoom.linkedExecutionIds),
    sessionIds: scrubIdList(warRoom.linkedSessionIds),
    orchestrationRunIds: scrubIdList(warRoom.linkedOrchestrationRunIds),
    sopIds: scrubIdList(warRoom.linkedSopIds),
    participatingEmployeeIds: scrubIdList(warRoom.participatingEmployeeIds),
  };

  const actionItems: IncidentActionItemDto[] = Array.isArray(
    warRoom.actionItems,
  )
    ? warRoom.actionItems.map(scrubActionItem)
    : [];

  const doneCount = actionItems.filter((item) => item.status === "done").length;
  const openCount = actionItems.length - doneCount;

  const createdMs = toTimestampMs(warRoom.createdAt);
  const createdAtIso = toIsoString(warRoom.createdAt);
  const updatedAtIso = toIsoString(warRoom.updatedAt);
  const resolvedAtIso = toIsoOrNull(warRoom.resolvedAt);

  let durationMs: number;
  let durationBasis: "resolved" | "last_activity";
  if (resolvedAtIso !== null) {
    durationMs = Math.max(0, toTimestampMs(resolvedAtIso) - createdMs);
    durationBasis = "resolved";
  } else {
    let anchorMs = Math.max(createdMs, toTimestampMs(warRoom.updatedAt));
    for (const ev of sortedEvents) {
      anchorMs = Math.max(anchorMs, toTimestampMs(ev.occurredAt));
    }
    durationMs = Math.max(0, anchorMs - createdMs);
    durationBasis = "last_activity";
  }
  const durationHuman = formatDurationHuman(durationMs);

  const postmortem: IncidentPostmortemJsonDto = {
    schemaVersion: INCIDENT_POSTMORTEM_SCHEMA_VERSION,
    warRoomId: warRoom.id,
    projectId: warRoom.projectId ?? null,
    title: safeTitle,
    severity: warRoom.severity,
    status: warRoom.status,
    summary: safeSummary,
    leadUserId: warRoom.leadUserId ?? null,
    createdBy: warRoom.createdBy ?? null,
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
    resolvedAt: resolvedAtIso,
    durationMs,
    durationHuman,
    durationBasis,
    linkedResources,
    timeline,
    actionItems,
    actionItemSummary: {
      total: actionItems.length,
      open: openCount,
      done: doneCount,
    },
  };

  const lines: string[] = [
    `# Incident Postmortem: ${safeTitle}`,
    ``,
    `- **Schema Version**: \`${INCIDENT_POSTMORTEM_SCHEMA_VERSION}\``,
    `- **War Room ID**: \`${warRoom.id}\``,
    `- **Severity**: \`${warRoom.severity}\``,
    `- **Status**: \`${warRoom.status}\``,
    `- **Project ID**: ${warRoom.projectId ? `\`${warRoom.projectId}\`` : "_Unscoped_"}`,
    `- **Lead User ID**: ${warRoom.leadUserId !== null && warRoom.leadUserId !== undefined ? `\`user:${warRoom.leadUserId}\`` : "_Unassigned_"}`,
    `- **Created By**: ${warRoom.createdBy !== null && warRoom.createdBy !== undefined ? `\`user:${warRoom.createdBy}\`` : "_Unknown_"}`,
    `- **Opened At (UTC)**: \`${createdAtIso}\``,
    `- **Resolved At (UTC)**: ${resolvedAtIso ? `\`${resolvedAtIso}\`` : "_Unresolved_"}`,
    `- **Last Updated (UTC)**: \`${updatedAtIso}\``,
    `- **Duration**: ${durationHuman} (\`${durationMs}ms\`, basis: \`${durationBasis}\`)`,
    `- **Scrubbed**: \`true\``,
    ``,
    `## Operational Summary`,
    ``,
    safeSummary || "_No operational summary recorded._",
    ``,
    `## Linked Operational Resources`,
    ``,
    formatResourceListLine("Task Executions", linkedResources.executionIds),
    formatResourceListLine("Agent Sessions", linkedResources.sessionIds),
    formatResourceListLine(
      "Orchestration Runs",
      linkedResources.orchestrationRunIds,
    ),
    formatResourceListLine("SOPs", linkedResources.sopIds),
    formatResourceListLine(
      "Participating Digital Employees",
      linkedResources.participatingEmployeeIds,
    ),
    ``,
    `## Incident Timeline (Chronological UTC)`,
    ``,
  ];

  if (timeline.length === 0) {
    lines.push(`_No timeline events recorded._`);
  } else {
    lines.push(
      `| Occurred At (UTC) | Kind | Actor | Title | Detail | Source Ref |`,
      `| --- | --- | --- | --- | --- | --- |`,
    );
    for (const entry of timeline) {
      lines.push(
        `| \`${escapeMdCell(entry.occurredAt)}\` | \`${entry.eventKind}\` | \`${escapeMdCell(formatEventActor(entry))}\` | ${escapeMdCell(entry.title)} | ${entry.detail ? escapeMdCell(entry.detail) : "—"} | ${entry.sourceRef ? `\`${escapeMdCell(entry.sourceRef)}\`` : "—"} |`,
      );
    }
  }

  lines.push(
    ``,
    `## Remediation Action Items (${doneCount}/${actionItems.length} done, ${openCount} open)`,
    ``,
  );

  if (actionItems.length === 0) {
    lines.push(`_No remediation action items recorded._`);
  } else {
    for (const item of actionItems) {
      const box = item.status === "done" ? "x" : " ";
      const meta: string[] = [];
      if (item.ownerNote) meta.push(`owner: ${item.ownerNote}`);
      if (item.targetRef) meta.push(`ref: \`${escapeMdCell(item.targetRef)}\``);
      const suffix = meta.length > 0 ? ` (${meta.join(" · ")})` : "";
      lines.push(
        `- [${box}] **[${item.kind.toUpperCase()}]** ${item.title}${suffix}`,
      );
    }
  }

  lines.push(``);

  // Defense-in-depth scrubbing pass over the entire rendered Markdown document.
  const markdown = sanitizeSecrets(lines.join("\n"));
  const contentSha256 = createHash("sha256")
    .update(markdown, "utf8")
    .digest("hex");

  const safeShortId =
    warRoom.id.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 8) || "incident";
  const filename = `incident-postmortem-${safeShortId}.md`;

  return {
    schemaVersion: INCIDENT_POSTMORTEM_SCHEMA_VERSION,
    warRoomId: warRoom.id,
    filename,
    markdown,
    contentSha256,
    scrubbed: true,
    generatedAt: generatedAtIso,
    postmortem,
  };
}
