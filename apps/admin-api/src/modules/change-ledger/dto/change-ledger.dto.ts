import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional, IsString } from "class-validator";
import { Type } from "class-transformer";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import type {
  ChangeLedgerAction,
  ChangeLedgerAssetType,
  ChangeLedgerDiffField,
} from "../entities/change-ledger-entry.entity";

/** 列表查询过滤条件（全部可选）。 */
export class ListLedgerQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "资产类型过滤：知识库文章或系统配置",
    enum: ["kb_article", "system_config"],
  })
  @IsOptional()
  @IsIn(["kb_article", "system_config"])
  assetType?: ChangeLedgerAssetType;

  @ApiPropertyOptional({
    description: "资产标识过滤（知识库文章 id 或配置键名）",
  })
  @IsOptional()
  @IsString()
  assetId?: string;

  @ApiPropertyOptional({
    description: "动作类型过滤：创建、更新或回滚",
    enum: ["create", "update", "rollback"],
  })
  @IsOptional()
  @IsIn(["create", "update", "rollback"])
  action?: ChangeLedgerAction;
}

/** 回滚请求体。 */
export class RollbackLedgerDto {
  @ApiPropertyOptional({ description: "回滚原因（纯文本，不夹带凭据 / 密钥）" })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({
    description: "是否允许覆盖后续修改：资产已漂移时显式传 true 才继续回滚",
    default: false,
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  allowDiverged?: boolean;
}

/** 账本条目响应形态。 */
export class LedgerEntryDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ["kb_article", "system_config"] })
  assetType: ChangeLedgerAssetType;

  @ApiProperty()
  assetId: string;

  @ApiProperty()
  assetVersion: number;

  @ApiProperty({ enum: ["create", "update", "rollback"] })
  action: ChangeLedgerAction;

  @ApiProperty({ nullable: true, type: Object })
  beforeSnapshot: Record<string, unknown> | null;

  @ApiProperty({ nullable: true, type: Object })
  afterSnapshot: Record<string, unknown> | null;

  @ApiProperty({ type: [Object] })
  diffFields: ChangeLedgerDiffField[];

  @ApiProperty({ nullable: true })
  actorId: number | null;

  @ApiProperty({ nullable: true })
  reason: string | null;

  @ApiProperty({ nullable: true })
  rollbackOfId: string | null;

  @ApiProperty({ nullable: true })
  rolledBackAt: Date | null;

  @ApiProperty({ nullable: true })
  rolledBackById: string | null;

  @ApiProperty()
  createdAt: Date;
}
