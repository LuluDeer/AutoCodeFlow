import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

/** POST /agent/spill 的请求体。 */
export class CreateAgentSpillDto {
  @ApiProperty({ description: "所属会话编号" })
  @IsUuidShape()
  sessionId: string;

  @ApiPropertyOptional({ description: "产生该结果的工具调用编号（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  toolCallId?: string;

  @ApiPropertyOptional({ description: "产生该结果的工具名（可选）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  toolName?: string;

  @ApiProperty({ description: "工具结果全文" })
  @IsString()
  @IsNotEmpty()
  content: string;
}

/** GET /agent/spill/:id 的查询参数。 */
export class ReadAgentSpillQueryDto {
  @ApiPropertyOptional({ description: "起始字符偏移（非负整数，默认 0）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ description: "最多返回字符数（正整数）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20000)
  limit?: number;

  @ApiPropertyOptional({ description: "纯文本子串过滤：只返回包含该子串的行" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  grep?: string;
}

/** POST /agent/spill 的响应。 */
export class AgentSpillSaveResponseDto {
  @ApiProperty({ description: "是否已溢写（未超阈值时为 false）" })
  spilled: boolean;

  @ApiPropertyOptional({ description: "溢写记录编号", nullable: true })
  id?: string;

  @ApiPropertyOptional({ description: "模型可读的溢写定位符", nullable: true })
  locator?: string;

  @ApiPropertyOptional({ description: "全文的 UTF-8 字节数", nullable: true })
  bytes?: number;

  @ApiPropertyOptional({ description: "全文的 SHA-256 摘要", nullable: true })
  sha256?: string;

  @ApiPropertyOptional({ description: "读取提示", nullable: true })
  retrievalHint?: string;
}

/** GET /agent/spill/:id 的响应。 */
export class AgentSpillReadResponseDto {
  @ApiProperty({ description: "本次返回的文本切片" })
  text: string;

  @ApiPropertyOptional({
    description: "下一页的起始字符偏移（没有更多时为 null）",
    nullable: true,
  })
  nextOffset: number | null;

  @ApiProperty({ description: "全文总字符数" })
  total: number;

  @ApiPropertyOptional({
    description: "grep 模式下的 1 起命中行号",
    type: [Number],
  })
  matchLines?: number[];
}
