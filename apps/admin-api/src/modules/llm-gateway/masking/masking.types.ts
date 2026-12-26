import { createHash } from "node:crypto";

/**
 * 企业级 LLM 网关可逆 PII / 密钥脱敏策略与会话上下文类型定义。
 *
 * 设计目标：
 * - 出站前将敏感片段确定性替换为短暂占位符（如 `[ACF_SECRET_1]`、`[ACF_PII_EMAIL_1]`、`[ACF_TERM_1]`）；
 * - 入站（含 SSE 分片流式响应）透明还原，保持代码 / SQL / 配置补丁的语法完整性；
 * - 全链路只记录类别命中计数与策略指纹（SHA-256），绝不落盘或打印任何敏感明文。
 */

export const MASKING_MODES = ["mask", "warn", "block"] as const;
export type MaskingMode = (typeof MASKING_MODES)[number];

export const MASKING_CATEGORY_ACTIONS = [
  "mask",
  "warn",
  "block",
  "off",
] as const;
export type MaskingCategoryAction = (typeof MASKING_CATEGORY_ACTIONS)[number];

export const MASKING_GLOSSARY_ACTIONS = ["mask", "block"] as const;
export type MaskingGlossaryAction = (typeof MASKING_GLOSSARY_ACTIONS)[number];

export const MASKING_CATEGORIES = [
  "secret",
  "email",
  "phone",
  "cnId",
  "bankCard",
  "privateIp",
] as const;
export type MaskingCategory = (typeof MASKING_CATEGORIES)[number];

export const MASKING_STAT_BUCKETS = [
  ...MASKING_CATEGORIES,
  "customGlossary",
] as const;
export type MaskingStatBucket = (typeof MASKING_STAT_BUCKETS)[number];

/** 内置敏感类别策略映射。 */
export interface MaskingCategoryPolicyMap {
  secret: MaskingCategoryAction;
  email: MaskingCategoryAction;
  phone: MaskingCategoryAction;
  cnId: MaskingCategoryAction;
  bankCard: MaskingCategoryAction;
  privateIp: MaskingCategoryAction;
}

/** 自定义企业术语表条目（项目代号、内部系统名、机密客户名等）。 */
export interface MaskingGlossaryEntry {
  term: string;
  replacementPrefix?: string;
  action: MaskingGlossaryAction;
}

/** 网关脱敏策略完整结构（持久化于 system_configs）。 */
export interface MaskingPolicy {
  enabled: boolean;
  mode: MaskingMode;
  categories: MaskingCategoryPolicyMap;
  customGlossary: MaskingGlossaryEntry[];
  allowlistPatterns: string[];
  maxReplacementsPerRequest: number;
}

/** 允许局部覆盖的策略输入（供 Try Masking 预览沙箱与草稿演练使用）。 */
export interface PartialMaskingPolicy {
  enabled?: boolean;
  mode?: MaskingMode;
  categories?: Partial<MaskingCategoryPolicyMap>;
  customGlossary?: MaskingGlossaryEntry[];
  allowlistPatterns?: string[];
  maxReplacementsPerRequest?: number;
}

/** 对外返回的策略视图（附加规范化 SHA-256 指纹，不含任何明文样本）。 */
export interface MaskingPolicyView extends MaskingPolicy {
  policyFingerprint: string;
}

/**
 * 脱敏统计摘要：只含类别命中次数、替换数与策略指纹，绝不含任何明文值。
 */
export interface MaskingStats {
  hitsByCategory: Record<MaskingStatBucket, number>;
  maskedByCategory: Record<MaskingStatBucket, number>;
  warnedByCategory: Record<MaskingStatBucket, number>;
  blockedByCategory: Record<MaskingStatBucket, number>;
  uniqueTokenCount: number;
  totalHits: number;
  totalMasked: number;
  totalWarned: number;
  totalBlocked: number;
  limitReached: boolean;
  policyFingerprint: string;
}

/** 占位符形态护栏常量（供扫描器与流式滑动窗口还原器共享）。 */
export const MASKING_PLACEHOLDER_OPEN = "[ACF_";
export const MASKING_PLACEHOLDER_MAX_LENGTH = 40;
export const MASKING_MAX_GLOSSARY_ENTRIES = 200;
export const MASKING_MAX_ALLOWLIST_PATTERNS = 200;
export const MASKING_MIN_REPLACEMENTS_PER_REQUEST = 1;
export const MASKING_MAX_REPLACEMENTS_PER_REQUEST = 2000;
export const MASKING_DEFAULT_MAX_REPLACEMENTS = 200;

/** 占位符正则：固定线性形态，最大 40 字符，无嵌套量词。 */
export const MASKING_PLACEHOLDER_RE = /\[ACF_[A-Z0-9_]{1,24}_\d{1,6}\]/g;

/** 各类别默认占位符前缀（拼接后形如 `[ACF_SECRET_1]`、`[ACF_PII_EMAIL_1]`、`[ACF_TERM_1]`）。 */
export const MASKING_CATEGORY_PREFIX: Record<MaskingStatBucket, string> = {
  secret: "SECRET",
  email: "PII_EMAIL",
  phone: "PII_PHONE",
  cnId: "PII_CNID",
  bankCard: "PII_CARD",
  privateIp: "NET_IP",
  customGlossary: "TERM",
};

/** 策略默认值（默认关闭；开启后 6 类内置敏感检测即刻就绪）。 */
export const DEFAULT_MASKING_POLICY: MaskingPolicy = {
  enabled: false,
  mode: "mask",
  categories: {
    secret: "mask",
    email: "mask",
    phone: "mask",
    cnId: "mask",
    bankCard: "mask",
    privateIp: "mask",
  },
  customGlossary: [],
  allowlistPatterns: [],
  maxReplacementsPerRequest: MASKING_DEFAULT_MAX_REPLACEMENTS,
};

/** 构造全零的类别计数表。 */
export function createEmptyCategoryCounts(): Record<MaskingStatBucket, number> {
  return {
    secret: 0,
    email: 0,
    phone: 0,
    cnId: 0,
    bankCard: 0,
    privateIp: 0,
    customGlossary: 0,
  };
}

/** 构造全零统计对象。 */
export function createEmptyMaskingStats(
  policyFingerprint: string,
): MaskingStats {
  return {
    hitsByCategory: createEmptyCategoryCounts(),
    maskedByCategory: createEmptyCategoryCounts(),
    warnedByCategory: createEmptyCategoryCounts(),
    blockedByCategory: createEmptyCategoryCounts(),
    uniqueTokenCount: 0,
    totalHits: 0,
    totalMasked: 0,
    totalWarned: 0,
    totalBlocked: 0,
    limitReached: false,
    policyFingerprint,
  };
}

/** 清洗自定义占位符前缀：仅保留 `[A-Z0-9_]`，去重复 `ACF_` 前缀，截断至 18 字符。 */
export function sanitizePlaceholderPrefix(raw?: string): string {
  if (!raw || typeof raw !== "string") {
    return MASKING_CATEGORY_PREFIX.customGlossary;
  }
  let normalized = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (normalized.startsWith("ACF_")) {
    normalized = normalized.slice(4);
  }
  normalized = normalized.replace(/^_+|_+$/g, "").slice(0, 18);
  return normalized.length > 0
    ? normalized
    : MASKING_CATEGORY_PREFIX.customGlossary;
}

/**
 * 计算策略的规范化 SHA-256 指纹（用于审计留痕、台账归因与多实例版本对账）。
 */
export function computePolicyFingerprint(policy: MaskingPolicy): string {
  const canonical = {
    enabled: Boolean(policy.enabled),
    mode: policy.mode,
    categories: {
      secret: policy.categories.secret,
      email: policy.categories.email,
      phone: policy.categories.phone,
      cnId: policy.categories.cnId,
      bankCard: policy.categories.bankCard,
      privateIp: policy.categories.privateIp,
    },
    customGlossary: policy.customGlossary.map((entry) => ({
      term: entry.term,
      replacementPrefix: entry.replacementPrefix
        ? sanitizePlaceholderPrefix(entry.replacementPrefix)
        : MASKING_CATEGORY_PREFIX.customGlossary,
      action: entry.action,
    })),
    allowlistPatterns: [...policy.allowlistPatterns],
    maxReplacementsPerRequest: policy.maxReplacementsPerRequest,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** 构造新占位符的结果。 */
export interface TokenAllocationResult {
  token: string | null;
  created: boolean;
  limitReached: boolean;
}

/**
 * 单次请求级别的短暂内存双向映射上下文。
 *
 * 安全约束：
 * - 仅驻留内存，随请求结束调用 `destroy()` 立刻清空，绝不落库 / 落盘；
 * - 覆盖 `toJSON()` 防止误传入日志器或序列化时泄露任何敏感明文；
 * - 同一明文在同一请求内（跨多条消息）始终分配同一确定性占位符。
 */
export class MaskingSessionContext {
  readonly policyFingerprint: string;

  private readonly plainToToken = new Map<string, string>();
  private readonly tokenToPlain = new Map<string, string>();
  private readonly tokenToBucket = new Map<string, MaskingStatBucket>();
  private readonly counters = new Map<string, number>();
  private readonly reservedTokens = new Set<string>();
  private readonly stats: MaskingStats;
  private maxLen = 0;
  private destroyed = false;

  constructor(policyFingerprint: string) {
    this.policyFingerprint = policyFingerprint;
    this.stats = createEmptyMaskingStats(policyFingerprint);
  }

  /**
   * 预扫描原文中已存在的 `[ACF_...]` 字面量，避免新分配的占位符与用户输入冲突。
   */
  reserveExistingTokens(text: string): void {
    if (this.destroyed || !text || !text.includes(MASKING_PLACEHOLDER_OPEN)) {
      return;
    }
    const re = new RegExp(MASKING_PLACEHOLDER_RE.source, "g");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (!this.tokenToPlain.has(match[0])) {
        this.reservedTokens.add(match[0]);
      }
    }
  }

  /**
   * 获取或分配明文对应的确定性占位符。
   * 已存在映射的明文总是复用既有占位符（即使达到上限也不会在同一请求内发生半截泄露）。
   */
  getOrCreateToken(
    prefix: string,
    plaintext: string,
    bucket: MaskingStatBucket,
    maxReplacements: number,
  ): TokenAllocationResult {
    this.assertActive();

    const existing = this.plainToToken.get(plaintext);
    if (existing !== undefined) {
      return { token: existing, created: false, limitReached: false };
    }

    if (this.tokenToPlain.size >= maxReplacements) {
      this.stats.limitReached = true;
      return { token: null, created: false, limitReached: true };
    }

    const safePrefix = sanitizePlaceholderPrefix(prefix);
    let seq = this.counters.get(safePrefix) ?? 0;
    let candidate = "";
    do {
      seq += 1;
      candidate = `${MASKING_PLACEHOLDER_OPEN}${safePrefix}_${seq}]`;
    } while (
      this.tokenToPlain.has(candidate) ||
      this.reservedTokens.has(candidate)
    );

    this.counters.set(safePrefix, seq);
    this.plainToToken.set(plaintext, candidate);
    this.tokenToPlain.set(candidate, plaintext);
    this.tokenToBucket.set(candidate, bucket);
    if (candidate.length > this.maxLen) {
      this.maxLen = candidate.length;
    }
    this.stats.uniqueTokenCount = this.tokenToPlain.size;

    return { token: candidate, created: true, limitReached: false };
  }

  /** 按占位符反查原始明文；非本会话签发的占位符返回 undefined。 */
  resolveToken(token: string): string | undefined {
    if (this.destroyed) return undefined;
    return this.tokenToPlain.get(token);
  }

  /** 判断当前会话是否存在严格以 `prefix` 开头的未完整占位符（供流式还原窗口使用）。 */
  hasStrictTokenPrefix(prefix: string): boolean {
    if (this.destroyed || !prefix || this.tokenToPlain.size === 0) {
      return false;
    }
    for (const token of this.tokenToPlain.keys()) {
      if (token.length > prefix.length && token.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  /** 记录一次类别命中（仅累加计数，绝不保存明文）。 */
  recordHit(
    bucket: MaskingStatBucket,
    outcome: "masked" | "warned" | "blocked",
  ): void {
    if (this.destroyed) return;
    this.stats.hitsByCategory[bucket] += 1;
    this.stats.totalHits += 1;
    if (outcome === "masked") {
      this.stats.maskedByCategory[bucket] += 1;
      this.stats.totalMasked += 1;
    } else if (outcome === "warned") {
      this.stats.warnedByCategory[bucket] += 1;
      this.stats.totalWarned += 1;
    } else {
      this.stats.blockedByCategory[bucket] += 1;
      this.stats.totalBlocked += 1;
    }
  }

  /** 标记请求触发了单次替换数上限。 */
  markLimitReached(): void {
    if (!this.destroyed) {
      this.stats.limitReached = true;
    }
  }

  /** 是否至少签发过一个占位符。 */
  hasTokens(): boolean {
    return !this.destroyed && this.tokenToPlain.size > 0;
  }

  /** 已签发的唯一占位符数量。 */
  tokenCount(): number {
    return this.destroyed ? 0 : this.tokenToPlain.size;
  }

  /** 当前会话签发占位符的最大字符长度（上限 40）。 */
  maxTokenLength(): number {
    return this.destroyed
      ? 0
      : Math.min(MASKING_PLACEHOLDER_MAX_LENGTH, this.maxLen);
  }

  /** 返回当前会话签发的占位符清单（仅占位符与类别，不含明文）。 */
  listTokenMeta(): Array<{ token: string; category: MaskingStatBucket }> {
    if (this.destroyed) return [];
    const out: Array<{ token: string; category: MaskingStatBucket }> = [];
    for (const [token, category] of this.tokenToBucket.entries()) {
      out.push({ token, category });
    }
    return out;
  }

  /** 返回安全可序列化的统计快照（绝不含任何敏感明文）。 */
  getStatsSnapshot(): MaskingStats {
    return {
      hitsByCategory: { ...this.stats.hitsByCategory },
      maskedByCategory: { ...this.stats.maskedByCategory },
      warnedByCategory: { ...this.stats.warnedByCategory },
      blockedByCategory: { ...this.stats.blockedByCategory },
      uniqueTokenCount: this.stats.uniqueTokenCount,
      totalHits: this.stats.totalHits,
      totalMasked: this.stats.totalMasked,
      totalWarned: this.stats.totalWarned,
      totalBlocked: this.stats.totalBlocked,
      limitReached: this.stats.limitReached,
      policyFingerprint: this.stats.policyFingerprint,
    };
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  /**
   * 显式销毁上下文并清空双向明文映射，请求结束 / finally 中必须调用。
   */
  destroy(): void {
    if (this.destroyed) return;
    this.plainToToken.clear();
    this.tokenToPlain.clear();
    this.tokenToBucket.clear();
    this.counters.clear();
    this.reservedTokens.clear();
    this.maxLen = 0;
    this.destroyed = true;
  }

  /** 安全序列化兜底：即便被误传给 JSON.stringify / 日志器也绝不输出明文。 */
  toJSON(): Record<string, unknown> {
    return {
      policyFingerprint: this.policyFingerprint,
      tokenCount: this.tokenCount(),
      destroyed: this.destroyed,
      stats: this.getStatsSnapshot(),
    };
  }

  private assertActive(): void {
    if (this.destroyed) {
      throw new Error("MaskingSessionContext has already been destroyed");
    }
  }
}
