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
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";

import { ChangeLedgerService } from "./change-ledger.service";
import type { ChangeLedgerEntry } from "./entities/change-ledger-entry.entity";
import {
  LedgerEntryDto,
  ListLedgerQueryDto,
  RollbackLedgerDto,
} from "./dto/change-ledger.dto";

/**
 * W4-9：变更账本（`/change-ledger`）。
 *
 * 类级 `JwtAuthGuard`；读面权限在 service 收口：非管理员不可见系统配置类条目；
 * 回滚端点仅管理员（`@Roles(ADMIN)`）。
 * 静态路由 `asset/:assetType/:assetId` 声明在 `:id` 之前，避免被参数路由吞掉。
 */
@ApiTags("Change Ledger")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("change-ledger")
export class ChangeLedgerController {
  constructor(private readonly svc: ChangeLedgerService) {}

  @Get()
  @ApiOperation({
    summary: "变更账本分页列表（按资产类型 / 资产标识 / 动作过滤）",
  })
  @ApiOkResponse({ type: [LedgerEntryDto] })
  list(
    @Query() query: ListLedgerQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<unknown> {
    return this.svc.list(user, query);
  }

  @Get("asset/:assetType/:assetId")
  @ApiOperation({
    summary: "单个资产的变更时间线（按时间升序，含字段级 diff）",
  })
  @ApiOkResponse({ type: [LedgerEntryDto] })
  listTimeline(
    @Param("assetType") assetType: "kb_article" | "system_config",
    @Param("assetId") assetId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ChangeLedgerEntry[]> {
    return this.svc.listTimeline(user, assetType, assetId);
  }

  @Get(":id")
  @ApiOperation({ summary: "变更账本条目详情（非管理员不可见系统配置类条目）" })
  @ApiOkResponse({ type: LedgerEntryDto })
  getOne(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ChangeLedgerEntry> {
    return this.svc.getOne(user, id);
  }

  @Post(":id/rollback")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "回滚一条普通变更（漂移保护、敏感键白名单、并发防二次回滚）",
  })
  @ApiOkResponse({ type: LedgerEntryDto })
  rollback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RollbackLedgerDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ChangeLedgerEntry> {
    return this.svc.rollback(user, id, dto);
  }
}
