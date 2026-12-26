import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { RUNTIME_KILL_SWITCH_SCOPES } from "../entities/runtime-kill-switch.entity";

/**
 * POST /agent/kill-switch 请求体。
 *
 * `scope` 省略时等同于 global（若同时给了 scopeId，则视为 project，方便调用方
 * 只传 `{scopeId}` 指定项目）。`reason` 必填且 trim 后不能为空。
 */
export class SetKillSwitchDto {
  @ApiPropertyOptional({
    enum: RUNTIME_KILL_SWITCH_SCOPES,
    default: "global",
    description: "作用域：global=全局停机；project=只停指定项目（默认 global）",
  })
  @IsOptional()
  @IsIn(RUNTIME_KILL_SWITCH_SCOPES)
  scope?: "global" | "project";

  @ApiPropertyOptional({
    description: "scope=project 时必填的项目标识（1..128 字符）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  scopeId?: string;

  @ApiProperty({ description: "true=拉闸（暂停）；false=解除暂停" })
  @IsBoolean()
  paused: boolean;

  @ApiProperty({
    description: "操作原因（必填，trim 后 1..500 字符）",
    maxLength: 500,
    example: "事故应急：停止全部 Agent 运行",
  })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

/** POST /agent/kill-switch/resume 请求体（pause=false 的显式便捷入口）。 */
export class ResumeKillSwitchDto {
  @ApiPropertyOptional({
    enum: RUNTIME_KILL_SWITCH_SCOPES,
    default: "global",
    description: "作用域：global 或 project（默认 global）",
  })
  @IsOptional()
  @IsIn(RUNTIME_KILL_SWITCH_SCOPES)
  scope?: "global" | "project";

  @ApiPropertyOptional({
    description: "scope=project 时必填的项目标识",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  scopeId?: string;

  @ApiProperty({
    description: "恢复原因（必填，trim 后 1..500 字符）",
    maxLength: 500,
  })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

/** GET /agent/kill-switch 的单个闸状态视图（global 与 projects 共用）。 */
export class KillSwitchStateEntryDto {
  @ApiProperty({ description: "是否处于暂停（拉闸）状态" })
  paused: boolean;

  @ApiProperty({ description: "最近一次操作的原因" })
  reason: string;

  @ApiProperty({ description: "最近一次操作的操作者（用户名）" })
  by: string;

  @ApiProperty({ description: "最近一次操作的时间（ISO 8601）" })
  at: string;
}

/** projects[] 的元素：闸状态 + 所属 scopeId。 */
export class KillSwitchProjectStateDto extends KillSwitchStateEntryDto {
  @ApiProperty({ description: "项目标识（scopeId）" })
  scopeId: string;
}

/** GET /agent/kill-switch 响应体。 */
export class KillSwitchStateDto {
  @ApiProperty({
    type: KillSwitchStateEntryDto,
    nullable: true,
    description: "全局闸状态；从未设置过 global 闸时为 null",
  })
  global: KillSwitchStateEntryDto | null;

  @ApiProperty({
    type: [KillSwitchProjectStateDto],
    description: "项目级闸状态列表",
  })
  projects: KillSwitchProjectStateDto[];
}

/** GET /agent/kill-switch/active 响应体：供管理台顶部红条实时展示生效拉闸态。 */
export class KillSwitchActiveSnapshotDto {
  @ApiProperty({ description: "是否存在任意生效拉闸（全局或任一项目）" })
  anyActive: boolean;

  @ApiProperty({ description: "全局停机闸是否处于拉闸态" })
  globalPaused: boolean;

  @ApiProperty({
    type: KillSwitchStateEntryDto,
    nullable: true,
    description: "全局拉闸详情；全局未拉闸时为 null",
  })
  global: KillSwitchStateEntryDto | null;

  @ApiProperty({
    type: [KillSwitchProjectStateDto],
    description: "当前处于拉闸态（paused=true）的项目列表",
  })
  activeProjects: KillSwitchProjectStateDto[];

  @ApiProperty({ description: "当前处于拉闸态的项目数" })
  activeProjectCount: number;

  @ApiProperty({ description: "快照采样时间（ISO 8601）" })
  checkedAt: string;
}
