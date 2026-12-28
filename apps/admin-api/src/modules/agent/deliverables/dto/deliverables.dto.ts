import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

/** POST .../declared 的单个声明交付文件。 */
export class DeclaredDeliverableFileDto {
  @ApiProperty({ description: "交付文件路径（相对会话工作目录，或绝对路径）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  path: string;

  @ApiPropertyOptional({ description: "给人看的短标签（可空）" })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  display?: string;
}

/** POST .../declared 的请求体：present 声明的一批文件。 */
export class RecordDeclaredDeliverablesDto {
  @ApiProperty({
    description: "本轮声明的交付文件（按路径去重，最多 200 个）",
    type: [DeclaredDeliverableFileDto],
  })
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => DeclaredDeliverableFileDto)
  files: DeclaredDeliverableFileDto[];
}

/** POST .../changes 的单个工作区变更文件。 */
export class WorkspaceChangeFileDto extends DeclaredDeliverableFileDto {
  @ApiPropertyOptional({ description: "新增行数（非负整数，默认 0）" })
  @IsOptional()
  @IsInt()
  @Min(0)
  added?: number;

  @ApiPropertyOptional({ description: "删除行数（非负整数，默认 0）" })
  @IsOptional()
  @IsInt()
  @Min(0)
  deleted?: number;

  @ApiPropertyOptional({ description: "是否二进制文件（默认 false）" })
  @IsOptional()
  @IsBoolean()
  binary?: boolean;

  @ApiPropertyOptional({ description: "变更前内容哈希（sha256，可空）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  beforeHash?: string;

  @ApiPropertyOptional({ description: "变更后内容哈希（sha256，可空）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  afterHash?: string;
}

/** POST .../changes 的请求体：工作区变更摘要的一批文件。 */
export class RecordWorkspaceChangesDto {
  @ApiProperty({
    description: "本轮工作区发生变动的文件（按路径去重，最多 200 个）",
    type: [WorkspaceChangeFileDto],
  })
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => WorkspaceChangeFileDto)
  files: WorkspaceChangeFileDto[];
}
