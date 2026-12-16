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
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Min,
} from "class-validator";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  GateApprovalDecideResponseDto,
  WaitEventDeliverResponseDto,
} from "./orchestration-node-gate.dto";
import {
  HumanApprovalTransportAdapter,
  type GateApprovalDecideResult,
} from "./transport/human-approval-transport.adapter";
import {
  WaitEventTransportAdapter,
  type WaitEventDeliverResult,
} from "./transport/wait-event-transport.adapter";

/** 从 JWT 请求上下文提取的认证主体（不信任 body 传入的处置人）。 */
interface AuthenticatedRequest {
  user?: {
    id?: number;
    username?: string;
    role?: string;
    employeeId?: string;
  };
}

function principalOf(req: AuthenticatedRequest): {
  principal: string | null;
  role: string | null;
} {
  const user = req?.user ?? {};
  const principal =
    typeof user.username === "string" && user.username.trim() !== ""
      ? user.username.trim()
      : typeof user.id === "number"
        ? String(user.id)
        : null;
  return {
    principal,
    role: typeof user.role === "string" ? user.role : null,
  };
}

/** 人工处置入参：allow / deny 二选一 + 必填理由（审计要求）。 */
export class DecideGateApprovalDto {
  @ApiProperty({
    enum: ["allow", "deny"],
    description: "处置结论：allow=允许 / deny=拒绝",
  })
  @IsIn(["allow", "deny"])
  decision!: "allow" | "deny";

  @ApiProperty({
    description: "处置理由（审计必填，1~2000 字）",
    minLength: 1,
    maxLength: 2000,
  })
  @IsString()
  @Length(1, 2000)
  rationale!: string;

  @ApiPropertyOptional({
    description:
      "检查点 attempt 乐观锁（旧值将被 409 ORCH_CHECKPOINT_FENCED 拒绝）",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  attempt?: number;

  @ApiPropertyOptional({
    description: "检查点 fencing token（与 attempt 同用），缺省不校验",
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  fencingToken?: string;
}

/** 事件上报入参：事件键必须与登记一致，载荷进节点输出。 */
export class DeliverWaitEventDto {
  @ApiProperty({
    description: "事件键（必须与节点登记的 wait_event 键一致）",
    minLength: 1,
    maxLength: 200,
  })
  @IsString()
  @Length(1, 200)
  eventKey!: string;

  @ApiPropertyOptional({
    description: "事件载荷（进节点输出；任意 JSON 对象）",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  payload?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "检查点 attempt 乐观锁（旧值将被 409 ORCH_CHECKPOINT_FENCED 拒绝）",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  attempt?: number;

  @ApiPropertyOptional({
    description: "检查点 fencing token（与 attempt 同用），缺省不校验",
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  fencingToken?: string;
}

/**
 * P4-D · 闸门节点的 HTTP 面（`human_approval` 处置 + `wait_event` 事件上报）。
 *
 * 两道闸门的**事实**都落在编排侧（审批单 + `await_approval` 检查点 +
 * `node.end` span），控制器只做三件事：主体从 JWT 取（不信 body）、
 * 入参白名单校验（全局 `forbidNonWhitelisted`）、把异常（403/404/409）
 * 透给既有错误码映射。这里**不写库**。
 *
 * 角色：审批处置 `admin` / `user` 都可进（是否允许由闸门自己按红档判：
 * `needs_human=true` 只有 ADMIN 能批，非 ADMIN 403 零副作用）；事件上报目前只
 * 开放 ADMIN（机器面令牌是另一个议题，不在本切片）。
 */
@ApiTags("OrchestrationNodeGates")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-node-gates")
export class OrchestrationNodeGateController {
  constructor(
    private readonly approvals: HumanApprovalTransportAdapter,
    private readonly events: WaitEventTransportAdapter,
  ) {}

  @Post(":nodeRunId/approval")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "人工处置 human_approval 节点（allow ⇒ succeeded / deny ⇒ failed；重复同向处置幂等）",
  })
  @ApiOkResponse({ type: GateApprovalDecideResponseDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiForbiddenResponse({
    description: "ORCH_INTERVENTION_UNAUTHORIZED（红档）",
  })
  @ApiConflictResponse({
    description:
      "ORCH_CHECKPOINT_FENCED（旧 attempt/token）/ ORCH_INTERVENTION_ALREADY_RESOLVED / ORCH_NODE_NOT_RUNNABLE（过期单、未登记闸门）",
  })
  decide(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: DecideGateApprovalDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<GateApprovalDecideResult> {
    return this.approvals.decide({
      nodeRunId,
      decision: dto.decision,
      rationale: dto.rationale,
      attempt: dto.attempt,
      fencingToken: dto.fencingToken ?? null,
      actor: principalOf(req),
    });
  }

  @Post(":nodeRunId/event")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "上报 wait_event 事件（命中登记键 ⇒ succeeded 并落载荷；重复同键事件幂等）",
  })
  @ApiOkResponse({ type: WaitEventDeliverResponseDto })
  @ApiNotFoundResponse({ description: "ORCH_NODE_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE（事件键不符 / 未登记）/ ORCH_INTERVENTION_ALREADY_RESOLVED（已 escalated）/ ORCH_CHECKPOINT_FENCED（旧 attempt/token）",
  })
  deliver(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: DeliverWaitEventDto,
  ): Promise<WaitEventDeliverResult> {
    return this.events.deliverEvent({
      nodeRunId,
      eventKey: dto.eventKey,
      payload: dto.payload,
      attempt: dto.attempt,
      fencingToken: dto.fencingToken ?? null,
    });
  }
}
