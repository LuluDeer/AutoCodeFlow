import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiQuery,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import { ALERT_LOG_STATUSES } from "./oncall.constants";
import { OncallService } from "./oncall.service";
import {
  AlertRouteLogDto,
  CreateAlertRuleDto,
  CreateOncallScheduleDto,
  CreateOverrideDto,
  ListAlertLogsQueryDto,
  RouteAlertDto,
  UpdateAlertRuleDto,
  UpdateOncallScheduleDto,
} from "./dto/oncall.dto";

/**
 * W3-5 值班表 + 告警路由管理面 —— `/api/oncall`，全部 **ADMIN**。
 *
 * 告警上报（POST /alerts）与确认（POST /alerts/:id/ack）同口径收口 ADMIN：
 * 告警来源多为系统/机器侧，后续若接 webhook 入站回调再单独走签名校验通道。
 */
@ApiTags("Oncall")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("oncall")
export class OncallController {
  constructor(private readonly oncallService: OncallService) {}

  // ── 值班表 ──────────────────────────────────────────────────────────────

  @Get("schedules")
  @ApiOperation({ summary: "列出值班表（含成员顺序）" })
  @ApiOkResponse({ description: "值班表列表" })
  listSchedules() {
    return this.oncallService.listSchedules();
  }

  @Post("schedules")
  @ApiOperation({ summary: "新建值班表（成员按数组顺序落位）" })
  createSchedule(@Body() dto: CreateOncallScheduleDto) {
    return this.oncallService.createSchedule(dto);
  }

  @Get("schedules/:id")
  @ApiOperation({ summary: "值班表详情（成员 + 覆盖窗口）" })
  getSchedule(@Param("id") id: string) {
    return this.oncallService.getSchedule(id);
  }

  @Patch("schedules/:id")
  @ApiOperation({ summary: "更新值班表" })
  updateSchedule(
    @Param("id") id: string,
    @Body() dto: UpdateOncallScheduleDto,
  ) {
    return this.oncallService.updateSchedule(id, dto);
  }

  @Delete("schedules/:id")
  @ApiOperation({ summary: "删除值班表（级联清理成员与覆盖窗口）" })
  @ApiNoContentResponse()
  deleteSchedule(@Param("id") id: string) {
    return this.oncallService.deleteSchedule(id);
  }

  @Get("schedules/:id/overrides")
  @ApiOperation({ summary: "列出值班表覆盖窗口" })
  listOverrides(@Param("id") id: string) {
    return this.oncallService.listOverrides(id);
  }

  @Post("overrides")
  @ApiOperation({ summary: "新增值班覆盖窗口" })
  createOverride(@Body() dto: CreateOverrideDto) {
    return this.oncallService.createOverride(dto);
  }

  // ── 告警路由规则 ─────────────────────────────────────────────────────────

  @Get("alert-rules")
  @ApiOperation({ summary: "列出告警路由规则（优先级降序）" })
  listRules() {
    return this.oncallService.listRules();
  }

  @Post("alert-rules")
  @ApiOperation({ summary: "新建告警路由规则" })
  createRule(@Body() dto: CreateAlertRuleDto) {
    return this.oncallService.createRule(dto);
  }

  @Patch("alert-rules/:id")
  @ApiOperation({ summary: "更新告警路由规则" })
  updateRule(@Param("id") id: string, @Body() dto: UpdateAlertRuleDto) {
    return this.oncallService.updateRule(id, dto);
  }

  @Delete("alert-rules/:id")
  @ApiOperation({ summary: "删除告警路由规则" })
  @ApiNoContentResponse()
  deleteRule(@Param("id") id: string) {
    return this.oncallService.deleteRule(id);
  }

  // ── 值班解析与告警 ──────────────────────────────────────────────────────

  @Get("current")
  @ApiOperation({
    summary: "当前值班人（按 scheduleId 查单表，或缺省全部启用表）",
  })
  @ApiQuery({
    name: "scheduleId",
    required: false,
    type: String,
    description: "值班表 ID（缺省查全部启用值班表）",
  })
  getCurrent(@Query("scheduleId") scheduleId?: string) {
    return this.oncallService.getCurrent(scheduleId);
  }

  @Get("alerts")
  @ApiOperation({ summary: "列出告警路由日志（支持按 status 过滤）" })
  @ApiOkResponse({ type: [AlertRouteLogDto] })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ALERT_LOG_STATUSES,
    description: "按路由状态过滤",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "返回条数上限（默认 50，最大 200）",
  })
  listAlertLogs(@Query() query: ListAlertLogsQueryDto) {
    return this.oncallService.listAlertLogs(query);
  }

  @Post("alerts")
  @ApiOperation({ summary: "上报告警：规则匹配 → 冷却去重 → 路由投递" })
  routeAlert(@Body() dto: RouteAlertDto) {
    return this.oncallService.routeAlert(dto);
  }

  @Post("alerts/:id/ack")
  @ApiOperation({ summary: "确认告警（条件 UPDATE，阻断后续升级）" })
  ackAlert(@Param("id") id: string) {
    return this.oncallService.ackAlert(id);
  }
}
