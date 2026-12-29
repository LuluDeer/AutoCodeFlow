import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * Wave 60：内置 App 清单与绑定回执的对外 DTO。
 *
 * 回执是稳定协议：`status` 四态（applied | conflict | missing | invalid），
 * 客户端据 `reasonCode` 走重试 / 刷新 revision / 绑定会话分支，不可只判 HTTP 码。
 */

export const BUILTIN_APP_BINDING_STATUSES = [
  "applied",
  "conflict",
  "missing",
  "invalid",
] as const;

export type BuiltinAppBindingStatus =
  (typeof BUILTIN_APP_BINDING_STATUSES)[number];

export class BuiltinAppCapabilityDto {
  @ApiProperty({ description: "能力稳定 id（逐项授权用）" })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ description: "是否必须绑定到具体员工会话才能使用" })
  requiresSessionBinding: boolean;
}

export class BuiltinAppManifestItemDto {
  @ApiProperty({ description: "内置 App 的不可变 id" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: ["builtin"] })
  origin: "builtin";

  @ApiProperty()
  version: string;

  @ApiProperty({
    description: "内置 App 为 false（不可卸载）；版本升级移除后转 released",
  })
  uninstallable: boolean;

  @ApiProperty({ type: [BuiltinAppCapabilityDto] })
  capabilities: BuiltinAppCapabilityDto[];
}

export class BuiltinAppManifestDto {
  @ApiProperty()
  manifestVersion: string;

  @ApiProperty({ type: [BuiltinAppManifestItemDto] })
  apps: BuiltinAppManifestItemDto[];
}

export class BuiltinAppBindingReceiptDto {
  @ApiProperty({ enum: [...BUILTIN_APP_BINDING_STATUSES] })
  status: BuiltinAppBindingStatus;

  @ApiPropertyOptional({ nullable: true })
  operationId: string | null;

  @ApiPropertyOptional({ nullable: true })
  appId: string | null;

  @ApiPropertyOptional({ nullable: true })
  sessionId: string | null;

  @ApiProperty({ type: [String] })
  capabilities: string[];

  @ApiPropertyOptional({
    nullable: true,
    description:
      "applied 时为生效后的新 revision；conflict 时为请求声明的 revision",
  })
  revision: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "conflict 时给出当前生效 revision；其余态可空",
  })
  currentRevision: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "稳定原因码（成功为 null）",
  })
  reasonCode: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "附加说明（如 field:owner）",
  })
  detail: string | null;

  @ApiProperty({ description: "是否为同一 operationId + 同内容的幂等重放" })
  replayed: boolean;

  @ApiPropertyOptional({ nullable: true })
  appliedAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "绑定会话当前活跃定时数量（来自既有员工会话服务，便于调用方核对）",
  })
  activeScheduleCount: number | null;
}

export class BuiltinAppBindingViewDto {
  @ApiProperty()
  appId: string;

  @ApiPropertyOptional({ nullable: true })
  sessionId: string | null;

  @ApiProperty({ type: [String] })
  capabilities: string[];

  @ApiProperty()
  revision: number;

  @ApiProperty()
  appliedAt: string;
}

export class BuiltinAppBindingListDto {
  @ApiProperty({ type: [BuiltinAppBindingViewDto] })
  items: BuiltinAppBindingViewDto[];

  @ApiProperty()
  total: number;
}
