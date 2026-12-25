import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { SessionTelemetryEvent } from "./entities/session-telemetry-event.entity";
import { sessionTelemetryError } from "./session-telemetry.errors";
import {
  DEFAULT_TELEMETRY_SHARING,
  enforceTelemetryBudget,
  isKindAllowed,
  isTelemetrySharing,
  parseTelemetrySharing,
  SESSION_TELEMETRY_KINDS,
  SESSION_TELEMETRY_SHARING_ENV,
  sanitizeTelemetryPayload,
  TELEMETRY_MAX_BYTES,
  telemetryPayloadSizeBytes,
  type TelemetrySharing,
} from "./session-telemetry.util";

export type SessionTelemetryDropReason =
  | "sharing-disabled"
  | "kind-not-allowed"
  | "sanitize-failed"
  | "payload-too-large"
  | "budget-exceeded"
  | "persist-failed";

export interface SessionTelemetryRecordInput {
  kind: string;
  payload?: unknown;
  occurredAt?: string | Date | null;
}

export interface SessionTelemetryRecordResult {
  accepted: boolean;
  id: string | null;
  reason: SessionTelemetryDropReason | null;
}

export interface SessionTelemetrySettings {
  sharing: TelemetrySharing;
  allowedKinds: string[];
  maxBytes: number;
  source: "runtime" | "environment" | "default";
}

export interface SessionTelemetryPreviewItem {
  id: string;
  kind: string;
  occurredAt: string | null;
  createdAt: string | null;
  sizeBytes: number;
  payload: unknown;
}

export interface SessionTelemetryPreview {
  sessionId: string;
  sharing: TelemetrySharing;
  total: number;
  items: SessionTelemetryPreviewItem[];
}

const TELEMETRY_LIST_LIMIT = 200;
const TELEMETRY_PREVIEW_LIMIT = 20;

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Wave 20（w20-session-telemetry）：会话遥测采集服务。
 *
 * - `record`：sharing 三态闸 → kind 白名单 → 脱敏瀑布（抛错即丢弃）→ 单条
 *   4MB 上限 → 会话级 4MB 预算（丢最旧）→ 落一行脱敏后的事件。
 * - `list` / `preview`：先走既有 `assertAgentSessionAccess`（ADMIN 全量，
 *   USER 仅本人会话，非本人与不存在同形 404）。
 * - `getSettings` / `setSharing`：无 DB 状态。进程内覆盖只活到重启，重启后
 *   回到环境变量 `SESSION_TELEMETRY_SHARING` 的解析值。
 */
@Injectable()
export class SessionTelemetryService {
  private readonly logger = new Logger(SessionTelemetryService.name);

  /** 进程内覆盖：不落库，重启即回到环境变量。 */
  private sharingOverride: TelemetrySharing | null = null;

  constructor(
    @InjectRepository(SessionTelemetryEvent)
    private readonly events: Repository<SessionTelemetryEvent>,
    private readonly sessions: AgentSessionService,
    @Optional() private readonly config?: ConfigService | null,
  ) {}

  private currentSharing(): {
    sharing: TelemetrySharing;
    source: SessionTelemetrySettings["source"];
  } {
    if (this.sharingOverride) {
      return { sharing: this.sharingOverride, source: "runtime" };
    }
    let raw: unknown;
    try {
      raw = this.config?.get<string>(SESSION_TELEMETRY_SHARING_ENV);
    } catch {
      raw = undefined;
    }
    if (raw === undefined || raw === null || String(raw).trim() === "") {
      return { sharing: DEFAULT_TELEMETRY_SHARING, source: "default" };
    }
    return {
      sharing: parseTelemetrySharing(String(raw)),
      source: "environment",
    };
  }

  getSettings(): SessionTelemetrySettings {
    const { sharing, source } = this.currentSharing();
    return {
      sharing,
      allowedKinds: SESSION_TELEMETRY_KINDS.filter((kind) =>
        isKindAllowed(kind, sharing),
      ),
      maxBytes: TELEMETRY_MAX_BYTES,
      source,
    };
  }

  setSharing(sharing: string): SessionTelemetrySettings {
    if (!isTelemetrySharing(sharing)) {
      throw sessionTelemetryError("SESSION_TELEMETRY_INVALID_SHARING", {
        sharing: typeof sharing === "string" ? sharing.slice(0, 64) : "",
      });
    }
    this.sharingOverride = sharing;
    return this.getSettings();
  }

  private rejected(
    reason: SessionTelemetryDropReason,
  ): SessionTelemetryRecordResult {
    return { accepted: false, id: null, reason };
  }

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
  }

  private parseOccurredAt(raw: unknown): Date | null {
    if (raw === null || raw === undefined || raw === "") return null;
    const date = raw instanceof Date ? raw : new Date(String(raw));
    return Number.isFinite(date.getTime()) ? date : null;
  }

  /**
   * 记录一条会话遥测事件。任何拒绝都是 `{accepted:false, id:null, reason}`
   * ——绝不把原始 payload 落库、也绝不向上抛（遥测是旁路信号）。
   */
  async record(
    sessionId: string,
    input: SessionTelemetryRecordInput,
    viewer?: AuthUser | null,
  ): Promise<SessionTelemetryRecordResult> {
    await this.assertSessionAccess(sessionId, viewer);

    const { sharing } = this.currentSharing();
    if (sharing === "disabled") return this.rejected("sharing-disabled");

    const kind = typeof input?.kind === "string" ? input.kind.trim() : "";
    if (!isKindAllowed(kind, sharing)) return this.rejected("kind-not-allowed");

    let payload: unknown;
    try {
      payload = sanitizeTelemetryPayload(input?.payload ?? {});
    } catch {
      // fail-closed：脱敏没走通就整条丢弃，绝不写原文。
      return this.rejected("sanitize-failed");
    }

    let sizeBytes: number;
    try {
      sizeBytes = telemetryPayloadSizeBytes(payload);
    } catch {
      return this.rejected("sanitize-failed");
    }
    if (sizeBytes > TELEMETRY_MAX_BYTES)
      return this.rejected("payload-too-large");

    try {
      const existing = (await this.events.find({
        where: { sessionId },
        order: { createdAt: "ASC" },
        select: { id: true, sizeBytes: true },
        take: 1000,
      })) as Array<{ id?: string; sizeBytes: number }>;
      const candidate: { id?: string; sizeBytes: number } = { sizeBytes };
      const retained = enforceTelemetryBudget(existing, candidate);
      if (!retained.includes(candidate))
        return this.rejected("budget-exceeded");

      const row = this.events.create({
        sessionId,
        kind,
        payload: payload as Record<string, unknown>,
        occurredAt: this.parseOccurredAt(input?.occurredAt),
        sizeBytes,
      });
      // adr-026-exempt: 新建遥测事件行的首次 insert，无前置状态可断言
      const saved = await this.events.save(row);

      const droppedIds = existing
        .filter((item) => !retained.includes(item))
        .map((item) => item.id)
        .filter((id): id is string => typeof id === "string");
      if (droppedIds.length > 0) {
        try {
          await this.events.delete(droppedIds);
        } catch (error) {
          this.logger.warn(
            `会话遥测预算淘汰旧记录失败（已忽略）：${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      return { accepted: true, id: saved.id, reason: null };
    } catch (error) {
      this.logger.warn(
        `会话遥测写入失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return this.rejected("persist-failed");
    }
  }

  /** 列出某会话的遥测事件（按创建时间升序，最多 200 条）。 */
  async list(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionTelemetryEvent[]> {
    await this.assertSessionAccess(sessionId, viewer);
    return this.events.find({
      where: { sessionId },
      order: { createdAt: "ASC" },
      take: TELEMETRY_LIST_LIMIT,
    });
  }

  /**
   * 脱敏后预览：读面再走一次 `sanitizeTelemetryPayload`（防御性二次脱敏——
   * 即使历史行或人工改写了 payload，预览也不会把原文透出去）。
   */
  async preview(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionTelemetryPreview> {
    await this.assertSessionAccess(sessionId, viewer);
    const rows = await this.events.find({
      where: { sessionId },
      order: { createdAt: "ASC" },
      take: TELEMETRY_PREVIEW_LIMIT,
    });
    const items: SessionTelemetryPreviewItem[] = [];
    for (const row of rows) {
      let payload: unknown = null;
      try {
        payload = sanitizeTelemetryPayload(row.payload);
      } catch {
        payload = null;
      }
      items.push({
        id: row.id,
        kind: row.kind,
        occurredAt: toIsoOrNull(row.occurredAt),
        createdAt: toIsoOrNull(row.createdAt),
        sizeBytes: row.sizeBytes,
        payload,
      });
    }
    return {
      sessionId,
      sharing: this.currentSharing().sharing,
      total: items.length,
      items,
    };
  }
}
