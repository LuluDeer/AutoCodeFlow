import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";
import { microUsdTransformer } from "./model-price.entity";
import type { LlmGatewayRoutingReason } from "../llm-gateway-routing-variants";

/** 网关调用台账状态封闭值（与迁移 CHECK 逐字一致；不用 PG enum）。 */
export const LLM_GATEWAY_LOG_STATUSES = [
  "ok",
  "error",
  "denied",
  "rate_limited",
] as const;

export type LlmGatewayLogStatus = (typeof LLM_GATEWAY_LOG_STATUSES)[number];

/**
 * W4-1：网关调用台账（每次调用一行，归因 + 限流 / 白名单排查用）。
 *
 * 只存模型名、token 计数、成本估算、延迟与错误码；**绝不存请求 / 响应明文正文与密钥**。
 */
@Entity("llm_gateway_call_logs")
@Index("idx_llm_gateway_logs_key_created", ["apiKeyId", "createdAt"])
export class LlmGatewayCallLog {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** `api_keys.id`。 */
  @Column({ type: "int" })
  apiKeyId: number;

  /** 客户端原始请求的模型名（真实模型名或别名）。 */
  @Column({ type: "varchar", length: 128 })
  modelRequested: string;

  /** 别名解析后的实际模型名；未解析 / 拒绝时为 NULL。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  modelResolved: string | null;

  /** 调用结果状态：成功 / 上游失败 / 白名单拒绝 / 限流拒绝。 */
  @Column({ type: "varchar", length: 16 })
  status: LlmGatewayLogStatus;

  @Column({ type: "int", default: 0 })
  promptTokens: number;

  @Column({ type: "int", default: 0 })
  completionTokens: number;

  @Column({ type: "int", default: 0 })
  latencyMs: number;

  /** 业务错误码（分片常量名）；成功时为 NULL。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  errorCode: string | null;

  /** W17-4 路由决策：命中的变体 model（无变体路由 / 回落时为 NULL）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  routingVariant: string | null;

  /** W17-4 路由决策原因：weighted / explicit / fallback / single。 */
  @Column({ type: "varchar", length: 32, nullable: true })
  routingReason: LlmGatewayRoutingReason | null;

  /** 本次调用估算成本（微美元，整数）；无价格时为 0。 */
  @Column({ type: "bigint", default: 0, transformer: microUsdTransformer })
  costMicroUsd: number;

  /** 成本估算所用单价版本（生效时间 ISO 串）；无价格时为 NULL。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  pricingVersion: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
