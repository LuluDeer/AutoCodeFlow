import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { IncidentPostmortemsService } from "./incident-postmortem.service";
import {
  AddIncidentActionItemDto,
  CreateIncidentPostmortemDto,
  ListIncidentPostmortemsQueryDto,
  UpdateIncidentActionItemDto,
  UpdateIncidentPostmortemDto,
} from "./dto/incident-postmortem.dto";
import {
  IncidentPostmortemListDto,
  IncidentPostmortemTemplateDto,
  IncidentPostmortemViewDto,
} from "./dto/incident-postmortem-view.dto";

/**
 * W16-11 事故复盘模板与行动项 —— `/api/incident-postmortems`。
 *
 * 读面：登录用户可读；非 ADMIN 仅见 `published`（不可见与不存在同形 404）。
 * 写面：roles 含 ADMIN 与 USER，由 service 的 `assertCanWrite` 精确收口为
 * ADMIN 或当前值班人员（403 INCIDENT_POSTMORTEM_FORBIDDEN），与 write-guard
 * 覆盖判据一致（不叠加 @WriteGuard）。
 */
@ApiTags("Incident Postmortems")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("incident-postmortems")
export class IncidentPostmortemsController {
  constructor(private readonly service: IncidentPostmortemsService) {}

  @Get("templates")
  @ApiOperation({
    summary:
      "获取内置事故复盘模板（机制/安全网为何失效/新增护栏/时间线/行动项字段名）",
    description:
      "借 R13 复盘结构口径，返回结构化字段名与章节提示；不依赖数据库。",
  })
  @ApiOkResponse({ type: IncidentPostmortemTemplateDto })
  templates(): IncidentPostmortemTemplateDto {
    return this.service.templates();
  }

  @Get()
  @ApiOperation({
    summary: "分页列出事故复盘（非 ADMIN 仅看 published）",
    description:
      "可选 status / severity 过滤；createdAt 倒序，id 倒序兜同批时间戳。",
  })
  @ApiOkResponse({ type: IncidentPostmortemListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListIncidentPostmortemsQueryDto,
  ): Promise<IncidentPostmortemListDto> {
    return this.service.list(query, user);
  }

  @Get(":id")
  @ApiOperation({
    summary: "事故复盘详情（非 ADMIN 仅看 published）",
    description:
      "返回正文、时间线、根因、新增护栏与行动项；不可见与不存在同形 404。",
  })
  @ApiOkResponse({ type: IncidentPostmortemViewDto })
  @ApiNotFoundResponse({ description: "INCIDENT_POSTMORTEM_NOT_FOUND" })
  detail(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.detail(id, user);
  }

  @Post()
  @ApiOperation({
    summary: "新建事故复盘（ADMIN 或当前值班人员）",
    description:
      "title 必填 ≤200；severity 取 sev1|sev2|sev3；初始状态 draft 或 review，结构化字段可在详情抽屉补齐。",
  })
  @ApiCreatedResponse({ type: IncidentPostmortemViewDto })
  @ApiForbiddenResponse({ description: "INCIDENT_POSTMORTEM_FORBIDDEN" })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateIncidentPostmortemDto,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.create(user, dto);
  }

  @Patch(":id")
  @ApiOperation({
    summary: "更新事故复盘正文（ADMIN 或当前值班人员）",
    description:
      "published 只读（409 INCIDENT_POSTMORTEM_INVALID_STATE）；status 仅允许 draft/review，发布须走 publish 端点。",
  })
  @ApiOkResponse({ type: IncidentPostmortemViewDto })
  @ApiNotFoundResponse({ description: "INCIDENT_POSTMORTEM_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "INCIDENT_POSTMORTEM_FORBIDDEN" })
  @ApiConflictResponse({ description: "INCIDENT_POSTMORTEM_INVALID_STATE" })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateIncidentPostmortemDto,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.update(id, user, dto);
  }

  @Post(":id/publish")
  @HttpCode(200)
  @ApiOperation({
    summary: "发布事故复盘（draft|review → published）",
    description:
      "写入 publishedAt；已发布再次发布返回 409 INCIDENT_POSTMORTEM_INVALID_STATE。",
  })
  @ApiOkResponse({ type: IncidentPostmortemViewDto })
  @ApiNotFoundResponse({ description: "INCIDENT_POSTMORTEM_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "INCIDENT_POSTMORTEM_FORBIDDEN" })
  @ApiConflictResponse({ description: "INCIDENT_POSTMORTEM_INVALID_STATE" })
  publish(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.publish(id, user);
  }

  @Post(":id/action-items")
  @ApiOperation({
    summary: "追加行动项（生成 itemId，不新建任务）",
    description:
      "body 含 title、owner、dueAt、status、可选 linkedTaskId（仅挂既有任务 id）；非法载荷 400 INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM。",
  })
  @ApiCreatedResponse({ type: IncidentPostmortemViewDto })
  @ApiNotFoundResponse({ description: "INCIDENT_POSTMORTEM_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "INCIDENT_POSTMORTEM_FORBIDDEN" })
  @ApiBadRequestResponse({
    description: "INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM",
  })
  addActionItem(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AddIncidentActionItemDto,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.addActionItem(id, user, dto);
  }

  @Patch(":id/action-items/:itemId")
  @ApiOperation({
    summary: "条件更新行动项状态（open|in_progress|done|cancelled）",
    description:
      "按 itemId 定位并更新状态；itemId 不存在或状态非法返回 400 INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM。",
  })
  @ApiOkResponse({ type: IncidentPostmortemViewDto })
  @ApiNotFoundResponse({ description: "INCIDENT_POSTMORTEM_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "INCIDENT_POSTMORTEM_FORBIDDEN" })
  @ApiBadRequestResponse({
    description: "INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM",
  })
  updateActionItem(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("itemId") itemId: string,
    @Body() dto: UpdateIncidentActionItemDto,
  ): Promise<IncidentPostmortemViewDto> {
    return this.service.updateActionItem(id, itemId, user, dto);
  }
}
