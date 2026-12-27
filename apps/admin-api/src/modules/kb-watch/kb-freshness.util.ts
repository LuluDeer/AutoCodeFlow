/**
 * 知识库新鲜度雷达与近似重复分块检测——纯零依赖分析引擎。
 *
 * 设计目标：
 *  - 纯函数、零第三方依赖、完全确定性（可传入固定 `now` 复现）；
 *  - 新鲜度分级：`aging >= 75%`、`stale >= 100%`、`critical_stale >= 150%` of `maxAgeDays`；
 *  - 近似重复检测：归一化拉丁词 3-gram + CJK 2-gram shingle Jaccard 相似度，
 *    通过整数编码 + 长度上界剪枝 + 双指针有序交集，上限 300 分块在 V8 下耗时 < 15ms；
 *  - 机密保护 fail-closed：默认屏蔽 `sensitivity === 'confidential'` 文档的原始片段文本。
 */

export const KB_FRESHNESS_STATUSES = [
  "fresh",
  "aging",
  "stale",
  "critical_stale",
] as const;

export type KbFreshnessStatus = (typeof KB_FRESHNESS_STATUSES)[number];

export const DEFAULT_MAX_AGE_DAYS = 90;
export const MIN_MAX_AGE_DAYS = 1;
export const MAX_MAX_AGE_DAYS = 3650;

export const AGING_RATIO_THRESHOLD = 0.75;
export const STALE_RATIO_THRESHOLD = 1.0;
export const CRITICAL_STALE_RATIO_THRESHOLD = 1.5;

export const DEFAULT_DUPLICATE_THRESHOLD = 0.82;
export const MIN_DUPLICATE_THRESHOLD = 0.5;
export const MAX_DUPLICATE_THRESHOLD = 0.99;

/** 单次 O(N^2) 近似重复扫描的硬上限，确保最坏耗时 < 15ms。 */
export const MAX_CHUNKS_FOR_DUPLICATE_SCAN = 300;
export const DEFAULT_DUPLICATE_PAIR_LIMIT = 50;
export const MAX_DUPLICATE_PAIR_LIMIT = 200;

export const MAX_PREVIEW_CHARS = 160;
export const CONFIDENTIAL_MASKED_PREVIEW =
  "[REDACTED: confidential document]" as const;

const MS_PER_DAY = 86_400_000;

/** 严重度排序权重（越陈旧越靠前）。 */
export const FRESHNESS_STATUS_SEVERITY_RANK: Readonly<
  Record<KbFreshnessStatus, number>
> = {
  critical_stale: 0,
  stale: 1,
  aging: 2,
  fresh: 3,
};

export interface DocFreshnessClassification {
  status: KbFreshnessStatus;
  ageDays: number;
  daysUntilStale: number;
  maxAgeDays: number;
  freshnessRatio: number;
  baselineAt: string | null;
}

export interface DuplicateScanChunkInput {
  chunkId: string;
  docId: string;
  docTitle: string;
  ordinal?: number;
  text: string;
  sensitivity?: string | null;
}

export interface DetectDuplicateChunksOptions {
  /** 参与扫描的分块数上限（硬上限 300）。 */
  maxChunks?: number;
  /** 返回的重复对数量上限（默认 50，硬上限 200）。 */
  limit?: number;
  /**
   * 是否允许展示 `sensitivity === 'confidential'` 文档的预览片段。
   * 默认 `false`（fail-closed）：仅显式确认调用方为 ADMIN 时才传 `true`。
   */
  allowConfidentialPreview?: boolean;
}

export interface DuplicateChunkPair {
  chunkAId: string;
  chunkBId: string;
  docAId: string;
  docBId: string;
  docATitle: string;
  docBTitle: string;
  chunkAOrdinal: number;
  chunkBOrdinal: number;
  /** 0..1 区间 Jaccard 相似度（保留 4 位小数）。 */
  similarity: number;
  /** 安全片段预览（机密且未放行时恒为 `[REDACTED: confidential document]`）。 */
  preview: string;
  /** 片段预览是否因机密保护被脱敏遮蔽。 */
  previewMasked: boolean;
  /** 该重复对中是否至少有一篇文档为 `confidential`。 */
  confidential: boolean;
}

export interface KbHealthSummaryInput {
  totalDocs: number;
  freshCount?: number;
  agingCount?: number;
  staleCount: number;
  criticalStaleCount?: number;
  emptyDocCount: number;
  duplicatePairCount: number;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function round4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return rounded === 0 ? 0 : rounded;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** 归一 `maxAgeDays` 到合法区间 `[1, 3650]`（非法值回落默认 90）。 */
export function clampMaxAgeDays(maxAgeDays: number | null | undefined): number {
  if (typeof maxAgeDays !== "number" || !Number.isFinite(maxAgeDays)) {
    return DEFAULT_MAX_AGE_DAYS;
  }
  const intVal = Math.floor(maxAgeDays);
  if (intVal < MIN_MAX_AGE_DAYS) return MIN_MAX_AGE_DAYS;
  if (intVal > MAX_MAX_AGE_DAYS) return MAX_MAX_AGE_DAYS;
  return intVal;
}

/** 归一相似度阈值到 `[0.5, 0.99]`（非法值回落 0.82）。 */
export function clampDuplicateThreshold(
  threshold: number | null | undefined,
): number {
  if (typeof threshold !== "number" || !Number.isFinite(threshold)) {
    return DEFAULT_DUPLICATE_THRESHOLD;
  }
  if (threshold < MIN_DUPLICATE_THRESHOLD) return MIN_DUPLICATE_THRESHOLD;
  if (threshold > MAX_DUPLICATE_THRESHOLD) return MAX_DUPLICATE_THRESHOLD;
  return round4(threshold);
}

/** 判断敏感级别是否为机密（大小写不敏感）。 */
export function isConfidentialSensitivity(
  sensitivity: string | null | undefined,
): boolean {
  return (
    typeof sensitivity === "string" &&
    sensitivity.trim().toLowerCase() === "confidential"
  );
}

/**
 * 构造安全预览文本：
 * - 若文档为 `confidential` 且 `!allowConfidentialPreview`，恒返回 `[REDACTED: confidential document]`，
 *   绝不泄露任何原文子串；
 * - 否则折叠多余空白并截断至 `maxChars`（默认 160）。
 */
export function buildSafePreview(
  rawText: string | null | undefined,
  sensitivity: string | null | undefined,
  allowConfidentialPreview = false,
  maxChars = MAX_PREVIEW_CHARS,
): { preview: string; previewMasked: boolean; confidential: boolean } {
  const confidential = isConfidentialSensitivity(sensitivity);
  if (confidential && !allowConfidentialPreview) {
    return {
      preview: CONFIDENTIAL_MASKED_PREVIEW,
      previewMasked: true,
      confidential: true,
    };
  }
  const collapsed = String(rawText ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) {
    return {
      preview: "",
      previewMasked: false,
      confidential,
    };
  }
  const safeMax = Math.max(16, Math.floor(maxChars));
  const preview =
    collapsed.length <= safeMax
      ? collapsed
      : `${collapsed.slice(0, safeMax - 1).trimEnd()}…`;
  return {
    preview,
    previewMasked: false,
    confidential,
  };
}

/**
 * 文档新鲜度分级函数。
 *
 * 基准时间取 `docUpdatedAt` 与 `lastVerifiedAt` 中较新者：
 * - `ratio = ageDays / maxAgeDays`
 * - `ratio >= 1.5`  → `'critical_stale'`
 * - `ratio >= 1.0`  → `'stale'`
 * - `ratio >= 0.75` → `'aging'`
 * - `ratio < 0.75`  → `'fresh'`
 */
export function classifyDocFreshness(
  docUpdatedAt: Date | string | null | undefined,
  lastVerifiedAt: Date | string | null | undefined,
  maxAgeDays: number = DEFAULT_MAX_AGE_DAYS,
  now: Date | string = new Date(),
): DocFreshnessClassification {
  const effectiveMaxAgeDays = clampMaxAgeDays(maxAgeDays);
  const nowMs = toTimestampMs(now) ?? Date.now();
  const updatedMs = toTimestampMs(docUpdatedAt);
  const verifiedMs = toTimestampMs(lastVerifiedAt);

  let baselineMs: number | null = null;
  if (updatedMs !== null && verifiedMs !== null) {
    baselineMs = Math.max(updatedMs, verifiedMs);
  } else if (updatedMs !== null) {
    baselineMs = updatedMs;
  } else if (verifiedMs !== null) {
    baselineMs = verifiedMs;
  }

  if (baselineMs === null) {
    return {
      status: "fresh",
      ageDays: 0,
      daysUntilStale: effectiveMaxAgeDays,
      maxAgeDays: effectiveMaxAgeDays,
      freshnessRatio: 0,
      baselineAt: null,
    };
  }

  const rawAgeDays = Math.max(0, (nowMs - baselineMs) / MS_PER_DAY);
  const ratio = rawAgeDays / effectiveMaxAgeDays;

  let status: KbFreshnessStatus;
  if (ratio >= CRITICAL_STALE_RATIO_THRESHOLD) {
    status = "critical_stale";
  } else if (ratio >= STALE_RATIO_THRESHOLD) {
    status = "stale";
  } else if (ratio >= AGING_RATIO_THRESHOLD) {
    status = "aging";
  } else {
    status = "fresh";
  }

  return {
    status,
    ageDays: round1(rawAgeDays),
    daysUntilStale: round1(effectiveMaxAgeDays - rawAgeDays),
    maxAgeDays: effectiveMaxAgeDays,
    freshnessRatio: round4(ratio),
    baselineAt: new Date(baselineMs).toISOString(),
  };
}

/**
 * 提取归一化 shingle 集合（同时支持拉丁词 3-gram 与 CJK 2-gram）：
 *  - NFKC 归一化 + 小写 + 剥离标点/多余空白；
 *  - 连续拉丁字母/数字词流 → 3-gram shingle（少于 3 词时退化为整段短语）；
 *  - 连续 CJK 表意文字 / 假名 / 韩文串 → 2-gram shingle（单字回落单字）；
 *  - 纯空白或纯标点返回空集合，避免误报 1.0 重复。
 */
export function extractNormalizedShingles(text: string): Set<string> {
  const shingles = new Set<string>();
  if (!text) return shingles;

  const normalized = text.normalize("NFKC").toLowerCase();
  const latinWords: string[] = [];

  // 单次正则扫描所有拉丁词与 CJK 连续串（无回溯风险）
  const tokenPattern =
    /([a-z0-9]+)|([\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(normalized)) !== null) {
    if (match[1]) {
      latinWords.push(match[1]);
    } else if (match[2]) {
      const cjkRun = match[2];
      if (cjkRun.length === 1) {
        shingles.add(`c:${cjkRun}`);
      } else {
        for (let i = 0; i <= cjkRun.length - 2; i += 1) {
          shingles.add(`c:${cjkRun.slice(i, i + 2)}`);
        }
      }
    }
  }

  if (latinWords.length >= 3) {
    for (let i = 0; i <= latinWords.length - 3; i += 1) {
      shingles.add(
        `l:${latinWords[i]} ${latinWords[i + 1]} ${latinWords[i + 2]}`,
      );
    }
  } else if (latinWords.length === 2) {
    shingles.add(`l:${latinWords[0]} ${latinWords[1]}`);
  } else if (latinWords.length === 1 && latinWords[0].length >= 4) {
    shingles.add(`l:${latinWords[0]}`);
  }

  return shingles;
}

/** 两个严格递增无重复 Uint32Array 的交集基数（线性双指针）。 */
function sortedIntersectionSize(a: Uint32Array, b: Uint32Array): number {
  let i = 0;
  let j = 0;
  let count = 0;
  const lenA = a.length;
  const lenB = b.length;
  while (i < lenA && j < lenB) {
    const va = a[i];
    const vb = b[j];
    if (va === vb) {
      count += 1;
      i += 1;
      j += 1;
    } else if (va < vb) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return count;
}

/**
 * 确定性近似重复分块检测（零依赖、归一化 3-gram 拉丁词 + CJK 2-gram Jaccard 相似度）。
 *
 * 性能护栏：
 *  - 输入自动截断至前 `maxChunks`（默认与硬上限均为 300）；
 *  - shingle 字典编码为 `Uint32Array` + 长度上界剪枝（`min(|A|,|B|)/max(|A|,|B|) < threshold` O(1) 跳过），
 *    300 块全对比较稳定 < 15ms。
 *
 * 安全护栏：
 *  - 默认 `allowConfidentialPreview = false`（fail-closed）；只要 pair 中任一方文档敏感级为
 *    `confidential`，`preview` 即遮蔽为 `[REDACTED: confidential document]` 且 `previewMasked = true`。
 */
export function detectNearDuplicateChunks(
  chunks: ReadonlyArray<DuplicateScanChunkInput>,
  threshold: number = DEFAULT_DUPLICATE_THRESHOLD,
  options?: DetectDuplicateChunksOptions,
): DuplicateChunkPair[] {
  if (!Array.isArray(chunks) || chunks.length < 2) return [];

  const effectiveThreshold = clampDuplicateThreshold(threshold);
  const maxChunks = Math.max(
    0,
    Math.min(
      Math.floor(options?.maxChunks ?? MAX_CHUNKS_FOR_DUPLICATE_SCAN),
      MAX_CHUNKS_FOR_DUPLICATE_SCAN,
    ),
  );
  const limit = Math.max(
    1,
    Math.min(
      Math.floor(options?.limit ?? DEFAULT_DUPLICATE_PAIR_LIMIT),
      MAX_DUPLICATE_PAIR_LIMIT,
    ),
  );
  const allowConfidentialPreview = options?.allowConfidentialPreview === true;

  const bounded = chunks.slice(0, maxChunks);
  const vocab = new Map<string, number>();
  let nextId = 1;

  interface PreparedChunk {
    input: DuplicateScanChunkInput;
    ids: Uint32Array;
    confidential: boolean;
  }

  const prepared: PreparedChunk[] = [];
  for (const chunk of bounded) {
    const shingleSet = extractNormalizedShingles(chunk.text ?? "");
    if (shingleSet.size === 0) continue;
    const arr = new Uint32Array(shingleSet.size);
    let idx = 0;
    for (const s of shingleSet) {
      let id = vocab.get(s);
      if (id === undefined) {
        id = nextId;
        nextId += 1;
        vocab.set(s, id);
      }
      arr[idx] = id;
      idx += 1;
    }
    arr.sort();
    prepared.push({
      input: chunk,
      ids: arr,
      confidential: isConfidentialSensitivity(chunk.sensitivity),
    });
  }

  const pairs: DuplicateChunkPair[] = [];
  const n = prepared.length;

  for (let i = 0; i < n; i += 1) {
    const a = prepared[i];
    const lenA = a.ids.length;
    for (let j = i + 1; j < n; j += 1) {
      const b = prepared[j];
      if (a.input.chunkId === b.input.chunkId) continue;
      const lenB = b.ids.length;

      // O(1) 长度上界剪枝：Jaccard 最大不可能超过 min(lenA, lenB) / max(lenA, lenB)
      const minLen = lenA < lenB ? lenA : lenB;
      const maxLen = lenA > lenB ? lenA : lenB;
      if (minLen / maxLen < effectiveThreshold) continue;

      const inter = sortedIntersectionSize(a.ids, b.ids);
      if (inter === 0) continue;
      const union = lenA + lenB - inter;
      const similarity = inter / union;

      if (similarity + 1e-12 < effectiveThreshold) continue;

      const eitherConfidential = a.confidential || b.confidential;
      const previewInfo = buildSafePreview(
        a.input.text,
        eitherConfidential ? "confidential" : "internal",
        allowConfidentialPreview,
      );

      pairs.push({
        chunkAId: a.input.chunkId,
        chunkBId: b.input.chunkId,
        docAId: a.input.docId,
        docBId: b.input.docId,
        docATitle: a.input.docTitle,
        docBTitle: b.input.docTitle,
        chunkAOrdinal: Number.isFinite(a.input.ordinal)
          ? Number(a.input.ordinal)
          : 1,
        chunkBOrdinal: Number.isFinite(b.input.ordinal)
          ? Number(b.input.ordinal)
          : 1,
        similarity: round4(similarity),
        preview: previewInfo.preview,
        previewMasked: previewInfo.previewMasked,
        confidential: eitherConfidential,
      });
    }
  }

  pairs.sort((x, y) => {
    if (y.similarity !== x.similarity) return y.similarity - x.similarity;
    const docCmp = x.docAId.localeCompare(y.docAId);
    if (docCmp !== 0) return docCmp;
    const chunkACmp = x.chunkAId.localeCompare(y.chunkAId);
    if (chunkACmp !== 0) return chunkACmp;
    const docBCmp = x.docBId.localeCompare(y.docBId);
    if (docBCmp !== 0) return docBCmp;
    return x.chunkBId.localeCompare(y.chunkBId);
  });

  return pairs.slice(0, limit);
}

/**
 * 知识库整体健康度评分（0..100 整数）。
 *
 * 扣分维度：
 *  - 新鲜度衰减（最多扣 55 分）：aging 占 10 分权重、stale 占 45 分权重、critical_stale 占 60 分权重（上限 55）；
 *  - 空文档 / 零分块占比（最多扣 25 分）；
 *  - 近似重复分块对比例（最多扣 20 分）。
 * 空知识库（`totalDocs <= 0`）无缺陷，返回基线 100。
 */
export function computeKbHealthScore(summary: KbHealthSummaryInput): number {
  const totalDocs = Number.isFinite(summary.totalDocs)
    ? Math.max(0, Math.floor(summary.totalDocs))
    : 0;
  if (totalDocs === 0) return 100;

  const agingCount = Math.max(0, Number(summary.agingCount ?? 0) || 0);
  const staleCount = Math.max(0, Number(summary.staleCount ?? 0) || 0);
  const criticalStaleCount = Math.max(
    0,
    Number(summary.criticalStaleCount ?? 0) || 0,
  );
  const emptyDocCount = Math.max(0, Number(summary.emptyDocCount ?? 0) || 0);
  const duplicatePairCount = Math.max(
    0,
    Number(summary.duplicatePairCount ?? 0) || 0,
  );

  const agingRatio = clamp01(agingCount / totalDocs);
  const staleRatio = clamp01(staleCount / totalDocs);
  const criticalStaleRatio = clamp01(criticalStaleCount / totalDocs);
  const freshnessPenalty = Math.min(
    55,
    agingRatio * 10 + staleRatio * 45 + criticalStaleRatio * 60,
  );

  const emptyPenalty = clamp01(emptyDocCount / totalDocs) * 25;
  const duplicatePenalty = clamp01(duplicatePairCount / totalDocs) * 20;

  const rawScore = 100 - freshnessPenalty - emptyPenalty - duplicatePenalty;
  return Math.max(0, Math.min(100, Math.round(rawScore)));
}
