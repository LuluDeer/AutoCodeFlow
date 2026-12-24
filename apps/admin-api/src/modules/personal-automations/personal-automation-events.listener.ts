import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import {
  DOMAIN_EVENTS,
  type AgentApprovalRequestedEventPayload,
  type ApprovalDecidedEventPayload,
  type ExecutionTerminalEventPayload,
  type KbCommentMentionedEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { PersonalAutomationsService } from "./personal-automations.service";

/**
 * R44-W8：领域事件 → 个人自动化 `dispatchEvent` 订阅方。
 *
 * 四条事件与 `PERSONAL_AUTOMATION_TRIGGER_TYPES` 的对应：
 *  - `execution.failed` / `task.failed` → `task_failed`（携带 taskId / executionId）
 *  - `agent.approval.requested` → `approval_pending`（待人工审批）
 *  - `approval.decided` → `approval_pending`（审批已裁决，也唤醒「审批结束」规则）
 *  - `kb.comment.mentioned` → `mention`（逐被提及用户分发）
 *
 * 纪律：
 *  - `viaRelay === true` 的跨实例补发载荷跳过（副作用恰好一次，见 domain-events.ts）；
 *  - 所有载荷只取标识，不把评论正文/审批理由塞进 automation run payload；
 *  - 总线与 PersonalAutomationsService 双重 fail-open，异常绝不回灌主链。
 */
@Injectable()
export class PersonalAutomationEventsListener implements OnModuleInit {
  private readonly logger = new Logger(PersonalAutomationEventsListener.name);

  constructor(
    private readonly automations: PersonalAutomationsService,
    private readonly bus: DomainEventBus,
    @Optional()
    private readonly dataSource?: DataSource | null,
  ) {}

  onModuleInit(): void {
    this.bus.on<ExecutionTerminalEventPayload>(
      DOMAIN_EVENTS.EXECUTION_FAILED,
      (event) => {
        if (event?.viaRelay) return;
        void this.resolveFailedOwner(event).then((owner) => {
          if (!owner) return;
          this.safeDispatch(owner, "task_failed", {
            source: "execution.failed",
            executionId: event.executionId,
            taskId: event.taskId ?? null,
            taskName: event.taskName ?? null,
            status: event.status,
          });
        });
      },
    );

    this.bus.on<AgentApprovalRequestedEventPayload>(
      DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
      (event) => {
        if (event?.viaRelay) return;
        const owner = event.owner;
        const numeric = owner && /^\d+$/.test(owner) ? owner : null;
        if (!numeric) return;
        this.safeDispatch(numeric, "approval_pending", {
          source: "agent.approval.requested",
          approvalKey: event.approvalKey,
          sessionId: event.sessionId,
          toolName: event.toolName,
        });
      },
    );

    this.bus.on<ApprovalDecidedEventPayload>(
      DOMAIN_EVENTS.APPROVAL_DECIDED,
      (event) => {
        if (event?.viaRelay) return;
        // 审批决定事件只带 decidedBy（审批人 username）；无法可靠映射 owner 时
        // 不向任意用户分发（避免误触发他人规则）。预留 owner 字段供上游补全。
        const owner = (
          event as ApprovalDecidedEventPayload & { owner?: string }
        ).owner;
        if (!owner || !/^\d+$/.test(owner)) return;
        this.safeDispatch(owner, "approval_pending", {
          source: "approval.decided",
          approvalKey: event.approvalKey,
          status: event.status,
          decidedBy: event.decidedBy,
        });
      },
    );

    this.bus.on<KbCommentMentionedEventPayload>(
      DOMAIN_EVENTS.KB_COMMENT_MENTIONED,
      (event) => {
        if (event?.viaRelay) return;
        for (const userId of event.mentionUserIds ?? []) {
          if (!/^\d+$/.test(String(userId))) continue;
          this.safeDispatch(String(userId), "mention", {
            source: "kb.comment.mentioned",
            commentId: event.commentId,
            docId: event.docId,
            authorUserId: event.authorUserId,
          });
        }
      },
    );
  }

  /**
   * 执行终态事件的规则归属：优先 `ownerUserId`（若上游补齐），否则按
   * `taskId` 回查任务表 ownerUserId——不猜、不广播给所有用户。
   */
  private ownerOfExecution(
    event: ExecutionTerminalEventPayload & { ownerUserId?: string },
  ): string {
    if (event.ownerUserId && /^\d+$/.test(String(event.ownerUserId))) {
      return String(event.ownerUserId);
    }
    return "";
  }

  /** 异步分发兜底：dispatchEvent 的 Promise reject 不变成 unhandledRejection。 */
  private safeDispatch(
    ownerUserId: string,
    triggerType: string,
    payload: Record<string, unknown>,
  ): void {
    try {
      void this.automations
        .dispatchEvent(ownerUserId, triggerType, payload)
        .catch((err: unknown) => {
          this.logger.warn(
            `personal automation dispatch failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    } catch (err: unknown) {
      this.logger.warn(
        `personal automation dispatch threw (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 失败终态事件的归属解析：事件载荷刻意不带 owner，按 taskId 回查
   * `tasks.ownerUserId`，查不到则返回空串（不广播给他人）。fail-open。
   */
  private async resolveFailedOwner(
    event: ExecutionTerminalEventPayload & { ownerUserId?: string },
  ): Promise<string> {
    const direct = this.ownerOfExecution(event);
    if (direct) return direct;
    if (!event.taskId || !this.dataSource) return "";
    try {
      const rows = await this.dataSource.query(
        `SELECT "ownerUserId" FROM "tasks" WHERE "id" = $1 LIMIT 1`,
        [event.taskId],
      );
      const owner = rows?.[0]?.ownerUserId;
      return owner != null && /^\d+$/.test(String(owner)) ? String(owner) : "";
    } catch {
      return "";
    }
  }
}
