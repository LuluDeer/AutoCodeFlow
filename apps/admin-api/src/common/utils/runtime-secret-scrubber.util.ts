import {
  sanitizeSecrets,
  type SanitizeSecretsOptions,
} from "./sanitize-secrets.util";

/** 运行期动态擦除命中后的统一占位符。 */
export const REDACTED_SECRET_MARKER = "[REDACTED_SECRET]";

/** 低于该长度的短串不登记进动态变体表，避免误伤常规字段词或状态码。 */
export const MIN_DYNAMIC_SECRET_LENGTH = 6;

const ALREADY_REDACTED_RE = /^\[REDACTED(?:_[A-Z0-9]+)?\]$/;

/**
 * 纯数字计数键豁免（仅匹配无符号整数计数，长度封顶 12 位，且必须紧跟分隔符/结尾）：
 * 覆盖 `tokens`、`token_count`、`token-count`、`tokenCount`、`prompt_tokens`、
 * `completion_tokens`、`total_tokens`、`max_tokens`、`TOKEN_COUNT` 等常见统计键，
 * 不豁免单数 `token=` / `access_token=` 等凭据键，也不豁免含字母或超长数字串。
 */
const NUMERIC_COUNT_ASSIGN_RE =
  /(?<![A-Za-z0-9_-])(["']?)(?:(?:[A-Za-z0-9]{1,24}[_-]){0,3}tokens|(?:[A-Za-z0-9]{1,24}[_-]){0,3}tokens?(?:[_-]count|Count))\1(\s*[=:]\s*)(?:"\d{1,12}"|'\d{1,12}'|\d{1,12})(?=$|[\s,;\}\]\)\&])/gi;

/**
 * 保护已完成整值动态替换的 `[REDACTED_SECRET]` 片段，避免后续静态规则
 * 将 `Authorization: Bearer [REDACTED_SECRET]` 改写为 `Authorization: [REDACTED] [REDACTED_SECRET]`
 * 或把 `token=[REDACTED_SECRET]` 降级为 `[REDACTED]`；若值末尾仍附带未擦除残片
 * （如 `token=[REDACTED_SECRET]_suffix`），此处不保护，继续交由 `sanitizeSecrets` 全量擦除。
 */
const REDACTED_SECRET_SHIELD_RE =
  /(?:\bAuthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+\[REDACTED_SECRET\]|\b(?:Bearer|Basic)\s+\[REDACTED_SECRET\]|(?<![A-Za-z0-9_-])(["']?)[A-Za-z][A-Za-z0-9_-]{0,48}\1\s*[=:]\s*(?:"\[REDACTED_SECRET\]"|'\[REDACTED_SECRET\]'|\[REDACTED_SECRET\]))(?=$|[\s,;\}\]\)\&])|:\[REDACTED_SECRET\](?=@)/gi;

/**
 * 生成不会与输入正文冲突的私有区占位前缀（非 ASCII，不触发静态规则与高熵检测）。
 */
function pickSentinelPrefix(text: string): string {
  let prefix = "\uE000";
  while (text.includes(prefix)) {
    prefix += "\uE000";
  }
  return prefix;
}

/**
 * 运行期作用域动态机密擦除器。
 *
 * 在单次外部调用（OAuth 刷新、MCP 请求、出站 HTTP 等）生命周期内实例化：
 * 1. 通过 `remember()` 登记本次解出的明文及 URL 编码 / form 编码 / Base64 变体；
 * 2. 通过 `scrub()` 按「长串优先」擦除全部已登记动态变体，再联合调用全仓唯一静态脱敏
 *    `sanitizeSecrets()`，确保上游报错回显 URL / Header / Bearer Token 不泄露；
 * 3. 显式豁免纯数字计数键（如 `tokens=512`、`"token_count": 42`），避免误伤排障指标；
 *    若某数字串本身被显式 `remember()`，会在豁免前已被替换为 `[REDACTED_SECRET]`。
 */
export class RuntimeSecretScrubber {
  private readonly variants = new Set<string>();
  private sortedCache: string[] | null = null;

  /**
   * 登记单个运行期机密及其编码变体（明文 / `encodeURIComponent` / form-urlencoded / Base64）。
   * 忽略空值、短于 6 字符的串以及既有脱敏占位符。
   */
  remember(secret?: string | null): this {
    if (typeof secret !== "string") return this;
    if (
      secret.length < MIN_DYNAMIC_SECRET_LENGTH ||
      secret.trim().length < MIN_DYNAMIC_SECRET_LENGTH
    ) {
      return this;
    }
    if (ALREADY_REDACTED_RE.test(secret.trim())) return this;

    const prevSize = this.variants.size;
    this.addVariant(secret);

    const urlEncoded = encodeURIComponent(secret);
    this.addVariant(urlEncoded);

    const urlEncodedLowerPct = urlEncoded.replace(/%[0-9A-F]{2}/g, (hex) =>
      hex.toLowerCase(),
    );
    this.addVariant(urlEncodedLowerPct);

    const formEncoded = urlEncoded.replace(/%20/g, "+");
    this.addVariant(formEncoded);

    const b64 = Buffer.from(secret, "utf8").toString("base64");
    this.addVariant(b64);

    const b64Url = Buffer.from(secret, "utf8").toString("base64url");
    this.addVariant(b64Url);

    if (this.variants.size !== prevSize) {
      this.sortedCache = null;
    }
    return this;
  }

  /** 批量登记多个机密值。 */
  rememberMany(secrets?: Iterable<string | null | undefined> | null): this {
    if (!secrets) return this;
    for (const secret of secrets) {
      this.remember(secret);
    }
    return this;
  }

  /**
   * 登记键值对对象中的全部字符串值（可排除非密元数据键，如 `tokenType` / `scope`）。
   */
  rememberRecord(
    record?: Record<string, unknown> | null,
    excludeKeys?: Iterable<string>,
  ): this {
    if (!record) return this;
    const excluded = excludeKeys ? new Set(excludeKeys) : null;
    for (const [key, value] of Object.entries(record)) {
      if (excluded?.has(key)) continue;
      if (typeof value === "string") {
        this.remember(value);
      }
    }
    return this;
  }

  /** 当前已登记的动态变体数量（诊断/测试用）。 */
  get size(): number {
    return this.variants.size;
  }

  /**
   * 擦除任意文本：
   * 1) 长串优先替换所有动态登记变体为 `[REDACTED_SECRET]`；
   * 2) 保护纯数字计数键与整值 `[REDACTED_SECRET]` 片段后执行 `sanitizeSecrets`；
   * 3) 还原受保护片段并在全部擦除完成后再按 `maxLength` 截断。
   */
  scrub(text: string, opts: SanitizeSecretsOptions = {}): string {
    if (!text) return text;

    let next = text;
    if (this.variants.size > 0) {
      for (const variant of this.getSortedVariants()) {
        if (next.includes(variant)) {
          next = next.replaceAll(variant, REDACTED_SECRET_MARKER);
        }
      }
    }

    const prefix = pickSentinelPrefix(next);
    const shielded: string[] = [];
    const shield = (match: string): string => {
      const idx = shielded.length;
      shielded.push(match);
      return `${prefix}${idx}\uE001`;
    };

    const protectedText = next
      .replace(REDACTED_SECRET_SHIELD_RE, shield)
      .replace(NUMERIC_COUNT_ASSIGN_RE, shield);

    let sanitized = sanitizeSecrets(protectedText, {
      preserveDigests: opts.preserveDigests,
    });

    if (shielded.length > 0) {
      for (let i = shielded.length - 1; i >= 0; i -= 1) {
        sanitized = sanitized.replaceAll(`${prefix}${i}\uE001`, shielded[i]);
      }
    }

    return opts.maxLength != null && sanitized.length > opts.maxLength
      ? sanitized.slice(0, opts.maxLength)
      : sanitized;
  }

  /** 提取异常文本（含 AppError `params.reason` / `params.detail`）并经 `scrub()` 擦除。 */
  scrubError(err: unknown, opts: SanitizeSecretsOptions = {}): string {
    if (err instanceof Error) {
      const params = (err as { params?: Record<string, unknown> | null })
        .params;
      const extra =
        typeof params?.reason === "string"
          ? params.reason
          : typeof params?.detail === "string"
            ? params.detail
            : null;
      const raw =
        extra && !err.message.includes(extra)
          ? `${err.message}: ${extra}`
          : err.message;
      return this.scrub(raw, opts);
    }
    return this.scrub(String(err), opts);
  }

  /** 原地擦除异常对象自身的 `message` 与 `params` 字符串字段，防止外抛给上层时泄露。 */
  scrubErrorInPlace(err: unknown): void {
    if (!(err instanceof Error)) return;
    if (err.message) {
      const cleaned = this.scrub(err.message);
      if (cleaned !== err.message) {
        err.message = cleaned;
      }
    }
    const params = (err as { params?: Record<string, unknown> | null }).params;
    if (params && typeof params === "object") {
      for (const [key, val] of Object.entries(params)) {
        if (typeof val === "string") {
          const cleaned = this.scrub(val);
          if (cleaned !== val) {
            params[key] = cleaned;
          }
        }
      }
    }
  }

  private addVariant(candidate: string): void {
    if (candidate.length >= MIN_DYNAMIC_SECRET_LENGTH) {
      this.variants.add(candidate);
    }
  }

  private getSortedVariants(): string[] {
    if (!this.sortedCache) {
      this.sortedCache = Array.from(this.variants).sort(
        (a, b) => b.length - a.length,
      );
    }
    return this.sortedCache;
  }
}
