import { BadRequestException, HttpStatus, RequestMethod } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { VerifyGroundingRequestDto } from "../dto/grounding-verifier.dto";
import { GroundingVerifierController } from "../grounding-verifier.controller";
import { GroundingVerifierService } from "../grounding-verifier.service";
import { CONFIDENTIAL_GROUNDING_MASKED_SNIPPET } from "../grounding-verifier.types";
import {
  computeClaimSourceOverlap,
  extractFactualEntities,
  splitReplyClaims,
  verifyReplyGrounding,
} from "../grounding-verifier.util";

const PROJECT_ALPHA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_BETA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_PUBLIC = "11111111-1111-4111-8111-111111111111";
const DOC_CONFIDENTIAL = "22222222-2222-4222-8222-222222222222";
const DOC_PRIVATE_OTHER = "33333333-3333-4333-8333-333333333333";
const DOC_PROJECT_MEMBER = "44444444-4444-4444-8444-444444444444";
const DOC_ACL_SHARED = "55555555-5555-4555-8555-555555555555";
const DOC_ARCHIVED = "66666666-6666-4666-8666-666666666666";
const DOC_V0_SHAPE = "00000000-0000-0000-0000-000000000001";

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 42,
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

function makeHarness(options: {
  rows?: Array<Record<string, unknown>>;
  memberProjectIds?: string[];
  auditImpl?: () => Promise<void>;
}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const rows = options.rows ?? [];
  const memberProjectIds = options.memberProjectIds ?? [];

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

  const service = new GroundingVerifierService(
    { query } as unknown as DataSource,
    audit,
  );

  return { service, queries, auditLog };
}

describe("grounding-verifier.util — splitReplyClaims & factual extraction", () => {
  it("splits bilingual ZH/EN markdown replies while ignoring code fences, headers, table chrome and boilerplate", () => {
    const reply = [
      "# 部署说明",
      "",
      "好的，以下是服务配置详情：",
      "",
      "```yaml",
      "port: 9999",
      "debug: true",
      "```",
      "",
      "- API 网关监听在 8080 端口，限流返回 HTTP 429。[1]",
      "- The database uses PostgreSQL v16.2 (e.g. on 127.0.0.1:5432) with 99.9% SLA [2].",
      "",
      "| 组件 | 端口 |",
      "| --- | --- |",
      "| Redis | 6379 [1, 2] |",
      "",
      "---",
      "希望对你有帮助！",
      "Hope this helps!",
    ].join("\n");

    const claims = splitReplyClaims(reply);
    expect(claims).toHaveLength(3);

    expect(claims[0].citationIndices).toEqual([1]);
    expect(claims[0].plainText).toContain("8080");
    expect(claims[0].plainText).not.toContain("9999");

    expect(claims[1].citationIndices).toEqual([2]);
    expect(claims[1].plainText).toContain("v16.2");
    expect(claims[1].plainText).toContain("99.9%");

    expect(claims[2].citationIndices).toEqual([1, 2]);
    expect(claims[2].plainText).toContain("Redis");
    expect(claims[2].plainText).toContain("6379");
  });

  it("extracts ports, error codes, percentages, versions and standalone numbers accurately", () => {
    const entities = extractFactualEntities(
      "Gateway listens on port 8080, returns HTTP 429 or KB_RETRIEVAL_NOT_FOUND, SLA is 99.90%, runs v2.4.1 with 100ms timeout.",
    );

    expect(entities).toEqual(
      expect.arrayContaining([
        { kind: "port", value: "8080" },
        { kind: "error_code", value: "429" },
        { kind: "error_code", value: "KB_RETRIEVAL_NOT_FOUND" },
        { kind: "percentage", value: "99.9%" },
        { kind: "version", value: "2.4.1" },
        { kind: "number", value: "100" },
      ]),
    );
  });

  it("handles leading-citation and trailing-citation multi-sentence lines cleanly", () => {
    const leadingStyle = "[1] 网关监听 8080 端口。 [2] 认证采用 JWT 令牌。";
    const c1 = splitReplyClaims(leadingStyle);
    expect(c1).toHaveLength(2);
    expect(c1[0].citationIndices).toEqual([1]);
    expect(c1[1].citationIndices).toEqual([2]);

    const trailingStyle = "网关监听 8080 端口。[1] 认证采用 JWT 令牌。[2]";
    const c2 = splitReplyClaims(trailingStyle);
    expect(c2).toHaveLength(2);
    expect(c2[0].citationIndices).toEqual([1]);
    expect(c2[1].citationIndices).toEqual([2]);
  });
});

describe("grounding-verifier.util — verifyReplyGrounding scoring & classification", () => {
  const sources = [
    {
      citationIndex: 1,
      origin: "inline" as const,
      docId: DOC_PUBLIC,
      chunkId: "chunk-1",
      title: "API 网关配置手册",
      content:
        "生产环境 API 网关监听在 8080 端口，触发限流时返回 HTTP 429 与错误码 RATE_LIMIT_EXCEEDED，服务 SLA 目标为 99.9%，当前运行版本 v2.4.1。",
      sensitivity: "internal" as const,
    },
    {
      citationIndex: 2,
      origin: "inline" as const,
      docId: DOC_PROJECT_MEMBER,
      chunkId: "chunk-2",
      title: "Database Operations Runbook",
      content:
        "The primary PostgreSQL 16.2 cluster accepts connections on port 5432 with automated daily backups retained for 30 days.",
      sensitivity: "public" as const,
    },
  ];

  it("scores grounded bilingual cited reply as grounded (100% faithfulness & coverage)", () => {
    const reply = [
      "生产环境 API 网关监听在 8080 端口，限流返回 HTTP 429 与 RATE_LIMIT_EXCEEDED，版本为 v2.4.1，SLA 为 99.9% [1]。",
      "The primary PostgreSQL 16.2 cluster listens on port 5432 with backups retained for 30 days [2].",
    ].join("\n");

    const report = verifyReplyGrounding(reply, sources);
    expect(report.verdict).toBe("grounded");
    expect(report.faithfulnessScore).toBe(100);
    expect(report.citationCoveragePct).toBe(100);
    expect(report.totalClaims).toBe(2);
    expect(report.supportedCount).toBe(2);
    expect(report.unsupportedCount).toBe(0);
    expect(report.brokenCitationCount).toBe(0);
    expect(report.claims[0].status).toBe("supported");
    expect(report.claims[0].overlapScore).toBeGreaterThanOrEqual(0.45);
    expect(report.claims[0].hasNumericMismatch).toBe(false);
    expect(report.claims[1].status).toBe("supported");
    expect(report.sources[0].citedByCount).toBe(1);
    expect(report.sources[1].citedByCount).toBe(1);
  });

  it("forces unsupported on port, percentage, version, or error code mismatch even with high lexical overlap", () => {
    const reply = [
      "生产环境 API 网关监听在 9090 端口 [1]。",
      "生产环境 API 网关服务 SLA 目标为 99.99% [1]。",
      "生产环境 API 网关当前运行版本为 v2.5.0 [1]。",
      "生产环境 API 网关触发限流时返回 HTTP 503 [1]。",
    ].join("\n");

    const report = verifyReplyGrounding(reply, sources);
    expect(report.verdict).toBe("hallucination_risk");
    expect(report.unsupportedCount).toBe(4);
    for (const claim of report.claims) {
      expect(claim.status).toBe("unsupported");
      expect(claim.hasNumericMismatch).toBe(true);
      expect(claim.numericChecks.some((c) => !c.matched)).toBe(true);
    }
  });

  it("classifies out-of-range [n] as broken_citation and recommends matching unreferenced source", () => {
    const reply =
      "The primary PostgreSQL 16.2 cluster accepts connections on port 5432 [9].";

    const report = verifyReplyGrounding(reply, sources);
    expect(report.brokenCitationCount).toBe(1);
    expect(report.verdict).toBe("hallucination_risk");
    expect(report.claims[0].status).toBe("broken_citation");
    expect(report.claims[0].brokenCitations).toEqual([9]);
    expect(report.claims[0].suggestedCitations.length).toBeGreaterThan(0);
    expect(report.claims[0].suggestedCitations[0].citationIndex).toBe(2);
  });

  it("detects misattributed citation and suggests the true supporting unreferenced source", () => {
    // Fact from source [2] mistakenly cites [1].
    const reply =
      "The primary PostgreSQL 16.2 cluster listens on port 5432 with backups retained for 30 days [1].";

    const report = verifyReplyGrounding(reply, sources);
    expect(report.claims[0].status).toBe("unsupported");
    expect(report.claims[0].suggestedCitations[0]?.citationIndex).toBe(2);
    expect(
      report.claims[0].suggestedCitations[0]?.overlapScore,
    ).toBeGreaterThanOrEqual(0.45);
  });

  it("classifies partially_supported claims in 0.22..0.45 overlap range", () => {
    const partialClaim = "生产环境 API 网关具备限流保护并支持自动弹性扩容";
    const overlap = computeClaimSourceOverlap(
      partialClaim,
      sources[0].content,
      sources[0].title,
    );
    expect(overlap.overlapScore).toBeGreaterThanOrEqual(0.22);
    expect(overlap.overlapScore).toBeLessThan(0.45);

    const report = verifyReplyGrounding(`${partialClaim} [1]。`, sources);
    expect(report.claims[0].status).toBe("partially_supported");
    expect(report.partiallySupportedCount).toBe(1);
    expect(report.verdict).toBe("needs_review");
  });

  it("flags uncited claims with suggested citations and catches secrets inside code fences", () => {
    const uncitedReply = [
      "The primary PostgreSQL 16.2 cluster listens on port 5432 with backups retained for 30 days.",
      "```bash",
      "export API_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD",
      "```",
    ].join("\n");

    const report = verifyReplyGrounding(uncitedReply, sources);
    expect(report.citationCoveragePct).toBe(0);
    expect(report.claims).toHaveLength(1);
    expect(report.claims[0].status).toBe("supported");
    expect(report.claims[0].suggestedCitations[0]?.citationIndex).toBe(2);
    expect(
      report.confidentialityAlerts.some(
        (a) => a.kind === "unredacted_secret" && a.claimIndex === null,
      ),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toContain(
      "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD",
    );
    expect(report.verdict).not.toBe("grounded");
  });

  it("flags verbatim confidential source quotes & unredacted secrets while masking snippets", () => {
    const confidentialSecret =
      "核心并购报价为四千八百万美元并附加三年期对赌补偿条款";
    const secretToken = "sk-proj-abc1234567890XYZ9876543210SECRETKEY";

    const confSources = [
      {
        citationIndex: 1,
        origin: "kb_doc" as const,
        docId: DOC_CONFIDENTIAL,
        chunkId: null,
        title: "Board M&A Memo",
        content: `机密备忘录：${confidentialSecret}，仅限董事会审阅。`,
        sensitivity: "confidential" as const,
      },
    ];

    const reply = [
      `备忘录披露${confidentialSecret} [1]。`,
      `调用内部网关请携带 Authorization: Bearer ${secretToken} 进行认证 [1]。`,
    ].join("\n");

    const report = verifyReplyGrounding(reply, confSources);

    // Confidential source snippet MUST be masked and NEVER leak raw content.
    expect(report.maskedSourceCount).toBe(1);
    expect(report.sources[0].isMasked).toBe(true);
    expect(report.sources[0].snippet).toBe(
      CONFIDENTIAL_GROUNDING_MASKED_SNIPPET,
    );
    expect(report.sources[0].snippet).not.toContain("四千八百万");

    // Confidentiality alerts must include both verbatim quote & unredacted secret.
    const verbatimAlert = report.confidentialityAlerts.find(
      (a) => a.kind === "confidential_verbatim_quote",
    );
    expect(verbatimAlert).toBeDefined();
    expect(verbatimAlert?.severity).toBe("high");
    expect(verbatimAlert?.sourceIndex).toBe(1);
    expect(verbatimAlert?.redactedPreview).toBeNull();
    expect(verbatimAlert?.message).not.toContain("四千八百万");

    const secretAlert = report.confidentialityAlerts.find(
      (a) => a.kind === "unredacted_secret",
    );
    expect(secretAlert).toBeDefined();
    expect(secretAlert?.severity).toBe("critical");

    // Raw secret MUST be scrubbed everywhere in the response.
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secretToken);

    // Security alert prevents grounded verdict.
    expect(report.verdict).not.toBe("grounded");
  });
});

describe("GroundingVerifierService — RBAC visibility, confidential masking & audit", () => {
  it("loads ONLY RBAC-visible kb_docs (authenticated / owner / acl / project_members), blocking private/other-project/archived docs", async () => {
    const user = makeUser({ id: 42 });
    const { service, queries, auditLog } = makeHarness({
      memberProjectIds: [PROJECT_ALPHA],
      rows: [
        // Visible: authenticated
        {
          id: DOC_PUBLIC,
          title: "全员值班规范",
          content: "值班告警响应 SLA 为 15 分钟，端口 8080 需持续巡检。",
          visibility: "authenticated",
          ownerUserId: 99,
          aclUserIds: [],
          projectId: null,
          sensitivity: "public",
          archivedAt: null,
        },
        // Visible: project member
        {
          id: DOC_PROJECT_MEMBER,
          title: "Alpha 项目部署文档",
          content: "Alpha 服务使用 Redis 7.2 缓存并监听 6379 端口。",
          visibility: "project",
          ownerUserId: 99,
          aclUserIds: [],
          projectId: PROJECT_ALPHA,
          sensitivity: "internal",
          archivedAt: null,
        },
        // Visible: private ACL-shared
        {
          id: DOC_ACL_SHARED,
          title: "ACL 共享配置",
          content: "网关重试上限为 3 次，超时 500ms。",
          visibility: "private",
          ownerUserId: 99,
          aclUserIds: [42, 77],
          projectId: null,
          sensitivity: "internal",
          archivedAt: null,
        },
        // NOT visible (defense-in-depth): other user's private doc
        {
          id: DOC_PRIVATE_OTHER,
          title: "他人私有文档",
          content: "绝密私有内容 XYZ999。",
          visibility: "private",
          ownerUserId: 999,
          aclUserIds: [100],
          projectId: null,
          sensitivity: "internal",
          archivedAt: null,
        },
        // NOT visible (defense-in-depth): non-member project doc
        {
          id: DOC_CONFIDENTIAL,
          title: "Beta 机密文档",
          content: "Beta 项目机密预算数据。",
          visibility: "project",
          ownerUserId: 999,
          aclUserIds: [],
          projectId: PROJECT_BETA,
          sensitivity: "confidential",
          archivedAt: null,
        },
        // NOT visible (defense-in-depth): archived doc
        {
          id: DOC_ARCHIVED,
          title: "已归档文档",
          content: "已废弃规则。",
          visibility: "authenticated",
          ownerUserId: 42,
          aclUserIds: [],
          projectId: null,
          sensitivity: "public",
          archivedAt: new Date("2025-01-01T00:00:00Z"),
        },
      ],
    });

    const result = await service.verify(user, {
      replyText:
        "值班告警响应 SLA 为 15 分钟 [1]。Alpha 服务使用 Redis 7.2 并监听 6379 端口 [2]。网关重试上限为 3 次且超时 500ms [3]。",
      kbDocIds: [
        DOC_PUBLIC,
        DOC_PROJECT_MEMBER,
        DOC_ACL_SHARED,
        DOC_PRIVATE_OTHER,
        DOC_CONFIDENTIAL,
        DOC_ARCHIVED,
      ],
    });

    // SQL query must filter archivedAt and visibility clauses.
    const docQuery = queries.find((q) => q.sql.includes('FROM "kb_docs"'));
    expect(docQuery).toBeDefined();
    expect(docQuery?.sql).toContain('d."archivedAt" IS NULL');
    expect(docQuery?.sql).toContain(`d."visibility" = 'authenticated'`);
    expect(docQuery?.sql).toContain('d."ownerUserId"');
    expect(docQuery?.sql).toContain('d."aclUserIds"');
    expect(docQuery?.sql).toContain('d."projectId"');

    // Only the 3 RBAC-visible docs should be loaded, in caller order.
    expect(result.sources.map((s) => s.docId)).toEqual([
      DOC_PUBLIC,
      DOC_PROJECT_MEMBER,
      DOC_ACL_SHARED,
    ]);
    expect(result.skippedKbDocCount).toBe(3);
    expect(result.verdict).toBe("grounded");
    expect(result.supportedCount).toBe(3);

    // Unauthorized doc titles/contents MUST NOT leak anywhere in response or audit.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("他人私有文档");
    expect(serialized).not.toContain("Beta 机密文档");
    expect(serialized).not.toContain("已归档文档");

    expect(auditLog).toHaveBeenCalledTimes(1);
    const auditPayload = JSON.stringify(auditLog.mock.calls[0][0]);
    expect(auditPayload).not.toContain("值班告警响应");
    expect(auditPayload).toContain("kb_retrieval.grounding_verify");
  });

  it("allows verification against confidential kb_docs for ADMIN while masking confidential snippets in response", async () => {
    const admin = makeAdmin();
    const secretFormula = "内部核心风控权重矩阵由三层特征动态加权生成";

    const { service } = makeHarness({
      rows: [
        {
          id: DOC_CONFIDENTIAL,
          title: "风控机密模型说明书",
          content: `风控核心参数：阈值 85%，${secretFormula}，版本号 v3.1.0。`,
          visibility: "private",
          ownerUserId: 999,
          aclUserIds: [],
          projectId: null,
          sensitivity: "confidential",
          archivedAt: null,
        },
      ],
    });

    const result = await service.verify(admin, {
      replyText: "风控模型当前版本号为 v3.1.0，核心判定阈值为 85% [1]。",
      kbDocIds: [DOC_CONFIDENTIAL],
    });

    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].sensitivity).toBe("confidential");
    expect(result.sources[0].isMasked).toBe(true);
    expect(result.sources[0].snippet).toBe(
      CONFIDENTIAL_GROUNDING_MASKED_SNIPPET,
    );
    expect(result.maskedSourceCount).toBe(1);

    // Verification succeeded using server-side content while never leaking confidential excerpt!
    expect(result.claims[0].status).toBe("supported");
    expect(result.verdict).toBe("grounded");
    expect(JSON.stringify(result)).not.toContain(secretFormula);
  });

  it("merges inline sources followed by RBAC-visible kbDocIds in deterministic citation order and fails open on audit error", async () => {
    const user = makeUser({ id: 42 });
    const { service } = makeHarness({
      rows: [
        {
          id: DOC_V0_SHAPE,
          title: "默认项目文档",
          content: "默认项目运行版本为 v1.8.0，监听 3000 端口。",
          visibility: "authenticated",
          ownerUserId: 1,
          aclUserIds: [],
          projectId: null,
          sensitivity: null,
          archivedAt: null,
        },
      ],
      auditImpl: async () => {
        throw new Error("audit offline");
      },
    });

    const result = await service.verify(user, {
      replyText:
        "认证令牌默认有效期为 15 分钟 [1]。默认项目运行版本为 v1.8.0 并监听 3000 端口 [2]。",
      sources: [
        {
          title: "Auth Note",
          content: "认证令牌默认有效期为 15 分钟，支持自动刷新。",
        },
      ],
      kbDocIds: [DOC_V0_SHAPE],
    });

    expect(result.sources).toHaveLength(2);
    expect(result.sources[0]).toMatchObject({
      citationIndex: 1,
      origin: "inline",
      title: "Auth Note",
    });
    expect(result.sources[1]).toMatchObject({
      citationIndex: 2,
      origin: "kb_doc",
      docId: DOC_V0_SHAPE,
      sensitivity: "internal",
    });
    expect(result.verdict).toBe("grounded");
    expect(result.supportedCount).toBe(2);
  });

  it("rejects empty replyText or non-UUID kbDocIds with BadRequestException", async () => {
    const user = makeUser();
    const { service } = makeHarness({});

    await expect(
      service.verify(user, { replyText: "   \n  " }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.verify(user, {
        replyText: "有效陈述句 [1]。",
        kbDocIds: ["not-a-uuid; DROP TABLE kb_docs;"],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("VerifyGroundingRequestDto & GroundingVerifierController — validation & authz invariants", () => {
  it("validates kbDocIds via @IsUuidShape (accepting v0/v4/v7 UUIDs, rejecting invalid strings)", async () => {
    const validDto = plainToInstance(VerifyGroundingRequestDto, {
      replyText: "API 监听在 8080 端口 [1]。",
      kbDocIds: [DOC_V0_SHAPE, DOC_PUBLIC],
      sources: [{ content: "API 监听在 8080 端口。", sensitivity: "internal" }],
    });
    const validErrors = await validate(validDto);
    expect(validErrors).toHaveLength(0);

    const invalidDto = plainToInstance(VerifyGroundingRequestDto, {
      replyText: "API 监听在 8080 端口 [1]。",
      kbDocIds: ["invalid-uuid"],
    });
    const invalidErrors = await validate(invalidDto);
    expect(invalidErrors.length).toBeGreaterThan(0);
    expect(invalidErrors[0].property).toBe("kbDocIds");
  });

  it("declares POST /kb-retrieval/grounding/verify with HTTP 200, @Roles(ADMIN, USER), and NO @WriteGuard", () => {
    const ctrlPath = Reflect.getMetadata(
      PATH_METADATA,
      GroundingVerifierController,
    );
    expect(ctrlPath).toBe("kb-retrieval/grounding");

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      GroundingVerifierController,
    );
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    const handler = GroundingVerifierController.prototype.verify;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("verify");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, GroundingVerifierController),
    ).toBeUndefined();
  });
});
