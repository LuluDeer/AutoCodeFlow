import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Node } from "../entities/node.entity";
import type {
  NodeAssetOwnership,
  NodeCapabilityProfile,
  NodeStatus,
} from "../entities/node.entity";

/**
 * 节点读面响应（任务书 §3）。
 *
 * **刻意不包含 `machineTokenHash`**：设备凭据摘要不进入任何 HTTP 响应——
 * 一旦泄漏，攻击者拿到的是可用于比对/彩虹表的哈希，且客户端没有任何读取它的
 * 合法用途。响应字段与实体列一一对应（除凭据列），由 `toNodeDto` 显式列字段，
 * 不 spread 实体，避免将来新增敏感列时被动透出。
 */
export class NodeResponseDto {
  @ApiProperty({ description: "节点 id" })
  id: string;

  @ApiProperty({ description: "稳定设备指纹" })
  deviceFingerprint: string;

  @ApiPropertyOptional({ description: "归属用户 id（shared 可为空）" })
  ownerUserId: number | null;

  @ApiPropertyOptional({ description: "桥接的执行器 id" })
  executorId: string | null;

  @ApiProperty({ enum: ["personal", "shared"] })
  capabilityProfile: NodeCapabilityProfile;

  @ApiProperty({ enum: ["corporate", "personal", "shared_workstation"] })
  assetOwnership: NodeAssetOwnership;

  @ApiProperty({ enum: ["online", "offline", "orphaned", "revoked"] })
  status: NodeStatus;

  @ApiProperty({ type: Object, additionalProperties: true })
  resourceLimits: Record<string, unknown>;

  @ApiPropertyOptional({ description: "客户端版本号" })
  clientVersion: string | null;

  @ApiPropertyOptional({ description: "最近心跳时间" })
  lastHeartbeatAt: Date | null;

  @ApiProperty({ type: [String], description: "节点已声明的命令面集合" })
  declaredCommands: string[];

  @ApiProperty({ type: [String], description: "已审批放行的命令面集合" })
  approvedCommands: string[];

  @ApiProperty({ type: [String], description: "待审批的新增命令面集合" })
  pendingCommands: string[];

  @ApiPropertyOptional({ description: "最近一次命令面审批时间" })
  surfaceReviewedAt: Date | null;

  @ApiProperty({ description: "创建时间" })
  createdAt: Date;

  @ApiProperty({ description: "更新时间" })
  updatedAt: Date;
}

/** 实体 → 读面 DTO（显式列字段，见类头注：不得 spread 实体）。 */
export function toNodeDto(node: Node): NodeResponseDto {
  return {
    id: node.id,
    deviceFingerprint: node.deviceFingerprint,
    ownerUserId: node.ownerUserId,
    executorId: node.executorId,
    capabilityProfile: node.capabilityProfile,
    assetOwnership: node.assetOwnership,
    status: node.status,
    resourceLimits: node.resourceLimits,
    clientVersion: node.clientVersion,
    lastHeartbeatAt: node.lastHeartbeatAt,
    declaredCommands: Array.isArray(node.declaredCommandsJson)
      ? [...node.declaredCommandsJson]
      : [],
    approvedCommands: Array.isArray(node.approvedCommandsJson)
      ? [...node.approvedCommandsJson]
      : [],
    pendingCommands: Array.isArray(node.pendingCommandsJson)
      ? [...node.pendingCommandsJson]
      : [],
    surfaceReviewedAt: node.surfaceReviewedAt ?? null,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}
