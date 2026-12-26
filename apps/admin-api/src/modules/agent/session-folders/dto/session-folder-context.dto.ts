import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  AGENT_SESSION_FOLDER_MEMORY_MODES,
  SESSION_FOLDER_KB_PREFIX_MAX_LENGTH,
  SESSION_FOLDER_MAX_BOUND_KB_DOCS,
  SESSION_FOLDER_MODEL_REF_MAX_LENGTH,
  SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
  SESSION_FOLDER_WORKING_DIR_MAX_LENGTH,
  type AgentSessionFolderMemoryMode,
} from "../entities/agent-session-folder.entity";

/**
 * 更新会话文件夹可继承上下文配置请求体（`PATCH /agent/session-folders/:id/context`）。
 *
 * 所有字段均可选；省略的字段保持原值，传入 `null` 或空串可清空对应可空配置
 * （`boundKbDocIds` 传入 `[]` 或 `null` 清空绑定文档；`memoryMode` 传入 `null` 恢复为 `inherit`）。
 */
export class UpdateAgentSessionFolderContextDto {
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
    description:
      "受控追加式文件夹系统指令层（上限 4,000 字符；永不覆盖管理员安全护栏）；传入 null 或空串清空",
    example: "优先核对支付网关变更单与近 24h 告警趋势，再给出回滚建议。",
  })
  systemPromptOverride?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_FOLDER_MAX_BOUND_KB_DOCS)
  @IsUuidShape({ each: true })
  @ApiPropertyOptional({
    type: [String],
    nullable: true,
    maxItems: SESSION_FOLDER_MAX_BOUND_KB_DOCS,
    description:
      "绑定的知识库文档 UUID 列表（最多 20 篇，自动去重）；传入 [] 或 null 清空",
  })
  boundKbDocIds?: string[] | null;

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_KB_PREFIX_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_KB_PREFIX_MAX_LENGTH,
    description:
      "绑定的知识库目录前缀（最长 200 字符，禁止 .. 路径穿越）；传入 null 或空串清空",
    example: "runbooks/payment-gateway/",
  })
  kbFolderPrefix?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_MODEL_REF_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_MODEL_REF_MAX_LENGTH,
    description:
      "默认模型引用（别名如 balanced/reasoning 或 provider/model，最长 160 字符）；传入 null 或空串清空",
    example: "reasoning",
  })
  defaultModelRef?: string | null;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认数字员工 ID（UUID）；传入 null 清空",
  })
  defaultEmployeeId?: string | null;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认执行器 ID（UUID）；传入 null 清空",
  })
  defaultExecutorId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(SESSION_FOLDER_WORKING_DIR_MAX_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SESSION_FOLDER_WORKING_DIR_MAX_LENGTH,
    description:
      "默认工作目录路径（最长 512 字符，禁止 .. 路径穿越与控制字符）；传入 null 或空串清空",
    example: "/srv/workspaces/payment-gateway",
  })
  defaultWorkingDir?: string | null;

  @IsOptional()
  @IsIn([...AGENT_SESSION_FOLDER_MEMORY_MODES])
  @ApiPropertyOptional({
    enum: [...AGENT_SESSION_FOLDER_MEMORY_MODES],
    nullable: true,
    default: "inherit",
    description:
      "记忆隔离模式：inherit（继承全局/默认）| folder_only（仅本文件夹隔离，防跨项目记忆污染）| disabled（禁用记忆）",
  })
  memoryMode?: AgentSessionFolderMemoryMode | null;
}

/**
 * 解析后的文件夹可继承上下文快照（`GET /agent/session-folders/:id/effective-context`
 * 及 `AgentSessionFoldersService.resolveFolderContextForSession` 返回形态）。
 */
export class EffectiveSessionFolderContextDto {
  @ApiProperty({ description: "文件夹 ID（UUID）" })
  folderId: string;

  @ApiProperty({ description: "文件夹名称" })
  folderName: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "受控追加式文件夹系统指令层（最多 4,000 字符；作为追加层注入，永不覆盖管理员安全护栏）",
  })
  systemPromptOverride: string | null;

  @ApiProperty({
    type: [String],
    description: "绑定的知识库文档 UUID 列表（最多 20 篇）",
  })
  boundKbDocIds: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "绑定的知识库目录前缀",
  })
  kbFolderPrefix: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认模型引用（别名或 provider/model）",
  })
  defaultModelRef: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认数字员工 ID（UUID）",
  })
  defaultEmployeeId: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认执行器 ID（UUID）",
  })
  defaultExecutorId: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "默认工作目录路径",
  })
  defaultWorkingDir: string | null;

  @ApiProperty({
    enum: [...AGENT_SESSION_FOLDER_MEMORY_MODES],
    description: "记忆隔离模式：inherit | folder_only | disabled",
  })
  memoryMode: AgentSessionFolderMemoryMode;

  @ApiProperty({
    description:
      "当前文件夹是否配置了任意非默认可继承上下文覆盖（任一上下文字段非空或 memoryMode !== 'inherit'）",
  })
  hasContextOverrides: boolean;
}
