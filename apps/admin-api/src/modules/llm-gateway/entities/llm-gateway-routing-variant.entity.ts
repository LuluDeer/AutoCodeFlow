import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W17-4：LLM 网关模型路由 A/B 变体（一行 = 某 alias 的一个候选 model）。
 *
 * 迁移 1790000000336 是唯一 DDL 事实源：
 * - `weight` 0..100（CHECK），同 alias 的权重和 ≤ 100（写入口校验）；
 * - `(alias, model)` UNIQUE；
 * - `enabled=false` 或 `weight=0` 的候选跳过；全不可用时回落原 alias 解析。
 *
 * 只存路由配置（alias / model / weight / enabled），不存请求正文或凭据。
 */
@Entity("llm_gateway_routing_variants")
@Index("uq_llm_gateway_routing_variants_alias_model", ["alias", "model"], {
  unique: true,
})
@Index("idx_llm_gateway_routing_variants_alias", ["alias"])
export class LlmGatewayRoutingVariant {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被路由的稳定别名（如 fast / balanced / reasoning）。 */
  @Column({ type: "varchar", length: 128 })
  alias: string;

  /** 该 alias 下的候选模型名。 */
  @Column({ type: "varchar", length: 128 })
  model: string;

  /** 权重（0..100 整数）；0 权重跳过，同 alias 权重和 ≤ 100。 */
  @Column({ type: "int", default: 0 })
  weight: number;

  /** 是否启用该变体；全禁用回落原 alias 解析。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
