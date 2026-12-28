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
  ApiConflictResponse,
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
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateImWarRoomBindingDto,
  DeleteImWarRoomBindingResponseDto,
  ImWarRoomBindingListResponseDto,
  ImWarRoomBindingViewDto,
  ImWarRoomCardActionListResponseDto,
  ListImWarRoomBindingsQueryDto,
  ListImWarRoomCardActionsQueryDto,
  PreviewImWarRoomCardDto,
  PreviewImWarRoomCardResponseDto,
  SimulateImWarRoomBufferDto,
  SimulateImWarRoomBufferResponseDto,
  UpdateImWarRoomBindingDto,
  VerifyImWarRoomCardDecisionDto,
  VerifyImWarRoomCardDecisionResponseDto,
} from "./dto/im-warroom.dto";
import { ImWarRoomService } from "./im-warroom.service";

/**
 * IM War-Room 通道防抖缓冲、线程关联与交互式审批卡片控制器（`/api/im-warroom`）。
 *
 * 鉴权与路由纪律：
 *  - 类级 `@UseGuards(JwtAuthGuard)` + 逐方法 `@Roles(...)`，绝不叠加 `@WriteGuard(...)`；
 *  - 全部静态路由严格声明在所有 `:id` / `:nonce` 参数路由之前；
 *  - `POST /im-warroom/bindings/:id/simulate-buffer` 与 `POST /im-warroom/cards/preview`
 *    均为严格零写入干跑接口（HTTP 200）；
 *  - 非管理员访问绑定列表与缓冲区模拟器时强制按创建人/项目成员范围隔离。
 */
@ApiTags("IM War-Room")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("im-warroom")
export class ImWarRoomController {
  constructor(private readonly imWarRoomService: ImWarRoomService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id / :nonce routes) ────

  @Get("bindings")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出 IM War-Room 通道缓冲绑定（非管理员按创建人/项目成员隔离）",
  })
  @ApiOkResponse({ type: ImWarRoomBindingListResponseDto })
  listBindings(
    @CurrentUser() user: RequestUser,
    @Query() query: ListImWarRoomBindingsQueryDto,
  ): Promise<ImWarRoomBindingListResponseDto> {
    return this.imWarRoomService.listBindings(user, query);
  }

  @Post("bindings")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建 IM War-Room 通道缓冲绑定（仅 ADMIN，缺省安全关闭并写审计）",
  })
  @ApiCreatedResponse({ type: ImWarRoomBindingViewDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiConflictResponse({ description: "相同 (platform, channelId) 绑定已存在" })
  @ApiForbiddenResponse({ description: "仅管理员可创建通道绑定" })
  createBinding(
    @Body() dto: CreateImWarRoomBindingDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ImWarRoomBindingViewDto> {
    return this.imWarRoomService.createBinding(dto, user);
  }

  @Post("cards/preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "零写入生成多平台交互式审批卡片 JSON、HMAC-SHA256 签名与确定性 payloadSha256",
  })
  @ApiOkResponse({ type: PreviewImWarRoomCardResponseDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  previewCard(
    @Body() dto: PreviewImWarRoomCardDto,
    @CurrentUser() user: RequestUser,
  ): Promise<PreviewImWarRoomCardResponseDto> {
    return this.imWarRoomService.previewCard(dto, user);
  }

  @Get("card-actions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "查看近期交互式审批卡片动作审计与防重放账本（仅 ADMIN）",
  })
  @ApiOkResponse({ type: ImWarRoomCardActionListResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可查看全局卡片动作账本" })
  listCardActions(
    @Query() query: ListImWarRoomCardActionsQueryDto,
  ): Promise<ImWarRoomCardActionListResponseDto> {
    return this.imWarRoomService.listCardActions(query);
  }

  // ─── Parameterized :id / :nonce Routes ────────────────────────────────────

  @Patch("bindings/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "更新或启停 IM War-Room 通道缓冲绑定（仅 ADMIN，写审计）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "通道绑定 UUID" })
  @ApiOkResponse({ type: ImWarRoomBindingViewDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiNotFoundResponse({ description: "通道绑定不存在" })
  @ApiConflictResponse({ description: "目标 (platform, channelId) 已存在" })
  @ApiForbiddenResponse({ description: "仅管理员可更新通道绑定" })
  updateBinding(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateImWarRoomBindingDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ImWarRoomBindingViewDto> {
    return this.imWarRoomService.updateBinding(id, dto, user);
  }

  @Delete("bindings/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除 IM War-Room 通道缓冲绑定（保留审批卡片历史账本，写审计）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "通道绑定 UUID" })
  @ApiOkResponse({ type: DeleteImWarRoomBindingResponseDto })
  @ApiNotFoundResponse({ description: "通道绑定不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可删除通道绑定" })
  deleteBinding(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<DeleteImWarRoomBindingResponseDto> {
    return this.imWarRoomService.deleteBinding(id, user);
  }

  @Post("bindings/:id/simulate-buffer")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "零写入模拟突发消息防抖汇聚、线程关联、密钥脱敏与 <untrusted-source> 围栏预览",
  })
  @ApiParam({ name: "id", format: "uuid", description: "通道绑定 UUID" })
  @ApiOkResponse({ type: SimulateImWarRoomBufferResponseDto })
  @ApiBadRequestResponse({ description: "模拟消息参数非法" })
  @ApiNotFoundResponse({ description: "通道绑定不存在或无权访问" })
  simulateBuffer(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SimulateImWarRoomBufferDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SimulateImWarRoomBufferResponseDto> {
    return this.imWarRoomService.simulateBuffer(id, dto, user);
  }

  @Post("card-actions/:nonce/verify-decision")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "常数时间 HMAC-SHA256 验签 + TTL 过期 + 单次防重放校验交互式审批卡片裁决（写审计）",
  })
  @ApiParam({ name: "nonce", description: "卡片动作单次防重放 nonce" })
  @ApiOkResponse({ type: VerifyImWarRoomCardDecisionResponseDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  verifyCardDecision(
    @Param("nonce") nonce: string,
    @Body() dto: VerifyImWarRoomCardDecisionDto,
    @CurrentUser() user: RequestUser,
  ): Promise<VerifyImWarRoomCardDecisionResponseDto> {
    return this.imWarRoomService.verifyCardDecision(nonce, dto, user);
  }
}
