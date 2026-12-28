import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { AuditService } from "../../audit/audit.service";
import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
  type PersonalAutomationActionType,
  type PersonalAutomationTriggerType,
} from "../../personal-automations/entities/personal-automation.entity";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "../../personal-automations/personal-automations.constants";
import { PersonalAutomationsError } from "../../personal-automations/personal-automations.errors";
import { isValidCron5Field } from "../../personal-automations/personal-automation-schedule.cron";
import { validateFrontMatter } from "../../sop/sop-frontmatter";
import { UserRole } from "../../users/entities/user.entity";
import {
  assertAgentSessionOperate,
  resolveViewerUserId,
} from "../runtime/agent-session-ownership";
import { sanitizeString } from "../tools/agent-sanitize.util";
import {
  CRYSTALLIZE_PARAM_TYPES,
  CRYSTALLIZE_TARGETS,
  type CrystallizeAutomationPreviewDto,
  type CrystallizeCreatedAssetDto,
  type CrystallizeParamSchemaItemDto,
  type CrystallizeSessionDto,
  type CrystallizeSopDraftPreviewDto,
  type CrystallizeTarget,
  type SessionCrystallizeResponseDto,
} from "./dto/session-crystallize.dto";
import {
  buildCrystallizeSlug,
  extractSessionCrystallize,
  type CrystallizeStepInput,
  type CrystallizeToolCallInput,
} from "./session-crystallize.extractor";

const MAX_STEPS_LOAD = 300;
const MAX_TOOL_CALLS_LOAD = 300;
const MAX_SLUG_SUFFIX_ATTEMPTS = 50;
const MAX_AUTOMATIONS_PER_USER = 50;
const NOTIFY_TITLE_MAX = 200;
const NOTIFY_BODY_MAX = 2000;
const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const PARAM_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

interface SessionRow {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  summary: string | null;
  createdBy: string | null;
  assignedToUserId: number | null;
  contextJson: Record<string, unknown> | null;
}

interface StepRow {
  seq: number;
  role: string;
  content: string | null;
}

interface ToolCallRow {
  toolName: string;
  tier: string | null;
  argsJson: Record<string, unknown> | null;
  status: string;
}

/**
 * W46-5（MA-F1）：任意数字员工 / Agent 会话一键蒸馏服务。
 *
 * 核心安全与治理不变量：
 *  1. 严格会话归属：非属主且非 ADMIN（含仅只读交接接收人）一律 404 `AGENT_SESSION_NOT_FOUND`；
 *  2. 预览零副作用：`dryRun=true` 绝不写库、不落审计、不占配额；
 *  3. SOP 草稿安全门：`target='sop_draft'` 落库（`dryRun=false`）仅限 ADMIN
 *     （与 `POST /api/sop` 权限口径一致，普通 USER 仅可 `dryRun=true` 预览）；
 *     落库恒为 `status='draft'` 且 `currentVersion=NULL`，
 *     绝不自动发布（发布仍强制走既有审批/校验链）；
 *  4. 个人自动化默认禁用：`target='personal_automation'` 落库恒为 `enabled=false`
 *     且沿用每用户 50 条配额与严格 5 字段 cron 校验，用户核对后手动开启；
 *  5. 血缘可追溯：两类落库资产均记录 `source_session_id = session.id`，SOP 同时记录 `params_schema`。
 */
@Injectable()
export class SessionCrystallizeService {
  private readonly logger = new Logger(SessionCrystallizeService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async crystallize(
    sessionId: string,
    dto: CrystallizeSessionDto,
    user: AuthUser,
    meta?: { ip?: string | null },
  ): Promise<SessionCrystallizeResponseDto> {
    const viewerUserId = resolveViewerUserId(user);
    if (viewerUserId === null) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }

    const session = await this.loadOwnedSession(sessionId, user);
    const dryRun = dto.dryRun === true;
    const target = this.resolveTarget(dto.target, dryRun);

    // 与全站 POST /api/sop (@Roles(UserRole.ADMIN)) 权限口径一致：
    // 普通 USER 仅可 dryRun=true 只读预览 SOP 草稿，或创建个人自动化规则；
    // 禁止非管理员写入全局 sops 表。
    if (target === "sop_draft" && !dryRun) {
      this.assertAdminForSopDraftPersist(user);
    }

    const [steps, toolCalls] = await Promise.all([
      this.loadSteps(session.id),
      this.loadToolCalls(session.id),
    ]);

    const extracted = extractSessionCrystallize({
      sessionId: session.id,
      kind: session.kind,
      title: session.title,
      summary: session.summary,
      contextJson: session.contextJson,
      steps,
      toolCalls,
    });

    const merged = this.applyOverrides(extracted, dto, target);

    if (dryRun) {
      return {
        sessionId: session.id,
        target,
        dryRun: true,
        suggestedTitle: merged.suggestedTitle,
        goalSummary: extracted.goalSummary,
        promptTemplate: merged.promptTemplate,
        paramsSchema: merged.paramsSchema,
        detectedTools: extracted.detectedTools,
        suggestedCron: merged.suggestedCron,
        suggestedTriggerType: merged.suggestedTriggerType,
        sopDraftPreview: merged.sopDraftPreview,
        automationPreview: merged.automationPreview,
        created: null,
      };
    }

    const created =
      target === "sop_draft"
        ? await this.persistSopDraft(
            session.id,
            merged.sopDraftPreview,
            viewerUserId,
            user,
            extracted.detectedTools.length,
            meta?.ip ?? null,
          )
        : await this.persistPersonalAutomation(
            session.id,
            merged.automationPreview,
            viewerUserId,
            user,
            meta?.ip ?? null,
          );

    if (target === "sop_draft" && created.slug) {
      merged.sopDraftPreview.slug = created.slug;
    }

    return {
      sessionId: session.id,
      target,
      dryRun: false,
      suggestedTitle: merged.suggestedTitle,
      goalSummary: extracted.goalSummary,
      promptTemplate: merged.promptTemplate,
      paramsSchema: merged.paramsSchema,
      detectedTools: extracted.detectedTools,
      suggestedCron: merged.suggestedCron,
      suggestedTriggerType: merged.suggestedTriggerType,
      sopDraftPreview: merged.sopDraftPreview,
      automationPreview: merged.automationPreview,
      created,
    };
  }

  // ── 只读加载与归属校验 ───────────────────────────────────────────────────

  private async loadOwnedSession(
    sessionId: string,
    user: AuthUser,
  ): Promise<SessionRow> {
    const rows = (await this.dataSource.query(
      `SELECT "id", "kind", "status", "title", "summary", "createdBy", "assignedToUserId", "contextJson"
       FROM "agent_sessions"
       WHERE "id" = $1
       LIMIT 1`,
      [sessionId],
    )) as SessionRow[];

    const session = rows?.[0] ?? null;
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    // 严格写面归属校验：非属主且非 ADMIN（含只读交接接收人）一律同形 404。
    assertAgentSessionOperate(user, session);
    return session;
  }

  private async loadSteps(sessionId: string): Promise<CrystallizeStepInput[]> {
    const rows = (await this.dataSource.query(
      `SELECT "seq", "role", "content"
       FROM "agent_steps"
       WHERE "sessionId" = $1
       ORDER BY "seq" ASC
       LIMIT $2`,
      [sessionId, MAX_STEPS_LOAD],
    )) as StepRow[];
    return Array.isArray(rows) ? rows : [];
  }

  private async loadToolCalls(
    sessionId: string,
  ): Promise<CrystallizeToolCallInput[]> {
    const rows = (await this.dataSource.query(
      `SELECT "toolName", "tier", "argsJson", "status"
       FROM "agent_tool_calls"
       WHERE "sessionId" = $1
       ORDER BY "createdAt" ASC, "id" ASC
       LIMIT $2`,
      [sessionId, MAX_TOOL_CALLS_LOAD],
    )) as ToolCallRow[];
    return Array.isArray(rows) ? rows : [];
  }

  // ── 参数归一化与用户覆写 ─────────────────────────────────────────────────

  private resolveTarget(
    raw: CrystallizeTarget | undefined,
    dryRun: boolean,
  ): CrystallizeTarget {
    if (raw === undefined) {
      if (dryRun) return "sop_draft";
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    if (!(CRYSTALLIZE_TARGETS as readonly string[]).includes(raw)) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return raw;
  }

  private applyOverrides(
    extracted: ReturnType<typeof extractSessionCrystallize>,
    dto: CrystallizeSessionDto,
    target: CrystallizeTarget,
  ): {
    suggestedTitle: string;
    promptTemplate: string;
    paramsSchema: CrystallizeParamSchemaItemDto[];
    suggestedCron: string;
    suggestedTriggerType: PersonalAutomationTriggerType;
    sopDraftPreview: CrystallizeSopDraftPreviewDto;
    automationPreview: CrystallizeAutomationPreviewDto;
  } {
    const titleOverride =
      typeof dto.title === "string" && dto.title.trim().length > 0
        ? sanitizeString(dto.title.trim()).slice(0, 160)
        : null;
    const suggestedTitle = titleOverride ?? extracted.suggestedTitle;

    const paramsSchema =
      dto.paramsSchema !== undefined
        ? this.normalizeParamsSchema(dto.paramsSchema)
        : extracted.paramsSchema;

    const promptTemplate =
      typeof dto.promptTemplate === "string" &&
      dto.promptTemplate.trim().length > 0
        ? sanitizeString(dto.promptTemplate.trim()).slice(
            0,
            PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
          )
        : extracted.promptTemplate;

    let sopSlug = extracted.sopDraftPreview.slug;
    if (dto.slug !== undefined) {
      const candidate = dto.slug.trim();
      if (!SOP_SLUG_RE.test(candidate)) {
        throw new AppError(ErrorCode.SOP_SLUG_INVALID);
      }
      sopSlug = candidate;
    } else if (titleOverride) {
      sopSlug = buildCrystallizeSlug(
        titleOverride,
        extracted.sopDraftPreview.sourceSessionId,
      );
    }

    const bodyMarkdown =
      typeof dto.bodyMarkdown === "string" && dto.bodyMarkdown.trim().length > 0
        ? sanitizeString(dto.bodyMarkdown)
        : extracted.sopDraftPreview.bodyMarkdown;

    const sopDraftPreview: CrystallizeSopDraftPreviewDto = {
      ...extracted.sopDraftPreview,
      slug: sopSlug,
      title: suggestedTitle,
      status: "draft",
      bodyMarkdown,
      paramsSchema,
    };

    // 个人自动化规则覆写
    const triggerType = this.resolveTriggerType(
      dto.triggerType ?? extracted.automationPreview.triggerType,
    );
    const suggestedCron =
      typeof dto.cron === "string" && dto.cron.trim().length > 0
        ? dto.cron.trim()
        : extracted.suggestedCron;

    if (
      triggerType === "schedule" &&
      (dto.cron !== undefined || target === "personal_automation") &&
      !isValidCron5Field(suggestedCron)
    ) {
      throw new PersonalAutomationsError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }

    const triggerConfig: Record<string, unknown> = {
      ...extracted.automationPreview.triggerConfig,
    };
    if (triggerType === "schedule") {
      triggerConfig.cron = suggestedCron;
      delete triggerConfig.taskId;
    } else {
      delete triggerConfig.cron;
      if (triggerType === "task_failed" && dto.taskId?.trim()) {
        triggerConfig.taskId = dto.taskId.trim().slice(0, 64);
      }
    }

    let actionType = extracted.automationPreview.actionType;
    if (dto.actionType !== undefined) {
      actionType = this.resolveActionType(dto.actionType);
    } else if (dto.employeeId?.trim()) {
      actionType = "run_employee";
    } else if (dto.taskId?.trim() && actionType !== "run_employee") {
      actionType = "run_task";
    }

    const actionConfig = this.buildAutomationActionConfig(
      actionType,
      extracted.automationPreview.actionConfig,
      {
        title: suggestedTitle,
        promptTemplate,
        employeeId: dto.employeeId,
        taskId: dto.taskId,
        notifySummary: dto.notifySummary,
      },
      target === "personal_automation",
    );

    const description =
      typeof dto.description === "string" && dto.description.trim().length > 0
        ? sanitizeString(dto.description.trim()).slice(0, 1000)
        : extracted.automationPreview.description;

    const automationPreview: CrystallizeAutomationPreviewDto = {
      name: suggestedTitle.slice(0, 160),
      description,
      triggerType,
      triggerConfig,
      actionType,
      actionConfig,
      enabled: false,
      sourceSessionId: extracted.automationPreview.sourceSessionId,
    };

    return {
      suggestedTitle,
      promptTemplate,
      paramsSchema,
      suggestedCron,
      suggestedTriggerType: triggerType,
      sopDraftPreview,
      automationPreview,
    };
  }

  private normalizeParamsSchema(
    items: readonly CrystallizeParamSchemaItemDto[],
  ): CrystallizeParamSchemaItemDto[] {
    const seen = new Set<string>();
    const out: CrystallizeParamSchemaItemDto[] = [];
    for (const item of items.slice(0, 30)) {
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!PARAM_NAME_RE.test(name) || seen.has(name)) {
        throw new AppError("INVALID_VALUE_FORMAT");
      }
      if (!(CRYSTALLIZE_PARAM_TYPES as readonly string[]).includes(item.type)) {
        throw new AppError("INVALID_VALUE_FORMAT");
      }
      seen.add(name);
      out.push({
        name,
        label: sanitizeString((item.label ?? name).trim()).slice(0, 80) || name,
        type: item.type,
        required: Boolean(item.required),
        defaultValue:
          item.defaultValue !== undefined && item.defaultValue !== null
            ? sanitizeString(String(item.defaultValue).trim()).slice(0, 200)
            : null,
        example: sanitizeString(String(item.example ?? "").trim()).slice(
          0,
          200,
        ),
      });
    }
    return out;
  }

  private resolveTriggerType(raw: string): PersonalAutomationTriggerType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    return value as PersonalAutomationTriggerType;
  }

  private resolveActionType(raw: string): PersonalAutomationActionType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_ACTION_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    return value as PersonalAutomationActionType;
  }

  private buildAutomationActionConfig(
    actionType: PersonalAutomationActionType,
    baseConfig: Record<string, unknown>,
    opts: {
      title: string;
      promptTemplate: string;
      employeeId?: string;
      taskId?: string;
      notifySummary?: boolean;
    },
    strict: boolean,
  ): Record<string, unknown> {
    if (actionType === "record") {
      return {};
    }
    if (actionType === "run_employee") {
      const employeeId = (
        opts.employeeId ??
        (typeof baseConfig.employeeId === "string" ? baseConfig.employeeId : "")
      ).trim();
      const promptTemplate = opts.promptTemplate
        .trim()
        .slice(0, PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX);
      if (
        strict &&
        (!employeeId || employeeId.length > 64 || !promptTemplate)
      ) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      return {
        employeeId: employeeId.slice(0, 64),
        promptTemplate,
        notifySummary:
          opts.notifySummary !== undefined
            ? opts.notifySummary
            : typeof baseConfig.notifySummary === "boolean"
              ? baseConfig.notifySummary
              : true,
      };
    }
    if (actionType === "run_task") {
      const taskId = (
        opts.taskId ??
        (typeof baseConfig.taskId === "string" ? baseConfig.taskId : "")
      ).trim();
      if (strict && (!taskId || taskId.length > 64)) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      return { taskId: taskId.slice(0, 64) };
    }
    // notify
    return {
      title: opts.title.slice(0, NOTIFY_TITLE_MAX),
      body: opts.promptTemplate.slice(0, NOTIFY_BODY_MAX),
    };
  }

  // ── 落库：SOP 草稿（仅限 ADMIN，绝不自动发布）───────────────────────────

  private assertAdminForSopDraftPersist(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "仅管理员可将对话蒸馏保存为全局 SOP 草稿（普通用户可使用 dryRun=true 预览，或保存为个人自动化规则） / Only administrators can persist a distilled global SOP draft (regular users may preview with dryRun=true or save as a personal automation)",
      });
    }
  }

  private async persistSopDraft(
    sessionId: string,
    preview: CrystallizeSopDraftPreviewDto,
    viewerUserId: number,
    user: AuthUser,
    detectedToolCount: number,
    ip: string | null,
  ): Promise<CrystallizeCreatedAssetDto> {
    this.assertAdminForSopDraftPersist(user);
    const validatedFm = validateFrontMatter(preview.frontMatterJson, {
      strict: false,
    });
    const baseSlug = preview.slug;
    if (!SOP_SLUG_RE.test(baseSlug)) {
      throw new AppError(ErrorCode.SOP_SLUG_INVALID);
    }

    const newId = randomUUID();
    const now = new Date();
    const createdBy = `user:${viewerUserId}`;
    const fmJsonStr = JSON.stringify(validatedFm);
    const paramsJsonStr = JSON.stringify(preview.paramsSchema);

    let persistedSlug: string | null = null;
    for (let attempt = 1; attempt <= MAX_SLUG_SUFFIX_ATTEMPTS; attempt++) {
      const candidateSlug =
        attempt === 1
          ? baseSlug
          : `${baseSlug.slice(0, Math.max(1, 128 - String(attempt).length - 1))}-${attempt}`;
      try {
        await this.dataSource.query(
          `INSERT INTO "sops" (
             "id", "slug", "title", "currentVersion", "status",
             "applicationId", "frontMatterJson", "bodyMarkdown",
             "createdBy", "convertKey", "source_session_id", "params_schema",
             "createdAt", "updatedAt"
           )
           VALUES (
             $1, $2, $3, NULL, 'draft',
             NULL, $4::jsonb, $5,
             $6, NULL, $7, $8::jsonb,
             $9, $9
           )`,
          [
            newId,
            candidateSlug,
            preview.title,
            fmJsonStr,
            preview.bodyMarkdown,
            createdBy,
            sessionId,
            paramsJsonStr,
            now,
          ],
        );
        persistedSlug = candidateSlug;
        break;
      } catch (err: unknown) {
        if (isUniqueViolation(err) && attempt < MAX_SLUG_SUFFIX_ATTEMPTS) {
          continue;
        }
        throw err;
      }
    }

    if (!persistedSlug) {
      throw new AppError(ErrorCode.SOP_SLUG_INVALID);
    }

    await this.safeAudit({
      userId: viewerUserId,
      username: user.username,
      ip: ip ?? undefined,
      action: "agent.session.crystallize_sop_draft",
      resource: "sop",
      resourceId: newId,
      result: "success",
      detail: {
        sessionId,
        slug: persistedSlug,
        paramCount: preview.paramsSchema.length,
        detectedToolCount,
        status: "draft",
      },
    });

    return {
      target: "sop_draft",
      id: newId,
      slug: persistedSlug,
      title: preview.title,
      status: "draft",
      sourceSessionId: sessionId,
    };
  }

  // ── 落库：个人自动化规则（默认禁用态）───────────────────────────────────

  private async persistPersonalAutomation(
    sessionId: string,
    preview: CrystallizeAutomationPreviewDto,
    viewerUserId: number,
    user: AuthUser,
    ip: string | null,
  ): Promise<CrystallizeCreatedAssetDto> {
    const ownerUserId = String(viewerUserId);

    const countRows = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS "cnt"
       FROM "personal_automations"
       WHERE "ownerUserId" = $1`,
      [ownerUserId],
    )) as Array<{ cnt: number | string }>;
    const existingCount = Number(countRows?.[0]?.cnt ?? 0);
    if (existingCount >= MAX_AUTOMATIONS_PER_USER) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_LIMIT_EXCEEDED", {
        limit: MAX_AUTOMATIONS_PER_USER,
      });
    }

    if (
      preview.triggerType === "schedule" &&
      !isValidCron5Field(preview.triggerConfig?.cron)
    ) {
      throw new PersonalAutomationsError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }

    const newId = randomUUID();
    const now = new Date();
    const name = preview.name.trim().slice(0, 160);
    if (!name) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }

    // 关键不变量：enabled 强制写 false，避免未经人工确认的定时/动作立即跑飞。
    await this.dataSource.query(
      `INSERT INTO "personal_automations" (
         "id", "name", "description", "ownerUserId",
         "triggerType", "triggerConfig", "actionType", "actionConfig",
         "webhookTokenHash", "webhookTokenPrefix", "enabled",
         "lastRunAt", "runCount", "source_session_id",
         "createdAt", "updatedAt"
       )
       VALUES (
         $1, $2, $3, $4,
         $5, $6::jsonb, $7, $8::jsonb,
         NULL, NULL, false,
         NULL, 0, $9,
         $10, $10
       )`,
      [
        newId,
        name,
        preview.description || null,
        ownerUserId,
        preview.triggerType,
        JSON.stringify(preview.triggerConfig ?? {}),
        preview.actionType,
        JSON.stringify(preview.actionConfig ?? {}),
        sessionId,
        now,
      ],
    );

    await this.safeAudit({
      userId: viewerUserId,
      username: user.username,
      ip: ip ?? undefined,
      action: "agent.session.crystallize_personal_automation",
      resource: "personal_automation",
      resourceId: newId,
      result: "success",
      detail: {
        sessionId,
        triggerType: preview.triggerType,
        actionType: preview.actionType,
        enabled: false,
      },
    });

    return {
      target: "personal_automation",
      id: newId,
      slug: null,
      title: name,
      status: "disabled",
      enabled: false,
      sourceSessionId: sessionId,
    };
  }

  private async safeAudit(payload: {
    userId?: number;
    username?: string;
    ip?: string;
    action: string;
    resource: string;
    resourceId: string;
    result: "success" | "failure";
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `session crystallize audit skipped (bypass): action=${payload.action} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
