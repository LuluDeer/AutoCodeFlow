import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  AGENT_SESSION_FOLDER_SCOPES,
  type AgentSessionFolderScope,
} from "../entities/agent-session-folder.entity";

/** 列表查询过滤参数（均可选，省略时返回全部可见文件夹）。 */
export class ListAgentSessionFoldersQueryDto {
  @IsOptional()
  @IsIn([...AGENT_SESSION_FOLDER_SCOPES])
  @ApiPropertyOptional({
    enum: [...AGENT_SESSION_FOLDER_SCOPES],
    description: "按可见范围过滤：private 或 team",
  })
  scope?: AgentSessionFolderScope;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "按绑定项目 ID 过滤（UUID）",
  })
  projectId?: string;
}

/** 批量放入/拖拽移动会话请求体。 */
export class AddFolderSessionsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUuidShape({ each: true })
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 100,
    description: "要归类到目标文件夹的会话 ID 列表（1–100 个 UUID）",
  })
  sessionIds: string[];

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "拖拽移动场景下的源文件夹 ID；若提供则在放入目标文件夹后同步从源文件夹移出",
  })
  moveFromFolderId?: string | null;
}
