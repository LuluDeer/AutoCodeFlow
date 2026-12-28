import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  EVAL_DATASET_SCOPES,
  type EvalDatasetScope,
} from "../entities/eval-dataset.entity";

/** 新建评测集请求体（`POST /agent-evals/datasets`）。 */
export class CreateEvalDatasetDto {
  @ApiProperty({ maxLength: 160, description: "评测集名称（全局唯一）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 2000,
    description: "评测集说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    enum: [...EVAL_DATASET_SCOPES],
    default: "team",
    description: "可见范围：team 全员可见；private 仅创建者与管理员可见",
  })
  @IsOptional()
  @IsIn([...EVAL_DATASET_SCOPES])
  scope?: EvalDatasetScope;
}

/** 更新评测集请求体（`PATCH /agent-evals/datasets/:id`；缺省 = 保留旧值）。 */
export class UpdateEvalDatasetDto {
  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ enum: [...EVAL_DATASET_SCOPES] })
  @IsOptional()
  @IsIn([...EVAL_DATASET_SCOPES])
  scope?: EvalDatasetScope;
}

/** `GET /agent-evals/datasets` 查询参数。 */
export class ListEvalDatasetsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...EVAL_DATASET_SCOPES],
    description: "按可见范围过滤",
  })
  @IsOptional()
  @IsIn([...EVAL_DATASET_SCOPES])
  scope?: EvalDatasetScope;
}
