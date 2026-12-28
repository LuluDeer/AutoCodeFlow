import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ModuleRef } from "@nestjs/core";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import {
  AiService,
  type MultimodalRequest,
  type MultimodalResponse,
} from "../../../ai/ai.service";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSession } from "../../entities/agent-session.entity";
import { AgentStep } from "../../entities/agent-step.entity";
import { EphemeralSessionController } from "../ephemeral-session.controller";
import { EphemeralSessionService } from "../ephemeral-session.service";
import { EphemeralSessionStore } from "../ephemeral-session.store";
import {
  EPHEMERAL_AUDIT_ACTIONS,
  EPHEMERAL_TOKEN_RE,
  type EphemeralSessionStoreOptions,
} from "../ephemeral-session.types";

const ALICE: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

interface MockDbCapture {
  savedSessions: Array<Record<string, unknown>>;
  savedSteps: Array<Record<string, unknown>>;
  transactionMock: jest.Mock;
  queryMock: jest.Mock;
  getRepositoryMock: jest.Mock;
  dataSource: DataSource;
}

function createMockDataSource(options?: {
  failTransaction?: boolean;
  sessionId?: string;
}): MockDbCapture {
  const savedSessions: Array<Record<string, unknown>> = [];
  const savedSteps: Array<Record<string, unknown>> = [];
  const generatedSessionId =
    options?.sessionId ?? "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0";

  const sessionRepo = {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
    save: jest.fn(async (entity: Record<string, unknown>) => {
      const persisted = { ...entity, id: generatedSessionId };
      savedSessions.push(persisted);
      return persisted;
    }),
  };

  const stepRepo = {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
    save: jest.fn(async (entities: Array<Record<string, unknown>>) => {
      for (const item of entities) {
        savedSteps.push({ ...item });
      }
      return entities;
    }),
  };

  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === AgentSession) return sessionRepo;
      if (entity === AgentStep) return stepRepo;
      throw new Error(`Unexpected repository access: ${String(entity)}`);
    }),
  };

  const transactionMock = jest.fn(
    async <T>(cb: (mgr: typeof manager) => Promise<T>): Promise<T> => {
      if (options?.failTransaction) {
        throw new Error("simulated pg transaction rollback");
      }
      return cb(manager);
    },
  );
  const queryMock = jest.fn();
  const getRepositoryMock = jest.fn();

  const dataSource = {
    transaction: transactionMock,
    query: queryMock,
    getRepository: getRepositoryMock,
  } as unknown as DataSource;

  return {
    savedSessions,
    savedSteps,
    transactionMock,
    queryMock,
    getRepositoryMock,
    dataSource,
  };
}

interface Harness {
  store: EphemeralSessionStore;
  service: EphemeralSessionService;
  controller: EphemeralSessionController;
  db: MockDbCapture;
  auditLogs: AuditLogPayload[];
  auditLogMock: jest.Mock;
  aiChatMock: jest.Mock<Promise<MultimodalResponse>, [MultimodalRequest]>;
  aiGetActiveRouteMock: jest.Mock;
  advanceMs: (deltaMs: number) => void;
  setNow: (ms: number) => void;
  getNow: () => number;
}

function createHarness(opts?: {
  storeOptions?: EphemeralSessionStoreOptions;
  includeAi?: boolean;
  aiViaModuleRef?: boolean;
  failTransaction?: boolean;
}): Harness {
  let currentNow = Date.parse("2026-12-26T21:00:00.000Z");
  const store = new EphemeralSessionStore({
    sweepIntervalMs: 0,
    now: () => currentNow,
    ...opts?.storeOptions,
  });

  const db = createMockDataSource({
    failTransaction: opts?.failTransaction,
  });

  const auditLogs: AuditLogPayload[] = [];
  const auditLogMock = jest.fn(async (payload: AuditLogPayload) => {
    auditLogs.push(payload);
  });
  const auditService = { log: auditLogMock } as unknown as AuditService;

  const aiChatMock = jest.fn<Promise<MultimodalResponse>, [MultimodalRequest]>(
    async (req) => {
      const last = req.messages[req.messages.length - 1];
      const prompt = typeof last?.content === "string" ? last.content : "";
      return {
        content: `Ephemeral answer for: ${prompt.slice(0, 40)}`,
        model: "gpt-4o-mini",
        provider: "openai",
        usage: { tokensIn: 120, tokensOut: 45 },
      };
    },
  );
  const aiGetActiveRouteMock = jest.fn(async () => ({
    provider: "openai",
    model: "gpt-4o-mini",
  }));
  const aiService = {
    chatMultimodal: aiChatMock,
    getActiveRoute: aiGetActiveRouteMock,
  } as unknown as AiService;

  const includeAi = opts?.includeAi ?? true;
  const aiViaModuleRef = opts?.aiViaModuleRef ?? false;

  const moduleRef = aiViaModuleRef
    ? ({
        get: jest.fn((token: unknown) => {
          if (token === AiService) {
            return aiService;
          }
          return null;
        }),
      } as unknown as ModuleRef)
    : null;

  const service = new EphemeralSessionService(
    store,
    db.dataSource,
    includeAi && !aiViaModuleRef ? aiService : null,
    auditService,
    moduleRef,
  );
  const controller = new EphemeralSessionController(service);

  return {
    store,
    service,
    controller,
    db,
    auditLogs,
    auditLogMock,
    aiChatMock,
    aiGetActiveRouteMock,
    advanceMs: (deltaMs: number) => {
      currentNow += deltaMs;
    },
    setNow: (ms: number) => {
      currentNow = ms;
    },
    getNow: () => currentNow,
  };
}

describe("EphemeralSessionService & EphemeralSessionStore", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("creation, validation & metadata-only create audit", () => {
    it("creates an opaque eph_<32 hex> session with zero DB writes and metadata-only audit", async () => {
      const h = createHarness();
      const created = await h.service.createSession(
        {
          title: "Confidential incident draft",
          modelRef: "openai/gpt-4o-mini",
          ttlMinutes: 45,
        },
        ALICE,
      );

      expect(created.token).toMatch(EPHEMERAL_TOKEN_RE);
      expect(created.title).toBe("Confidential incident draft");
      expect(created.ttlMinutes).toBe(45);
      expect(created.turnCount).toBe(0);
      expect(created.zeroPersistence).toBe(true);
      expect(created.memoryExtractionDisabled).toBe(true);
      expect(Date.parse(created.expiresAt)).toBe(h.getNow() + 45 * 60_000);

      // Zero DB writes to agent_sessions / agent_steps / any repository
      expect(h.db.transactionMock).not.toHaveBeenCalled();
      expect(h.db.queryMock).not.toHaveBeenCalled();
      expect(h.db.getRepositoryMock).not.toHaveBeenCalled();

      // Strictly metadata-only audit payload
      expect(h.auditLogs).toHaveLength(1);
      const audit = h.auditLogs[0];
      expect(audit.action).toBe(EPHEMERAL_AUDIT_ACTIONS.CREATE);
      expect(Object.keys(audit.detail ?? {}).sort()).toEqual([
        "modelRef",
        "totalChars",
        "turnCount",
        "userId",
      ]);
      expect(audit.detail).toEqual({
        userId: ALICE.id,
        modelRef: "openai/gpt-4o-mini",
        turnCount: 0,
        totalChars: 0,
      });
      // Must NEVER persist the raw token or title text into audit logs
      const serialized = JSON.stringify(audit);
      expect(serialized).not.toContain(created.token);
      expect(serialized).not.toContain("Confidential incident draft");
    });

    it("rejects out-of-range ttlMinutes, invalid modelRef, and unauthenticated callers", async () => {
      const h = createHarness();
      await expect(
        h.service.createSession({ ttlMinutes: 4 }, ALICE),
      ).rejects.toThrow(BadRequestException);
      await expect(
        h.service.createSession({ ttlMinutes: 121 }, ALICE),
      ).rejects.toThrow(BadRequestException);
      await expect(
        h.service.createSession({ modelRef: "bad model/ref!!" }, ALICE),
      ).rejects.toThrow(BadRequestException);
      await expect(h.service.createSession({}, null)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe("owner isolation (404 for cross-user, ADMIN allowed)", () => {
    it("returns uniform 404 when another user attempts GET, sendMessage, wipe, or promote", async () => {
      const h = createHarness();
      const created = await h.service.createSession(
        { title: "Alice private session" },
        ALICE,
      );

      expect(() => h.service.getSession(created.token, BOB)).toThrow(
        NotFoundException,
      );
      await expect(
        h.service.sendMessage(created.token, { content: "hi" }, BOB),
      ).rejects.toThrow(NotFoundException);
      await expect(h.service.wipeSession(created.token, BOB)).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        h.service.promoteSession(created.token, BOB),
      ).rejects.toThrow(NotFoundException);

      // Malformed token also returns 404
      expect(() => h.service.getSession("not-a-token", ALICE)).toThrow(
        NotFoundException,
      );

      // Session remains intact for Alice
      const snap = h.service.getSession(created.token, ALICE);
      expect(snap.token).toBe(created.token);
      expect(snap.zeroPersistence).toBe(true);
    });

    it("allows ADMIN to read, message, wipe, and promote a user-owned ephemeral session", async () => {
      const h = createHarness();
      const created = await h.service.createSession(
        { title: "User owned" },
        ALICE,
      );

      const snap = h.service.getSession(created.token, ADMIN);
      expect(snap.token).toBe(created.token);

      const reply = await h.service.sendMessage(
        created.token,
        { content: "Admin diagnostic check" },
        ADMIN,
      );
      expect(reply.userTurn.seq).toBe(1);
      expect(reply.assistantTurn.seq).toBe(2);

      const wiped = await h.service.wipeSession(created.token, ADMIN);
      expect(wiped).toEqual({ wiped: true, token: created.token });
      expect(() => h.service.getSession(created.token, ALICE)).toThrow(
        NotFoundException,
      );
    });
  });

  describe("ephemeral turns: zero DB writes, zero memory extraction, secret-safe error handling", () => {
    it("appends turns in memory, extends TTL, disables tools/memory, and makes zero DB writes", async () => {
      const h = createHarness();
      const created = await h.service.createSession({ ttlMinutes: 30 }, ALICE);
      const initialExpiresAt = Date.parse(created.expiresAt);

      // Advance 10 minutes then send turn 1
      h.advanceMs(10 * 60_000);
      const turn1 = await h.service.sendMessage(
        created.token,
        { content: "Why is p99 latency spiking on worker-03?" },
        ALICE,
      );

      expect(turn1.token).toBe(created.token);
      expect(turn1.userTurn.seq).toBe(1);
      expect(turn1.userTurn.role).toBe("user");
      expect(turn1.assistantTurn.seq).toBe(2);
      expect(turn1.assistantTurn.role).toBe("assistant");
      expect(Date.parse(turn1.expiresAt)).toBe(initialExpiresAt + 10 * 60_000);

      // Verify LLM request strictly locks down tools & sessionId/stepSeq
      expect(h.aiChatMock).toHaveBeenCalledTimes(1);
      const aiReq = h.aiChatMock.mock.calls[0][0];
      expect(aiReq.tools).toEqual([]);
      expect(aiReq.toolChoice).toBe("none");
      expect(aiReq.sessionId).toBeNull();
      expect(aiReq.stepSeq).toBeNull();
      expect(aiReq.messages[0].role).toBe("system");
      expect(aiReq.messages[1]).toEqual({
        role: "user",
        content: "Why is p99 latency spiking on worker-03?",
      });

      // Turn 2 sends prior in-memory turns as conversation history
      h.advanceMs(5 * 60_000);
      await h.service.sendMessage(
        created.token,
        { content: "Check connection pool exhaustion next." },
        ALICE,
      );
      const aiReq2 = h.aiChatMock.mock.calls[1][0];
      expect(aiReq2.messages).toHaveLength(4); // system + u1 + a1 + u2

      // Snapshot contains all 4 turns
      const snap = h.service.getSession(created.token, ALICE);
      expect(snap.turns).toHaveLength(4);
      expect(snap.turns.map((t) => t.seq)).toEqual([1, 2, 3, 4]);

      // ZERO DB writes and ZERO audit writes during turns (only the 1 create audit)
      expect(h.db.transactionMock).not.toHaveBeenCalled();
      expect(h.db.queryMock).not.toHaveBeenCalled();
      expect(h.db.getRepositoryMock).not.toHaveBeenCalled();
      expect(h.auditLogs).toHaveLength(1);
    });

    it("returns graceful structured 503 when AiService is absent without leaking secrets", async () => {
      const h = createHarness({ includeAi: false });
      const created = await h.service.createSession({}, ALICE);

      await expect(
        h.service.sendMessage(created.token, { content: "hello" }, ALICE),
      ).rejects.toThrow(ServiceUnavailableException);

      // No orphan user turn left behind
      expect(h.service.getSession(created.token, ALICE).turns).toHaveLength(0);
    });

    it("scrubs upstream secret tokens via sanitizeSecrets on AI failure and rolls back pending user turn", async () => {
      const h = createHarness();
      const leakedSecret = "sk-proj-superSecretLeakToken1234567890abcdef";
      h.aiChatMock.mockRejectedValueOnce(
        new Error(`Upstream 401 Authorization: Bearer ${leakedSecret}`),
      );
      const created = await h.service.createSession({}, ALICE);

      let caught: unknown;
      try {
        await h.service.sendMessage(
          created.token,
          { content: "sensitive prompt" },
          ALICE,
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ServiceUnavailableException);
      const serialized = JSON.stringify(
        (caught as ServiceUnavailableException).getResponse(),
      );
      expect(serialized).not.toContain(leakedSecret);
      expect(serialized).toContain("[REDACTED]");

      // Diagnostic preview helper also redacts secrets
      const preview = h.service.buildSafeDiagnosticPreview(
        `API_KEY=${leakedSecret} failed`,
      );
      expect(preview).not.toContain(leakedSecret);
      expect(preview).toContain("[REDACTED]");

      // User turn rolled back cleanly so history stays balanced
      expect(h.service.getSession(created.token, ALICE).turns).toHaveLength(0);
    });

    it("does not resurrect a session if wiped while an LLM call is in-flight", async () => {
      const h = createHarness();
      const created = await h.service.createSession({}, ALICE);

      let resolveLlm!: (res: MultimodalResponse) => void;
      h.aiChatMock.mockImplementationOnce(
        () =>
          new Promise<MultimodalResponse>((resolve) => {
            resolveLlm = resolve;
          }),
      );

      const pendingTurn = h.service.sendMessage(
        created.token,
        { content: "in-flight question" },
        ALICE,
      );

      // Allow precheck to finish and enter chatMultimodal
      await Promise.resolve();
      await Promise.resolve();

      await h.service.wipeSession(created.token, ALICE);

      resolveLlm({
        content: "late reply after wipe",
        model: "gpt-4o-mini",
        provider: "openai",
        usage: { tokensIn: 10, tokensOut: 10 },
      });

      await expect(pendingTurn).rejects.toThrow(NotFoundException);
      expect(h.store.size()).toBe(0);
    });
  });

  describe("TTL expiration, 2h hard lifetime cap, bounded ring capacity & OnModuleDestroy", () => {
    it("auto-wipes expired sessions on access and via deterministic sweepExpired", async () => {
      const h = createHarness();
      const s1 = await h.service.createSession({ ttlMinutes: 30 }, ALICE);
      const s2 = await h.service.createSession({ ttlMinutes: 60 }, ALICE);

      const rawS1 = h.store.getLive(s1.token);
      expect(rawS1).not.toBeNull();

      // Advance 30 minutes -> s1 expires, s2 stays live
      h.advanceMs(30 * 60_000);
      expect(() => h.service.getSession(s1.token, ALICE)).toThrow(
        NotFoundException,
      );
      expect(rawS1?.wiped).toBe(true);
      expect(h.service.getSession(s2.token, ALICE).token).toBe(s2.token);

      // Advance another 30 minutes -> deterministic sweep cleans s2
      h.advanceMs(30 * 60_000);
      expect(h.store.sweepExpired()).toBe(1);
      expect(h.store.size()).toBe(0);
    });

    it("caps sliding TTL extension at the 2-hour hard max lifetime", async () => {
      const h = createHarness();
      const createdAt = h.getNow();
      const hardCap = createdAt + 2 * 60 * 60_000;
      const created = await h.service.createSession({ ttlMinutes: 30 }, ALICE);

      // Advance 110 minutes (within 2h hard cap via repeated sliding renewals)
      for (let step = 0; step < 5; step += 1) {
        h.advanceMs(22 * 60_000);
        const res = await h.service.sendMessage(
          created.token,
          { content: `turn ${step + 1}` },
          ALICE,
        );
        expect(Date.parse(res.expiresAt)).toBeLessThanOrEqual(hardCap);
      }

      // Now at +110 min; expiresAt must be capped exactly at +120 min (not +140 min)
      const snap = h.service.getSession(created.token, ALICE);
      expect(Date.parse(snap.expiresAt)).toBe(hardCap);

      // Advance past 2h hard cap -> session expires immediately
      h.advanceMs(10 * 60_000);
      expect(() => h.service.getSession(created.token, ALICE)).toThrow(
        NotFoundException,
      );
    });

    it("enforces bounded ring capacity (evicts & zeroizes oldest) and max 60 turns per session", async () => {
      const h = createHarness({
        storeOptions: { maxSessions: 3, maxTurnsPerSession: 4 },
      });

      const s1 = await h.service.createSession({ title: "s1" }, ALICE);
      const rawS1 = h.store.getLive(s1.token);
      const s2 = await h.service.createSession({ title: "s2" }, ALICE);
      const s3 = await h.service.createSession({ title: "s3" }, ALICE);
      const s4 = await h.service.createSession({ title: "s4" }, ALICE);

      expect(h.store.size()).toBe(3);
      expect(rawS1?.wiped).toBe(true);
      expect(() => h.service.getSession(s1.token, ALICE)).toThrow(
        NotFoundException,
      );
      expect(h.service.getSession(s2.token, ALICE).token).toBe(s2.token);
      expect(h.service.getSession(s3.token, ALICE).token).toBe(s3.token);
      expect(h.service.getSession(s4.token, ALICE).token).toBe(s4.token);

      // Max turns enforcement (4 turns = 2 exchanges)
      await h.service.sendMessage(s4.token, { content: "q1" }, ALICE);
      await h.service.sendMessage(s4.token, { content: "q2" }, ALICE);
      await expect(
        h.service.sendMessage(s4.token, { content: "q3" }, ALICE),
      ).rejects.toThrow(BadRequestException);

      // OnModuleDestroy zeroizes all live sessions
      const rawS4 = h.store.getLive(s4.token);
      h.store.onModuleDestroy();
      expect(h.store.size()).toBe(0);
      expect(rawS4?.wiped).toBe(true);
      expect(rawS4?.turns).toHaveLength(0);
    });
  });

  describe("explicit wipe zeroization & metadata-only audit guarantee", () => {
    it("immediately zeroizes turns in memory and never logs prompt or assistant text in audit", async () => {
      const h = createHarness();
      const secretPrompt = "TOP_SECRET_MERGER_CODEWORD_994411";
      const secretReply = "CONFIDENTIAL_ASSISTANT_OUTPUT_778822";
      h.aiChatMock.mockResolvedValueOnce({
        content: secretReply,
        model: "gpt-4o-mini",
        provider: "openai",
        usage: { tokensIn: 50, tokensOut: 30 },
      });

      const created = await h.service.createSession(
        { title: "M&A scratchpad", modelRef: "openai/gpt-4o-mini" },
        ALICE,
      );
      const liveRef = h.store.getLive(created.token);
      await h.service.sendMessage(
        created.token,
        { content: secretPrompt },
        ALICE,
      );
      const firstTurnRef = liveRef?.turns[0];

      const wipeRes = await h.service.wipeSession(created.token, ALICE);
      expect(wipeRes).toEqual({ wiped: true, token: created.token });

      // In-memory zeroization verified
      expect(liveRef?.wiped).toBe(true);
      expect(liveRef?.turns).toHaveLength(0);
      expect(liveRef?.title).toBe("");
      expect(liveRef?.totalChars).toBe(0);
      expect(firstTurnRef?.content).toBe("");
      expect(() => h.service.getSession(created.token, ALICE)).toThrow(
        NotFoundException,
      );

      // Audit payload check: ONLY { userId, modelRef, turnCount, totalChars }
      const wipeAudit = h.auditLogs.find(
        (entry) => entry.action === EPHEMERAL_AUDIT_ACTIONS.WIPE,
      );
      expect(wipeAudit).toBeDefined();
      expect(Object.keys(wipeAudit?.detail ?? {}).sort()).toEqual([
        "modelRef",
        "totalChars",
        "turnCount",
        "userId",
      ]);
      expect(wipeAudit?.detail).toEqual({
        userId: ALICE.id,
        modelRef: "openai/gpt-4o-mini",
        turnCount: 2,
        totalChars: secretPrompt.length + secretReply.length,
      });

      const allAuditsSerialized = JSON.stringify(h.auditLogs);
      expect(allAuditsSerialized).not.toContain(secretPrompt);
      expect(allAuditsSerialized).not.toContain(secretReply);
      expect(allAuditsSerialized).not.toContain("M&A scratchpad");
      expect(allAuditsSerialized).not.toContain(created.token);
    });
  });

  describe("promote to persistent AgentSession + AgentStep", () => {
    it("persists AgentSession + scrubbed AgentStep rows inside a transaction, wipes token, and audits metadata-only", async () => {
      const h = createHarness();
      const rawSecret = "sk-live-secretPromoteKey9876543210abcdef";
      const userPrompt = `Investigate key leak Authorization: Bearer ${rawSecret}`;
      const assistantReply = "Rotate the exposed credential immediately.";

      h.aiChatMock.mockResolvedValueOnce({
        content: assistantReply,
        model: "gpt-4o-mini",
        provider: "openai",
        usage: { tokensIn: 140, tokensOut: 60 },
      });

      const employeeUuid = "11111111-1111-4111-8111-111111111111";
      h.db.queryMock.mockResolvedValue([{ ok: 1 }]);

      const created = await h.service.createSession(
        {
          title: "Promote incident investigation",
          employeeId: employeeUuid,
          modelRef: "openai/gpt-4o-mini",
        },
        ALICE,
      );
      await h.service.sendMessage(
        created.token,
        { content: userPrompt },
        ALICE,
      );

      const promoted = await h.service.promoteSession(created.token, ALICE);
      expect(promoted).toEqual({
        sessionId: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
        promotedStepCount: 2,
      });

      // Ephemeral token is wiped immediately after commit
      expect(h.store.size()).toBe(0);
      expect(() => h.service.getSession(created.token, ALICE)).toThrow(
        NotFoundException,
      );

      // Transaction persisted real AgentSession + AgentStep rows
      expect(h.db.transactionMock).toHaveBeenCalledTimes(1);
      expect(h.db.savedSessions).toHaveLength(1);
      const savedSession = h.db.savedSessions[0];
      expect(savedSession.kind).toBe("employee_chat");
      expect(savedSession.status).toBe("succeeded");
      expect(savedSession.createdBy).toBe("user:alice");
      expect(savedSession.triggerSource).toBe("user:101");
      expect(savedSession.totalSteps).toBe(2);
      expect(savedSession.totalTokensIn).toBe(140);
      expect(savedSession.totalTokensOut).toBe(60);
      expect(savedSession.summary).toBe(assistantReply);

      expect(h.db.savedSteps).toHaveLength(2);
      expect(h.db.savedSteps[0]).toMatchObject({
        sessionId: promoted.sessionId,
        seq: 1,
        role: "user",
      });
      // Persisted step content was sanitized via sanitizeSecrets
      expect(String(h.db.savedSteps[0].content)).not.toContain(rawSecret);
      expect(String(h.db.savedSteps[0].content)).toContain("[REDACTED]");
      expect(h.db.savedSteps[1]).toMatchObject({
        sessionId: promoted.sessionId,
        seq: 2,
        role: "assistant",
        content: assistantReply,
        provider: "openai",
        model: "gpt-4o-mini",
        tokensIn: 140,
        tokensOut: 60,
      });

      // Metadata-only promote audit check
      const promoteAudit = h.auditLogs.find(
        (entry) => entry.action === EPHEMERAL_AUDIT_ACTIONS.PROMOTE,
      );
      expect(promoteAudit).toBeDefined();
      expect(Object.keys(promoteAudit?.detail ?? {}).sort()).toEqual([
        "modelRef",
        "totalChars",
        "turnCount",
        "userId",
      ]);
      expect(promoteAudit?.detail).toEqual({
        userId: ALICE.id,
        modelRef: "openai/gpt-4o-mini",
        turnCount: 2,
        totalChars: userPrompt.length + assistantReply.length,
      });
      const promoteAuditJson = JSON.stringify(promoteAudit);
      expect(promoteAuditJson).not.toContain(rawSecret);
      expect(promoteAuditJson).not.toContain(assistantReply);
      expect(promoteAuditJson).not.toContain(created.token);
    });

    it("preserves the ephemeral session when the promote transaction fails", async () => {
      const h = createHarness({ failTransaction: true });
      const created = await h.service.createSession({}, ALICE);
      await h.service.sendMessage(created.token, { content: "keep me" }, ALICE);

      await expect(
        h.service.promoteSession(created.token, ALICE),
      ).rejects.toThrow("simulated pg transaction rollback");

      // Session was NOT wiped on transaction rollback
      const snap = h.service.getSession(created.token, ALICE);
      expect(snap.turns).toHaveLength(2);
    });
  });

  describe("controller routing & authz decorator contract", () => {
    it("declares @Controller('agent/ephemeral'), @UseGuards(JwtAuthGuard), @Roles(ADMIN, USER), and NO @WriteGuard", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, EphemeralSessionController),
      ).toBe("agent/ephemeral");
      expect(
        Reflect.getMetadata(GUARDS_METADATA, EphemeralSessionController),
      ).toEqual([JwtAuthGuard]);
      expect(
        Reflect.getMetadata(ROLES_KEY, EphemeralSessionController),
      ).toEqual([UserRole.ADMIN, UserRole.USER]);

      const proto = EphemeralSessionController.prototype as unknown as Record<
        string,
        unknown
      >;
      for (const methodName of [
        "createSession",
        "getSession",
        "sendMessage",
        "promoteSession",
        "wipeSession",
      ]) {
        const fn = proto[methodName] as object;
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, fn)).toBeUndefined();
      }
    });

    it("resolves AiService lazily via ModuleRef and delegates all controller actions end-to-end", async () => {
      const h = createHarness({ aiViaModuleRef: true });
      const created = await h.controller.createSession(
        { title: "Controller E2E", ttlMinutes: 15 },
        ALICE,
      );
      const sent = await h.controller.sendMessage(
        created.token,
        { content: "Hello via controller" },
        ALICE,
      );
      expect(sent.assistantTurn.content).toContain("Hello via controller");

      const snap = h.controller.getSession(created.token, ALICE);
      expect(snap.turns).toHaveLength(2);

      const stats = h.service.getDiagnosticStats();
      expect(stats.activeSessions).toBe(1);
      expect(stats.totalTurnsInMemory).toBe(2);
      expect(JSON.stringify(stats)).not.toContain("Hello via controller");
      expect(JSON.stringify(stats)).not.toContain(created.token);

      const promoted = await h.controller.promoteSession(created.token, ALICE);
      expect(promoted.promotedStepCount).toBe(2);
    });

    it("rejects with structured 503 when default AI route is disabled and cleans up sweep interval on destroy", async () => {
      const h = createHarness({
        storeOptions: { sweepIntervalMs: 50 },
      });
      h.store.onModuleInit();
      h.aiGetActiveRouteMock.mockResolvedValueOnce({
        provider: "disabled",
        model: "",
      });

      const created = await h.service.createSession({}, ALICE);
      await expect(
        h.service.sendMessage(created.token, { content: "ping" }, ALICE),
      ).rejects.toThrow(ServiceUnavailableException);

      h.store.onModuleDestroy();
      expect(h.store.size()).toBe(0);
    });
  });

  describe("Wave 55 hardening: TOCTOU lock, per-user cap, active eviction guard, employee_grant authz & column clipping", () => {
    it("prevents concurrent sendMessage TOCTOU race during async getActiveRoute precheck (200 + 409)", async () => {
      const h = createHarness();
      const created = await h.service.createSession({}, ALICE);

      let resolveRoute!: (route: { provider: string; model: string }) => void;
      h.aiGetActiveRouteMock.mockImplementationOnce(
        () =>
          new Promise<{ provider: string; model: string }>((resolve) => {
            resolveRoute = resolve;
          }),
      );

      const firstCall = h.service.sendMessage(
        created.token,
        { content: "first message" },
        ALICE,
      );

      // Second call arrives while firstCall is still awaiting getActiveRoute
      await expect(
        h.service.sendMessage(
          created.token,
          { content: "concurrent duplicate" },
          ALICE,
        ),
      ).rejects.toThrow(ConflictException);

      resolveRoute({ provider: "openai", model: "gpt-4o-mini" });
      const firstResult = await firstCall;
      expect(firstResult.userTurn.content).toBe("first message");
      expect(h.aiChatMock).toHaveBeenCalledTimes(1);

      // Lock must be released cleanly in finally so subsequent messages succeed
      const nextResult = await h.service.sendMessage(
        created.token,
        { content: "follow up" },
        ALICE,
      );
      expect(nextResult.userTurn.seq).toBe(3);
    });

    it("enforces per-user concurrent ephemeral session cap with 429", async () => {
      const h = createHarness({
        storeOptions: { maxSessions: 50, maxSessionsPerUser: 3 },
      });

      await h.service.createSession({ title: "a1" }, ALICE);
      await h.service.createSession({ title: "a2" }, ALICE);
      await h.service.createSession({ title: "a3" }, ALICE);

      let caught: unknown;
      try {
        await h.service.createSession({ title: "a4" }, ALICE);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );

      // Another user still has their own independent quota
      const bobSession = await h.service.createSession({ title: "b1" }, BOB);
      expect(bobSession.token).toMatch(EPHEMERAL_TOKEN_RE);
    });

    it("skips inFlight and promoting sessions during global LRU eviction (and rejects 429 if all active)", async () => {
      const h = createHarness({
        storeOptions: { maxSessions: 2, maxSessionsPerUser: 10 },
      });

      const bobSession = await h.service.createSession({ title: "bob" }, BOB);
      const aliceIdle = await h.service.createSession(
        { title: "alice-idle" },
        ALICE,
      );

      const bobRecord = h.store.getLive(bobSession.token)!;
      bobRecord.inFlight = true;

      // Global capacity (2) reached: oldest entry is bobSession (inFlight),
      // so eviction MUST skip bobSession and evict aliceIdle instead.
      const aliceNew = await h.service.createSession(
        { title: "alice-new" },
        ALICE,
      );
      expect(h.store.getLive(bobSession.token)).not.toBeNull();
      expect(h.store.getLive(aliceIdle.token)).toBeNull();
      expect(h.store.getLive(aliceNew.token)).not.toBeNull();

      // If ALL sessions are inFlight/promoting, creation rejects with 429 instead of evicting active work
      const aliceNewRecord = h.store.getLive(aliceNew.token)!;
      aliceNewRecord.promoting = true;

      let caught: unknown;
      try {
        await h.service.createSession({ title: "overflow" }, ADMIN);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
      expect(h.store.getLive(bobSession.token)).not.toBeNull();
      expect(h.store.getLive(aliceNew.token)).not.toBeNull();
    });

    it("validates employeeId UUID shape and enforces active employee_grant (or ADMIN) on create and promote", async () => {
      const h = createHarness();
      const employeeUuid = "33333333-3333-4333-8333-333333333333";

      // Non-UUID employeeId rejected with 400
      await expect(
        h.service.createSession({ employeeId: "emp_not_a_uuid" }, ALICE),
      ).rejects.toThrow(BadRequestException);

      // Valid UUID without active employee_grant rejected with 403 for non-ADMIN
      h.db.queryMock.mockResolvedValueOnce([]);
      await expect(
        h.service.createSession({ employeeId: employeeUuid }, ALICE),
      ).rejects.toThrow(ForbiddenException);

      // Grant exists at creation, then revoked before promote -> promote rejects with 403 & clears promoting flag
      h.db.queryMock.mockResolvedValueOnce([{ ok: 1 }]);
      const created = await h.service.createSession(
        { employeeId: employeeUuid },
        ALICE,
      );
      h.db.queryMock.mockResolvedValueOnce([]);
      await expect(
        h.service.promoteSession(created.token, ALICE),
      ).rejects.toThrow(ForbiddenException);
      expect(h.store.getLive(created.token)?.promoting).toBe(false);

      // ADMIN bypasses employee_grant check on both create and promote
      const adminCreated = await h.service.createSession(
        { employeeId: employeeUuid },
        ADMIN,
      );
      const promoted = await h.service.promoteSession(
        adminCreated.token,
        ADMIN,
      );
      expect(promoted.sessionId).toBeTruthy();
    });

    it("clips long provider (>32) and 80-char model names when persisting agent_steps in promoteSession", async () => {
      const h = createHarness();
      const longProvider = "custom-enterprise-provider-name-exceeding-32-chars";
      const longModel =
        "anthropic/claude-3-7-sonnet-20250219-enterprise-extended-thinking-very-long-model-name-80";
      expect(longProvider.length).toBeGreaterThan(32);
      expect(longModel.length).toBeGreaterThan(80);

      h.aiChatMock.mockResolvedValueOnce({
        content: "clipped reply",
        provider: longProvider,
        model: longModel,
        usage: { tokensIn: 20, tokensOut: 10 },
      });

      const created = await h.service.createSession({}, ALICE);
      await h.service.sendMessage(created.token, { content: "hi" }, ALICE);
      await h.service.promoteSession(created.token, ALICE);

      const assistantStep = h.db.savedSteps.find((s) => s.role === "assistant");
      expect(assistantStep).toBeDefined();
      expect(String(assistantStep?.provider).length).toBe(32);
      expect(assistantStep?.provider).toBe(longProvider.slice(0, 32));
      expect(String(assistantStep?.model).length).toBe(64);
      expect(assistantStep?.model).toBe(longModel.slice(0, 64));
    });
  });
});
