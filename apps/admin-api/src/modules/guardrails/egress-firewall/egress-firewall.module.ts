import { Module } from "@nestjs/common";

import { EgressFirewallController } from "./egress-firewall.controller";
import { EgressFirewallService } from "./egress-firewall.service";

/**
 * 出站白名单治理与工具调用 DLP 外泄防火墙独立模块（零数据库迁移）。
 *
 * 装配说明（无循环依赖）：
 *  - 零实体表、零外部业务模块依赖；
 *  - 主控集成时将 `EgressFirewallModule` 加入 `apps/admin-api/src/app.module.ts` 的 `imports`
 *    （或挂载至 `GuardrailsModule`）。
 */
@Module({
  controllers: [EgressFirewallController],
  providers: [EgressFirewallService],
  exports: [EgressFirewallService],
})
export class EgressFirewallModule {}
