import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  NODE_PAIRING_STATUSES,
  NodePairingRequest,
  type NodePairingStatus,
} from "../entities/node-pairing-request.entity";
import { MAX_NODE_COMMANDS } from "../node-surface-policy.util";

const LIST_STATUS_VALUES = [...NODE_PAIRING_STATUSES, "all"] as const;
export type ListNodePairingStatusFilter = (typeof LIST_STATUS_VALUES)[number];

/** 提交或滑动续期个人节点配对申请（`POST /api/nodes/pairing-requests`）。 */
export class CreateNodePairingRequestDto {
  @ApiProperty({
    maxLength: 128,
    description: "稳定硬件设备指纹（全局唯一标识该台终端）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  deviceFingerprint: string;

  @ApiProperty({
    maxLength: 160,
    description: "人类可读设备名称（用于审批核对）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  deviceName: string;

  @ApiProperty({
    maxLength: 32,
    example: "darwin",
    description: "操作系统平台标识（如 darwin / win32 / linux）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/, {
    message:
      "platform must be an alphanumeric identifier (e.g. darwin, win32, linux)",
  })
  platform: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description:
      "设备公钥 SHA-256 十六进制摘要（64 位 hex）；变化时自动取代前序 pending 申请",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/, {
    message: "publicKeySha256 must be a 64-character hex SHA-256 digest",
  })
  publicKeySha256?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ["fs.read", "fs.list", "gui.click"],
    description: "设备本次配对申报的初始命令面列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  requestedCommands?: string[];
}

/** 配对申请列表查询参数（`GET /api/nodes/pairing-requests`）。 */
export class ListNodePairingRequestsQueryDto {
  @ApiPropertyOptional({
    enum: LIST_STATUS_VALUES,
    default: "pending",
    description: "按状态筛选（默认 pending；传 all 返回全部状态）",
  })
  @IsOptional()
  @IsIn(LIST_STATUS_VALUES)
  status?: ListNodePairingStatusFilter;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "按设备指纹精确筛选",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceFingerprint?: string;

  @ApiPropertyOptional({
    minimum: 1,
    description: "按归属用户筛选（仅 ADMIN 生效；普通用户固定仅查看本人记录）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ownerUserId?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 200,
    default: 50,
    description: "最大返回条数（1–200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** 审批通过设备配对申请（`POST /api/nodes/pairing-requests/:id/approve`）。 */
export class ApproveNodePairingDto {
  @ApiPropertyOptional({
    type: [String],
    example: ["fs.read", "fs.list"],
    description:
      "可选初始放行命令子集（必须是 requestedCommands 的子集；未放行的请求命令自动保留在 pendingCommands；省略则批准全部 requestedCommands）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  approvedCommands?: string[];

  @ApiPropertyOptional({
    maxLength: 500,
    description: "审批备注（写入审计日志与配对记录）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

/** 拒绝设备配对申请（`POST /api/nodes/pairing-requests/:id/reject`）。 */
export class RejectNodePairingDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: "拒绝原因备注（写入审计日志与配对记录）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

/** 上报节点升级后的命令面声明（`POST /api/nodes/:id/declare-surface`）。 */
export class DeclareNodeSurfaceDto {
  @ApiProperty({
    type: [String],
    example: ["fs.read", "fs.list", "gui.click", "shell.exec"],
    description:
      "节点当前版本完整声明的命令集合；仅新增部分进入 pendingCommands，已批命令不中断",
  })
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  declaredCommands: string[];
}

/** 审批/拒绝/回收节点命令面（`POST /api/nodes/:id/approve-surface`）。 */
export class ApproveNodeSurfaceDto {
  @ApiPropertyOptional({
    type: [String],
    example: ["gui.click"],
    description:
      "本次放行的 pendingCommands 子集（须属于当前 pending 或已批集合）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  approveCommands?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ["shell.exec"],
    description:
      "本次明确拒绝的 pendingCommands 子集（从 pending 中移除且不放行）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  rejectCommands?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "可选：立即回收已放行的命令子集（零信任即时撤权）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NODE_COMMANDS)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  revokeCommands?: string[];

  @ApiPropertyOptional({
    description:
      "是否一键批准全部当前 pendingCommands（若未传 approveCommands / rejectCommands / revokeCommands，默认按 true 处理）",
  })
  @IsOptional()
  @IsBoolean()
  approveAll?: boolean;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "审批备注（写入审计日志）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

/** 配对申请读面视图 DTO。 */
export class NodePairingRequestViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  ownerUserId: number;

  @ApiProperty()
  deviceFingerprint: string;

  @ApiProperty()
  deviceName: string;

  @ApiProperty()
  platform: string;

  @ApiPropertyOptional()
  publicKeySha256: string | null;

  @ApiProperty({ type: [String] })
  requestedCommands: string[];

  @ApiProperty({ enum: NODE_PAIRING_STATUSES })
  status: NodePairingStatus;

  @ApiProperty()
  expiresAt: Date;

  @ApiPropertyOptional()
  reviewedByUserId: number | null;

  @ApiPropertyOptional()
  reviewedAt: Date | null;

  @ApiPropertyOptional()
  reviewNote: string | null;

  @ApiPropertyOptional()
  nodeId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export function toNodePairingRequestView(
  row: NodePairingRequest,
): NodePairingRequestViewDto {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    deviceFingerprint: row.deviceFingerprint,
    deviceName: row.deviceName,
    platform: row.platform,
    publicKeySha256: row.publicKeySha256 ?? null,
    requestedCommands: Array.isArray(row.requestedCommandsJson)
      ? [...row.requestedCommandsJson]
      : [],
    status: row.status,
    expiresAt: row.expiresAt,
    reviewedByUserId: row.reviewedByUserId ?? null,
    reviewedAt: row.reviewedAt ?? null,
    reviewNote: row.reviewNote ?? null,
    nodeId: row.nodeId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 提交/续期配对申请的响应体。 */
export class NodePairingSubmitResponseDto {
  @ApiProperty({ type: NodePairingRequestViewDto })
  request: NodePairingRequestViewDto;

  @ApiProperty({
    enum: ["created", "refreshed", "superseded_and_created"],
    description:
      "created=新建申请；refreshed=同公钥重连滑动刷新 5 分钟 TTL；superseded_and_created=公钥变化已取代前序 pending 并新建",
  })
  action: "created" | "refreshed" | "superseded_and_created";

  @ApiPropertyOptional({
    description: "当 action=superseded_and_created 时返回被取代的前序申请 id",
  })
  supersededRequestId: string | null;
}

/** 配对审批通过后的响应体（含关联节点与三方交集生效命令）。 */
export class NodePairingApproveResponseDto {
  @ApiProperty({ type: NodePairingRequestViewDto })
  request: NodePairingRequestViewDto;

  @ApiProperty({ description: "已关联或新初始化的个人节点 id" })
  nodeId: string;

  @ApiProperty({ type: [String] })
  declaredCommands: string[];

  @ApiProperty({ type: [String] })
  approvedCommands: string[];

  @ApiProperty({ type: [String] })
  pendingCommands: string[];

  @ApiProperty({
    type: [String],
    description: "严格三方交集：declared ∩ approved ∩ platformAllowlist",
  })
  effectiveCommands: string[];
}

/** 节点命令面治理视图响应体。 */
export class NodeCommandSurfaceResponseDto {
  @ApiProperty()
  nodeId: string;

  @ApiProperty()
  deviceFingerprint: string;

  @ApiProperty({ type: [String] })
  declaredCommands: string[];

  @ApiProperty({ type: [String] })
  approvedCommands: string[];

  @ApiProperty({ type: [String] })
  pendingCommands: string[];

  @ApiProperty({
    type: [String],
    description: "严格三方交集：declared ∩ approved ∩ platformAllowlist",
  })
  effectiveCommands: string[];

  @ApiProperty({ type: [String] })
  platformAllowlist: string[];

  @ApiProperty()
  hasPendingDrift: boolean;

  @ApiPropertyOptional()
  surfaceReviewedAt: Date | null;
}
