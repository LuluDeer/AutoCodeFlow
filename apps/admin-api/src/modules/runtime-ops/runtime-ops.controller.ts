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
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateWorkspaceBannerDto,
  DeleteWorkspaceBannerResultDto,
  EventLoopSnapshotDto,
  StorageCleanupDto,
  StorageCleanupResultDto,
  StorageFootprintSnapshotDto,
  UpdateWorkspaceBannerDto,
  WorkspaceBannerViewDto,
} from "./dto/runtime-ops.dto";
import { EventLoopWatchdogService } from "./event-loop-watchdog.service";
import type { RuntimeOpsActorContext } from "./runtime-ops.types";
import { StorageHygieneService } from "./storage-hygiene.service";
import { WorkspaceBannersService } from "./workspace-banners.service";

@ApiTags("Runtime Ops")
@ApiBearerAuth("JWT")
@Controller("runtime-ops")
@UseGuards(JwtAuthGuard)
export class RuntimeOpsController {
  constructor(
    private readonly bannersService: WorkspaceBannersService,
    private readonly eventLoopWatchdog: EventLoopWatchdogService,
    private readonly storageHygiene: StorageHygieneService,
  ) {}

  // ─── Scheduled Workspace Broadcast Banners ────────────────────────────────
  // 静态路由 /banners/active 必须位于参数化路由 /banners/:id 之前

  @Get("banners/active")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取当前角色生效的工作区广播公告",
    description:
      "返回已启用、处于有效时间窗内且匹配当前登录用户角色（all 或对应角色）的广播公告列表，供 Web 与桌面端外壳顶部横幅展示。",
  })
  @ApiOkResponse({ type: [WorkspaceBannerViewDto] })
  async listActiveBanners(
    @CurrentUser() user: AuthUser,
  ): Promise<WorkspaceBannerViewDto[]> {
    const role = user?.role ?? UserRole.USER;
    return this.bannersService.listActiveForRole(role);
  }

  @Get("banners")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "列出全部工作区广播公告（仅管理员）",
    description:
      "返回所有已配置的工作区公告（含实时计算状态：active / scheduled / disabled / expired）。",
  })
  @ApiOkResponse({ type: [WorkspaceBannerViewDto] })
  async listAllBanners(): Promise<WorkspaceBannerViewDto[]> {
    return this.bannersService.listAll();
  }

  @Post("banners")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建工作区定时广播公告（仅管理员）",
    description:
      "新建工作区广播公告并持久化至 system_configs（上限 30 条，自动净化正文并写入审计日志）。",
  })
  @ApiCreatedResponse({ type: WorkspaceBannerViewDto })
  async createBanner(
    @Body() dto: CreateWorkspaceBannerDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<WorkspaceBannerViewDto> {
    return this.bannersService.create(dto, this.buildActor(user, req));
  }

  @Patch("banners/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新工作区广播公告（仅管理员）",
    description:
      "按公告 ID 更新标题、正文、级别、受众角色、启停状态或生效时间窗，并记录审计日志。",
  })
  @ApiParam({ name: "id", description: "工作区公告唯一标识（UUID）" })
  @ApiOkResponse({ type: WorkspaceBannerViewDto })
  async updateBanner(
    @Param("id") id: string,
    @Body() dto: UpdateWorkspaceBannerDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<WorkspaceBannerViewDto> {
    return this.bannersService.update(id, dto, this.buildActor(user, req));
  }

  @Delete("banners/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除工作区广播公告（仅管理员）",
    description: "按公告 ID 删除工作区广播公告并写入审计日志。",
  })
  @ApiParam({ name: "id", description: "工作区公告唯一标识（UUID）" })
  @ApiOkResponse({ type: DeleteWorkspaceBannerResultDto })
  async deleteBanner(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<DeleteWorkspaceBannerResultDto> {
    return this.bannersService.remove(id, this.buildActor(user, req));
  }

  // ─── Event-Loop Stall Watchdog & Runtime Telemetry ────────────────────────

  @Get("event-loop")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取实时事件循环卡顿监控与运行时遥测（仅管理员）",
    description:
      "基于 Node.js perf_hooks.monitorEventLoopDelay 返回事件循环 P50/P95/P99/Max 延迟、卡顿计数（>250ms）、健康状态（healthy/degraded/stalled）及堆内存与运行时长。",
  })
  @ApiOkResponse({ type: EventLoopSnapshotDto })
  getEventLoopSnapshot(): EventLoopSnapshotDto {
    return this.eventLoopWatchdog.getSnapshot();
  }

  @Post("event-loop/reset")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "重置事件循环延迟直方图与卡顿计数窗口（仅管理员）",
    description:
      "在排查完卡顿事件后按需清空当前统计窗口与延迟直方图，返回重置后的基准快照。",
  })
  @ApiOkResponse({ type: EventLoopSnapshotDto })
  resetEventLoopSnapshot(): EventLoopSnapshotDto {
    return this.eventLoopWatchdog.reset();
  }

  // ─── Safe Storage Footprint & Selective Cleanup ───────────────────────────

  @Get("storage-footprint")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "扫描受控临时与缓存目录存储占用（仅管理员）",
    description:
      "以只读有界方式（最大深度 4、单桶最多 5,000 文件、跳过符号链接）扫描受控临时/溢写/媒体缓存目录，汇总分桶字节数与文件数。",
  })
  @ApiOkResponse({ type: StorageFootprintSnapshotDto })
  async getStorageFootprint(): Promise<StorageFootprintSnapshotDto> {
    return this.storageHygiene.getFootprint();
  }

  @Post("storage-cleanup")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "对受控临时与缓存目录执行选择性清理（仅管理员）",
    description:
      "默认 dryRun=true 仅预览可释放文件与字节数；执行真实清理时需传入 dryRun=false 且 confirm=true，且仅清理早于 olderThanHours（最小 1 小时）的常规文件并全量落审计。",
  })
  @ApiOkResponse({ type: StorageCleanupResultDto })
  async cleanupStorage(
    @Body() dto: StorageCleanupDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<StorageCleanupResultDto> {
    return this.storageHygiene.cleanup(dto, this.buildActor(user, req));
  }

  private buildActor(
    user: AuthUser | undefined,
    req: Request,
  ): RuntimeOpsActorContext {
    return {
      userId: user?.id,
      username: user?.username,
      ip: req?.ip,
    };
  }
}
