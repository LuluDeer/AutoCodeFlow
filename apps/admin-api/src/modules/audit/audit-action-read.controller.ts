import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import { AuditActionReadService } from "./audit-action-read.service";
import { AuditActionQueryDto } from "./dto/audit-action-query.dto";
import { PaginatedAuditActionsDto } from "./dto/audit-action-response.dto";

/**
 * R285-D：`GET /audit-actions` —— `audit_action` 求值审计的只读查询面。
 *
 * 守卫形态逐字参照 `AuditController`：类级 `JwtAuthGuard` + 方法级
 * `@Roles(UserRole.ADMIN)`（全局 RolesGuard 读取该元数据）。审计行含员工、主体、
 * 能力与拒绝原因，属运维敏感面，不开放给普通用户。
 *
 * 路由独立成 `audit-actions` 控制器（不是挂在 `audit` 前缀下）：任务契约是
 * `/audit-actions`，且与 `audit_logs` 的 `/audit/*` 端点保持表级边界清晰。
 */
@ApiTags("audit")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("audit-actions")
export class AuditActionReadController {
  constructor(private readonly svc: AuditActionReadService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: PaginatedAuditActionsDto })
  @ApiOperation({
    description:
      "分页查询员工能力求值审计（audit_action）。过滤：employeeId / principalId / capabilityId / decision（allow|ask|deny）/ reasonCode / startTime / endTime（闭区间）。排序恒为 createdAt DESC, id DESC。响应只含 argsHash（sha256 摘要，64 位），不返回参数原值。",
    summary: "分页查询求值审计（仅管理员）",
  })
  findAll(@Query() query: AuditActionQueryDto) {
    return this.svc.findAll({
      page: query.page,
      pageSize: query.pageSize,
      employeeId: query.employeeId,
      principalId: query.principalId,
      capabilityId: query.capabilityId,
      decision: query.decision,
      reasonCode: query.reasonCode,
      startTime: query.startTime,
      endTime: query.endTime,
    });
  }
}
