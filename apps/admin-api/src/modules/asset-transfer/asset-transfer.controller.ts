import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AssetTransferService } from "./asset-transfer.service";
import {
  AssetTransferPageResponseDto,
  AssetTransferPreviewResponseDto,
  AssetTransferItemDto,
  AssetTransferReportDto,
  CreateTransferDto,
  ListTransfersQueryDto,
  PreviewTransferDto,
} from "./dto/asset-transfer.dto";

/**
 * W4-4：转岗 / 离职资产移交（`/asset-transfers`）。
 *
 * 类级 `JwtAuthGuard`；归属 / 权限校验全部在 service 收口：
 *  - 发起 / 预览：原持有人本人或管理员；
 *  - 确认 / 拒绝：接收人本人或管理员；
 *  - 取消：发起人 / 原持有人 / 管理员。
 * 静态路由（`preview`）声明在 `:id` 之前，避免被参数路由吞掉。
 */
@ApiTags("Asset Transfers")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("asset-transfers")
export class AssetTransferController {
  constructor(private readonly svc: AssetTransferService) {}

  @Post("preview")
  @WriteGuard("asset-transfer", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({ summary: "盘点预览原持有人名下可移交业务资产（不落库）" })
  @ApiOkResponse({ type: AssetTransferPreviewResponseDto })
  preview(
    @Body() dto: PreviewTransferDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{ items: AssetTransferItemDto[] }> {
    return this.svc.preview(user, dto);
  }

  @Post()
  @WriteGuard("asset-transfer", { scope: "ownership" })
  @ApiOperation({ summary: "发起资产移交（待接收人确认，确认前资产归属不变）" })
  @ApiOkResponse({ type: AssetTransferReportDto })
  create(
    @Body() dto: CreateTransferDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AssetTransferReportDto> {
    return this.svc.create(user, dto);
  }

  @Post(":id/confirm")
  @WriteGuard("asset-transfer", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({ summary: "接收人确认接收：事务内按快照逐项过户" })
  @ApiOkResponse({ type: AssetTransferReportDto })
  confirm(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AssetTransferReportDto> {
    return this.svc.confirm(user, id);
  }

  @Post(":id/reject")
  @WriteGuard("asset-transfer", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({ summary: "接收人拒绝接收：报告终态取消，资产零过户" })
  @ApiOkResponse({ type: AssetTransferReportDto })
  reject(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AssetTransferReportDto> {
    return this.svc.reject(user, id);
  }

  @Post(":id/cancel")
  @WriteGuard("asset-transfer", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({ summary: "发起人 / 原持有人 / 管理员取消移交" })
  @ApiOkResponse({ type: AssetTransferReportDto })
  cancel(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AssetTransferReportDto> {
    return this.svc.cancel(user, id);
  }

  @Get()
  @ApiOperation({ summary: "移交记录分页（非管理员仅看与自己相关的报告）" })
  @ApiOkResponse({ type: AssetTransferPageResponseDto })
  list(
    @Query() query: ListTransfersQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<unknown> {
    return this.svc.list(user, query);
  }

  @Get(":id")
  @ApiOperation({ summary: "移交报告详情（越权枚举拦截）" })
  @ApiOkResponse({ type: AssetTransferReportDto })
  getOne(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AssetTransferReportDto> {
    return this.svc.getOne(user, id);
  }
}
