import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  WORKSPACE_INSTRUCTION_SCOPE_TYPES,
  type WorkspaceInstructionScopeType,
} from "../entities/workspace-instruction-doc.entity";

/** GET /agent/workspace-instructions 的查询参数（均可选）。 */
export class ListWorkspaceInstructionsQueryDto {
  @ApiPropertyOptional({
    description: "作用域类型：用户级或项目级",
    enum: WORKSPACE_INSTRUCTION_SCOPE_TYPES as unknown as string[],
  })
  @IsOptional()
  @IsIn(WORKSPACE_INSTRUCTION_SCOPE_TYPES as unknown as string[])
  scopeType?: WorkspaceInstructionScopeType;

  @ApiPropertyOptional({ description: "作用域编号：用户标识或项目编号" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeId?: string;
}

/** PUT /agent/workspace-instructions 的请求体。 */
export class UpsertWorkspaceInstructionDto {
  @ApiProperty({
    description: "作用域类型：用户级或项目级",
    enum: WORKSPACE_INSTRUCTION_SCOPE_TYPES as unknown as string[],
  })
  @IsString()
  @IsIn(WORKSPACE_INSTRUCTION_SCOPE_TYPES as unknown as string[])
  scopeType: WorkspaceInstructionScopeType;

  @ApiProperty({ description: "作用域编号：用户标识或项目编号" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  scopeId: string;

  @ApiProperty({ description: "指令文件路径，同一作用域内唯一" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  path: string;

  @ApiProperty({ description: "指令正文" })
  @IsString()
  content: string;

  @ApiPropertyOptional({ description: "是否启用，未提供时保持原值" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
