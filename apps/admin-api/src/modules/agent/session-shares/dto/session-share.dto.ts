import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  SESSION_SHARE_STATUSES,
  SESSION_SHARE_VISIBILITIES,
  type SessionShareSnapshotPayload,
  type SessionShareStatus,
  type SessionShareVisibility,
} from "../entities/agent-session-share.entity";

/** 分享链接有效时长边界（小时）：1 小时 ~ 30 天（720 小时）。 */
export const SESSION_SHARE_MIN_EXPIRES_HOURS = 1;
export const SESSION_SHARE_MAX_EXPIRES_HOURS = 720;

export class CreateAgentSessionShareDto {
  @ApiPropertyOptional({
    description: "有效期（小时，1–720）。省略时表示不过期（直至手动吊销）。",
    minimum: SESSION_SHARE_MIN_EXPIRES_HOURS,
    maximum: SESSION_SHARE_MAX_EXPIRES_HOURS,
    example: 168,
  })
  @IsOptional()
  @IsInt()
  @Min(SESSION_SHARE_MIN_EXPIRES_HOURS)
  @Max(SESSION_SHARE_MAX_EXPIRES_HOURS)
  expiresInHours?: number;

  @ApiPropertyOptional({
    description: "分享说明备注（可选，最长 2000 字符；入库前经脱敏清洗）。",
    maxLength: 2000,
    example: "供排查 12-26 支付延迟事件参考，已隐藏敏感凭据",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @ApiPropertyOptional({
    description: "自定义分享标题（可选，最长 200 字符；默认取会话标题）。",
    maxLength: 200,
    example: "线上故障排查复盘快照",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    description:
      "是否在快照中包含脱敏后的工具调用参数与输出正文；默认 false（仅保留工具摘要元数据）。",
    default: false,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  includeToolOutputs?: boolean;

  @ApiPropertyOptional({
    description:
      "分享可见性范围：authenticated_team（默认，已登录团队成员凭链接只读）或 private_link（仅持链接的已登录成员只读）。",
    enum: SESSION_SHARE_VISIBILITIES,
    default: "authenticated_team",
    example: "authenticated_team",
  })
  @IsOptional()
  @IsIn(SESSION_SHARE_VISIBILITIES)
  visibility?: SessionShareVisibility;
}

export class AgentSessionShareMetaDto {
  @ApiProperty({
    description: "分享记录编号（UUID）",
    format: "uuid",
  })
  id: string;

  @ApiProperty({
    description: "源 Agent 会话编号（UUID）",
    format: "uuid",
  })
  sessionId: string;

  @ApiProperty({
    description: "分享访问码前 12 位展示前缀（不可还原完整分享码）",
    example: "acfsh_a1b2c3",
  })
  tokenPrefix: string;

  @ApiProperty({
    description: "创建人用户编号（users.id，integer）",
    example: 42,
  })
  createdBy: number;

  @ApiProperty({
    description: "分享快照标题",
    example: "线上故障排查复盘快照",
  })
  title: string;

  @ApiProperty({
    description: "分享说明备注",
    nullable: true,
    type: String,
  })
  note: string | null;

  @ApiProperty({
    description: "分享可见性范围",
    enum: SESSION_SHARE_VISIBILITIES,
    example: "authenticated_team",
  })
  visibility: SessionShareVisibility;

  @ApiProperty({
    description: "当前生命周期状态",
    enum: SESSION_SHARE_STATUSES,
    example: "active",
  })
  status: SessionShareStatus;

  @ApiProperty({
    description: "冻结快照的 SHA-256 完整性校验摘要",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  snapshotSha256: string;

  @ApiProperty({
    description: "过期时间（ISO-8601）；null 表示不自动过期",
    nullable: true,
    type: String,
    format: "date-time",
  })
  expiresAt: string | null;

  @ApiProperty({
    description: "吊销时间（ISO-8601）；null 表示未吊销",
    nullable: true,
    type: String,
    format: "date-time",
  })
  revokedAt: string | null;

  @ApiProperty({
    description: "累计有效浏览次数",
    example: 3,
  })
  viewCount: number;

  @ApiProperty({
    description: "最近一次有效浏览时间（ISO-8601）",
    nullable: true,
    type: String,
    format: "date-time",
  })
  lastViewedAt: string | null;

  @ApiProperty({
    description: "创建时间（ISO-8601）",
    format: "date-time",
  })
  createdAt: string;
}

export class CreateAgentSessionShareResponseDto {
  @ApiProperty({
    description: "新建分享元数据（不含完整快照正文）",
    type: AgentSessionShareMetaDto,
  })
  share: AgentSessionShareMetaDto;

  @ApiProperty({
    description:
      "高熵明文分享访问码（acfsh_ 前缀），仅在创建响应返回这一次，服务端永不存储明文。",
    example:
      "acfsh_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  })
  shareToken: string;

  @ApiProperty({
    description: "相对访问路径（前端可拼接站点源生成完整分享链接）",
    example:
      "/shared-sessions/acfsh_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  })
  sharePath: string;

  @ApiProperty({
    description: "冻结快照的 SHA-256 完整性摘要",
  })
  snapshotSha256: string;
}

export class AgentSessionShareListResponseDto {
  @ApiProperty({
    description: "源 Agent 会话编号（UUID）",
    format: "uuid",
  })
  sessionId: string;

  @ApiProperty({
    description:
      "该会话下的分享元数据列表（按创建时间倒序，不含 snapshotJson 全文）",
    type: [AgentSessionShareMetaDto],
  })
  items: AgentSessionShareMetaDto[];

  @ApiProperty({
    description: "分享记录总数",
    example: 2,
  })
  total: number;
}

export class RevokeAgentSessionShareResponseDto {
  @ApiProperty({ description: "分享记录编号（UUID）", format: "uuid" })
  id: string;

  @ApiProperty({ description: "源会话编号（UUID）", format: "uuid" })
  sessionId: string;

  @ApiProperty({
    description: "吊销后的状态",
    enum: ["revoked"],
    example: "revoked",
  })
  status: "revoked";

  @ApiProperty({
    description: "吊销时间戳（ISO-8601）",
    format: "date-time",
  })
  revokedAt: string;

  @ApiProperty({
    description: "是否此前已处于吊销状态（幂等语义标记）",
    example: false,
  })
  alreadyRevoked: boolean;
}

export class SharedAgentSessionReadResponseDto {
  @ApiProperty({ description: "分享记录编号（UUID）", format: "uuid" })
  id: string;

  @ApiProperty({ description: "源会话编号（UUID）", format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "分享访问码展示前缀", example: "acfsh_a1b2c3" })
  tokenPrefix: string;

  @ApiProperty({ description: "创建人用户编号（integer）", example: 42 })
  createdBy: number;

  @ApiProperty({ description: "分享标题" })
  title: string;

  @ApiProperty({ description: "分享备注", nullable: true, type: String })
  note: string | null;

  @ApiProperty({
    description: "分享可见性范围",
    enum: SESSION_SHARE_VISIBILITIES,
  })
  visibility: SessionShareVisibility;

  @ApiProperty({
    description: "分享状态（有效访问恒为 active）",
    enum: ["active"],
    example: "active",
  })
  status: "active";

  @ApiProperty({
    description: "过期时间（ISO-8601）",
    nullable: true,
    type: String,
    format: "date-time",
  })
  expiresAt: string | null;

  @ApiProperty({ description: "包含本次浏览后的累计浏览次数", example: 4 })
  viewCount: number;

  @ApiProperty({
    description: "本次浏览时间戳（ISO-8601）",
    format: "date-time",
  })
  lastViewedAt: string;

  @ApiProperty({ description: "分享创建时间（ISO-8601）", format: "date-time" })
  createdAt: string;

  @ApiProperty({ description: "快照规范化 JSON 的 SHA-256 摘要" })
  snapshotSha256: string;

  @ApiProperty({
    description:
      "读时重算规范化快照 SHA-256 与库内落盘摘要是否一致（防篡改核验结果）",
    example: true,
  })
  integrityVerified: boolean;

  @ApiProperty({
    description: "创建瞬间冻结并已完成彻底脱敏清洗的只读会话快照正文",
    type: Object,
  })
  snapshot: SessionShareSnapshotPayload;
}
