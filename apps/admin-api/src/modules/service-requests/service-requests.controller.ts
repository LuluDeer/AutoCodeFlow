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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ServiceRequestsService } from "./service-requests.service";
import {
  CreateServiceRequestDto,
  CreateServiceRequestTemplateDto,
  FulfillServiceRequestDto,
  ListServiceRequestsQueryDto,
  ListServiceRequestTemplatesQueryDto,
  ServiceRequestDecisionDto,
  StartServiceRequestDto,
  UpdateServiceRequestTemplateDto,
} from "./dto/service-request.dto";
import {
  ServiceRequestDetailViewDto,
  ServiceRequestListDto,
  ServiceRequestSlaSweepResultDto,
  ServiceRequestTemplateListDto,
  ServiceRequestTemplateViewDto,
  ServiceRequestViewDto,
} from "./dto/service-request-view.dto";

/**
 * W7-8 服务台申请单 —— `/service-requests`。
 *
 * ## 授权形态
 *
 * - 读端点：类级 `JwtAuthGuard`，登录即可；模板读面对非管理员只返回启用
 *   模板（已停用模板与不存在同形 404）；申请读面按「申请人 / 审批人 /
 *   处理人 / ADMIN」过滤（越权与不存在同形 404）。
 * - 模板写端点：`@Roles(ADMIN)`。
 * - 申请提交 / 完成 / 取消：`@WriteGuard("service-requests", { scope:
 *   "authenticated" })` —— 登录即可提交；完成限 ADMIN 或当前处理人（越权
 *   403），取消限申请人本人（非本人与不存在同形 404），归属谓词在 service 内。
 * - 审批 / 驳回 / 开始处理：`@Roles(ADMIN)`。
 *
 * 路由顺序：`templates` 静态段全部定义在 `:id` 之前，避免被参数路由吞掉。
 */
@ApiTags("Service Requests")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("service-requests")
export class ServiceRequestsController {
  constructor(private readonly svc: ServiceRequestsService) {}

  // ── 模板 ────────────────────────────────────────────────────────────────

  @Get("templates")
  @ApiOperation({
    summary: "服务台申请模板列表（登录用户看启用模板；ADMIN 可含停用）",
  })
  @ApiOkResponse({ type: ServiceRequestTemplateListDto })
  listTemplates(
    @CurrentUser() user: AuthUser,
    @Query() query: ListServiceRequestTemplatesQueryDto,
  ): Promise<ServiceRequestTemplateListDto> {
    return this.svc.listTemplates(user, query);
  }

  @Post("templates")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新建申请模板（ADMIN）",
    description:
      "fields 为动态字段数组：key 非空唯一、type 白名单、select 必须有非空 options；结构非法返回 SERVICE_REQUEST_INVALID_TEMPLATE。",
  })
  @ApiCreatedResponse({ type: ServiceRequestTemplateViewDto })
  createTemplate(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateServiceRequestTemplateDto,
  ): Promise<ServiceRequestTemplateViewDto> {
    return this.svc.createTemplate(user, dto);
  }

  @Get("templates/:id")
  @ApiOperation({ summary: "读取申请模板详情（非管理员读已停用模板 404）" })
  @ApiOkResponse({ type: ServiceRequestTemplateViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_TEMPLATE_NOT_FOUND" })
  getTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ServiceRequestTemplateViewDto> {
    return this.svc.getTemplate(user, id);
  }

  @Patch("templates/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新申请模板（ADMIN；传 fields 即整组替换）",
  })
  @ApiOkResponse({ type: ServiceRequestTemplateViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_TEMPLATE_NOT_FOUND" })
  updateTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateServiceRequestTemplateDto,
  ): Promise<ServiceRequestTemplateViewDto> {
    return this.svc.updateTemplate(user, id, dto);
  }

  @Delete("templates/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    summary: "删除申请模板（ADMIN；既有申请保留模板名快照）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_TEMPLATE_NOT_FOUND" })
  async removeTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.svc.removeTemplate(user, id);
  }

  // ── 申请 ────────────────────────────────────────────────────────────────

  @Post("sla/sweep")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "服务台 SLA 到期 / 升级扫描（ADMIN）",
    description:
      "条件写 breachedAt / escalationNotifiedAt 防重复提醒；写 sla_breached 时间线事件与审计，超时及升级通知 fail-open。",
  })
  @ApiOkResponse({ type: ServiceRequestSlaSweepResultDto })
  @ApiForbiddenResponse({ description: "SERVICE_REQUEST_SLA_FORBIDDEN" })
  sweepSla(
    @CurrentUser() user: AuthUser,
  ): Promise<ServiceRequestSlaSweepResultDto> {
    return this.svc.sweepForUser(user);
  }

  @Get()
  @ApiOperation({
    summary: "服务台申请分页列表（默认只看自己；ADMIN 可 scope=all 看全量）",
  })
  @ApiOkResponse({ type: ServiceRequestListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListServiceRequestsQueryDto,
  ): Promise<ServiceRequestListDto> {
    return this.svc.list(user, query);
  }

  @Post()
  @WriteGuard("service-requests", { scope: "authenticated" })
  @ApiOperation({
    summary: "按模板提交服务台申请（登录用户）",
    description:
      "模板必须存在且启用；按模板 fields 校验 formData（必填 / 选项 / 数字 / 日期 / 勾选），失败返回 SERVICE_REQUEST_INVALID_FORM（带 field 与 reason）。",
  })
  @ApiCreatedResponse({ type: ServiceRequestViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateServiceRequestDto,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({
    summary: "服务台申请详情（含时间线；仅申请人 / 审批人 / 处理人 / ADMIN）",
  })
  @ApiOkResponse({ type: ServiceRequestDetailViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_NOT_FOUND" })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ServiceRequestDetailViewDto> {
    return this.svc.get(user, id);
  }

  @Post(":id/approve")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "审批通过（ADMIN；submitted → approved）",
    description:
      "条件写：仅 submitted 可批，否则 409 SERVICE_REQUEST_INVALID_STATE。",
  })
  @ApiOkResponse({ type: ServiceRequestViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_NOT_FOUND" })
  approve(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ServiceRequestDecisionDto,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.approve(user, id, dto);
  }

  @Post(":id/reject")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "驳回申请（ADMIN；submitted → rejected）",
    description:
      "条件写：仅 submitted 可驳，否则 409 SERVICE_REQUEST_INVALID_STATE。",
  })
  @ApiOkResponse({ type: ServiceRequestViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_NOT_FOUND" })
  reject(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ServiceRequestDecisionDto,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.reject(user, id, dto);
  }

  @Post(":id/start")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "开始处理（ADMIN；approved → in_progress）",
    description:
      "可指定 assigneeUserId，缺省为当前管理员；仅 approved 可开始，否则 409。",
  })
  @ApiOkResponse({ type: ServiceRequestViewDto })
  @ApiNotFoundResponse({ description: "SERVICE_REQUEST_NOT_FOUND" })
  start(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: StartServiceRequestDto,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.start(user, id, dto);
  }

  @Post(":id/fulfill")
  @WriteGuard("service-requests", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "完成处理（ADMIN 或当前处理人；in_progress → fulfilled）",
    description: "越权 403 SERVICE_REQUEST_FORBIDDEN；状态不符 409。",
  })
  @ApiOkResponse({ type: ServiceRequestViewDto })
  fulfill(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: FulfillServiceRequestDto,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.fulfill(user, id, dto);
  }

  @Post(":id/cancel")
  @WriteGuard("service-requests", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "取消申请（申请人本人；submitted / approved → cancelled）",
    description: "非本人与不存在同形 404；状态不符 409。",
  })
  @ApiOkResponse({ type: ServiceRequestViewDto })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ServiceRequestViewDto> {
    return this.svc.cancel(user, id);
  }
}
