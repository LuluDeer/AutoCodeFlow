import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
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
  AGENT_SESSION_FOLDER_MEMORY_MODES,
  AGENT_SESSION_FOLDER_SCOPES,
  SESSION_FOLDER_KB_PREFIX_MAX_LENGTH,
  SESSION_FOLDER_MAX_BOUND_KB_DOCS,
  SESSION_FOLDER_MODEL_REF_MAX_LENGTH,
  SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
  SESSION_FOLDER_WORKING_DIR_MAX_LENGTH,
  type AgentSessionFolderMemoryMode,
  type AgentSessionFolderScope,
} from "../entities/agent-session-folder.entity";

/** 创建会话文件夹请求体（支持初始化可继承工作区上下文配置）。 */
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

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
    description:
      "可选受控追加式文件夹系统指令层（上限 4,000 字符；永不覆盖管理员安全护栏）",
  })
  systemPromptOverride?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_FOLDER_MAX_BOUND_KB_DOCS)
  @IsUuidShape({ each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: SESSION_FOLDER_MAX_BOUND_KB_DOCS,
    default: [],
    description: "可选绑定的知识库文档 UUID 列表（最多 20 篇）",
  })
  boundKbDocIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_KB_PREFIX_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_KB_PREFIX_MAX_LENGTH,
    description: "可选绑定的知识库目录前缀（最长 200 字符）",
  })
  kbFolderPrefix?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_MODEL_REF_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_MODEL_REF_MAX_LENGTH,
    description: "可选默认模型引用（别名或 provider/model，最长 160 字符）",
  })
  defaultModelRef?: string | null;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "可选默认数字员工 ID（UUID）",
  })
  defaultEmployeeId?: string | null;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "可选默认执行器 ID（UUID）",
  })
  defaultExecutorId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_WORKING_DIR_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_WORKING_DIR_MAX_LENGTH,
    description: "可选默认工作目录路径（最长 512 字符）",
  })
  defaultWorkingDir?: string | null;

  @IsOptional()
  @IsIn([...AGENT_SESSION_FOLDER_MEMORY_MODES])
  @ApiPropertyOptional({
    enum: [...AGENT_SESSION_FOLDER_MEMORY_MODES],
    default: "inherit",
    description: "记忆隔离模式：inherit | folder_only | disabled",
  })
  memoryMode?: AgentSessionFolderMemoryMode;
}
