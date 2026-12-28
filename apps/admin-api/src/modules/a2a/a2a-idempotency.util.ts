import { createHash } from "crypto";

/**
 * A2A 入站幂等的**纯判定层**（无 IO，测试可直接驱动）。
 *
 * ## 为什么不用「整包 JSON 字符串相等」
 *
 * 调用方几乎不可能逐字节重放同一份 JSON：字段顺序、`\u` 转义、数字写法
 * （`2000` vs `2e3`）都会变。若用原始报文比对，同一个幂等键会被判成
 * 「同键不同体」→ 409，把幂等变成误伤。故先做**规范化**（键排序、丢 `undefined`、
 * 统一数值表示）再取 sha256。
 *
 * ## 为什么指纹只覆盖语义字段
 *
 * 指纹的用途是「同键不同体」判据（§5.5 `IDEMPOTENCY_CONFLICT`）。只覆盖
 * `target / objective / inputs / slaMs` 这几个**决定派什么活**的字段；`idempotencyKey`
 * 本身显然不能进（它就是键），也不含任何服务端可变的字段——否则一次重试就会
 * 因为服务端时钟/预算变化被判成冲突。
 */

/** 参与指纹的语义请求（与 DTO 解耦，避免 DTO 加字段就悄悄改变幂等语义）。 */
export interface A2aCreateFingerprintInput {
  employeeId: string;
  objective: string;
  inputs?: Record<string, unknown> | null;
  slaMs?: number | null;
}

/**
 * 规范化序列化：对象键排序、`undefined` 键丢弃、数组保序、其余原样。
 *
 * 只处理 JSON 值域内类型；遇到 `function`/`symbol` 一律按 `undefined` 丢弃
 * （它们本来就不可能来自 JSON 报文）。**不**做深拷贝以外的任何「智能」归一
 * ——比如不把 `"1"` 与 `1` 视为相同：类型差异属于真实语义差异，放过它会让
 * 「同键不同体」永远判不出来。
 */
export function canonicalize(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalize(item)).join(",") + "]";
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return (
      "{" +
      entries
        .map(([k, v]) => JSON.stringify(k) + ":" + canonicalize(v))
        .join(",") +
      "}"
    );
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  return JSON.stringify(value);
}

/** 语义指纹（sha256 hex，64 字符——与 `idempotency_key` 判据同长度口径）。 */
export function fingerprintA2aCreate(input: A2aCreateFingerprintInput): string {
  const canonical = canonicalize({
    employeeId: input.employeeId,
    objective: input.objective,
    inputs: input.inputs ?? null,
    slaMs: input.slaMs ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * 幂等键的**确定性派生**（用于 `work_item.dedupe_key` / `business_object.external_ref`）。
 *
 * 为什么不直接把 `a2a:<keyId>:<idempotencyKey>` 塞进去：
 *   · `external_ref` 上限 128、`dedupe_key` 上限更小，而幂等键允许 200 字符；
 *   · 更重要的是**必须只由幂等键决定、不含请求体**——同键不同体时，工作项这一步
 *     必须仍命中同一行（否则会先建出一个孤儿工作项，再由句柄层判 409）。
 * 故取 sha256 定长 64 hex，前缀带上调用方 key id 做作用域。
 */
export function deriveDedupeKey(
  callerApiKeyId: number,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(`a2a:${callerApiKeyId}:${idempotencyKey}`, "utf8")
    .digest("hex");
  return `a2a:${digest}`;
}

/** 幂等键规范化：去首尾空白；空串视为未提供。 */
export function normalizeIdempotencyKey(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 幂等键是否**可安全落库**：非空、长度合规、无控制字符。
 *
 * 为什么要查控制字符：该值会进 varchar 列与日志/审计，混入换行会伪造日志行。
 */
export function isStorableIdempotencyKey(
  key: string,
  maxLength: number,
): boolean {
  if (key.length === 0 || key.length > maxLength) return false;

  return !/[\u0000-\u001f\u007f]/.test(key);
}
