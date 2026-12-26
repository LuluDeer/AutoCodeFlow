import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  CompareExecutionsQueryDto,
  CompareLastSuccessQueryDto,
  CompareLastSuccessResponseDto,
  ExecutionDiffResponseDto,
} from "./dto/execution-diff.dto";
import { ExecutionDiffService } from "./execution-diff.service";

/**
 * FEAT-EXECUTION-DIFF：任务执行对比分析 HTTP 面（纯只读）。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `GET /api/tasks/executions/compare?baseId=<uuid>&targetId=<uuid>`
 * - `GET /api/tasks/:taskId/executions/:executionId/compare-last-success`
 *
 * ⚠️ 装配顺序说明：
 * `TaskController` 声明了参数化路由 `GET /api/tasks/executions/:execId`。
 * 在 `AppModule.imports` 中必须将 `ExecutionDiffModule` 注册在 `TaskModule` **之前**，
 * 才能保证静态路由 `GET /api/tasks/executions/compare` 优先匹配而不会被 `:execId` 吞掉。
 */
@ApiTags("Task Management")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("tasks")
export class ExecutionDiffController {
  constructor(private readonly executionDiffService: ExecutionDiffService) {}

  @Get("executions/compare")
  @ApiOperation({
    summary: "对比两次任务执行（参数、元信息、归一化日志 Diff 与根因线索）",
    description:
      "对比 baseId 与 targetId 两次执行的状态、退出码、耗时变化、执行器切换、运行参数/环境变量覆盖差异（敏感键自动脱敏），以及经时间戳/UUID/内存地址归一化后的行级日志 Diff（含首个分歧锚点与合并 Hunk）和双语结构化根因线索。调用方需对两次执行所属任务均具备读权限。",
  })
  @ApiOkResponse({
    type: ExecutionDiffResponseDto,
    description: "结构化执行对比分析报告",
  })
  @ApiBadRequestResponse({
    description: "baseId / targetId 非合法 UUID 或查询参数超出允许范围",
  })
  @ApiForbiddenResponse({
    description: "调用方对任一执行所属任务缺少读权限（禁止跨项目越权访问）",
  })
  @ApiNotFoundResponse({
    description: "baseId 或 targetId 对应的执行记录不存在",
  })
  compare(
    @Query() query: CompareExecutionsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ExecutionDiffResponseDto> {
    return this.executionDiffService.compareExecutions(query, user);
  }

  @Get(":taskId/executions/:executionId/compare-last-success")
  @ApiOperation({
    summary: "一键对比同任务最近一次成功执行基线",
    description:
      "自动查找同任务在指定 executionId 之前最近一次非合成 success 态执行作为基线，返回完整对比报告。若该任务此前尚无成功执行记录，返回 `{ hasBaseline: false, target, message }`（HTTP 200）。",
  })
  @ApiParam({
    name: "taskId",
    format: "uuid",
    description: "任务 ID",
  })
  @ApiParam({
    name: "executionId",
    format: "uuid",
    description: "待排障的目标执行记录 ID",
  })
  @ApiOkResponse({
    type: CompareLastSuccessResponseDto,
    description:
      "对比结果（存在基线时含完整 Diff，无基线时返回 hasBaseline=false）",
  })
  @ApiBadRequestResponse({
    description: "taskId / executionId 非合法 UUID 或查询参数非法",
  })
  @ApiForbiddenResponse({
    description: "调用方对该任务缺少读权限",
  })
  @ApiNotFoundResponse({
    description: "目标执行记录不存在或不属于指定任务",
  })
  compareLastSuccess(
    @Param("taskId", ParseUuidShapePipe) taskId: string,
    @Param("executionId", ParseUuidShapePipe) executionId: string,
    @Query() query: CompareLastSuccessQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CompareLastSuccessResponseDto> {
    return this.executionDiffService.compareWithLastSuccess(
      taskId,
      executionId,
      query,
      user,
    );
  }
}
