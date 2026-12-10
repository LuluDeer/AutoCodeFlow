import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Node } from "./entities/node.entity";
import { NodeHeartbeatSweepService } from "./node-heartbeat-sweep.service";
import { NodeController } from "./node.controller";
import { NodeService } from "./node.service";

/**
 * Phase 1 切片 4a：`node` 设备 / 工位节点模块。
 *
 * **stand-alone 可装配**：只依赖 `TypeOrmModule.forFeature([Node])`，不 import
 * `AuditModule` / `EmployeeModule` 等业务模块，也不注册全局 provider——因此
 * `Test.createTestingModule({ imports: [TypeOrmModule.forRoot(...), NodeModule] })`
 * 即可拿到完整 service + controller（JwtAuthGuard 由 app 层提供/测试可 override）。
 *
 * ⚠️ 本模块**尚未**接进 `app.module.ts`（由 lead 集成时接线）；本轮只保证模块
 * 自身可独立装配与测试。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Node])],
  controllers: [NodeController],
  providers: [NodeService, NodeHeartbeatSweepService],
  exports: [NodeService],
})
export class NodeModule {}
