import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from "typeorm";

/**
 * AUTH-03: scope levels for limited API Keys.
 *
 * - `readonly`: all GET endpoints.
 * - `trigger`: readonly + POST task trigger endpoints (CI/CD dispatch).
 * - `manage`: every non-excluded write endpoint.
 *
 * Hard exclusions (never reachable with an API Key, any scope):
 * /api-keys management endpoints are JWT-only — a leaked key must never be
 * able to mint/replace credentials for itself.
 */
export type ApiKeyScope = "readonly" | "trigger" | "manage";

/**
 * R38 · A2A P0-4：这条 key 代表谁在调用（迁移 1790000000257）。
 *
 * - `user`：人类属主自用的 key（**默认**，存量行零回填）；
 * - `system`：平台内部主体（定时/服务身份）；
 * - `agent`：外部集成方，必须同时带 `agentRef`（如 `org:acme/agent:planner`）。
 *
 * 三值封闭在 varchar + CHECK 里（同 `employee_grant.principal_kind` 口径），不用 PG
 * enum：加值只改 CHECK，不动列类型。
 */
export type ApiKeyPrincipalKind = "user" | "system" | "agent";

/** 合法值域。与迁移 CHECK 的取值集合逐字一致；DTO 的 @IsIn 与校验层共用。 */
export const API_KEY_PRINCIPAL_KINDS: readonly ApiKeyPrincipalKind[] = [
  "user",
  "system",
  "agent",
];

/**
 * NF-01: extended scope vocabulary (migration 1790000000005).
 *
 * The legacy `scope` column keeps the three-tier ApiKeyScope for backward
 * compatibility and display. The nullable `scopes` column stores a
 * space-separated word list granting narrow domains beyond the legacy
 * tiers:
 *   - `task:trigger` — CI/script trigger of a single task via
 *     POST /tasks/:id/trigger without a user JWT;
 *   - `task:logs` — read execution logs through the REST/alias/SSE read
 *     surfaces (E-01 / D-35). `manage` keys keep broad read access and do
 *     not need this word.
 *
 * Enforcement order in the guard branch (api-key-auth.helper):
 *   1. legacy scopeAllows matrix (readonly/trigger/manage);
 *   2. if denied AND the key carries `task:trigger` in `scopes` AND the
 *      request is exactly a single-task trigger POST → allowed;
 *   3. if allowed AND the request is an execution-log read path AND the
 *      scope is not `manage` AND `scopes` lacks `task:logs` → 403
 *      API_KEY_SCOPE_DENIED.
 * Nothing else changes: task:trigger never widens reads or other writes;
 * task:logs never widens any write or non-log read.
 */
export const API_KEY_EXTRA_SCOPES = ["task:trigger", "task:logs"] as const;
export type ApiKeyExtraScope = (typeof API_KEY_EXTRA_SCOPES)[number];

/** Parse the nullable `scopes` word-list column into an array. */
export function parseApiKeyScopes(scopes: string | null | undefined): string[] {
  if (!scopes) return [];
  return scopes
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * AUTH-03: persistent API Key record.
 *
 * Security invariants:
 * - `keyHash` = sha256(plaintext). Plaintext is shown ONCE in the create
 *   response and never stored or returned afterwards.
 * - `keyPrefix` = first 8 chars of the plaintext (display/identification
 *   only — not enough to reconstruct the key: `acf_` + 4 hex chars).
 * - Revocation is a soft-delete (`revokedAt` set) so audit trails survive.
 */
@Entity("api_keys")
@Index("idx_api_keys_user_id", ["userId"])
@Index("idx_api_keys_key_hash", ["keyHash"], { unique: true })
// R38 P0-4：部分索引（迁移 1790000000257 的 `WHERE "agentRef" IS NOT NULL`）。
// check-index-drift 只比对 名称/表/列序/唯一性，不比 WHERE 谓词；索引名必须与 DDL 同名。
@Index("idx_api_keys_agent_ref", ["agentRef"])
export class ApiKey {
  @PrimaryGeneratedColumn()
  id: number;

  /** Owning user (creator) — API Keys can only be managed by their owner via JWT. */
  @Column({ type: "integer" })
  userId: number;

  /** Human label, e.g. "ci-deploy". */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** First 8 chars of the plaintext key — display/identification only. */
  @Column({ type: "varchar", length: 16 })
  keyPrefix: string;

  /** sha256 hex of the full plaintext key. Lookup + uniqueness constraint. */
  @Column({ type: "varchar", length: 64 })
  keyHash: string;

  /** Permission tier: readonly | trigger | manage. */
  @Column({ type: "varchar", length: 16, default: "readonly" })
  scope: ApiKeyScope;

  /** NF-01 (migration 1790000000005): extra narrow-domain scopes as a
   *  space-separated word list (e.g. "task:trigger task:logs"). NULL/empty = none. */
  @Column({ type: "varchar", length: 128, nullable: true })
  scopes: string | null;

  /** Optional expiry — expired keys authenticate as 401. */
  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** Soft-revoke timestamp — set => key rejected immediately. */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** Last successful authentication; throttled update (≤1 write/min per key). */
  @Column({ type: "timestamptz", nullable: true })
  lastUsedAt: Date | null;

  /** R38 P0-4：调用方主体类别。默认 user —— 存量行与既有调用方语义零变化。 */
  @Column({ type: "varchar", length: 16, default: "user" })
  principalKind: ApiKeyPrincipalKind;

  /** R38 P0-4：外部集成方标识，仅 principalKind=agent 时非空
   *  （格式由 api-key.util 的 AGENT_REF_PATTERN 校验；DB 侧 CHECK 只管配对）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  agentRef: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
