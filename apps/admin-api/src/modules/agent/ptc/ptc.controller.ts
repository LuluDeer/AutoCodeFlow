import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { PtcDryRunDto, PtcDryRunResponseDto } from "./dto/ptc.dto";
import { AgentPtcService } from "./ptc.service";

/**
 * Programmatic Tool Calling (PTC) Sandboxed Batch Read-Only Orchestrator HTTP API.
 *
 * Route prefix: `/agent/ptc` (under global `/api` prefix).
 * `POST /agent/ptc/dry-run` is strictly zero-side-effect (executes only against
 * built-in read-only mock catalog bindings inside an ephemeral
 * `node:worker_threads` worker running an isolated `node:vm` sandbox),
 * gated solely by `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`
 * without `@WriteGuard`.
 */
@ApiTags("Agent PTC")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/ptc")
export class AgentPtcController {
  constructor(private readonly ptcService: AgentPtcService) {}

  @Post("dry-run")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "只读代码模式批量工具编排干跑沙箱（零副作用、零写库）",
    description:
      "在独立 worker_threads + 硬化隔离 node:vm 沙箱中执行只读批量编排脚本，仅暴露只读模拟目录工具（list_tasks、get_execution_summary、search_kb、get_fleet_clashes）与有界脱敏 console.log，返回调用轨迹、脱敏输出及相对串行多轮调用的预估 Token 节省量。",
  })
  @ApiBody({ type: PtcDryRunDto })
  @ApiOkResponse({
    type: PtcDryRunResponseDto,
    description:
      "沙箱干跑执行结果（包含返回值、脱敏控制台输出、内部调用轨迹、预估节省 Token 与安全拦截诊断）",
  })
  @ApiBadRequestResponse({
    description:
      "请求参数非法（script 缺失/超长、maxInnerCalls/timeoutMs/maxOutputBytes 越界）",
  })
  dryRun(@Body() dto: PtcDryRunDto): Promise<PtcDryRunResponseDto> {
    return this.ptcService.dryRun(dto);
  }
}
