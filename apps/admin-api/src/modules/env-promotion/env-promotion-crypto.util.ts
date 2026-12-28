import { createHash, timingSafeEqual } from "node:crypto";

const CANONICAL_MAX_DEPTH = 64;

/**
 * 确定性规范化 JSON 序列化（递归按 UTF-16 码元升序排列对象键，剥离 `undefined`）。
 *
 * PostgreSQL `jsonb` 回读时会重排对象键；写入与验签均经过本函数，保证跨数据库往返与
 * 跨环境导出/导入后的 SHA-256 `contentHash` 逐字节一致。
 */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > CANONICAL_MAX_DEPTH) {
    return '"[DEEP_NESTED]"';
  }
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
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
    return `[${value.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const pairs = keys.map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJson(record[key], depth + 1)}`,
    );
    return `{${pairs.join(",")}}`;
  }
  return "null";
}

/** 计算 UTF-8 文本的 64 位小写 SHA-256 十六进制指纹。 */
export function computeSha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** 计算规范化清单的 SHA-256 指纹与 UTF-8 字节数。 */
export function computeManifestHash(manifest: unknown): {
  canonical: string;
  contentHash: string;
  sizeBytes: number;
} {
  const canonical = canonicalJson(manifest);
  return {
    canonical,
    contentHash: computeSha256Hex(canonical),
    sizeBytes: Buffer.byteLength(canonical, "utf8"),
  };
}

/** 常数时间比对两个十六进制 SHA-256 指纹，避免时序侧信道。 */
export function sha256TimingSafeEqual(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const normalizedA = expected.trim().toLowerCase();
  const normalizedB = actual.trim().toLowerCase();
  if (
    !/^[0-9a-f]{64}$/.test(normalizedA) ||
    !/^[0-9a-f]{64}$/.test(normalizedB)
  ) {
    return false;
  }
  const a = Buffer.from(normalizedA, "utf8");
  const b = Buffer.from(normalizedB, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
