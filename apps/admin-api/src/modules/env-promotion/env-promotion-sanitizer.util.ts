import { InternalServerErrorException } from "@nestjs/common";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";

const MAX_SANITIZE_DEPTH = 32;

/** 加密信封前缀（如 `enc:v1:<iv>:<tag>:<ciphertext>`）。 */
const ENCRYPTED_ENVELOPE_RE = /^enc:v\d+:/i;

/**
 * 敏感配置键名匹配：命中后剥离键值并记入 `strippedSecretFields`。
 * 刻意豁免凭据引用名字段（`credentialRef` / `credentialRefs` / `credentialKind`）与 LLM token 计数字段。
 */
const SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:secret|secrets|webhook[_-]?secret|payload[_-]?enc|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|bearer[_-]?token|totp|cookie|authorization)$|(?:secret|password|passwd|privateKey|apiKey|accessKey|clientSecret|refreshToken|webhookSecret|payloadEnc)/i;

const ALLOWED_CREDENTIAL_METADATA_KEY_RE =
  /^(?:credentialRef|credentialRefs|credentialKind|credential_ref|credential_refs|credential_kind|strippedSecretFields|strippedSecretCount|credentialRefCount|hasWebhookSecret)$/i;

const LLM_TOKEN_COUNT_KEY_RE =
  /^(?:total|gateway|prompt|completion|max|input|output)?tokens?(?:In|Out|Count|Used|Limit)?$/i;

/** 运行时防泄漏红线：任何清单导出/落库前均须通过此扫描。 */
const FORBIDDEN_MANIFEST_KEY_RE =
  /^(?:secrets|webhookSecret|webhook_secret|payloadEnc|payload_enc|password|passwd|privateKey|private_key|clientSecret|client_secret|refreshToken|refresh_token|apiKey|api_key)$/i;

const RAW_SECRET_MATERIAL_RE =
  /(?:^enc:v\d+:|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9\-._~+/]{12,}|\bsk-(?:live|test|proj|ant-)?[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b)/;

export interface SanitizeContext {
  strippedSecretFields: string[];
  credentialRefs: string[];
}

export function createSanitizeContext(): SanitizeContext {
  return {
    strippedSecretFields: [],
    credentialRefs: [],
  };
}

export function isSensitiveConfigKey(key: string): boolean {
  if (ALLOWED_CREDENTIAL_METADATA_KEY_RE.test(key)) return false;
  if (LLM_TOKEN_COUNT_KEY_RE.test(key)) return false;
  return SENSITIVE_KEY_RE.test(key);
}

/** 脱敏单段纯文本（描述、变更说明、SOP 正文、人格提示词等）。 */
export function sanitizePromotionText(
  raw: string | null | undefined,
  maxLength?: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw);
  if (ENCRYPTED_ENVELOPE_RE.test(text.trim())) {
    return "[STRIPPED_SECRET]";
  }
  return sanitizeSecrets(text, {
    preserveDigests: true,
    maxLength,
  });
}

/**
 * 递归剥离敏感键与密文信封，归一化 Date / NaN / -0 / undefined 以确保 jsonb 往返幂等。
 *
 * 敏感键不输出值（直接从导出定义中剔除），并把路径记录到 `ctx.strippedSecretFields`；
 * 若遇到显式 `credentialRef` / `credential_ref` 字符串值则自动收集到 `ctx.credentialRefs`。
 */
export function sanitizePromotionValue(
  value: unknown,
  path: string,
  ctx: SanitizeContext,
  depth = 0,
): unknown {
  if (depth > MAX_SANITIZE_DEPTH) {
    return "[TRUNCATED_NESTED]";
  }
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    if (ENCRYPTED_ENVELOPE_RE.test(value.trim())) {
      ctx.strippedSecretFields.push(path);
      return "[STRIPPED_ENCRYPTED_SECRET]";
    }
    const scrubbed = sanitizeSecrets(value, { preserveDigests: true });
    if (scrubbed !== value) {
      ctx.strippedSecretFields.push(path);
    }
    return scrubbed;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizePromotionValue(item, `${path}[${idx}]`, ctx, depth + 1),
    );
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const sortedKeys = Object.keys(record).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const key of sortedKeys) {
      const child = record[key];
      if (child === undefined) continue;
      const childPath = path ? `${path}.${key}` : key;

      if (
        (key === "credentialRef" || key === "credential_ref") &&
        typeof child === "string" &&
        child.trim().length > 0
      ) {
        const cleanRef = child.trim();
        ctx.credentialRefs.push(cleanRef);
        out[key] = cleanRef;
        continue;
      }

      if (
        (key === "credentialRefs" || key === "credential_refs") &&
        Array.isArray(child)
      ) {
        const refs = child
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean);
        ctx.credentialRefs.push(...refs);
        out[key] = refs;
        continue;
      }

      if (
        isSensitiveConfigKey(key) &&
        !(typeof child === "number" && LLM_TOKEN_COUNT_KEY_RE.test(key))
      ) {
        ctx.strippedSecretFields.push(childPath);
        // 敏感键整键剥离，绝不导出明文或密文值
        continue;
      }

      if (
        typeof child === "string" &&
        ENCRYPTED_ENVELOPE_RE.test(child.trim())
      ) {
        ctx.strippedSecretFields.push(childPath);
        continue;
      }

      out[key] = sanitizePromotionValue(child, childPath, ctx, depth + 1);
    }
    return out;
  }
  return null;
}

/**
 * 导出/落库前的 fail-closed 运行时不变量校验：
 * 递归扫描整份晋升清单，任何层级若残留明文密钥特征、加密信封或禁用敏感键，立即拒绝持久化/导出。
 */
export function assertNoSecretMaterialInManifest(
  node: unknown,
  path = "manifest",
  depth = 0,
): void {
  if (depth > MAX_SANITIZE_DEPTH) return;
  if (typeof node === "string") {
    if (RAW_SECRET_MATERIAL_RE.test(node)) {
      throw new InternalServerErrorException(
        `Promotion manifest secret leak guard triggered at ${path}`,
      );
    }
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      assertNoSecretMaterialInManifest(node[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(
      node as Record<string, unknown>,
    )) {
      if (
        FORBIDDEN_MANIFEST_KEY_RE.test(key) &&
        !ALLOWED_CREDENTIAL_METADATA_KEY_RE.test(key)
      ) {
        throw new InternalServerErrorException(
          `Promotion manifest forbidden secret key detected at ${path}.${key}`,
        );
      }
      assertNoSecretMaterialInManifest(value, `${path}.${key}`, depth + 1);
    }
  }
}

/** 去重并稳定排序字符串数组。 */
export function uniqueSortedStrings(items: Iterable<string>): string[] {
  return [...new Set([...items].map((s) => s.trim()).filter(Boolean))].sort(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );
}
