import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { AgentSessionStatus } from "../../agent/entities/agent-session.entity";
import type { WaitingKind } from "../../agent/runtime/agent-approval-waiting";
import type { EmployeeStatus } from "../../employee/entities/employee.entity";
import type { NodeCapabilityProfile } from "../../node/entities/node.entity";

/** 数字员工实时在场状态枚举（读面派生，不落库）。 */
export const EMPLOYEE_PRESENCE_STATES = [
  "busy",
  "waiting_approval",
  "on_duty",
  "idle",
  "offline",
] as const;

export type EmployeePresenceState = (typeof EMPLOYEE_PRESENCE_STATES)[number];

/** 个人节点记录来源：正式 node 表，或仅通过 executor_user_bindings 绑定的执行器。 */
export const PRESENCE_NODE_SOURCES = ["node", "executor_binding"] as const;
export type PresenceNodeSource = (typeof PRESENCE_NODE_SOURCES)[number];

/** 个人 / 绑定节点实时状态摘要（不含任何凭据哈希字段）。 */
export class PresencePersonalNodeDto {
  @ApiProperty({
    format: "uuid",
    description: "节点 id（或无 node 行时的绑定执行器 id）",
  })
  id: string;

  @ApiProperty({
    enum: PRESENCE_NODE_SOURCES,
    description: "数据来源：node=节点表，executor_binding=执行器用户绑定表",
  })
  source: PresenceNodeSource;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "显示名（桥接执行器应用名或节点指纹前缀）",
  })
  name: string | null;

  @ApiProperty({ description: "稳定设备指纹" })
  deviceFingerprint: string;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "归属用户 id（共享节点可为空）",
  })
  ownerUserId: number | null;

  @ApiPropertyOptional({
    type: String,
    format: "uuid",
    nullable: true,
    description: "桥接的执行器 id",
  })
  executorId: string | null;

  @ApiProperty({
    enum: ["personal", "shared"],
    description: "节点能力形态",
  })
  capabilityProfile: NodeCapabilityProfile;

  @ApiProperty({
    description: "持久化状态（online / offline / orphaned / revoked）",
  })
  status: string;

  @ApiProperty({
    description: "实时在线判定（status=online 且心跳在阈值 90s 内）",
  })
  online: boolean;

  @ApiProperty({
    description: "节点是否繁忙（在线且桥接执行器有在跑任务）",
  })
  busy: boolean;

  @ApiProperty({
    description: "桥接执行器实际在跑任务数（扣除 pull 预留槽位）",
  })
  runningTaskCount: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "桌面端 / 节点客户端版本",
  })
  clientVersion: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近心跳 ISO 时间戳",
  })
  lastHeartbeatAt: string | null;
}

/** 执行器池与个人节点在场概览。 */
export class PresenceExecutorSummaryDto {
  @ApiProperty({
    description: "在线执行器数量（含繁忙；心跳在阈值内）",
  })
  online: number;

  @ApiProperty({
    description: "离线或心跳超时的执行器数量",
  })
  offline: number;

  @ApiProperty({
    description: "在线且正在执行任务的执行器数量",
  })
  busy: number;

  @ApiProperty({
    description: "当前用户可见执行器总数",
  })
  total: number;

  @ApiProperty({
    description: "实时存活判定的心跳阈值（秒，默认沿用既有 90s）",
    example: 90,
  })
  heartbeatThresholdSeconds: number;

  @ApiProperty({
    type: () => [PresencePersonalNodeDto],
    description: "个人 / 绑定节点状态列表（普通用户看自己绑定，ADMIN 看全部）",
  })
  personalNodes: PresencePersonalNodeDto[];
}

/** 单个数字员工在场状态列表项。 */
export class PresenceEmployeeItemDto {
  @ApiProperty({ format: "uuid", description: "数字员工 id" })
  employeeId: string;

  @ApiProperty({ description: "数字员工名称" })
  name: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "岗位头衔",
  })
  title: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "头像 URL",
  })
  avatar: string | null;

  @ApiProperty({
    enum: ["draft", "published", "archived"],
    description: "员工生命周期状态",
  })
  employeeStatus: EmployeeStatus;

  @ApiProperty({
    enum: EMPLOYEE_PRESENCE_STATES,
    description:
      "实时在场状态：waiting_approval=有会话卡在待审批，busy=正在处理会话或值守巡检，on_duty=启用了值守策略，idle=空闲可派发，offline=未发布/已归档或绑定节点全部离线",
  })
  state: EmployeePresenceState;

  @ApiProperty({
    description: "非终态活跃会话数（pending / running / waiting_input）",
  })
  activeSessionCount: number;

  @ApiProperty({
    description: "待审批计数（pending 审批单或等待审批会话）",
  })
  waitingApprovalCount: number;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近活动 ISO 时间戳（会话 / 线程 / 值守运行的最大值）",
  })
  lastActivityAt: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    nullable: true,
    description:
      "绑定节点是否在线：true=至少一个绑定节点在线，false=绑定节点全部离线，null=未限定专属节点",
  })
  boundNodeOnline: boolean | null;
}

/** 运行中或等待审批的会话摘要（最多 20 条）。 */
export class PresenceActiveSessionDto {
  @ApiProperty({ format: "uuid", description: "会话 id" })
  sessionId: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "会话标题",
  })
  title: string | null;

  @ApiProperty({
    description: "会话类型（如 employee / incident / ops_watch）",
  })
  kind: string;

  @ApiProperty({
    enum: ["pending", "running", "waiting_input"],
    description: "当前会话状态",
  })
  status: AgentSessionStatus;

  @ApiPropertyOptional({
    enum: ["approval", "auto_resume", "other"],
    nullable: true,
    description: "waiting_input 时的等待分类；非等待态为 null",
  })
  waitingKind: WaitingKind | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "等待外部输入的说明文案",
  })
  waitingFor: string | null;

  @ApiProperty({
    description: "该会话当前待处置的审批数",
  })
  pendingApprovalCount: number;

  @ApiPropertyOptional({
    type: String,
    format: "uuid",
    nullable: true,
    description: "关联数字员工 id（非员工会话为 null）",
  })
  employeeId: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "关联数字员工名称",
  })
  employeeName: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "会话开始 ISO 时间戳",
  })
  startedAt: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "最近更新 ISO 时间戳",
  })
  updatedAt: string;
}

/** GET /api/presence/overview 统一工作台在场概览响应。 */
export class PresenceOverviewResponseDto {
  @ApiProperty({
    type: () => PresenceExecutorSummaryDto,
    description: "执行器池计数与个人节点在线状态",
  })
  executors: PresenceExecutorSummaryDto;

  @ApiProperty({
    type: () => [PresenceEmployeeItemDto],
    description: "当前用户有授权的数字员工（或 ADMIN 全部）实时在场状态列表",
  })
  employees: PresenceEmployeeItemDto[];

  @ApiProperty({
    type: () => [PresenceActiveSessionDto],
    description: "当前用户运行中或等待审批的会话摘要（最多 20 条）",
  })
  activeSessions: PresenceActiveSessionDto[];

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "本次实时检查的 ISO 时间戳",
  })
  checkedAt: string;

  @ApiProperty({
    description: "是否存在辅助数据段降级（true 时其余段仍可用，不返回 500）",
  })
  degraded: boolean;

  @ApiProperty({
    type: [String],
    description: "发生降级的辅助数据段短码列表（正常为空数组）",
  })
  degradedSections: string[];
}

/** 数字员工值守职责实时摘要。 */
export class PresenceEmployeeDutySummaryDto {
  @ApiProperty({ description: "已启用的值守职责 charter 数量" })
  enabledCharterCount: number;

  @ApiProperty({ description: "当前正在运行的值守巡检数" })
  runningDutyCount: number;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近一次值守巡检时间",
  })
  lastDutyRunAt: string | null;
}

/** GET /api/presence/employees/:id 单个数字员工实时在场与繁忙度详情响应。 */
export class PresenceEmployeeDetailResponseDto extends PresenceEmployeeItemDto {
  @ApiProperty({
    description: "正在运行或排队中的会话数（running / pending）",
  })
  runningSessionCount: number;

  @ApiProperty({
    description: "需要人工拍板的待裁决单数（employee_decision）",
  })
  pendingDecisionCount: number;

  @ApiProperty({
    type: () => PresenceEmployeeDutySummaryDto,
    description: "值守巡检状态摘要",
  })
  duty: PresenceEmployeeDutySummaryDto;

  @ApiProperty({
    type: () => [PresencePersonalNodeDto],
    description: "与该员工关联的设备 / 节点状态列表",
  })
  boundNodes: PresencePersonalNodeDto[];

  @ApiProperty({
    type: () => [PresenceActiveSessionDto],
    description: "当前用户可见的该员工活跃会话摘要（最多 20 条）",
  })
  activeSessions: PresenceActiveSessionDto[];

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "本次实时检查的 ISO 时间戳",
  })
  checkedAt: string;

  @ApiProperty({
    description: "是否存在辅助数据段降级",
  })
  degraded: boolean;

  @ApiProperty({
    type: [String],
    description: "发生降级的辅助数据段短码列表",
  })
  degradedSections: string[];
}
