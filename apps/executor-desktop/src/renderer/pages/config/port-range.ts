/**
 * CF-07：端口失焦后「钳制值」与「范围错误」互斥的判定（纯函数）。
 *
 * 背景：`numBlur` 已经把越界输入钳进区间（99999 → 65535）并给出一次性的
 * 「已调整为 65535」提示，但旧的 `validatePortRange` 仍拿**原始输入**再判
 * 一次范围，于是输入框显示 65535、下方同时红字「端口范围 1–65535」——
 * 同一个字段在说两件互相矛盾的话。
 *
 * 口径（只改上界钳制，不动其它既有语义）：
 *  · 原始输入是合法整数且**只高于上界**、收口值正好是上界 ⇒ 不报错；
 *    由页面的 clampNotice（非红色 role=status）说明「已调整为 65535」；
 *  · 0 / 负数 / 非数字仍报错（与既有规则一致，「报错/拦截」不放松）；
 *  · 空串仍是「未指定」→ 回落默认值，不报错；
 *  · 原始值本身在区间内 → 不报错（数字输入框的 '4.6' 等前缀解析怪癖保持原样）。
 *
 * 纯函数、零依赖：页面只做 `setFieldError/clearFieldError` 两行接线，判定
 * 由 `io-layer.selftest.mjs` 逐条真跑（含 0/负数/非数字的回归断言）。
 */
export interface PortRangeInput {
  /** 失焦时输入框里的原始字符串。 */
  raw: string;
  /** `settleDraft` 收口后真正写进表单的值。 */
  settled: number;
  min: number;
  max: number;
}

/** true = 显示红色范围错误；false = 交给 clampNotice（若有钳制）或直接清错。 */
export function portRangeErrorOf({ raw, settled, min, max }: PortRangeInput): boolean {
  const trimmed = raw.trim();
  if (trimmed === '') return false;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return true;
  // 上界钳制：输入 99999、输入框已是 65535——错误与显示值互相矛盾，交由提示条表达。
  if (n > max && settled === max) return false;
  return n < min || n > max;
}
