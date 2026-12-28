import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ExecutorNetworkPolicyController } from "./executor-network-policy.controller";
import { ExecutorNetworkPolicyService } from "./executor-network-policy.service";
import { ExecutorNetworkPolicy } from "./entities/executor-network-policy.entity";

/**
 * Wave 16 W16-6 执行器出网策略模块。
 *
 * 只注册本切片单表；AuditModule 为 @Global，服务以 `@Optional() AuditService`
 * fail-open 接入。由 lead 集成时在 `app.module.ts` 的 imports 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ExecutorNetworkPolicy])],
  controllers: [ExecutorNetworkPolicyController],
  providers: [ExecutorNetworkPolicyService],
  exports: [ExecutorNetworkPolicyService],
})
export class ExecutorNetworkPolicyModule {}
