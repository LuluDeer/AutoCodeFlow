import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { SessionTelemetryEvent } from "../entities/session-telemetry-event.entity";
import { SessionTelemetryService } from "../session-telemetry.service";
import { TELEMETRY_MAX_BYTES } from "../session-telemetry.util";

const SID = "11111111-1111-4111-8111-111111111111";

const alice: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const bob: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

class InMemoryTelemetryRepository {
  rows: SessionTelemetryEvent[] = [];
  private seq = 0;
  saveError: Error | null = null;

  create(input: Partial<SessionTelemetryEvent>): SessionTelemetryEvent {
    return { ...input } as SessionTelemetryEvent;
  }

  async save(row: SessionTelemetryEvent): Promise<SessionTelemetryEvent> {
    if (this.saveError) throw this.saveError;
    this.seq += 1;
    if (!row.id)
      row.id = `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`;
    if (!row.createdAt) row.createdAt = new Date(1_700_000_000_000 + this.seq);
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: { sessionId?: string };
    order?: unknown;
    take?: number;
    select?: string[];
  }): Promise<SessionTelemetryEvent[]> {
    const sid = options?.where?.sessionId;
    let out = this.rows.filter(
      (row) => sid === undefined || row.sessionId === sid,
    );
    out = out
      .slice()
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    if (options?.take !== undefined) out = out.slice(0, options.take);
    return out;
  }

  async delete(ids: string[]): Promise<void> {
    const doomed = new Set(ids);
    this.rows = this.rows.filter((row) => !doomed.has(row.id));
  }
}

function buildService(initialSharing?: string) {
  const repo = new InMemoryTelemetryRepository();
  const session = { id: SID, createdBy: "user:alice" };
  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (id === SID) return session;
      throw new Error(`no session: ${id}`);
    }),
  };
  const config = {
    get: jest.fn(() => initialSharing),
  };
  const service = new SessionTelemetryService(
    repo as unknown as Repository<SessionTelemetryEvent>,
    sessions as unknown as AgentSessionService,
    config as never,
  );
  return { service, repo, sessions, config };
}

describe("SessionTelemetryService · sharing 三态", () => {
  it("默认 disabled：record 直接丢弃 accepted=false，不落库", async () => {
    const { service, repo } = buildService();
    const result = await service.record(
      SID,
      { kind: "session.started", payload: { a: 1 } },
      alice,
    );
    expect(result).toEqual({
      accepted: false,
      id: null,
      reason: "sharing-disabled",
    });
    expect(repo.rows).toHaveLength(0);
  });

  it("环境变量读取：config.get 返回 feedback-only 时为该档", () => {
    const { service } = buildService("feedback-only");
    const settings = service.getSettings();
    expect(settings.sharing).toBe("feedback-only");
    expect(settings.source).toBe("environment");
    expect(settings.allowedKinds).toEqual([
      "feedback.rating",
      "feedback.comment",
      "quality.signal",
    ]);
  });

  it("setSharing 后 runtime 覆盖生效；非法取值抛 SESSION_TELEMETRY_INVALID_SHARING", () => {
    const { service } = buildService();
    expect(service.setSharing("full").sharing).toBe("full");
    expect(service.getSettings().source).toBe("runtime");

    expect(() => service.setSharing("everything")).toThrow(
      "会话遥测共享级别无效",
    );
    try {
      service.setSharing("everything");
    } catch (error) {
      expect((error as { errorCode?: string }).errorCode).toBe(
        "SESSION_TELEMETRY_INVALID_SHARING",
      );
    }
  });
});

describe("SessionTelemetryService · record 白名单与脱敏", () => {
  it("full 档下写入成功，行 payload 无原文且已打码", async () => {
    const { service, repo } = buildService("full");
    const raw = {
      message: "Authorization: Bearer super-secret-token-12345",
      apiKey: "plain-value",
      nested: { note: "apiKey=sk-1234567890abcdef" },
    };
    const result = await service.record(
      SID,
      {
        kind: "session.started",
        payload: raw,
        occurredAt: "2026-12-25T00:00:00.000Z",
      },
      alice,
    );

    expect(result.accepted).toBe(true);
    expect(result.id).toBeTruthy();
    expect(repo.rows).toHaveLength(1);
    const row = repo.rows[0];
    expect(row.sessionId).toBe(SID);
    expect(row.kind).toBe("session.started");
    expect(row.occurredAt).toEqual(new Date("2026-12-25T00:00:00.000Z"));
    const json = JSON.stringify(row.payload);
    expect(json).not.toContain("super-secret-token-12345");
    expect(json).not.toContain("sk-1234567890abcdef");
    expect(json).not.toContain("plain-value");
    expect(row.payload.apiKey).toBe("[REDACTED]");
    expect(row.sizeBytes).toBeGreaterThan(0);
    expect(row.sizeBytes).toBe(
      Buffer.byteLength(JSON.stringify(row.payload), "utf8"),
    );
  });

  it("kind 不在白名单 → accepted=false（kind-not-allowed），不落库", async () => {
    const { service, repo } = buildService("full");
    const result = await service.record(
      SID,
      { kind: "not.a.kind", payload: {} },
      alice,
    );
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("kind-not-allowed");
    expect(repo.rows).toHaveLength(0);
  });

  it("feedback-only 档放行 feedback.*，拒 session.started", async () => {
    const { service, repo } = buildService("feedback-only");
    const denied = await service.record(
      SID,
      { kind: "session.started", payload: {} },
      alice,
    );
    expect(denied.accepted).toBe(false);

    const ok = await service.record(
      SID,
      { kind: "feedback.rating", payload: { rating: 5 } },
      alice,
    );
    expect(ok.accepted).toBe(true);
    expect(repo.rows).toHaveLength(1);
  });

  it("fail-closed：脱敏失败（抛错 getter）→ accepted=false，绝不写原文", async () => {
    const { service, repo } = buildService("full");
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "secretText", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("boom");
      },
    });
    const result = await service.record(
      SID,
      { kind: "session.started", payload: hostile },
      alice,
    );
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("sanitize-failed");
    expect(repo.rows).toHaveLength(0);
  });

  it("单条 payload 超过 4MB → accepted=false（payload-too-large），不落库", async () => {
    const { service, repo } = buildService("full");
    const chunk = "z".repeat(4_000);
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 5; i += 1) {
      big[`bucket${i}`] = Array.from({ length: 200 }, () => ({ t: chunk }));
    }
    expect(Buffer.byteLength(JSON.stringify(big), "utf8")).toBeGreaterThan(
      TELEMETRY_MAX_BYTES,
    );
    const result = await service.record(
      SID,
      { kind: "session.started", payload: big },
      alice,
    );
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("payload-too-large");
    expect(repo.rows).toHaveLength(0);
  });

  it("持久化失败 → accepted=false（persist-failed），不抛出", async () => {
    const { service, repo } = buildService("full");
    repo.saveError = new Error("db down");
    const result = await service.record(
      SID,
      { kind: "session.started", payload: { a: 1 } },
      alice,
    );
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("persist-failed");
  });
});

describe("SessionTelemetryService · 4MB 会话级预算", () => {
  it("超出预算时丢掉最旧的记录，新记录保留", async () => {
    const { service, repo } = buildService("full");
    repo.rows.push({
      id: "old-row",
      sessionId: SID,
      kind: "session.started",
      payload: {},
      occurredAt: null,
      createdAt: new Date(1_699_000_000_000),
      sizeBytes: TELEMETRY_MAX_BYTES - 1,
    });
    const result = await service.record(
      SID,
      { kind: "session.started", payload: { a: 1 } },
      alice,
    );
    expect(result.accepted).toBe(true);
    expect(repo.rows.map((row) => row.id)).not.toContain("old-row");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].id).toBe(result.id);
  });
});

describe("SessionTelemetryService · 访问控制与预览", () => {
  it("本人会话可 list/preview；他人会话同形 AGENT_SESSION_NOT_FOUND", async () => {
    const { service } = buildService("full");
    await service.record(
      SID,
      { kind: "feedback.rating", payload: { rating: 4 } },
      alice,
    );
    const listed = await service.list(SID, alice);
    expect(listed).toHaveLength(1);
    const preview = await service.preview(SID, alice);
    expect(preview.total).toBe(1);
    expect(preview.items[0].kind).toBe("feedback.rating");

    await expect(service.list(SID, bob)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    await expect(service.preview(SID, bob)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    await expect(
      service.record(SID, { kind: "feedback.rating", payload: {} }, bob),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });

  it("preview 读面再走一次脱敏瀑布（历史原文也被打码）", async () => {
    const { service, repo } = buildService("full");
    repo.rows.push({
      id: "raw-row",
      sessionId: SID,
      kind: "feedback.rating",
      payload: { note: "token=leaked-123" },
      occurredAt: null,
      createdAt: new Date(1_700_000_000_000),
      sizeBytes: 100,
    });
    const preview = await service.preview(SID, alice);
    expect(JSON.stringify(preview)).not.toContain("leaked-123");
    expect(JSON.stringify(preview)).toContain("[REDACTED]");
  });
});
