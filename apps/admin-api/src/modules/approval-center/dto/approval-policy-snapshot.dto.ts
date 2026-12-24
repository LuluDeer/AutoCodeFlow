import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  APPROVAL_POLICY_SNAPSHOT_KINDS,
  type ApprovalPolicySnapshotKind,
} from "../entities/approval-policy-snapshot.entity";

/** 审批策略指纹证据链单行视图。 */
export class ApprovalPolicySnapshotViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "审批幂等键" })
  approvalKey: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiProperty({ description: "当时审批策略的 canonical sha256 指纹" })
  policyFingerprint: string;

  @ApiProperty({ enum: [...APPROVAL_POLICY_SNAPSHOT_KINDS] })
  snapshotKind: ApprovalPolicySnapshotKind;

  @ApiProperty({
    description: "只追加证据载荷（漂移行只记前/后 hash，不含正文）",
  })
  policyJson: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true })
  actorUserId: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 证据链分页信封（时间正序）。 */
export class ApprovalPolicySnapshotListDto {
  @ApiProperty({ type: [ApprovalPolicySnapshotViewDto] })
  items: ApprovalPolicySnapshotViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** POST /approval-policy-snapshots/:approvalKey/record 响应。 */
export class ApprovalPolicySnapshotRecordDto {
  @ApiProperty({
    description: "本次记录（或幂等命中）的 canonical sha256 指纹",
  })
  fingerprint: string;

  @ApiProperty({ description: "本次调用是否追加了 drift_detected 证据" })
  driftDetected: boolean;

  @ApiProperty({
    format: "uuid",
    description: "本次写入的证据行 id（幂等返回既有 snapshot id）",
  })
  snapshotId: string;
}

/** GET /approval-policy-snapshots/verify 响应。 */
export class ApprovalPolicySnapshotVerifyDto {
  @ApiProperty()
  matched: boolean;

  @ApiProperty({ description: "当前落库策略指纹（无快照时为 null）" })
  currentFingerprint: string | null;

  @ApiProperty()
  expectedFingerprint: string;

  @ApiProperty()
  snapshotCount: number;

  @ApiProperty()
  driftCount: number;
}

/** POST /approval-policy-snapshots/:approvalKey/record 请求体（可选覆盖策略输入）。 */
export class RecordApprovalPolicySnapshotDto {
  @ApiPropertyOptional({
    description: "审批单上的策略指纹（缺省从 agent_approvals 行读取）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  policyFingerprint?: string | null;

  @ApiPropertyOptional({
    description: "授权范围 once / session（缺省从 agent_approvals 行读取）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  scope?: string | null;

  @ApiPropertyOptional({
    description: "工具名（缺省从 agent_approvals 行读取）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  toolName?: string | null;

  @ApiPropertyOptional({
    description: "参数摘要 sha256（缺省从 agent_approvals 行读取）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  argsDigest?: string | null;
}

/** GET /approval-policy-snapshots/verify 查询参数。 */
export class VerifyApprovalPolicySnapshotQueryDto {
  @ApiProperty({ description: "审批幂等键" })
  @IsString()
  @MaxLength(128)
  approvalKey: string;

  @ApiProperty({ description: "待比对的 64 位小写十六进制 sha256 指纹" })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedFingerprint: string;
}

/** GET /approval-policy-snapshots/:approvalKey 查询参数（分页 + 可选类型过滤）。 */
export class ListApprovalPolicySnapshotsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...APPROVAL_POLICY_SNAPSHOT_KINDS] })
  @IsOptional()
  @IsIn([...APPROVAL_POLICY_SNAPSHOT_KINDS])
  snapshotKind?: ApprovalPolicySnapshotKind;
}
