import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsInt, Min } from "class-validator";
import type { ApplicationShareRole } from "../entities/application-share.entity";

export const APPLICATION_SHARE_ROLES: readonly ApplicationShareRole[] = [
  "viewer",
  "editor",
] as const;
export const APPLICATION_SHARES_MAX_PER_APP = 100;

export class CreateApplicationShareDto {
  @ApiProperty({ type: Number, minimum: 1, description: "被授权用户 ID" })
  @IsInt()
  @Min(1)
  userId: number;

  @ApiProperty({
    enum: APPLICATION_SHARE_ROLES,
    description: "分享角色：viewer（只读）或 editor（可更新应用）",
  })
  @IsIn(APPLICATION_SHARE_ROLES)
  role: ApplicationShareRole;
}

export class ApplicationShareItemDto {
  @ApiProperty({ type: Number })
  userId: number;

  @ApiProperty({ type: String })
  username: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  displayName: string | null;

  @ApiProperty({ enum: APPLICATION_SHARE_ROLES })
  role: ApplicationShareRole;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;
}

export class ApplicationShareListResponseDto {
  @ApiProperty({ type: [ApplicationShareItemDto] })
  items: ApplicationShareItemDto[];

  @ApiProperty({ type: Number })
  total: number;
}

export class ApplicationShareUpsertResponseDto {
  @ApiProperty({ type: ApplicationShareItemDto })
  item: ApplicationShareItemDto;
}

export class ApplicationShareDeleteResponseDto {
  @ApiProperty({ type: Boolean })
  ok: boolean;
}
