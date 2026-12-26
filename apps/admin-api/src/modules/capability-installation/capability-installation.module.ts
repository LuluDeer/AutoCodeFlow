import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AuditModule } from "../audit/audit.module";
import { CapabilityModule } from "../capability/capability.module";
import { CapabilityInstallController } from "./capability-install.controller";
import {
  CapabilityInstallationController,
  CapabilityInstallationRevisionController,
  MyInstallationController,
} from "./capability-installation.controller";
import { CapabilityInstallationService } from "./capability-installation.service";
import { CapabilityVersionHistoryService } from "./capability-version-history.service";
import { Capability } from "../capability/entities/capability.entity";
import { CapabilityInstallation } from "./entities/capability-installation.entity";
import { CapabilityInstallationRevision } from "./entities/capability-installation-revision.entity";
import { INSTALL_SCOPE_PORT } from "./install-scope";
import { createInstallScopePort } from "./install-scope.adapter";

/**
 * R38 / P0-4：安装（订阅）模块；W44-11：扩展版本历史、配置对比与一键回滚。
 *
 * ## 依赖为什么是这四个
 *
 * - `TypeOrmModule.forFeature([CapabilityInstallation, CapabilityInstallationRevision, Capability])`：
 *   本表 repo、修订历史表 repo + 能力表的**批量读**（列表要一次 IN 查询补能力投影，不做 N+1）。
 *   能力表的写面**不在这里**——安装不放宽任何注册表状态。
 * - `CapabilityModule`：只要它导出的 `CapabilityService.findVisibleByKey`（目录可见性
 *   是安装的前置：看不见的能力连"装"都不该知道它存在）与 `findOne`。
 * - `AuditModule`：安装/卸载/回滚落证。service 里是 `@Optional()`，内存单测缺席不崩。
 * - `INSTALL_SCOPE_PORT`：项目成员口径复用 `ProjectAccessService`、员工归属用一条定点
 *   查询（见 install-scope.adapter.ts 头注：不 import employee 实体，避免和并行切片耦合）。
 *   用 DataSource 惰性装配，避免与 ProjectsModule / EmployeeModule 形成 DI 环。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CapabilityInstallation,
      CapabilityInstallationRevision,
      Capability,
    ]),
    CapabilityModule,
    AuditModule,
  ],
  controllers: [
    CapabilityInstallController,
    CapabilityInstallationController,
    CapabilityInstallationRevisionController,
    MyInstallationController,
  ],
  providers: [
    CapabilityInstallationService,
    CapabilityVersionHistoryService,
    {
      provide: INSTALL_SCOPE_PORT,
      inject: [DataSource],
      useFactory: (ds: DataSource) => createInstallScopePort(ds),
    },
  ],
  exports: [CapabilityInstallationService, CapabilityVersionHistoryService],
})
export class CapabilityInstallationModule {}
