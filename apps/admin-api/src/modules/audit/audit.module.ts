import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditAction } from "../employee/entities/audit-action.entity";
import { AuditActionReadController } from "./audit-action-read.controller";
import { AuditActionReadService } from "./audit-action-read.service";
import { AuditLog } from "./entities/audit-log.entity";
import { AuditService } from "./audit.service";
import { AuditChainService } from "./audit-chain.service";
import { AuditController } from "./audit.controller";
import {
  ComplianceExportController,
  ComplianceExportService,
} from "./compliance-export";
import { ProjectMember } from "../project/entities/project-member.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { Task } from "../task/entities/task.entity";
import { TaskExecution } from "../task/entities/task-execution.entity";

/**
 * 审计模块全局导出 `AuditService`：AppModule 只 import 一次，消费模块（如
 * MemoryModule）无需反向 import AuditModule。这样 standalone memory e2e 只装
 * Memory 实体时不会被迫加载 AuditLog/AuditAction 实体与 audit_logs 表。
 */
@Global()
@Module({
  // R285-D：audit_action 是 R284 在 employee 域建的实体；audit 模块只读它，
  // 不改变 audit_logs 的 append-only 语义与既有端点。
  imports: [
    TypeOrmModule.forFeature([AuditLog, AuditAction]),
    // W11-4：单资源审计读面的归属判定表（同模块内装配，不改共享 app.module）。
    TypeOrmModule.forFeature([
      Task,
      TaskExecution,
      ProjectMember,
      EmployeeGrant,
    ]),
  ],
  controllers: [
    AuditController,
    AuditActionReadController,
    ComplianceExportController,
  ],
  providers: [
    AuditService,
    AuditActionReadService,
    AuditChainService,
    ComplianceExportService,
  ],
  exports: [AuditService, AuditChainService, ComplianceExportService],
})
export class AuditModule {}
