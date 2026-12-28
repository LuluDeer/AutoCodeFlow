import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  KB_DOC_REVIEW_SNOOZE_MAX_DAYS,
  KB_DOC_REVIEW_SNOOZE_MIN_DAYS,
  KB_DOC_REVIEW_STATUSES,
  type KbDocReviewStatus,
} from "../entities/kb-doc-review.entity";

/** query string 上的布尔：兼容 true / "true" / 1 / "1"。 */
const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === true || value === "true" || value === "1" || value === 1;

/** GET /kb-doc-reviews：状态 / 本人 / 逾期过滤 + 分页。 */
export class ListKbDocReviewsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...KB_DOC_REVIEW_STATUSES],
    description: "按复审状态过滤",
  })
  @IsOptional()
  @IsIn([...KB_DOC_REVIEW_STATUSES])
  status?: KbDocReviewStatus;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只看当前用户负责的记录（管理员默认看全量）",
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只看已逾期未复审（pending 且 dueAt < 当前时间）",
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdue?: boolean;

  @ApiPropertyOptional({
    description:
      "按负责人过滤（仅管理员生效；非管理员恒按当前用户收口）。十进制用户主键字符串",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  @MaxLength(64)
  ownerUserId?: string;
}

/**
 * POST /kb-doc-reviews/ensure：为缺失复审记录的文档批量补建。
 *
 * `docIds` 缺省 = 扫描全部未归档文档；显式给出时只处理这些文档，
 * 任一文档不存在 / 已归档则整体 404（DOC_REVIEW_DOC_MISSING）。
 */
export class EnsureKbDocReviewsDto {
  @ApiPropertyOptional({
    type: [String],
    format: "uuid",
    description: "限定文档主键（缺省扫描全部未归档文档，最多 200 个/次）",
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  docIds?: string[];
}

/** PATCH /kb-doc-reviews/:id：负责人或管理员调整到期时间 / 负责人 / 备注。 */
export class UpdateKbDocReviewDto {
  @ApiPropertyOptional({
    format: "date-time",
    description: "新的复审到期时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string;

  @ApiPropertyOptional({
    description: "新负责人用户 id（十进制用户主键字符串）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  @MaxLength(64)
  ownerUserId?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "复审备注（传空串表示清空）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/** POST /kb-doc-reviews/:id/review：whether to advance the next cycle. */
export class ReviewKbDocReviewQueryDto {
  @ApiPropertyOptional({
    default: true,
    description:
      "true（默认）标记已复审并把 dueAt 推进 now+90d、状态回 pending；" +
      "false 保留 reviewed 状态与 dueAt",
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  advance?: boolean = true;
}

/** POST /kb-doc-reviews/:id/snooze：延后 1~90 天。 */
export class SnoozeKbDocReviewDto {
  @ApiProperty({
    minimum: KB_DOC_REVIEW_SNOOZE_MIN_DAYS,
    maximum: KB_DOC_REVIEW_SNOOZE_MAX_DAYS,
    description: "延后天数（1~90）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(KB_DOC_REVIEW_SNOOZE_MIN_DAYS)
  @Max(KB_DOC_REVIEW_SNOOZE_MAX_DAYS)
  days: number;
}
