import { Type } from "class-transformer";
import {
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { A2A_LIMITS } from "../a2a.constants";
import type { A2aTaskState } from "../a2a-state.util";

/**
 * A2A 对外协议 DTO（R38 · P0-1 / P0-3）。
 *
 * ## 纪律：这里只放**对外承诺**的字段
 *
 * 每个字段一旦发布就是兼容性负担，故刻意**不收**这些：
 *   · `callback`（webhook）—— 订阅属 P0-2 切片，本轮收了也送不出去，等于
 *     对外撒谎；卡片里显式声明 `delivery.webhook=false` 与原因；
 *   · `budget` —— 预算预留走 `work_item.budget_reservation_id`，与预算分配的
 *     联动尚未对外定义，收了只能忽略；
 *   · 任何内部 id（`employeeVersionId` / `threadId` 等）作**入参**：模型/调用方
 *     不得指定内部实现细节，它们只出现在响应的 `internal` 段供排查。
 *
 * ## `target` 为什么是「二选一」而不是两个平铺字段
 *
 * `{employeeId}` 与 `{skill}` 是两种**解析意图**：前者指名道姓，后者按能力找
 * 唯一具备者。平铺会让「两个都给」变成需要额外解释的暧昧状态；嵌套对象 +
 * 服务层显式判定，错误信息才能说清「你给了两个，请只给一个」。
 */
export class A2aTaskTargetDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "目标员工 id（与 skill 二选一）",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    maxLength: A2A_LIMITS.skillMaxLength,
    description:
      "目标能力键（Capability.key，与 employeeId 二选一）；必须由**唯一**已发布员工具备，否则拒绝",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(A2A_LIMITS.skillMaxLength)
  skill?: string;
}

export class A2aCreateTaskRequestDto {
  @ApiProperty({ type: A2aTaskTargetDto, description: "派工目标（二选一）" })
  @IsDefined()
  @ValidateNested()
  @Type(() => A2aTaskTargetDto)
  target: A2aTaskTargetDto;

  @ApiProperty({
    maxLength: A2A_LIMITS.objectiveMaxLength,
    description: "这次要干的活（自然语言，≤4000 字）；原样作为会话首条指令",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(A2A_LIMITS.objectiveMaxLength)
  objective: string;

  @ApiPropertyOptional({
    type: Object,
    description:
      "结构化输入（可选，序列化后 ≤32KB）；不进指令文本，只落工作项验收条件",
  })
  @IsOptional()
  @IsObject()
  inputs?: Record<string, unknown>;

  @ApiProperty({
    maxLength: A2A_LIMITS.idempotencyKeyMaxLength,
    description:
      "幂等键（必填）：同一凭据 + 同一键只产生一条任务；同键不同体 → 409",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(A2A_LIMITS.idempotencyKeyMaxLength)
  idempotencyKey: string;

  @ApiPropertyOptional({
    minimum: A2A_LIMITS.slaMinMs,
    maximum: A2A_LIMITS.slaMaxMs,
    description:
      "任务级 SLA（毫秒，可选）；落 work_item.sla_at，用于「升级给人」时的可观测时限",
  })
  @IsOptional()
  @IsInt()
  @Min(A2A_LIMITS.slaMinMs)
  @Max(A2A_LIMITS.slaMaxMs)
  slaMs?: number;

  @ApiPropertyOptional({
    maxLength: 500,
    description:
      "出站回调地址（可选，http/https）；任务进入终态时向该地址签名投递事件；不传则本轮零行为变化",
  })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  callbackUrl?: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "回调 HMAC 签名密钥（可选）；不传则由平台生成随机 24 字节密钥，密文落库，明文不回传",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  callbackSecret?: string;
}

/** 句柄内部映射（排查用；对外承诺**不含**这些字段的语义）。 */
export class A2aTaskInternalRefsDto {
  @ApiProperty({ description: "工作项 id（work_item.id）" })
  workItemId: string;

  @ApiPropertyOptional({
    description: "承载执行的 agent 会话 id（未派发时为 null）",
  })
  agentSessionId: string | null;

  @ApiPropertyOptional({ description: "会话锚点线程 id" })
  agentThreadId: string | null;

  @ApiProperty({ description: "触发谱系 id（ADR-048 correlation_id 口径）" })
  correlationId: string;
}

export class A2aCreateTaskResponseDto {
  @ApiProperty({ description: "任务句柄 id（uuid）" })
  taskId: string;

  @ApiProperty({ description: "对外状态（work_item 八态词表）" })
  state: A2aTaskState;

  @ApiProperty({
    description: "状态原因（机器可读，可能为 null）",
    nullable: true,
  })
  stateReason: string | null;

  @ApiProperty({ description: "轮询地址" })
  pollUrl: string;

  @ApiProperty({ description: "取消地址" })
  cancelUrl: string;

  @ApiProperty({ description: "受理时间（ISO8601）" })
  createdAt: string;

  @ApiProperty({
    description: "true = 命中同一幂等键，本次未新建任何行（重放既有句柄）",
  })
  deduplicated: boolean;
}

export class A2aTaskStatusResponseDto {
  @ApiProperty({ description: "任务句柄 id" })
  taskId: string;

  @ApiProperty({ description: "对外状态（八态词表，含 blocked / escalated）" })
  state: A2aTaskState;

  @ApiProperty({
    description:
      "状态原因（机器可读）：waiting_human_approval / budget_exceeded / cancelled / dispatch_failed:*",
    nullable: true,
  })
  stateReason: string | null;

  @ApiProperty({
    description:
      "是否终态：成功、失败、已取消三种为 true；终态后调用方应停止轮询（升级后待人处理不算终态）",
  })
  terminal: boolean;

  @ApiProperty({
    description: "任务级 SLA（ISO8601，可能为 null）",
    nullable: true,
  })
  slaAt: string | null;

  @ApiProperty({
    description: "升级给的具体人（v1 恒为 null：升级对象在内部审批单上）",
    nullable: true,
  })
  escalatedTo: string | null;

  @ApiProperty({
    description: "执行输出（终态后从 agent 会话取 summary/result；否则 null）",
    nullable: true,
    type: Object,
  })
  outputs: Record<string, unknown> | null;

  @ApiProperty({ description: "受理时间（ISO8601）" })
  createdAt: string;

  @ApiProperty({ description: "最后更新时间（ISO8601）" })
  updatedAt: string;

  @ApiProperty({
    type: A2aTaskInternalRefsDto,
    description: "内部映射（排查用）",
  })
  internal: A2aTaskInternalRefsDto;
}

export class A2aCancelTaskRequestDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "取消原因（可选，落审计与工作项 failed 原因）",
  })
  @IsOptional()
  @IsString()
  @MinLength(0)
  @MaxLength(200)
  reason?: string;
}

export class A2aCancelTaskResponseDto {
  @ApiProperty({ description: "任务句柄 id" })
  taskId: string;

  @ApiProperty({ description: "取消后的对外状态" })
  state: A2aTaskState;

  @ApiProperty({
    description:
      "true = 本次真的改变了状态；false = 已是终态（幂等返回，未重复写）",
  })
  cancelled: boolean;

  @ApiProperty({ description: "最后更新时间（ISO8601）" })
  updatedAt: string;
}

/** 员工能力卡（P0-3）：只列 `E ∩ G` 的 `Capability.key` + 业务标签。 */
export class A2aAgentSkillDto {
  @ApiProperty({
    description: "能力键（Capability.key，业务语义，不是底层工具名）",
  })
  key: string;

  @ApiProperty({ description: "能力标签（给人读）" })
  label: string;
}

export class A2aAgentCardDto {
  @ApiProperty({ description: "员工 id" })
  employeeId: string;

  @ApiProperty({ description: "员工名" })
  name: string;

  @ApiProperty({ description: "岗位标题", nullable: true })
  title: string | null;

  @ApiProperty({
    description: "岗位描述（取当前已发布版本的 persona_prompt 首段）",
    nullable: true,
  })
  description: string | null;

  @ApiProperty({ description: "已发布版本号" })
  version: number;

  @ApiProperty({ type: [A2aAgentSkillDto], description: "能力清单（E ∩ G）" })
  capabilities: A2aAgentSkillDto[];

  @ApiProperty({
    type: "object",
    description: "限额（来自调用方 grant 的 quota；未配置的项为 null）",
    additionalProperties: true,
  })
  limits: Record<string, number | null>;

  @ApiProperty({ description: "协议版本" })
  protocolVersion: string;
}

export class A2aDiscoveryCardDto {
  @ApiProperty({ description: "本实例实现的协议版本" })
  protocolVersion: string;

  @ApiProperty({ type: [String], description: "支持的版本集合" })
  supportedProtocolVersions: string[];

  @ApiProperty({ description: "实例标识（不做组织枚举）" })
  service: { name: string; description: string };

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "调用入口（只有对外承诺的这几条，不含内部路由）",
  })
  endpoints: Record<string, string>;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "认证方案（仅 acf_ API Key + 扩展域词表）",
  })
  authSchemes: unknown;

  @ApiProperty({ description: "回调事件信封版本" })
  eventEnvelopeVersion: number;

  @ApiProperty({ type: [String], description: "支持的对外操作（稳定词）" })
  operations: string[];

  @ApiProperty({ type: [String], description: "任务状态词表（八态）" })
  states: string[];

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "结果获取方式与当前可用性（明确声明未实现的部分）",
  })
  delivery: Record<string, unknown>;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "稳定错误语义表（code → retryable）",
  })
  errors: Record<string, { status: number; retryable: boolean }>;
}
