import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { KbRetrievalService } from "../../kb-retrieval/kb-retrieval.service";
import { userSubject } from "../../kb-retrieval/kb-retrieval-subject";
import { ProjectAccessService } from "../../project/project-access.service";
import type { ProjectRole } from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import {
  ExecutionStatus,
  FAILED_EXECUTION_STATUSES,
  TaskExecution,
} from "../entities/task-execution.entity";
import { Task } from "../entities/task.entity";
import {
  resolveTaskLogReadActor,
  resolveTaskLogReadMode,
  type TaskLogReadActor,
  type TaskLogReadMode,
} from "../task-log-read-scope.util";
import type {
  ExecutionTriageKnowledgeItemDto,
  ExecutionTriageRecurrenceDto,
  ExecutionTriageResponseDto,
  LaunchTriageEmployeeDto,
  LaunchTriageEmployeeResponseDto,
} from "./dto/execution-triage.dto";
import {
  buildSuggestedActions,
  buildTriageFingerprint,
  buildTriageLaunchPrompt,
  buildTriageSearchQuery,
  buildTriageSessionTitle,
  computeBaselineDiff,
  escapeSqlLikePattern,
} from "./execution-triage.util";

const LOG_TAIL_FETCH_LIMIT = 80;
const RECENT_EXECUTIONS_SCAN_LIMIT = 50;
const RELATED_KNOWLEDGE_LIMIT = 3;
const ONE_HOUR_MS = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * ONE_HOUR_MS;
const OPEN_STATUSES = new Set<string>([
  ExecutionStatus.PENDING,
  ExecutionStatus.RUNNING,
  ExecutionStatus.WAITING,
]);
const FAILED_STATUS_SET = new Set<string>(FAILED_EXECUTION_STATUSES);

interface EmployeeRow {
  id: string;
  name: string;
  title: string | null;
  status: string;
  currentVersionId: string | null;
  projectId: string | null;
}

interface EmployeeVersionRow {
  id: string;
  personaPrompt: string | null;
  capabilitySet: unknown;
  status: string;
}

interface EmployeeGrantRow {
  id: string;
  capabilitySubset: unknown;
}

interface AuthorizedEmployeeContext {
  employee: EmployeeRow;
  version: EmployeeVersionRow;
  grant: EmployeeGrantRow;
  effectiveCapabilities: string[];
}

interface PostmortemSearchRow {
  id: string;
  title: string;
  summary: string | null;
  rootCauses: unknown;
  linkedMatch: boolean;
}

interface FallbackKbRow {
  docId: string;
  title: string;
  text: string;
}

function isProjectRole(value: unknown): value is ProjectRole {
  return value === "viewer" || value === "editor" || value === "admin";
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function intersectEffectiveCapabilities(
  versionCaps: readonly string[],
  grantSubset: readonly string[],
): string[] {
  if (grantSubset.length === 0) return [...new Set(versionCaps)];
  const allowed = new Set(grantSubset);
  return [...new Set(versionCaps.filter((cap) => allowed.has(cap)))];
}

/**
 * 自动化任务智能异常归因与一键排障联动服务（零迁移）。
 *
 * - 只读归因面：聚合故障指纹（脱敏）、复发态势、最近成功基线差异、fail-open
 *   企业知识库/历史复盘 Top-3 与确定性修复建议；
 * - 排障联动面：强校验任务写归属（落 `task:write` 证据）与目标数字员工有效授权，
 *   构造经 `RuntimeSecretScrubber` 兜底脱敏的排障 Prompt，在注入 `AgentSessionService`
 *   时直建工作台会话，未注入时返回 `{ launchPrompt, workbenchUrl }` 优雅降级。
 */
@Injectable()
export class ExecutionTriageService {
  private readonly logger = new Logger(ExecutionTriageService.name);

  /** 惰性容器引用：在不引入 TaskModule↔AgentModule 循环依赖的前提下解析可选协作服务。 */
  @Optional()
  @Inject(ModuleRef)
  private readonly moduleRef: ModuleRef | null = null;

  constructor(
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskExecution)
    private readonly execRepo: Repository<TaskExecution>,
    @InjectRepository(ExecutionLogLine)
    private readonly logLineRepo: Repository<ExecutionLogLine>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly projectAccess: ProjectAccessService | null = null,
    @Optional()
    private readonly configService: ConfigService | null = null,
    @Optional()
    private readonly kbRetrieval: KbRetrievalService | null = null,
    @Optional()
    private readonly agentSessions: AgentSessionService | null = null,
  ) {}

  /**
   * GET /api/tasks/:taskId/executions/:execId/triage
   * 只读异常归因总览（校验任务读权限）。
   */
  async getTriage(
    taskId: string,
    execId: string,
    user: RequestUser | null | undefined,
  ): Promise<ExecutionTriageResponseDto> {
    const task = await this.requireTask(taskId);
    const actor = await this.assertCanReadTask(task, execId, user);
    const exec = await this.requireTaskExecution(taskId, execId);
    return this.buildTriageReport(task, exec, actor, user);
  }

  /**
   * POST /api/tasks/:taskId/executions/:execId/triage/launch-employee
   * 校验任务写归属与目标数字员工授权后，发起工作台排障会话或降级返回预填 Prompt。
   */
  async launchEmployee(
    taskId: string,
    execId: string,
    dto: LaunchTriageEmployeeDto,
    user: RequestUser | null | undefined,
  ): Promise<LaunchTriageEmployeeResponseDto> {
    const task = await this.requireTask(taskId);
    const actor = await this.assertCanWriteTask(task, user);
    const exec = await this.requireTaskExecution(taskId, execId);
    const authorized = await this.requireAuthorizedEmployee(
      dto.employeeId,
      actor.id,
    );

    const triage = await this.buildTriageReport(task, exec, actor, user);
    const launchPrompt = buildTriageLaunchPrompt({
      taskName: task.name,
      taskId: task.id,
      runtime: task.runtime,
      currentVersion: exec.taskVersion ?? task.currentVersion ?? null,
      executorAddress: exec.executorAddress ?? null,
      triage,
      extraNote: dto.extraNote ?? null,
    });

    const sessions = this.resolveAgentSessions();
    if (!sessions) {
      const params = new URLSearchParams({
        employeeId: authorized.employee.id,
        source: "triage",
        taskId: task.id,
        execId: exec.id,
      });
      return {
        sessionId: null,
        employeeId: authorized.employee.id,
        workbenchUrl: `/workbench?${params.toString()}`,
        launchPrompt,
        degraded: true,
      };
    }

    const title = buildTriageSessionTitle(
      authorized.employee.name,
      task.name,
      triage.fingerprint.failureCategory,
    );
    const created = await sessions.create({
      kind: "employee_chat",
      triggerSource: "triage",
      createdBy: `user:${actor.id}`,
      title,
      context: {
        employeeId: authorized.employee.id,
        versionId: authorized.version.id,
        persona: authorized.version.personaPrompt ?? null,
        instruction: launchPrompt,
        capabilitySet: authorized.effectiveCapabilities,
        grantId: authorized.grant.id,
        projectId: authorized.employee.projectId ?? task.projectId ?? null,
        triage: {
          taskId: task.id,
          taskName: task.name,
          executionId: exec.id,
          failureCategory: triage.fingerprint.failureCategory,
          exitCode: triage.fingerprint.exitCode,
          signatureLine: triage.fingerprint.signatureLine,
          consecutiveFailures: triage.recurrence.consecutiveFailures,
        },
      },
      scope: {},
    });

    if (typeof sessions.appendStep === "function") {
      try {
        await sessions.appendStep(created.id, {
          role: "user",
          content: launchPrompt,
        });
      } catch (err: unknown) {
        this.logger.warn(
          `Failed to append initial triage step to session ${created.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const params = new URLSearchParams({
      session: created.id,
      employeeId: authorized.employee.id,
    });
    return {
      sessionId: created.id,
      employeeId: authorized.employee.id,
      workbenchUrl: `/workbench?${params.toString()}`,
      launchPrompt,
      degraded: false,
    };
  }

  /* ─────────────────────────── 内部聚合 ─────────────────────────── */

  private async buildTriageReport(
    task: Task,
    exec: TaskExecution,
    actor: TaskLogReadActor,
    user: RequestUser | null | undefined,
  ): Promise<ExecutionTriageResponseDto> {
    const [logLines, recurrenceAndBaseline] = await Promise.all([
      this.loadExecutionLogTail(exec),
      this.loadRecurrenceAndBaseline(task.id, exec),
    ]);

    const fingerprint = buildTriageFingerprint({
      exitCode: exec.exitCode,
      status: exec.status,
      failureReason: exec.failureReason,
      errorMessage: exec.errorMessage,
      logLines,
    });

    const baselineDiff = computeBaselineDiff(
      exec,
      recurrenceAndBaseline.lastSuccessExec,
    );

    const relatedKnowledge = await this.searchRelatedKnowledge({
      taskId: task.id,
      taskName: task.name,
      failureCategory: fingerprint.failureCategory,
      signatureLine: fingerprint.signatureLine,
      actor,
      user,
    });

    const suggestedActions = buildSuggestedActions({
      taskId: task.id,
      executionId: exec.id,
      executorId: exec.executorId ?? null,
      fingerprint,
      recurrence: recurrenceAndBaseline.recurrence,
      baselineDiff,
      relatedKnowledge,
    });

    return {
      taskId: task.id,
      executionId: exec.id,
      status: exec.status,
      fingerprint,
      recurrence: recurrenceAndBaseline.recurrence,
      baselineDiff,
      relatedKnowledge,
      suggestedActions,
    };
  }

  /* ─────────────────────────── 权限与实体加载 ─────────────────────────── */

  private async requireTask(taskId: string): Promise<Task> {
    const task = await this.taskRepo.findOne({ where: { id: taskId } });
    if (!task) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, { taskId });
    }
    return task;
  }

  private async requireTaskExecution(
    taskId: string,
    execId: string,
  ): Promise<TaskExecution> {
    const exec = await this.execRepo.findOne({
      where: { id: execId, taskId },
    });
    if (!exec) {
      throw new AppError(ErrorCode.TASK_EXECUTION_NOT_FOUND, {
        executionId: execId,
      });
    }
    return exec;
  }

  private resolveReadMode(): TaskLogReadMode {
    if (!this.configService || typeof this.configService.get !== "function") {
      return "compat";
    }
    try {
      return resolveTaskLogReadMode(
        this.configService.get<unknown>("taskScope.read"),
      );
    } catch {
      return "owner";
    }
  }

  /**
   * 校验任务读权限（与 execution-diff / task-log-read-scope 口径对齐）：
   * - ADMIN / 任务属主直接放行；
   * - 所属项目成员默认放行 viewer/editor/admin；`TASK_LOG_READ_SCOPE=owner` 档要求 editor+；
   * - 项目角色判定不可用时 fail-closed 抛 503；非成员/无主体抛 403。
   */
  private async assertCanReadTask(
    task: Pick<Task, "id" | "ownerUserId" | "projectId">,
    execId: string,
    user: RequestUser | null | undefined,
  ): Promise<TaskLogReadActor> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", { executionId: execId });
    }
    if (actor.isAdmin) return actor;

    const isOwner =
      task.ownerUserId !== null &&
      task.ownerUserId !== undefined &&
      task.ownerUserId === actor.id;
    if (isOwner) return actor;

    if (!this.projectAccess) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", { executionId: execId });
    }

    const roleState = await this.projectAccess.resolveRoleState(
      actor.id,
      task.projectId ?? null,
    );
    if (roleState.status === "unavailable") {
      throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
    }
    if (roleState.status !== "role" || !isProjectRole(roleState.role)) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", { executionId: execId });
    }
    if (this.resolveReadMode() === "owner" && roleState.role === "viewer") {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", { executionId: execId });
    }
    return actor;
  }

  /**
   * 校验任务写归属（满足 `@WriteGuard("task", { scope: "ownership" })` 运行时强制）：
   * - 判定前立即调用 `recordOwnershipAssertion("task", "write")` 落运行时证据；
   * - ADMIN / 任务属主 / 所属项目 editor+ 放行；项目角色不可用 fail-closed 503；
   * - 其余拒绝（无主历史行抛 `TASK_HAS_NO_OWNER`，非属主抛 `TASK_NOT_OWNER`）。
   */
  private async assertCanWriteTask(
    task: Pick<Task, "id" | "ownerUserId" | "projectId">,
    user: RequestUser | null | undefined,
  ): Promise<TaskLogReadActor> {
    recordOwnershipAssertion("task", "write");
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new AppError("TASK_NOT_OWNER");
    }
    if (actor.isAdmin) return actor;

    const isOwner =
      task.ownerUserId !== null &&
      task.ownerUserId !== undefined &&
      task.ownerUserId === actor.id;
    if (isOwner) return actor;

    if (this.projectAccess) {
      const roleState = await this.projectAccess.resolveRoleState(
        actor.id,
        task.projectId ?? null,
      );
      if (roleState.status === "unavailable") {
        throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
      }
      if (
        roleState.status === "role" &&
        (roleState.role === "editor" || roleState.role === "admin")
      ) {
        return actor;
      }
    }

    if (task.ownerUserId === null || task.ownerUserId === undefined) {
      throw new AppError("TASK_HAS_NO_OWNER");
    }
    throw new AppError("TASK_NOT_OWNER");
  }

  /**
   * 校验当前用户对目标数字员工的有效授权（与 EmployeeDeskService / A2A 同口径）：
   * 1. 员工存在且 status=published；
   * 2. current_version 存在且 status=published；
   * 3. 当前用户持有未过期的 active user grant；
   * 4. 有效能力集 E ∩ G 非空。
   */
  private async requireAuthorizedEmployee(
    employeeId: string,
    userId: number,
  ): Promise<AuthorizedEmployeeContext> {
    const employeeRows = (await this.dataSource.query(
      `SELECT id, name, title, status, current_version_id AS "currentVersionId", project_id AS "projectId" ` +
        `FROM "employee" WHERE id = $1 LIMIT 1`,
      [employeeId],
    )) as EmployeeRow[];
    const employee =
      Array.isArray(employeeRows) && employeeRows.length > 0
        ? employeeRows[0]
        : null;
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (employee.status !== "published" || !employee.currentVersionId) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }

    const versionRows = (await this.dataSource.query(
      `SELECT id, persona_prompt AS "personaPrompt", capability_set AS "capabilitySet", status ` +
        `FROM "employee_version" WHERE id = $1 AND employee_id = $2 LIMIT 1`,
      [employee.currentVersionId, employeeId],
    )) as EmployeeVersionRow[];
    const version =
      Array.isArray(versionRows) && versionRows.length > 0
        ? versionRows[0]
        : null;
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }

    const grantRows = (await this.dataSource.query(
      `SELECT id, capability_subset AS "capabilitySubset" ` +
        `FROM "employee_grant" ` +
        `WHERE employee_id = $1 AND user_id = $2 AND principal_kind = 'user' ` +
        `AND status = 'active' AND (expiry_at IS NULL OR expiry_at > NOW()) ` +
        `LIMIT 1`,
      [employeeId, userId],
    )) as EmployeeGrantRow[];
    const grant =
      Array.isArray(grantRows) && grantRows.length > 0 ? grantRows[0] : null;
    if (!grant) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }

    const effectiveCapabilities = intersectEffectiveCapabilities(
      toStringArray(version.capabilitySet),
      toStringArray(grant.capabilitySubset),
    );
    if (effectiveCapabilities.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_NO_EFFECTIVE_CAPABILITY, {
        employeeId,
      });
    }

    return { employee, version, grant, effectiveCapabilities };
  }

  /* ─────────────────────────── 日志与历史统计 ─────────────────────────── */

  private async loadExecutionLogTail(exec: TaskExecution): Promise<string[]> {
    const startAnchor = exec.startTime ?? exec.createdAt ?? new Date();
    const endAnchor =
      exec.endTime ?? exec.startTime ?? exec.createdAt ?? new Date();
    const since = new Date(startAnchor.getTime() - ONE_HOUR_MS);
    const until = new Date(
      Math.max(endAnchor.getTime(), startAnchor.getTime()) +
        TWENTY_FOUR_HOURS_MS,
    );

    try {
      const rows = await this.logLineRepo
        .createQueryBuilder("l")
        .where("l.executionId = :execId", { execId: exec.id })
        .andWhere("l.createdAt >= :since AND l.createdAt <= :until", {
          since,
          until,
        })
        .orderBy("l.lineNumber", "DESC")
        .select(["l.lineNumber", "l.content"])
        .take(LOG_TAIL_FETCH_LIMIT)
        .getMany();
      if (rows.length > 0) {
        return rows.reverse().map((row) => row.content);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to query execution_log_lines for ${exec.id}, falling back to inline logs: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return typeof exec.logs === "string" && exec.logs.length > 0
      ? exec.logs.split(/\r?\n/)
      : [];
  }

  private async loadRecurrenceAndBaseline(
    taskId: string,
    exec: TaskExecution,
  ): Promise<{
    recurrence: ExecutionTriageRecurrenceDto;
    lastSuccessExec: TaskExecution | null;
  }> {
    const anchorAt = exec.createdAt ?? new Date();
    const since24h = new Date(Date.now() - TWENTY_FOUR_HOURS_MS);

    const [recentRows, failuresLast24h, lastSuccessExec] = await Promise.all([
      this.execRepo
        .createQueryBuilder("e")
        .where("e.taskId = :taskId", { taskId })
        .andWhere("e.synthetic = false")
        .andWhere("e.createdAt <= :anchorAt", { anchorAt })
        .orderBy("e.createdAt", "DESC")
        .addOrderBy("e.id", "DESC")
        .select(["e.id", "e.status", "e.createdAt"])
        .take(RECENT_EXECUTIONS_SCAN_LIMIT)
        .getMany(),
      this.execRepo
        .createQueryBuilder("e")
        .where("e.taskId = :taskId", { taskId })
        .andWhere("e.synthetic = false")
        .andWhere("e.status IN (:...failedStatuses)", {
          failedStatuses: [...FAILED_EXECUTION_STATUSES],
        })
        .andWhere("e.createdAt >= :since24h", { since24h })
        .getCount(),
      this.execRepo
        .createQueryBuilder("e")
        .where("e.taskId = :taskId", { taskId })
        .andWhere("e.synthetic = false")
        .andWhere("e.status = :success", { success: ExecutionStatus.SUCCESS })
        .andWhere("e.id <> :execId", { execId: exec.id })
        .andWhere("e.createdAt <= :anchorAt", { anchorAt })
        .orderBy("e.createdAt", "DESC")
        .addOrderBy("e.id", "DESC")
        .select([
          "e.id",
          "e.taskVersion",
          "e.resolvedPackageVersion",
          "e.executorId",
          "e.executorAddress",
          "e.params",
          "e.duration",
          "e.endTime",
          "e.startTime",
          "e.createdAt",
        ])
        .getOne(),
    ]);

    const consecutiveFailures = this.countConsecutiveFailures(exec, recentRows);
    const lastSuccessDate =
      lastSuccessExec?.endTime ??
      lastSuccessExec?.startTime ??
      lastSuccessExec?.createdAt ??
      null;

    return {
      recurrence: {
        consecutiveFailures,
        failuresLast24h,
        lastSuccessAt: lastSuccessDate ? lastSuccessDate.toISOString() : null,
      },
      lastSuccessExec: lastSuccessExec ?? null,
    };
  }

  private countConsecutiveFailures(
    current: Pick<TaskExecution, "id" | "status">,
    recentDesc: ReadonlyArray<Pick<TaskExecution, "id" | "status">>,
  ): number {
    if (!FAILED_STATUS_SET.has(current.status)) {
      return 0;
    }

    const startIdx = recentDesc.findIndex((row) => row.id === current.id);
    const ordered =
      startIdx >= 0
        ? recentDesc.slice(startIdx)
        : [current, ...recentDesc.filter((row) => row.id !== current.id)];

    let count = 0;
    for (const row of ordered) {
      if (OPEN_STATUSES.has(row.status)) continue;
      if (FAILED_STATUS_SET.has(row.status)) {
        count += 1;
      } else {
        break;
      }
    }
    return count;
  }

  /* ─────────────────────────── fail-open 知识检索 ─────────────────────────── */

  private async searchRelatedKnowledge(input: {
    taskId: string;
    taskName: string;
    failureCategory: ExecutionTriageResponseDto["fingerprint"]["failureCategory"];
    signatureLine: string | null;
    actor: TaskLogReadActor;
    user: RequestUser | null | undefined;
  }): Promise<ExecutionTriageKnowledgeItemDto[]> {
    const { query, tokens } = buildTriageSearchQuery({
      taskName: input.taskName,
      failureCategory: input.failureCategory,
      signatureLine: input.signatureLine,
    });
    const scrubber = new RuntimeSecretScrubber();

    const [kbItems, postmortemItems] = await Promise.all([
      this.searchKnowledgeBaseFailOpen(
        query,
        tokens,
        input.actor,
        input.user,
        scrubber,
      ),
      this.searchPostmortemsFailOpen(
        input.taskId,
        tokens,
        input.actor,
        scrubber,
      ),
    ]);

    const linkedPostmortems = postmortemItems.filter((item) => item.linked);
    const keywordPostmortems = postmortemItems.filter((item) => !item.linked);
    const ordered = [
      ...linkedPostmortems.map((x) => x.item),
      ...kbItems,
      ...keywordPostmortems.map((x) => x.item),
    ];

    const seen = new Set<string>();
    const merged: ExecutionTriageKnowledgeItemDto[] = [];
    for (const item of ordered) {
      const key = `${item.source}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= RELATED_KNOWLEDGE_LIMIT) break;
    }
    return merged;
  }

  private async searchKnowledgeBaseFailOpen(
    query: string,
    tokens: readonly string[],
    actor: TaskLogReadActor,
    user: RequestUser | null | undefined,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ExecutionTriageKnowledgeItemDto[]> {
    if (!query.trim()) return [];
    try {
      const kbService = this.resolveKbRetrieval();
      if (kbService) {
        const username =
          user && !isApiKeyUser(user) ? user.username : undefined;
        const subject = userSubject({
          id: actor.id,
          role: actor.isAdmin ? UserRole.ADMIN : UserRole.USER,
          username,
        });
        const outcome = await kbService.query(subject, {
          query,
          limit: RELATED_KNOWLEDGE_LIMIT,
        });
        const deduped = new Map<string, ExecutionTriageKnowledgeItemDto>();
        for (const citation of outcome.citations ?? []) {
          if (deduped.has(citation.docId)) continue;
          deduped.set(citation.docId, {
            source: "kb",
            id: citation.docId,
            title: scrubber.scrub(citation.title, { maxLength: 160 }),
            snippet: scrubber.scrub(citation.snippet, { maxLength: 240 }),
            deepLink: `/knowledge-base?docId=${encodeURIComponent(citation.docId)}`,
          });
          if (deduped.size >= RELATED_KNOWLEDGE_LIMIT) break;
        }
        return Array.from(deduped.values());
      }

      return await this.searchKnowledgeBaseSqlFallback(tokens, actor, scrubber);
    } catch (err: unknown) {
      this.logger.warn(
        `Triage KB retrieval failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async searchKnowledgeBaseSqlFallback(
    tokens: readonly string[],
    actor: TaskLogReadActor,
    scrubber: RuntimeSecretScrubber,
  ): Promise<ExecutionTriageKnowledgeItemDto[]> {
    if (tokens.length === 0) return [];
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    let visibilitySql = "TRUE";
    if (!actor.isAdmin) {
      const projectRows = (await this.dataSource.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [actor.id],
      )) as Array<{ projectId?: string | null }>;
      const projectIds = (Array.isArray(projectRows) ? projectRows : [])
        .map((r) => r.projectId)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      const clauses = [
        `d."visibility" = 'authenticated'`,
        `d."ownerUserId" = ${bind(actor.id)}`,
        `d."aclUserIds" @> CAST(${bind(JSON.stringify([actor.id]))} AS jsonb)`,
      ];
      if (projectIds.length > 0) {
        clauses.push(
          `(d."visibility" = 'project' AND d."projectId" = ANY(CAST(${bind(projectIds)} AS uuid[])))`,
        );
      }
      visibilitySql = `(${clauses.join(" OR ")})`;
    }

    const termClauses = tokens.slice(0, 6).map((token) => {
      const p = bind(`%${escapeSqlLikePattern(token)}%`);
      return `(c."text" ILIKE ${p} ESCAPE '\\' OR d."title" ILIKE ${p} ESCAPE '\\')`;
    });

    const sql =
      `SELECT DISTINCT ON (c."docId") c."docId" AS "docId", d."title" AS "title", c."text" AS "text" ` +
      `FROM "kb_doc_chunks" c ` +
      `INNER JOIN "kb_docs" d ON d."id" = c."docId" ` +
      `WHERE d."archivedAt" IS NULL AND ${visibilitySql} AND (${termClauses.join(" OR ")}) ` +
      `ORDER BY c."docId" ASC, c."ordinal" ASC ` +
      `LIMIT ${RELATED_KNOWLEDGE_LIMIT}`;

    const rows = (await this.dataSource.query(sql, params)) as FallbackKbRow[];
    return (Array.isArray(rows) ? rows : [])
      .slice(0, RELATED_KNOWLEDGE_LIMIT)
      .map((row) => ({
        source: "kb" as const,
        id: row.docId,
        title: scrubber.scrub(String(row.title ?? ""), { maxLength: 160 }),
        snippet: scrubber.scrub(String(row.text ?? ""), { maxLength: 240 }),
        deepLink: `/knowledge-base?docId=${encodeURIComponent(row.docId)}`,
      }));
  }

  private async searchPostmortemsFailOpen(
    taskId: string,
    tokens: readonly string[],
    actor: TaskLogReadActor,
    scrubber: RuntimeSecretScrubber,
  ): Promise<
    Array<{ linked: boolean; item: ExecutionTriageKnowledgeItemDto }>
  > {
    try {
      const params: unknown[] = [];
      const bind = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      const taskJsonParam = bind(JSON.stringify([taskId]));
      const matchClauses = [
        `"linkedTaskIds" @> CAST(${taskJsonParam} AS jsonb)`,
      ];

      for (const token of tokens.slice(0, 6)) {
        const p = bind(`%${escapeSqlLikePattern(token)}%`);
        matchClauses.push(
          `"title" ILIKE ${p} ESCAPE '\\' OR COALESCE("summary", '') ILIKE ${p} ESCAPE '\\' OR CAST("rootCauses" AS text) ILIKE ${p} ESCAPE '\\'`,
        );
      }

      const whereParts: string[] = [`(${matchClauses.join(" OR ")})`];
      if (!actor.isAdmin) {
        whereParts.push(`"status" = 'published'`);
      }

      const sql =
        `SELECT "id", "title", "summary", "rootCauses", ` +
        `("linkedTaskIds" @> CAST(${taskJsonParam} AS jsonb)) AS "linkedMatch" ` +
        `FROM "incident_postmortems" ` +
        `WHERE ${whereParts.join(" AND ")} ` +
        `ORDER BY CASE WHEN "linkedTaskIds" @> CAST(${taskJsonParam} AS jsonb) THEN 0 ELSE 1 END ASC, "createdAt" DESC ` +
        `LIMIT ${RELATED_KNOWLEDGE_LIMIT}`;

      const rows = (await this.dataSource.query(
        sql,
        params,
      )) as PostmortemSearchRow[];
      return (Array.isArray(rows) ? rows : []).map((row) => ({
        linked: Boolean(row.linkedMatch),
        item: {
          source: "postmortem" as const,
          id: row.id,
          title: scrubber.scrub(String(row.title ?? ""), { maxLength: 160 }),
          snippet: scrubber.scrub(
            this.extractPostmortemSnippet(
              row.summary,
              row.rootCauses,
              row.title,
            ),
            { maxLength: 240 },
          ),
          deepLink: `/incident-postmortems?id=${encodeURIComponent(row.id)}`,
        },
      }));
    } catch (err: unknown) {
      this.logger.warn(
        `Triage postmortem lookup failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private extractPostmortemSnippet(
    summary: string | null,
    rootCauses: unknown,
    fallbackTitle: string,
  ): string {
    if (typeof summary === "string" && summary.trim().length > 0) {
      return summary.trim();
    }
    if (Array.isArray(rootCauses)) {
      for (const entry of rootCauses) {
        if (entry && typeof entry === "object") {
          const rec = entry as Record<string, unknown>;
          const candidate =
            typeof rec.description === "string"
              ? rec.description
              : typeof rec.summary === "string"
                ? rec.summary
                : typeof rec.factor === "string"
                  ? rec.factor
                  : typeof rec.title === "string"
                    ? rec.title
                    : null;
          if (candidate && candidate.trim().length > 0) {
            return candidate.trim();
          }
        }
      }
    }
    return fallbackTitle;
  }

  /* ─────────────────────────── 可选服务解析 ─────────────────────────── */

  private resolveKbRetrieval(): KbRetrievalService | null {
    if (this.kbRetrieval) return this.kbRetrieval;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(KbRetrievalService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private resolveAgentSessions(): AgentSessionService | null {
    if (this.agentSessions) return this.agentSessions;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(AgentSessionService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }
}
