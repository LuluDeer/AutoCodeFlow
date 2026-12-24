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
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ShiftHandoffService } from "./shift-handoff.service";
import {
  CreateShiftHandoffDto,
  CurrentShiftHandoffsQueryDto,
  ListShiftHandoffsQueryDto,
  ShiftHandoffContextDto,
  ShiftHandoffCurrentDto,
  ShiftHandoffListDto,
  ShiftHandoffViewDto,
  UpdateShiftHandoffDto,
} from "./dto/shift-handoff.dto";

/**
 * W6-2 班次交接 —— `/shift-handoffs`（`/api` 前缀由全局挂载注入）。
 *
 * 类级 `JwtAuthGuard`；归属口径全部在 service 收口：
 *  - 读面：非管理员只能看见自己交班或接班的交接单，越权读 / 改 / 发布一律 404；
 *  - ack：只有接班人本人或管理员可做，非接班人 403（前端需要能区分「不是我的单」）；
 *  - 状态迁移全部条件 UPDATE，并发重复 ack 只有一次成功。
 *
 * 静态路由 `current` 声明在 `:id` 之前，避免被参数路由吞掉。
 */
@ApiTags("Shift Handoffs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("shift-handoffs")
export class ShiftHandoffController {
  constructor(private readonly handoffs: ShiftHandoffService) {}

  @Get()
  @ApiOperation({
    summary: "交接单分页（非管理员仅看与我相关：我交班 / 我接班）",
  })
  @ApiOkResponse({ type: ShiftHandoffListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListShiftHandoffsQueryDto,
  ): Promise<ShiftHandoffListDto> {
    return this.handoffs.list(user, query);
  }

  @Post()
  @WriteGuard("shift-handoff", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "创建交接单（缺省 draft，自动采集未结任务 / 待审批 / 活跃会话 / 值班人快照）",
    description:
      "交班人恒为当前 JWT 用户；快照只读采集，单个分区失败记入 context.degraded 并降级为 0，不阻断建单。",
  })
  @ApiCreatedResponse({ type: ShiftHandoffViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateShiftHandoffDto,
  ): Promise<ShiftHandoffViewDto> {
    return this.handoffs.create(user, dto);
  }

  @Get("current")
  @ApiOperation({
    summary: "当前待接收交接单（published；非管理员仅看接班人是自己的）",
  })
  @ApiOkResponse({ type: ShiftHandoffCurrentDto })
  getCurrent(
    @CurrentUser() user: AuthUser,
    @Query() query: CurrentShiftHandoffsQueryDto,
  ): Promise<ShiftHandoffCurrentDto> {
    return this.handoffs.getCurrent(user, query);
  }

  @Get("preview")
  @ApiOperation({
    summary: "预览本次交接的自动快照（不落库）",
    description:
      "与建单时采集口径一致：未结任务 / 待审批 / 活跃会话 / 当前值班人；失败分区降级为 0 并记入 degraded。",
  })
  @ApiOkResponse({ type: ShiftHandoffContextDto })
  preview(@CurrentUser() user: AuthUser): Promise<ShiftHandoffContextDto> {
    return this.handoffs.previewContext(user);
  }

  @Get(":id")
  @ApiOperation({ summary: "交接单详情（越权枚举按 404 拦截）" })
  @ApiOkResponse({ type: ShiftHandoffViewDto })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftHandoffViewDto> {
    return this.handoffs.getOne(user, id);
  }

  @Patch(":id")
  @WriteGuard("shift-handoff", { scope: "ownership" })
  @ApiOperation({
    summary:
      "修改交接单摘要 / 团队 / 接班人（仅 draft 阶段、交班人本人或管理员）",
  })
  @ApiOkResponse({ type: ShiftHandoffViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateShiftHandoffDto,
  ): Promise<ShiftHandoffViewDto> {
    return this.handoffs.update(user, id, dto);
  }

  @Post(":id/publish")
  @WriteGuard("shift-handoff", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({
    summary: "发布交接单（draft → published，要求已指定有效接班人）",
  })
  @ApiOkResponse({ type: ShiftHandoffViewDto })
  publish(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftHandoffViewDto> {
    return this.handoffs.publish(user, id);
  }

  @Post(":id/ack")
  @WriteGuard("shift-handoff", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({
    summary:
      "接收交接单（仅接班人本人或管理员；CAS draft|published → acknowledged）",
  })
  @ApiOkResponse({ type: ShiftHandoffViewDto })
  ack(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ShiftHandoffViewDto> {
    return this.handoffs.ack(user, id);
  }
}
