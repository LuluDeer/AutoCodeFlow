import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import { AI_PURPOSES, type AiPurpose } from "../ai-providers";

const TARGET_TYPES = ["purpose", "user", "provider"] as const;
const PERIODS = ["day", "month"] as const;

/** POST/PUT /ai/ops/quota-rules：配额规则载荷。 */
export class SaveQuotaRuleDto {
  @ApiProperty({ enum: AI_PURPOSES, description: "用途" })
  @IsIn(AI_PURPOSES)
  purpose: AiPurpose;

  @ApiPropertyOptional({
    enum: TARGET_TYPES,
    description: "作用域维度；缺省 purpose（用途全局）",
    default: "purpose",
  })
  @IsOptional()
  @IsIn(TARGET_TYPES)
  targetType?: (typeof TARGET_TYPES)[number];

  @ApiPropertyOptional({
    description: "targetType=user/provider 时必填（调用方 id 或 provider id）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  targetId?: string | null;

  @ApiProperty({ enum: PERIODS, description: "配额周期" })
  @IsIn(PERIODS)
  period: (typeof PERIODS)[number];

  @ApiProperty({ description: "token 预算（>0）", minimum: 1 })
  @IsInt()
  @Min(1)
  tokenBudget: number;

  @ApiPropertyOptional({ description: "可选调用次数预算（>0）", minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  callBudget?: number | null;

  @ApiPropertyOptional({ description: "是否启用；缺省 true", default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PUT /ai/ops/providers/:id/keys：整体替换多 Key 池。 */
export class SaveKeysDto {
  @ApiProperty({
    type: [String],
    description: "API Key 明文数组（加密落库；管理面只回显指纹与掩码）",
    maxLength: 512,
  })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  keys: string[];
}

/** POST /ai/ops/providers/:id/keys/reset：重置冷却；fingerprint 缺省重置全部。 */
export class ResetKeysDto {
  @ApiPropertyOptional({
    description: "指定指纹；缺省重置该 provider 全部 Key",
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  fingerprint?: string;
}
