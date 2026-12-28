import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AiService, type MultimodalMessage } from "../../ai/ai.service";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentSession,
  type AgentSessionKind,
} from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { DEFAULT_BUDGET } from "../runtime/agent-budget.service";
import { resolveViewerUserId } from "../runtime/agent-session-ownership";
import type {
  CreateEphemeralSessionDto,
  CreateEphemeralSessionResponseDto,
  EphemeralSessionSnapshotDto,
  PromoteEphemeralSessionResponseDto,
  SendEphemeralMessageDto,
  SendEphemeralMessageResponseDto,
  WipeEphemeralSessionResponseDto,
} from "./dto/ephemeral-session.dto";
import { EphemeralSessionStore } from "./ephemeral-session.store";
import {
  EPHEMERAL_AUDIT_ACTIONS,
  EPHEMERAL_AUDIT_RESOURCE,
  EPHEMERAL_DEFAULT_TITLE,
  EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH,
  EPHEMERAL_MESSAGE_MAX_LENGTH,
  EPHEMERAL_MESSAGE_MIN_LENGTH,
  EPHEMERAL_MODEL_REF_MAX_LENGTH,
  EPHEMERAL_TITLE_MAX_LENGTH,
  buildDiagnosticPreview,
  fingerprintEphemeralToken,
  toEphemeralTurnView,
  type EphemeralAuditAction,
  type EphemeralAuditMetadata,
  type EphemeralSessionRecord,
  type EphemeralStoreDiagnosticStats,
} from "./ephemeral-session.types";

const PLAIN_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PROMOTED_SUMMARY_MAX_CHARS = 200;
const AGENT_STEP_PROVIDER_MAX_LENGTH = 32;
const AGENT_STEP_MODEL_MAX_LENGTH = 64;

/**
 * 临时无痕模式系统提示词。
 * 明确禁用工具调用与长期记忆写入，配合请求体 `tools: []` + `toolChoice: "none"` 双重锁死。
 */
export const EPHEMERAL_SYSTEM_PROMPT = [
  "You are an AI assistant running inside an AutoCodeFlow Ephemeral (Incognito) zero-persistence session.",
  "Do NOT attempt to call tools, trigger external side effects, or store long-term memories (tools and memory extraction are strictly disabled).",
  "Answer the user directly, accurately, and concisely in the same language the user writes.",
].join("\n");

@Injectable()
export class EphemeralSessionService {
  private readonly logger = new Logger(EphemeralSessionService.name);

  constructor(
    private readonly store: EphemeralSessionStore,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource | null,
    @Optional()
    @Inject(AiService)
    private readonly aiService?: AiService | null,
    @Optional()
    @Inject(AuditService)
    private readonly auditService?: AuditService | null,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  /**
   * 创建零持久化无痕会话，仅记录纯元数据审计日志（`agent.ephemeral.create`）。
   */
  async createSession(
    dto: CreateEphemeralSessionDto | undefined,
    actor: AuthUser | null,
  ): Promise<CreateEphemeralSessionResponseDto> {
    const actorId = this.requireActorId(actor);
    const normalizedTitle = this.validateTitle(dto?.title);
    const employeeId = this.validateEmployeeId(dto?.employeeId);
    const modelRef = this.validateModelRef(dto?.modelRef);
    const ttlMinutes = this.validateTtlMinutes(dto?.ttlMinutes);

    if (employeeId) {
      await this.assertEmployeeAccess(employeeId, actor, actorId);
    }

    const record = this.store.create({
      ownerUserId: actorId,
      ownerUsername: extractSafeUsername(actor),
      title: normalizedTitle.value,
      titleWasExplicit: normalizedTitle.explicit,
      employeeId,
      modelRef,
      ttlMinutes,
    });

    await this.writeMetadataAudit(
      actor,
      actorId,
      EPHEMERAL_AUDIT_ACTIONS.CREATE,
      record.token,
      {
        userId: actorId,
        modelRef: record.modelRef,
        turnCount: 0,
        totalChars: 0,
      },
    );

    return {
      token: record.token,
      title: record.title,
      expiresAt: new Date(record.expiresAtMs).toISOString(),
      ttlMinutes: record.ttlMinutes,
      turnCount: 0,
      zeroPersistence: true,
      memoryExtractionDisabled: true,
    };
  }

  /**
   * 按属主或 ADMIN 权限读取无痕会话内存快照；过期、不存在或非属主统一同形返回 404。
   */
  getSession(
    token: string,
    actor: AuthUser | null,
  ): EphemeralSessionSnapshotDto {
    const { record } = this.requireOwnedSession(token, actor);
    return {
      token: record.token,
      title: record.title,
      expiresAt: new Date(record.expiresAtMs).toISOString(),
      turns: record.turns.map(toEphemeralTurnView),
      zeroPersistence: true,
    };
  }

  /**
   * 在纯内存中追加用户消息并调用已配置的 `AiService` 生成回复：
   *  - 零数据库写入（不触碰 `agent_sessions`、`agent_steps`、`agent_events`、`memories`、`agent_session_search_docs`）；
   *  - 禁用所有工具与记忆提取（`tools: []`、`toolChoice: "none"`、`sessionId: null`、`stepSeq: null`）；
   *  - 成功回复后顺延空闲 TTL（受 2 小时硬上限封顶）；失败时回滚未配对的用户消息并返回脱敏结构化错误。
   */
  async sendMessage(
    token: string,
    dto: SendEphemeralMessageDto,
    actor: AuthUser | null,
  ): Promise<SendEphemeralMessageResponseDto> {
    const content = this.validateMessageContent(dto?.content);
    const { record } = this.requireOwnedSession(token, actor);

    if (record.promoting || record.inFlight) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "当前无痕会话正在处理中，请稍后再试",
      });
    }
    const maxTurns = this.store.getMaxTurnsPerSession();
    if (record.turns.length + 2 > maxTurns) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `无痕会话已达到最大消息条数上限（${maxTurns} 条），请擦除或转正为持久化会话`,
      });
    }

    const ai = this.resolveAiService();
    if (!ai || typeof ai.chatMultimodal !== "function") {
      throw new AppError("EPHEMERAL_AI_UNAVAILABLE", {
        message: "当前未配置可用的 AI 模型服务，无法在无痕会话中生成回复",
        reason: "ai_service_unavailable",
      });
    }

    // 在首个 await 之前同步占槽，消除并发 sendMessage 之间的 TOCTOU 竞态
    record.inFlight = true;
    try {
      if (!record.modelRef && typeof ai.getActiveRoute === "function") {
        let activeRoute: { provider?: string; model?: string } | null = null;
        try {
          activeRoute = await ai.getActiveRoute("agent");
        } catch (err: unknown) {
          const safeErr = buildDiagnosticPreview(
            err instanceof Error ? err.message : String(err),
            200,
          );
          this.logger.warn(
            `ephemeral(${fingerprintEphemeralToken(token)}) getActiveRoute precheck failed: ${safeErr}`,
          );
          throw new AppError("EPHEMERAL_AI_UNAVAILABLE", {
            message: "AI 模型路由检测失败，请稍后重试",
            reason: "ai_route_check_failed",
            detail: safeErr,
          });
        }
        if (
          !activeRoute?.provider ||
          activeRoute.provider === "disabled" ||
          !activeRoute.model
        ) {
          throw new AppError("EPHEMERAL_AI_UNAVAILABLE", {
            message: "尚未配置可用的默认 AI 模型路由，无法在无痕会话中生成回复",
            reason: "ai_provider_not_configured",
          });
        }
      }

      // 预检结束后再次确认存活，防止异步等待期间已过期或被擦除
      if (!this.store.isLiveRecord(record)) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "无痕会话不存在或已过期",
        });
      }

      const userTurn = this.store.appendTurn(record, {
        role: "user",
        content,
      });

      const messages: MultimodalMessage[] = [
        { role: "system", content: EPHEMERAL_SYSTEM_PROMPT },
        ...record.turns.map((turn) => ({
          role: turn.role,
          content: turn.content,
        })),
      ];

      const startedAt = this.store.now();
      let response: Awaited<ReturnType<AiService["chatMultimodal"]>>;
      try {
        response = await ai.chatMultimodal({
          messages,
          tools: [],
          toolChoice: "none",
          purpose: "agent",
          ...(record.modelRef ? { provider: record.modelRef } : {}),
          sessionId: null,
          stepSeq: null,
        });
      } catch (err: unknown) {
        this.store.rollbackLastTurn(record, userTurn.seq);
        const safeDetail = buildDiagnosticPreview(
          err instanceof Error ? err.message : String(err),
          200,
        );
        this.logger.warn(
          `ephemeral(${fingerprintEphemeralToken(token)}) AI invocation failed: ${safeDetail}`,
        );
        throw new AppError("EPHEMERAL_AI_INVOCATION_FAILED", {
          message: "AI 模型调用失败，请稍后重试",
          reason: "ai_invocation_failed",
          detail: safeDetail,
        });
      }

      // 若调用期间会话被显式 wipe 或到期清扫，直接丢弃回复，绝不复活
      if (!this.store.isLiveRecord(record)) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "无痕会话不存在或已过期",
        });
      }

      const replyText =
        typeof response?.content === "string" ? response.content.trim() : "";
      if (!replyText) {
        this.store.rollbackLastTurn(record, userTurn.seq);
        throw new AppError("EPHEMERAL_AI_EMPTY_RESPONSE", {
          message: "AI 模型返回空回复，请检查模型配置或稍后重试",
          reason: "ai_empty_response",
        });
      }

      const latencyMs = Math.max(0, this.store.now() - startedAt);
      const assistantTurn = this.store.appendTurn(record, {
        role: "assistant",
        content: replyText,
        provider: response.provider ?? null,
        model: response.model ? response.model : null,
        tokensIn: response.usage?.tokensIn ?? 0,
        tokensOut: response.usage?.tokensOut ?? 0,
        latencyMs,
      });
      const nextExpiresAtMs = this.store.extendTtl(record);

      return {
        token: record.token,
        userTurn: toEphemeralTurnView(userTurn),
        assistantTurn: toEphemeralTurnView(assistantTurn),
        expiresAt: new Date(nextExpiresAtMs).toISOString(),
      };
    } finally {
      record.inFlight = false;
    }
  }

  /**
   * 立即零化并从内存中删除无痕会话，并写入纯元数据审计日志（`agent.ephemeral.wipe`）。
   */
  async wipeSession(
    token: string,
    actor: AuthUser | null,
  ): Promise<WipeEphemeralSessionResponseDto> {
    const { record, actorId } = this.requireOwnedSession(token, actor);
    const wipedMeta = this.store.wipe(record.token);
    if (!wipedMeta) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "无痕会话不存在或已过期",
      });
    }

    await this.writeMetadataAudit(
      actor,
      actorId,
      EPHEMERAL_AUDIT_ACTIONS.WIPE,
      token,
      {
        userId: actorId,
        modelRef: wipedMeta.modelRef,
        turnCount: wipedMeta.turnCount,
        totalChars: wipedMeta.totalChars,
      },
    );

    return {
      wiped: true,
      token,
    };
  }

  /**
   * 显式将无痕会话事务性转正为真实的持久化 `AgentSession` + `AgentStep` 行：
   *  - 落库前按全仓脱敏口径对标题、摘要与步骤正文执行 `sanitizeSecrets`；
   *  - 事务提交成功后立即零化并移除内存中的无痕令牌；
   *  - 写入纯元数据审计日志（`agent.ephemeral.promote`），绝不落盘原始对话文本。
   */
  async promoteSession(
    token: string,
    actor: AuthUser | null,
  ): Promise<PromoteEphemeralSessionResponseDto> {
    const { record, actorId } = this.requireOwnedSession(token, actor);
    if (record.inFlight || record.promoting) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "当前无痕会话正在处理中，暂不可转正",
      });
    }
    if (!this.dataSource || typeof this.dataSource.transaction !== "function") {
      throw new AppError("EPHEMERAL_PROMOTE_UNAVAILABLE", {
        message: "持久化数据源不可用，暂时无法将无痕会话转正",
        reason: "datasource_unavailable",
      });
    }

    record.promoting = true;
    const snapshot = {
      ownerUserId: record.ownerUserId,
      ownerUsername: record.ownerUsername,
      title: record.title,
      titleWasExplicit: record.titleWasExplicit,
      employeeId: record.employeeId,
      modelRef: record.modelRef,
      createdAtMs: record.createdAtMs,
      totalChars: record.totalChars,
      turns: record.turns.map((t) => ({ ...t })),
    };

    let savedSessionId: string;
    try {
      if (snapshot.employeeId) {
        if (!isUuidShape(snapshot.employeeId)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: "employeeId 必须为有效的 UUID 格式",
          });
        }
        await this.assertEmployeeAccess(snapshot.employeeId, actor, actorId);
      }

      const promotedAtMs = this.store.now();
      savedSessionId = await this.dataSource.transaction(async (manager) => {
        const sessionRepo = manager.getRepository(AgentSession);
        const stepRepo = manager.getRepository(AgentStep);

        const totalTokensIn = snapshot.turns.reduce(
          (sum, t) => sum + t.tokensIn,
          0,
        );
        const totalTokensOut = snapshot.turns.reduce(
          (sum, t) => sum + t.tokensOut,
          0,
        );
        const lastAssistant = [...snapshot.turns]
          .reverse()
          .find((t) => t.role === "assistant");
        const safeSummary = lastAssistant
          ? sanitizeSecrets(lastAssistant.content, {
              maxLength: PROMOTED_SUMMARY_MAX_CHARS,
            })
          : null;

        const kind: AgentSessionKind = snapshot.employeeId
          ? "employee_chat"
          : "chat";
        const contextJson: Record<string, unknown> = {
          promotedFromEphemeral: true,
          ...(snapshot.employeeId ? { employeeId: snapshot.employeeId } : {}),
          ...(snapshot.modelRef ? { modelRef: snapshot.modelRef } : {}),
        };

        const sessionEntity = sessionRepo.create({
          kind,
          status: "succeeded",
          title: sanitizeSecrets(snapshot.title, { maxLength: 255 }),
          titleSource: snapshot.titleWasExplicit ? "user" : "fallback",
          titleGeneratedAt: null,
          titleMessageSeqs: [],
          triggerSource: `user:${snapshot.ownerUserId}`,
          createdBy: formatCreatedBy(
            snapshot.ownerUsername,
            snapshot.ownerUserId,
          ),
          assignedToUserId: null,
          parentSessionId: null,
          contextJson,
          reviewKey: null,
          scopeJson: {},
          budgetJson: { ...DEFAULT_BUDGET },
          resultJson: null,
          summary: safeSummary,
          errorMessage: null,
          totalSteps: snapshot.turns.length,
          totalTokensIn,
          totalTokensOut,
          totalToolCalls: 0,
          startedAt: new Date(snapshot.createdAtMs),
          finishedAt: new Date(promotedAtMs),
        });

        const savedSession = await sessionRepo.save(sessionEntity);

        if (snapshot.turns.length > 0) {
          const stepEntities = snapshot.turns.map((turn) =>
            stepRepo.create({
              sessionId: savedSession.id,
              seq: turn.seq,
              role: turn.role,
              content: sanitizeSecrets(turn.content),
              reasoning: null,
              toolCallsJson: null,
              toolCallId: null,
              tokensIn: turn.tokensIn,
              tokensOut: turn.tokensOut,
              latencyMs: turn.latencyMs,
              provider: turn.provider
                ? turn.provider.slice(0, AGENT_STEP_PROVIDER_MAX_LENGTH)
                : null,
              model: turn.model
                ? turn.model.slice(0, AGENT_STEP_MODEL_MAX_LENGTH)
                : null,
              costMicroUsd: null,
              promptVersion:
                turn.role === "assistant" ? "ephemeral-promoted" : null,
              summary: null,
              clientMessageId: null,
              createdAt: new Date(turn.createdAt),
            }),
          );
          await stepRepo.save(stepEntities);
        }

        return savedSession.id;
      });
    } catch (err: unknown) {
      if (this.store.isLiveRecord(record)) {
        record.promoting = false;
      }
      const safeErr = buildDiagnosticPreview(
        err instanceof Error ? err.message : String(err),
        200,
      );
      this.logger.warn(
        `ephemeral(${fingerprintEphemeralToken(token)}) promote transaction failed: ${safeErr}`,
      );
      throw err;
    }

    // 仅在事务成功提交后才零化并移除内存中的无痕会话
    this.store.wipe(token);

    await this.writeMetadataAudit(
      actor,
      actorId,
      EPHEMERAL_AUDIT_ACTIONS.PROMOTE,
      token,
      {
        userId: actorId,
        modelRef: snapshot.modelRef,
        turnCount: snapshot.turns.length,
        totalChars: snapshot.totalChars,
      },
    );

    return {
      sessionId: savedSessionId,
      promotedStepCount: snapshot.turns.length,
    };
  }

  /**
   * 构造经过 `sanitizeSecrets` 脱敏的诊断预览文本（供运维排查或错误详情使用）。
   */
  buildSafeDiagnosticPreview(raw: string, maxLength = 160): string {
    return buildDiagnosticPreview(raw, maxLength);
  }

  /**
   * 返回仅含计数指标的内存环形存储诊断状态（零正文、零令牌）。
   */
  getDiagnosticStats(): EphemeralStoreDiagnosticStats {
    return this.store.getDiagnosticStats();
  }

  private requireActorId(actor: AuthUser | null | undefined): number {
    const actorId = resolveViewerUserId(actor);
    if (!actor || actorId === null) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "缺少有效的登录用户身份",
      });
    }
    return actorId;
  }

  private requireOwnedSession(
    token: string,
    actor: AuthUser | null | undefined,
  ): { record: EphemeralSessionRecord; actorId: number } {
    const actorId = this.requireActorId(actor);
    const record = this.store.getLive(token);
    if (!record) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "无痕会话不存在或已过期",
      });
    }
    const isAdmin = actor?.role === UserRole.ADMIN;
    if (!isAdmin && record.ownerUserId !== actorId) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "无痕会话不存在或已过期",
      });
    }
    return { record, actorId };
  }

  private validateTitle(raw: unknown): { value: string; explicit: boolean } {
    if (raw === undefined || raw === null) {
      return { value: EPHEMERAL_DEFAULT_TITLE, explicit: false };
    }
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "title 必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return { value: EPHEMERAL_DEFAULT_TITLE, explicit: false };
    }
    if (trimmed.length > EPHEMERAL_TITLE_MAX_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `title 长度不能超过 ${EPHEMERAL_TITLE_MAX_LENGTH} 字符`,
      });
    }
    return {
      value: sanitizeSecrets(trimmed, {
        maxLength: EPHEMERAL_TITLE_MAX_LENGTH,
      }),
      explicit: true,
    };
  }

  private validateEmployeeId(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "employeeId 必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `employeeId 长度不能超过 ${EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH} 字符`,
      });
    }
    if (!isUuidShape(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "employeeId 必须为有效的 UUID 格式",
      });
    }
    return trimmed;
  }

  private async assertEmployeeAccess(
    employeeId: string,
    actor: AuthUser | null | undefined,
    actorId: number,
  ): Promise<void> {
    if (actor?.role === UserRole.ADMIN) {
      return;
    }
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "当前用户无权使用该数字员工",
      });
    }
    let rows: unknown;
    try {
      rows = await this.dataSource.query(
        `SELECT 1 AS ok
         FROM "employee_grant"
         WHERE "employee_id" = $1
           AND "user_id" = $2
           AND "principal_kind" = 'user'
           AND "status" = 'active'
           AND ("expiry_at" IS NULL OR "expiry_at" > NOW())
         LIMIT 1`,
        [employeeId, actorId],
      );
    } catch (err: unknown) {
      const safeErr = buildDiagnosticPreview(
        err instanceof Error ? err.message : String(err),
        160,
      );
      this.logger.warn(
        `ephemeral employee_grant check failed (employeeId=${employeeId}): ${safeErr}`,
      );
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "当前用户无权使用该数字员工",
      });
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "当前用户无权使用该数字员工",
      });
    }
  }

  private validateModelRef(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "modelRef 必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > EPHEMERAL_MODEL_REF_MAX_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `modelRef 长度不能超过 ${EPHEMERAL_MODEL_REF_MAX_LENGTH} 字符`,
      });
    }
    if (/[/#]/.test(trimmed)) {
      if (!parseProviderModelVariant(trimmed)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "modelRef 格式非法，应为 providerId、providerId/model 或 providerId/model#variant",
        });
      }
      return trimmed;
    }
    if (!PLAIN_PROVIDER_ID_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "modelRef 格式非法，应为 providerId、providerId/model 或 providerId/model#variant",
      });
    }
    return trimmed;
  }

  private validateTtlMinutes(raw: unknown): number {
    const min = this.store.getMinTtlMinutes();
    const max = this.store.getMaxTtlMinutes();
    if (raw === undefined || raw === null) {
      return this.store.getDefaultTtlMinutes();
    }
    if (
      typeof raw !== "number" ||
      !Number.isSafeInteger(raw) ||
      raw < min ||
      raw > max
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `ttlMinutes 必须是 ${min}..${max} 之间的整数`,
      });
    }
    return raw;
  }

  private validateMessageContent(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "content 必须为非空字符串",
      });
    }
    const trimmed = raw.trim();
    if (trimmed.length < EPHEMERAL_MESSAGE_MIN_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: "content 不能为空" });
    }
    if (trimmed.length > EPHEMERAL_MESSAGE_MAX_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `content 长度不能超过 ${EPHEMERAL_MESSAGE_MAX_LENGTH} 字符`,
      });
    }
    return trimmed;
  }

  private resolveAiService(): AiService | null {
    if (this.aiService) return this.aiService;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(AiService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private resolveAuditService(): AuditService | null {
    if (this.auditService) return this.auditService;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(AuditService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * 写入严格纯元数据审计日志：`detail` 仅允许 `{ userId, modelRef, turnCount, totalChars }`
   * 四个字段，绝不记录任何 prompt、模型回复、标题或原始令牌。
   */
  private async writeMetadataAudit(
    actor: AuthUser | null | undefined,
    actorId: number,
    action: EphemeralAuditAction,
    token: string,
    metadata: EphemeralAuditMetadata,
  ): Promise<void> {
    const audit = this.resolveAuditService();
    if (!audit || typeof audit.log !== "function") return;

    const payload: AuditLogPayload = {
      userId: actorId,
      username: extractSafeUsername(actor) || undefined,
      action,
      resource: EPHEMERAL_AUDIT_RESOURCE,
      resourceId: fingerprintEphemeralToken(token),
      result: "success",
      detail: {
        userId: metadata.userId,
        modelRef: metadata.modelRef,
        turnCount: metadata.turnCount,
        totalChars: metadata.totalChars,
      },
    };

    try {
      await audit.log(payload);
    } catch (err: unknown) {
      const safeErr = buildDiagnosticPreview(
        err instanceof Error ? err.message : String(err),
        160,
      );
      this.logger.warn(
        `ephemeral(${fingerprintEphemeralToken(token)}) audit(${action}) write failed: ${safeErr}`,
      );
    }
  }
}

function extractSafeUsername(actor: AuthUser | null | undefined): string {
  const raw = typeof actor?.username === "string" ? actor.username.trim() : "";
  return raw.slice(0, 56);
}

function formatCreatedBy(username: string, ownerUserId: number): string {
  const clean = username.trim();
  const value = clean ? `user:${clean}` : `user:${ownerUserId}`;
  return value.slice(0, 64);
}
