import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  APPROVAL_BINARY_DECISION_SOURCES,
  type ApprovalBinaryDecisionSource,
} from "../../approval-center/approval-center.constants";
import { AlertChannel } from "../../notification/notification.service";

/** 审批来源白名单（与审批中心可二元决策来源同源，W41 A-4）。 */
const APPROVAL_SOURCES = APPROVAL_BINARY_DECISION_SOURCES;

/** 投递渠道白名单：审批交互卡片只支持 IM 机器人渠道（dingtalk/feishu/webhook），
 * 从 AlertChannel 派生并排除邮件/企业微信/Slack，避免手抄清单再漏值。 */
const CARD_CHANNELS = Object.values(AlertChannel).filter(
  (c) =>
    c !== AlertChannel.EMAIL &&
    c !== AlertChannel.WECOM &&
    c !== AlertChannel.SLACK,
);

/** POST /api/approval-im/cards 请求体：为指定审批单推送交互卡片。 */
export class SendCardDto {
  @ApiProperty({ enum: APPROVAL_SOURCES, description: "审批来源" })
  @IsIn([...APPROVAL_SOURCES])
  source: ApprovalBinaryDecisionSource;

  @ApiProperty({
    description: "审批决策键（approvalKey / 申请 id）",
    maxLength: 64,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id: string;

  @ApiPropertyOptional({
    enum: CARD_CHANNELS,
    description: "投递渠道（缺省取首个已配置渠道）",
  })
  @IsOptional()
  @IsIn([...CARD_CHANNELS])
  channel?: (typeof CARD_CHANNELS)[number];

  @ApiPropertyOptional({
    description: "收件人标识（外部 id / 群备注，可空）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  recipient?: string;
}

/** 回调请求体（钉钉 / 飞书卡片按钮回传；动作值可嵌在 `value` 内）。 */
export class ApprovalImCallbackDto {
  @ApiProperty({ description: "卡片回调 nonce（与卡片记录绑定）" })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  nonce: string;

  @ApiProperty({ enum: ["approve", "deny"], description: "回调动作" })
  @IsIn(["approve", "deny"])
  action: "approve" | "deny";

  @ApiPropertyOptional({ description: "审批备注（可选）", maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    description: "来源平台（wecom/feishu/dingtalk 等）",
    maxLength: 16,
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  platform?: string;

  @ApiPropertyOptional({ description: "操作人外部 IM id", maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  senderId?: string;

  @ApiPropertyOptional({ description: "按钮回调值（部分渠道嵌套在 value 内）" })
  @IsOptional()
  value?: Record<string, unknown>;
}
