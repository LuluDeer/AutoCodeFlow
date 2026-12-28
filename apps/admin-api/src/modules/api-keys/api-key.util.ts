import { createHash, randomBytes } from "crypto";
import { AppError } from "../../common/errors/app-error";
import {
  API_KEY_PRINCIPAL_KINDS,
  ApiKeyPrincipalKind,
  ApiKeyScope,
} from "./entities/api-key.entity";

/**
 * AUTH-03: pure API-Key helpers.
 *
 * Plaintext key format: `acf_<64 hex chars>` (32 random bytes).
 * Only the sha256 hash is persisted — the plaintext is returned exactly
 * once in the create-response and cannot be recovered afterwards.
 */

/** Prefix every plaintext key starts with (also the guard's dispatch marker). */
export const API_KEY_PLAINTEXT_PREFIX = "acf_";

/** Length of the display prefix (e.g. `acf_1a2b`) stored for identification. */
export const API_KEY_DISPLAY_PREFIX_LEN = 8;

export interface GeneratedApiKey {
  /** Full plaintext key — show once. */
  plaintext: string;
  /** First 8 chars — persisted for identification. */
  keyPrefix: string;
  /** sha256 hex of plaintext — persisted for lookup. */
  keyHash: string;
}

export function generateApiKey(): GeneratedApiKey {
  const plaintext = API_KEY_PLAINTEXT_PREFIX + randomBytes(32).toString("hex");
  return {
    plaintext,
    keyPrefix: plaintext.slice(0, API_KEY_DISPLAY_PREFIX_LEN),
    keyHash: hashApiKey(plaintext),
  };
}

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

/** Does this bearer credential look like an API Key (dispatch marker)? */
export function looksLikeApiKey(
  credential: string | null | undefined,
): boolean {
  return (
    typeof credential === "string" &&
    credential.startsWith(API_KEY_PLAINTEXT_PREFIX)
  );
}

export const API_KEY_SCOPES: readonly ApiKeyScope[] = [
  "readonly",
  "trigger",
  "manage",
];

// ─── R38 P0-4: 调用方主体（principalKind / agentRef）─────────────────────────
//
// 为什么校验放在纯函数里而不是 DTO：DTO 只能守住 HTTP 入口，而本模块的创建路径
// 还有直接调 service 的调用方（CLI/内部任务/未来 A2A 受理口）。主体格式一旦放行
// 一个非法值，DB 侧 CHECK 只会给出 23514（500 观感），而"按集成方撤销"这条运维
// 动作会先在审计里失去可读性。所以：**一处纯函数，入口与 service 都走它**。

/** agentRef 的长度上界（= 迁移里 varchar(128)）。 */
export const AGENT_REF_MAX_LENGTH = 128;

/**
 * agentRef 的格式：小写字母数字开头，其后允许 `:` `.` `_` `/` `-`。
 *
 * 锁死格式的理由是归因：agentRef 要进审计、进
 * `idx_api_keys_agent_ref`（按集成方检索/批量撤销的唯一抓手）。若允许空格/大写/
 * 引号/无界长度，同一个集成方在库里会出现 `Org:Acme`、`org:acme`、
 * `org: acme ` 多种写法，"这个集成方有几把 key、花了多少配额"就只能人工肉眼比对。
 */
export const AGENT_REF_PATTERN = /^[a-z0-9][a-z0-9:._/-]{0,127}$/;

/** 创建/更新 key 时的主体入参（两个字段都可省略）。 */
export interface ApiKeyPrincipalInput {
  principalKind?: string | null;
  agentRef?: string | null;
}

/** 校验通过后的规范形态（可直接落库）。 */
export interface ApiKeyPrincipal {
  principalKind: ApiKeyPrincipalKind;
  agentRef: string | null;
}

/**
 * 归一 + 校验调用方主体。语义（P0-4 任务书）：
 *
 *   · 省略 principalKind ⇒ `user`（既有行为，零影响）；
 *   · `agent` ⇒ agentRef **必填**且必须匹配 AGENT_REF_PATTERN；
 *   · 非 `agent` ⇒ agentRef 必须为空（`""` 按"未提供"处理——表单清空的历史形态）。
 *
 * 违规一律 400 `VALIDATION_FAILED`（不新增错误码：这是入参问题，不是新业务状态）。
 */
export function normalizeApiKeyPrincipal(
  input: ApiKeyPrincipalInput,
): ApiKeyPrincipal {
  const rawKind = input.principalKind ?? "user";
  if (!API_KEY_PRINCIPAL_KINDS.includes(rawKind as ApiKeyPrincipalKind)) {
    throw new AppError("VALIDATION_FAILED", {
      detail:
        `principalKind 只接受 user / system / agent，收到 ${JSON.stringify(rawKind)}` +
        "（省略 = user，既有调用方行为不变）",
    });
  }
  const principalKind = rawKind as ApiKeyPrincipalKind;

  const trimmed =
    typeof input.agentRef === "string" ? input.agentRef.trim() : null;
  const agentRef = trimmed ? trimmed : null;

  if (principalKind === "agent") {
    if (!agentRef) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          "principalKind='agent' 时必须提供 agentRef（外部集成方标识，如 org:acme/agent:planner）",
      });
    }
    if (!AGENT_REF_PATTERN.test(agentRef)) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          `agentRef 格式非法：须为首位小写字母/数字、其后仅 [a-z0-9:._/-]，长度 ≤ ${AGENT_REF_MAX_LENGTH} ` +
          `（收到 ${JSON.stringify(agentRef)}）`,
      });
    }
  } else if (agentRef) {
    throw new AppError("VALIDATION_FAILED", {
      detail:
        `principalKind='${principalKind}' 时不允许携带 agentRef —— 只有 agent 主体才有外部标识` +
        `（收到 ${JSON.stringify(agentRef)}）`,
    });
  }

  return { principalKind, agentRef };
}

// ─── N19: spend limit over the existing `scopes` word list ─────────────────
//
// 不新增实体列、不建迁移：spendLimit 作为 `spend:<n>` 词复用 `scopes`
// varchar(128) 可空列（NF-01 已把它定义为空格分隔词表）。缺省（无该词）= 无限。
// 该词与 `task:trigger` 等真实 scope 词正交，认证分流只查具体词，不受影响。
/** Word prefix marking the spend cap inside the `scopes` word list. */
export const SPEND_LIMIT_SCOPE_PREFIX = "spend:";

/** Upper bound accepted by setSpendLimit — beyond it is a validation error. */
export const MAX_SPEND_LIMIT = 1_000_000_000;

/** Parse the `spend:<n>` word out of a scopes word list. null = unlimited. */
export function parseSpendLimit(
  scopes: string | null | undefined,
): number | null {
  if (!scopes) return null;
  for (const word of scopes.split(/\s+/)) {
    if (!word.startsWith(SPEND_LIMIT_SCOPE_PREFIX)) continue;
    const raw = word.slice(SPEND_LIMIT_SCOPE_PREFIX.length);
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

/** Scopes word list with the spend-cap word removed (view projection / rewrite). */
export function withoutSpendLimit(
  scopes: string | null | undefined,
): string | null {
  if (!scopes) return null;
  const rest = scopes
    .split(/\s+/)
    .filter((w) => w && !w.startsWith(SPEND_LIMIT_SCOPE_PREFIX));
  return rest.length ? rest.join(" ") : null;
}

/** Set (or clear with null) the spend-cap word, preserving other scope words. */
export function withSpendLimit(
  scopes: string | null | undefined,
  spendLimit: number | null | undefined,
): string | null {
  const base = withoutSpendLimit(scopes);
  if (spendLimit === null || spendLimit === undefined) return base;
  const token = `${SPEND_LIMIT_SCOPE_PREFIX}${spendLimit}`;
  return base ? `${base} ${token}` : token;
}
