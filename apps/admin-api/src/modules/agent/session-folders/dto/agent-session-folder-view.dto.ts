import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  AGENT_SESSION_FOLDER_MEMORY_MODES,
  AGENT_SESSION_FOLDER_SCOPES,
  type AgentSessionFolderMemoryMode,
  type AgentSessionFolderScope,
} from "../entities/agent-session-folder.entity";

/** 单个会话文件夹视图（附受治理可继承上下文配置与当前用户可见会话列表）。 */
export class AgentSessionFolderViewDto {
  @ApiProperty({ description: "文件夹 ID（UUID）" })
  id: string;

  @ApiProperty({ description: "属主用户 ID（users.id）" })
  ownerUserId: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "绑定项目 ID（UUID）；null 表示未绑定特定项目",
  })
  projectId: string | null;

  @ApiProperty({
    enum: [...AGENT_SESSION_FOLDER_SCOPES],
    description: "可见性范围：private（个人私有）或 team（团队共享）",
  })
  scope: AgentSessionFolderScope;

  @ApiProperty({ description: "文件夹名称" })
  name: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "色标",
  })
  color: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "图标标识",
  })
  icon: string | null;

  @ApiProperty({ description: "排序序号（越小越靠前）" })
  sortOrder: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "受控追加式文件夹系统指令层（上限 4,000 字符；永不覆盖管理员安全护栏）",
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
    description: "是否配置了任意非默认可继承上下文覆盖",
  })
  hasContextOverrides: boolean;

  @ApiProperty({
    description: "文件夹内对当前用户可见的会话数量",
  })
  sessionCount: number;

  @ApiProperty({
    type: [String],
    description: "文件夹内对当前用户可见的会话 ID 列表（按归类时间倒序）",
  })
  sessionIds: string[];

  @ApiProperty({ type: String, format: "date-time", description: "创建时间" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time", description: "更新时间" })
  updatedAt: Date;
}

/** 文件夹列表响应信封（一次拉取即可渲染侧栏分组树）。 */
export class AgentSessionFolderListDto {
  @ApiProperty({
    type: [AgentSessionFolderViewDto],
    description: "当前用户可见的全部文件夹（本人私有 + 可见团队共享）",
  })
  items: AgentSessionFolderViewDto[];

  @ApiProperty({
    type: "object",
    additionalProperties: {
      type: "array",
      items: { type: "string" },
    },
    description:
      "会话 ID → 所属文件夹 ID 列表的反向映射，便于前端侧栏快速计算未分组会话与分组标签",
  })
  sessionFolderMap: Record<string, string[]>;
}

/** 批量放入 / 拖拽移动会话的结果视图。 */
export class FolderSessionsMutationResultDto {
  @ApiProperty({ description: "目标文件夹 ID（UUID）" })
  folderId: string;

  @ApiProperty({
    description: "本次新归类进入目标文件夹的会话数（已在文件夹内的幂等跳过）",
  })
  addedCount: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "拖拽移动时的源文件夹 ID；普通归类为 null",
  })
  movedFromFolderId: string | null;

  @ApiProperty({
    description: "从源文件夹同步移出的关联条数",
  })
  removedFromSourceCount: number;

  @ApiProperty({
    description: "变更后目标文件夹内对当前用户可见的会话总数",
  })
  sessionCount: number;

  @ApiProperty({
    type: [String],
    description: "变更后目标文件夹内对当前用户可见的会话 ID 列表",
  })
  sessionIds: string[];
}
