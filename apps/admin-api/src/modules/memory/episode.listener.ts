import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import {
  DOMAIN_EVENTS,
  type WorkItemTerminalEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { AuditService } from "../audit/audit.service";
import { Memory } from "./entities/memory.entity";
import { MemoryEpisodeService } from "./episode.service";
import {
  findMemoryIdBySource,
  isSessionIngestExcluded,
  resolveWorkItemSessionId,
  writeMemoryOrigin,
} from "./provenance/memory-ingest-gate";

/** episode 在 `memory` 表上的来源口径（与 episode.service.ts 的 INSERT 逐字一致）。 */
const EPISODE_SOURCE_TYPE = "work_item";
const EPISODE_KIND = "episode";

/**
 * R40-S3 · 工作项终态 → 情景记忆订阅方。
 *
 * 订阅 `work_item.terminal`（ARCH-21 进程内总线）：收到终态事件后调用
 * `MemoryEpisodeService.recordWorkItemEpisode`。服务内部已经 fail-open（DB 异常
 * 只 warn），总线本身也吞掉 listener 异常，故本层不做二次兜底。
 *
 * ## W39-3（r75 P0-3）：这一层是「第二个 origin 写者」的接线点
 *
 * r75 的结论是血缘只有一个写者（`RememberFactService`）；episode 提炼落库的记忆
 * 在 `memory_origins` 里没有任何来源行，于是「按源遗忘」反查不到它，检索侧也就
 * 过滤不掉。这里补上两件事：
 *
 *  1. **写之前先过闸门**：来源会话（`work_item.executed_by_session_id`）被按源
 *     遗忘时，整条 episode 摄入跳过——0 条 memory 行、0 条 origin 行，只留审计；
 *  2. **写之后补血缘**：episode 落库后按 (source_type='work_item', source_id=工作项)
 *     反查 memoryId，写一条 sourceType='work_item' 的 origin，来源会话同上。
 *
 * 为什么闸门与血缘都在本层、而不是 `episode.service.ts`：`recordWorkItemEpisode`
 * 只认工作项、不认会话（载荷里没有 sessionId），归属会话是用迁移 368 的
 * `work_item.executed_by_session_id` 在订阅侧反查出来的；本层本来就是「事件 → 摄入」
 * 的编排点。整层 fail-open：任何异常只 warn，不回灌工作项状态流转主链。
 */
@Injectable()
export class MemoryEpisodeListener implements OnModuleInit {
  private readonly logger = new Logger(MemoryEpisodeListener.name);

  constructor(
    private readonly episode: MemoryEpisodeService,
    private readonly bus: DomainEventBus,
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    // 审计旁路：standalone 装配没有 AuditModule 时为 null；写失败只 warn。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  onModuleInit(): void {
    this.bus.on<WorkItemTerminalEventPayload>(
      DOMAIN_EVENTS.WORK_ITEM_TERMINAL,
      (payload) => {
        void this.recordWithProvenance(payload);
      },
    );
  }

  /** 终态事件 → 闸门 → episode 记忆 → 来源血缘（全程 fail-open）。 */
  private async recordWithProvenance(
    payload: WorkItemTerminalEventPayload,
  ): Promise<void> {
    try {
      const sessionId = await resolveWorkItemSessionId(
        this.repo.manager,
        payload.workItemId,
      );

      if (
        sessionId &&
        (await isSessionIngestExcluded(
          this.repo.manager,
          sessionId,
          this.logger,
        ))
      ) {
        await this.writeSkipAudit(payload, sessionId);
        this.logger.warn(
          `episode ingest blocked (source session excluded): ` +
            `workItemId=${payload.workItemId} session=${sessionId} (0 写)`,
        );
        return;
      }

      await this.episode.recordWorkItemEpisode(payload);

      if (!sessionId) {
        // 没有归属会话就没法写血缘：memory_origins.sessionId 是 NOT NULL uuid。
        this.logger.warn(
          `episode origin skipped: workItemId=${payload.workItemId} ` +
            "无可归属的 executed_by_session_id",
        );
        return;
      }
      const memoryId = await findMemoryIdBySource(this.repo.manager, {
        sourceType: EPISODE_SOURCE_TYPE,
        sourceId: payload.workItemId,
        kind: EPISODE_KIND,
      });
      if (!memoryId) return; // episode 未落库（非终态 / 幂等跳过 / 单子已清理）。
      await writeMemoryOrigin(
        this.repo.manager,
        {
          memoryId,
          sessionId,
          sourceType: EPISODE_SOURCE_TYPE,
          sourceId: payload.workItemId,
        },
        this.logger,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `episode provenance wiring failed (fail-open): ` +
          `workItemId=${payload.workItemId} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  /**
   * 闸门命中时的审计记录：复用既有 `employee.memory.episode` 动作名（审计动作与
   * 前端标签映射受 scripts/check-interface-maps.mjs 守卫，新动作要同时改
   * apps/admin-web 的映射表，不在本切片所有权内），`skipped: true` 与
   * `reason` 明确写出「这条 episode 没写」。
   */
  private async writeSkipAudit(
    payload: WorkItemTerminalEventPayload,
    sessionId: string,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "employee.memory.episode",
        resource: "employee",
        resourceId: payload.employeeId,
        detail: {
          employeeId: payload.employeeId,
          workItemId: payload.workItemId,
          memoryId: null,
          outcome: payload.state,
          skipped: true,
          reason: "source_session_excluded",
          sourceSessionId: sessionId,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `episode skip audit write failed (fail-open): ` +
          `workItemId=${payload.workItemId} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
