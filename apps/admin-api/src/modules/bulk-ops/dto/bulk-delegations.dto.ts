import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 委派批量动作值域（首批开放批量取消）。 */
export const DELEGATION_BULK_ACTIONS = ["cancel"] as const;

export type DelegationBulkAction = (typeof DELEGATION_BULK_ACTIONS)[number];

/** POST /bulk-ops/delegations 请求体。 */
export class BulkDelegationsDto {
  @ApiProperty({ enum: [...DELEGATION_BULK_ACTIONS], description: "批量动作" })
  @IsIn([...DELEGATION_BULK_ACTIONS])
  action: DelegationBulkAction;

  @ApiProperty({
    type: [String],
    maxItems: 200,
    description: "委派单 id 列表（去重后 1..200）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  ids: string[];

  @ApiPropertyOptional({
    default: false,
    description: "预览模式：只校验不落库",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
