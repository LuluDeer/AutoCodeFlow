import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { PrivacyRequest } from "../entities/privacy-request.entity";
import { PrivacyService } from "../privacy.service";

/**
 * W6-9 数据合规导出 / 匿名化删除服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) erasure 双人审批：发起人自批 403，另一名管理员可批；
 *  (b) erasure confirm 串必须逐字等于 \`ERASE <subjectUserId>\`，不匹配 400；
 *  (c) 同一 subject 已有 pending / approved / processing → 409；
 *  (d) export 快照只含白名单字段（无 password / totpSecret / secrets / params），
 *      单条长文本截断，meta.truncated 诚实登记；
 *  (e) erasure 只匿名化目标用户：UPDATE 只命中 subjectUserId，且保留 id、
 *      停用账号、吊销 refresh token、只删 private 域记忆、反馈文本置空。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ADMIN2: AuthUser = {
  id: 9,
  username: "admin2",
  email: "admin2@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const SUBJECT = "2";
const LONG_TEXT = "x".repeat(2500);

function requestRow(over: Partial<PrivacyRequest> = {}): PrivacyRequest {
  return {
    id: "req-1",
    subjectUserId: SUBJECT,
    requestedByUserId: "1",
    type: "erasure",
    status: "pending",
    reason: null,
    result: null,
    approvedByUserId: null,
    approvedAt: null,
    completedAt: null,
    errorMessage: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...over,
  } as PrivacyRequest;
}

/** 内存仓储替身：只实现服务实际用到的方法。 */
function makeRepo(rows: PrivacyRequest[]) {
  const store = new Map(rows.map((r) => [r.id, { ...r }]));
  const repo = {
    findOne: jest.fn(
      async ({
        where,
      }: {
        where: Record<string, unknown> | Record<string, unknown>[];
      }) => {
        const list = Array.isArray(where) ? where : [where];
        for (const cond of list) {
          for (const row of store.values()) {
            if (
              Object.entries(cond).every(
                ([k, v]) =>
                  (row as unknown as Record<string, unknown>)[k] === v,
              )
            ) {
              return { ...row };
            }
          }
        }
        return null;
      },
    ),
    findOneOrFail: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = store.get(where.id);
      if (!row) throw new Error("not found");
      return { ...row };
    }),
    create: jest.fn((data: Partial<PrivacyRequest>) => ({ ...data })),
    insert: jest.fn(async (entity: PrivacyRequest) => {
      store.set(entity.id, { ...entity });
    }),
    update: jest.fn(
      async (
        where: { id: string; status?: string },
        patch: Partial<PrivacyRequest>,
      ) => {
        const row = store.get(where.id);
        if (!row) return { affected: 0 };
        if (where.status && row.status !== where.status) return { affected: 0 };
        store.set(where.id, { ...row, ...patch });
        return { affected: 1 };
      },
    ),
    createQueryBuilder: jest.fn(() => {
      const state: Record<string, unknown> = { params: {} };
      const qb: Record<string, unknown> = {
        where: jest.fn(() => qb),
        andWhere: jest.fn((sql: string, params: Record<string, unknown>) => {
          state.where = sql;
          Object.assign(state.params as object, params);
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        addOrderBy: jest.fn(() => qb),
        skip: jest.fn(() => qb),
        take: jest.fn(() => qb),
        getManyAndCount: jest.fn(async () => [[...store.values()], store.size]),
      };
      return qb;
    }),
    store,
  };
  return repo;
}

/** 数据源替身：按 SQL 内容回答 information_schema 与各业务表查询。 */
function makeDataSource(
  handlers: {
    userRows?: Record<string, unknown>[];
    taskRows?: Record<string, unknown>[];
    sessionRows?: Record<string, unknown>[];
    auditRows?: Record<string, unknown>[];
    memoryRows?: Record<string, unknown>[];
    kbDocRows?: Record<string, unknown>[];
    feedbackColumns?: string[];
    executed?: string[];
  },
  privacyRepo?: { update: (...args: never[]) => Promise<{ affected: number }> },
) {
  const executed = handlers.executed ?? [];
  const columnsByTable: Record<string, string[]> = {
    users: [
      "id",
      "username",
      "email",
      "role",
      "isActive",
      "createdAt",
      "sessionVersion",
      ...(handlers.userRows?.some((r) => "displayName" in r)
        ? ["displayName"]
        : []),
    ],
    memory: [
      "id",
      "content",
      "kind",
      "created_at",
      "owner_user_id",
      "scope",
      "employee_id",
      "thread_id",
      "status",
    ],
    memory_origins: ["id", "memoryId", "sessionId", "sourceType"],
    memory_ingest_exclusions: ["id", "sessionId", "reason", "createdBy"],
    agent_thread: ["id", "user_id", "session_id"],
    agent_sessions: ["id", "createdBy"],
    kb_docs: ["id", "visibility", "ownerUserId", "aclUserIds", "archivedAt"],
    kb_doc_chunks: ["id", "docId", "ordinal", "text"],
    refresh_tokens: ["id", "userId", "revoked"],
    audit_logs: [
      "id",
      "action",
      "resource",
      "resourceId",
      "result",
      "createdAt",
      "userId",
    ],
    agent_feedback: handlers.feedbackColumns ?? [],
    feedback: [],
  };

  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    executed.push(sql.replace(/\s+/g, " ").trim());
    if (sql.includes("information_schema")) {
      const table = String((params ?? [])[0]);
      return (columnsByTable[table] ?? []).map((column) => ({ column }));
    }
    if (sql.includes('FROM "users"')) return handlers.userRows ?? [];
    if (sql.includes('FROM "tasks"')) return handlers.taskRows ?? [];
    if (sql.includes('FROM "agent_sessions"') && sql.startsWith("SELECT"))
      return handlers.sessionRows ?? [];
    if (sql.includes('FROM "audit_logs"')) {
      return sql.includes("COUNT")
        ? [{ count: (handlers.auditRows ?? []).length }]
        : (handlers.auditRows ?? []);
    }
    if (sql.includes('FROM "kb_docs"') && sql.startsWith("SELECT"))
      return handlers.kbDocRows ?? [];
    if (sql.includes('FROM "memory"') && sql.startsWith("SELECT"))
      return handlers.memoryRows ?? [];
    if (sql.includes('FROM "privacy_requests"')) return [];
    if (sql.startsWith("UPDATE") || sql.startsWith("DELETE"))
      return [{ "?column?": 1 }];
    return [];
  });

  const manager = {
    query,
    // 生产里事务内的 update 落到同一张表；替身据此指回内存仓储，
    // 才能验证「erasure 与 completed 同一原子边界」。
    getRepository: () =>
      privacyRepo ?? { update: jest.fn(async () => ({ affected: 1 })) },
  };

  const dataSource = {
    query,
    transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  return { dataSource, executed, query };
}

describe("PrivacyService · W6-9 数据合规导出与匿名化删除", () => {
  it("(a) erasure 自批 → 403 SOD_SELF_APPROVAL_DENIED；另一名管理员可批", async () => {
    const rows = [requestRow({ requestedByUserId: String(ADMIN.id) })];
    const repo = makeRepo(rows);
    const { dataSource } = makeDataSource({});
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(svc.approve(ADMIN, "req-1")).rejects.toMatchObject({
      errorCode: "SOD_SELF_APPROVAL_DENIED",
    });

    const approved = await svc.approve(ADMIN2, "req-1");
    expect(approved.status).toBe("approved");
    expect(approved.approvedByUserId).toBe(String(ADMIN2.id));
  });

  it("(a2) export 允许同一管理员自批（erasure 才强制双人）", async () => {
    const repo = makeRepo([
      requestRow({
        id: "req-e",
        type: "export",
        requestedByUserId: String(ADMIN.id),
      }),
    ]);
    const { dataSource } = makeDataSource({});
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    const approved = await svc.approve(ADMIN, "req-e");
    expect(approved.status).toBe("approved");
  });

  it("(b) erasure confirm 不匹配 → 400，不落库", async () => {
    const repo = makeRepo([]);
    const { dataSource } = makeDataSource({
      userRows: [
        {
          id: 2,
          username: "alice",
          email: "a@x",
          role: "user",
          isActive: true,
          createdAt: "t",
        },
      ],
    });
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(
      svc.create(ADMIN, {
        type: "erasure",
        subjectUserId: SUBJECT,
        confirm: "erase 2",
      }),
    ).rejects.toMatchObject({ errorCode: "PRIVACY_CONFIRM_MISMATCH" });
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("(b2) 普通用户发起 erasure → 403；代他人导出 → 403", async () => {
    const repo = makeRepo([]);
    const { dataSource } = makeDataSource({});
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(
      svc.create(ALICE, {
        type: "erasure",
        subjectUserId: SUBJECT,
        confirm: `ERASE ${SUBJECT}`,
      }),
    ).rejects.toMatchObject({ errorCode: "PRIVACY_FORBIDDEN" });
    await expect(
      svc.create(ALICE, { type: "export", subjectUserId: "99" }),
    ).rejects.toMatchObject({ errorCode: "PRIVACY_FORBIDDEN" });
  });

  it("(c) 同一 subject 已有在途请求 → 409 PRIVACY_DUPLICATE_PENDING", async () => {
    const repo = makeRepo([requestRow({ status: "approved" })]);
    const { dataSource } = makeDataSource({
      userRows: [
        {
          id: 2,
          username: "alice",
          email: "a@x",
          role: "user",
          isActive: true,
          createdAt: "t",
        },
      ],
    });
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(
      svc.create(ALICE, { type: "export", subjectUserId: SUBJECT }),
    ).rejects.toMatchObject({ errorCode: "PRIVACY_DUPLICATE_PENDING" });
  });

  it("(d) export 快照只含白名单字段、长文本截断、meta 诚实", async () => {
    const repo = makeRepo([
      requestRow({
        id: "req-x",
        type: "export",
        status: "approved",
        subjectUserId: SUBJECT,
      }),
    ]);
    const { dataSource } = makeDataSource({
      userRows: [
        {
          id: 2,
          username: "alice",
          email: "alice@x",
          email_hash: "should-not-leak",
          role: "user",
          isActive: true,
          createdAt: "2026-01-01T00:00:00Z",
          displayName: "Alice",
        },
      ],
      taskRows: [
        {
          id: "t-1",
          name: "nightly",
          description: LONG_TEXT,
          status: "active",
          runtime: "python",
          projectId: null,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
          secrets: { token: "leak" },
          params: { p: 1 },
        },
      ],
    });
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    const done = await svc.execute(ADMIN, "req-x");
    expect(done.status).toBe("completed");
    // 快照可能接近 5MB，不随 execute 响应回传：从详情读回（前端同一路径）。
    const detail = await svc.get(ADMIN, "req-x");
    const payload = detail.result as Record<string, unknown>;
    const subject = payload.subject as Record<string, unknown>;
    const tasks = payload.tasks as Record<string, unknown>[];

    expect(subject).not.toHaveProperty("password");
    expect(subject).not.toHaveProperty("totpSecret");
    expect(subject).not.toHaveProperty("email_hash");
    expect(tasks[0]).not.toHaveProperty("secrets");
    expect(tasks[0]).not.toHaveProperty("params");
    expect(String(tasks[0].description).endsWith("[truncated]")).toBe(true);
    expect(String(tasks[0].description).length).toBeLessThan(LONG_TEXT.length);
    expect((payload.meta as Record<string, unknown>).truncated).toBe(false);
  });

  it("(e) erasure 只匿名化目标用户：UPDATE 只命中 subject，保留 id / 停用 / 吊销 token / 只删 private 记忆", async () => {
    const repo = makeRepo([
      requestRow({
        id: "req-2",
        type: "erasure",
        status: "approved",
        subjectUserId: SUBJECT,
      }),
    ]);
    const { dataSource, executed } = makeDataSource(
      {
        userRows: [
          {
            id: 2,
            username: "alice",
            email: "alice@x",
            role: "user",
            isActive: true,
            createdAt: "t",
            displayName: "Alice",
          },
        ],
        feedbackColumns: ["id", "userId", "comment", "createdAt"],
        memoryRows: [],
      },
      repo as never,
    );
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    const done = await svc.execute(ADMIN, "req-2");
    expect(done.status).toBe("completed");
    const detail = await svc.get(ADMIN, "req-2");
    const summary = detail.result as Record<string, unknown>;
    const userUpdate = executed.find((sql) =>
      sql.startsWith('UPDATE "users"'),
    )!;
    expect(userUpdate).toBeTruthy();
    expect(userUpdate).toContain('"email" = $2');
    expect(userUpdate).toContain('"isActive" = false');
    expect(userUpdate).toContain("sessionVersion");
    // 关键：WHERE 只按目标 id 收口，不出现别的用户 id，也不删行。
    expect(userUpdate).toContain('WHERE "id" = $1');
    expect(userUpdate).not.toContain("DELETE");

    const resetTx = executed.find((sql) =>
      sql.startsWith('UPDATE "refresh_tokens"'),
    )!;
    expect(resetTx).toContain('"userId" = $1');

    const memDelete = executed.find((sql) =>
      sql.startsWith('DELETE FROM "memory"'),
    )!;
    expect(memDelete).toContain("\"scope\" = 'private'");

    const feedback = executed.find((sql) =>
      sql.startsWith('UPDATE "agent_feedback"'),
    )!;
    expect(feedback).toContain("\"comment\" = ''");

    // 审计事实只清点、绝不改写（append-only）。
    expect(executed.some((sql) => sql.startsWith('UPDATE "audit_logs"'))).toBe(
      false,
    );
    expect(
      executed.some((sql) => sql.startsWith('DELETE FROM "audit_logs"')),
    ).toBe(false);
    expect(summary.auditRowsRetained).toBe(0);
    expect((summary.anonymized as Record<string, unknown>).email).toBe(
      "anonymized-2@anonymized.invalid",
    );
  });

  it("(h) erasure 补齐记忆/血缘/知识清理：private+task 硬删、共享记忆归档、origins/exclusions 清理、私有文档硬删+分块清空、共享文档归档", async () => {
    const repo = makeRepo([
      requestRow({
        id: "req-3",
        type: "erasure",
        status: "approved",
        subjectUserId: SUBJECT,
      }),
    ]);
    const { dataSource, executed } = makeDataSource(
      {
        userRows: [
          {
            id: 2,
            username: "alice",
            email: "alice@x",
            role: "user",
            isActive: true,
            createdAt: "t",
          },
        ],
        sessionRows: [{ id: "sess-1" }],
        kbDocRows: [
          { id: "doc-private", visibility: "private", ownerUserId: 2 },
          { id: "doc-shared", visibility: "project", ownerUserId: 2 },
        ],
      },
      repo as never,
    );
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    const done = await svc.execute(ADMIN, "req-3");
    expect(done.status).toBe("completed");
    const detail = await svc.get(ADMIN, "req-3");
    const summary = detail.result as Record<string, unknown>;

    // 记忆：private 硬删、task 按线程归属硬删、role/team 归档。
    const memPrivateDelete = executed.find(
      (sql) =>
        sql.startsWith('DELETE FROM "memory"') && sql.includes("'private'"),
    )!;
    expect(memPrivateDelete).toBeTruthy();
    const memTaskDelete = executed.find(
      (sql) => sql.startsWith('DELETE FROM "memory"') && sql.includes("'task'"),
    )!;
    expect(memTaskDelete).toContain('FROM "agent_thread"');
    const memArchive = executed.find((sql) =>
      sql.startsWith('UPDATE "memory"'),
    )!;
    expect(memArchive).toContain("'role'");
    expect(memArchive).toContain("'team'");

    // 血缘 / 摄入排除按主体会话清理。
    expect(
      executed.some((sql) => sql.startsWith('DELETE FROM "memory_origins"')),
    ).toBe(true);
    expect(
      executed.some((sql) =>
        sql.startsWith('DELETE FROM "memory_ingest_exclusions"'),
      ),
    ).toBe(true);

    // 知识：私有文档硬删 + 分块清空；共享文档归档 + 分块清空。
    const docDelete = executed.find((sql) =>
      sql.startsWith('DELETE FROM "kb_docs"'),
    )!;
    expect(docDelete).toBeTruthy();
    const docArchive = executed.find((sql) =>
      sql.startsWith('UPDATE "kb_docs"'),
    )!;
    expect(docArchive).toContain('"archivedAt" = now()');
    const chunkDeletes = executed.filter((sql) =>
      sql.startsWith('DELETE FROM "kb_doc_chunks"'),
    );
    expect(chunkDeletes.length).toBe(2);

    expect(summary.deletedPrivateMemories).toBe(1);
    expect(summary.deletedTaskMemories).toBe(1);
    expect(summary.archivedSharedMemories).toBe(1);
    expect(summary.deletedMemoryOrigins).toBe(1);
    expect(summary.deletedIngestExclusions).toBe(1);
    expect(summary.purgedPrivateKbDocs).toBe(1);
    expect(summary.archivedSharedKbDocs).toBe(1);
    expect(summary.clearedKbChunks).toBe(2);
  });

  it("(f) execute 非 approved → 409；下载非 completed 导出 → 409", async () => {
    const repo = makeRepo([
      requestRow({ id: "req-p", type: "export", status: "pending" }),
      requestRow({ id: "req-a", type: "export", status: "approved" }),
    ]);
    const { dataSource } = makeDataSource({});
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(svc.execute(ADMIN, "req-p")).rejects.toMatchObject({
      errorCode: "PRIVACY_INVALID_STATE",
    });
    await expect(svc.download(ADMIN, "req-a")).rejects.toMatchObject({
      errorCode: "PRIVACY_INVALID_STATE",
    });
  });

  it("(g) 越权读他人请求 → 404（不暴露存在性）", async () => {
    const repo = makeRepo([
      requestRow({ id: "req-o", requestedByUserId: "77", subjectUserId: "77" }),
    ]);
    const { dataSource } = makeDataSource({});
    const svc = new PrivacyService(repo as never, dataSource as never, null);

    await expect(svc.get(ALICE, "req-o")).rejects.toMatchObject({
      errorCode: "PRIVACY_NOT_FOUND",
    });
    const asAdmin = await svc.get(ADMIN, "req-o");
    expect(asAdmin.id).toBe("req-o");
  });
});
