import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import type {
  EmployeeDecision,
  EmployeeDecisionDecidedBy,
  EmployeeDecisionKind,
  EmployeeDecisionOption,
  EmployeeDecisionPayload,
  EmployeeDecisionStatus,
} from "../../entities/employee-decision.entity";

/** 响应内嵌：候选项（key / label / impact）。 */
export class EmployeeDecisionOptionDto implements EmployeeDecisionOption {
  @ApiProperty({
    description: "选项 key（resolve/override 用它在 options 内定位）",
  })
  @IsString()
  @IsNotEmpty()
  key: string;

  @ApiProperty({ description: "人类可读的选项标题" })
  @IsString()
  @IsNotEmpty()
  label: string;

  @ApiProperty({ description: "该选项的影响说明" })
  @IsString()
  impact: string;
}

/**
 * GET /api/employee-decisions 查询参数。
 *
 * `employeeId` / `cloneId` 是服务端归属键，**不接受模型/客户端注入**：
 * 列表接口是 ADMIN 读面，过滤条件只用于收窄结果。
 */
export class EmployeeDecisionListQueryDto {
  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsString()
  employeeId?: string;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsString()
  cloneId?: string;

  @ApiPropertyOptional({
    enum: ["proposed", "decided", "applied", "superseded"],
  })
  @IsOptional()
  @IsIn(["proposed", "decided", "applied", "superseded"])
  status?: EmployeeDecisionStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number = 20;
}

/** POST /api/employee-decisions/:id/resolve|override 的请求体。 */
export class ResolveEmployeeDecisionDto {
  @ApiProperty({ description: "必须等于 options[].key 之一" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  chosen: string;

  @ApiProperty({ description: "裁决理由（必填，空白串按非法处理）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  rationale: string;
}

/** 冻结的单条响应形状（任务书 §3.2 + 用户契约）。 */
export class EmployeeDecisionResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true, type: String })
  cloneId: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true, type: String })
  threadId: string | null;

  @ApiProperty({ enum: ["fact", "strategy"] })
  kind: EmployeeDecisionKind;

  @ApiProperty({
    description: "业务对象类型（customer / order / ticket / custom …）",
  })
  subjectType: string;

  @ApiProperty({ description: "业务对象 id（字符串，非 uuid 也可）" })
  subjectId: string;

  @ApiProperty({ description: "需要裁决的问题" })
  question: string;

  @ApiProperty({ type: [EmployeeDecisionOptionDto] })
  options: EmployeeDecisionOptionDto[];

  @ApiProperty({
    type: [String],
    description: "双方证据（工具可选入参，缺省 []）",
  })
  evidence: string[];

  @ApiPropertyOptional({ nullable: true, type: String })
  chosen: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  rationale: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  policyVersion: string | null;

  @ApiProperty({ enum: ["proposed", "decided", "applied", "superseded"] })
  status: EmployeeDecisionStatus;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    enum: ["brain", "human", "manager"],
  })
  decidedBy: EmployeeDecisionDecidedBy | null;

  @ApiProperty({ description: "true = AI 失败/置信不足/红档，只能人工收敛" })
  needsHuman: boolean;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  slaAt: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  decidedAt: string | null;
}

/** 列表信封：与工位/授权等既有读面同款四键。 */
export class EmployeeDecisionListDto {
  @ApiProperty({ type: [EmployeeDecisionResponseDto] })
  data: EmployeeDecisionResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/**
 * `options` jsonb 列 → 两个纯数组。
 *
 * 纯数组（§2.2 原形状）视为 `evidence: []`；`{v:1,options,evidence}` 信封按
 * 类型收窄后展开。畸形值 fail-closed 为空数组，绝不把对象当成 options 行返回。
 */
export function normalizeDecisionPayload(
  raw: EmployeeDecision["options"] | unknown,
): { options: EmployeeDecisionOption[]; evidence: string[] } {
  if (Array.isArray(raw)) {
    return {
      options: raw.filter(
        (v): v is EmployeeDecisionOption =>
          Boolean(v) &&
          typeof v === "object" &&
          typeof (v as EmployeeDecisionOption).key === "string",
      ),
      evidence: [],
    };
  }
  if (raw && typeof raw === "object") {
    const envelope = raw as Partial<EmployeeDecisionPayload>;
    if (envelope.v === 1 && Array.isArray(envelope.options)) {
      return {
        options: envelope.options.filter(
          (v): v is EmployeeDecisionOption =>
            Boolean(v) &&
            typeof v === "object" &&
            typeof (v as EmployeeDecisionOption).key === "string",
        ),
        evidence: Array.isArray(envelope.evidence)
          ? envelope.evidence.filter((v): v is string => typeof v === "string")
          : [],
      };
    }
  }
  return { options: [], evidence: [] };
}

const iso = (value: Date | string | null | undefined): string | null =>
  value == null
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);

/** 实体 → 冻结响应形状（日期统一 ISO 字符串，避免不同序列化配置漂移）。 */
export function toEmployeeDecisionDto(
  entity: EmployeeDecision,
): EmployeeDecisionResponseDto {
  const { options, evidence } = normalizeDecisionPayload(entity.options);
  return {
    id: entity.id,
    employeeId: entity.employeeId,
    cloneId: entity.cloneId ?? null,
    threadId: entity.threadId ?? null,
    kind: entity.kind,
    subjectType: entity.subjectType,
    subjectId: entity.subjectId,
    question: entity.question,
    options,
    evidence,
    chosen: entity.chosen ?? null,
    rationale: entity.rationale ?? null,
    policyVersion: entity.policyVersion ?? null,
    status: entity.status,
    decidedBy: entity.decidedBy ?? null,
    needsHuman: Boolean(entity.needsHuman),
    slaAt: iso(entity.slaAt),
    createdAt: iso(entity.createdAt) ?? "",
    decidedAt: iso(entity.decidedAt),
  };
}
