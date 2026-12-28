import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentToolPermissionService,
  type ToolPermissionPreviewResult,
  type ToolPermissionRuleView,
} from "./agent-tool-permission.service";
import {
  CreateToolPermissionRuleDto,
  EvaluateEffectiveToolPermissionDto,
  EvaluateEffectiveToolPermissionResponseDto,
  EvaluateToolPermissionDto,
  ListToolPermissionRulesQueryDto,
  UpdateToolPermissionRuleDto,
} from "./dto/tool-permission.dto";

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则 HTTP 面。
 *
 * 路由段：`/api/agent/tool-permissions`
 *  - GET    /              → 列表（可按 scopeType / scopeId / enabled 过滤）
 *  - POST   /              → 新建（仅管理员）
 *  - PATCH  /:id           → 更新（仅管理员，字段缺省保留旧值）
 *  - DELETE /:id           → 删除（仅管理员）
 *  - POST   /evaluate           → dry-run 预览（不落库）
 *  - POST   /evaluate-effective → 综合预览（工具权限表 + 员工版本 approvalPolicy + 边界硬约束）
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard，读面放行 ADMIN/USER；写面方法级
 * `@Roles(UserRole.ADMIN)` 覆写为仅管理员。
 */
@ApiTags("工具权限规则")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/tool-permissions")
export class AgentToolPermissionController {
  constructor(private readonly toolPermissions: AgentToolPermissionService) {}

  @Get()
  @ApiOperation({ summary: "列出工具权限规则（可按作用域筛选）" })
  @ApiOkResponse({ description: "工具权限规则列表" })
  list(
    @Query() query: ListToolPermissionRulesQueryDto,
  ): Promise<ToolPermissionRuleView[]> {
    return this.toolPermissions.list(query);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "新建工具权限规则（管理员）" })
  @ApiCreatedResponse({ description: "新建后的工具权限规则" })
  create(
    @Body() dto: CreateToolPermissionRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ToolPermissionRuleView> {
    return this.toolPermissions.create(dto, user);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新工具权限规则（管理员）" })
  @ApiParam({ name: "id", description: "工具权限规则编号" })
  @ApiOkResponse({ description: "更新后的工具权限规则" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateToolPermissionRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ToolPermissionRuleView> {
    return this.toolPermissions.update(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "删除工具权限规则（管理员）" })
  @ApiParam({ name: "id", description: "工具权限规则编号" })
  @ApiOkResponse({ description: "删除结果" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<{ id: string; deleted: true }> {
    return this.toolPermissions.remove(id, user);
  }

  @Post("evaluate")
  @HttpCode(200)
  @ApiOperation({ summary: "预览工具权限裁决（只做内存计算，不落库）" })
  @ApiOkResponse({ description: "预览裁决结果与生效规则" })
  evaluate(
    @Body() dto: EvaluateToolPermissionDto,
  ): ToolPermissionPreviewResult {
    const scope = {
      scopeType: dto.scopeType,
      scopeId: dto.scopeId,
      ...(dto.projectId !== undefined ? { projectId: dto.projectId } : {}),
      ...(dto.employeeId !== undefined ? { employeeId: dto.employeeId } : {}),
      ...(dto.sessionId !== undefined ? { sessionId: dto.sessionId } : {}),
    };
    return this.toolPermissions.preview(
      dto.ruleSet,
      dto.toolName,
      dto.args,
      scope,
      dto.ruleContent,
    );
  }

  @Post("evaluate-effective")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "综合预览工具权限最终裁决（工具权限规则表 + 员工版本 approvalPolicy + 边界硬约束）",
  })
  @ApiOkResponse({
    type: EvaluateEffectiveToolPermissionResponseDto,
    description: "最终有效裁决结果及各策略层命中明细",
  })
  evaluateEffective(
    @Body() dto: EvaluateEffectiveToolPermissionDto,
  ): Promise<EvaluateEffectiveToolPermissionResponseDto> {
    return this.toolPermissions.evaluateEffective(dto);
  }
}
