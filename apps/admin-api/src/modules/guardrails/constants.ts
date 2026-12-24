/**
 * W7-3：内容安全护栏常量与规则形状。
 *
 * 值域与迁移 1790000000306 的 CHECK 约束、DTO 白名单同口径。
 */

/** 策略作用方向：input / output / both。 */
export const GUARDRAIL_DIRECTIONS = ["input", "output", "both"] as const;
export type GuardrailDirection = (typeof GUARDRAIL_DIRECTIONS)[number];

/** 评估请求只能指定 input 或 output。 */
export const GUARDRAIL_EVALUATE_DIRECTIONS = ["input", "output"] as const;
export type GuardrailEvaluateDirection =
  (typeof GUARDRAIL_EVALUATE_DIRECTIONS)[number];

/** 策略命中后的动作。 */
export const GUARDRAIL_ACTIONS = ["block", "redact", "flag"] as const;
export type GuardrailAction = (typeof GUARDRAIL_ACTIONS)[number];

/** 规则类型。 */
export const GUARDRAIL_RULE_TYPES = [
  "keyword",
  "regex",
  "pii",
  "secret",
] as const;
export type GuardrailRuleType = (typeof GUARDRAIL_RULE_TYPES)[number];

/** 策略规则（jsonb 数组元素）。 */
export interface GuardrailRule {
  type: GuardrailRuleType;
  /** keyword / regex 必填；pii / secret 忽略。 */
  pattern?: string;
  /** redact 动作下的替换文本；缺省 `[REDACTED]`。 */
  replacement?: string;
  /** 命中记录展示的规则标签；缺省按类型 / 内置项生成。 */
  label?: string;
  /** keyword / regex 默认不区分大小写；置 true 时区分。 */
  caseSensitive?: boolean;
}

export const MAX_RULES_PER_POLICY = 50;
export const MAX_RULE_PATTERN_LENGTH = 200;
export const MAX_RULE_REPLACEMENT_LENGTH = 200;
export const MAX_RULE_LABEL_LENGTH = 200;
export const MAX_EVALUATE_TEXT_LENGTH = 20000;
export const MAX_EXCERPT_LENGTH = 500;
export const DEFAULT_REDACTION = "[REDACTED]";
export const EXCERPT_CONTEXT_BEFORE = 40;
export const EXCERPT_CONTEXT_AFTER = 80;

/** 内置规则展开项（pii / secret 按类型展开为一组固定正则）。 */
export interface BuiltinRuleUnit {
  key: string;
  label: string;
  pattern: string;
}

/**
 * 内置 PII 规则：邮箱 / 中国手机号 / 身份证号 / 银行卡号。
 *
 * 顺序有语义：身份证号排在银行卡号之前，且银行卡号用负向前瞻排除身份证号
 * 形态，避免同一个 18 位号码被两条规则重复命中；redact 时也先脱敏身份证号。
 */
export const BUILTIN_PII_RULES: readonly BuiltinRuleUnit[] = [
  {
    key: "email",
    label: "pii:email",
    pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}",
  },
  {
    key: "phone",
    label: "pii:phone",
    pattern: "(?<!\\d)1[3-9]\\d{9}(?!\\d)",
  },
  {
    key: "id_card",
    label: "pii:id_card",
    pattern:
      "(?<!\\d)[1-9]\\d{5}(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?!\\d)",
  },
  {
    key: "bank_card",
    label: "pii:bank_card",
    pattern:
      "(?<!\\d)(?!\\d{6}(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?!\\d))\\d{16,19}(?!\\d)",
  },
];

/**
 * 内置密钥规则：`sk-` 密钥、`acf_` 前缀、`Bearer <token>`、PEM 私钥块。
 */
export const BUILTIN_SECRET_RULES: readonly BuiltinRuleUnit[] = [
  {
    key: "sk",
    label: "secret:sk",
    pattern: "(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]+",
  },
  {
    key: "acf",
    label: "secret:acf",
    pattern: "(?<![A-Za-z0-9])acf_[A-Za-z0-9_-]+",
  },
  {
    key: "bearer",
    label: "secret:bearer",
    pattern: "\\bBearer\\s+[A-Za-z0-9._~+/=-]+",
  },
  {
    key: "pem",
    label: "secret:pem",
    pattern:
      "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]*PRIVATE KEY-----",
  },
];

/** W9-2：结构化容器来源类型（fail-closed 脱敏入口）。 */
export const GUARDRAIL_STRUCTURED_KINDS = [
  "env",
  "headers",
  "args",
  "dsn",
  "unknown",
] as const;
export type GuardrailStructuredKind =
  (typeof GUARDRAIL_STRUCTURED_KINDS)[number];

/** 结构化容器规模上限：防深度递归与超大对象 DoS。 */
export const MAX_STRUCTURED_DEPTH = 8;
export const MAX_STRUCTURED_KEYS = 128;
export const MAX_STRUCTURED_ENTRIES = 512;
export const MAX_STRUCTURED_STRING_BYTES = 8192;
export const MAX_STRUCTURED_TOTAL_BYTES = 128 * 1024;
/** 深度 / 键数 / 字节数超限时写入的截断标记。 */
export const STRUCTURED_TRUNCATED_MARKER = "[TRUNCATED]";
