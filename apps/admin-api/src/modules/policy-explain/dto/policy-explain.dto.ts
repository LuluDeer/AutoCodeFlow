import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  AGENT_SESSION_KINDS,
  type AgentSessionKind,
} from "../../agent/entities/agent-session.entity";

/**
 * 统一多层策略溯源诊断（Policy Explain）核心领域常量与 DTO。
 *
 * 零数据库迁移、零写副作用：仅用于管理员只读排障，一次性贯穿全部 7 层
 * 运行时治理防线并定位「究竟哪一层拦截了本次请求」以及「去哪个管理页修复」。
 */

export const POLICY_EXPLAIN_VERDICTS = [
  "allow",
  "require_approval",
  "deny",
] as const;
export type PolicyExplainVerdict = (typeof POLICY_EXPLAIN_VERDICTS)[number];

export const POLICY_LAYER_TRACE_VERDICTS = [
  "allow",
  "require_approval",
  "deny",
  "skipped",
  "unavailable",
] as const;
export type PolicyLayerTraceVerdict =
  (typeof POLICY_LAYER_TRACE_VERDICTS)[number];

export const POLICY_LAYER_KEYS = [
  "kill_switch",
  "hard_boundary",
  "tool_permission",
  "sandbox_policy",
  "executor_network_policy",
  "content_guardrails",
  "durable_approval",
] as const;
export type PolicyLayerKey = (typeof POLICY_LAYER_KEYS)[number];

export const POLICY_DECIDING_LAYERS = [
  ...POLICY_LAYER_KEYS,
  "default_allow",
] as const;
export type PolicyDecidingLayer = (typeof POLICY_DECIDING_LAYERS)[number];

export const POLICY_FILE_ACCESS_MODES = ["read", "write"] as const;
export type PolicyFileAccessMode = (typeof POLICY_FILE_ACCESS_MODES)[number];

export const POLICY_GUARDRAIL_DIRECTIONS = ["input", "output"] as const;
export type PolicyGuardrailDirection =
  (typeof POLICY_GUARDRAIL_DIRECTIONS)[number];

/** 策略溯源诊断请求载荷（全部字段可选，支持局部场景或完整会话模拟）。 */
export class PolicyExplainRequestDto {
  @ApiPropertyOptional({
    description:
      "Agent 会话 ID（UUID 时将只读加载会话 kind / scope / context 上下文）",
    example: "00000000-0000-0000-0000-000000000001",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;

  @ApiPropertyOptional({
    description: "数字员工 ID（用于匹配员工审批策略、工具权限与沙箱交集）",
    example: "00000000-0000-0000-0000-000000000002",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  employeeId?: string;

  @ApiPropertyOptional({
    description:
      "项目 ID（用于匹配项目级熔断开关、工具权限、沙箱与持久化审批）",
    example: "00000000-0000-0000-0000-000000000003",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  projectId?: string;

  @ApiPropertyOptional({
    description: "执行器 ID（用于评估执行器出网策略覆盖）",
    example: "exec-prod-01",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  executorId?: string;

  @ApiPropertyOptional({
    description: "待诊断工具名称（内置 Agent 工具名或外部 MCP 远端工具名）",
    example: "trigger_task",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  toolName?: string;

  @ApiPropertyOptional({
    description: "外部 MCP 服务器 ID（提供时将只读校验其启用状态与目标主机）",
    example: "00000000-0000-0000-0000-000000000004",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  mcpServerId?: string;

  @ApiPropertyOptional({
    description: "待诊断的命令字符串（用于破坏性命令模式与沙箱命令黑名单检查）",
    example: "git status",
    maxLength: 16384,
  })
  @IsOptional()
  @IsString()
  @MaxLength(16384)
  command?: string;

  @ApiPropertyOptional({
    description:
      "待诊断的文件路径（用于路径穿越、敏感路径与沙箱读写白名单检查）",
    example: "/workspace/app/index.ts",
    maxLength: 2048,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  filePath?: string;

  @ApiPropertyOptional({
    description:
      "待诊断的目标主机或 URL（用于沙箱网络模式与执行器出网策略检查）",
    example: "api.github.com",
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  targetHost?: string;

  @ApiPropertyOptional({
    description: "样本输出/输入文本（提供时触发内容护栏只读评估，绝不落库）",
    example: "Deployment finished for project demo.",
    maxLength: 65536,
  })
  @IsOptional()
  @IsString()
  @MaxLength(65536)
  sampleOutputText?: string;

  @ApiPropertyOptional({
    enum: AGENT_SESSION_KINDS,
    description:
      "可选：显式指定模拟会话类型（未传且未加载真实会话时，按是否带 employeeId 推断）",
  })
  @IsOptional()
  @IsIn(AGENT_SESSION_KINDS)
  sessionKind?: AgentSessionKind;

  @ApiPropertyOptional({
    description:
      "可选：附加工具参数对象（用于边界参数扫描、权限匹配与持久化审批摘要）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  toolArgs?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: POLICY_FILE_ACCESS_MODES,
    description:
      "可选：filePath 的访问方向（read / write），省略时按工具分级自动推断",
  })
  @IsOptional()
  @IsIn(POLICY_FILE_ACCESS_MODES)
  fileAccessMode?: PolicyFileAccessMode;

  @ApiPropertyOptional({
    description: "可选：能力 ID（用于沙箱策略 capability 作用域交集解析）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  capabilityId?: string;

  @ApiPropertyOptional({
    enum: POLICY_GUARDRAIL_DIRECTIONS,
    description: "可选：sampleOutputText 的护栏评估方向（默认 output）",
    default: "output",
  })
  @IsOptional()
  @IsIn(POLICY_GUARDRAIL_DIRECTIONS)
  guardrailDirection?: PolicyGuardrailDirection;
}

/** 单层治理策略诊断轨迹项。 */
export class PolicyLayerTraceItemDto {
  @ApiProperty({
    enum: POLICY_LAYER_KEYS,
    description: "治理层唯一标识键",
  })
  layerKey: PolicyLayerKey;

  @ApiProperty({
    description: "运行时优先级序号（1 最高，7 最低）",
    example: 1,
  })
  precedence: number;

  @ApiProperty({
    description: "治理层展示名称",
    example: "全局 / 项目熔断开关（Kill-Switch）",
  })
  layerName: string;

  @ApiProperty({
    enum: POLICY_LAYER_TRACE_VERDICTS,
    description: "该层独立判定结果",
  })
  verdict: PolicyLayerTraceVerdict;

  @ApiProperty({
    description: "该层对当前诊断输入是否适用",
  })
  applicable: boolean;

  @ApiProperty({
    description: "该层是否为最终裁决决定层",
  })
  decided: boolean;

  @ApiProperty({
    description: "可读的裁决原因或跳过原因",
  })
  reason: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "命中的规则标识、策略名或边界原因码",
  })
  matchedRule: string | null;

  @ApiProperty({
    type: Object,
    description: "该层脱敏后的结构化诊断证据（绝不含明文密钥或完整证书）",
  })
  evidence: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "关联的管理后台修复路由（如有）",
  })
  fixItRoute: string | null;
}

/** 可点击跳转的管理后台修复指引项。 */
export class PolicyFixItHintDto {
  @ApiProperty({
    description: "修复操作标题",
    example: "调整沙箱安全策略",
  })
  label: string;

  @ApiProperty({
    description: "管理前端路由路径",
    example: "/sandbox-policies",
  })
  route: string;

  @ApiProperty({
    description: "具体修复建议说明",
  })
  detail: string;

  @ApiPropertyOptional({
    enum: POLICY_LAYER_KEYS,
    description: "产生该修复建议的治理层键",
  })
  layerKey?: PolicyLayerKey;
}

/** 诊断过程实际解析得到的上下文快照（只读投影）。 */
export class PolicyExplainResolvedContextDto {
  @ApiProperty({ nullable: true, type: String })
  sessionId: string | null;

  @ApiProperty({ description: "是否从数据库只读加载到了真实 AgentSession" })
  sessionFound: boolean;

  @ApiProperty({ description: "生效的会话类型" })
  sessionKind: string;

  @ApiProperty({ description: "是否属于子代理会话（受跨会话持久化审批限制）" })
  isSubagent: boolean;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeVersionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  projectId: string | null;

  @ApiProperty({ nullable: true, type: String })
  capabilityId: string | null;

  @ApiProperty({ nullable: true, type: String })
  executorId: string | null;

  @ApiProperty({ nullable: true, type: String })
  toolName: string | null;

  @ApiProperty({ nullable: true, type: String })
  effectiveToolName: string | null;

  @ApiProperty({ nullable: true, type: String })
  toolTier: string | null;

  @ApiProperty({ nullable: true, type: String })
  mcpServerId: string | null;

  @ApiProperty({ nullable: true, type: String })
  mcpServerName: string | null;

  @ApiProperty({ nullable: true, type: String })
  targetHost: string | null;
}

/** 统一多层策略溯源诊断响应。 */
export class PolicyExplainResponseDto {
  @ApiProperty({
    enum: POLICY_EXPLAIN_VERDICTS,
    description: "跨全部 7 层治理策略按运行时优先级合成后的最终生效裁决",
  })
  effectiveVerdict: PolicyExplainVerdict;

  @ApiProperty({
    enum: POLICY_DECIDING_LAYERS,
    description: "做出最终裁决的治理层标识键（全部通过时为 default_allow）",
  })
  decidingLayer: PolicyDecidingLayer;

  @ApiProperty({
    description: "一句话核心诊断结论（指出决定层、命中规则与影响）",
  })
  summary: string;

  @ApiProperty({
    type: [PolicyLayerTraceItemDto],
    description: "按运行时严格优先级（1→7）排列的全链路各层诊断轨迹",
  })
  trace: PolicyLayerTraceItemDto[];

  @ApiProperty({
    type: [PolicyFixItHintDto],
    description: "按优先级去重整理的管理后台一键修复指引",
  })
  fixItHints: PolicyFixItHintDto[];

  @ApiProperty({
    type: PolicyExplainResolvedContextDto,
    description: "实际参与求值的只读上下文解析快照",
  })
  resolvedContext: PolicyExplainResolvedContextDto;

  @ApiProperty({
    description: "诊断执行时间（ISO 8601）",
  })
  evaluatedAt: string;
}

/** 治理层目录项（供 GET /governance/policy-explain/layers 返回）。 */
export class PolicyLayerCatalogItemDto {
  @ApiProperty({ description: "运行时求值优先级（1 最高）" })
  precedence: number;

  @ApiProperty({ enum: POLICY_LAYER_KEYS })
  layerKey: PolicyLayerKey;

  @ApiProperty({ description: "治理层名称" })
  name: string;

  @ApiProperty({ description: "底层负责评估的服务类名" })
  serviceName: string;

  @ApiProperty({
    description: "覆盖语义（如不可覆盖、仅可放宽默认写审批、满足人工审批等）",
  })
  overrideBehavior: string;

  @ApiProperty({ description: "治理层职责与运行机制说明" })
  description: string;

  @ApiProperty({
    type: [String],
    description: "该层消费的关键输入字段",
  })
  evaluatesInputs: string[];

  @ApiProperty({ description: "对应的管理后台配置页路由" })
  adminRoute: string;

  @ApiProperty({
    description: "当前进程容器内该治理服务是否已装配就绪",
  })
  serviceAvailable: boolean;
}

/** 治理层优先级目录响应。 */
export class PolicyLayerCatalogResponseDto {
  @ApiProperty({ description: "已登记的治理层总数" })
  totalLayers: number;

  @ApiProperty({
    type: [PolicyLayerCatalogItemDto],
    description: "按运行时优先级升序排列的完整治理层清单",
  })
  layers: PolicyLayerCatalogItemDto[];

  @ApiProperty({
    type: [String],
    description: "多层策略冲突裁决与求交优先级说明",
  })
  precedenceRules: string[];
}

export type PolicyLayerTraceItem = PolicyLayerTraceItemDto;
export type PolicyFixItHint = PolicyFixItHintDto;
export type PolicyExplainResult = PolicyExplainResponseDto;
