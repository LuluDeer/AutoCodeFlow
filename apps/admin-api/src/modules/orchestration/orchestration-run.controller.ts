import {
  Body,
  Controller,
  Get,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AgentCheckpoint } from "./entities/agent-checkpoint.entity";
import { MergeDecision } from "./entities/merge-decision.entity";
import { OrchestrationIntervention } from "./entities/orchestration-intervention.entity";
import {
  CreateOrchestrationNodeRunDto,
  ListOrchestrationRunsQueryDto,
  OrchestrationNodeRunDto,
  OrchestrationRunDto,
  OrchestrationRunPageDto,
  OrchestrationTraceSpanDto,
  StartOrchestrationRunDto,
} from "./dto/orchestration.dto";
import { OrchestrationService } from "./orchestration.service";
import { deriveRunWaitingOn } from "./run-state.util";
import {
  loadRunWaitingFacts,
  type NodeWaitingFacts,
} from "./waiting-on-facts.util";
import { deriveWaitingNodes } from "./waiting-on.util";

/** 运行实例读面 + 兼容别名写面（POST /orchestration-runs，body 带 graphId）。 */
@ApiTags("OrchestrationRuns")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-runs")
export class OrchestrationRunController {
  private readonly logger = new Logger(OrchestrationRunController.name);

  constructor(
    private readonly orchestration: OrchestrationService,
    // P1-4 只读等待读面的取数面：三张实体已在 module 的 forFeature 注册，无需
    // 改 module。@Optional：单测直接 new / 裁剪装配时缺席 ⇒ 对应事实为空，降级为
    // 只依据 nodeRuns 自身列派生（escalated/blocked/逾期 SLA 仍有非 null waitingOn）。
    @Optional()
    @InjectRepository(AgentCheckpoint)
    private readonly checkpoints?: Repository<AgentCheckpoint> | null,
    @Optional()
    @InjectRepository(OrchestrationIntervention)
    private readonly interventions?: Repository<OrchestrationIntervention> | null,
    @Optional()
    @InjectRepository(MergeDecision)
    private readonly mergeDecisions?: Repository<MergeDecision> | null,
  ) {}

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "启动 run（兼容别名；graphId 在 body 中）" })
  @ApiCreatedResponse({ type: OrchestrationRunDto })
  @ApiConflictResponse({
    description: "ORCH_RUN_IDEMPOTENCY_CONFLICT / ORCH_GRAPH_VERSION_MISMATCH",
  })
  startRunAlias(
    @Body() dto: StartOrchestrationRunDto,
  ): Promise<OrchestrationRunDto> {
    const graphId: unknown = dto.graphId;
    if (typeof graphId !== "string" || !isUuidShape(graphId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "graphId 必须是 UUID 形状的字符串",
      });
    }
    return this.orchestration.startRun(graphId, dto);
  }

  @Get()
  @ApiOperation({
    summary: "run 列表（可选 graphId 过滤，稳定分页 created_at DESC,id DESC）",
  })
  @ApiOkResponse({ type: OrchestrationRunPageDto })
  listRuns(
    @Query() query: ListOrchestrationRunsQueryDto,
  ): Promise<OrchestrationRunPageDto> {
    return this.orchestration.listRuns(query);
  }

  @Get(":id")
  @ApiOperation({
    summary: "run 状态 + 全部 node_run（P1-4 追加只读 waitingOn/waitingNodes）",
  })
  @ApiOkResponse({ type: OrchestrationRunDto })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  async getRun(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationRunDto> {
    const run = await this.orchestration.getRun(id);
    return this.withWaitingOn(run);
  }

  /**
   * P1-4：run 详情的只读等待读面。**不改既有字段语义**（浅拷贝原 run，只追加
   * waitingOn / waitingNodes）。等待事实查询失败时降级：仍依据 nodeRuns 自身的
   * state / result / slaAt 派生（escalated、预算、逾期 SLA 照样可见），只打 warn，
   * 绝不把整个 run 详情打挂。
   *
   * 不变量：run 已终态 ⇒ waitingOn=null 且 waitingNodes=[]（终态 run 没有「在等」
   * 的语义）；否则 waitingOn 非 null 当且仅当 waitingNodes 非空。
   */
  private async withWaitingOn(
    run: OrchestrationRunDto,
  ): Promise<OrchestrationRunDto> {
    const nodeRuns = run.nodeRuns ?? [];
    let facts = new Map<string, NodeWaitingFacts>();
    if (nodeRuns.length > 0) {
      try {
        facts = await loadRunWaitingFacts(
          {
            checkpoints: this.checkpoints,
            interventions: this.interventions,
            merges: this.mergeDecisions,
          },
          run.id,
          nodeRuns.map((node) => ({
            nodeRunId: node.id,
            attempt: node.attempt,
          })),
        );
      } catch (error) {
        this.logger.warn(
          `orchestration run ${run.id} waiting facts unavailable (degraded to node_run columns): ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    const waitingNodes = deriveWaitingNodes(
      nodeRuns.map((node) => {
        const fact = facts.get(node.id);
        return {
          nodeRunId: node.id,
          nodeId: node.nodeId,
          nodeState: node.state,
          checkpoint: fact?.checkpoint ?? null,
          intervention: fact?.intervention ?? null,
          merge: fact?.merge ?? null,
          result: node.result,
          slaAt: node.slaAt,
        };
      }),
      new Date(),
    );
    const waitingOn = deriveRunWaitingOn(run.state, waitingNodes);
    return {
      ...run,
      waitingOn,
      waitingNodes: waitingOn ? waitingNodes : [],
    };
  }

  /**
   * 非根节点实例的建行入口：`state=created`、图版本与 trace 经 run 继承。
   * 幂等（run+node+attempt 或调用方 idempotencyKey 命中即返回既有行），故统一
   * 201 —— 与 `POST /orchestration-graphs/:id/runs` 的幂等重放同口径。
   * 不在建行时派生 agent_run / 租约 / 预算预留：那是 claim / start 的职责。
   */
  @Post(":id/node-runs")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "为 run 内的非根节点建实例（幂等，不派生 agent_run/租约/预算）",
  })
  @ApiCreatedResponse({ type: OrchestrationNodeRunDto })
  @ApiNotFoundResponse({
    description: "ORCH_RUN_NOT_FOUND / ORCH_NODE_NOT_FOUND",
  })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE（run 终态 / attempt 超 maxAttempts）/ ORCH_RUN_IDEMPOTENCY_CONFLICT",
  })
  createNodeRun(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateOrchestrationNodeRunDto,
  ): Promise<OrchestrationNodeRunDto> {
    return this.orchestration.createNodeRun(id, dto);
  }

  @Get(":id/trace")
  @ApiOperation({ summary: "按 traceId 查跨 run 的 span（P4-A 只读不写）" })
  @ApiOkResponse({ type: OrchestrationTraceSpanDto, isArray: true })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  getTrace(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationTraceSpanDto[]> {
    return this.orchestration.getTrace(id);
  }
}
