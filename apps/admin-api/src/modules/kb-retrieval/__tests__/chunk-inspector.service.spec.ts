import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { ChunkInspectorController } from "../chunk-inspector.controller";
import {
  CONFIDENTIAL_MASKED_SENSITIVITY_MULTIPLIER,
  CONFIDENTIAL_MASKED_SNIPPET,
  ChunkInspectorService,
  type KbInspectorEmbeddingProvider,
  computeLexicalScores,
  cosineSimilarity,
  parseEmbeddingVector,
  tokenizeInspectorTerms,
} from "../chunk-inspector.service";
import { InspectKbRetrievalDto } from "../dto/chunk-inspector.dto";
import { KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR } from "../kb-retrieval.util";

const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_1 = "11111111-1111-4111-8111-111111111111";
const DOC_2 = "22222222-2222-4222-8222-222222222222";
const DOC_3 = "33333333-3333-4333-8333-333333333333";
const DOC_4 = "44444444-4444-4444-8444-444444444444";
const CHUNK_1 = "10000000-0000-4000-8000-000000000001";
const CHUNK_2 = "10000000-0000-4000-8000-000000000002";
const CHUNK_3 = "10000000-0000-4000-8000-000000000003";
const CHUNK_4 = "10000000-0000-4000-8000-000000000004";

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function makeAdmin(overrides: Partial<AuthUser> = {}): AuthUser {
  return makeUser({
    id: 1,
    username: "admin",
    email: "admin@example.com",
    role: UserRole.ADMIN,
    ...overrides,
  });
}

function makeRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    chunkId: CHUNK_1,
    docId: DOC_1,
    ordinal: 1,
    text: "报销流程说明：出差费用需在 Kubernetes 平台提交报销单并附发票。",
    startOffset: 0,
    endOffset: 36,
    title: "财务报销指南",
    visibility: "authenticated",
    ownerUserId: 99,
    aclUserIds: [],
    projectId: null,
    archivedAt: null,
    sensitivity: null,
    reviewedAt: null,
    updatedAt: daysAgo(2),
    ...overrides,
  };
}

function makeHarness(options: {
  rows?: Array<Record<string, unknown>>;
  memberProjectIds?: string[];
  embeddingProvider?: KbInspectorEmbeddingProvider | null;
  auditImpl?: () => Promise<void>;
}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const memberProjectIds = options.memberProjectIds ?? [];
  const rows = options.rows ?? [];

  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params: params ?? [] });
    if (sql.includes('FROM "project_members"')) {
      return memberProjectIds.map((projectId) => ({ projectId }));
    }
    return rows;
  });

  const auditLog = jest.fn(
    options.auditImpl ?? (async (_payload: unknown) => undefined),
  );
  const audit = { log: auditLog } as unknown as AuditService;

  const service = new ChunkInspectorService(
    { query } as unknown as DataSource,
    audit,
    options.embeddingProvider ?? null,
  );

  return { service, queries, auditLog };
}

describe("ChunkInspectorService — 纯函数分词、向量与词法评分", () => {
  it("CJK + Latin 混合分词支持 2-gram、单字与分隔符拆分并去重", () => {
    const terms = tokenizeInspectorTerms(
      "部署Kubernetes集群 RAG/BM25 报销流程 税",
    );
    expect(terms).toEqual([
      "部署",
      "kubernetes",
      "集群",
      "rag",
      "bm25",
      "报销",
      "销流",
      "流程",
      "税",
    ]);
    expect(tokenizeInspectorTerms("   !!!---   ")).toEqual([]);
  });

  it("parseEmbeddingVector 与 cosineSimilarity 正确处理数值数组、pgvector 文本和异常维度", () => {
    expect(parseEmbeddingVector([1, 0, 0])).toEqual([1, 0, 0]);
    expect(parseEmbeddingVector("[0.5, 0.5, 0]")).toEqual([0.5, 0.5, 0]);
    expect(parseEmbeddingVector([])).toBeNull();
    expect(parseEmbeddingVector([1, Number.NaN])).toBeNull();
    expect(parseEmbeddingVector("not-a-vector")).toBeNull();

    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 5);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBeNull();
    expect(cosineSimilarity([0, 0], [1, 0])).toBeNull();
  });

  it("computeLexicalScores 让高词频/高覆盖候选高于低覆盖候选且严格落在 [0, 1]", () => {
    const terms = tokenizeInspectorTerms("报销 审批 policy");
    const evals = computeLexicalScores(
      [
        {
          title: "报销 policy 手册",
          text: "报销流程必须经过主管审批，所有报销单据遵循 policy 规定。",
        },
        {
          title: "普通公告",
          text: "本周五下午进行系统维护，如有报销问题请联系财务。",
        },
        {
          title: "食堂菜单",
          text: "周一提供宫保鸡丁与番茄炒蛋。",
        },
      ],
      terms,
    );

    expect(evals[0].matchedTerms).toEqual(["报销", "审批", "policy"]);
    expect(evals[1].matchedTerms).toEqual(["报销"]);
    expect(evals[2].matchedTerms).toEqual([]);
    expect(evals[0].lexicalScore).toBeGreaterThan(evals[1].lexicalScore);
    expect(evals[1].lexicalScore).toBeGreaterThan(0);
    expect(evals[2].lexicalScore).toBe(0);
    expect(evals[0].lexicalScore).toBeLessThanOrEqual(1);
  });
});

describe("ChunkInspectorService — RBAC 与文档可见性隔离", () => {
  it("非 ADMIN 无法检视未授权项目文档、私有文档或已归档文档（SQL 谓词 + 行级纵深防御）", async () => {
    const { service, queries } = makeHarness({
      memberProjectIds: [PROJECT_A],
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          title: "项目 A 报销规范",
          text: "项目 A 报销审批说明。",
          visibility: "project",
          projectId: PROJECT_A,
          ownerUserId: 99,
        }),
        makeRow({
          chunkId: CHUNK_2,
          docId: DOC_2,
          title: "项目 B 报销规范（未授权）",
          text: "项目 B 报销机密流程。",
          visibility: "project",
          projectId: PROJECT_B,
          ownerUserId: 99,
        }),
        makeRow({
          chunkId: CHUNK_3,
          docId: DOC_3,
          title: "他人私有报销草稿",
          text: "他人私有报销记录。",
          visibility: "private",
          ownerUserId: 99,
          aclUserIds: [88],
        }),
        makeRow({
          chunkId: CHUNK_4,
          docId: DOC_4,
          title: "已共享私有报销文档",
          text: "通过 ACL 分享给 alice 的报销指南。",
          visibility: "private",
          ownerUserId: 99,
          aclUserIds: [7],
        }),
      ],
    });

    const result = await service.inspect(makeUser({ id: 7 }), {
      query: "报销",
    });

    const chunkQuery = queries.find((q) => q.sql.includes("kb_doc_chunks"));
    expect(chunkQuery).toBeDefined();
    expect(chunkQuery!.sql).toContain("d.\"visibility\" = 'authenticated'");
    expect(chunkQuery!.sql).toContain('d."ownerUserId" =');
    expect(chunkQuery!.sql).toContain('d."aclUserIds" @>');
    expect(chunkQuery!.sql).toContain("d.\"visibility\" = 'project'");
    expect(chunkQuery!.params).toContainEqual([PROJECT_A]);

    const returnedDocIds = result.chunks.map((c) => c.docId).sort();
    expect(returnedDocIds).toEqual([DOC_1, DOC_4].sort());
    expect(returnedDocIds).not.toContain(DOC_2);
    expect(returnedDocIds).not.toContain(DOC_3);
  });

  it("非 ADMIN 显式传未授权 projectId 时返回空结果，不会越权泄露目标项目文档", async () => {
    const { service, queries } = makeHarness({
      memberProjectIds: [PROJECT_A],
      rows: [
        makeRow({
          chunkId: CHUNK_2,
          docId: DOC_2,
          title: "项目 B 内部文档",
          text: "项目 B 报销规则。",
          visibility: "project",
          projectId: PROJECT_B,
          ownerUserId: 99,
        }),
      ],
    });

    const result = await service.inspect(makeUser({ id: 7 }), {
      query: "报销",
      projectId: PROJECT_B,
    });

    const chunkQuery = queries.find((q) => q.sql.includes("kb_doc_chunks"));
    expect(chunkQuery!.sql).toContain('d."projectId" =');
    expect(chunkQuery!.params).toContain(PROJECT_B);
    expect(result.candidateCount).toBe(0);
    expect(result.returnedCount).toBe(0);
    expect(result.chunks).toEqual([]);
  });

  it("ADMIN 绕过可见性过滤，可检视所有未归档项目的文档（不查 project_members）", async () => {
    const { service, queries } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_2,
          docId: DOC_2,
          title: "项目 B 报销规范",
          text: "项目 B 报销流程。",
          visibility: "project",
          projectId: PROJECT_B,
          ownerUserId: 99,
        }),
      ],
    });

    const result = await service.inspect(makeAdmin(), {
      query: "报销",
      projectId: PROJECT_B,
    });

    expect(queries.some((q) => q.sql.includes('FROM "project_members"'))).toBe(
      false,
    );
    const chunkQuery = queries.find((q) => q.sql.includes("kb_doc_chunks"));
    expect(chunkQuery!.sql).toContain("AND TRUE");
    expect(result.returnedCount).toBe(1);
    expect(result.chunks[0].docId).toBe(DOC_2);
  });
});

describe("ChunkInspectorService — 机密敏感级脱敏遮罩", () => {
  const SECRET_TOKEN = "SECRET-PAYROLL-KEY-99887766";

  it("非 ADMIN 检视 sensitivity=confidential 文档时必须 isMasked=true 且完全隐藏原文", async () => {
    const { service } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          title: "薪酬机密手册",
          text: `报销与薪酬密匙：${SECRET_TOKEN}，禁止对外泄露。`,
          visibility: "authenticated",
          sensitivity: "confidential",
          updatedAt: daysAgo(1),
        }),
        makeRow({
          chunkId: CHUNK_2,
          docId: DOC_2,
          title: "普通报销规范",
          text: "报销流程需要提交电子发票。",
          visibility: "authenticated",
          sensitivity: null,
          updatedAt: daysAgo(1),
        }),
      ],
    });

    const result = await service.inspect(makeUser(), { query: "报销" });
    const conf = result.chunks.find((c) => c.docId === DOC_1)!;
    const norm = result.chunks.find((c) => c.docId === DOC_2)!;

    expect(conf.sensitivity).toBe("confidential");
    expect(conf.isMasked).toBe(true);
    expect(conf.snippet).toBe(CONFIDENTIAL_MASKED_SNIPPET);
    expect(conf.snippet).not.toContain(SECRET_TOKEN);
    expect(conf.matchedTerms).toEqual([]);
    expect(conf.charCount).toBe(0);
    expect(conf.scores.vectorScore).toBeNull();
    expect(conf.scores.sensitivityMultiplier).toBe(
      CONFIDENTIAL_MASKED_SENSITIVITY_MULTIPLIER,
    );

    expect(norm.sensitivity).toBe("internal");
    expect(norm.isMasked).toBe(false);
    expect(norm.snippet).toContain("电子发票");
    expect(norm.matchedTerms).toContain("报销");
    expect(norm.charCount).toBe("报销流程需要提交电子发票。".length);
    expect(norm.scores.sensitivityMultiplier).toBe(1);
  });

  it("非 ADMIN 检视机密分块时绝不将 confidential 标题或正文发往 embeddingProvider.embedTexts", async () => {
    const embedTexts = jest.fn(async (texts: string[]) =>
      texts.map(() => [0.9, 0.1]),
    );
    const embeddingProvider: KbInspectorEmbeddingProvider = {
      embedQuery: jest.fn(async () => [1, 0]),
      embedTexts,
    };

    const { service } = makeHarness({
      embeddingProvider,
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          title: "高管薪酬机密表",
          text: `报销与薪酬密匙：${SECRET_TOKEN}，绝密内容。`,
          visibility: "authenticated",
          sensitivity: "confidential",
          updatedAt: daysAgo(1),
        }),
        makeRow({
          chunkId: CHUNK_2,
          docId: DOC_2,
          title: "公开报销指引",
          text: "报销流程请走标准财务审批。",
          visibility: "authenticated",
          sensitivity: "internal",
          updatedAt: daysAgo(1),
        }),
      ],
    });

    const userRes = await service.inspect(makeUser(), { query: "报销" });
    expect(embedTexts).toHaveBeenCalledTimes(1);
    const embeddedPayload = embedTexts.mock.calls[0][0];
    expect(embeddedPayload).toHaveLength(1);
    expect(embeddedPayload[0]).toContain("公开报销指引");
    expect(JSON.stringify(embeddedPayload)).not.toContain(SECRET_TOKEN);
    expect(JSON.stringify(embeddedPayload)).not.toContain("高管薪酬机密表");

    const confChunk = userRes.chunks.find((c) => c.docId === DOC_1)!;
    expect(confChunk.isMasked).toBe(true);
    expect(confChunk.matchedTerms).toEqual([]);
    expect(confChunk.charCount).toBe(0);
    expect(confChunk.scores.vectorScore).toBeNull();

    // ADMIN 检视同一批候选时允许向量化且不遮罩
    embedTexts.mockClear();
    const adminRes = await service.inspect(makeAdmin(), { query: "报销" });
    expect(embedTexts).toHaveBeenCalledTimes(1);
    expect(embedTexts.mock.calls[0][0]).toHaveLength(2);
    const adminConf = adminRes.chunks.find((c) => c.docId === DOC_1)!;
    expect(adminConf.isMasked).toBe(false);
    expect(adminConf.matchedTerms).toContain("报销");
    expect(adminConf.charCount).toBeGreaterThan(0);
  });

  it("ADMIN 检视 sensitivity=confidential 文档时不遮罩（isMasked=false，sensitivityMultiplier=1）", async () => {
    const { service } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          title: "薪酬机密手册",
          text: `报销与薪酬密匙：${SECRET_TOKEN}。`,
          sensitivity: "confidential",
          updatedAt: daysAgo(1),
        }),
      ],
    });

    const result = await service.inspect(makeAdmin(), { query: "报销" });
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].isMasked).toBe(false);
    expect(result.chunks[0].snippet).toContain(SECRET_TOKEN);
    expect(result.chunks[0].scores.sensitivityMultiplier).toBe(1);
  });
});

describe("ChunkInspectorService — Hybrid 与 Lexical Fallback 模式", () => {
  it("未配置向量提供者时返回 lexical_fallback 且 vectorScore=null", async () => {
    const { service } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          text: "Kubernetes 集群部署报销系统步骤。",
          title: "部署手册",
        }),
      ],
      embeddingProvider: null,
    });

    const result = await service.inspect(makeAdmin(), {
      query: "Kubernetes 报销",
    });
    expect(result.mode).toBe("lexical_fallback");
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].scores.vectorScore).toBeNull();
    expect(result.chunks[0].scores.lexicalScore).toBeGreaterThan(0);
    expect(result.chunks[0].scores.finalScore).toBe(
      result.chunks[0].scores.lexicalScore,
    );
  });

  it("配置向量提供者时进入 hybrid 模式，并按 vectorWeight / lexicalWeight 融合排序", async () => {
    const rows = [
      makeRow({
        chunkId: CHUNK_1,
        docId: DOC_1,
        ordinal: 1,
        title: "纯关键词命中",
        text: "报销 报销 报销 报销政策说明。",
      }),
      makeRow({
        chunkId: CHUNK_2,
        docId: DOC_2,
        ordinal: 2,
        title: "语义高度相关",
        text: "差旅费与餐饮补贴提交单据与审批流程。",
      }),
    ];

    const embeddingProvider: KbInspectorEmbeddingProvider = {
      embedQuery: jest.fn(async () => [1, 0]),
      embedTexts: jest.fn(async (texts: string[]) =>
        texts.map((t) =>
          t.includes("语义高度相关") ? [0.99, 0.14] : [0.1, 0.99],
        ),
      ),
    };

    const { service } = makeHarness({ rows, embeddingProvider });

    // 高向量权重：语义高度相关分块排第一（即使词法命中为 0）
    const vectorHeavy = await service.inspect(makeAdmin(), {
      query: "报销",
      vectorWeight: 0.9,
      lexicalWeight: 0.1,
    });
    expect(vectorHeavy.mode).toBe("hybrid");
    expect(vectorHeavy.chunks).toHaveLength(2);
    expect(vectorHeavy.chunks[0].chunkId).toBe(CHUNK_2);
    expect(vectorHeavy.chunks[0].scores.vectorScore).toBeGreaterThan(0.95);
    expect(vectorHeavy.chunks[0].scores.lexicalScore).toBe(0);
    expect(vectorHeavy.chunks[1].chunkId).toBe(CHUNK_1);

    // 高词法权重：词法高分分块反超排第一
    const lexicalHeavy = await service.inspect(makeAdmin(), {
      query: "报销",
      vectorWeight: 0.1,
      lexicalWeight: 0.9,
    });
    expect(lexicalHeavy.mode).toBe("hybrid");
    expect(lexicalHeavy.chunks[0].chunkId).toBe(CHUNK_1);
    expect(lexicalHeavy.chunks[1].chunkId).toBe(CHUNK_2);
  });

  it("向量提供者抛异常时优雅降级为 lexical_fallback，不中断检视请求", async () => {
    const embeddingProvider: KbInspectorEmbeddingProvider = {
      embedQuery: jest.fn(async () => {
        throw new Error("embedding upstream timeout");
      }),
    };

    const { service } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          text: "报销审批说明。",
          title: "报销",
        }),
      ],
      embeddingProvider,
    });

    const result = await service.inspect(makeAdmin(), { query: "报销" });
    expect(result.mode).toBe("lexical_fallback");
    expect(result.returnedCount).toBe(1);
    expect(result.chunks[0].scores.vectorScore).toBeNull();
  });

  it("候选行自带预计算 embedding 时直接计算余弦相似度并进入 hybrid 模式", async () => {
    const embeddingProvider: KbInspectorEmbeddingProvider = {
      embedQuery: jest.fn(async () => [1, 0, 0]),
    };

    const { service } = makeHarness({
      rows: [
        makeRow({
          chunkId: CHUNK_1,
          docId: DOC_1,
          title: "预计算向量候选",
          text: "报销审批单据说明。",
          embedding: "[0.8, 0.6, 0]",
        }),
      ],
      embeddingProvider,
    });

    const result = await service.inspect(makeAdmin(), { query: "报销" });
    expect(result.mode).toBe("hybrid");
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].scores.vectorScore).toBeCloseTo(0.8, 4);
  });
});

describe("ChunkInspectorService — 30 天未复审新鲜度降权与过滤", () => {
  it("includeUnreviewedPenalty=true 时未复审超 30 天乘 0.5，已复审或新写入保持 1.0；关闭后恢复 1.0", async () => {
    const reviewedDate = daysAgo(5);
    const sharedText = "报销流程标准操作指引。";
    const rows = [
      makeRow({
        chunkId: CHUNK_1,
        docId: DOC_1,
        ordinal: 1,
        title: "陈旧未复审文档",
        text: sharedText,
        reviewedAt: null,
        updatedAt: daysAgo(45),
      }),
      makeRow({
        chunkId: CHUNK_2,
        docId: DOC_2,
        ordinal: 1,
        title: "已复审旧文档",
        text: sharedText,
        reviewedAt: reviewedDate,
        updatedAt: daysAgo(90),
      }),
      makeRow({
        chunkId: CHUNK_3,
        docId: DOC_3,
        ordinal: 1,
        title: "新写入未复审文档",
        text: sharedText,
        reviewedAt: null,
        updatedAt: daysAgo(3),
      }),
    ];

    const { service } = makeHarness({ rows });

    const withPenalty = await service.inspect(makeAdmin(), {
      query: "报销流程",
      includeUnreviewedPenalty: true,
    });

    const stale = withPenalty.chunks.find((c) => c.docId === DOC_1)!;
    const reviewed = withPenalty.chunks.find((c) => c.docId === DOC_2)!;
    const fresh = withPenalty.chunks.find((c) => c.docId === DOC_3)!;

    expect(stale.scores.freshnessMultiplier).toBe(
      KB_RETRIEVAL_UNREVIEWED_SCORE_FACTOR,
    );
    expect(reviewed.scores.freshnessMultiplier).toBe(1);
    expect(reviewed.reviewedAt).toBe(reviewedDate.toISOString());
    expect(fresh.scores.freshnessMultiplier).toBe(1);
    expect(fresh.reviewedAt).toBeNull();
    expect(reviewed.scores.finalScore).toBeGreaterThan(stale.scores.finalScore);

    // 关闭未复审降权：陈旧未复审文档 freshnessMultiplier=1，分值回到同等水平
    const noPenalty = await service.inspect(makeAdmin(), {
      query: "报销流程",
      includeUnreviewedPenalty: false,
    });
    const staleNoPenalty = noPenalty.chunks.find((c) => c.docId === DOC_1)!;
    expect(staleNoPenalty.scores.freshnessMultiplier).toBe(1);
    expect(staleNoPenalty.scores.finalScore).toBeGreaterThan(
      stale.scores.finalScore,
    );
  });

  it("minScore、topK 与空 kbDocIds 精确生效，且审计只记计数不记正文（fail-open）", async () => {
    const rows = [
      makeRow({
        chunkId: CHUNK_1,
        docId: DOC_1,
        ordinal: 1,
        title: "报销审批 policy",
        text: "报销审批 policy 全文说明，报销必须遵守 policy。",
      }),
      makeRow({
        chunkId: CHUNK_2,
        docId: DOC_2,
        ordinal: 2,
        title: "报销摘要",
        text: "报销流程简版说明。",
      }),
      makeRow({
        chunkId: CHUNK_3,
        docId: DOC_3,
        ordinal: 3,
        title: "杂项",
        text: "这里只顺带提了一句报销，另外还有很多无关的长文本内容".repeat(12),
      }),
    ];

    const { service, auditLog } = makeHarness({ rows });

    const topOne = await service.inspect(makeAdmin(), {
      query: "报销 审批 policy",
      topK: 1,
    });
    expect(topOne.candidateCount).toBe(3);
    expect(topOne.returnedCount).toBe(1);
    expect(topOne.chunks[0].chunkId).toBe(CHUNK_1);

    const highThreshold = await service.inspect(makeAdmin(), {
      query: "报销 审批 policy",
      minScore: 0.99,
    });
    expect(highThreshold.candidateCount).toBe(3);
    expect(highThreshold.returnedCount).toBe(0);
    expect(highThreshold.chunks).toEqual([]);

    // 空 kbDocIds 直接短路
    const emptyDocs = await service.inspect(makeAdmin(), {
      query: "报销",
      kbDocIds: [],
    });
    expect(emptyDocs.candidateCount).toBe(0);
    expect(emptyDocs.returnedCount).toBe(0);
    expect(emptyDocs.chunks).toEqual([]);

    // 审计细节不泄露正文
    expect(auditLog).toHaveBeenCalled();
    const lastDetail = JSON.stringify(
      auditLog.mock.calls[auditLog.mock.calls.length - 1][0],
    );
    expect(lastDetail).not.toContain("报销审批 policy 全文说明");
  });

  it("空查询或纯标点查询抛出 KB_RETRIEVAL_INVALID_QUERY；审计异常 fail-open", async () => {
    const { service } = makeHarness({
      rows: [makeRow()],
      auditImpl: async () => {
        throw new Error("audit db down");
      },
    });

    await expect(
      service.inspect(makeAdmin(), { query: "   " }),
    ).rejects.toMatchObject({ errorCode: "KB_RETRIEVAL_INVALID_QUERY" });
    await expect(
      service.inspect(makeAdmin(), { query: "!!!???" }),
    ).rejects.toMatchObject({ errorCode: "KB_RETRIEVAL_INVALID_QUERY" });

    // 审计写失败不阻断检视返回
    const ok = await service.inspect(makeAdmin(), { query: "报销" });
    expect(ok.returnedCount).toBe(1);
  });
});

describe("ChunkInspectorController 与 InspectKbRetrievalDto 契约", () => {
  it("控制器声明 @Controller('kb-retrieval')、@Roles(ADMIN, USER)、无 @WriteGuard、POST inspect 并委托 service", async () => {
    expect(Reflect.getMetadata(PATH_METADATA, ChunkInspectorController)).toBe(
      "kb-retrieval",
    );
    expect(Reflect.getMetadata(ROLES_KEY, ChunkInspectorController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    const handler = ChunkInspectorController.prototype.inspect;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("inspect");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();

    const { service } = makeHarness({
      rows: [makeRow()],
    });
    const controller = new ChunkInspectorController(service);
    const res = await controller.inspect(makeAdmin(), { query: "报销" });
    expect(res.query).toBe("报销");
    expect(res.returnedCount).toBe(1);
  });

  it("InspectKbRetrievalDto 校验边界合法与非法载荷", async () => {
    const valid = plainToInstance(InspectKbRetrievalDto, {
      query: "Kubernetes 报销",
      projectId: PROJECT_A,
      kbDocIds: [DOC_1, DOC_2],
      topK: 10,
      minScore: 0.25,
      vectorWeight: 0.6,
      lexicalWeight: 0.4,
      includeUnreviewedPenalty: false,
    });
    expect(await validate(valid)).toEqual([]);

    const invalid = plainToInstance(InspectKbRetrievalDto, {
      query: "",
      projectId: "not-a-uuid",
      kbDocIds: ["bad-uuid"],
      topK: 99,
      minScore: 1.5,
      vectorWeight: -0.1,
      lexicalWeight: 2,
      includeUnreviewedPenalty: "yes",
    });
    const errors = await validate(invalid);
    const props = errors.map((e) => e.property).sort();
    expect(props).toEqual([
      "includeUnreviewedPenalty",
      "kbDocIds",
      "lexicalWeight",
      "minScore",
      "projectId",
      "query",
      "topK",
      "vectorWeight",
    ]);
  });
});
