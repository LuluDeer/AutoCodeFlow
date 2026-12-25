import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import {
  AgentSessionReferenceService,
  SESSION_REFERENCE_DEFAULT_RECENT_STEPS,
} from "../agent-session-reference.service";
import type { AgentSessionReference } from "../entities/agent-session-reference.entity";
import { SESSION_REFERENCE_MAX_TEXT_LENGTH } from "../session-reference.util";

const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 12,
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

const FROM_SESSION = "11111111-1111-4111-8111-111111111111";
const TO_SESSION = "22222222-2222-4222-8222-222222222222";
const OTHER_SESSION = "33333333-3333-4333-8333-333333333333";

/** 只覆盖本 service 用到的 Repository 面。 */
class InMemoryReferenceRepository {
  rows: AgentSessionReference[] = [];
  private nextId = 1;

  create(values: Partial<AgentSessionReference>): AgentSessionReference {
    return {
      id: values.id ?? `reference-${this.nextId++}`,
      fromSessionId: "",
      toSessionId: "",
      messageSeqs: [],
      snapshotText: "",
      capturedThroughSeq: 0,
      createdBy: null,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, this.nextId)),
      ...values,
    } as AgentSessionReference;
  }

  async save(row: AgentSessionReference): Promise<AgentSessionReference> {
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: Record<string, unknown>;
    order?: Record<string, string>;
  }): Promise<AgentSessionReference[]> {
    const where = options?.where ?? {};
    const rows = this.rows.filter((row) =>
      Object.entries(where).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      ),
    );
    return rows.sort((a, b) => {
      const byCreated = b.createdAt.getTime() - a.createdAt.getTime();
      return byCreated !== 0 ? byCreated : b.id.localeCompare(a.id);
    });
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionReference | null> {
    const rows = await this.find(options);
    return rows[0] ?? null;
  }

  async delete(criteria: { id: string }): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.id !== criteria.id);
    return { affected: before - this.rows.length };
  }
}

/** 只覆盖本 service 用到的 AgentSessionService 面。 */
class FakeAgentSessionService {
  readonly sessions = new Map<string, Record<string, unknown>>();
  readonly steps = new Map<string, AgentStep[]>();
  listStepsCalls: string[] = [];

  seedSession(id: string, patch: Record<string, unknown> = {}): void {
    this.sessions.set(id, {
      id,
      kind: "chat",
      status: "succeeded",
      title: `会话 ${id}`,
      createdBy: "user:alice",
      parentSessionId: null,
      contextJson: null,
      ...patch,
    });
    if (!this.steps.has(id)) this.steps.set(id, []);
  }

  addStep(
    sessionId: string,
    seq: number,
    role: AgentStep["role"],
    content: string | null,
  ): AgentStep {
    const step = {
      id: `step-${sessionId}-${seq}`,
      sessionId,
      seq,
      role,
      content,
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      summary: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    } as AgentStep;
    const rows = this.steps.get(sessionId) ?? [];
    rows.push(step);
    this.steps.set(sessionId, rows);
    return step;
  }

  async findById(id: string): Promise<Record<string, unknown> | null> {
    return this.sessions.get(id) ?? null;
  }

  async listSteps(sessionId: string): Promise<AgentStep[]> {
    this.listStepsCalls.push(sessionId);
    return [...(this.steps.get(sessionId) ?? [])].sort((a, b) => a.seq - b.seq);
  }
}

function setup() {
  const repo = new InMemoryReferenceRepository();
  const sessions = new FakeAgentSessionService();
  sessions.seedSession(FROM_SESSION);
  sessions.seedSession(TO_SESSION);
  sessions.seedSession(OTHER_SESSION);
  const service = new AgentSessionReferenceService(
    repo as never,
    sessions as never,
  );
  return { repo, sessions, service };
}

describe("AgentSessionReferenceService (W20 session-reference slice)", () => {
  describe("create：快照复制与来源存证", () => {
    it("把被引用步骤的正文复制进 snapshotText（只读快照）", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "user", "请分析线上故障");
      sessions.addStep(FROM_SESSION, 2, "assistant", "结论：连接池耗尽");
      sessions.addStep(FROM_SESSION, 3, "tool", "psql 输出");

      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );

      expect(view.snapshotText).toContain("结论：连接池耗尽");
      expect(view.snapshotText).toContain("user: 请分析线上故障");
      expect(view.fromSessionId).toBe(FROM_SESSION);
      expect(view.toSessionId).toBe(TO_SESSION);
      expect(view.createdBy).toBe("user:alice");
    });

    it("messageSeqs 与 capturedThroughSeq 存证：显式 seq 的 max + 升序去重", async () => {
      const { repo, sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "user", "a");
      sessions.addStep(FROM_SESSION, 2, "assistant", "b");
      sessions.addStep(FROM_SESSION, 3, "assistant", "c");
      sessions.addStep(FROM_SESSION, 4, "assistant", "d");

      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION, messageSeqs: [3, 1, 3] },
        ALICE,
      );

      expect(view.messageSeqs).toEqual([1, 3]);
      expect(view.capturedThroughSeq).toBe(3);
      expect(view.snapshotText).toContain("user: a");
      expect(view.snapshotText).toContain("assistant: c");
      expect(view.snapshotText).not.toContain("assistant: b");
      expect(view.snapshotText).not.toContain("assistant: d");
      expect(repo.rows).toHaveLength(1);
      expect(repo.rows[0].capturedThroughSeq).toBe(3);
    });

    it("缺省 messageSeqs 取最近若干条正文，capturedThroughSeq = 源会话当前 max seq", async () => {
      const { sessions, service } = setup();
      for (
        let seq = 1;
        seq <= SESSION_REFERENCE_DEFAULT_RECENT_STEPS + 5;
        seq += 1
      ) {
        sessions.addStep(FROM_SESSION, seq, "assistant", `第 ${seq} 步`);
      }
      sessions.addStep(
        FROM_SESSION,
        SESSION_REFERENCE_DEFAULT_RECENT_STEPS + 6,
        "assistant",
        "   ",
      );

      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );

      expect(view.messageSeqs).toHaveLength(
        SESSION_REFERENCE_DEFAULT_RECENT_STEPS,
      );
      expect(view.messageSeqs[0]).toBe(6);
      expect(view.capturedThroughSeq).toBe(
        SESSION_REFERENCE_DEFAULT_RECENT_STEPS + 6,
      );
    });

    it("快照冻结：创建后源会话再追加步骤，get 仍返回旧快照", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "旧结论");
      const created = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      sessions.addStep(FROM_SESSION, 2, "assistant", "新结论");

      const fetched = await service.get(created.id, ALICE);
      expect(fetched.snapshotText).toBe(created.snapshotText);
      expect(fetched.snapshotText).not.toContain("新结论");
      expect(fetched.messageSeqs).toEqual([1]);
    });

    it("label 写在快照首行且不改快照其余内容", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论正文");
      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION, label: "  线上故障复盘  " },
        ALICE,
      );
      expect(view.snapshotText.startsWith("线上故障复盘\n")).toBe(true);
      expect(view.snapshotText).toContain("assistant: 结论正文");
    });

    it("block 为固定引用块格式 [session-reference:<id>] + 快照正文", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论");
      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      expect(view.block).toBe(
        `[session-reference:${view.id}]\n${view.snapshotText}`,
      );
    });

    it("长会话快照 ≤ 4000 字且 truncated 置真", async () => {
      const { sessions, service } = setup();
      for (let seq = 1; seq <= 30; seq += 1) {
        sessions.addStep(
          FROM_SESSION,
          seq,
          "assistant",
          `段 ${seq} ` + "x".repeat(400),
        );
      }
      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      expect(view.snapshotText.length).toBeLessThanOrEqual(
        SESSION_REFERENCE_MAX_TEXT_LENGTH,
      );
      expect(view.truncated).toBe(true);
    });
  });

  describe("create：权限（越权与不存在同形 404）", () => {
    it("目标会话不属于 viewer ⇒ AGENT_SESSION_NOT_FOUND（404）", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论");
      await expect(
        service.create(TO_SESSION, { fromSessionId: FROM_SESSION }, BOB),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
        status: 404,
      });
    });

    it("源会话不属于 viewer ⇒ 同形 AGENT_SESSION_NOT_FOUND（不泄露存在性）", async () => {
      const { sessions, service } = setup();
      sessions.seedSession(OTHER_SESSION, { createdBy: "user:bob" });
      sessions.addStep(OTHER_SESSION, 1, "assistant", "bob 的结论");
      await expect(
        service.create(TO_SESSION, { fromSessionId: OTHER_SESSION }, ALICE),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    });

    it("两端会话都不存在 ⇒ AGENT_SESSION_NOT_FOUND", async () => {
      const { service } = setup();
      await expect(
        service.create(
          "99999999-9999-4999-8999-999999999999",
          { fromSessionId: FROM_SESSION },
          ALICE,
        ),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    });

    it("ADMIN 可跨用户引用；内部无 viewer 视为可信调用", async () => {
      const { sessions, service } = setup();
      sessions.seedSession(OTHER_SESSION, { createdBy: "user:bob" });
      sessions.addStep(OTHER_SESSION, 1, "assistant", "bob 的结论");
      const byAdmin = await service.create(
        TO_SESSION,
        { fromSessionId: OTHER_SESSION },
        ADMIN,
      );
      expect(byAdmin.createdBy).toBe("user:admin");
      const byInternal = await service.create(
        TO_SESSION,
        { fromSessionId: OTHER_SESSION },
        undefined,
      );
      expect(byInternal.createdBy).toBeNull();
    });
  });

  describe("create：无效 seq 与非法入参", () => {
    it("seq 在源会话中不存在 ⇒ SESSION_REFERENCE_INVALID（400），不静默丢弃", async () => {
      const { repo, sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "只有一步");
      await expect(
        service.create(
          TO_SESSION,
          { fromSessionId: FROM_SESSION, messageSeqs: [1, 99] },
          ALICE,
        ),
      ).rejects.toMatchObject({
        errorCode: "SESSION_REFERENCE_INVALID",
        status: 400,
      });
      expect(repo.rows).toHaveLength(0);
    });

    it("seq 为 0/负数/小数/字符串 ⇒ 400", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "正文");
      for (const bad of [0, -1, 1.5, "1"] as unknown[]) {
        await expect(
          service.create(
            TO_SESSION,
            {
              fromSessionId: FROM_SESSION,
              messageSeqs: [bad] as unknown as number[],
            },
            ALICE,
          ),
        ).rejects.toMatchObject({ errorCode: "SESSION_REFERENCE_INVALID" });
      }
    });

    it("自引用（from == to）⇒ 400", async () => {
      const { service } = setup();
      await expect(
        service.create(TO_SESSION, { fromSessionId: TO_SESSION }, ALICE),
      ).rejects.toMatchObject({ errorCode: "SESSION_REFERENCE_INVALID" });
    });

    it("fromSessionId 为空或源会话无正文 ⇒ 400", async () => {
      const { service } = setup();
      await expect(
        service.create(TO_SESSION, { fromSessionId: "   " }, ALICE),
      ).rejects.toMatchObject({ errorCode: "SESSION_REFERENCE_INVALID" });
      await expect(
        service.create(TO_SESSION, { fromSessionId: FROM_SESSION }, ALICE),
      ).rejects.toMatchObject({ errorCode: "SESSION_REFERENCE_INVALID" });
    });

    it("label 超 200 字 ⇒ 400", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "正文");
      await expect(
        service.create(
          TO_SESSION,
          { fromSessionId: FROM_SESSION, label: "x".repeat(201) },
          ALICE,
        ),
      ).rejects.toMatchObject({ errorCode: "SESSION_REFERENCE_INVALID" });
    });
  });

  describe("list / get / remove", () => {
    it("list 只返回目标会话的引用，createdAt 倒序", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论");
      const first = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      const second = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      await service.create(
        OTHER_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );

      const rows = await service.list(TO_SESSION, ALICE);
      expect(rows.map((row) => row.id)).toEqual([second.id, first.id]);
    });

    it("list 对不可见会话抛 AGENT_SESSION_NOT_FOUND", async () => {
      const { service } = setup();
      await expect(service.list(TO_SESSION, BOB)).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
        status: 404,
      });
    });

    it("get 不存在 ⇒ SESSION_REFERENCE_NOT_FOUND（404）", async () => {
      const { service } = setup();
      await expect(
        service.get("00000000-0000-4000-8000-000000000000", ALICE),
      ).rejects.toMatchObject({
        errorCode: "SESSION_REFERENCE_NOT_FOUND",
        status: 404,
      });
    });

    it("get 越权（BOB 读 ALICE 的引用）⇒ 同形 SESSION_REFERENCE_NOT_FOUND", async () => {
      const { sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论");
      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );
      await expect(service.get(view.id, BOB)).rejects.toMatchObject({
        errorCode: "SESSION_REFERENCE_NOT_FOUND",
      });
    });

    it("remove 删除后 get 404；越权删除同形 404 且不删行", async () => {
      const { repo, sessions, service } = setup();
      sessions.addStep(FROM_SESSION, 1, "assistant", "结论");
      const view = await service.create(
        TO_SESSION,
        { fromSessionId: FROM_SESSION },
        ALICE,
      );

      await expect(service.remove(view.id, BOB)).rejects.toMatchObject({
        errorCode: "SESSION_REFERENCE_NOT_FOUND",
      });
      expect(repo.rows).toHaveLength(1);

      await expect(service.remove(view.id, ALICE)).resolves.toEqual({
        id: view.id,
        deleted: true,
      });
      expect(repo.rows).toHaveLength(0);
      await expect(service.get(view.id, ALICE)).rejects.toMatchObject({
        errorCode: "SESSION_REFERENCE_NOT_FOUND",
      });
    });
  });
});
