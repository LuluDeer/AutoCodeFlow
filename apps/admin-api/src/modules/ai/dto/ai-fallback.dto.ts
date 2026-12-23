import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { AI_PURPOSES, type AiPurpose } from "../ai-providers";
import { MAX_FALLBACKS } from "../ai-fallback";

/** PUT /ai/fallbacks：单条备选条目。 */
export class FallbackEntryDto {
  @ApiProperty({
    description: "备选 provider id（须在注册表内存在）",
    example: "qwen-vl",
  })
  @IsString()
  @MaxLength(64)
  provider: string;

  @ApiPropertyOptional({
    description: "可选覆盖模型名；缺省用该条目缺省模型",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  @ApiPropertyOptional({ description: "是否启用；缺省 true", default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PUT /ai/fallbacks：保存某个用途的备选链。 */
export class SaveAiFallbackDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  @IsIn(AI_PURPOSES)
  purpose: AiPurpose;

  @ApiProperty({
    type: [FallbackEntryDto],
    description: `有序备选列表（最多 ${MAX_FALLBACKS} 条；空数组 = 清空备选）`,
  })
  @IsArray()
  @ArrayMaxSize(MAX_FALLBACKS)
  @ValidateNested({ each: true })
  @Type(() => FallbackEntryDto)
  fallbacks: FallbackEntryDto[];
}

/** 对外视图：单条备选。 */
export class FallbackEntryResponseDto {
  @ApiProperty({ description: "provider id" })
  provider: string;

  @ApiPropertyOptional({ description: "覆盖模型名（可空）" })
  model?: string;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;
}

/** GET /ai/fallbacks：单条健康状态。 */
export class AiFallbackHealthDto {
  @ApiProperty({ description: "provider id" })
  providerId: string;

  @ApiProperty({ description: "当前是否处于冷却中" })
  inCooldown: boolean;

  @ApiPropertyOptional({ description: "冷却截止时间（ISO，可空）" })
  cooldownUntil: string | null;

  @ApiPropertyOptional({ description: "最近失败归类（可空）" })
  lastErrorKind: string | null;

  @ApiProperty({ description: "连续失败次数" })
  consecutiveFailures: number;

  @ApiPropertyOptional({ description: "最近更新时间（ISO，可空）" })
  updatedAt: string | null;
}

/** GET /ai/fallbacks：备选配置 + 健康快照。 */
export class AiFallbackAdminViewDto {
  @ApiProperty({ description: "各用途备选配置（purpose → 有序条目）" })
  fallbacks: Record<AiPurpose, FallbackEntryResponseDto[]>;

  @ApiProperty({
    type: [AiFallbackHealthDto],
    description: "各 provider 当前健康 / 冷却状态",
  })
  health: AiFallbackHealthDto[];
}
