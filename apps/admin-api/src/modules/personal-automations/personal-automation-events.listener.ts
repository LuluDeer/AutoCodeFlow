import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import {
  DOMAIN_EVENTS,
  type AgentApprovalRequestedEventPayload,
  type ApprovalDecidedEventPayload,
  type DomainEventName,
  type ExecutionTerminalEventPayload,
  type KbCommentMentionedEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import {
  assertAutomationEventCatalog,
  AUTOMATION_EVENT_BINDINGS,
} from "./personal-automation-event-catalog";
import type { PersonalAutomationTriggerType } from "./entities/personal-automation.entity";
import { PersonalAutomationsService } from "./personal-automations.service";

/**
 * R44-W8 / R46-W9-1：领域事件 → 个人自动化 `dispatchEvent` 订阅方。
 *
 * 事件名与 `triggerType` 的映射以 `personal-automation-event-catalog.ts` 为唯一
 * 事实源：`onModuleInit` 先跑 `assertAutomationEventCatalog()` 启动自检（fail-closed），
 * 再按目录中 `triggerType !== null` 的条目逐条 `bus.on`，按事件分发到对应 payload
 * 处理器。目录之外（含 `triggerType: null`）的事件一律不订阅。
 *
 * 纪律：
 *  - `viaRelay === true` 的跨实例补发载荷跳过（副作用恰好一次，见 domain-events.ts）；
 *  - 所有载荷只取标识，不把评论正文/审批理由塞进 automation run payload；
 *  - 总线与 PersonalAutomationsService 双重 fail-open，异常绝不回灌主链。
 */
@Injectable()
export class PersonalAutomationEventsListener implements OnModuleInit {
  private readonly logger = new Logger(PersonalAutomationEventsListener.name);

  /** 已绑定事件的 payload 处理策略（归属解析 + payload 形状与 R44-W8 逐字一致）。 */
  private readonly payloadHandlers: Partial<
    Record<
      DomainEventName,
      (event: unknown, triggerType: PersonalAutomationTriggerType) => void
    >
  > = {
    [DOMAIN_EVENTS.EXECUTION_FAILED]: (raw, triggerType) => {
      const event = raw as ExecutionTerminalEventPayload;
      void this.resolveFailedOwner(event).then((owner) => {
        if (!owner) return;
        this.safeDispatch(owner, triggerType, {
          source: "execution.failed",
          executionId: event.executionId,
          taskId: event.taskId ?? null,
          taskName: event.taskName ?? null,
          status: event.status,
        });
      });
    },
    [DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED]: (raw, triggerType) => {
      const event = raw as AgentApprovalRequestedEventPayload;
      const owner = event.owner;
      const numeric = owner && /^\d+$/.test(owner) ? owner : null;
      if (!numeric) return;
      this.safeDispatch(numeric, triggerType, {
        source: "agent.approval.requested",
        approvalKey: event.approvalKey,
        sessionId: event.sessionId,
        toolName: event.toolName,
      });
    },
    [DOMAIN_EVENTS.APPROVAL_DECIDED]: (raw, triggerType) => {
      const event = raw as ApprovalDecidedEventPayload;
      // 审批决定事件只带 decidedBy（审批人 username）；无法可靠映射 owner 时
      // 不向任意用户分发（避免误触发他人规则）。预留 owner 字段供上游补全。
      const owner = (event as ApprovalDecidedEventPayload & { owner?: string })
        .owner;
      if (!owner || !/^\d+$/.test(owner)) return;
      this.safeDispatch(owner, triggerType, {
        source: "approval.decided",
        approvalKey: event.approvalKey,
        status: event.status,
        decidedBy: event.decidedBy,
      });
    },
    [DOMAIN_EVENTS.KB_COMMENT_MENTIONED]: (raw, triggerType) => {
      const event = raw as KbCommentMentionedEventPayload;
      for (const userId of event.mentionUserIds ?? []) {
        if (!/^\d+$/.test(String(userId))) continue;
        this.safeDispatch(String(userId), triggerType, {
          source: "kb.comment.mentioned",
          commentId: event.commentId,
          docId: event.docId,
          authorUserId: event.authorUserId,
        });
      }
    },
  };

  constructor(
    private readonly automations: PersonalAutomationsService,
    private readonly bus: DomainEventBus,
    @Optional()
    private readonly dataSource?: DataSource | null,
  ) {}

  onModuleInit(): void {
    assertAutomationEventCatalog();
    for (const binding of AUTOMATION_EVENT_BINDINGS) {
      if (binding.triggerType === null) continue;
      const handler = this.payloadHandlers[binding.event];
      if (!handler) {
        throw new Error(
          `automation event catalog: missing listener handler for "${binding.event}"`,
        );
      }
      this.bus.on(binding.event, (event: unknown) => {
        if (isViaRelay(event)) return;
        handler(event, binding.triggerType);
      });
    }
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

/** 跨实例 relay 补发标记：任意事件载荷携带 viaRelay=true 时跳过副作用。 */
function isViaRelay(event: unknown): boolean {
  return (
    event != null &&
    typeof event === "object" &&
    (event as { viaRelay?: boolean }).viaRelay === true
  );
}
