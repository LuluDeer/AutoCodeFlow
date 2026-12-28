import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  DUTY_ACTION_TYPES,
  DUTY_EFFECTIVENESS_KPI_STATUSES,
  DUTY_INTERVAL_MAX,
  DUTY_INTERVAL_MIN,
  DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT,
  DUTY_NOOP_STEPDOWN_THRESHOLD_MAX,
  DUTY_PRECHECK_KINDS,
  DUTY_PRECHECK_MAX_TIMEOUT_MS,
  DUTY_PRECHECK_MIN_TIMEOUT_MS,
  DUTY_RUN_STATUSES,
  DUTY_SCOPE_TYPES,
  DUTY_TRIGGER_SOURCES,
  type DutyActionType,
  type DutyEffectivenessKpiStatus,
  type DutyPrecheckKind,
  type DutyScopeType,
  type DutyTriggerConditions,
} from "../employee-duty.constants";

/** charter 名称长度上限。 */
export const DUTY_NAME_MAX = 100;
/** 范围引用长度上限。 */
export const DUTY_SCOPE_REF_MAX = 128;
/** 技能标识长度上限（对齐 capabilities.key varchar(128)）。 */
export const DUTY_SKILL_KEY_MAX = 128;

/** 动作目标：通知接收人或技能目标（按动作类型取用对应字段）。 */
export class DutyActionTargetDto {
  @ApiPropertyOptional({
    type: Number,
    description: "通知接收人用户 ID",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  userId?: number;

  @ApiPropertyOptional({
    maxLength: DUTY_SCOPE_REF_MAX,
    description: "值班排班 ID",
  })
  @IsOptional()
  @IsString()
  @MaxLength(DUTY_SCOPE_REF_MAX)
  oncallScheduleId?: string;

  @ApiPropertyOptional({
    maxLength: DUTY_SKILL_KEY_MAX,
    description: "目标技能标识（capabilities.key）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(DUTY_SKILL_KEY_MAX)
  skillKey?: string;
}

/** 动作模板：通知 / 工单标题与摘要。 */
export class DutyActionTemplateDto {
  @ApiPropertyOptional({ maxLength: 128, description: "模板标题" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  title?: string;

  @ApiPropertyOptional({ maxLength: 255, description: "模板摘要" })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  summary?: string;
}

/** 动作策略：动作类型 + 目标 + 模板 + 透传参数。 */
export class DutyActionConfigDto {
  @ApiProperty({ enum: DUTY_ACTION_TYPES, description: "动作类型" })
  @IsIn([...DUTY_ACTION_TYPES])
  actionType: DutyActionType;

  @ApiPropertyOptional({
    type: DutyActionTargetDto,
    description: "动作目标",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DutyActionTargetDto)
  target?: DutyActionTargetDto;

  @ApiPropertyOptional({
    type: DutyActionTemplateDto,
    description: "动作模板",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DutyActionTemplateDto)
  template?: DutyActionTemplateDto;

  @ApiPropertyOptional({
    type: Object,
    description: "技能调用参数（JSON 对象）",
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}

/** 零 token 预检门控配置（仅管理员可配）。 */
export class DutyPrecheckConfigDto {
  @ApiProperty({
    enum: DUTY_PRECHECK_KINDS,
    description: "预检类型：http_health / backlog_threshold",
  })
  @IsIn([...DUTY_PRECHECK_KINDS])
  kind: DutyPrecheckKind;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "http_health 探测目标 HTTP(S) URL（经 SSRF 校验）",
  })
  @ValidateIf((dto: DutyPrecheckConfigDto) => dto.kind === "http_health")
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  url?: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 100000,
    description: "backlog_threshold 最大允许积压数（<= 阈值时零 token 放行）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  maxBacklog?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: DUTY_PRECHECK_MIN_TIMEOUT_MS,
    maximum: DUTY_PRECHECK_MAX_TIMEOUT_MS,
    description: "http_health 探测超时毫秒数（默认 3000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(DUTY_PRECHECK_MIN_TIMEOUT_MS)
  @Max(DUTY_PRECHECK_MAX_TIMEOUT_MS)
  timeoutMs?: number;
}

/** 缓存的巡检效能快照。 */
export class DutyEffectivenessSnapshotDto {
  @ApiProperty({ type: Number })
  patrolRounds: number;

  @ApiProperty({ type: Number })
  actionableCount: number;

  @ApiProperty({ type: Number })
  noopCount: number;

  @ApiProperty({ type: Number })
  actionableRate: number;

  @ApiProperty({ enum: DUTY_EFFECTIVENESS_KPI_STATUSES })
  kpiStatus: DutyEffectivenessKpiStatus;
}

/**
 * POST /employee-duty：新建值守职责 charter。
 *
 * `intervalMinutes` 5..1440；`actionConfig.actionType` 必须在动作词表内；
 * 非 `global_readonly` 范围必须带 `scopeRef`。
 */
export class CreateEmployeeDutyCharterDto {
  @ApiProperty({ maxLength: DUTY_NAME_MAX, description: "职责配置名称" })
  @IsString()
  @MinLength(1)
  @MaxLength(DUTY_NAME_MAX)
  name: string;

  @ApiProperty({ format: "uuid", description: "归属数字员工主键" })
  @IsUuidShape()
  employeeId: string;

  @ApiProperty({ enum: DUTY_SCOPE_TYPES, description: "职责范围类型" })
  @IsIn([...DUTY_SCOPE_TYPES])
  scopeType: DutyScopeType;

  @ApiPropertyOptional({
    maxLength: DUTY_SCOPE_REF_MAX,
    description: "范围引用：项目 / 技能 / 队列标识；全局只读范围留空",
  })
  @ValidateIf(
    (dto: CreateEmployeeDutyCharterDto) => dto.scopeType !== "global_readonly",
  )
  @IsString()
  @MaxLength(DUTY_SCOPE_REF_MAX)
  scopeRef?: string;

  @ApiProperty({
    type: Number,
    minimum: DUTY_INTERVAL_MIN,
    maximum: DUTY_INTERVAL_MAX,
    description: "巡检周期（分钟，5 到 1440）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(DUTY_INTERVAL_MIN)
  @Max(DUTY_INTERVAL_MAX)
  intervalMinutes: number;

  @ApiPropertyOptional({
    type: Object,
    description: "触发条件：关键词 / 事件类型 / 最低优先级（空对象 = 不约束）",
  })
  @IsOptional()
  @IsObject()
  triggerConditions?: DutyTriggerConditions;

  @ApiProperty({
    type: DutyActionConfigDto,
    description: "动作策略：动作类型 + 接收目标 + 模板参数",
  })
  @ValidateNested()
  @Type(() => DutyActionConfigDto)
  actionConfig: DutyActionConfigDto;

  @ApiPropertyOptional({
    type: Number,
    description: "冷却窗口（分钟），缺省 30",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  cooldownMinutes?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "每小时运行次数上限，缺省 10",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  maxRunsPerHour?: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "预算配额上限（单位计数，空 = 不限制）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetQuotaLimit?: number | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT,
    description: "单轮巡检最多创建的工作项数（0 = 只读巡检，缺省 3）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT)
  maxWorkItemsPerRound?: number;

  @ApiPropertyOptional({
    description: "是否启用无发现静默收口（NO_REPLY），缺省 false",
  })
  @IsOptional()
  @IsBoolean()
  quietReplyEnabled?: boolean;

  @ApiPropertyOptional({
    type: DutyPrecheckConfigDto,
    nullable: true,
    description: "零 token 预检门控配置（仅管理员可配）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @ValidateNested()
  @Type(() => DutyPrecheckConfigDto)
  precheckConfig?: DutyPrecheckConfigDto | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: DUTY_NOOP_STEPDOWN_THRESHOLD_MAX,
    description: "连续无发现自动降级/推荐降频阈值（0 = 关闭，缺省 10）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(DUTY_NOOP_STEPDOWN_THRESHOLD_MAX)
  noopStepdownThreshold?: number;

  @ApiPropertyOptional({ description: "是否启用，缺省 true" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /employee-duty/:id：部分更新，全部字段可选，必须带期望版本号做 CAS。 */
export class UpdateEmployeeDutyCharterDto {
  @ApiProperty({ type: Number, description: "当前配置版本号（CAS 比对）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({ maxLength: DUTY_NAME_MAX })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(DUTY_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ enum: DUTY_SCOPE_TYPES })
  @IsOptional()
  @IsIn([...DUTY_SCOPE_TYPES])
  scopeType?: DutyScopeType;

  @ApiPropertyOptional({ maxLength: DUTY_SCOPE_REF_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(DUTY_SCOPE_REF_MAX)
  scopeRef?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: DUTY_INTERVAL_MIN,
    maximum: DUTY_INTERVAL_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(DUTY_INTERVAL_MIN)
  @Max(DUTY_INTERVAL_MAX)
  intervalMinutes?: number;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  triggerConditions?: DutyTriggerConditions;

  @ApiPropertyOptional({ type: DutyActionConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DutyActionConfigDto)
  actionConfig?: DutyActionConfigDto;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  cooldownMinutes?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  maxRunsPerHour?: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetQuotaLimit?: number | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT)
  maxWorkItemsPerRound?: number;

  @ApiPropertyOptional({ description: "是否启用无发现静默收口（NO_REPLY）" })
  @IsOptional()
  @IsBoolean()
  quietReplyEnabled?: boolean;

  @ApiPropertyOptional({
    type: DutyPrecheckConfigDto,
    nullable: true,
    description: "零 token 预检门控配置（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @ValidateNested()
  @Type(() => DutyPrecheckConfigDto)
  precheckConfig?: DutyPrecheckConfigDto | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: DUTY_NOOP_STEPDOWN_THRESHOLD_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(DUTY_NOOP_STEPDOWN_THRESHOLD_MAX)
  noopStepdownThreshold?: number;

  @ApiPropertyOptional({
    description: "是否手动清零连续无发现计数（重置降级退避状态）",
  })
  @IsOptional()
  @IsBoolean()
  resetNoopCounter?: boolean;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** POST /employee-duty/:id/toggle：启停切换（带 CAS 版本号）。 */
export class ToggleCharterDto {
  @ApiProperty({ type: Number, description: "当前配置版本号（CAS 比对）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiProperty({ description: "目标启停状态" })
  @IsBoolean()
  enabled: boolean;
}

/** GET /employee-duty 列表过滤 + 分页。 */
export class ListChartersQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "按启停状态过滤" })
  @IsOptional()
  @Transform(({ value }) =>
    value === true || value === "true"
      ? true
      : value === false || value === "false"
        ? false
        : value,
  )
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ format: "uuid", description: "按归属数字员工过滤" })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;
}

/** GET /employee-duty/:id/runs 账本过滤 + 分页。 */
export class ListRunsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: DUTY_RUN_STATUSES,
    description: "按账本状态过滤",
  })
  @IsOptional()
  @IsIn([...DUTY_RUN_STATUSES])
  status?: (typeof DUTY_RUN_STATUSES)[number];
}

// ── 响应 DTO（OpenAPI schema 收口；字段对齐 service `toView` / `runView`） ──

/** 巡检账本响应体。 */
export class DutyRunResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  charterId: string;

  @ApiProperty({ enum: DUTY_RUN_STATUSES })
  status: (typeof DUTY_RUN_STATUSES)[number];

  @ApiProperty({ enum: DUTY_TRIGGER_SOURCES })
  triggerSource: (typeof DUTY_TRIGGER_SOURCES)[number];

  @ApiProperty({ type: Number })
  matchedCount: number;

  @ApiPropertyOptional({ nullable: true })
  summary: string | null;

  @ApiProperty({ type: Number })
  unitUsage: number;

  @ApiPropertyOptional({ nullable: true })
  error: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  startedAt: Date;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  finishedAt: Date | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 值守职责 charter 响应体。 */
export class DutyCharterResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ maxLength: DUTY_NAME_MAX })
  name: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ enum: DUTY_SCOPE_TYPES })
  scopeType: DutyScopeType;

  @ApiPropertyOptional({ maxLength: DUTY_SCOPE_REF_MAX, nullable: true })
  scopeRef: string | null;

  @ApiProperty({ type: Number })
  intervalMinutes: number;

  @ApiPropertyOptional({ type: Object })
  triggerConditions: DutyTriggerConditions;

  @ApiProperty({ type: DutyActionConfigDto })
  actionConfig: DutyActionConfigDto;

  @ApiProperty({ type: Number })
  cooldownMinutes: number;

  @ApiProperty({ type: Number })
  maxRunsPerHour: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  budgetQuotaLimit: number | null;

  @ApiProperty({ type: Number })
  maxWorkItemsPerRound: number;

  @ApiProperty({})
  quietReplyEnabled: boolean;

  @ApiPropertyOptional({ type: DutyPrecheckConfigDto, nullable: true })
  precheckConfig: DutyPrecheckConfigDto | null;

  @ApiProperty({ type: Number })
  consecutiveNoopRuns: number;

  @ApiProperty({ type: Number })
  noopStepdownThreshold: number;

  @ApiPropertyOptional({ type: DutyEffectivenessSnapshotDto, nullable: true })
  lastEffectiveness: DutyEffectivenessSnapshotDto | null;

  @ApiProperty({})
  enabled: boolean;

  @ApiProperty({ type: Number })
  version: number;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  lastRunAt: Date | null;

  @ApiProperty({ type: Number })
  createdBy: number;

  @ApiProperty({ type: Number })
  updatedBy: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 详情响应体：charter 本体 + 最近账本摘要。 */
export class DutyCharterDetailDto extends DutyCharterResponseDto {
  @ApiProperty({ type: [DutyRunResponseDto] })
  recentRuns: DutyRunResponseDto[];
}

/** 手动 / 定时触发结果响应体。 */
export class DutyRunOutcomeDto {
  @ApiProperty({})
  claimed: boolean;

  @ApiPropertyOptional({ type: DutyRunResponseDto, nullable: true })
  run: DutyRunResponseDto | null;
}

/** charter 列表信封：`{ items, total, page, pageSize }`。 */
export class DutyCharterListDto {
  @ApiProperty({ type: [DutyCharterResponseDto] })
  items: DutyCharterResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 账本列表信封：`{ items, total, page, pageSize }`。 */
export class DutyRunListDto {
  @ApiProperty({ type: [DutyRunResponseDto] })
  items: DutyRunResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

// ── 职责重叠检测 & 巡检效能汇总 DTO ────────────────────────────────────────────

/** POST /employee-duty/check-overlap：草稿/编辑态职责重叠检测请求。 */
export class CheckDutyOverlapDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "编辑存量 charter 时传入自身 ID 以排除自匹配",
  })
  @IsOptional()
  @IsUuidShape()
  excludeCharterId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "归属数字员工 ID（可选）",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiProperty({ enum: DUTY_SCOPE_TYPES, description: "职责范围类型" })
  @IsIn([...DUTY_SCOPE_TYPES])
  scopeType: DutyScopeType;

  @ApiPropertyOptional({ maxLength: DUTY_SCOPE_REF_MAX, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(DUTY_SCOPE_REF_MAX)
  scopeRef?: string | null;

  @ApiPropertyOptional({ maxLength: DUTY_NAME_MAX, description: "职责名称" })
  @IsOptional()
  @IsString()
  @MaxLength(DUTY_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: 200, description: "职责标题/模板标题" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: "职责描述/巡检目标说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: "文本形式触发条件（与 triggerConditions 合并参与匹配）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  triggerCondition?: string;

  @ApiPropertyOptional({
    type: Object,
    description: "结构化触发条件（keywords / eventTypes / minPriority）",
  })
  @IsOptional()
  @IsObject()
  triggerConditions?: DutyTriggerConditions;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0.1,
    maximum: 1,
    description: "相似度预警阈值（默认 0.35）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(1)
  threshold?: number;

  @ApiPropertyOptional({
    description: "是否纳入已停用的 charter 进行比对，默认 false",
  })
  @IsOptional()
  @IsBoolean()
  includeDisabled?: boolean;
}

/** 单个职责重叠候选条目。 */
export class DutyOverlapMatchDto {
  @ApiProperty({ format: "uuid" })
  charterId: string;

  @ApiProperty()
  charterName: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ enum: DUTY_SCOPE_TYPES })
  scopeType: DutyScopeType;

  @ApiPropertyOptional({ nullable: true })
  scopeRef: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ type: Number })
  score: number;

  @ApiProperty({ type: Number })
  tokenJaccard: number;

  @ApiProperty({ type: Number })
  bigramJaccard: number;

  @ApiProperty()
  scopeOverlap: boolean;

  @ApiProperty({ type: [String] })
  matchedKeywords: string[];

  @ApiProperty({ type: [String] })
  reasons: string[];
}

/** POST /employee-duty/check-overlap 响应体（仅预警，不硬拦截）。 */
export class CheckDutyOverlapResponseDto {
  @ApiProperty()
  hasOverlap: boolean;

  @ApiProperty({ type: Number })
  threshold: number;

  @ApiProperty({ type: [DutyOverlapMatchDto] })
  candidates: DutyOverlapMatchDto[];
}

/** GET /employee-duty/effectiveness 查询过滤。 */
export class DutyEffectivenessQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按归属数字员工过滤" })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({ description: "按启停状态过滤" })
  @IsOptional()
  @Transform(({ value }) =>
    value === true || value === "true"
      ? true
      : value === false || value === "false"
        ? false
        : value,
  )
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 90,
    description: "统计时间窗（天），默认 30",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  windowDays?: number;
}

/** 单本 charter 的效能指标明细。 */
export class DutyCharterEffectivenessItemDto {
  @ApiProperty({ format: "uuid" })
  charterId: string;

  @ApiProperty()
  charterName: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ enum: DUTY_SCOPE_TYPES })
  scopeType: DutyScopeType;

  @ApiPropertyOptional({ nullable: true })
  scopeRef: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ type: Number })
  patrolRounds: number;

  @ApiProperty({ type: Number })
  actionableCount: number;

  @ApiProperty({ type: Number })
  noopCount: number;

  @ApiProperty({ type: Number })
  actionableRate: number;

  @ApiProperty({ type: Number })
  consecutiveNoopRuns: number;

  @ApiProperty({ type: Number })
  noopStepdownThreshold: number;

  @ApiProperty()
  stepdownRecommended: boolean;

  @ApiProperty({ enum: DUTY_EFFECTIVENESS_KPI_STATUSES })
  kpiStatus: DutyEffectivenessKpiStatus;

  @ApiProperty({ type: Number })
  duplicateRiskCount: number;

  @ApiProperty({ type: Number })
  maxWorkItemsPerRound: number;

  @ApiProperty()
  quietReplyEnabled: boolean;

  @ApiProperty()
  hasPrecheck: boolean;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  lastRunAt: Date | null;
}

/** GET /employee-duty/effectiveness 汇总响应体。 */
export class DutyEffectivenessSummaryDto {
  @ApiProperty({ type: Number })
  totalCharters: number;

  @ApiProperty({ type: Number })
  enabledCharters: number;

  @ApiProperty({ type: Number })
  patrolRounds: number;

  @ApiProperty({ type: Number })
  actionableCount: number;

  @ApiProperty({ type: Number })
  noopCount: number;

  @ApiProperty({ type: Number })
  actionableRate: number;

  @ApiProperty({ type: Number })
  consecutiveNoopRuns: number;

  @ApiProperty({ type: Boolean })
  stepdownRecommended: boolean;

  @ApiProperty({ type: Number })
  stepdownRecommendedCount: number;

  @ApiProperty({ type: Number })
  duplicateRiskCount: number;

  @ApiProperty({ type: Number })
  windowDays: number;

  @ApiProperty({ type: [DutyCharterEffectivenessItemDto] })
  items: DutyCharterEffectivenessItemDto[];
}
