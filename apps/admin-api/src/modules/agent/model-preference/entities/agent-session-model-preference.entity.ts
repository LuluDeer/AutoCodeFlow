import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";
import {
  LLM_GATEWAY_ALIAS_KEYS,
  type LlmGatewayAliasKey,
} from "../../../llm-gateway/llm-gateway-alias";

/** 会话级模型别名档位（封闭字面量数组，与迁移 CHECK 约束及网关别名表一致）。 */
export const SESSION_MODEL_ALIAS_KEYS = LLM_GATEWAY_ALIAS_KEYS;

export type SessionModelAlias = LlmGatewayAliasKey;

/**
 * W44-15（r78 G3）：会话级模型 / Provider 偏好实体。
 *
 * 独立关联表 `agent_session_model_preferences`，以 `session_id` 为主键（每会话至多一行）。
 * 物理列名采用 snake_case，与迁移 `1790000000391-AddSessionModelPreferences.ts` 逐字对齐；
 * 本表不含任何密钥或凭据字段。
 */
@Entity("agent_session_model_preferences")
export class AgentSessionModelPreference {
  /** 归属会话编号（对应 `agent_sessions.id`）。 */
  @PrimaryColumn({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 标准别名档位（`'fast' | 'balanced' | 'reasoning' | null`）。 */
  @Column({ name: "alias", type: "varchar", length: 32, nullable: true })
  alias: SessionModelAlias | null;

  /** 显式指定的 AI Provider 编号（使用 alias 模式时为 null）。 */
  @Column({ name: "provider", type: "varchar", length: 64, nullable: true })
  provider: string | null;

  /** 显式指定的模型名称（使用 alias 模式时为 null）。 */
  @Column({ name: "model", type: "varchar", length: 128, nullable: true })
  model: string | null;

  /** 最近更新人主体标识（如 `user:<username>` 或 `user:<id>`）。 */
  @Column({ name: "updated_by", type: "varchar", length: 64 })
  updatedBy: string;

  /** 最近更新时间。 */
  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  /** 运行时触发自动回落时的最近一次原因留痕（无回落或重设偏好后为 null）。 */
  @Column({
    name: "last_fallback_reason",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  lastFallbackReason: string | null;
}
