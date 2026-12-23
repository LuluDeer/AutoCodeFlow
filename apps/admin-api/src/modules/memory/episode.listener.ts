import { Injectable, OnModuleInit } from "@nestjs/common";

import {
  DOMAIN_EVENTS,
  type WorkItemTerminalEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { MemoryEpisodeService } from "./episode.service";

/**
 * R40-S3 · 工作项终态 → 情景记忆订阅方。
 *
 * 订阅 `work_item.terminal`（ARCH-21 进程内总线）：收到终态事件后调用
 * `MemoryEpisodeService.recordWorkItemEpisode`。服务内部已经 fail-open（DB 异常
 * 只 warn），总线本身也吞掉 listener 异常，故本层不做二次兜底。
 */
@Injectable()
export class MemoryEpisodeListener implements OnModuleInit {
  constructor(
    private readonly episode: MemoryEpisodeService,
    private readonly bus: DomainEventBus,
  ) {}

  onModuleInit(): void {
    this.bus.on<WorkItemTerminalEventPayload>(
      DOMAIN_EVENTS.WORK_ITEM_TERMINAL,
      (payload) => {
        void this.episode.recordWorkItemEpisode(payload);
      },
    );
  }
}
