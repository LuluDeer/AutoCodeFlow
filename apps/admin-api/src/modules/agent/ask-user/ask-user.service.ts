import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, type Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
  resolveViewerUserId,
  type AgentSessionOwnershipTarget,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  ASK_USER_MAX_DESCRIPTION_LENGTH,
  ASK_USER_MAX_EXPIRES_SECONDS,
  ASK_USER_MAX_TITLE_LENGTH,
  ASK_USER_MIN_EXPIRES_SECONDS,
  type AskUserPromptStatus,
  type AskUserQuestion,
} from "./ask-user.types";
import {
  formatAskUserAnswersForResume,
  validateAndNormalizeAnswers,
  validateAndNormalizeQuestions,
} from "./ask-user.validation";
import {
  type AnswerAskUserPromptDto,
  type AnswerAskUserPromptResponseDto,
  type AskUserPromptViewDto,
  type ListAskUserPromptsResponseDto,
} from "./dto/ask-user.dto";
import { AgentAskUserPrompt } from "./entities/agent-ask-user-prompt.entity";

/** 原子 UPDATE RETURNING 兼容 TypeORM PG 返回的 `[rows, rowCount]` 二元组。 */
function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}

interface RawSessionOwnershipRow {
  id: string;
  createdBy: string | null;
  assignedToUserId: number | string | null;
  status: string;
}

interface RawAskUserPromptRow {
  id: string;
  session_id: string;
  tool_call_id: string | null;
  title: string;
  description: string | null;
  questions: AskUserQuestion[];
  status: AskUserPromptStatus;
  answers: Record<string, unknown> | null;
  answered_by: number | string | null;
  answered_at: Date | string | null;
  expires_at: Date | string | null;
  created_at: Date | string;
}

export interface CreateAskUserPromptInput {
  sessionId: string;
  toolCallId?: string | null;
  title: string;
  description?: string | null;
  questions: AskUserQuestion[];
  expiresInSeconds?: number | null;
}

export interface AskUserResumeHookContext {
  sessionId: string;
  prompt: AskUserPromptViewDto;
  answers: Readonly<Record<string, unknown>>;
  summary: string;
  viewer: AuthUser;
}

export interface AskUserResumeHookResult {
  resumed: boolean;
  action?: string | null;
}

export type AskUserResumeHook = (
  ctx: AskUserResumeHookContext,
) => Promise<AskUserResumeHookResult | void>;

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toSafeIntOrNull(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

function toPromptView(entity: AgentAskUserPrompt): AskUserPromptViewDto {
  return {
    id: entity.id,
    sessionId: entity.sessionId,
    toolCallId: entity.toolCallId ?? null,
    title: entity.title,
    description: entity.description ?? null,
    questions: Array.isArray(entity.questions) ? entity.questions : [],
    status: entity.status,
    answers: entity.answers ?? null,
    answeredBy: toSafeIntOrNull(entity.answeredBy),
    answeredAt: toIsoOrNull(entity.answeredAt),
    expiresAt: toIsoOrNull(entity.expiresAt),
    createdAt: toIsoOrNull(entity.createdAt) ?? new Date(0).toISOString(),
  };
}

function rawRowToPromptView(row: RawAskUserPromptRow): AskUserPromptViewDto {
  return {
    id: row.id,
    sessionId: row.session_id,
    toolCallId: row.tool_call_id ?? null,
    title: row.title,
    description: row.description ?? null,
    questions: Array.isArray(row.questions) ? row.questions : [],
    status: row.status,
    answers: row.answers ?? null,
    answeredBy: toSafeIntOrNull(row.answered_by),
    answeredAt: toIsoOrNull(row.answered_at),
    expiresAt: toIsoOrNull(row.expires_at),
    createdAt: toIsoOrNull(row.created_at) ?? new Date(0).toISOString(),
  };
}

/**
 * W47-5（UX-F5）：会话内 `ask_user` 结构化提问卡片服务。
 *
 * - 严格复用 `agent-session-ownership` 的读/写归属判据：读面允许 ADMIN / 发起人 / 交接接收人，
 *   写面（提交回答）仅允许 ADMIN 或原发起人，并记录 `recordOwnershipAssertion("agent-session", "write")`；
 * - 回答采用条件 UPDATE `WHERE id = $1 AND status = 'pending'` 原子冻结，防止并发双答或过期后作答；
 * - 支持可选 `resumeHook`（默认走 `AgentEventStreamService.sendMessageAndResume` 幂等续跑）唤醒等待中会话。
 */
@Injectable()
export class AskUserService {
  private readonly logger = new Logger(AskUserService.name);
  private resumeHook: AskUserResumeHook | null = null;

  constructor(
    @InjectRepository(AgentAskUserPrompt)
    private readonly promptRepo: Repository<AgentAskUserPrompt>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly sessions?: AgentSessionService | null,
    @Optional()
    private readonly eventStream?: AgentEventStreamService | null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /** 挂载或清除自定义恢复钩子（供运行时扩展或单测替身使用）。 */
  attachResumeHook(hook: AskUserResumeHook | null): void {
    this.resumeHook = hook;
  }

  /**
   * 由 `ask_user` 工具调用：创建一条 `pending` 状态的结构化提问卡片。
   * 会话身份由工具执行上下文注入，服务层复核标题、描述、问题结构与过期窗口。
   */
  async createPromptFromTool(
    input: CreateAskUserPromptInput,
  ): Promise<AskUserPromptViewDto> {
    if (!isUuidShape(input.sessionId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sessionId 必须是合法 UUID",
      });
    }

    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title || title.length > ASK_USER_MAX_TITLE_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `title 必须是 1..${ASK_USER_MAX_TITLE_LENGTH} 字符的非空字符串`,
      });
    }

    let description: string | null = null;
    if (input.description !== undefined && input.description !== null) {
      if (typeof input.description !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "description 必须是字符串",
        });
      }
      const trimmed = input.description.trim();
      if (trimmed.length > ASK_USER_MAX_DESCRIPTION_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `description 长度不能超过 ${ASK_USER_MAX_DESCRIPTION_LENGTH}`,
        });
      }
      description = trimmed.length > 0 ? trimmed : null;
    }

    const questions = validateAndNormalizeQuestions(input.questions);

    let expiresAt: Date | null = null;
    if (
      input.expiresInSeconds !== undefined &&
      input.expiresInSeconds !== null
    ) {
      if (
        typeof input.expiresInSeconds !== "number" ||
        !Number.isInteger(input.expiresInSeconds) ||
        input.expiresInSeconds < ASK_USER_MIN_EXPIRES_SECONDS ||
        input.expiresInSeconds > ASK_USER_MAX_EXPIRES_SECONDS
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `expiresInSeconds 必须是 ${ASK_USER_MIN_EXPIRES_SECONDS}..${ASK_USER_MAX_EXPIRES_SECONDS} 之间的整数`,
        });
      }
      expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
    }

    const toolCallId =
      typeof input.toolCallId === "string" && input.toolCallId.trim().length > 0
        ? input.toolCallId.trim().slice(0, 128)
        : null;

    // 确认目标会话存在（内部调用不传 viewer）。
    await this.requireSessionTarget(input.sessionId);

    const entity = this.promptRepo.create({
      sessionId: input.sessionId,
      toolCallId,
      title,
      description,
      questions,
      status: "pending",
      answers: null,
      answeredBy: null,
      answeredAt: null,
      expiresAt,
    });

    const saved = await this.promptRepo.save(entity);
    if (this.sessions && typeof this.sessions.markWaiting === "function") {
      try {
        await this.sessions.markWaiting(input.sessionId, "ask_user");
      } catch (err: unknown) {
        this.logger.warn(
          `ask_user markWaiting failed (prompt already persisted): session=${input.sessionId} prompt=${saved.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return toPromptView(saved);
  }

  /**
   * 列出指定会话的提问卡片（待回答 + 已回答 + 已取消/已过期），严格校验会话读归属。
   */
  async listPrompts(
    sessionId: string,
    viewer: AuthUser,
    options?: { status?: AskUserPromptStatus },
  ): Promise<ListAskUserPromptsResponseDto> {
    if (!isUuidShape(sessionId)) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }

    const session = await this.requireSessionTarget(sessionId);
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    // 惰性收敛已到期的 pending 卡片（best-effort，不阻塞只读面）。
    await this.expireOverdueForSession(sessionId);

    const allRows = await this.promptRepo.find({
      where: { sessionId },
      order: { createdAt: "DESC" },
    });

    const pendingCount = allRows.filter((r) => r.status === "pending").length;
    const answeredCount = allRows.filter((r) => r.status === "answered").length;

    const filtered = options?.status
      ? allRows.filter((r) => r.status === options.status)
      : allRows;

    return {
      sessionId,
      items: filtered.map(toPromptView),
      total: filtered.length,
      pendingCount,
      answeredCount,
    };
  }

  /**
   * 用户提交提问卡片的结构化回答：
   *  1. 校验会话写归属（仅 ADMIN 或原发起人）并记录 `agent-session:write` 属主断言证据；
   *  2. 校验必填项、枚举值白名单、开关/文本类型与长度；
   *  3. 执行条件 UPDATE `WHERE id = $1 AND status = 'pending'` 原子冻结防并发双答；
   *  4. 触发可选 resume hook 或默认 `AgentEventStreamService.sendMessageAndResume` 唤醒等待中的会话。
   */
  async answerPrompt(
    sessionId: string,
    promptId: string,
    dto: AnswerAskUserPromptDto,
    viewer: AuthUser,
  ): Promise<AnswerAskUserPromptResponseDto> {
    if (!isUuidShape(sessionId)) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    if (!isUuidShape(promptId)) {
      throw new AppError("STATUS_NOT_FOUND", { detail: "提问卡片不存在" });
    }

    const session = await this.requireSessionTarget(sessionId);
    assertAgentSessionOperate(viewer, session);
    recordOwnershipAssertion("agent-session", "write");

    const prompt = await this.promptRepo.findOne({
      where: { id: promptId, sessionId },
    });
    if (!prompt) {
      throw new AppError("STATUS_NOT_FOUND", { detail: "提问卡片不存在" });
    }

    if (
      prompt.status === "pending" &&
      prompt.expiresAt &&
      prompt.expiresAt.getTime() <= Date.now()
    ) {
      await this.expirePromptIfPending(prompt.id, sessionId);
      throw new AppError("STATUS_CONFLICT", {
        detail: "该提问卡片已过期，无法再提交回答",
      });
    }

    if (prompt.status !== "pending") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `该提问卡片当前状态为 ${prompt.status}，不可重复作答`,
      });
    }

    const normalizedAnswers = validateAndNormalizeAnswers(
      prompt.questions,
      dto.answers,
    );
    const answeredBy = resolveViewerUserId(viewer);

    const rawUpdate = await this.dataSource.query(
      `
      UPDATE "agent_ask_user_prompts"
      SET "status" = 'answered',
          "answers" = $2::jsonb,
          "answered_by" = $3,
          "answered_at" = now()
      WHERE "id" = $1
        AND "session_id" = $4
        AND "status" = 'pending'
        AND ("expires_at" IS NULL OR "expires_at" > now())
      RETURNING
        "id",
        "session_id",
        "tool_call_id",
        "title",
        "description",
        "questions",
        "status",
        "answers",
        "answered_by",
        "answered_at",
        "expires_at",
        "created_at"
      `,
      [promptId, JSON.stringify(normalizedAnswers), answeredBy, sessionId],
    );

    const updatedRows = returningRows<RawAskUserPromptRow>(rawUpdate);
    if (updatedRows.length === 0) {
      await this.expirePromptIfPending(promptId, sessionId);
      throw new AppError("STATUS_CONFLICT", {
        detail: "该提问卡片已被回答或已失效，请刷新后查看",
      });
    }

    const frozenPrompt = rawRowToPromptView(updatedRows[0]);
    const shouldResume = dto.resume !== false;
    const resumeOutcome = shouldResume
      ? await this.triggerResume(
          sessionId,
          frozenPrompt,
          normalizedAnswers,
          viewer,
        )
      : { resumed: false, resumeAction: "skipped" };

    await this.safeAudit({
      userId: answeredBy ?? undefined,
      action: "agent.ask_user.answered",
      resource: "agent_ask_user_prompt",
      resourceId: frozenPrompt.id,
      detail: {
        sessionId,
        title: frozenPrompt.title,
        answeredKeys: Object.keys(normalizedAnswers),
        resumed: resumeOutcome.resumed,
        resumeAction: resumeOutcome.resumeAction,
      },
    });

    return {
      prompt: frozenPrompt,
      resumed: resumeOutcome.resumed,
      resumeAction: resumeOutcome.resumeAction,
    };
  }

  /**
   * 取消待回答提问卡片（供内部编排/清理路径复用；同样使用条件 UPDATE 防并发）。
   */
  async cancelPrompt(
    sessionId: string,
    promptId: string,
    viewer?: AuthUser,
  ): Promise<AskUserPromptViewDto> {
    if (!isUuidShape(sessionId)) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    if (!isUuidShape(promptId)) {
      throw new AppError("STATUS_NOT_FOUND", { detail: "提问卡片不存在" });
    }

    const session = await this.requireSessionTarget(sessionId);
    if (viewer !== undefined) {
      assertAgentSessionOperate(viewer, session);
    }

    const rawUpdate = await this.dataSource.query(
      `
      UPDATE "agent_ask_user_prompts"
      SET "status" = 'cancelled'
      WHERE "id" = $1
        AND "session_id" = $2
        AND "status" = 'pending'
      RETURNING
        "id",
        "session_id",
        "tool_call_id",
        "title",
        "description",
        "questions",
        "status",
        "answers",
        "answered_by",
        "answered_at",
        "expires_at",
        "created_at"
      `,
      [promptId, sessionId],
    );

    const updatedRows = returningRows<RawAskUserPromptRow>(rawUpdate);
    if (updatedRows.length === 0) {
      const existing = await this.promptRepo.findOne({
        where: { id: promptId, sessionId },
      });
      if (!existing) {
        throw new AppError("STATUS_NOT_FOUND", { detail: "提问卡片不存在" });
      }
      throw new AppError("STATUS_CONFLICT", {
        detail: `该提问卡片当前状态为 ${existing.status}，不可取消`,
      });
    }

    return rawRowToPromptView(updatedRows[0]);
  }

  private async triggerResume(
    sessionId: string,
    prompt: AskUserPromptViewDto,
    answers: Readonly<Record<string, unknown>>,
    viewer: AuthUser,
  ): Promise<{ resumed: boolean; resumeAction: string | null }> {
    const summary = formatAskUserAnswersForResume(prompt, answers);

    if (this.resumeHook) {
      try {
        const hookResult = await this.resumeHook({
          sessionId,
          prompt,
          answers,
          summary,
          viewer,
        });
        const resumed =
          hookResult && typeof hookResult === "object"
            ? Boolean(hookResult.resumed)
            : true;
        const resumeAction =
          hookResult &&
          typeof hookResult === "object" &&
          hookResult.action !== undefined
            ? hookResult.action
            : resumed
              ? "hook"
              : "hook_skipped";
        return {
          resumed,
          resumeAction,
        };
      } catch (err: unknown) {
        this.logger.warn(
          `ask_user custom resumeHook failed (answer already persisted): session=${sessionId} prompt=${prompt.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return { resumed: false, resumeAction: "hook_failed" };
      }
    }

    if (!this.eventStream) {
      return { resumed: false, resumeAction: "no_resume_transport" };
    }

    try {
      const actorId = resolveViewerUserId(viewer);
      const actor =
        typeof viewer.username === "string" && viewer.username.trim().length > 0
          ? viewer.username.trim()
          : actorId !== null
            ? `user:${actorId}`
            : "user";

      const result = await this.eventStream.sendMessageAndResume(sessionId, {
        content: summary,
        mode: "followup",
        actor,
        viewer,
        clientMessageId: `ask-user-answer:${prompt.id}`,
      });
      const resumed =
        result.action === "enqueued" || result.action === "steered";
      return {
        resumed,
        resumeAction: result.action,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `ask_user sendMessageAndResume failed (answer already persisted): session=${sessionId} prompt=${prompt.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { resumed: false, resumeAction: "resume_failed" };
    }
  }

  private async requireSessionTarget(
    sessionId: string,
  ): Promise<{ id: string; status: string } & AgentSessionOwnershipTarget> {
    if (this.sessions) {
      const session = await this.sessions.requireById(sessionId);
      return {
        id: session.id,
        status: session.status,
        createdBy: session.createdBy,
        assignedToUserId: session.assignedToUserId,
      };
    }

    const rows = (await this.dataSource.query(
      `
      SELECT "id", "createdBy", "assignedToUserId", "status"
      FROM "agent_sessions"
      WHERE "id" = $1
      LIMIT 1
      `,
      [sessionId],
    )) as RawSessionOwnershipRow[];

    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return {
      id: row.id,
      status: row.status,
      createdBy: row.createdBy,
      assignedToUserId: row.assignedToUserId,
    };
  }

  private async expireOverdueForSession(sessionId: string): Promise<void> {
    try {
      await this.dataSource.query(
        `
        UPDATE "agent_ask_user_prompts"
        SET "status" = 'expired'
        WHERE "session_id" = $1
          AND "status" = 'pending'
          AND "expires_at" IS NOT NULL
          AND "expires_at" <= now()
        `,
        [sessionId],
      );
    } catch (err: unknown) {
      this.logger.warn(
        `ask_user lazy expire skipped: session=${sessionId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async expirePromptIfPending(
    promptId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `
        UPDATE "agent_ask_user_prompts"
        SET "status" = 'expired'
        WHERE "id" = $1
          AND "session_id" = $2
          AND "status" = 'pending'
          AND "expires_at" IS NOT NULL
          AND "expires_at" <= now()
        `,
        [promptId, sessionId],
      );
    } catch {
      // best-effort lazy expiration
    }
  }

  private async safeAudit(payload: {
    userId?: number;
    action: string;
    resource: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `ask_user audit skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
