import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { CapabilityInstallationService } from "./capability-installation.service";
import { CapabilityVersionHistoryService } from "./capability-version-history.service";
import {
  CapabilityInstallationRevisionDiffDto,
  CapabilityInstallationRevisionListDto,
  CapabilityInstallationRollbackResultDto,
  DiffCapabilityRevisionsQueryDto,
  RollbackCapabilityInstallationDto,
} from "./dto/capability-version-history.dto";
import { ListInstallationsQueryDto } from "./dto/list-installations-query.dto";
import {
  CapabilityInstallationViewDto,
  PaginatedInstallationListDto,
} from "./dto/installation-view.dto";
import { actorOfRequest } from "./install-scope";

/**
 * R38 / P0-4：安装行的读面与卸载。
 *
 *  GET    /api/installations?scopeType=&scopeId=&page=&pageSize  按作用域列在装行
 *  DELETE /api/installations/:id                                卸载（软删：写 uninstalledAt）
 *
 * 两个端点的作用域权限都在 service 内判定：不属于我的安装、目标不可达、目标不存在
 * **共用同一个 404**（`CAPABILITY_INSTALLATION_NOT_FOUND` / `CAPABILITY_INSTALL_SCOPE_DENIED`），
 * 不把"存在但你没权限"泄露成一次枚举。
 */
@ApiTags("Capability Installation")
@ApiBearerAuth("JWT")
@Controller("installations")
export class CapabilityInstallationController {
  constructor(private readonly svc: CapabilityInstallationService) {}

  @Get()
  @ApiOperation({
    summary: "列出安装行（缺省为我自己的个人安装；ADMIN 不传作用域时可见全部）",
  })
  @ApiOkResponse({
    type: PaginatedInstallationListDto,
    description: "在装行的分页列表（list/items 双键，与既有列表同形）",
  })
  @ApiResponse({ status: 404, description: "安装目标不存在或无权访问" })
  list(
    @Query() query: ListInstallationsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedInstallationListDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.list(query, actor);
  }

  @Delete(":id")
  @WriteGuard("capability-installation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "卸载安装（软删：写卸载时刻，重装可成功）" })
  @ApiParam({ name: "id", description: "安装行 UUID" })
  @ApiOkResponse({
    type: CapabilityInstallationViewDto,
    description: "卸载后的安装行（重复卸载幂等返回，不重复写审计）",
  })
  @ApiResponse({ status: 404, description: "安装记录不存在或无权访问" })
  uninstall(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationViewDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.uninstall(id, actor);
  }
}

/**
 * R38 / P0-4：`GET /api/me/installations`——「我的安装」。
 *
 * 与 `GET /installations` 同一份实现（`listMine` 只是把作用域固定成自己的 user 作用域），
 * 单独一个路由是因为这是市场页签的**默认**读面：前端不该为了"我装了什么"去拼
 * `scopeType=user&scopeId=<我的 id>`——那个 id 一旦拼错就是别人的作用域。
 */
@ApiTags("Capability Installation")
@ApiBearerAuth("JWT")
@Controller("me")
export class MyInstallationController {
  constructor(private readonly svc: CapabilityInstallationService) {}

  @Get("installations")
  @ApiOperation({ summary: "列出我自己的安装（市场页签的「已装」列表）" })
  @ApiOkResponse({
    type: PaginatedInstallationListDto,
    description: "我自己的在装行分页列表（含版本与是否有更新的服务端判定）",
  })
  mine(
    @Query() query: PageQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedInstallationListDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.listMine(actor, query.page, query.pageSize);
  }
}

/**
 * W44-11（r78 K2）：安装版本历史、字段级配置对比与一键回滚端点。
 *
 *  GET  /api/capability-installations/:id/revisions
 *  GET  /api/capability-installations/:id/revisions/diff?from=1&to=2
 *  POST /api/capability-installations/:id/rollback
 *
 * 读端点受全局 JwtAuthGuard 保护并在服务层校验作用域可达性（越权统一 404）；
 * 写端点（rollback）声明 `@WriteGuard("capability-installation", { scope: "authenticated" })`，
 * 与既有安装/卸载端点保持一致（禁止与 `@Roles` 在同一 handler 上共存）。
 */
@ApiTags("Capability Installation")
@ApiBearerAuth("JWT")
@Controller("capability-installations")
export class CapabilityInstallationRevisionController {
  constructor(private readonly history: CapabilityVersionHistoryService) {}

  @Get(":id/revisions")
  @ApiOperation({
    summary:
      "列出指定安装实例的版本修订历史（按 revisionNo 倒序，敏感配置已脱敏）",
  })
  @ApiParam({ name: "id", description: "安装行 UUID" })
  @ApiOkResponse({
    type: CapabilityInstallationRevisionListDto,
    description: "修订历史列表（含当前版本与每条修订的脱敏快照）",
  })
  @ApiResponse({ status: 404, description: "安装记录不存在或无权访问" })
  listRevisions(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationRevisionListDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.history.listRevisions(id, actor);
  }

  @Get(":id/revisions/diff")
  @ApiOperation({
    summary: "对比同一安装实例两个修订的版本与配置字段差异（敏感值脱敏）",
  })
  @ApiParam({ name: "id", description: "安装行 UUID" })
  @ApiQuery({
    name: "from",
    required: true,
    type: Number,
    description: "起始修订号",
  })
  @ApiQuery({
    name: "to",
    required: true,
    type: Number,
    description: "目标修订号",
  })
  @ApiOkResponse({
    type: CapabilityInstallationRevisionDiffDto,
    description:
      "结构化字段级 diff（version 变化 + configSnapshot 新增/修改/删除）",
  })
  @ApiResponse({ status: 400, description: "修订号参数无效" })
  @ApiResponse({
    status: 404,
    description: "安装记录或指定修订不存在 / 无权访问",
  })
  diffRevisions(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: DiffCapabilityRevisionsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationRevisionDiffDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.history.diffRevisions(id, query.from, query.to, actor);
  }

  @Post(":id/rollback")
  @WriteGuard("capability-installation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "将安装实例一键回滚到指定历史修订（恢复版本与配置快照并记录审计）",
  })
  @ApiParam({ name: "id", description: "安装行 UUID" })
  @ApiOkResponse({
    type: CapabilityInstallationRollbackResultDto,
    description: "回滚后的版本状态与新追加的 rollback 修订记录",
  })
  @ApiResponse({
    status: 404,
    description: "安装记录或目标修订不存在 / 无权访问",
  })
  @ApiResponse({ status: 409, description: "安装已卸载或发生并发修改冲突" })
  rollback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RollbackCapabilityInstallationDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationRollbackResultDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.history.rollbackToRevision(
      id,
      dto.targetRevision,
      actor,
      dto.reason,
    );
  }
}
