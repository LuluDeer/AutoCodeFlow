import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsInt, IsOptional, IsString, Min } from "class-validator";
import { Type } from "class-transformer";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import type {
  AssetTransferItem,
  AssetTransferResultEntry,
  AssetTransferStatus,
} from "../entities/asset-transfer-report.entity";

/** 发起 / 预览入参：盘点原持有人名下可移交业务资产。 */
export class PreviewTransferDto {
  @ApiProperty({ description: "原持有人用户 id（users.id）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fromUserId: number;
}

/** 发起移交入参。 */
export class CreateTransferDto {
  @ApiProperty({ description: "原持有人用户 id（users.id）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fromUserId: number;

  @ApiProperty({ description: "接收人用户 id（users.id）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  toUserId: number;

  @ApiPropertyOptional({ description: "移交原因（纯文本，不夹带凭据 / 密钥）" })
  @IsOptional()
  @IsString()
  reason?: string;
}

/** 移交记录列表视角过滤。 */
export type TransferListRole = "from" | "to" | "all";

export class ListTransfersQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description:
      "视角说明：仅作为原持有人、仅作为接收人，或查看与我相关的全部记录",
    enum: ["from", "to", "all"],
  })
  @IsOptional()
  @IsIn(["from", "to", "all"])
  role?: TransferListRole;
}

/** 盘点快照条目响应形态。 */
export class AssetTransferItemDto implements AssetTransferItem {
  @ApiProperty()
  kind: string;

  @ApiProperty()
  count: number;

  @ApiProperty({ type: [String] })
  ids: string[];

  @ApiProperty({ type: [String] })
  labels: string[];
}

/** 确认过户结果条目响应形态。 */
export class AssetTransferResultEntryDto implements AssetTransferResultEntry {
  @ApiProperty()
  kind: string;

  @ApiProperty()
  count: number;

  @ApiProperty({ type: [String] })
  ids: string[];

  @ApiProperty()
  affected: number;
}

/** 移交报告响应形态。 */
export class AssetTransferReportDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  fromUserId: number;

  @ApiProperty()
  toUserId: number;

  @ApiProperty()
  initiatorId: number;

  @ApiProperty({ enum: ["pending_confirmation", "confirmed", "cancelled"] })
  status: AssetTransferStatus;

  @ApiProperty({ nullable: true })
  reason: string | null;

  @ApiProperty({ type: [AssetTransferItemDto] })
  items: AssetTransferItem[];

  @ApiProperty({ type: [AssetTransferResultEntryDto], nullable: true })
  resultSummary: AssetTransferResultEntry[] | null;

  @ApiProperty({ nullable: true })
  confirmedBy: number | null;

  @ApiProperty({ nullable: true })
  confirmedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 盘点预览响应信封。 */
export class AssetTransferPreviewResponseDto {
  @ApiProperty({ type: [AssetTransferItemDto] })
  items: AssetTransferItemDto[];
}

/** 移交报告分页响应信封（list 与 items 双键同源）。 */
export class AssetTransferPageResponseDto {
  @ApiProperty({ type: [AssetTransferReportDto] })
  list: AssetTransferReportDto[];

  @ApiProperty({ type: [AssetTransferReportDto] })
  items: AssetTransferReportDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
