import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { isProjectRole } from "../../project/entities/project-member.entity";
import { ProjectAccessService } from "../../project/project-access.service";
import { Task } from "../entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../entities/task-execution.entity";
import {
  resolveTaskLogReadActor,
  resolveTaskLogReadMode,
  type TaskLogReadMode,
} from "../task-log-read-scope.util";
import { TaskService } from "../task.service";
import {
  CompareDiffOptionsQueryDto,
  CompareExecutionsQueryDto,
  CompareLastSuccessQueryDto,
  CompareLastSuccessResponseDto,
  ExecutionDiffResponseDto,
} from "./dto/execution-diff.dto";
import {
  DEFAULT_CONTEXT_LINES,
  DEFAULT_MAX_LOG_LINES,
  HARD_MAX_LOG_LINES,
  MAX_CONTEXT_LINES,
  buildExecutionDeltas,
  buildExecutionSummary,
  buildSummaryBullets,
  computeLogDiff,
  diffParams,
  splitRawLogs,
} from "./execution-diff.util";

interface LoadedExecutionLogs {
  lines: string[];
  totalLines: number;
  truncated: boolean;
  logsPurged: boolean | null;
}

const NO_BASELINE_MESSAGE_ZH =
  "该任务在本次执行之前尚无成功执行记录，无法生成对比基线";
const NO_BASELINE_MESSAGE_EN =
  "No prior successful execution found for this task to use as a baseline";

@Injectable()
export class ExecutionDiffService {
  constructor(
    @InjectRepository(TaskExecution)
    private readonly execRepo: Repository<TaskExecution>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @Optional()
    private readonly taskService?: TaskService,
    @Optional()
    private readonly projectAccess?: ProjectAccessService,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  /**
   * 对比任意两次执行（同任务或跨任务）：
   * - 分别校验调用方对 base 与 target 所属任务均具备读权限（防止跨项目越权）；
   * - 返回元信息摘要、关键指标增量、脱敏参数递归差异、归一化日志 Diff 与双语根因线索。
   */
  async compareExecutions(
    query: CompareExecutionsQueryDto,
    user: RequestUser | null | undefined,
  ): Promise<ExecutionDiffResponseDto> {
    const [baseExec, targetExec] =
      query.baseId === query.targetId
        ? await this.loadSingleExecutionPair(query.baseId)
        : await Promise.all([
            this.requireExecution(query.baseId),
            this.requireExecution(query.targetId),
          ]);

    const taskCache = new Map<string, Task | null>();
    await this.assertCanReadExecution(baseExec, user, taskCache);
    if (targetExec.id !== baseExec.id) {
      await this.assertCanReadExecution(targetExec, user, taskCache);
    }

    return this.buildDiffReport(baseExec, targetExec, query);
  }

  /**
   * 一键对比同任务在目标执行之前最近一次 `success` 态执行。
   * - 目标执行不存在或不属于 `:taskId` 时返回 404；
   * - 先校验目标任务读权限，再查询基线，避免未授权用户探测任务历史；
   * - 尚无历史成功基线时返回 `{ hasBaseline: false, target, message }`（HTTP 200），绝不抛 500。
   */
  async compareWithLastSuccess(
    taskId: string,
    executionId: string,
    query: CompareLastSuccessQueryDto,
    user: RequestUser | null | undefined,
  ): Promise<CompareLastSuccessResponseDto> {
    const targetExec = await this.requireExecution(executionId, taskId);
    const taskCache = new Map<string, Task | null>();
    await this.assertCanReadExecution(targetExec, user, taskCache);

    const baselineExec = await this.findLastSuccessBaseline(targetExec);
    if (!baselineExec) {
      return {
        hasBaseline: false,
        target: buildExecutionSummary(targetExec),
        message: NO_BASELINE_MESSAGE_ZH,
        messageEn: NO_BASELINE_MESSAGE_EN,
      };
    }

    const report = await this.buildDiffReport(baselineExec, targetExec, query);
    return {
      hasBaseline: true,
      ...report,
    };
  }

  private async loadSingleExecutionPair(
    executionId: string,
  ): Promise<[TaskExecution, TaskExecution]> {
    const exec = await this.requireExecution(executionId);
    return [exec, exec];
  }

  private async requireExecution(
    executionId: string,
    taskId?: string,
  ): Promise<TaskExecution> {
    const exec = await this.execRepo.findOne({
      where: taskId ? { id: executionId, taskId } : { id: executionId },
    });
    if (!exec) {
      throw new AppError("TASK_EXECUTION_NOT_FOUND", {
        executionId,
      });
    }
    return exec;
  }

  private async findLastSuccessBaseline(
    target: TaskExecution,
  ): Promise<TaskExecution | null> {
    return this.execRepo
      .createQueryBuilder("e")
      .where("e.taskId = :taskId", { taskId: target.taskId })
      .andWhere("e.status = :status", { status: ExecutionStatus.SUCCESS })
      .andWhere("e.synthetic = :synthetic", { synthetic: false })
      .andWhere("e.id != :targetId", { targetId: target.id })
      .andWhere(
        "(e.createdAt < :targetCreatedAt OR (e.createdAt = :targetCreatedAt AND e.id < :targetId))",
        {
          targetCreatedAt: target.createdAt,
          targetId: target.id,
        },
      )
      .orderBy("e.createdAt", "DESC")
      .addOrderBy("e.id", "DESC")
      .take(1)
      .getOne();
  }

  /**
   * 执行对比读权限守卫（fail-closed，防跨项目越权）：
   * - 系统 ADMIN：放行；
   * - 任务属主（`ownerUserId === actor.id`）：放行；
   * - 所属项目成员：默认允许 `viewer`/`editor`/`admin` 读取；当开启严格日志档
   *   `TASK_LOG_READ_SCOPE=owner` 时进一步要求项目 `editor`/`admin`；
   * - 非所属项目成员 / 无主体 / 任务元数据缺失：403 `TASK_LOG_READ_FORBIDDEN`；
   * - 项目角色查询故障（`unavailable`）：503 `PROJECT_ROLE_UNAVAILABLE`（绝不 fail-open）。
   */
  private async assertCanReadExecution(
    exec: Pick<TaskExecution, "id" | "taskId">,
    user: RequestUser | null | undefined,
    taskCache: Map<string, Task | null>,
  ): Promise<void> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", {
        executionId: exec.id,
      });
    }
    if (actor.isAdmin) return;

    const task = await this.loadTaskOwnership(exec.taskId, taskCache);
    if (!task) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", {
        executionId: exec.id,
      });
    }

    const isOwner =
      task.ownerUserId !== null &&
      task.ownerUserId !== undefined &&
      task.ownerUserId === actor.id;
    if (isOwner) return;

    if (!this.projectAccess) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", {
        executionId: exec.id,
      });
    }

    const roleState = await this.projectAccess.resolveRoleState(
      actor.id,
      task.projectId ?? null,
    );
    if (roleState.status === "unavailable") {
      throw new AppError(ErrorCode.PROJECT_ROLE_UNAVAILABLE);
    }
    if (roleState.status !== "role" || !isProjectRole(roleState.role)) {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", {
        executionId: exec.id,
      });
    }

    const readMode = this.resolveReadMode();
    if (readMode === "owner" && roleState.role === "viewer") {
      throw new AppError("TASK_LOG_READ_FORBIDDEN", {
        executionId: exec.id,
      });
    }
  }

  private async loadTaskOwnership(
    taskId: string,
    cache: Map<string, Task | null>,
  ): Promise<Task | null> {
    if (cache.has(taskId)) {
      return cache.get(taskId) ?? null;
    }
    const task = await this.taskRepo.findOne({
      where: { id: taskId },
      select: { id: true, ownerUserId: true, projectId: true },
      withDeleted: true,
    });
    cache.set(taskId, task ?? null);
    return task ?? null;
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

  private async buildDiffReport(
    baseExec: TaskExecution,
    targetExec: TaskExecution,
    options: CompareDiffOptionsQueryDto,
  ): Promise<ExecutionDiffResponseDto> {
    const maxLogLines = Math.min(
      Math.max(50, options.maxLogLines ?? DEFAULT_MAX_LOG_LINES),
      HARD_MAX_LOG_LINES,
    );
    const contextLines = Math.min(
      Math.max(0, options.contextLines ?? DEFAULT_CONTEXT_LINES),
      MAX_CONTEXT_LINES,
    );
    const normalizeLogs = options.normalizeLogs ?? true;

    const [baseLogs, targetLogs] =
      baseExec.id === targetExec.id
        ? await this.loadSingleLogPair(baseExec, maxLogLines)
        : await Promise.all([
            this.loadExecutionLogLines(baseExec, maxLogLines),
            this.loadExecutionLogLines(targetExec, maxLogLines),
          ]);

    const base = buildExecutionSummary(baseExec);
    const target = buildExecutionSummary(targetExec);
    const deltas = buildExecutionDeltas(base, target);
    const paramDiffs = diffParams(baseExec.params, targetExec.params);

    const computedLog = computeLogDiff({
      baseLines: baseLogs.lines,
      targetLines: targetLogs.lines,
      baseTotalLines: baseLogs.totalLines,
      targetTotalLines: targetLogs.totalLines,
      baseTruncated: baseLogs.truncated,
      targetTruncated: targetLogs.truncated,
      baseLogsPurged: baseLogs.logsPurged,
      targetLogsPurged: targetLogs.logsPurged,
      maxLines: maxLogLines,
      contextLines,
      normalize: normalizeLogs,
    });

    const summaryBullets = buildSummaryBullets({
      base,
      target,
      deltas,
      paramDiffs,
      logDiff: computedLog.logDiff,
      addedEntries: computedLog.addedEntries,
      comparedBaseLines: computedLog.comparedBaseLines,
    });

    return {
      base,
      target,
      deltas,
      paramDiffs,
      logDiff: computedLog.logDiff,
      summaryBullets,
    };
  }

  private async loadSingleLogPair(
    exec: TaskExecution,
    maxLogLines: number,
  ): Promise<[LoadedExecutionLogs, LoadedExecutionLogs]> {
    const loaded = await this.loadExecutionLogLines(exec, maxLogLines);
    return [loaded, loaded];
  }

  /**
   * 优先复用 `TaskService.getExecutionLogs`（同时覆盖分区 DB 行与 S3 归档对象）；
   * 若日志行表为空但执行行自身带有 `logs` 回调快照文本，则降级切分 `exec.logs`。
   */
  private async loadExecutionLogLines(
    exec: TaskExecution,
    maxLogLines: number,
  ): Promise<LoadedExecutionLogs> {
    if (this.taskService) {
      const page = await this.taskService.getExecutionLogs(
        exec.id,
        0,
        maxLogLines,
      );
      if (page.lines.length > 0) {
        return {
          lines: page.lines.slice(0, maxLogLines),
          totalLines: Math.max(page.totalLines, page.lines.length),
          truncated: page.hasMore || page.totalLines > maxLogLines,
          logsPurged: page.logsPurged ?? null,
        };
      }
      if (exec.logs) {
        return this.sliceRawLogs(
          exec.logs,
          maxLogLines,
          page.logsPurged ?? null,
        );
      }
      return {
        lines: [],
        totalLines: 0,
        truncated: false,
        logsPurged: page.logsPurged ?? null,
      };
    }

    return this.sliceRawLogs(exec.logs, maxLogLines, null);
  }

  private sliceRawLogs(
    raw: string | null | undefined,
    maxLogLines: number,
    logsPurged: boolean | null,
  ): LoadedExecutionLogs {
    const all = splitRawLogs(raw);
    return {
      lines: all.slice(0, maxLogLines),
      totalLines: all.length,
      truncated: all.length > maxLogLines,
      logsPurged,
    };
  }
}
