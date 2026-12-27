import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { KB_RETRIEVAL_CODES } from "../../common/errors/catalog/kb-retrieval-codes";
import type { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../knowledge-base/entities/kb-doc.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  INSPECT_DEFAULT_INCLUDE_UNREVIEWED_PENALTY,
  INSPECT_DEFAULT_LEXICAL_WEIGHT,
  INSPECT_DEFAULT_MIN_SCORE,
  INSPECT_DEFAULT_TOP_K,
  INSPECT_DEFAULT_VECTOR_WEIGHT,
  INSPECT_MAX_DOC_IDS,
  INSPECT_MAX_QUERY_CHARS,
  INSPECT_MAX_TOP_K,
  type ChunkInspectorMode,
  type InspectKbRetrievalDto,
  type InspectKbRetrievalResultDto,
  type InspectedChunkDto,
} from "./dto/chunk-inspector.dto";
import {
  MAX_QUERY_TERMS,
  escapeLikePattern,
  makeSnippet,
  reviewDecayFactor,
} from "./kb-retrieval.util";

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 单次候选拉取上限（词法预筛与混合候选共享上界，防止全表拉爆内存）。 */
const CANDIDATE_ROW_CAP = 500;

/** 混合模式下实时调用外部/本地向量化接口时的单次最大分块批量上限。 */
const MAX_VECTOR_EMBED_CANDIDATES = 64;

/** BM25 词频饱和与长度归一化标准参数。 */
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const TITLE_TF_WEIGHT = 1.5;
const LEXICAL_BM25_SHARE = 0.7;
const LEXICAL_COVERAGE_SHARE = 0.3;

/** 非管理员检视机密级文档时的安全遮罩片段（绝不含任何原文内容）。 */
export const CONFIDENTIAL_MASKED_SNIPPET =
  "[机密内容已脱敏] 该文档标记为机密级（confidential），非管理员检视时已隐藏原文片段。";

/** 非管理员检视机密遮罩分块时的敏感级降权乘子（只降权不排除）。 */
export const CONFIDENTIAL_MASKED_SENSITIVITY_MULTIPLIER = 0.85;

/** 可选向量嵌入提供者的 DI Token；未注册时服务自动回退 `lexical_fallback`。 */
export const KB_INSPECTOR_EMBEDDING_PROVIDER =
  "KB_INSPECTOR_EMBEDDING_PROVIDER";

/** 可插拔向量嵌入接口：返回 null 或抛异常时均优雅回退为纯词法打分。 */
export interface KbInspectorEmbeddingProvider {
  embedQuery(query: string): Promise<number[] | null>;
  embedTexts?(texts: string[]): Promise<Array<number[] | null>>;
}

interface InspectorCandidateRow {
  chunkId: string;
  docId: string;
  ordinal: number | string;
  text: string;
  startOffset?: number | string;
  endOffset?: number | string;
  title: string;
  visibility?: string;
  ownerUserId?: number | string | null;
  aclUserIds?: unknown;
  projectId?: string | null;
  archivedAt?: Date | string | null;
  sensitivity?: KbDocSensitivity | null;
  reviewedAt?: Date | string | null;
  updatedAt?: Date | string | null;
  /** 可选预计算向量（供测试替身或后续视图扩展消费；当前表无此列，SQL 不选择）。 */
  embedding?: unknown;
}

type KbRetrievalCode = keyof typeof KB_RETRIEVAL_CODES;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * 中英混合分词器（纯函数，无 IO）：
 * - 连续汉字按 2-gram 切分（单字保留单字），与检索侧 `extractQueryTerms` 同口径；
 * - 拉丁字母与数字按非字母数字分隔符切分为小写词元（支持 `RAG/BM25`、`部署Kubernetes集群`）；
 * - 去重保序，上限 `MAX_QUERY_TERMS`（32）。
 */
export function tokenizeInspectorTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  const terms = new Set<string>();
  const tokenPattern =
    /[\u3400-\u9fff\uf900-\ufaff]+|(?:(?![\u3400-\u9fff\uf900-\ufaff])[\p{L}\p{N}])+/gu;

  for (const match of normalized.matchAll(tokenPattern)) {
    const segment = match[0];
    if (!segment) continue;

    if (/^[\u3400-\u9fff\uf900-\ufaff]+$/.test(segment)) {
      if (segment.length === 1) {
        terms.add(segment);
      } else {
        for (let i = 0; i < segment.length - 1; i += 1) {
          terms.add(segment.slice(i, i + 2));
        }
      }
    } else {
      terms.add(segment);
    }

    if (terms.size >= MAX_QUERY_TERMS) break;
  }

  return [...terms].slice(0, MAX_QUERY_TERMS);
}

/** 统计 needle 在 haystack 中的非重叠出现次数（调用方已做小写归一）。 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

/** 解析数值向量（支持 number[] 或 pgvector 文本 `[0.1,0.2]`），非法返回 null。 */
export function parseEmbeddingVector(raw: unknown): number[] | null {
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    const out: number[] = [];
    for (const item of raw) {
      if (typeof item !== "number" || !Number.isFinite(item)) return null;
      out.push(item);
    }
    return out;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return null;
    const parts = inner.split(",");
    const out: number[] = [];
    for (const part of parts) {
      const n = Number(part.trim());
      if (!Number.isFinite(n)) return null;
      out.push(n);
    }
    return out.length > 0 ? out : null;
  }

  return null;
}

/** 余弦相似度（维度不匹配/零向量/非有限值返回 null；结果钳位至 [0, 1]）。 */
export function cosineSimilarity(
  a: readonly number[],
  b: readonly number[],
): number | null {
  if (a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i];
    const bv = b[i];
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return null;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA <= 0 || normB <= 0) return null;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return clamp01(raw);
}

/** 时间值归一为 ISO-8601 字符串，缺失或非法返回 null。 */
function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseAclUserIds(raw: unknown): number[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: number[] = [];
  for (const item of list) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return out;
}

interface LexicalEvaluation {
  lexicalScore: number;
  matchedTerms: string[];
}

/**
 * 候选集内 BM25 + 词项覆盖率词法评分（纯函数，结果严格落在 [0, 1]）。
 * - IDF 随候选集文档频率平滑衰减，稀有词权重高于高频泛词；
 * - 标题命中按 `TITLE_TF_WEIGHT` 加权；
 * - 未命中任何词项时恒为 0。
 */
export function computeLexicalScores(
  candidates: ReadonlyArray<{ text: string; title: string }>,
  terms: readonly string[],
): LexicalEvaluation[] {
  const n = candidates.length;
  if (n === 0 || terms.length === 0) {
    return candidates.map((): LexicalEvaluation => ({
      lexicalScore: 0,
      matchedTerms: [],
    }));
  }

  const lowerCandidates = candidates.map((item) => ({
    body: item.text.toLowerCase(),
    title: item.title.toLowerCase(),
    docLen: Math.max(1, item.text.length),
  }));

  const avgDocLen =
    lowerCandidates.reduce((sum, item) => sum + item.docLen, 0) / n;

  // 逐词统计每个候选的 TF 与候选集 DF
  const df = new Array<number>(terms.length).fill(0);
  const perCandidateTfs: number[][] = lowerCandidates.map(() =>
    new Array<number>(terms.length).fill(0),
  );

  for (let cIdx = 0; cIdx < n; cIdx += 1) {
    const { body, title } = lowerCandidates[cIdx];
    const tfs = perCandidateTfs[cIdx];
    for (let tIdx = 0; tIdx < terms.length; tIdx += 1) {
      const term = terms[tIdx];
      const bodyHits = countOccurrences(body, term);
      const titleHits = countOccurrences(title, term);
      const weightedTf = bodyHits + TITLE_TF_WEIGHT * titleHits;
      if (weightedTf > 0) {
        tfs[tIdx] = weightedTf;
        df[tIdx] += 1;
      }
    }
  }

  const idfs = df.map((docFreq) =>
    Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5)),
  );
  const maxPossibleBm25 = idfs.reduce(
    (sum, idf) => sum + idf * (BM25_K1 + 1),
    0,
  );

  return lowerCandidates.map((item, cIdx) => {
    const tfs = perCandidateTfs[cIdx];
    const matchedTerms: string[] = [];
    let rawBm25 = 0;
    const lenNorm =
      1 - BM25_B + BM25_B * (item.docLen / Math.max(1, avgDocLen));

    for (let tIdx = 0; tIdx < terms.length; tIdx += 1) {
      const tf = tfs[tIdx];
      if (tf <= 0) continue;
      matchedTerms.push(terms[tIdx]);
      rawBm25 += idfs[tIdx] * ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * lenNorm));
    }

    if (matchedTerms.length === 0) {
      return { lexicalScore: 0, matchedTerms };
    }

    const bm25Norm =
      maxPossibleBm25 > 0 ? clamp01(rawBm25 / maxPossibleBm25) : 0;
    const coverage = matchedTerms.length / terms.length;
    const lexicalScore = round4(
      clamp01(
        LEXICAL_BM25_SHARE * bm25Norm + LEXICAL_COVERAGE_SHARE * coverage,
      ),
    );
    return { lexicalScore, matchedTerms };
  });
}

@Injectable()
export class ChunkInspectorService {
  private readonly logger = new Logger(ChunkInspectorService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(KB_INSPECTOR_EMBEDDING_PROVIDER)
    private readonly embeddingProvider: KbInspectorEmbeddingProvider | null = null,
  ) {}

  /**
   * 交互式检视知识库分块检索与重排过程：
   *  1. 与 `KbRetrievalService` 保持逐字一致的文档可见性与项目 RBAC 收口；
   *  2. 非管理员访问 `sensitivity === 'confidential'` 文档时强制脱敏遮罩片段；
   *  3. 透明拆解向量余弦分、词法 BM25/覆盖率分、30 天未复审新鲜度乘子与敏感级乘子。
   */
  async inspect(
    user: AuthUser,
    dto: InspectKbRetrievalDto,
  ): Promise<InspectKbRetrievalResultDto> {
    const startedAt = performance.now();
    const queryText = typeof dto?.query === "string" ? dto.query.trim() : "";
    if (!queryText || queryText.length > INSPECT_MAX_QUERY_CHARS) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: INSPECT_MAX_QUERY_CHARS,
      });
    }

    const normalizedTerms = tokenizeInspectorTerms(queryText);
    if (normalizedTerms.length === 0) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: INSPECT_MAX_QUERY_CHARS,
      });
    }

    const projectId = this.normalizeProjectId(dto.projectId);
    const kbDocIds = this.normalizeDocIds(dto.kbDocIds);
    const topK = this.clampInt(
      dto.topK,
      INSPECT_DEFAULT_TOP_K,
      1,
      INSPECT_MAX_TOP_K,
    );
    const minScore = this.clampNumber(
      dto.minScore,
      INSPECT_DEFAULT_MIN_SCORE,
      0,
      1,
    );
    const vectorWeight = this.clampNumber(
      dto.vectorWeight,
      INSPECT_DEFAULT_VECTOR_WEIGHT,
      0,
      1,
    );
    const lexicalWeight = this.clampNumber(
      dto.lexicalWeight,
      INSPECT_DEFAULT_LEXICAL_WEIGHT,
      0,
      1,
    );
    const includeUnreviewedPenalty =
      dto.includeUnreviewedPenalty ??
      INSPECT_DEFAULT_INCLUDE_UNREVIEWED_PENALTY;

    // 显式传空数组 kbDocIds=[] 时直接短路，避免无效查表。
    if (kbDocIds !== null && kbDocIds.length === 0) {
      const elapsedMs = this.elapsedMs(startedAt);
      const emptyResult: InspectKbRetrievalResultDto = {
        query: queryText,
        normalizedTerms,
        elapsedMs,
        mode: "lexical_fallback",
        candidateCount: 0,
        returnedCount: 0,
        chunks: [],
      };
      await this.writeAudit(user, {
        queryLength: queryText.length,
        termCount: normalizedTerms.length,
        projectId,
        kbDocIdsCount: 0,
        topK,
        minScore,
        mode: emptyResult.mode,
        candidateCount: 0,
        returnedCount: 0,
        maskedCount: 0,
        unreviewedDecayedCount: 0,
      });
      return emptyResult;
    }

    const isAdmin = user.role === UserRole.ADMIN;
    const userId =
      typeof user.id === "number" && Number.isInteger(user.id) && user.id > 0
        ? user.id
        : null;
    if (userId === null) {
      return {
        query: queryText,
        normalizedTerms,
        elapsedMs: this.elapsedMs(startedAt),
        mode: "lexical_fallback",
        candidateCount: 0,
        returnedCount: 0,
        chunks: [],
      };
    }

    const memberProjectIds = isAdmin ? [] : await this.getProjectIds(userId);
    const memberProjectSet = new Set(memberProjectIds);

    // 尝试获取查询向量：仅在注入了提供者且 vectorWeight > 0 时触发，失败优雅降级。
    const queryEmbedding =
      vectorWeight > 0 ? await this.tryEmbedQuery(queryText) : null;

    const rawRows = await this.fetchCandidateRows({
      userId,
      isAdmin,
      memberProjectIds,
      terms: normalizedTerms,
      projectId,
      kbDocIds,
      preferHybridCandidates: queryEmbedding !== null,
    });

    const requestedDocIdSet = kbDocIds ? new Set(kbDocIds) : null;
    const visibleRows = rawRows.filter((row) =>
      this.isCandidateVisible(
        row,
        userId,
        isAdmin,
        memberProjectSet,
        projectId,
        requestedDocIdSet,
      ),
    );

    const lexicalScores = computeLexicalScores(
      visibleRows.map((row) => ({
        text: String(row.text ?? ""),
        title: String(row.title ?? ""),
      })),
      normalizedTerms,
    );

    // 解析向量得分（若有任何有效候选向量则进入 hybrid，否则优雅回退 lexical_fallback）。
    // 非 ADMIN 对 confidential 分块跳过向量化，严禁将机密原文发往外部 embeddingProvider。
    const vectorScores = await this.resolveVectorScores(
      visibleRows,
      queryEmbedding,
      isAdmin,
    );
    const hasAnyVectorScore = vectorScores.some((score) => score !== null);
    const mode: ChunkInspectorMode = hasAnyVectorScore
      ? "hybrid"
      : "lexical_fallback";

    // 若原本按 hybrid 宽召回但向量阶段整体降级，则剔除零词法命中的非候选行，保持候选口径一致。
    const effectiveIndices: number[] = [];
    for (let i = 0; i < visibleRows.length; i += 1) {
      if (mode === "hybrid") {
        if (
          lexicalScores[i].matchedTerms.length > 0 ||
          (vectorScores[i] !== null && (vectorScores[i] as number) > 0)
        ) {
          effectiveIndices.push(i);
        }
      } else if (lexicalScores[i].matchedTerms.length > 0) {
        effectiveIndices.push(i);
      }
    }

    const candidateCount =
      mode === "hybrid" ? visibleRows.length : effectiveIndices.length;

    const now = new Date();
    const totalWeight = vectorWeight + lexicalWeight;
    let maskedCount = 0;
    let unreviewedDecayedCount = 0;

    const scoredChunks: InspectedChunkDto[] = [];
    for (const idx of effectiveIndices) {
      const row = visibleRows[idx];
      const text = String(row.text ?? "");
      const title = String(row.title ?? "");
      const { lexicalScore, matchedTerms } = lexicalScores[idx];
      const vectorScore =
        mode === "hybrid" && vectorScores[idx] !== null
          ? round4(vectorScores[idx] as number)
          : null;

      const freshnessMultiplier = includeUnreviewedPenalty
        ? reviewDecayFactor(row.reviewedAt, row.updatedAt, now)
        : 1;
      if (freshnessMultiplier < 1) {
        unreviewedDecayedCount += 1;
      }

      const sensitivity = normalizeKbDocSensitivity(row.sensitivity);
      const isMasked = sensitivity === "confidential" && !isAdmin;
      if (isMasked) {
        maskedCount += 1;
      }
      const sensitivityMultiplier = isMasked
        ? CONFIDENTIAL_MASKED_SENSITIVITY_MULTIPLIER
        : 1;

      let baseScore = 0;
      if (totalWeight > 0) {
        if (mode === "hybrid") {
          baseScore =
            (vectorWeight * (vectorScore ?? 0) + lexicalWeight * lexicalScore) /
            totalWeight;
        } else {
          baseScore = lexicalScore;
        }
      }

      const finalScore = round4(
        clamp01(baseScore * freshnessMultiplier * sensitivityMultiplier),
      );
      if (finalScore < minScore) {
        continue;
      }

      const snippet = isMasked
        ? CONFIDENTIAL_MASKED_SNIPPET
        : makeSnippet(
            text,
            matchedTerms.length > 0 ? matchedTerms : normalizedTerms,
          );

      scoredChunks.push({
        chunkId: String(row.chunkId),
        docId: String(row.docId),
        docTitle: title,
        chunkIndex: Number(row.ordinal),
        sensitivity,
        isMasked,
        snippet,
        matchedTerms: isMasked ? [] : matchedTerms,
        scores: {
          finalScore,
          vectorScore: isMasked ? null : vectorScore,
          lexicalScore,
          freshnessMultiplier,
          sensitivityMultiplier,
        },
        charCount: isMasked ? 0 : text.length,
        reviewedAt: toIsoOrNull(row.reviewedAt),
      });
    }

    scoredChunks.sort(
      (a, b) =>
        b.scores.finalScore - a.scores.finalScore ||
        b.scores.lexicalScore - a.scores.lexicalScore ||
        a.chunkIndex - b.chunkIndex ||
        a.chunkId.localeCompare(b.chunkId),
    );

    const chunks = scoredChunks.slice(0, topK);
    const elapsedMs = this.elapsedMs(startedAt);

    await this.writeAudit(user, {
      queryLength: queryText.length,
      termCount: normalizedTerms.length,
      projectId,
      kbDocIdsCount: kbDocIds ? kbDocIds.length : null,
      topK,
      minScore,
      mode,
      candidateCount,
      returnedCount: chunks.length,
      maskedCount,
      unreviewedDecayedCount,
    });

    return {
      query: queryText,
      normalizedTerms,
      elapsedMs,
      mode,
      candidateCount,
      returnedCount: chunks.length,
      chunks,
    };
  }

  private async fetchCandidateRows(args: {
    userId: number;
    isAdmin: boolean;
    memberProjectIds: string[];
    terms: string[];
    projectId: string | null;
    kbDocIds: string[] | null;
    preferHybridCandidates: boolean;
  }): Promise<InspectorCandidateRow[]> {
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const visibilitySql = args.isAdmin
      ? "TRUE"
      : this.buildVisibilitySql(args.userId, args.memberProjectIds, bind);

    const termClauses = args.terms.slice(0, MAX_QUERY_TERMS).map((term) => {
      const param = bind(`%${escapeLikePattern(term)}%`);
      return `(c."text" ILIKE ${param} ESCAPE '\\' OR d."title" ILIKE ${param} ESCAPE '\\')`;
    });
    const lexicalPredicate = `(${termClauses.join(" OR ")})`;

    const whereParts: string[] = [`d."archivedAt" IS NULL`, visibilitySql];
    if (!args.preferHybridCandidates) {
      whereParts.push(lexicalPredicate);
    }
    if (args.projectId) {
      whereParts.push(`d."projectId" = ${bind(args.projectId)}`);
    }
    if (args.kbDocIds && args.kbDocIds.length > 0) {
      whereParts.push(
        `c."docId" = ANY(CAST(${bind(args.kbDocIds)} AS uuid[]))`,
      );
    }

    const orderBy = args.preferHybridCandidates
      ? `CASE WHEN ${lexicalPredicate} THEN 0 ELSE 1 END ASC, d."updatedAt" DESC NULLS LAST, c."docId" ASC, c."ordinal" ASC`
      : `c."docId" ASC, c."ordinal" ASC`;

    const sql =
      `SELECT c."id" AS "chunkId", c."docId" AS "docId", ` +
      `c."ordinal" AS "ordinal", c."text" AS "text", ` +
      `c."startOffset" AS "startOffset", c."endOffset" AS "endOffset", ` +
      `d."title" AS "title", d."visibility" AS "visibility", ` +
      `d."ownerUserId" AS "ownerUserId", d."aclUserIds" AS "aclUserIds", ` +
      `d."projectId" AS "projectId", d."archivedAt" AS "archivedAt", ` +
      `d."sensitivity" AS "sensitivity", d."reviewedAt" AS "reviewedAt", ` +
      `d."updatedAt" AS "updatedAt" ` +
      `FROM "kb_doc_chunks" c ` +
      `INNER JOIN "kb_docs" d ON d."id" = c."docId" ` +
      `WHERE ${whereParts.join(" AND ")} ` +
      `ORDER BY ${orderBy} ` +
      `LIMIT ${CANDIDATE_ROW_CAP}`;

    const rows = (await this.dataSource.query(
      sql,
      params,
    )) as InspectorCandidateRow[];
    return Array.isArray(rows) ? rows : [];
  }

  private buildVisibilitySql(
    userId: number,
    memberProjectIds: string[],
    bind: (value: unknown) => string,
  ): string {
    const clauses = [
      `d."visibility" = 'authenticated'`,
      `d."ownerUserId" = ${bind(userId)}`,
      `d."aclUserIds" @> CAST(${bind(JSON.stringify([userId]))} AS jsonb)`,
    ];
    if (memberProjectIds.length > 0) {
      clauses.push(
        `(d."visibility" = 'project' AND d."projectId" = ANY(CAST(${bind(
          memberProjectIds,
        )} AS uuid[])))`,
      );
    }
    return `(${clauses.join(" OR ")})`;
  }

  /**
   * 纵深防御：在 SQL 过滤之后再核验一次行级可见性与范围条件，
   * 保证非 ADMIN 绝对无法看到未授权项目/私有文档或已归档文档。
   */
  private isCandidateVisible(
    row: InspectorCandidateRow,
    userId: number,
    isAdmin: boolean,
    memberProjectSet: ReadonlySet<string>,
    requestedProjectId: string | null,
    requestedDocIdSet: ReadonlySet<string> | null,
  ): boolean {
    if (row.archivedAt) return false;
    if (requestedDocIdSet && !requestedDocIdSet.has(String(row.docId))) {
      return false;
    }
    if (
      requestedProjectId &&
      row.projectId !== undefined &&
      row.projectId !== requestedProjectId
    ) {
      return false;
    }
    if (isAdmin) return true;
    if (row.visibility === undefined) return true;

    if (row.visibility === "authenticated") return true;
    if (Number(row.ownerUserId) === userId) return true;
    if (parseAclUserIds(row.aclUserIds).includes(userId)) return true;
    if (
      row.visibility === "project" &&
      typeof row.projectId === "string" &&
      memberProjectSet.has(row.projectId)
    ) {
      return true;
    }
    return false;
  }

  private async tryEmbedQuery(queryText: string): Promise<number[] | null> {
    if (!this.embeddingProvider) return null;
    try {
      const raw = await this.embeddingProvider.embedQuery(queryText);
      return parseEmbeddingVector(raw);
    } catch (err: unknown) {
      this.logger.warn(
        `kb-retrieval inspect query embedding failed (fallback to lexical): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async resolveVectorScores(
    rows: readonly InspectorCandidateRow[],
    queryEmbedding: readonly number[] | null,
    isAdmin: boolean,
  ): Promise<Array<number | null>> {
    const scores = new Array<number | null>(rows.length).fill(null);
    if (!queryEmbedding || rows.length === 0) return scores;

    const missingIndices: number[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const sensitivity = normalizeKbDocSensitivity(rows[i].sensitivity);
      if (sensitivity === "confidential" && !isAdmin) {
        // Masked confidential chunks must never be sent to embeddingProvider or scored via vector oracle
        scores[i] = null;
        continue;
      }
      const precomputed = parseEmbeddingVector(rows[i].embedding);
      if (precomputed) {
        scores[i] = cosineSimilarity(queryEmbedding, precomputed);
      } else if (missingIndices.length < MAX_VECTOR_EMBED_CANDIDATES) {
        missingIndices.push(i);
      }
    }

    if (
      missingIndices.length > 0 &&
      this.embeddingProvider &&
      typeof this.embeddingProvider.embedTexts === "function"
    ) {
      try {
        const texts = missingIndices.map((idx) => {
          const title = String(rows[idx].title ?? "").trim();
          const body = String(rows[idx].text ?? "");
          return title ? `${title}\n${body}` : body;
        });
        const vectors = await this.embeddingProvider.embedTexts(texts);
        if (Array.isArray(vectors)) {
          for (let i = 0; i < missingIndices.length; i += 1) {
            const vec = parseEmbeddingVector(vectors[i]);
            if (vec) {
              scores[missingIndices[i]] = cosineSimilarity(queryEmbedding, vec);
            }
          }
        }
      } catch (err: unknown) {
        this.logger.warn(
          `kb-retrieval inspect chunk embedding failed (fallback to lexical): ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return scores;
  }

  private async getProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as Array<{ projectId?: unknown }>;
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => (typeof r?.projectId === "string" ? r.projectId : ""))
      .filter((id) => id.length > 0);
  }

  private normalizeProjectId(projectId?: string): string | null {
    if (projectId === undefined || projectId === null || projectId === "") {
      return null;
    }
    if (!UUID_SHAPE.test(projectId)) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: INSPECT_MAX_QUERY_CHARS,
      });
    }
    return projectId;
  }

  private normalizeDocIds(kbDocIds?: string[]): string[] | null {
    if (kbDocIds === undefined || kbDocIds === null) return null;
    if (!Array.isArray(kbDocIds) || kbDocIds.length > INSPECT_MAX_DOC_IDS) {
      throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
        maxLength: INSPECT_MAX_QUERY_CHARS,
      });
    }
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of kbDocIds) {
      if (typeof id !== "string" || !UUID_SHAPE.test(id)) {
        throw this.appError("KB_RETRIEVAL_INVALID_QUERY", {
          maxLength: INSPECT_MAX_QUERY_CHARS,
        });
      }
      if (!seen.has(id)) {
        seen.add(id);
        unique.push(id);
      }
    }
    return unique;
  }

  private clampInt(
    raw: number | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (raw === undefined || raw === null) return fallback;
    if (!Number.isFinite(raw)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(raw)));
  }

  private clampNumber(
    raw: number | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (raw === undefined || raw === null) return fallback;
    if (!Number.isFinite(raw)) return fallback;
    return Math.min(max, Math.max(min, raw));
  }

  private elapsedMs(startedAt: number): number {
    return Math.max(0, Math.round(performance.now() - startedAt));
  }

  private appError(
    code: KbRetrievalCode,
    params: Record<string, unknown>,
  ): AppError {
    return new AppError(code as ErrorCode, params);
  }

  /** 审计旁路（fail-open；仅记录计数与元数据，绝不记录查询正文或分块文本）。 */
  private async writeAudit(
    user: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action: "kb_retrieval.inspect",
        resource: "kb-retrieval",
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `kb-retrieval inspect audit write failed (fail-open): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
