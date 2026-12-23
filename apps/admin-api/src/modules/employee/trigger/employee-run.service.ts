import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";

import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import {
  AGENT_QUEUE_NAME,
  type AgentJobData,
} from "../../agent/runtime/agent.processor";
import { AuditService } from "../../audit/audit.service";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { Capability } from "../../capability/entities/capability.entity";
import { EmployeeThreadService } from "../employee-thread.service";
import type { MissedPeriodsMeta } from "./missed-periods.util";

/** 用户目标缺省文案（任务书 §3.5：`params.goal` 缺省「按岗位职责执行本次任务」）。 */
const DEFAULT_GOAL = "按岗位职责执行本次任务";

/**
 * 切片 B：员工无人值守执行（一次 `employee_run`）。
 *
 * 流程（任务书 §3.5）：
 *  1. 加载 employee + version；版本必须 `published`，`deprecated`（或残留 draft）
 *     跳过并记 warn；
 *  2. 校验 `capability_set` 每个 key 在能力表存在——任一不存在即本次执行失败
 *     （fail-closed），不建会话；
 *  3. 建 `kind="employee_run"` 会话：persona 走 context，用户目标走 `context.instruction`；
 *  4. **落 `agent_thread` 锚点**（R287-C：principal_kind='system'、锁定版本、会话级
 *     S = 版本能力集、资源区间 = 员工项目快照），失败则 fail-closed（见下）；
 *  5. 入 `agent-jobs` 队列；
 *  6. 写审计：`actor=employee:<id>`、`principal=system:employee_trigger`、
 *     `capability=employee.run`（AuditService payload 无这几个字段，落 detail）。
 *
 * ## 线程落库失败时的取舍（fail-closed）
 *
 * 顺序刻意是 **建会话 → 建线程 → 入队 → 审计**：绝不让队列里出现一个「没有会话
 * 锚点」的 job（求值侧会退回过渡语义 S=E，等于绕过 thread 的会话级授予）。
 * 线程写入失败时本方法抛错，且**先调用 `sessions.finish(session.id, 'failed')`**
 * 把刚建的会话条件写为 failed（ADR-026 条件写；已终态者不覆盖）——不留 pending
 * 孤儿会话、不入队、不写 `employee.run` 审计。触发器 `EmployeeTriggerService` 的
 * catch 会推进 nextRunAt 并 warn，下一拍重试。
 *
 * 取舍：不做「线程创建失败但仍让会话跑」的 fail-open（那会让每一次求值都退回
 * 无 thread 的过渡分支，锚点形同虚设）；也不做 `@Transactional` 把建会话/建线程
 * 包成一个事务——`sessions.create()` 是另一模块的服务，它内部还写 agent_events，
 * 在外部套事务会跨越模块边界并改变事件写入的原子性口径。选「条件写置 failed +
 * 抛错」，代价是留下一条 failed 会话行（可审计、可排查），不是半成品在途任务。
 *
 * 审计走 @Optional 注入（同 EmployeeVersionService 先例）：单测缺席时降级为仅日志。
 */
@Injectable()
export class EmployeeRunService {
  private readonly logger = new Logger(EmployeeRunService.name);

  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(Capability)
    private readonly capabilityRepo: Repository<Capability>,
    private readonly sessions: AgentSessionService,
    private readonly threads: EmployeeThreadService,
    @InjectQueue(AGENT_QUEUE_NAME)
    private readonly queue: Queue<AgentJobData>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 执行一条触发器。
   *
   * @returns `status=ran` 会话已建并入队；`status=skipped` 员工/版本非 published，
   *   未发起执行，`skipReason` 标明跳过原因。
   */
  async execute(
    trigger: EmployeeTrigger,
    missedMeta?: MissedPeriodsMeta,
  ): Promise<{
    status: "ran" | "skipped";
    sessionId?: string;
    skipReason?: string;
  }> {
    const employee = await this.employeeRepo.findOne({
      where: { id: trigger.employeeId },
    });
    if (!employee)
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: trigger.employeeId,
      });

    const version = await this.versionRepo.findOne({
      where: { id: trigger.employeeVersionId },
    });
    if (!version)
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
        versionId: trigger.employeeVersionId,
      });

    // 员工生命周期兜底（防御层）：archived/draft 员工一律跳过，不建会话、不入队、
    // 不写审计。切片 A 归档路径会置触发器 enabled=false；这里兜住手工改库或未来
    // 新增别的归档路径导致的空转，与现有 deprecated 版本跳过同口径 fail-closed。
    if (employee.status !== "published") {
      this.logger.warn(
        `employee trigger ${trigger.id} skip: employee ${employee.id} ` +
          `status=${employee.status} (not published)`,
      );
      return { status: "skipped", skipReason: "employee_not_published" };
    }

    // 必须 published；deprecated 跳过并记 warn（不发起执行）。
    if (version.status !== "published") {
      this.logger.warn(
        `employee trigger ${trigger.id} skip: version ${version.id} ` +
          `status=${version.status} (not published)`,
      );
      return { status: "skipped", skipReason: "version_not_published" };
    }

    // 能力 key 全部存在（fail-closed）：任一不存在即本次执行失败，不建会话。
    const capabilitySet = version.capabilitySet ?? [];
    if (capabilitySet.length > 0) {
      const existing = await this.capabilityRepo.find({
        where: { key: In(capabilitySet) },
      });
      const known = new Set(existing.map((c) => c.key));
      const missing = capabilitySet.filter((k) => !known.has(k));
      if (missing.length > 0) {
        throw new AppError(ErrorCode.EMPLOYEE_CAPABILITY_NOT_FOUND, {
          keys: missing.join(", "),
        });
      }
    }

    const params = trigger.params ?? {};
    const goal =
      typeof params.goal === "string" && params.goal.trim()
        ? params.goal.trim()
        : DEFAULT_GOAL;

    const session = await this.sessions.create({
      kind: "employee_run",
      triggerSource: "cron:employee_trigger",
      createdBy: "system:employee_trigger",
      title: `${employee.name} · 定时执行`,
      context: {
        employeeId: employee.id,
        versionId: version.id,
        triggerId: trigger.id,
        // persona_prompt 走 context（rebuildMessages 原样拼进首条 system 消息）。
        persona: version.personaPrompt,
        instruction: goal,
        capabilitySet,
        // P1.2 notify.send 的范围依据：员工所属 project 快照进会话上下文
        // （模型不可改）；projectId 为空 = 仅全局渠道。
        projectId: employee.projectId ?? null,
        // G1 补发追溯：本次是长 outage 后的补发、漏了几拍、补的是哪一拍。
        // 快照进 context（模型可见不可改），可从会话记录反查是否为补发。
        missedPeriods: missedMeta?.missedPeriods ?? 0,
        lastFiredAt: missedMeta?.lastFiredAt
          ? missedMeta.lastFiredAt.toISOString()
          : null,
        firedForSlot: missedMeta?.firedForSlot
          ? missedMeta.firedForSlot.toISOString()
          : null,
      },
      // 无人值守会话：scope 保守为空，工具面由 employee_run 白名单（只读集）收窄。
      scope: {},
    });

    // R287-C：会话锚点必须在入队前落定——线程写入失败 ⇒ fail-closed，不把
    // 「没有锚点」的 session 丢给 worker（求值侧会退回 S=E 过渡语义）。
    let threadId: string | null = null;
    try {
      const thread = await this.threads.createForSession({
        employeeId: employee.id,
        employeeVersionId: version.id,
        sessionId: session.id,
        principalKind: "system",
        sessionCapabilities: capabilitySet,
        sessionResourceScope: employee.projectId
          ? `project:${employee.projectId}`
          : "global",
      });
      threadId = thread.id;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      // 条件写置 failed（已终态者不覆盖）；会话清理失败也不能掩盖原始根因。
      try {
        await this.sessions.finish(session.id, "failed", {
          errorMessage: `employee_run 会话锚点创建失败：${message}`,
        });
      } catch (cleanupErr: unknown) {
        this.logger.warn(
          `employee_run ${session.id} failed-session cleanup failed: ` +
            (cleanupErr instanceof Error
              ? cleanupErr.message
              : String(cleanupErr)),
        );
      }
      this.logger.warn(
        `employee trigger ${trigger.id} run aborted: agent_thread anchor ` +
          `creation failed for session ${session.id}: ${message}`,
      );
      throw err;
    }

    await this.queue.add(
      "run",
      { sessionId: session.id, reason: "trigger:cron" },
      { jobId: session.id, attempts: 1 },
    );

    await this.writeAudit({
      resourceId: employee.id,
      detail: {
        actor: `employee:${employee.id}`,
        principal: "system:employee_trigger",
        capability: "employee.run",
        sessionId: session.id,
        threadId,
        versionId: version.id,
        triggerId: trigger.id,
        cronExpression: trigger.cronExpression,
        timezone: trigger.timezone,
      },
    });

    this.logger.log(
      `employee_run session created: ${session.id} (employee=${employee.id})`,
    );
    return { status: "ran", sessionId: session.id };
  }

  private async writeAudit(payload: {
    resourceId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "employee.run",
        resource: "employee",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for employee.run: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
