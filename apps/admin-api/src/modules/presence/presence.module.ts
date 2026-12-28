import { Module } from "@nestjs/common";

import { PresenceController } from "./presence.controller";
import { PresenceService } from "./presence.service";

/**
 * W44-9（r78 G10）：员工 / 会话 / 节点在场与运行状态读面模块。
 *
 * 零迁移、纯只读派生模块：直接复用全局 TypeORM `DataSource`（显式
 * `@InjectDataSource()`）与可选 `ConfigService`，不 import 其他业务模块，
 * 避免模块循环依赖。集成时只需在 `app.module.ts` 的 `imports` 加入 `PresenceModule`。
 */
@Module({
  controllers: [PresenceController],
  providers: [PresenceService],
  exports: [PresenceService],
})
export class PresenceModule {}
