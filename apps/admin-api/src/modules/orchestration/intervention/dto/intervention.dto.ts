import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/** ADR-053 · 人工干预的统一入参/出参；鉴权主体只从 JWT 上下文进入 service。 */

export interface InterventionActor {
  userId: number;
  role: string;
  employeeId?: string | null;
  username?: string;
}

export interface InterventionInput {
  runId?: string;
  nodeRunId?: string;
  reason: string;
  idempotencyKey: string;
  actor: InterventionActor;
  expectedFencingToken?: string | number | null;
  toEmployeeId?: string;
  toCloneId?: string | null;
}

export interface InterventionHandle {
  id: string;
  runId: string;
  nodeRunId: string;
  action: "pause" | "resume" | "retry" | "reassign" | "takeover" | "cancel";
  beforeState: string;
  afterState: string;
  actorUserId: number;
  actorEmployeeId: string | null;
  fromEmployeeId: string | null;
  toEmployeeId: string | null;
  reason: string;
  idempotencyKey: string;
  spanId: string;
  fencingToken: string | null;
  attempt: number;
  idempotent: boolean;
  /** resume：条件重算后的分支归属（resumed=待继续，skipped=已收敛不重复派发）。 */
  branches?: { resumed: string[]; skipped: string[] };
  /** cancel：本次真正被取消的 fork 子树节点（不含已有终态的行）。 */
  cancelledBranches?: string[];
  /** cancel：成功释放的预算预留金额（十进制字符串，按行记）。 */
  releasedRu?: string[];
  /** cancel：本次被条件写为 cancelled 的 agent_run 行 id。 */
  cancelledAgentRuns?: string[];
  /** cancel：本次释放的 resource_lease 行 id（按 holderRunId 查）。 */
  releasedLeaseIds?: string[];
}

export class InterventionBodyDto {
  @ApiPropertyOptional({
    description: "run id；节点路由可省略，由 nodeRunId 反查",
  })
  @IsOptional()
  @IsString()
  runId?: string;

  @ApiPropertyOptional({
    description: "节点实例 id；省略时取 run 内首个在途节点",
  })
  @IsOptional()
  @IsString()
  nodeRunId?: string;

  @ApiProperty({ description: "干预理由（必填，审计留痕）" })
  @IsString()
  @MaxLength(2000)
  reason: string;

  @ApiProperty({
    description: "同一键重复提交返回原干预行，不产生第二行副作用",
  })
  @IsString()
  @MaxLength(256)
  idempotencyKey: string;

  @ApiPropertyOptional({
    description: "旧 holder 的 fencing token（接管/重试/改派必填）",
  })
  @IsOptional()
  expectedFencingToken?: string;
}

export class ReassignBodyDto extends InterventionBodyDto {
  @ApiProperty({ description: "目标员工 id（不得跨级提权）" })
  @IsString()
  toEmployeeId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  toCloneId?: string | null;
}

/** JWT 请求上下文的窄面；controller 不信任 body 传入的 actor。 */
export interface AuthenticatedRequest {
  user?: {
    id?: number;
    username?: string;
    employeeId?: string | null;
    role?: string;
  };
}

export function actorOf(req: AuthenticatedRequest): InterventionActor {
  const user = req?.user ?? {};
  return {
    userId: typeof user.id === "number" ? user.id : Number.NaN,
    role: typeof user.role === "string" ? user.role : "",
    employeeId: typeof user.employeeId === "string" ? user.employeeId : null,
    username: typeof user.username === "string" ? user.username : undefined,
  };
}

export function isActorUserId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
