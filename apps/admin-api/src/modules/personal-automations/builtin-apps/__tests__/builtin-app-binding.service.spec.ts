import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { BuiltinAppBindingService } from "../builtin-app-binding.service";
import type { BuiltinAppOperation } from "../entities/builtin-app-operation.entity";

/**
 * Wave 60（R16 净室借鉴）：内置 App 绑定控制面单测（内存替身，未接真 PG / Nest）。
 *
 * 覆盖：
 *  (1) applied：revision 0 -> 1、回执带 activeScheduleCount、审计一次；
 *  (2) 幂等重放：同 operationId 同内容 -> 同一回执 + replayed，不二次写；
 *  (3) 同 operationId 异内容 -> invalid/operation_id_conflict；
 *  (4) revision 过期 / 超前 -> conflict 并回吐 currentRevision；
 *  (5) 会话越权 / 不存在 -> missing/session_not_found；
 *  (6) 严格 schema：夹带 owner/agent/session/chat -> invalid/undeclared_field；
 *  (7) 并发：同内容并发只写一次；同 revision 并发只有一个 applied；
 *  (8) listBindings 按 appId 取最高 applied revision。
 */

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const APP_ID = "employee-session-scheduler";
const CAP_CREATE = "employee_session_schedule.create";
const CAP_LIST = "employee_session_schedule.list";
const NOW = new Date("2026-12-30T08:00:00.000Z");

function matches(
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(where ?? {}).every(
    ([key, value]) => value === undefined || row[key] === value,
  );
}

function makeOperationsRepo() {
  const rows: BuiltinAppOperation[] = [];
  const clone = (row: BuiltinAppOperation): BuiltinAppOperation => ({
    ...row,
    receipt: { ...row.receipt },
  });
  const repo: any = {
    rows,
    findOne: jest.fn(async ({ where, order }: any = {}) => {
      let found = rows.filter((row) => matches(where ?? {}, row as any));
      if (order?.revision === "DESC") {
        found = [...found].sort((a, b) => b.revision - a.revision);
      }
      return found[0] ? clone(found[0]) : null;
    }),
    find: jest.fn(async ({ where, order }: any = {}) => {
      let found = rows.filter((row) => matches(where ?? {}, row as any));
      if (order?.revision === "DESC") {
        found = [...found].sort((a, b) => b.revision - a.revision);
      }
      return found.map(clone);
    }),
    insert: jest.fn(async (row: any) => {
      if (rows.some((r) => r.operationId === row.operationId)) {
        throw Object.assign(new Error("duplicate operation_id"), {
          code: "23505",
        });
      }
      if (
        row.resultStatus === "applied" &&
        rows.some(
          (r) =>
            r.resultStatus === "applied" &&
            r.subjectKey === row.subjectKey &&
            r.appId === row.appId &&
            r.revision === row.revision,
        )
      ) {
        throw Object.assign(new Error("duplicate applied revision"), {
          code: "23505",
        });
      }
      rows.push({ ...row, receipt: { ...row.receipt } });
    }),
  };
  return repo;
}

function makeService(
  opts: {
    allowed?: Array<{ id: string; user: number }>;
    activeSchedules?: number;
    audit?: { log: jest.Mock };
  } = {},
) {
  const repo = makeOperationsRepo();
  const allowed = opts.allowed ?? [
    { id: SESSION_ID, user: ALICE.id },
    { id: SESSION_2, user: ALICE.id },
    { id: SESSION_ID, user: BOB.id },
  ];
  const employeeSessions = {
    listForSession: jest.fn(async ({ sessionId, user }: any) => {
      const hit = allowed.find(
        (item) => item.id === sessionId && item.user === user.id,
      );
      if (!hit) throw new Error("not found or not owned");
      return { items: [], total: opts.activeSchedules ?? 3 };
    }),
  } as any;
  const audit = opts.audit ?? { log: jest.fn(async () => undefined) };
  const moduleRef = { get: jest.fn(() => audit) } as any;
  const service = new BuiltinAppBindingService(
    repo as any,
    employeeSessions as any,
    moduleRef,
  );
  return { service, repo, employeeSessions, audit };
}

function request(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    operationId: "op-00000001",
    revision: 0,
    appId: APP_ID,
    sessionId: SESSION_ID,
    capabilities: [CAP_LIST, CAP_CREATE],
    ...overrides,
  };
}

describe("BuiltinAppBindingService", () => {
  it("applied：revision 0 -> 1，回执排序去重能力面并带 activeScheduleCount，审计一次", async () => {
    const { service, repo, audit } = makeService({ activeSchedules: 3 });
    const receipt = await service.applyBinding(ALICE, request(), NOW);

    expect(receipt.status).toBe("applied");
    expect(receipt.operationId).toBe("op-00000001");
    expect(receipt.appId).toBe(APP_ID);
    expect(receipt.sessionId).toBe(SESSION_ID);
    expect(receipt.capabilities).toEqual([CAP_CREATE, CAP_LIST]);
    expect(receipt.revision).toBe(1);
    expect(receipt.currentRevision).toBe(0);
    expect(receipt.appliedAt).toBe(NOW.toISOString());
    expect(receipt.activeScheduleCount).toBe(3);
    expect(receipt.replayed).toBe(false);
    expect(receipt.reasonCode).toBeNull();

    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].resultStatus).toBe("applied");
    expect(repo.rows[0].subjectKey).toBe("user:2");
    expect(repo.rows[0].requestDigest).toMatch(/^[0-9a-f]{64}$/);

    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "builtin_app.binding.apply",
        resource: "builtin_app_binding",
        resourceId: "op-00000001",
        userId: ALICE.id,
        username: ALICE.username,
      }),
    );
  });

  it("幂等重放：同 operationId 同内容（能力顺序不同也算同内容）回放同一回执且不二次写", async () => {
    const { service, repo, audit } = makeService();
    const first = await service.applyBinding(ALICE, request(), NOW);
    const second = await service.applyBinding(
      ALICE,
      request({ capabilities: [CAP_CREATE, CAP_LIST] }),
      new Date(NOW.getTime() + 60_000),
    );

    expect(first.status).toBe("applied");
    expect(second.status).toBe("applied");
    expect(second.replayed).toBe(true);
    expect(second.revision).toBe(first.revision);
    expect(second.appliedAt).toBe(first.appliedAt);
    expect(second.capabilities).toEqual(first.capabilities);
    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("同 operationId 异内容 -> invalid/operation_id_conflict，不产生第二次变更", async () => {
    const { service, repo } = makeService();
    await service.applyBinding(ALICE, request(), NOW);
    const conflict = await service.applyBinding(
      ALICE,
      request({ capabilities: [CAP_CREATE] }),
      NOW,
    );

    expect(conflict.status).toBe("invalid");
    expect(conflict.reasonCode).toBe("operation_id_conflict");
    expect(conflict.replayed).toBe(false);
    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(repo.rows).toHaveLength(1);
  });

  it("revision 过期 -> conflict 并回吐 currentRevision；超前同样 conflict", async () => {
    const { service, repo } = makeService();
    await service.applyBinding(ALICE, request(), NOW);

    const stale = await service.applyBinding(
      ALICE,
      request({ operationId: "op-00000002", revision: 0 }),
      NOW,
    );
    expect(stale.status).toBe("conflict");
    expect(stale.reasonCode).toBe("revision_conflict");
    expect(stale.revision).toBe(0);
    expect(stale.currentRevision).toBe(1);

    const ahead = await service.applyBinding(
      ALICE,
      request({ operationId: "op-00000003", revision: 5 }),
      NOW,
    );
    expect(ahead.status).toBe("conflict");
    expect(ahead.currentRevision).toBe(1);

    // 冲突回执落账本但不带 applied，不推进 revision。
    expect(
      repo.rows.filter((row) => row.resultStatus === "applied"),
    ).toHaveLength(1);
  });

  it("会话越权 / 不存在 -> missing/session_not_found（跨用户同形）", async () => {
    const { service, employeeSessions } = makeService({ allowed: [] });
    const missing = await service.applyBinding(ALICE, request(), NOW);
    expect(missing.status).toBe("missing");
    expect(missing.reasonCode).toBe("session_not_found");
    expect(missing.revision).toBe(0);
    expect(missing.currentRevision).toBe(0);

    // 跨用户：会话归 ALICE，BOB 绑同一条 -> 与不存在同形 missing。
    const other = makeService({
      allowed: [{ id: SESSION_ID, user: ALICE.id }],
    });
    const crossUser = await other.service.applyBinding(
      BOB,
      request({ operationId: "op-0000000b", sessionId: SESSION_ID }),
      NOW,
    );
    expect(crossUser.status).toBe("missing");
    expect(crossUser.reasonCode).toBe("session_not_found");
    expect(employeeSessions.listForSession).toHaveBeenCalledTimes(1);
    expect(other.employeeSessions.listForSession).toHaveBeenCalledTimes(1);
  });

  it("严格 schema：夹带 owner / agent / session / chat 未声明字段 -> invalid/undeclared_field", async () => {
    const { service, repo } = makeService();
    for (const field of ["owner", "agent", "session", "chat"]) {
      const receipt = await service.applyBinding(
        ALICE,
        request({ operationId: `op-smuggle-${field}`, [field]: "x" }),
        NOW,
      );
      expect(receipt.status).toBe("invalid");
      expect(receipt.reasonCode).toBe("undeclared_field");
      expect(receipt.detail).toBe(`field:${field}`);
    }
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("严格 schema：未知 App / 未知能力 / 重复能力 / 非法 revision / 非法会话 -> invalid", async () => {
    const { service } = makeService();
    const cases: Array<[Record<string, unknown>, string]> = [
      [request({ appId: "no-such-app" }), "unknown_app"],
      [
        request({ capabilities: ["employee_session_schedule.drop"] }),
        "unknown_capability",
      ],
      [
        request({ capabilities: [CAP_CREATE, CAP_CREATE] }),
        "duplicate_capability",
      ],
      [request({ revision: -1 }), "invalid_revision"],
      [request({ revision: 1.5 }), "invalid_revision"],
      [request({ sessionId: "not-a-uuid" }), "invalid_session_id"],
      [request({ operationId: "bad id!" }), "invalid_operation_id"],
    ];
    for (const [body, reasonCode] of cases) {
      const receipt = await service.applyBinding(ALICE, body, NOW);
      expect(receipt.status).toBe("invalid");
      expect(receipt.reasonCode).toBe(reasonCode);
    }
    const notObject = await service.applyBinding(ALICE, ["x"], NOW);
    expect(notObject.status).toBe("invalid");
    expect(notObject.reasonCode).toBe("body_not_object");
  });

  it("并发同 operationId 同内容：只写一次，两方都拿到 applied（一方 replayed）", async () => {
    const { service, repo } = makeService();
    const [a, b] = await Promise.all([
      service.applyBinding(ALICE, request(), NOW),
      service.applyBinding(ALICE, request(), NOW),
    ]);
    expect([a.status, b.status]).toEqual(["applied", "applied"]);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(repo.rows.filter((r) => r.resultStatus === "applied")).toHaveLength(
      1,
    );
  });

  it("并发同 revision 不同 operationId：串行化后只有一个 applied，另一个 conflict", async () => {
    const { service, repo } = makeService();
    const [a, b] = await Promise.all([
      service.applyBinding(ALICE, request({ operationId: "op-conc-a" }), NOW),
      service.applyBinding(ALICE, request({ operationId: "op-conc-b" }), NOW),
    ]);
    expect([a.status, b.status].sort()).toEqual(["applied", "conflict"]);
    expect(repo.rows.filter((r) => r.resultStatus === "applied")).toHaveLength(
      1,
    );
  });

  it("listBindings 按 appId 取最高 applied revision（冲突/缺失记录不计入）", async () => {
    const { service } = makeService();
    await service.applyBinding(ALICE, request(), NOW);
    await service.applyBinding(
      ALICE,
      request({
        operationId: "op-00000002",
        revision: 1,
        capabilities: [CAP_CREATE],
      }),
      NOW,
    );
    await service.applyBinding(
      ALICE,
      request({ operationId: "op-00000003", revision: 1 }),
      NOW,
    );

    const list = await service.listBindings(ALICE);
    expect(list.total).toBe(1);
    expect(list.items[0].appId).toBe(APP_ID);
    expect(list.items[0].revision).toBe(2);
    expect(list.items[0].capabilities).toEqual([CAP_CREATE]);
    expect(await service.listBindings(BOB)).toEqual({ items: [], total: 0 });
  });

  it("审计失败不阻断 applied（fail-open 仅 warn）", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    };
    const { service, repo } = makeService({ audit });
    const receipt = await service.applyBinding(ALICE, request(), NOW);
    expect(receipt.status).toBe("applied");
    expect(repo.insert).toHaveBeenCalledTimes(1);
  });

  it("getManifest 返回清单版本与内置工具条目", () => {
    const { service } = makeService();
    const view = service.getManifest();
    expect(view.manifestVersion.length).toBeGreaterThan(0);
    expect(view.apps.map((app) => app.id)).toContain(APP_ID);
    expect(view.apps[0].origin).toBe("builtin");
    expect(view.apps[0].uninstallable).toBe(false);
  });
});
