import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W4-5：Plan 计划卡状态机（DB CHECK 同值，迁移 1790000000286）：
 *
 * ```text
 * proposed ──approve──▶ approved ──exit──▶ exited
 *    │                     │
 *    ├──reject──▶ rejected  └──exit──▶ exited
 * ```
 *
 *  - `proposed`：计划草稿已建，等待批准；
 *  - `approved`：已批准，会话内工具调用受 `allowedScope` 约束；
 *  - `exited`：会话已退出 Plan 模式，旧授权即时失效；
 *  - `rejected`：提案被驳回。
 *
 * 第一批不开放独立的 `executing` 态：批准后即进入受控执行，无需额外状态迁移。
 */
export const AGENT_PLAN_CARD_STATUSES = [
  "proposed",
  "approved",
  "exited",
  "rejected",
] as const;
export type AgentPlanCardStatus = (typeof AGENT_PLAN_CARD_STATUSES)[number];

/** 计划授权范围（批准时只能在提案范围内收紧，不可放宽）。 */
export interface AgentPlanScope {
  /** 允许调用的工具名白名单；缺省 / 空数组 ⇒ 写工具全禁。 */
  tools?: string[];
  /** 允许读写的路径前缀（规范化后按前缀匹配，拒绝 `..` 逃逸）。 */
  pathPrefixes?: string[];
  /** 允许触及的资源类型（描述性标签，供守卫与审计对照）。 */
  resourceTypes?: string[];
  /** 预期副作用数量上限（第一批仅留痕，不做逐次计数拦截）。 */
  maxSideEffects?: number;
}

/** 计划步骤条目：标题 + 说明。 */
export interface AgentPlanStep {
  title: string;
  detail?: string;
}

/**
 * `agent_plan_cards` 表：会话内一次 Plan 模式的计划提案与批准留痕。
 *
 * 与会话行（`agent_sessions`）一对多：退出后旧卡保留为历史留痕，新进入可再建卡。
 * 同一时刻每会话至多一张活跃卡（`proposed` / `approved`），由 partial 唯一索引
 * 兜底，服务层 CAS 二次收敛。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与既有实体同款取舍，避免属性路径名
 * 与物理列名双份漂移）。
 */
@Entity("agent_plan_cards")
export class AgentPlanCard {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 归属会话（`agent_sessions.id`）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 规范化计划内容的 sha256 小写 hex（64 位）；批准时做 TOCTOU 摘要比对。 */
  @Column({ type: "varchar", length: 64 })
  planDigest: string;

  /** 乐观锁：每次条件写 version+1，CAS 谓词带旧 version。 */
  @Column({ type: "int", default: 1 })
  version: number;

  @Column({
    type: "varchar",
    length: 16,
    default: "proposed",
  })
  status: AgentPlanCardStatus;

  /** 进入 Plan 前会话的原模式（`agent_sessions.kind`），退出时原样恢复。 */
  @Column({ type: "varchar", length: 32 })
  baseMode: string;

  /** 计划步骤数组（标题 / 说明）。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  steps: AgentPlanStep[];

  /** 计划涉及资源描述数组。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  resources: string[];

  /** 预期副作用清单。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  sideEffects: string[];

  /** 提案授权范围（批准时可收紧，不可放宽）。 */
  @Column({ type: "jsonb", default: () => "'{}'" })
  allowedScope: AgentPlanScope;

  /** 批准主体标记（`user:<id>` / `user:<username>`，与会话 createdBy 同口径）；未批准为空。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  approvedBy: string | null;

  @Column({ type: "timestamptz", nullable: true })
  approvedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
