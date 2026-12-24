import { createHash } from "node:crypto";

/**
 * W9-8：合规巡检模板策略指纹（纯函数）。
 *
 * 口径：对模板 `items`（含每项 `severity`）做递归键排序 + 无空格 JSON 序列化，
 * 再取 sha256 小写十六进制（64 字符）。
 *
 * 为什么不用 `JSON.stringify(items)` 直接哈希：jsonb 落库会重排对象键顺序，
 * 同一份逻辑模板在「刚创建」与「从 PG 读回」时键序可能不同，直接哈希会产生
 * 假漂移。递归排序键后两者得到同一份 canonical JSON，指纹稳定。
 * 数组顺序保留（检查项顺序本身是模板内容的一部分）。
 */
export interface TemplateFingerprintItem {
  key: string;
  title: string;
  description?: string | null;
  severity: string;
}

/** 递归排序对象键；`undefined` 属性视作缺省（与 jsonb 序列化一致）。 */
export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) sorted[key] = canonicalizeValue(child);
    }
    return sorted;
  }
  return value;
}

/** 模板检查项的 canonical JSON 字符串（键排序 + 无空格）。 */
export function canonicalizeTemplateItems(
  items: readonly TemplateFingerprintItem[],
): string {
  const normalized = items.map((item) => ({
    key: item.key,
    title: item.title,
    description: item.description ?? null,
    severity: item.severity,
  }));
  return JSON.stringify(canonicalizeValue(normalized));
}

/** 计算模板 items + severity 的 sha256 策略指纹。 */
export function computeTemplateFingerprint(
  items: readonly TemplateFingerprintItem[],
): string {
  return createHash("sha256")
    .update(canonicalizeTemplateItems(items), "utf8")
    .digest("hex");
}

const HASH_SHAPE = /^[0-9a-f]{64}$/;

/** 指纹形状校验（verify 端点 expectedHash 入参防注入 / 防误比对）。 */
export function isValidTemplateVersionHash(value: string): boolean {
  return HASH_SHAPE.test(value);
}
