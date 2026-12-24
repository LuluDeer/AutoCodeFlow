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
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ShiftSwapService } from "./shift-swap.service";
import { CreateShiftSwapDto } from "./dto/create-shift-swap.dto";
import { DecideShiftSwapDto } from "./dto/decide-shift-swap.dto";
import { ListShiftSwapsQueryDto } from "./dto/list-shift-swaps-query.dto";
import { ShiftSwapListDto, ShiftSwapViewDto } from "./dto/shift-swap-view.dto";

/**
 * W7-5 换班申请与审批 —— `/shift-swaps`（`/api` 前缀由全局挂载注入）。
 *
 * 类级 `JwtAuthGuard`；归属口径全部在 service 收口：
 *  - 读面：非管理员只能看见自己发起或作为目标人的申请，越权详情一律 404；
 *  - 对方确认 / 拒绝仅目标人本人（403），撤销仅申请人本人（403）；
 *  - 管理员审批 `decide` 由 `@Roles(UserRole.ADMIN)` 门控；
 *  - 状态迁移全部条件 UPDATE，并发重复操作只有一次成功（其余 409）。
 */
@ApiTags("Shift Swaps")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("shift-swaps")
export class ShiftSwapController {
  constructor(private readonly swaps: ShiftSwapService) {}

  @Get()
  @ApiOperation({
    summary: "换班申请分页（按创建时间倒序）",
    description:
      "scope=mine（默认，我发起或参与）/ to_review（待我确认：target 且 pending_peer）/ all（仅管理员）。",
  })
  @ApiOkResponse({ type: ShiftSwapListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListShiftSwapsQueryDto,
  ): Promise<ShiftSwapListDto> {
    return this.swaps.list(user, query);
  }

  @Post()
  @WriteGuard("shift-swaps", { scope: "authenticated" })
  @ApiOperation({
    summary: "发起换班申请（申请人恒为当前用户）",
    description:
      "校验目标人不是自己、窗口 endsAt > startsAt、值班表存在、目标用户存在且启用；初始状态 pending_peer。",
  })
  @ApiCreatedResponse({ type: ShiftSwapViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateShiftSwapDto,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "换班申请详情（申请人 / 目标人 / 管理员可见）" })
  @ApiOkResponse({ type: ShiftSwapViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.get(user, id);
  }

  @Post(":id/accept")
  @WriteGuard("shift-swaps", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "目标人同意换班（pending_peer → pending_admin）",
    description: "仅目标人本人；非 pending_peer 一律 409。",
  })
  @ApiOkResponse({ type: ShiftSwapViewDto })
  accept(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.accept(user, id);
  }

  @Post(":id/reject")
  @WriteGuard("shift-swaps", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "目标人拒绝换班（pending_peer → rejected）",
    description: "仅目标人本人；非 pending_peer 一律 409。",
  })
  @ApiOkResponse({ type: ShiftSwapViewDto })
  reject(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.reject(user, id);
  }

  @Post(":id/cancel")
  @WriteGuard("shift-swaps", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "申请人撤销换班（pending_peer | pending_admin → cancelled）",
    description: "仅申请人本人；已终态一律 409。",
  })
  @ApiOkResponse({ type: ShiftSwapViewDto })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.cancel(user, id);
  }

  @Post(":id/decide")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "管理员审批（approve 落值班覆盖 / reject 驳回）",
    description:
      "仅 ADMIN；要求当前状态 pending_admin。approve 在同一事务内条件更新状态并写入 oncall_overrides，失败整笔回滚（SHIFT_SWAP_OVERRIDE_FAILED）；重复审批 409。",
  })
  @ApiOkResponse({ type: ShiftSwapViewDto })
  decide(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DecideShiftSwapDto,
  ): Promise<ShiftSwapViewDto> {
    return this.swaps.decide(user, id, dto);
  }
}
