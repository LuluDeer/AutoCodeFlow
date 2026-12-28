import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** SCIM Bearer 令牌前缀（与 JWT / acf_ API Key 形态区分）。 */
export const SCIM_TOKEN_PREFIX = "scim_";
const SCIM_TOKEN_ENTROPY_BYTES = 32;

/** SHA-256 十六进制摘要，恰好 64 字符，与 `scim_tokens.tokenHash` 对齐。 */
export function hashScimToken(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

/** 生成一次性明文令牌及其落库摘要 / 前缀。 */
export function generateScimToken(): {
  plaintext: string;
  tokenHash: string;
  prefix: string;
} {
  const plaintext = `${SCIM_TOKEN_PREFIX}${randomBytes(SCIM_TOKEN_ENTROPY_BYTES).toString("base64url")}`;
  return {
    plaintext,
    tokenHash: hashScimToken(plaintext),
    prefix: plaintext.slice(0, 12),
  };
}

/** 恒定时间校验呈现令牌的摘要与库中摘要是否一致。 */
export function verifyScimTokenHash(
  plaintext: string,
  storedHash: string,
): boolean {
  const candidate = Buffer.from(hashScimToken(plaintext), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return (
    candidate.length === 32 &&
    expected.length === candidate.length &&
    timingSafeEqual(candidate, expected)
  );
}

/** 提取 Authorization: Bearer <credential>。 */
export function extractScimBearer(
  authorization: string | string[] | undefined,
): string | null {
  if (typeof authorization !== "string") return null;
  const [scheme, ...rest] = authorization.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer" || rest.length !== 1) {
    return null;
  }
  return rest[0] || null;
}
