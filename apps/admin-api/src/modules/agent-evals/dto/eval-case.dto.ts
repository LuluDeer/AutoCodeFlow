import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/** 新建评测用例请求体（`POST /agent-evals/datasets/:id/cases`）。 */
export class CreateEvalCaseDto {
  @ApiProperty({
    maxLength: 20000,
    description: "用例输入（提示词 / 测试问题）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  input: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 20000,
    description: "期望输出（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  expectedOutput?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 20000,
    description: "评分标准 / 检查要点（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  rubric?: string | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 1,
    description: "权重（1~100，加权通过率用）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  weight?: number;

  @ApiPropertyOptional({
    minimum: 0,
    description: "排序号；缺省自动追加到当前最大值之后",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000)
  orderIndex?: number;
}

/** 更新评测用例请求体（`PATCH /agent-evals/cases/:id`；缺省 = 保留旧值）。 */
export class UpdateEvalCaseDto {
  @ApiPropertyOptional({ maxLength: 20000 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  input?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 20000 })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  expectedOutput?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 20000 })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  rubric?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  weight?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000)
  orderIndex?: number;
}
