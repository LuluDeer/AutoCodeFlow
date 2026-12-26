import { createHash, timingSafeEqual } from "node:crypto";

/**
 * 规范化 JSON 序列化（递归按 UTF-16 码元升序排列对象键）。
 *
 * 为什么必须规范化：
 * PostgreSQL `jsonb` 回读时会按「键长优先、同长字典序」重排对象键并剥离 `undefined`。
 * 只要写入与验签都经由同一份 `canonicalJson`，`bundle_json` 在入库/回读之后重算的
 * SHA-256 必然逐字节一致；任何对字段值的篡改都会立即导致指纹失配。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
    // 消除 -0 差异，与 PostgreSQL jsonb 回读保持一致。
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? "null"
      : JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const pairs = keys.map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    );
    return `{${pairs.join(",")}}`;
  }
  return "null";
}

/** 计算 UTF-8 文本的 64 位小写 SHA-256 十六进制指纹。 */
export function computeSha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** 对结构化证据包做规范化序列化，同时给出 SHA-256 指纹与字节数。 */
export function fingerprintEvidenceBundle(bundle: unknown): {
  canonical: string;
  sha256: string;
  sizeBytes: number;
} {
  const canonical = canonicalJson(bundle);
  return {
    canonical,
    sha256: computeSha256Hex(canonical),
    sizeBytes: Buffer.byteLength(canonical, "utf8"),
  };
}

/** 常数时间比对两个十六进制 SHA-256 指纹，避免时序侧信道。 */
export function sha256TimingSafeEqual(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected.trim().toLowerCase(), "utf8");
  const b = Buffer.from(actual.trim().toLowerCase(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
