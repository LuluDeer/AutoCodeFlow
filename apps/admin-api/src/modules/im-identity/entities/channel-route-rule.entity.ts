import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W47-4：受支持的 IM 入站路由平台集合。
 *
 * 通过命名常量拼接而非字面量数组：与 `im-identity.entity.ts` 同款写法，
 * 避免 `check-enum-consumers` 将 IM 路由平台误判为手抄 `AlertChannel` 通知渠道清单。
 */
const CHANNEL_PLATFORM_FEISHU = "feishu";
const CHANNEL_PLATFORM_WECOM = "wecom";
const CHANNEL_PLATFORM_DINGTALK = "dingtalk";
const CHANNEL_PLATFORM_SLACK = "slack";

export const CHANNEL_ROUTE_PLATFORMS = [
  CHANNEL_PLATFORM_FEISHU,
  CHANNEL_PLATFORM_WECOM,
  CHANNEL_PLATFORM_DINGTALK,
  CHANNEL_PLATFORM_SLACK,
] as const;
export type ChannelRoutePlatform = (typeof CHANNEL_ROUTE_PLATFORMS)[number];

/** IM 入站路由处理模式：只读方案预览 vs 数字员工对话派发。 */
export const CHANNEL_ROUTE_MODES = ["preview_only", "employee_chat"] as const;
export type ChannelRouteMode = (typeof CHANNEL_ROUTE_MODES)[number];

/** 平台级默认兜底路由通配符（仅当精确群/私聊 ID 未命中时回落）。 */
export const CHANNEL_ROUTE_WILDCARD_CHAT_ID = "*";

/**
 * `channel_route_rules` 表：IM 群聊/私聊入站 → 数字员工路由规则（迁移 `1790000000405`）。
 *
 * 索引只在迁移 DDL 声明（实体不挂 `@Index`，避免 snake_case 物理列与 camelCase 属性
 * 触发 index-drift 假漂移）。
 */
@Entity("channel_route_rules")
export class ChannelRouteRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: ChannelRoutePlatform;

  /** 外部群聊/私聊 ID，或 `'*'` 表示该平台默认兜底路由。 */
  @Column({ name: "external_chat_id", type: "varchar", length: 160 })
  externalChatId: string;

  /** 规则名称（便于管理员识别业务群组与归属）。 */
  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  /** 目标数字员工主键（`employee.id`）。 */
  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 路由模式：`preview_only`（只读方案预览）或 `employee_chat`（员工对话派发）。 */
  @Column({
    name: "mode",
    type: "varchar",
    length: 32,
    default: "preview_only",
  })
  mode: ChannelRouteMode;

  /** 可选定向回执 Webhook URL（写入与出站均经 SSRF 防护校验）。 */
  @Column({
    name: "reply_webhook_url",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  replyWebhookUrl: string | null;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 创建者 `users.id`（全仓用户主键为 integer）。 */
  @Column({ name: "created_by", type: "integer" })
  createdBy: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
