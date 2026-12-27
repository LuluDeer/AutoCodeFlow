import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreatePermissionRuleDto,
  DeletePermissionRuleResponseDto,
  ListPermissionRulesQueryDto,
  ListPermissionRulesResponseDto,
  PermissionRuleDto,
  ReorderPermissionRulesDto,
  ReorderPermissionRulesResponseDto,
  TestPermissionRuleDto,
  TestPermissionRuleResponseDto,
  UpdatePermissionRuleDto,
} from "./dto/permission-rule.dto";
import { PermissionRulesService } from "./permission-rules.service";

/**
 * 声明式 Agent 权限规则可视化引擎与只读模拟器控制器（`/api/permission-rules`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点均挂显式方法级 `@Roles(...)`（绝不与 `@WriteGuard` 混用，符合
 *    `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫要求）；
 *  - 静态路由（`POST /permission-rules/reorder`、`POST /permission-rules/test`）
 *    严格声明在参数化 `:id` 路由之前。
 */
@ApiTags("Permission Rules")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("permission-rules")
export class PermissionRulesController {
  constructor(private readonly rules: PermissionRulesService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出声明式 Agent 权限规则及同作用域冲突/遮蔽诊断",
    description:
      "按求值顺序（priority ASC）返回规则列表、总数及高优先级宽规则遮蔽低优先级冲突规则的冲突报告。",
  })
  @ApiOkResponse({ type: ListPermissionRulesResponseDto })
  list(
    @Query() query: ListPermissionRulesQueryDto,
  ): Promise<ListPermissionRulesResponseDto> {
    return this.rules.list(query);
  }

  @Post("reorder")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "批量重排权限规则优先级（仅 ADMIN）",
    description:
      "按 orderedIds 顺序原子写入递增 priority（步长 10，越靠前优先级越高），并写入审计日志。",
  })
  @ApiOkResponse({ type: ReorderPermissionRulesResponseDto })
  @ApiBadRequestResponse({ description: "orderedIds 为空、重复或格式非法" })
  @ApiNotFoundResponse({ description: "存在找不到的规则 ID" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  reorder(
    @Body() dto: ReorderPermissionRulesDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ReorderPermissionRulesResponseDto> {
    return this.rules.reorder(dto, user);
  }

  @Post("test")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "只读模拟工具调用权限裁决与逐条规则命中追踪（仅 ADMIN）",
    description:
      "零副作用只读模拟：先执行系统不可覆盖破坏性命令硬防线，再按优先级逐条评估启用规则，返回 verdict、matchedRule 与完整 trace。",
  })
  @ApiOkResponse({ type: TestPermissionRuleResponseDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  test(
    @Body() dto: TestPermissionRuleDto,
  ): Promise<TestPermissionRuleResponseDto> {
    return this.rules.test(dto);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新建声明式 Agent 权限规则（仅 ADMIN）",
  })
  @ApiCreatedResponse({ type: PermissionRuleDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  create(
    @Body() dto: CreatePermissionRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PermissionRuleDto> {
    return this.rules.create(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "局部更新声明式 Agent 权限规则（仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "权限规则 UUID" })
  @ApiOkResponse({ type: PermissionRuleDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiNotFoundResponse({ description: "规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePermissionRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PermissionRuleDto> {
    return this.rules.update(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除声明式 Agent 权限规则（仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "权限规则 UUID" })
  @ApiOkResponse({ type: DeletePermissionRuleResponseDto })
  @ApiNotFoundResponse({ description: "规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeletePermissionRuleResponseDto> {
    return this.rules.remove(id, user);
  }
}
