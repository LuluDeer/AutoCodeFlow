import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditAction } from "../employee/entities/audit-action.entity";
import { AuditActionReadController } from "./audit-action-read.controller";
import { AuditActionReadService } from "./audit-action-read.service";
import { AuditLog } from "./entities/audit-log.entity";
import { AuditService } from "./audit.service";
import { AuditController } from "./audit.controller";

@Module({
  // R285-D：audit_action 是 R284 在 employee 域建的实体；audit 模块只读它，
  // 不改变 audit_logs 的 append-only 语义与既有端点。
  imports: [TypeOrmModule.forFeature([AuditLog, AuditAction])],
  controllers: [AuditController, AuditActionReadController],
  providers: [AuditService, AuditActionReadService],
  exports: [AuditService],
})
export class AuditModule {}
