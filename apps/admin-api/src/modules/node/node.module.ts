import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { NodePairingRequest } from "./entities/node-pairing-request.entity";
import { Node } from "./entities/node.entity";
import { NodeHeartbeatSweepService } from "./node-heartbeat-sweep.service";
import { NodePairingController } from "./node-pairing.controller";
import { NodePairingService } from "./node-pairing.service";
import { NodeController } from "./node.controller";
import { NodeService } from "./node.service";

/**
 * Phase 1 切片 4a + 个人节点两阶段配对与命令面治理：`node` 设备 / 工位节点模块。
 *
 * **stand-alone 可装配**：只依赖 `TypeOrmModule.forFeature([Node, NodePairingRequest])`，
 * 不 import `AuditModule` / `EmployeeModule` 等业务模块，也不注册全局 provider——因此
 * `Test.createTestingModule({ imports: [TypeOrmModule.forRoot(...), NodeModule] })`
 * 即可拿到完整 service + controller（JwtAuthGuard 由 app 层提供/测试可 override）。
 *
 * 控制器注册顺序：`NodePairingController` 必须在 `NodeController` 之前，保证静态路由
 * `/nodes/pairing-requests` 永不被 `:id` 参数路由遮蔽。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Node, NodePairingRequest])],
  controllers: [NodePairingController, NodeController],
  providers: [NodeService, NodePairingService, NodeHeartbeatSweepService],
  exports: [NodeService, NodePairingService],
})
export class NodeModule {}
