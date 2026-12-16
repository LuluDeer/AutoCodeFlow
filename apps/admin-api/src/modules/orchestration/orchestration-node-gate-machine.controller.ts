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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { DeliverWaitEventDto } from "./orchestration-node-gate.controller";
import { WaitEventDeliverResponseDto } from "./orchestration-node-gate.dto";
import {
  GateMachineReportGuard,
  type GateMachineRequest,
} from "./transport/gate-machine-report.guard";
import { GATE_MACHINE_REPORT_PATH } from "./transport/gate-machine-report.util";
import {
  WaitEventTransportAdapter,
  type WaitEventDeliverResult,
} from "./transport/wait-event-transport.adapter";

/**
 * P4-E · `wait_event` 事件的**机器面**（CI 流水线 / 外部系统上报）。
 *
 * ## 为什么要独立一个 controller 文件
 *
 * 两条面的**鉴权形态不同**，而 `route-authz-matrix` 要求「一条路由只落进一个
 * 具名形态」：
 *   · 人工面 `POST orchestration-node-gates/:nodeRunId/event`：JWT + `@Roles(ADMIN)`
 *     （`role-gated`），同时承载 `human_approval` 的 allow/deny 处置；
 *   · 机器面 `POST orchestration-node-gates/machine/:nodeRunId/event`：`@Public()`
 *     + `@WriteGuard(scope:'token')`（`declared-token`），由
 *     {@link GateMachineReportGuard} 用**既有 API Key** 认证。
 * 把机器分支塞进人工 controller 会同时触发「@Roles 与 @WriteGuard 共存」与
 * 「@Public 让 @Roles 失效」两条矩阵判据——那不是在绕过检查，而是真的会让
 * 「谁有权审批」变得说不清。故拆文件（一个 controller 文件一个 @Controller 类，
 * 也符合矩阵的发现约束）。
 *
 * ## 只上报事件，不能处置审批
 *
 * 本 controller 只暴露 events 入口：机器凭据拿不到 `approval` 路由（那条仍在
 * 人工面，且 ApiKeyUser 没有 role ⇒ RolesGuard 403）。载荷也只取
 * {@link DeliverWaitEventDto} 的 `eventKey` / `payload` / 幂等锚点
 * （`attempt` / `fencingToken`），没有任何「改节点状态」的参数。
 *
 * ## 越权与幂等
 *
 * 跨租户（key 属主 ≠ `node_run.owner_user_id`）由 adapter 在读到节点行后判
 * ⇒ 403 零写入；已终态节点 ⇒ 409（同键重放才是 200 幂等），全部复用既有的
 * 条件写语义（见 `WaitEventTransportAdapter.deliverEvent`），本 controller 不写库。
 */
@ApiTags("OrchestrationNodeGates")
@ApiBearerAuth()
@Controller("orchestration-node-gates")
export class OrchestrationNodeGateMachineController {
  constructor(private readonly events: WaitEventTransportAdapter) {}

  @Post(GATE_MACHINE_REPORT_PATH)
  @HttpCode(HttpStatus.OK)
  @Public()
  @UseGuards(GateMachineReportGuard)
  @WriteGuard("orchestration-node-gate", {
    scope: "token",
    reason:
      "机器面上报 wait_event 事件：调用方是 CI 流水线 / 外部系统，持既有 API Key（acf_…，manage 档），由 GateMachineReportGuard 走既有 ApiKeyAuth 认证；不接受 JWT（人工面另有一条）",
  })
  @ApiOperation({
    summary:
      "机器面上报 wait_event 事件（API Key）：命中登记键 ⇒ succeeded 并落载荷；重复同键幂等，跨租户 403，已终态 409",
  })
  @ApiOkResponse({ type: WaitEventDeliverResponseDto })
  @ApiUnauthorizedResponse({
    description: "API_KEY_INVALID（缺失 / 非 acf_ 凭据 / 已吊销 / 已过期）",
  })
  @ApiForbiddenResponse({
    description:
      "API_KEY_SCOPE_DENIED（非 manage 档）/ ORCH_INTERVENTION_UNAUTHORIZED（跨租户：key 属主 ≠ 节点属主，或节点无属主）",
  })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE（事件键不符 / 未登记）/ ORCH_INTERVENTION_ALREADY_RESOLVED（已 escalated 或其他终态）/ ORCH_CHECKPOINT_FENCED（旧 attempt / 旧 token）",
  })
  deliver(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: DeliverWaitEventDto,
    @Req() req: GateMachineRequest,
  ): Promise<WaitEventDeliverResult> {
    return this.events.deliverEvent({
      nodeRunId,
      eventKey: dto.eventKey,
      payload: dto.payload,
      attempt: dto.attempt,
      fencingToken: dto.fencingToken ?? null,
      // 机器凭据的租户/来源标识：adapter 用它在读到节点行后判跨租户并落 reportedBy。
      reporter: req.gateMachine ?? null,
    });
  }
}
