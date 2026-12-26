import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import { UpdateAgentSessionFolderContextDto } from "./session-folder-context.dto";

/** 更新会话文件夹请求体（基础元信息 + 可继承工作区上下文配置）。 */
export class UpdateAgentSessionFolderDto extends UpdateAgentSessionFolderContextDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @ApiPropertyOptional({
    type: String,
    maxLength: 80,
    description: "新文件夹名称（若传入则不可为空白，最长 80 字）",
  })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 24,
    description: "新色标；传入 null 或空串清空色标",
  })
  color?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 40,
    description: "新图标标识；传入 null 或空串清空图标",
  })
  icon?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 100000,
    description: "新排序序号（越小越靠前）",
  })
  sortOrder?: number;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "绑定或解除绑定项目 ID（UUID）；传入 null 解除绑定",
  })
  projectId?: string | null;
}
