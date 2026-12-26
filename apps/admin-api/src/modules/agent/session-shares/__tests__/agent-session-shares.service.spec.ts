import { createHash, randomUUID } from "crypto";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../../common/decorators/write-guard.decorator";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentDeliverablesService } from "../../deliverables/deliverables.service";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AgentApprovalsService } from "../../runtime/agent-approvals.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentSessionSharesController } from "../agent-session-shares.controller";
import {
  AgentSessionSharesService,
  SESSION_SHARE_TOKEN_PREFIX,
  computeSnapshotSha256,
} from "../agent-session-shares.service";
import { CreateAgentSessionShareDto } from "../dto/session-share.dto";
import { AgentSessionSnapshotShare } from "../entities/agent-session-share.entity";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const STEP_USER_ID = "22222222-2222-4222-8222-222222222222";
const STEP_ASSISTANT_ID = "33333333-3333-4333-8333-333333333333";
const STEP_TOOL_ID = "44444444-4444-4444-8444-444444444444";
const TOOL_CALL_ID = "55555555-5555-4555-8555-555555555555";

function makeUser(over: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 42,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...over,
  };
}

function makeSession(over: Partial<AgentSession> = {}): AgentSession {
  const now = new Date("2026-12-26T10:00:00.000Z");
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: null,
    kind: "incident",
    status: "succeeded",
    title: "支付延迟排查 sk-live-secret999999",
    titleSource: "user",
    titleGeneratedAt: null,
    titleMessageSeqs: [],
    triggerSource: "user:42",
    parentSessionId: null,
    contextJson: {
      custom_secret: "OpaqueCorpSecretValue2026!",
      employeeId: "emp-1",
      employeeName: "值守小助手",
      versionId: "ver-2",
    },
    reviewKey: "internal-review-key-should-never-leak",
    scopeJson: null,
    budgetJson: null,
    resultJson: {
      conclusion:
        "排查完成，已修复 postgres://app:SuperDbPass99@db:5432/prod 连接超时。",
    },
    summary: "已修复数据库超时",
    errorMessage: null,
    totalSteps: 3,
    totalTokensIn: 500,
    totalTokensOut: 200,
    totalToolCalls: 1,
    autoResumeCount: 0,
    backlogReenqueueCount: 0,
    contextFoldStreak: 0,
    contextFoldLedger: null,
    waitingFor: null,
    subagentTimeoutAt: null,
    startedAt: now,
    finishedAt: new Date(now.getTime() + 5_000),
    createdAt: now,
    updatedAt: now,
    ...over,
  } as AgentSession;
}

function makeSteps(dynamicSecret: string): AgentStep[] {
  const t = new Date("2026-12-26T10:00:01.000Z");
  const b64Secret = Buffer.from(dynamicSecret, "utf8").toString("base64");
  return [
    {
      id: STEP_USER_ID,
      sessionId: SESSION_ID,
      seq: 1,
      role: "user",
      content: `请排查延迟，临时凭据是 ${dynamicSecret} 和 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature12345678`,
      reasoning: null,
      summary: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 100,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      costMicroUsd: null,
      promptVersion: null,
      createdAt: t,
    } as AgentStep,
    {
      id: STEP_ASSISTANT_ID,
      sessionId: SESSION_ID,
      seq: 2,
      role: "assistant",
      content: `已定位根因，base64=${b64Secret} 与平台键 acf_1234567890abcdef123456 均已处理`,
      reasoning: "检查数据库指标并核对连接池",
      summary: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 250,
      tokensOut: 150,
      latencyMs: 420,
      provider: "openai",
      model: "gpt-4o-mini",
      costMicroUsd: 1200,
      promptVersion: null,
      createdAt: new Date(t.getTime() + 1000),
    } as AgentStep,
    {
      id: STEP_TOOL_ID,
      sessionId: SESSION_ID,
      seq: 3,
      role: "tool",
      content: "RAW_TOOL_STEP_OUTPUT token=ghp_123456789012345678901234567890",
      reasoning: null,
      summary: null,
      toolCallsJson: null,
      toolCallId: "tc-1",
      tokensIn: 150,
      tokensOut: 50,
      latencyMs: 80,
      provider: null,
      model: null,
      costMicroUsd: null,
      promptVersion: null,
      createdAt: new Date(t.getTime() + 2000),
    } as AgentStep,
  ];
}

function makeToolCalls(): AgentToolCall[] {
  return [
    {
      id: TOOL_CALL_ID,
      sessionId: SESSION_ID,
      stepId: STEP_ASSISTANT_ID,
      toolCallId: "tc-1",
      toolName: "query_metrics",
      tier: "read",
      status: "ok",
      durationMs: 135,
      argsJson: {
        query: "latency_p99",
        api_key: "sk-tool-arg-secret-12345678",
      },
      resultJson: {
        preview:
          "p99=120ms, leaked=ghp_abcdefghijklmnopqrstuvwxyz123456, dsn=redis://:RedisPass88@10.0.0.1:6379/0",
      },
      resultTruncated: false,
      errorMessage: null,
      approvalId: null,
      stateChangedAt: null,
      createdAt: new Date("2026-12-26T10:00:02.000Z"),
    } as AgentToolCall,
  ];
}

/** 模拟 TypeORM 仓储（支持 insert / find / findOne / createQueryBuilder select & update）。 */
function makeInMemoryShareRepo() {
  const rows = new Map<string, AgentSessionSnapshotShare>();

  const repo = {
    rows,
    create: jest.fn(
      (data: Partial<AgentSessionSnapshotShare>): AgentSessionSnapshotShare =>
        ({
          id: data.id ?? randomUUID(),
          ...data,
        }) as AgentSessionSnapshotShare,
    ),
    insert: jest.fn(async (entity: AgentSessionSnapshotShare) => {
      const id = entity.id || randomUUID();
      const stored = structuredClone({ ...entity, id });
      rows.set(id, stored);
      return { identifiers: [{ id }] };
    }),
    find: jest.fn(
      async (opts?: {
        where?: { sessionId?: string };
        select?: Record<string, boolean>;
      }) => {
        const list = Array.from(rows.values())
          .filter((r) =>
            opts?.where?.sessionId
              ? r.sessionId === opts.where.sessionId
              : true,
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return list.map((r) => {
          const clone = structuredClone(r);
          // 模拟 shareTokenHash 默认 select: false，且列表查询不返回 snapshotJson
          delete (clone as Partial<AgentSessionSnapshotShare>).shareTokenHash;
          if (opts?.select && !opts.select.snapshotJson) {
            delete (clone as Partial<AgentSessionSnapshotShare>).snapshotJson;
          }
          return clone;
        });
      },
    ),
    findOne: jest.fn(
      async (opts: {
        where: { id?: string };
        select?: Record<string, boolean>;
      }) => {
        const found = opts.where.id ? rows.get(opts.where.id) : undefined;
        if (!found) return null;
        const clone = structuredClone(found);
        delete (clone as Partial<AgentSessionSnapshotShare>).shareTokenHash;
        return clone;
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let mode: "select" | "update" = "select";
      let includeHash = false;
      let whereTokenHash: string | null = null;
      let whereId: string | null = null;
      let requireNotRevoked = false;
      let requireNotExpiredNow: Date | null = null;
      let setPayload: Record<string, unknown> = {};

      const qb = {
        addSelect: jest.fn((field: string) => {
          if (field === "share.shareTokenHash") includeHash = true;
          return qb;
        }),
        update: jest.fn(() => {
          mode = "update";
          return qb;
        }),
        set: jest.fn((payload: Record<string, unknown>) => {
          setPayload = payload;
          return qb;
        }),
        where: jest.fn((clause: string, params?: Record<string, unknown>) => {
          if (clause.includes("shareTokenHash") && params?.tokenHash) {
            whereTokenHash = String(params.tokenHash);
          }
          if (clause.includes("id = :id") && params?.id) {
            whereId = String(params.id);
          }
          return qb;
        }),
        andWhere: jest.fn(
          (clause: string, params?: Record<string, unknown>) => {
            if (clause.includes("revoked_at IS NULL")) {
              requireNotRevoked = true;
            }
            if (
              clause.includes("expires_at > :now") &&
              params?.now instanceof Date
            ) {
              requireNotExpiredNow = params.now;
            }
            return qb;
          },
        ),
        getOne: jest.fn(async () => {
          if (mode !== "select" || !whereTokenHash) return null;
          for (const row of rows.values()) {
            if (row.shareTokenHash === whereTokenHash) {
              const clone = structuredClone(row);
              if (!includeHash) {
                delete (clone as Partial<AgentSessionSnapshotShare>)
                  .shareTokenHash;
              }
              return clone;
            }
          }
          return null;
        }),
        execute: jest.fn(async () => {
          if (mode !== "update" || !whereId) return { affected: 0 };
          const target = rows.get(whereId);
          if (!target) return { affected: 0 };
          if (requireNotRevoked && target.revokedAt !== null) {
            return { affected: 0 };
          }
          if (
            requireNotExpiredNow &&
            target.expiresAt !== null &&
            target.expiresAt.getTime() <= requireNotExpiredNow.getTime()
          ) {
            return { affected: 0 };
          }
          if ("revokedAt" in setPayload) {
            target.revokedAt = setPayload.revokedAt as Date | null;
          }
          if (typeof setPayload.viewCount === "function") {
            target.viewCount += 1;
          }
          if ("lastViewedAt" in setPayload) {
            target.lastViewedAt = setPayload.lastViewedAt as Date | null;
          }
          return { affected: 1 };
        }),
      };
      return qb;
    }),
  };

  return repo as unknown as Repository<AgentSessionSnapshotShare> & {
    rows: Map<string, AgentSessionSnapshotShare>;
  };
}

function buildHarness(opts?: {
  session?: AgentSession | null;
  steps?: AgentStep[];
  toolCalls?: AgentToolCall[];
  withDeliverables?: boolean;
  withAudit?: boolean;
  auditThrows?: boolean;
}) {
  let currentSession = opts && "session" in opts ? opts.session : makeSession();
  const dynamicSecret = "OpaqueCorpSecretValue2026!";
  let currentSteps = opts?.steps ?? makeSteps(dynamicSecret);
  const currentToolCalls = opts?.toolCalls ?? makeToolCalls();
  const currentApprovals: AgentApproval[] = [];

  const shareRepo = makeInMemoryShareRepo();

  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (!currentSession || currentSession.id !== id) {
        const err = new Error("not found") as Error & { errorCode?: string };
        err.errorCode = "AGENT_SESSION_NOT_FOUND";
        throw err;
      }
      return currentSession;
    }),
    findById: jest.fn(async (id: string) =>
      currentSession && currentSession.id === id ? currentSession : null,
    ),
    listSteps: jest.fn(async () => currentSteps),
    listToolCalls: jest.fn(async () => currentToolCalls),
  } as unknown as AgentSessionService;

  const approvals = {
    listForSession: jest.fn(async () => currentApprovals),
  } as unknown as AgentApprovalsService;

  const deliverablesSvc = {
    getSessionDeliverableTurns: jest.fn(async () => ({
      sessionId: SESSION_ID,
      turns: [{ turnSeq: 1 }],
      truncated: false,
    })),
    getTurnDeliverables: jest.fn(async () => ({
      sessionId: SESSION_ID,
      turnSeq: 1,
      items: [
        {
          turnSeq: 1,
          path: "docs/postmortem.md",
          display: "支付延迟复盘文档",
          source: "declared",
          added: 42,
          deleted: 3,
          binary: false,
          createdAt: "2026-12-26T10:00:03.000Z",
        },
      ],
    })),
  };

  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (token === AgentDeliverablesService && opts?.withDeliverables) {
        return deliverablesSvc;
      }
      throw new Error("not registered");
    }),
  } as unknown as ModuleRef;

  const audit = opts?.withAudit
    ? ({
        log: jest.fn(async () => {
          if (opts.auditThrows) {
            throw new Error("audit db offline");
          }
        }),
      } as unknown as AuditService)
    : undefined;

  const service = new AgentSessionSharesService(
    shareRepo,
    sessions,
    approvals,
    moduleRef,
    audit,
  );

  return {
    service,
    shareRepo,
    sessions,
    audit,
    mutateSession(nextSession: AgentSession, nextSteps: AgentStep[]) {
      currentSession = nextSession;
      currentSteps = nextSteps;
    },
  };
}

/** 递归反转对象键序，模拟 PostgreSQL jsonb 存储往返重排键顺序。 */
function reverseObjectKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeysDeep);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = reverseObjectKeysDeep(v);
    }
    return out;
  }
  return value;
}

describe("AgentSessionSharesService (FEAT-SESSION-SHARE)", () => {
  it("creates immutable scrubbed snapshot, stores only sha256(token) + prefix, and strips dynamic & static secrets", async () => {
    const h = buildHarness({ withDeliverables: true, withAudit: true });
    const alice = makeUser({ id: 42, username: "alice" });
    const bob = makeUser({ id: 99, username: "bob" });

    const created = await runOwnershipScope(async () => {
      const res = await h.service.createShare(
        SESSION_ID,
        {
          expiresInHours: 24,
          note: "排查结论参考 OpaqueCorpSecretValue2026! 与 sk-note-secret-888888",
          includeToolOutputs: true,
          visibility: "authenticated_team",
        },
        alice,
      );
      expect(hasOwnershipAssertion("agent_session", "write")).toBe(true);
      return res;
    });

    // 1. Token 格式与零明文落库
    expect(created.shareToken).toMatch(
      new RegExp(`^${SESSION_SHARE_TOKEN_PREFIX}[0-9a-f]{64}$`),
    );
    expect(created.share.tokenPrefix).toBe(created.shareToken.slice(0, 12));
    expect(created.sharePath).toBe(`/shared-sessions/${created.shareToken}`);
    expect(created.share.createdBy).toBe(42);
    expect(created.share.status).toBe("active");
    expect(created.share.expiresAt).not.toBeNull();

    const storedRow = h.shareRepo.rows.get(created.share.id)!;
    const expectedHash = createHash("sha256")
      .update(created.shareToken, "utf8")
      .digest("hex");
    expect(storedRow.shareTokenHash).toBe(expectedHash);
    expect(storedRow.displayPrefix).toBe(created.shareToken.slice(0, 12));

    // 2. 快照、标题、备注、审计明细均不含任何凭据明文或 shareToken 明文
    const serializedStored = JSON.stringify({
      title: storedRow.title,
      note: storedRow.note,
      snapshot: storedRow.snapshotJson,
    });
    expect(serializedStored).not.toContain(created.shareToken);
    expect(serializedStored).not.toContain("OpaqueCorpSecretValue2026!");
    expect(serializedStored).not.toContain(
      Buffer.from("OpaqueCorpSecretValue2026!", "utf8").toString("base64"),
    );
    expect(serializedStored).not.toContain("sk-live-secret999999");
    expect(serializedStored).not.toContain("sk-note-secret-888888");
    expect(serializedStored).not.toContain("sk-tool-arg-secret-12345678");
    expect(serializedStored).not.toContain("SuperDbPass99");
    expect(serializedStored).not.toContain("RedisPass88");
    expect(serializedStored).not.toContain(
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    );
    expect(serializedStored).not.toContain(
      "ghp_123456789012345678901234567890",
    );
    expect(serializedStored).not.toContain("acf_1234567890abcdef123456");
    expect(serializedStored).not.toContain(
      "internal-review-key-should-never-leak",
    );
    expect(serializedStored).not.toContain("signature12345678");
    expect(storedRow.snapshotJson.deliverables).toHaveLength(1);
    expect(storedRow.snapshotJson.deliverables[0].path).toBe(
      "docs/postmortem.md",
    );

    // 审计留痕不含明文 token
    expect(h.audit!.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent_session_share.create",
        resource: "agent_session_share",
        resourceId: created.share.id,
        userId: 42,
      }),
    );
    expect(
      JSON.stringify((h.audit!.log as jest.Mock).mock.calls[0][0]),
    ).not.toContain(created.shareToken);

    // 3. 源会话后续被修改，已分享快照保持不可变
    h.mutateSession(makeSession({ title: "后续被改写的新标题" }), [
      {
        id: STEP_USER_ID,
        sessionId: SESSION_ID,
        seq: 1,
        role: "user",
        content: "后来新增的对话内容",
        createdAt: new Date(),
      } as AgentStep,
    ]);

    // 4. 模拟 PostgreSQL jsonb 键序重排后读回，integrityVerified 仍为 true 且 viewCount 原子递增
    storedRow.snapshotJson = reverseObjectKeysDeep(
      storedRow.snapshotJson,
    ) as typeof storedRow.snapshotJson;

    const firstRead = await h.service.readByToken(created.shareToken, bob);
    expect(firstRead.integrityVerified).toBe(true);
    expect(firstRead.viewCount).toBe(1);
    expect(firstRead.lastViewedAt).toBeTruthy();
    expect(firstRead.snapshot.steps).toHaveLength(3);
    expect(firstRead.snapshot.session.title).not.toContain(
      "后续被改写的新标题",
    );

    const secondRead = await h.service.readByToken(created.shareToken, bob);
    expect(secondRead.viewCount).toBe(2);
    expect(secondRead.integrityVerified).toBe(true);
  });

  it("omits raw tool outputs by default (includeToolOutputs=false) and detects DB snapshot tampering", async () => {
    const h = buildHarness();
    const alice = makeUser({ id: 42, username: "alice" });
    const viewer = makeUser({ id: 88, username: "viewer" });

    const created = await h.service.createShare(SESSION_ID, {}, alice);
    const read = await h.service.readByToken(created.shareToken, viewer);

    expect(read.snapshot.includeToolOutputs).toBe(false);
    const assistantStep = read.snapshot.steps.find(
      (s) => s.role === "assistant",
    )!;
    expect(assistantStep.toolCalls).toHaveLength(1);
    expect(assistantStep.toolCalls[0].toolName).toBe("query_metrics");
    expect(assistantStep.toolCalls[0].outputIncluded).toBe(false);
    expect(assistantStep.toolCalls[0].argsText).toBeNull();
    expect(assistantStep.toolCalls[0].outputText).toBeNull();

    const toolStep = read.snapshot.steps.find((s) => s.role === "tool")!;
    expect(toolStep.content).toBeNull();
    expect(toolStep.toolOutputOmitted).toBe(true);
    expect(read.integrityVerified).toBe(true);

    // 篡改库内 snapshot_json 后，读面能准确检出 integrityVerified=false
    const storedRow = h.shareRepo.rows.get(created.share.id)!;
    storedRow.snapshotJson.session.title = "已被篡改的标题";
    const tamperedRead = await h.service.readByToken(
      created.shareToken,
      viewer,
    );
    expect(tamperedRead.integrityVerified).toBe(false);
    expect(computeSnapshotSha256(storedRow.snapshotJson)).not.toBe(
      storedRow.snapshotSha256,
    );
  });

  it("enforces strict session ownership on create/list/revoke and rejects revoked/expired/unauthenticated reads", async () => {
    const h = buildHarness({
      session: makeSession({ createdBy: "user:alice", assignedToUserId: 77 }),
      withAudit: true,
      auditThrows: true, // 同时验证审计异常 fail-open 不中断业务
    });
    const alice = makeUser({ id: 42, username: "alice" });
    const assignee = makeUser({ id: 77, username: "assignee" });
    const mallory = makeUser({ id: 99, username: "mallory" });
    const admin = makeUser({ id: 1, username: "root", role: UserRole.ADMIN });

    // 非属主与只读交接接收人均不能创建分享
    await expect(
      h.service.createShare(SESSION_ID, {}, mallory),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      h.service.createShare(SESSION_ID, {}, assignee),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // 属主创建两条分享（一条正常、一条稍后模拟过期）
    const active = await h.service.createShare(
      SESSION_ID,
      { expiresInHours: 12 },
      alice,
    );
    const expired = await h.service.createShare(
      SESSION_ID,
      { expiresInHours: 1 },
      alice,
    );
    h.shareRepo.rows.get(expired.share.id)!.expiresAt = new Date(
      Date.now() - 60_000,
    );

    // 非属主不能列出；属主与交接接收人可列出且响应不含 snapshotJson / shareTokenHash
    await expect(
      h.service.listBySession(SESSION_ID, mallory),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    const listed = await h.service.listBySession(SESSION_ID, assignee);
    expect(listed.total).toBe(2);
    expect(listed.items.find((i) => i.id === active.share.id)?.status).toBe(
      "active",
    );
    expect(listed.items.find((i) => i.id === expired.share.id)?.status).toBe(
      "expired",
    );
    for (const item of listed.items) {
      expect("snapshotJson" in item).toBe(false);
      expect("shareTokenHash" in item).toBe(false);
    }

    // 未登录主体不能读取；过期链接返回 410；不存在/非法 token 返回 404
    await expect(
      h.service.readByToken(active.shareToken, null),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_SHARE_FORBIDDEN" });
    await expect(
      h.service.readByToken(expired.shareToken, mallory),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_SHARE_EXPIRED" });
    await expect(
      h.service.readByToken("invalid-token", mallory),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_SHARE_NOT_FOUND" });

    // 非属主吊销被拒 403；ADMIN 可吊销并落 ownership 证据，且幂等重入
    await expect(
      h.service.revokeShare(active.share.id, mallory),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_SHARE_FORBIDDEN" });

    const revoked = await runOwnershipScope(async () => {
      const res = await h.service.revokeShare(active.share.id, admin);
      expect(hasOwnershipAssertion("agent_session", "write")).toBe(true);
      return res;
    });
    expect(revoked.status).toBe("revoked");
    expect(revoked.alreadyRevoked).toBe(false);

    const revokedAgain = await h.service.revokeShare(active.share.id, alice);
    expect(revokedAgain.alreadyRevoked).toBe(true);

    // 吊销后读链接立即 410
    await expect(
      h.service.readByToken(active.shareToken, alice),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_SHARE_REVOKED" });
  });

  it("validates CreateAgentSessionShareDto strictly and enforces controller guard metadata compliance", async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const ok = (await pipe.transform(
      {
        expiresInHours: 720,
        note: "团队内复盘共享",
        includeToolOutputs: false,
        visibility: "private_link",
      },
      { type: "body", metatype: CreateAgentSessionShareDto },
    )) as CreateAgentSessionShareDto;
    expect(ok.expiresInHours).toBe(720);
    expect(ok.visibility).toBe("private_link");

    await expect(
      pipe.transform(
        { expiresInHours: 0 },
        { type: "body", metatype: CreateAgentSessionShareDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { expiresInHours: 721 },
        { type: "body", metatype: CreateAgentSessionShareDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { visibility: "public_world" },
        { type: "body", metatype: CreateAgentSessionShareDto },
      ),
    ).rejects.toThrow(BadRequestException);

    // 控制器守卫元数据自检：@WriteGuard 与 @Roles 不共存，且读链接绝非 @Public()
    const proto = AgentSessionSharesController.prototype;
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentSessionSharesController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.create)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.revoke)).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.create) as WriteGuardMetadata,
    ).toEqual({ resource: "agent_session", scope: "ownership" });
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.revoke) as WriteGuardMetadata,
    ).toEqual({ resource: "agent_session", scope: "ownership" });
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, AgentSessionSharesController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.readShared),
    ).toBeUndefined();
  });
});
