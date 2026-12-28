import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import type { CapabilityInstallScopeType } from "../entities/capability-installation.entity";

/**
 * R38 / P0-4：`POST /api/capabilities/:key/install` 的请求体。
 *
 * 三个字段的口径：
 *   · `version` 可选：省略 = 装注册表**当前**版本。显式给了一个不等于当前版本的号
 *     会被 409 拒（`CAPABILITY_INSTALL_VERSION_UNAVAILABLE`）——P0-2 的版本历史尚未
 *     落地，此时"装 v1"没有任何可回放的发布物，假装接受才是撒谎。
 *   · `scopeType` 三值闭包 user | project | employee（与迁移的 CHECK 同源）。
 *   · `scopeId` 仅 user 作用域可省略（省略 = 我自己）；project/employee 必填，
 *     可达性由 service 校验，不可达一律 404（不透露目标是否存在）。
 */
export class InstallCapabilityDto {
  @ApiPropertyOptional({
    description:
      "要安装的版本；省略即注册表当前版本（给不等于当前版本的号会被拒）",
    example: "1.0.0",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  version?: string;

  @ApiProperty({
    enum: ["user", "project", "employee"],
    description:
      "安装作用域：user（我）| project（我的项目）| employee（我的数字员工）",
    example: "user",
  })
  @IsIn(["user", "project", "employee"])
  scopeType: CapabilityInstallScopeType;

  @ApiPropertyOptional({
    description:
      "安装目标标识：user 省略即本人；project 为项目标识；employee 为数字员工标识",
    example: "0f7d2c1e-8a4b-4c6f-9d2e-1a2b3c4d5e6f",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeId?: string;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description:
      "安装或升级时的配置/参数快照（写入修订历史，可用于版本对比与一键回滚）",
    example: { timeoutMs: 5000, retries: 2 },
  })
  @IsOptional()
  @IsObject()
  configSnapshot?: Record<string, unknown>;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "本次安装/升级/配置更新的变更备注（写入修订历史）",
    example: "Upgrade to 2.0.0 with increased timeout",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  changeNote?: string;
}
