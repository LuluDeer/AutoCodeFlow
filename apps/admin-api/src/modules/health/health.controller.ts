import {
  Body,
  Controller,
  Get,
  HttpCode,
  Optional,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiOkResponse,
} from "@nestjs/swagger";
import { HealthService } from "./health.service";
import { ControlPlaneDoctorService } from "./doctor.service";
import { ControlPlaneDoctorFixService } from "./doctor-fix.service";
import { DoctorQueryDto, DoctorReportDto } from "./dto/doctor.dto";
import {
  DoctorFixCatalogResponseDto,
  DoctorFixReportDto,
  DoctorFixRequestDto,
} from "./dto/doctor-fix.dto";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  DetailedHealthDto,
  HealthMetricsDto,
  HealthServicesDto,
  PublicHealthDto,
} from "../../common/dto/misc-2xx-response.dto";

@ApiTags("Health Check")
@Controller("health")
export class HealthController {
  constructor(
    private readonly healthService: HealthService,
    @Optional()
    private readonly doctorService?: ControlPlaneDoctorService,
    @Optional()
    private readonly doctorFixService?: ControlPlaneDoctorFixService,
  ) {}

  /**
   * R-25（DEEP_REVIEW 0ef3bbe）：公开健康端点仅返回整体 status + timestamp，
   * 不再暴露 executor 在线数、队列深度、任务计数等内部运维指标——未认证用户
   * 可借此枚举集群规模与容量。详细指标移至需鉴权的 /health/detailed 端点。
   * LB 探活请使用 /health/live 与 /health/ready（已最小化）。
   */
  @Public()
  @Get()
  @ApiOperation({
    description:
      "公开健康检查。仅返回整体状态（healthy/degraded/unhealthy）与时间戳。详细指标（执行器数量、队列深度、任务计数）见 GET /health/detailed（需要 JWT）。",
    summary: "基础健康检查",
  })
  @ApiOkResponse({ type: PublicHealthDto })
  async health() {
    return this.healthService.getPublicHealth();
  }

  /**
   * R-25（DEEP_REVIEW 0ef3bbe）：详细健康指标端点——需 JWT 鉴权（无 @Public）。
   * 包含 db/redis/queue/executors/tasks/scheduler 五组件详情与 metrics。
   */
  @Get("detailed")
  @ApiOperation({
    description:
      "完整的详细健康状态与指标，包括数据库、Redis、消息队列、执行器与调度器。需要 JWT 认证。仅需公开状态时请用 GET /health。",
    summary: "详细健康检查（需认证）",
  })
  @ApiOkResponse({ type: DetailedHealthDto })
  async detailed() {
    return this.healthService.getFullHealth();
  }

  @Public()
  @Get("live")
  @ApiOperation({
    description:
      "简单的存活检查，返回服务是否在运行。用于 Kubernetes 存活探针。",
    summary: "存活检查",
  })
  @ApiOkResponse({
    type: PublicHealthDto,
    description: "{status:'healthy'}——恒 200",
  })
  async live() {
    return this.healthService.getLiveness();
  }

  @Public()
  @Get("ready")
  @ApiOperation({
    description:
      "检查服务是否已就绪、可接受请求。校验数据库与 Redis 连接。用于 Kubernetes 就绪探针。",
    summary: "就绪检查",
  })
  // A3（DEEP_REVIEW §七 · executor-protocol）：此前本端点**恒返 200**——不就绪
  // 只在 body 里写 `status:"not_ready"`。而 K8s readinessProbe / 主流 LB 只看
  // HTTP 状态码，等于 DB 与 Redis 全挂了也不会被摘流量，就绪探针形同虚设。
  // 现在按契约返回 503（payload 形状不变，仍经全局响应信封落在 `data` 下）。
  @ApiOkResponse({
    type: PublicHealthDto,
    description:
      "status=ready|not_ready + timestamp；503 由 passthrough 状态码承载",
  })
  async ready(@Res({ passthrough: true }) res: Response) {
    const readiness = await this.healthService.getReadiness();
    res.status(readiness.status === "ready" ? 200 : 503);
    return readiness;
  }

  // R-25（DEEP_REVIEW 0ef3bbe）：services/metrics 端点移除 @Public——
  // 它们暴露 executor 在线数、队列深度等内部指标，需 JWT 鉴权。
  @Get("services")
  @ApiOperation({
    description: "获取各核心服务的健康状态详情。需要 JWT 认证。",
    summary: "服务状态（需认证）",
  })
  @ApiOkResponse({ type: HealthServicesDto })
  async services() {
    const [db, redis, queue, executors, scheduler] = await Promise.all([
      this.healthService.checkDatabase(),
      this.healthService.checkRedis(),
      this.healthService.checkQueue(),
      this.healthService.checkExecutors(),
      this.healthService.checkScheduler(),
    ]);
    return { database: db, redis, queue, executors, scheduler };
  }

  // R-25（DEEP_REVIEW 0ef3bbe）：metrics 端点移除 @Public——
  // 暴露队列深度/executor 在线数，需 JWT 鉴权。
  @Get("metrics")
  @ApiOperation({
    description:
      "获取关键系统指标，包括任务数、执行器数、队列长度等。需要 JWT 认证。",
    summary: "系统指标（需认证）",
  })
  @ApiOkResponse({ type: HealthMetricsDto })
  async metrics() {
    const [tasks, executors, queue] = await Promise.all([
      this.healthService.checkTasks(),
      this.healthService.checkExecutors(),
      this.healthService.checkQueue(),
    ]);
    return {
      totalTasks: tasks.totalCount,
      activeTasks: tasks.activeCount,
      runningExecutions: tasks.runningCount,
      totalExecutors: executors.totalCount,
      onlineExecutors: executors.onlineCount,
      queueSize: queue.size || 0,
    };
  }

  /**
   * W46-1 (E6)：零消耗控制面自检 Doctor。
   * 仅限 ADMIN；绝对只读、零写库、零状态变更、零 LLM Token 消耗。
   */
  @Get("doctor")
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "控制面零消耗自检 Doctor（仅管理员）",
    description:
      "绝对只读、零 LLM Token 消耗的全栈控制面体检：覆盖基础设施健康、AI Provider Key 池冷却状态、Provider/别名/默认路由覆盖、近 7 天活跃模型与单价表覆盖、凭据刷新失败与 7 天临期、已启用 MCP Server 状态及 SEC_SECRETS_KEY 加密校验，返回脱敏稳定配置指纹（configFingerprint）与工单 Markdown 摘要（summaryMarkdown）。支持 ?checks= 逗号分隔筛选。",
  })
  @ApiOkResponse({ type: DoctorReportDto })
  async doctor(@Query() query?: DoctorQueryDto): Promise<DoctorReportDto> {
    if (!this.doctorService) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "ControlPlaneDoctorService 未装配",
      });
    }
    return this.doctorService.runDoctor({ checks: query?.checks });
  }

  /**
   * 控制面自愈修复动作目录（仅管理员、只读）。
   */
  @Get("doctor/fix-catalog")
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "列出控制面自愈自动修复动作目录（仅管理员）",
    description:
      "返回全部支持的安全幂等自愈动作元数据（动作 ID、目标表、语义说明与默认干跑策略）。",
  })
  @ApiOkResponse({ type: DoctorFixCatalogResponseDto })
  doctorFixCatalog(): DoctorFixCatalogResponseDto {
    if (!this.doctorFixService) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "ControlPlaneDoctorFixService 未装配",
      });
    }
    return this.doctorFixService.getCatalog();
  }

  /**
   * 控制面自愈自动修复（仅管理员；默认 dryRun=true，仅显式 dryRun=false 时执行真实写入并落审计）。
   */
  @Post("doctor/fix")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "执行控制面自愈自动修复（仅管理员，默认干跑）",
    description:
      "按安全幂等动作清单清理/收敛过期控制面状态（IM 配对过期收敛、节点配对过期收敛、超龄会话恢复标记清理、已过期持久化审批票据收口）。默认 dryRun=true 只读预检；显式传入 dryRun=false 执行实跑写入并记录审计日志。",
  })
  @ApiOkResponse({ type: DoctorFixReportDto })
  async doctorFix(
    @Body() dto?: DoctorFixRequestDto,
    @CurrentUser() user?: AuthUser,
  ): Promise<DoctorFixReportDto> {
    if (!this.doctorFixService) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "ControlPlaneDoctorFixService 未装配",
      });
    }
    return this.doctorFixService.runFix(
      dto,
      user ? { id: user.id, username: user.username } : undefined,
    );
  }
}
