import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  AGENT_SESSION_FOLDER_SCOPES,
  type AgentSessionFolderScope,
} from "../entities/agent-session-folder.entity";

/** 创建会话文件夹请求体。 */
export class CreateAgentSessionFolderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @ApiProperty({
    maxLength: 80,
    description: "文件夹名称（非空，最长 80 字）",
    example: "生产故障排查",
  })
  name: string;

  @IsOptional()
  @IsIn([...AGENT_SESSION_FOLDER_SCOPES])
  @ApiPropertyOptional({
    enum: [...AGENT_SESSION_FOLDER_SCOPES],
    default: "private",
    description: "可见性范围：private（个人私有）或 team（团队共享）",
  })
  scope?: AgentSessionFolderScope;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "可选绑定项目 ID（UUID）；null/省略表示未绑定特定项目",
  })
  projectId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 24,
    description: "可选色标（如 #3b82f6 或语义色名）",
    example: "#3b82f6",
  })
  color?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 40,
    description: "可选图标标识（图标名或表情，最长 40 字符）",
    example: "folder",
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
    description: "排序序号（越小越靠前；省略时追加到末尾）",
  })
  sortOrder?: number;
}
