import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

import type { HookHandlerType } from "../hooks/hook.util";

export const CONFINEMENT_HONESTY_LEVELS = [
  "enforced",
  "best_effort",
  "unconfined",
] as const;

export type ConfinementHonesty = (typeof CONFINEMENT_HONESTY_LEVELS)[number];

export const SESSION_MANIFEST_RECENT_HOOK_TRACES_LIMIT = 20;
export const SESSION_HOOK_TRACES_DEFAULT_LIMIT = 50;
export const SESSION_HOOK_TRACES_MAX_LIMIT = 100;

/**
 * `GET /agent/sessions/:sessionId/manifest/hook-traces` 查询参数。
 */
export class SessionHookTracesQueryDto {
  @ApiPropertyOptional({
    description: "返回的 Hook 执行追踪条数上限（1..100，默认 50）",
    minimum: 1,
    maximum: SESSION_HOOK_TRACES_MAX_LIMIT,
    default: SESSION_HOOK_TRACES_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SESSION_HOOK_TRACES_MAX_LIMIT)
  limit?: number;
}

export class SessionManifestSessionDto {
  @ApiProperty({ format: "uuid", description: "Agent 会话 UUID" })
  sessionId: string;

  @ApiProperty({ description: "会话当前状态" })
  status: string;

  @ApiProperty({
    description: "会话生效执行模式（优先取上下文显式模式，回退至会话 kind）",
  })
  mode: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "关联数字员工 ID（无则为 null）",
  })
  employeeId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "关联项目 ID（无则为 null）",
  })
  projectId: string | null;

  @ApiProperty({ description: "会话创建时间（ISO 8601）" })
  createdAt: string;
}

export class SessionManifestObservedToolDto {
  @ApiProperty({ description: "工具名称" })
  toolName: string;

  @ApiProperty({ description: "本会话观测到的调用总次数" })
  callsCount: number;

  @ApiProperty({ description: "通过边界门控进入执行的次数" })
  allowedCount: number;

  @ApiProperty({ description: "被边界门控拒绝或熔断拦截的次数" })
  deniedCount: number;

  @ApiProperty({ description: "触发人工审批或携带审批键的次数" })
  approvalCount: number;

  @ApiProperty({ description: "最近一次调用状态" })
  lastStatus: string;
}

export class SessionManifestDurableGrantDto {
  @ApiProperty({ format: "uuid", description: "持久化审批票据 ID" })
  id: string;

  @ApiProperty({ description: "授权工具名称" })
  toolName: string;

  @ApiProperty({
    description: "授权作用域（session / employee / project）",
  })
  scope: string;

  @ApiProperty({ description: "过期时间（ISO 8601）" })
  expiresAt: string;

  @ApiProperty({
    description: "当前是否生效（未撤销、未过期且仍有剩余次数）",
  })
  active: boolean;
}

export class SessionManifestToolSurfaceDto {
  @ApiProperty({
    type: [SessionManifestObservedToolDto],
    description: "本会话实际观测到的工具调用聚合面",
  })
  observedTools: SessionManifestObservedToolDto[];

  @ApiProperty({
    type: [SessionManifestDurableGrantDto],
    description: "适用于本会话作用域的持久化审批票据清单（零敏感参数）",
  })
  durableGrants: SessionManifestDurableGrantDto[];
}

export class SessionManifestSandboxDto {
  @ApiProperty({
    description:
      "合成后的有效沙箱模式（strict_confined / workspace_only / standard / disabled / unknown）",
  })
  resolvedMode: string;

  @ApiProperty({
    description:
      "合成后的出站网络模式（none / allowlist / unrestricted / unknown）",
  })
  networkMode: string;

  @ApiProperty({
    description: "出站白名单主机数量（不暴露具体内网主机名清单）",
  })
  allowedHostsCount: number;

  @ApiProperty({
    description: "允许写入的路径规则数量（不暴露宿主机绝对路径）",
  })
  writablePathsCount: number;

  @ApiProperty({
    enum: CONFINEMENT_HONESTY_LEVELS,
    description:
      "隔离诚实度评级（enforced = 严格 fail-closed 隔离；best_effort = 尽力隔离/存在降级面；unconfined = 未隔离或无法验证）",
  })
  confinementHonesty: ConfinementHonesty;

  @ApiProperty({
    description: "隔离诚实度与边界降级风险的可读说明",
  })
  confinementNote: string;
}

export class SessionManifestHookTraceSummaryDto {
  @ApiProperty({ format: "uuid", description: "Hook 执行记录 ID" })
  id: string;

  @ApiProperty({ description: "触发的生命周期事件" })
  event: string;

  @ApiProperty({
    description: "Hook 名称（若原配置已删除则回退为 hook:<短ID>）",
  })
  hookName: string;

  @ApiProperty({ description: "执行状态（ok / timeout / error）" })
  status: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "裁决结果（allow / ask / deny / null）",
  })
  decision: string | null;

  @ApiProperty({ description: "执行耗时（毫秒）" })
  durationMs: number;

  @ApiProperty({ description: "执行记录创建时间（ISO 8601）" })
  createdAt: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "Hook 处理器类型（command / webhook / null）",
  })
  handlerType?: HookHandlerType | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "仅 ADMIN 可见的脱敏处理器描述（非 ADMIN 响应中严格剥离，永不返回原始命令或 Webhook URL）",
  })
  handler?: string | null;
}

export class SessionManifestHooksDto {
  @ApiProperty({ description: "本会话累计触发的 Hook 执行总次数" })
  totalRuns: number;

  @ApiProperty({ description: "本会话中被 Hook 裁决为 deny 的拦截次数" })
  blockedCount: number;

  @ApiProperty({ description: "本会话中被 Hook 裁决为 ask 升级审批的次数" })
  escalatedCount: number;

  @ApiProperty({
    type: [SessionManifestHookTraceSummaryDto],
    description:
      "最近的 Hook 执行轨迹摘要（非 ADMIN 自动剥离命令行与 Webhook URL）",
  })
  recentTraces: SessionManifestHookTraceSummaryDto[];
}

export class SessionManifestCredentialsDto {
  @ApiProperty({
    description:
      "当前会话及关联员工绑定的有效凭据数量（仅计数，不返回任何标识或密文）",
  })
  boundCount: number;

  @ApiProperty({
    enum: [false],
    description: "安全不变量标记：本接口恒为 false，永不暴露凭据明文或密文值",
  })
  secretValuesExposed: false;
}

export class SessionManifestResponseDto {
  @ApiProperty({ type: SessionManifestSessionDto })
  session: SessionManifestSessionDto;

  @ApiProperty({ type: SessionManifestToolSurfaceDto })
  toolSurface: SessionManifestToolSurfaceDto;

  @ApiProperty({ type: SessionManifestSandboxDto })
  sandbox: SessionManifestSandboxDto;

  @ApiProperty({ type: SessionManifestHooksDto })
  hooks: SessionManifestHooksDto;

  @ApiProperty({ type: SessionManifestCredentialsDto })
  credentials: SessionManifestCredentialsDto;

  @ApiProperty({ description: "清单快照生成时间（ISO 8601）" })
  generatedAt: string;
}

export class SessionHookTraceDetailDto {
  @ApiProperty({ format: "uuid", description: "Hook 执行记录 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "关联 Hook 配置 ID" })
  hookId: string;

  @ApiProperty({ description: "Hook 名称（脱敏）" })
  hookName: string;

  @ApiProperty({ description: "生命周期事件" })
  event: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "处理器类型（command / webhook / null）",
  })
  handlerType: HookHandlerType | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "仅 ADMIN 可见的脱敏命令或 Webhook 目标；非 ADMIN 恒为 null",
  })
  handler: string | null;

  @ApiProperty({
    description: "是否因非 ADMIN 身份对原始处理器信息执行了隐藏/剥离",
  })
  handlerRedacted: boolean;

  @ApiProperty({ description: "执行状态（ok / timeout / error）" })
  status: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "裁决结果（allow / ask / deny / null）",
  })
  decision: string | null;

  @ApiProperty({ description: "执行耗时（毫秒）" })
  durationMs: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "脱敏后的错误或超时摘要（非 ADMIN 同步剥离 URL 与原始处理器回显）",
  })
  error: string | null;

  @ApiProperty({ description: "执行时间（ISO 8601）" })
  createdAt: string;
}

export class SessionHookTracesResponseDto {
  @ApiProperty({ format: "uuid", description: "Agent 会话 UUID" })
  sessionId: string;

  @ApiProperty({ description: "本会话累计 Hook 执行记录总数" })
  total: number;

  @ApiProperty({ description: "本次查询应用的 limit 上限（1..100）" })
  limit: number;

  @ApiProperty({
    type: [SessionHookTraceDetailDto],
    description: "按执行时间倒序排列的 Hook 追踪明细",
  })
  items: SessionHookTraceDetailDto[];
}
