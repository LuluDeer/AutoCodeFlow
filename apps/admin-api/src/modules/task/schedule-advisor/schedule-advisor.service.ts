import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import {
  ExecuteMode,
  TaskStatus,
  TaskTriggerType,
} from "../entities/task.entity";
import { resolveTaskLogReadActor } from "../task-log-read-scope.util";
import {
  ScheduleHeatmapQueryDto,
  ScheduleHeatmapResponseDto,
} from "./dto/schedule-advisor.dto";
import {
  ExecutorCapacityInfo,
  MutexGroupCapacityInfo,
  ScheduleTaskInput,
  buildScheduleHeatmap,
} from "./schedule-advisor.util";

/** 单次热力图分析允许拉取的启用态 Cron 任务硬上限，防止超大规模集群单请求 OOM。 */
const MAX_ANALYZED_TASKS = 5000;

interface RawScheduledTaskRow {
  id: string;
  name: string;
  cronExpression: string | null;
  timezone: string | null;
  executorId: string | null;
  applicationId: string | null;
  priority: string | number | null;
  executeMode: string | null;
  mutexGroupId: string | null;
}

interface RawExecutorRow {
  id: string;
  appName: string | null;
  status: string | null;
  maxConcurrentTasks: number | string | null;
}

interface RawMutexGroupRow {
  id: string;
  name: string;
  maxConcurrentPerDevice: number | string | null;
  scope: string | null;
}

@Injectable()
export class ScheduleAdvisorService {
  private readonly logger = new Logger(ScheduleAdvisorService.name);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * 计算当前用户可见范围内的定时任务并发热力图与智能错峰建议（纯只读参数化 SQL）。
   * - ADMIN：扫描全局所有启用态 Cron 任务；
   * - 普通用户 / API Key：仅扫描本人创建（`ownerUserId`）或具备成员权限项目
   *   （`project_members`，含 NULL→DEFAULT_PROJECT_ID 映射）的启用态 Cron 任务。
   */
  async getHeatmap(
    query: ScheduleHeatmapQueryDto,
    user: RequestUser | null | undefined,
    now: Date = new Date(),
  ): Promise<ScheduleHeatmapResponseDto> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authentication required",
      });
    }

    const windowHours = query.hours ?? 24;
    const executorId = query.executorId?.trim() || undefined;

    const rawTasks = await this.queryActiveCronTasks({
      actorId: actor.id,
      isAdmin: actor.isAdmin,
      executorId,
    });

    if (rawTasks.length === 0) {
      return buildScheduleHeatmap([], { now, windowHours });
    }

    const [executors, mutexGroups] = await Promise.all([
      this.queryExecutorCapacities(executorId),
      this.queryMutexGroupCapacities(),
    ]);

    const taskInputs: ScheduleTaskInput[] = rawTasks.map((row) => ({
      id: row.id,
      name: row.name,
      cronExpression: row.cronExpression,
      timezone: row.timezone,
      executorId: row.executorId ?? null,
      // broadcast 模式明确不参与互斥组（见 mutex-group.entity.ts 调度语义）
      mutexGroupId:
        row.executeMode === ExecuteMode.BROADCAST
          ? null
          : (row.mutexGroupId ?? null),
      priority: row.priority,
    }));

    return buildScheduleHeatmap(taskInputs, {
      now,
      windowHours,
      executors,
      mutexGroups,
    });
  }

  private async queryActiveCronTasks(params: {
    actorId: number;
    isAdmin: boolean;
    executorId?: string;
  }): Promise<RawScheduledTaskRow[]> {
    const sqlParams: unknown[] = [TaskStatus.ACTIVE, TaskTriggerType.CRON];
    const whereClauses: string[] = [
      `t."status" = $1`,
      `t."triggerType" = $2`,
      `t."deletedAt" IS NULL`,
    ];

    if (params.executorId) {
      sqlParams.push(params.executorId);
      whereClauses.push(`t."executorId"::text = $${sqlParams.length}`);
    }

    if (!params.isAdmin) {
      sqlParams.push(params.actorId);
      const userIdIdx = sqlParams.length;
      sqlParams.push(DEFAULT_PROJECT_ID);
      const defaultProjIdx = sqlParams.length;
      whereClauses.push(
        `(t."ownerUserId" = $${userIdIdx} OR EXISTS (` +
          `SELECT 1 FROM "project_members" pm ` +
          `WHERE pm."userId" = $${userIdIdx} ` +
          `AND pm."projectId" = COALESCE(t."projectId", $${defaultProjIdx}::uuid)` +
          `))`,
      );
    }

    sqlParams.push(MAX_ANALYZED_TASKS);
    const limitIdx = sqlParams.length;

    const sql =
      `SELECT ` +
      `t."id", ` +
      `t."name", ` +
      `t."cronExpression", ` +
      `t."timezone", ` +
      `t."executorId", ` +
      `t."applicationId", ` +
      `t."priority", ` +
      `t."executeMode", ` +
      `a."mutexGroupId" ` +
      `FROM "tasks" t ` +
      `LEFT JOIN "applications" a ON a."id"::text = t."applicationId"::text ` +
      `WHERE ${whereClauses.join(" AND ")} ` +
      `ORDER BY t."id" ASC ` +
      `LIMIT $${limitIdx}`;

    const rows: RawScheduledTaskRow[] = await this.dataSource.query(
      sql,
      sqlParams,
    );
    if (rows.length >= MAX_ANALYZED_TASKS) {
      this.logger.warn(
        `Schedule advisor reached task scan cap (${MAX_ANALYZED_TASKS}); heatmap truncated`,
      );
    }
    return rows;
  }

  private async queryExecutorCapacities(
    executorId?: string,
  ): Promise<Map<string, ExecutorCapacityInfo>> {
    const map = new Map<string, ExecutorCapacityInfo>();
    try {
      const sqlParams: unknown[] = [];
      let whereSql = "";
      if (executorId) {
        sqlParams.push(executorId);
        whereSql = ` WHERE e."id"::text = $1`;
      }
      const rows: RawExecutorRow[] = await this.dataSource.query(
        `SELECT e."id", e."appName", e."status", e."maxConcurrentTasks" ` +
          `FROM "executors" e${whereSql}`,
        sqlParams,
      );
      for (const row of rows) {
        const cap =
          row.maxConcurrentTasks !== null &&
          row.maxConcurrentTasks !== undefined
            ? Number(row.maxConcurrentTasks)
            : null;
        map.set(row.id, {
          id: row.id,
          name: row.appName?.trim() || row.id,
          status: row.status ?? "offline",
          maxConcurrentTasks: cap !== null && Number.isFinite(cap) ? cap : null,
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Schedule advisor failed to load executor capacities (degraded to default thresholds): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return map;
  }

  private async queryMutexGroupCapacities(): Promise<
    Map<string, MutexGroupCapacityInfo>
  > {
    const map = new Map<string, MutexGroupCapacityInfo>();
    try {
      const rows: RawMutexGroupRow[] = await this.dataSource.query(
        `SELECT mg."id", mg."name", mg."maxConcurrentPerDevice", mg."scope" ` +
          `FROM "mutex_groups" mg`,
        [],
      );
      for (const row of rows) {
        const rawLimit = Number(row.maxConcurrentPerDevice ?? 1);
        const limit =
          Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.trunc(rawLimit) : 1;
        map.set(row.id, {
          id: row.id,
          name: row.name?.trim() || row.id,
          maxConcurrentPerDevice: limit,
          scope: row.scope === "global" ? "global" : "device",
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Schedule advisor failed to load mutex group capacities (degraded to default limit=1): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return map;
  }
}
