import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";

/** POST /agent/session-worktrees 的请求体。 */
export class CreateSessionWorktreeDto {
  @ApiProperty({ description: "会话 id（uuid）" })
  @IsUUID()
  sessionId: string;

  @ApiProperty({ description: "主仓库根目录（绝对路径，≤1024 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  repoPath: string;

  @ApiPropertyOptional({
    description: "基线分支名（可空，与 baseCommit 二选一）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  baseBranch?: string | null;

  @ApiPropertyOptional({ description: "基线提交（可空，优先于 baseBranch）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  baseCommit?: string | null;
}

/** GET /agent/session-worktrees?sessionId= 的查询参数。 */
export class ListSessionWorktreesQueryDto {
  @ApiProperty({ description: "会话 id（uuid）" })
  @IsUUID()
  sessionId: string;
}
