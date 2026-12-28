import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../runtime/agent-session-ownership";
import {
  buildSessionPackingItems,
  computeBreakdownFromPackingItems,
  estimatePinnedItemTokens,
  extractPinnedContextItems,
  scrubAndClipContent,
  scrubAndClipLabel,
  simulateMultiWindowPacking,
  type ContextPackItemInput,
  type PinnedContextItem,
} from "./context-pins.util";
import {
  CONTEXT_CONTENT_LAYER_KEYS,
  CONTEXT_PACK_TIERS,
  DEFAULT_RESERVED_OUTPUT_TOKENS,
  MAX_INLINE_PACK_ITEMS,
  MAX_PINNED_CONTENT_CHARS,
  MAX_PINNED_CONTEXT_ITEMS,
  MAX_PINNED_ID_CHARS,
  MAX_PINNED_LABEL_CHARS,
  MAX_RESERVED_OUTPUT_TOKENS,
  MAX_TARGET_WINDOW_TOKENS,
  MAX_TARGET_WINDOWS_COUNT,
  MIN_RESERVED_OUTPUT_TOKENS,
  MIN_TARGET_WINDOW_TOKENS,
  PINNED_CONTEXT_KINDS,
  PINNED_CONTEXT_PRIORITIES,
  STANDARD_CONTEXT_WINDOWS,
  type ContextContentLayerKey,
  type ContextPackTier,
  type PackPreviewDto,
  type PackPreviewItemInputDto,
  type PackPreviewResponseDto,
  type PinnedContextItemInputDto,
  type PinnedContextKind,
  type PinnedContextPriority,
  type SessionBreakdownQueryDto,
  type SessionBreakdownResponseDto,
  type UpdateContextPinsDto,
  type UpdateContextPinsResponseDto,
} from "./dto/context-pins.dto";

const PINNED_KIND_SET: ReadonlySet<string> = new Set(PINNED_CONTEXT_KINDS);
const PINNED_PRIORITY_SET: ReadonlySet<string> = new Set(
  PINNED_CONTEXT_PRIORITIES,
);
const CONTENT_LAYER_SET: ReadonlySet<string> = new Set(
  CONTEXT_CONTENT_LAYER_KEYS,
);
const PACK_TIER_SET: ReadonlySet<string> = new Set(CONTEXT_PACK_TIERS);

/**
 * 会话上下文预算拆解、置顶项管理与智能装箱模拟服务（零迁移）。
 *
 * 存储策略：
 *  - 置顶上下文列表以数组形式持久化在 `agent_sessions."contextJson".pinnedContextItems`
 *    （最多 20 项，单条正文上限 8000 字符，落库前与读取时双重经 `sanitizeSecrets` 脱敏）；
 *  - 写路径采用单语句 Postgres 原子 `jsonb_set` 更新，绝不覆盖同 JSONB 对象中其它键，
 *    也不触碰任何状态或生命周期列。
 *
 * 权限策略：
 *  - `getSessionBreakdown` 与带 `sessionId` 的 `packPreview` 执行读归属校验
 *    `assertAgentSessionAccess(viewer, session, { mode: "read" })`
 *    （ADMIN、发起人、交接接收人可读；他人与不存在同形 404）；
 *  - `updateSessionPins` 执行写归属校验 `assertAgentSessionOperate(viewer, session)`
 *    （仅 ADMIN 或原发起人；交接接收人与他人同形 404），写后记录审计 `agent_context.pins_update`。
 */
@Injectable()
export class ContextPinsService {
  private readonly logger = new Logger(ContextPinsService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  /** 读取会话 8 层 token 拆解、已持久化置顶项与标准 4 档窗口存活汇总。 */
  async getSessionBreakdown(
    sessionId: string,
    query: SessionBreakdownQueryDto = {},
    viewer: AuthUser | null = null,
  ): Promise<SessionBreakdownResponseDto> {
    const reservedOutputTokens = this.normalizeReservedOutputTokens(
      query?.reservedOutputTokens,
    );
    const session = await this.requireSession(sessionId);
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    const steps = await this.listSessionSteps(sessionId);
    const pinnedItems = extractPinnedContextItems(session.contextJson);

    return this.buildSessionBreakdownResponse(
      session,
      steps,
      pinnedItems,
      reservedOutputTokens,
    );
  }

  /**
   * 原子更新会话置顶上下文列表（上限 20 项，全量脱敏，零迁移 `jsonb_set`），
   * 返回最新 8 层拆解、窗口汇总并写入 `agent_context.pins_update` 审计日志。
   */
  async updateSessionPins(
    sessionId: string,
    dto: UpdateContextPinsDto,
    viewer: AuthUser | null = null,
  ): Promise<UpdateContextPinsResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);

    if (!dto || !Array.isArray(dto.items)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "items 必须是置顶上下文对象数组",
      });
    }

    const reservedOutputTokens = this.normalizeReservedOutputTokens(
      dto.reservedOutputTokens,
    );
    const nowIso = new Date().toISOString();
    const validatedItems = this.validateAndScrubPinnedItems(dto.items, nowIso);

    await this.persistPinnedItemsAtomic(sessionId, validatedItems);

    const steps = await this.listSessionSteps(sessionId);
    const updatedSessionView: AgentSession = {
      ...session,
      contextJson: {
        ...(session.contextJson &&
        typeof session.contextJson === "object" &&
        !Array.isArray(session.contextJson)
          ? session.contextJson
          : {}),
        pinnedContextItems: validatedItems,
      },
    };

    const response = this.buildSessionBreakdownResponse(
      updatedSessionView,
      steps,
      validatedItems,
      reservedOutputTokens,
    );

    await this.recordPinsUpdateAudit(sessionId, viewer, validatedItems);

    return {
      ...response,
      updatedAt: nowIso,
    };
  }

  /**
   * 多窗口智能装箱模拟（默认 32k / 64k / 128k / 200k）：
   * 支持对既有会话（强校验读归属，可选 `pinsOverride` 干跑覆盖）、纯内联条目或混合输入执行模拟。
   */
  async packPreview(
    dto: PackPreviewDto,
    viewer: AuthUser | null = null,
  ): Promise<PackPreviewResponseDto> {
    if (!dto || typeof dto !== "object") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "请求体必须是合法 JSON 对象",
      });
    }

    const hasSession =
      typeof dto.sessionId === "string" && dto.sessionId.trim().length > 0;
    const hasInlineItems = Array.isArray(dto.items);

    if (!hasSession && !hasInlineItems) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "必须提供 sessionId 或 items 中的至少一项以执行装箱模拟",
      });
    }

    if (!hasSession && dto.pinsOverride !== undefined) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "pinsOverride 仅允许在传入 sessionId 时用于干跑覆盖模拟",
      });
    }

    const reservedOutputTokens = this.normalizeReservedOutputTokens(
      dto.reservedOutputTokens,
    );
    const targetWindows = this.normalizeTargetWindows(dto.targetWindows);

    let sessionItems: ContextPackItemInput[] = [];
    let resolvedSessionId: string | null = null;

    if (hasSession) {
      const trimmedSessionId = dto.sessionId!.trim();
      if (!isUuidShape(trimmedSessionId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "sessionId 必须是合法 UUID 格式",
        });
      }
      const session = await this.requireSession(trimmedSessionId);
      assertAgentSessionAccess(viewer, session, { mode: "read" });

      const steps = await this.listSessionSteps(trimmedSessionId);
      const effectivePins =
        dto.pinsOverride !== undefined
          ? this.validateAndScrubPinnedItems(dto.pinsOverride)
          : extractPinnedContextItems(session.contextJson);

      sessionItems = buildSessionPackingItems(session, steps, effectivePins);
      resolvedSessionId = trimmedSessionId;
    }

    const inlineItems = hasInlineItems
      ? this.validateAndScrubInlineItems(dto.items!)
      : [];

    const combinedItems = [...sessionItems, ...inlineItems];
    const breakdown = computeBreakdownFromPackingItems(
      combinedItems,
      reservedOutputTokens,
    );
    const simulation = simulateMultiWindowPacking(
      combinedItems,
      targetWindows,
      reservedOutputTokens,
    );

    const source: "session" | "inline" | "hybrid" =
      hasSession && hasInlineItems
        ? "hybrid"
        : hasSession
          ? "session"
          : "inline";

    return {
      source,
      sessionId: resolvedSessionId,
      reservedOutputTokens,
      targetWindows: simulation.targetWindows,
      breakdown,
      windows: simulation.windows,
      recommendedMinWindowTokens: simulation.recommendedMinWindowTokens,
    };
  }

  private buildSessionBreakdownResponse(
    session: AgentSession,
    steps: readonly AgentStep[],
    pinnedItems: PinnedContextItem[],
    reservedOutputTokens: number,
  ): SessionBreakdownResponseDto {
    const packingItems = buildSessionPackingItems(session, steps, pinnedItems);
    const breakdown = computeBreakdownFromPackingItems(
      packingItems,
      reservedOutputTokens,
    );
    const simulation = simulateMultiWindowPacking(
      packingItems,
      STANDARD_CONTEXT_WINDOWS,
      reservedOutputTokens,
    );

    return {
      sessionId: session.id,
      sessionKind: session.kind,
      stepCount: steps.length,
      maxPinnedItems: MAX_PINNED_CONTEXT_ITEMS,
      maxPinnedContentChars: MAX_PINNED_CONTENT_CHARS,
      pinnedItems,
      breakdown,
      windows: simulation.windows,
      recommendedMinWindowTokens: simulation.recommendedMinWindowTokens,
    };
  }

  private async requireSession(sessionId: string): Promise<AgentSession> {
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return session;
  }

  private async listSessionSteps(sessionId: string): Promise<AgentStep[]> {
    return this.stepsRepo.find({
      where: { sessionId },
      order: { seq: "ASC" },
    });
  }

  private normalizeReservedOutputTokens(raw: number | undefined): number {
    if (raw === undefined) return DEFAULT_RESERVED_OUTPUT_TOKENS;
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < MIN_RESERVED_OUTPUT_TOKENS ||
      raw > MAX_RESERVED_OUTPUT_TOKENS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `reservedOutputTokens 必须是 ${MIN_RESERVED_OUTPUT_TOKENS}–${MAX_RESERVED_OUTPUT_TOKENS} 之间的整数`,
      });
    }
    return raw;
  }

  private normalizeTargetWindows(raw: number[] | undefined): number[] {
    if (raw === undefined) return [...STANDARD_CONTEXT_WINDOWS];
    if (
      !Array.isArray(raw) ||
      raw.length === 0 ||
      raw.length > MAX_TARGET_WINDOWS_COUNT
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `targetWindows 必须是 1–${MAX_TARGET_WINDOWS_COUNT} 个正整数构成的数组`,
      });
    }
    const out: number[] = [];
    for (const val of raw) {
      if (
        typeof val !== "number" ||
        !Number.isInteger(val) ||
        val < MIN_TARGET_WINDOW_TOKENS ||
        val > MAX_TARGET_WINDOW_TOKENS
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `targetWindows 每项必须是 ${MIN_TARGET_WINDOW_TOKENS}–${MAX_TARGET_WINDOW_TOKENS} 之间的整数`,
        });
      }
      out.push(val);
    }
    return out;
  }

  private validateAndScrubPinnedItems(
    rawItems: PinnedContextItemInputDto[],
    updatedAt?: string,
  ): PinnedContextItem[] {
    if (!Array.isArray(rawItems)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "置顶列表必须是数组",
      });
    }
    if (rawItems.length > MAX_PINNED_CONTEXT_ITEMS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `单会话最多允许置顶 ${MAX_PINNED_CONTEXT_ITEMS} 项上下文`,
      });
    }

    const seenIds = new Set<string>();
    const out: PinnedContextItem[] = [];

    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const item = rawItems[idx];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项格式非法`,
        });
      }

      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id || id.length > MAX_PINNED_ID_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 id 必须为 1–${MAX_PINNED_ID_CHARS} 字符的非空字符串`,
        });
      }
      if (seenIds.has(id)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `置顶项 id 重复：${id}`,
        });
      }

      const kind = typeof item.kind === "string" ? item.kind.trim() : "";
      if (!PINNED_KIND_SET.has(kind)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 kind 非法，允许值：${PINNED_CONTEXT_KINDS.join(", ")}`,
        });
      }

      const priority =
        typeof item.priority === "string" ? item.priority.trim() : "";
      if (!PINNED_PRIORITY_SET.has(priority)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 priority 非法，允许值：${PINNED_CONTEXT_PRIORITIES.join(", ")}`,
        });
      }

      if (typeof item.label !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项缺少合法 label`,
        });
      }
      const rawLabelTrimmed = item.label.trim();
      if (!rawLabelTrimmed || rawLabelTrimmed.length > MAX_PINNED_LABEL_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 label 必须为 1–${MAX_PINNED_LABEL_CHARS} 字符`,
        });
      }

      if (typeof item.content !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项缺少合法 content`,
        });
      }
      if (!item.content.trim()) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 content 不可为空`,
        });
      }
      if (item.content.length > MAX_PINNED_CONTENT_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条置顶项的 content 长度不得超过 ${MAX_PINNED_CONTENT_CHARS} 字符`,
        });
      }

      // 先脱敏再按上限截断，避免截断破坏凭据模式
      const scrubbedLabel = scrubAndClipLabel(
        rawLabelTrimmed,
        MAX_PINNED_LABEL_CHARS,
      );
      const scrubbedContent = scrubAndClipContent(
        item.content,
        MAX_PINNED_CONTENT_CHARS,
      );

      seenIds.add(id);
      out.push({
        id,
        kind: kind as PinnedContextKind,
        label: scrubbedLabel,
        content: scrubbedContent,
        priority: priority as PinnedContextPriority,
        estimatedTokens: estimatePinnedItemTokens({
          label: scrubbedLabel,
          content: scrubbedContent,
        }),
        ...(updatedAt ? { updatedAt } : {}),
      });
    }

    return out;
  }

  private validateAndScrubInlineItems(
    rawItems: PackPreviewItemInputDto[],
  ): ContextPackItemInput[] {
    if (!Array.isArray(rawItems)) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: "items 必须是数组" });
    }
    if (rawItems.length > MAX_INLINE_PACK_ITEMS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `items 最多支持 ${MAX_INLINE_PACK_ITEMS} 条内联上下文`,
      });
    }

    const out: ContextPackItemInput[] = [];
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const item = rawItems[idx];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项格式非法`,
        });
      }

      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id || id.length > MAX_PINNED_ID_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 id 必须为 1–${MAX_PINNED_ID_CHARS} 字符`,
        });
      }

      const rawLabel = typeof item.label === "string" ? item.label.trim() : "";
      if (!rawLabel || rawLabel.length > MAX_PINNED_LABEL_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 label 必须为 1–${MAX_PINNED_LABEL_CHARS} 字符`,
        });
      }

      if (
        typeof item.layer !== "string" ||
        !CONTENT_LAYER_SET.has(item.layer)
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 layer 非法，允许值：${CONTEXT_CONTENT_LAYER_KEYS.join(", ")}`,
        });
      }

      if (typeof item.tier !== "string" || !PACK_TIER_SET.has(item.tier)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 tier 非法，允许值：${CONTEXT_PACK_TIERS.join(", ")}`,
        });
      }

      if (
        typeof item.estimatedTokens !== "number" ||
        !Number.isInteger(item.estimatedTokens) ||
        item.estimatedTokens < 0 ||
        item.estimatedTokens > MAX_TARGET_WINDOW_TOKENS
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 estimatedTokens 必须是 0–${MAX_TARGET_WINDOW_TOKENS} 之间的整数`,
        });
      }

      if (
        item.priority !== undefined &&
        (typeof item.priority !== "string" ||
          !PINNED_PRIORITY_SET.has(item.priority))
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 priority 非法`,
        });
      }

      if (
        item.pinnedKind !== undefined &&
        (typeof item.pinnedKind !== "string" ||
          !PINNED_KIND_SET.has(item.pinnedKind))
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `第 ${idx + 1} 条内联项 pinnedKind 非法`,
        });
      }

      out.push({
        id,
        label: scrubAndClipLabel(rawLabel, MAX_PINNED_LABEL_CHARS),
        layer: item.layer as ContextContentLayerKey,
        tier: item.tier as ContextPackTier,
        estimatedTokens: item.estimatedTokens,
        ...(item.priority ? { priority: item.priority } : {}),
        ...(item.pinnedKind ? { pinnedKind: item.pinnedKind } : {}),
        ...(item.truncatable !== undefined
          ? { truncatable: Boolean(item.truncatable) }
          : {}),
      });
    }

    return out;
  }

  /**
   * 原子更新 `agent_sessions."contextJson".pinnedContextItems`（单语句 `jsonb_set`），
   * 不覆盖同 JSONB 对象的任何其它业务键，也不修改状态或生命周期列。
   */
  private async persistPinnedItemsAtomic(
    sessionId: string,
    items: readonly PinnedContextItem[],
  ): Promise<void> {
    const serialized = JSON.stringify(items);
    // adr-026-exempt: 仅通过 jsonb_set 原子更新 contextJson.pinnedContextItems 与 updatedAt，不修改任何状态或生命周期列
    await this.sessionsRepo.query(
      `UPDATE "agent_sessions"
       SET "contextJson" = jsonb_set(
             CASE
               WHEN jsonb_typeof("contextJson") = 'object' THEN "contextJson"
               ELSE '{}'::jsonb
             END,
             '{pinnedContextItems}',
             $2::jsonb,
             true
           ),
           "updatedAt" = NOW()
       WHERE "id" = $1`,
      [sessionId, serialized],
    );
  }

  private async recordPinsUpdateAudit(
    sessionId: string,
    viewer: AuthUser | null,
    items: readonly PinnedContextItem[],
  ): Promise<void> {
    if (!this.audit) return;
    const totalPinnedTokens = items.reduce(
      (sum, item) => sum + item.estimatedTokens,
      0,
    );
    const kindCounts: Record<string, number> = {};
    const priorityCounts: Record<string, number> = {};
    for (const item of items) {
      kindCounts[item.kind] = (kindCounts[item.kind] ?? 0) + 1;
      priorityCounts[item.priority] = (priorityCounts[item.priority] ?? 0) + 1;
    }

    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent_context.pins_update",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail: {
          pinnedCount: items.length,
          totalPinnedTokens,
          kindCounts,
          priorityCounts,
          pinnedIds: items.map((item) => item.id),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录上下文置顶更新审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
