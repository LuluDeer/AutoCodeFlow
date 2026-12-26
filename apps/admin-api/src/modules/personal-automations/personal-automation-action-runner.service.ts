import { Injectable, Logger, Optional, type Type } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import type { DataSource } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { EmployeeDeskService } from "../employee/employee-desk.service";
import { EmployeeGrantService } from "../employee/employee-grant.service";
import { TaskService } from "../task/task.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { User, UserRole } from "../users/entities/user.entity";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "./personal-automations.constants";
import { renderPersonalAutomationTemplate } from "./personal-automation-template.util";
import type { PersonalAutomation } from "./entities/personal-automation.entity";

/** 动作执行结果（由 `PersonalAutomationsService.performAction` 消费并落 run 行）。 */
export interface PersonalAutomationActionOutcome {
  status: "ok" | "failed";
  detail: string | null;
  /** `run_employee` 成功时回传的数字员工会话 id，落 `personal_automation_runs."sessionId"`。 */
  sessionId?: string | null;
}

const RUN_DETAIL_MAX = 500;
const NOTIFY_TITLE_MAX = 200;
const DESK_SESSION_TITLE_MAX = 120;

/**
 * Wave 42 Slice AUTO-1：个人自动化动作执行协作者（`run_employee` / `run_task`）。
 *
 * ## 为什么独立成协作者 + ModuleRef 惰性解析
 *
 * - `PersonalAutomationsService` 只负责规则 CRUD、触发门禁（冷却 / 回环防护）与
 *   运行记录落库；真正调用数字员工工位（`EmployeeDeskService.startSession`）与
 *   任务执行面（`TaskService.trigger`）的副作用集中在本协作者内。
 * - `EmployeeModule` / `TaskModule` 依赖面大且可能反向引用自动化解剖面，直接
 *   `imports` 容易造出模块环；这里持有 `ModuleRef`，仅在执行动作时以
 *   `{ strict: false }` 惰性取实例，取不到按 fail-closed 记 failed run。
 *
 * ## 安全闸门（fail-closed）
 *
 * - `run_employee`：先用 `EmployeeGrantService.findActiveForUser(employeeId, ownerUserId)`
 *   复核规则所有者**此刻**仍持有该员工的 active grant（授权被撤销 / 过期即失败，
 *   绝不借旧会话或缓存放行）；再把 `{{event.*}}` 模板渲染并截断 ≤4000 字，交给
 *   工位 `startSession` 走完整发布 / 配额 / 能力交集 / 克隆闸门。
 * - `run_task`：以规则所有者身份调用 `TaskService.trigger`，由后者执行
 *   `findOne`（存在性）与 `assertCanOperate`（viewer / 归属权限）校验。
 */
@Injectable()
export class PersonalAutomationActionRunnerService {
  private readonly logger = new Logger(
    PersonalAutomationActionRunnerService.name,
  );

  constructor(
    private readonly moduleRef: ModuleRef,
    @Optional()
    private readonly dataSource?: DataSource | null,
    @Optional()
    private readonly notifications?: UserNotificationService | null,
  ) {}

  /** 按规则 `actionType` 执行动作；任何失败都收敛为 failed 结果（不向上抛）。 */
  async execute(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
  ): Promise<PersonalAutomationActionOutcome> {
    if (automation.actionType === "run_employee") {
      return this.runEmployee(automation, payload);
    }
    if (automation.actionType === "run_task") {
      return this.runTask(automation);
    }
    return {
      status: "failed",
      detail: `unsupported action type: ${String(automation.actionType)}`,
    };
  }

  /* ─────────────────────────── run_employee ─────────────────────────── */

  private async runEmployee(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
  ): Promise<PersonalAutomationActionOutcome> {
    const config = automation.actionConfig ?? {};
    const employeeId =
      typeof config.employeeId === "string" ? config.employeeId.trim() : "";
    const promptTemplate =
      typeof config.promptTemplate === "string"
        ? config.promptTemplate.trim()
        : "";
    if (!employeeId || !promptTemplate) {
      return {
        status: "failed",
        detail: "run_employee requires employeeId and promptTemplate",
      };
    }

    const ownerUserId = Number(automation.ownerUserId);
    if (!Number.isInteger(ownerUserId) || ownerUserId <= 0) {
      return { status: "failed", detail: "invalid owner user id" };
    }

    const grantService = this.resolveService(EmployeeGrantService);
    if (!grantService) {
      return { status: "failed", detail: "employee grant service unavailable" };
    }
    let grant: Awaited<ReturnType<EmployeeGrantService["findActiveForUser"]>>;
    try {
      grant = await grantService.findActiveForUser(employeeId, ownerUserId);
    } catch (err: unknown) {
      return {
        status: "failed",
        detail: this.truncate(
          `employee grant check failed: ${this.errorText(err)}`,
        ),
      };
    }
    if (!grant) {
      // 授权撤销 / 过期 / 从未授权统一 fail-closed，不启动会话。
      return {
        status: "failed",
        detail: "employee grant missing or expired",
      };
    }

    const renderedPrompt = renderPersonalAutomationTemplate(
      promptTemplate,
      payload,
    ).trim();
    if (!renderedPrompt) {
      return { status: "failed", detail: "rendered prompt is empty" };
    }
    const prompt = renderedPrompt.slice(
      0,
      PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
    );

    const deskService = this.resolveService(EmployeeDeskService);
    if (!deskService) {
      return { status: "failed", detail: "employee desk service unavailable" };
    }
    const owner = await this.resolveOwnerUser(ownerUserId);
    if (!owner) {
      return { status: "failed", detail: "owner user not found or inactive" };
    }

    let started: Awaited<ReturnType<EmployeeDeskService["startSession"]>>;
    try {
      const title = automation.name.trim().slice(0, DESK_SESSION_TITLE_MAX);
      started = await deskService.startSession(
        employeeId,
        { prompt, ...(title ? { title } : {}) },
        owner,
      );
    } catch (err: unknown) {
      return {
        status: "failed",
        detail: this.truncate(
          `employee session failed: ${this.errorText(err)}`,
        ),
      };
    }

    const sessionId =
      started && typeof started.sessionId === "string"
        ? started.sessionId
        : null;
    if (!sessionId) {
      return { status: "failed", detail: "employee session id missing" };
    }

    if (config.notifySummary === true) {
      await this.postSummaryNotification(
        automation,
        ownerUserId,
        employeeId,
        sessionId,
      );
    }

    return {
      status: "ok",
      detail: `employee session started: ${sessionId}`,
      sessionId,
    };
  }

  private async postSummaryNotification(
    automation: PersonalAutomation,
    userId: number,
    employeeId: string,
    sessionId: string,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const title = this.truncate(
        `Digital employee session started: ${automation.name}`,
        NOTIFY_TITLE_MAX,
      );
      await this.notifications.create({
        userId,
        kind: "personal_automation.run_employee",
        payload: {
          automationId: automation.id,
          automationName: automation.name,
          triggerType: automation.triggerType,
          audience: "owner",
          employeeId,
          sessionId,
          title,
        },
        summary: title,
      });
    } catch (err: unknown) {
      // 摘要通知是可选附属副作用：失败只 warn，不改变已成功启动会话的 run 语义。
      this.logger.warn(
        `personal automation ${automation.id} run_employee summary notify failed: ${this.errorText(err)}`,
      );
    }
  }

  /* ─────────────────────────── run_task ─────────────────────────── */

  private async runTask(
    automation: PersonalAutomation,
  ): Promise<PersonalAutomationActionOutcome> {
    const config = automation.actionConfig ?? {};
    const taskId =
      typeof config.taskId === "string" ? config.taskId.trim() : "";
    if (!taskId) {
      return { status: "failed", detail: "run_task requires taskId" };
    }

    const ownerUserId = Number(automation.ownerUserId);
    if (!Number.isInteger(ownerUserId) || ownerUserId <= 0) {
      return { status: "failed", detail: "invalid owner user id" };
    }

    const taskService = this.resolveService(TaskService);
    if (!taskService) {
      return { status: "failed", detail: "task service unavailable" };
    }
    const owner = await this.resolveOwnerUser(ownerUserId);
    if (!owner) {
      return { status: "failed", detail: "owner user not found or inactive" };
    }

    try {
      // 权限（viewer / 归属）与任务存在性由 TaskService.trigger 内部断言。
      const execution = await taskService.trigger(
        taskId,
        {},
        { id: owner.id, role: owner.role },
      );
      const executionId =
        execution && typeof (execution as { id?: unknown }).id === "string"
          ? (execution as { id: string }).id
          : null;
      return {
        status: "ok",
        detail: executionId
          ? `task execution triggered: ${executionId}`
          : "task execution triggered",
        sessionId: null,
      };
    } catch (err: unknown) {
      return {
        status: "failed",
        detail: this.truncate(`task trigger failed: ${this.errorText(err)}`),
      };
    }
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private resolveService<T>(token: Type<T>): T | null {
    try {
      return this.moduleRef?.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * 解析规则所有者（供工位 startSession 的配额 / 克隆 / 审计与任务 trigger
   * 的角色判定复用）。未注入 DataSource（极简单测）时退回最小 AuthUser 形状；
   * 真实装配下用户不存在或被停用一律 fail-closed 返回 null。
   */
  private async resolveOwnerUser(userId: number): Promise<AuthUser | null> {
    if (!this.dataSource) {
      return {
        id: userId,
        username: `user:${userId}`,
        email: "",
        role: UserRole.USER,
        isActive: true,
      };
    }
    try {
      const user = await this.dataSource.getRepository(User).findOne({
        where: { id: userId },
      });
      if (!user || !user.isActive) return null;
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `personal automation owner lookup failed for user ${userId}: ${this.errorText(err)}`,
      );
      return null;
    }
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message || err.name : String(err);
  }

  private truncate(text: string, max = RUN_DETAIL_MAX): string {
    return text.length > max ? text.slice(0, max) : text;
  }
}
