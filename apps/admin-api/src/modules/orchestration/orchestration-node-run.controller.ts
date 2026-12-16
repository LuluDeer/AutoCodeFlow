import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CompleteNodeRunDto,
  NodeClaimHandleDto,
  NodeCompleteHandleDto,
  NodeRecoverHandleDto,
  NodeRuntimeActor,
  NodeStartHandleDto,
  StartNodeRunDto,
} from "./dispatch/dto/dispatch.dto";
import { NodeRuntimeService } from "./dispatch/node-runtime.service";

/** 写面从 JWT 请求上下文提取的认证主体（不信任 body 传入的 actor）。 */
interface AuthenticatedRequest {
  user?: {
    id?: number;
    username?: string;
    employeeId?: string;
  };
}

function actorOf(req: AuthenticatedRequest): NodeRuntimeActor {
  const user = req?.user ?? {};
  return {
    userId: typeof user.id === "number" ? user.id : undefined,
    username: typeof user.username === "string" ? user.username : undefined,
    employeeId:
      typeof user.employeeId === "string" ? user.employeeId : undefined,
  };
}

/**
 * P4-B · 节点运行时 HTTP 面。
 *
 * 类级 `JwtAuthGuard`（所有端点至少 JWT），四个写端点各叠
 * `@Roles(UserRole.ADMIN)`；写面 ADMIN、读面由其它 controller 承担。
 * 不挂 `@WriteGuard`——仓库守卫矩阵禁止同一 handler 同时出现 @Roles 与
 * @WriteGuard（与 P4-A 控制器同款口径）。
 */
@ApiTags("OrchestrationNodeRuns")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-node-runs")
export class OrchestrationNodeRunController {
  constructor(private readonly runtime: NodeRuntimeService) {}

  @Post(":id/claim")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "抢占节点（仅 created→queued，冲突 409 ORCH_NODE_NOT_RUNNABLE）",
  })
  @ApiOkResponse({ type: NodeClaimHandleDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({ description: "ORCH_NODE_NOT_RUNNABLE" })
  claim(
    @Param("id", ParseUuidShapePipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<NodeClaimHandleDto> {
    return this.runtime.claim(id, actorOf(req)) as Promise<NodeClaimHandleDto>;
  }

  @Post(":id/start")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "启动节点（校验租约/预算，落 employee_node+agent_run+node.start span）",
  })
  @ApiOkResponse({ type: NodeStartHandleDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE / ORCH_LEASE_REQUIRED / ORCH_BUDGET_REQUIRED",
  })
  start(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: StartNodeRunDto,
  ): Promise<NodeStartHandleDto> {
    return this.runtime.start(id, dto) as Promise<NodeStartHandleDto>;
  }

  @Post(":id/recover")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "从检查点恢复（失败 fail-closed 409 ORCH_RECOVERY_FAILED）",
  })
  @ApiOkResponse({ type: NodeRecoverHandleDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({
    description: "ORCH_RECOVERY_FAILED / ORCH_NODE_NOT_RUNNABLE",
  })
  recover(
    @Param("id", ParseUuidShapePipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<NodeRecoverHandleDto> {
    return this.runtime.recover(
      id,
      actorOf(req),
    ) as Promise<NodeRecoverHandleDto>;
  }

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "节点终态写入 + node.end span（重复完成幂等）" })
  @ApiOkResponse({ type: NodeCompleteHandleDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({ description: "ORCH_NODE_NOT_RUNNABLE" })
  complete(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CompleteNodeRunDto,
  ): Promise<NodeCompleteHandleDto> {
    return this.runtime.complete(id, dto) as Promise<NodeCompleteHandleDto>;
  }
}
