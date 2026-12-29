import { randomUUID } from "node:crypto";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  closureRetainedItemNames,
  closureStepsFor,
  markClosureStepDone,
  markClosureStepFailed,
  nextClosureStep,
  normalizeClosureCheckpoints,
} from "../closure-checkpoint";
import { ClosureOperationService } from "../closure-operation.service";
import type { ClosureOperation } from "../closure-operation.entity";
import {
  buildClosureDeleteSql,
  closurePurgeTargetsFor,
  isValidClosureSubjectKey,
} from "../closure-purge-plan";

/**
 * Wave 60 / R16 净室借鉴：受控数据导出/销毁（closure）单测（内存替身 repo + query）。
 *
 * 覆盖：ADMIN 门控、idempotencyKey 幂等/异内容拒绝、同主体进行中/已关闭拒绝、
 * backup → purge → verify → finalize 全链、保留项固定项名上报、子表连带清理、
 * 失败恢复不重复删除/不重复计数、首份备份不覆盖、verify 残留重开 purge 后收敛、
 * export 只计数不删除、代际防呆。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const REGULAR: AuthUser = {
  ...ADMIN,
  id: 2,
  username: "alice",
  role: UserRole.USER,
};

const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const TASK_A = "33333333-3333-4333-8333-333333333333";
const TASK_B = "44444444-4444-4444-8444-444444444444";

interface MemoryRow {
  id: string;
  owner_user_id?: number | null;
  employee_id?: string | null;
}
interface KbDocRow {
  id: string;
  ownerUserId?: number | null;
}
interface TaskExecRow {
  id: string;
  taskId?: string | null;
}
interface Tables {
  memory: MemoryRow[];
  memory_origins: Array<{ memoryId: string }>;
  kb_docs: KbDocRow[];
  kb_doc_chunks: Array<{ docId: string }>;
  task_executions: TaskExecRow[];
  audit_logs: Array<{ id: string; userId?: number | null }>;
}

function makeTables(): Tables {
  return {
    memory: [
      { id: "m1", owner_user_id: 42, employee_id: EMP_A },
      { id: "m2", owner_user_id: 7, employee_id: EMP_B },
    ],
    memory_origins: [{ memoryId: "m1" }, { memoryId: "m2" }],
    kb_docs: [
      { id: "d1", ownerUserId: 42 },
      { id: "d2", ownerUserId: 7 },
    ],
    kb_doc_chunks: [{ docId: "d1" }, { docId: "d2" }],
    task_executions: [
      { id: "te1", taskId: TASK_A },
      { id: "te2", taskId: TASK_B },
    ],
    audit_logs: [
      { id: "a1", userId: 42 },
      { id: "a2", userId: 7 },
    ],
  };
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (
      expected &&
      typeof expected === "object" &&
      (expected as { type?: string }).type === "isNull"
    ) {
      return row[key] === null || row[key] === undefined;
    }
    return row[key] === expected;
  });
}

class FakeRepo {
  rows: ClosureOperation[] = [];

  async findOne(opts: {
    where: Record<string, unknown>;
  }): Promise<ClosureOperation | null> {
    const hit = this.rows.find((r) =>
      matchesWhere(r as unknown as Record<string, unknown>, opts.where),
    );
    return hit ? ({ ...hit } as ClosureOperation) : null;
  }

  create(input: Partial<ClosureOperation>): ClosureOperation {
    return { ...(input as ClosureOperation) };
  }

  async insert(row: ClosureOperation): Promise<void> {
    if (this.rows.some((r) => r.idempotencyKey === row.idempotencyKey)) {
      const err = new Error("duplicate idempotencyKey") as Error & {
        code?: string;
      };
      err.code = "23505";
      throw err;
    }
    this.rows.push({ ...row });
  }

  async update(
    where: Record<string, unknown>,
    patch: Partial<ClosureOperation>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    this.rows = this.rows.map((r) => {
      if (matchesWhere(r as unknown as Record<string, unknown>, where)) {
        affected += 1;
        return { ...r, ...patch } as ClosureOperation;
      }
      return r;
    });
    return { affected };
  }
}

function makeQuery(
  tables: Tables,
  failOn?: (sql: string, params: unknown[]) => boolean,
) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<unknown> => {
    queries.push({ sql, params });
    if (failOn && failOn(sql, params)) throw new Error("injected-db-failure");
    if (sql.startsWith("DELETE FROM ")) {
      const tableMatch = /^DELETE FROM "([^"]+)"/.exec(sql);
      const table = (tableMatch?.[1] ?? "") as keyof Tables;
      const rows = tables[table] as Array<Record<string, unknown>>;
      if (sql.includes("ANY($1::uuid[])")) {
        const colMatch = /WHERE "([^"]+)" = ANY/.exec(sql);
        const col = colMatch?.[1] ?? "";
        const ids = new Set(((params[0] as string[]) ?? []).map(String));
        const kept = rows.filter((r) => !ids.has(String(r[col])));
        const removed = rows.length - kept.length;
        (tables as unknown as Record<string, unknown>)[table] = kept;
        return removed;
      }
      const colMatch = /WHERE "([^"]+)"::text = \$1/.exec(sql);
      const col = colMatch?.[1] ?? "";
      const value = String(params[0]);
      const removed: Array<{ id: string }> = [];
      const kept: Array<Record<string, unknown>> = [];
      for (const r of rows) {
        if (
          r[col] !== null &&
          r[col] !== undefined &&
          String(r[col]) === value
        ) {
          removed.push({ id: String(r.id) });
        } else {
          kept.push(r);
        }
      }
      (tables as unknown as Record<string, unknown>)[table] = kept;
      return removed;
    }
    if (sql.startsWith("SELECT count(*)")) {
      const tableMatch = /FROM "([^"]+)"/.exec(sql);
      const colMatch = /WHERE "([^"]+)"::text = \$1/.exec(sql);
      const table = (tableMatch?.[1] ?? "") as keyof Tables;
      const col = colMatch?.[1] ?? "";
      const value = String(params[0]);
      const rows = tables[table] as Array<Record<string, unknown>>;
      const count = rows.filter(
        (r) =>
          r[col] !== null && r[col] !== undefined && String(r[col]) === value,
      ).length;
      return [{ count }];
    }
    throw new Error("unexpected sql in fake: " + sql);
  };
  return { query, queries };
}

function makeSvc(
  tables: Tables = makeTables(),
  failOn?: (sql: string, params: unknown[]) => boolean,
) {
  const repo = new FakeRepo();
  const ds = makeQuery(tables, failOn);
  const auditCalls: Array<{
    action?: string;
    detail?: Record<string, unknown>;
  }> = [];
  const audit = {
    log: async (entry: {
      action?: string;
      detail?: Record<string, unknown>;
    }) => {
      auditCalls.push(entry);
    },
  };
  const svc = new ClosureOperationService(
    repo as never,
    ds as never,
    audit as never,
  );
  return { svc, repo, ds, auditCalls, tables };
}

function startDto(overrides: Record<string, unknown> = {}) {
  return {
    kind: "delete" as const,
    subjectType: "user" as const,
    subjectKey: "42",
    idempotencyKey: "k-1",
    ...overrides,
  };
}

describe("closure-checkpoint pure helpers", () => {
  it("orders steps per kind and tracks next pending step", () => {
    expect(closureStepsFor("delete")).toEqual([
      "backup",
      "purge",
      "verify",
      "finalize",
    ]);
    expect(closureStepsFor("export")).toEqual([
      "backup",
      "collect",
      "finalize",
    ]);
    let cp = normalizeClosureCheckpoints(null);
    expect(nextClosureStep(cp, "delete")).toBe("backup");
    cp = markClosureStepDone(cp, "backup", {
      at: "2026-01-01T00:00:00.000Z",
      counts: { memory: 1 },
    });
    expect(nextClosureStep(cp, "delete")).toBe("purge");
    expect(cp.steps.backup?.counts).toEqual({ memory: 1 });
    expect(cp.steps.backup?.at).toBe("2026-01-01T00:00:00.000Z");
  });

  it("normalizes corrupted checkpoint payloads to safe shapes", () => {
    expect(normalizeClosureCheckpoints("oops")).toEqual({ steps: {} });
    expect(normalizeClosureCheckpoints([1, 2])).toEqual({ steps: {} });
    expect(
      normalizeClosureCheckpoints({
        steps: { purge: { done: "yes", counts: { memory: -1, kb_docs: 2 } } },
      }),
    ).toEqual({ steps: { purge: { done: false, counts: { kb_docs: 2 } } } });
  });

  it("keeps a failed step not-done and records lastError", () => {
    const cp = markClosureStepFailed({ steps: {} }, "purge", "boom");
    expect(cp.steps.purge).toMatchObject({ done: false, error: "boom" });
    expect(cp.lastError).toBe("boom");
    expect(nextClosureStep(cp, "delete")).toBe("backup");
  });

  it("retained item names only exist for delete closures", () => {
    expect(closureRetainedItemNames("delete")).toEqual([
      "audit_logs",
      "legal_holds",
      "closure_operations",
    ]);
    expect(closureRetainedItemNames("export")).toEqual([]);
  });

  it("marks done idempotently and clears lastError", () => {
    const failed = markClosureStepFailed({ steps: {} }, "backup", "x");
    const done = markClosureStepDone(failed, "backup", {
      at: "2026-02-01T00:00:00.000Z",
    });
    expect(done.lastError).toBeUndefined();
    expect(done.steps.backup).toEqual({
      done: true,
      at: "2026-02-01T00:00:00.000Z",
    });
    const again = markClosureStepDone(done, "backup", {
      at: "2026-03-01T00:00:00.000Z",
    });
    expect(again.steps.backup?.at).toBe("2026-03-01T00:00:00.000Z");
  });
});

describe("closure-purge-plan", () => {
  it("validates subject keys per subject type", () => {
    expect(isValidClosureSubjectKey("user", "42")).toBe(true);
    expect(isValidClosureSubjectKey("user", "0")).toBe(false);
    expect(isValidClosureSubjectKey("user", "abc")).toBe(false);
    expect(isValidClosureSubjectKey("employee", EMP_A)).toBe(true);
    expect(isValidClosureSubjectKey("task", "nope")).toBe(false);
  });

  it("builds parameterized delete sql and never embeds the subject", () => {
    const targets = closurePurgeTargetsFor("user");
    expect(targets.map((t) => t.itemName)).toEqual(["memory", "kb_docs"]);
    const sql = buildClosureDeleteSql(targets[0]!);
    expect(sql).toContain("$1");
    expect(sql).not.toContain("42");
    expect(sql).not.toContain("audit_logs");
  });
});

describe("ClosureOperationService", () => {
  it("rejects non-admin access on start / get / advance", async () => {
    const { svc } = makeSvc();
    await expect(svc.start(REGULAR, startDto())).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_FORBIDDEN",
    });
    await expect(svc.get(REGULAR, randomUUID())).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_FORBIDDEN",
    });
    await expect(svc.advance(REGULAR, randomUUID(), {})).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_FORBIDDEN",
    });
  });

  it("start is idempotent per key and rejects key reuse with a different payload", async () => {
    const { svc, repo, auditCalls } = makeSvc();
    const a = await svc.start(ADMIN, startDto());
    const b = await svc.start(ADMIN, startDto());
    expect(b.id).toBe(a.id);
    expect(repo.rows).toHaveLength(1);
    expect(a.state).toBe("running");
    expect(a.steps).toEqual(["backup", "purge", "verify", "finalize"]);
    expect(a.nextStep).toBe("backup");
    await expect(
      svc.start(ADMIN, startDto({ subjectKey: "7" })),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_POLICY" });
    expect(
      auditCalls.filter((c) => c.action === "data_retention.closure_start"),
    ).toHaveLength(1);
  });

  it("validates subject shape and blocks a second active or completed delete for the same subject", async () => {
    const { svc } = makeSvc();
    await expect(
      svc.start(ADMIN, startDto({ subjectKey: "not-a-number" })),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_POLICY" });
    await expect(
      svc.start(ADMIN, startDto({ kind: "nuke" })),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_POLICY" });

    const first = await svc.start(ADMIN, startDto({ idempotencyKey: "k-1" }));
    await expect(
      svc.start(ADMIN, startDto({ idempotencyKey: "k-2" })),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_STATE" });

    for (let i = 0; i < 4; i += 1) {
      await svc.advance(ADMIN, first.id, {});
    }
    await expect(
      svc.start(ADMIN, startDto({ idempotencyKey: "k-3" })),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_STATE" });
  });

  it("runs delete closure backup -> purge -> verify -> finalize with fixed retained items", async () => {
    const { svc, tables, ds, auditCalls } = makeSvc();
    const started = await svc.start(ADMIN, startDto());

    const afterBackup = await svc.advance(ADMIN, started.id, {});
    expect(afterBackup.nextStep).toBe("purge");
    expect(afterBackup.backupRef).toBe(
      "closure-backup://" + started.id + "/first",
    );
    expect(afterBackup.checkpoints.steps.backup).toMatchObject({
      done: true,
      counts: { memory: 1, kb_docs: 1 },
    });
    expect(tables.memory).toHaveLength(2);

    const afterPurge = await svc.advance(ADMIN, started.id, {});
    expect(afterPurge.nextStep).toBe("verify");
    expect(afterPurge.checkpoints.steps.purge).toMatchObject({
      done: true,
      counts: { memory: 1, kb_docs: 1 },
    });
    expect(tables.memory.map((r) => r.id)).toEqual(["m2"]);
    expect(tables.memory_origins.map((r) => r.memoryId)).toEqual(["m2"]);
    expect(tables.kb_docs.map((r) => r.id)).toEqual(["d2"]);
    expect(tables.kb_doc_chunks.map((r) => r.docId)).toEqual(["d2"]);
    // 固定保留项绝不进入清理目标
    expect(tables.audit_logs).toHaveLength(2);
    expect(tables.task_executions).toHaveLength(2);

    const afterVerify = await svc.advance(ADMIN, started.id, {});
    expect(afterVerify.nextStep).toBe("finalize");

    const completed = await svc.advance(ADMIN, started.id, {});
    expect(completed.state).toBe("completed");
    expect(completed.doneAt).not.toBeNull();
    expect(completed.nextStep).toBeNull();
    expect(completed.summary).toEqual({
      action: "deleted",
      counts: { memory: 1, kb_docs: 1 },
      retainedItems: ["audit_logs", "legal_holds", "closure_operations"],
      snapshot: { memory: 1, kb_docs: 1 },
    });

    const queryCountBefore = ds.queries.length;
    const again = await svc.advance(ADMIN, started.id, {});
    expect(again.state).toBe("completed");
    expect(ds.queries.length).toBe(queryCountBefore);
    expect(
      auditCalls.filter((c) => c.action === "data_retention.closure_advance"),
    ).toHaveLength(4);
  });

  it("resumes after a mid-purge failure without double-deleting or double-counting", async () => {
    let failedOnce = false;
    const { svc, tables, repo } = makeSvc(makeTables(), (sql) => {
      if (!failedOnce && sql.startsWith('DELETE FROM "kb_docs"')) {
        failedOnce = true;
        return true;
      }
      return false;
    });
    const started = await svc.start(ADMIN, startDto());
    await svc.advance(ADMIN, started.id, {}); // backup

    await expect(svc.advance(ADMIN, started.id, {})).rejects.toThrow(
      "injected-db-failure",
    );
    const failedRow = repo.rows[0]!;
    expect(failedRow.state).toBe("failed");
    expect(failedRow.checkpoints.lastError).toContain("injected-db-failure");
    expect(failedRow.checkpoints.steps.purge).toMatchObject({
      done: false,
      counts: { memory: 1 },
    });
    // memory 已删、kb_docs 尚未删
    expect(tables.memory.map((r) => r.id)).toEqual(["m2"]);
    expect(tables.kb_docs.map((r) => r.id)).toEqual(["d1", "d2"]);

    const resumed = await svc.advance(ADMIN, started.id, {});
    expect(resumed.state).toBe("running");
    expect(resumed.nextStep).toBe("verify");
    expect(resumed.checkpoints.steps.purge).toMatchObject({
      done: true,
      counts: { memory: 1, kb_docs: 1 },
    });
    expect(resumed.backupRef).toBe("closure-backup://" + started.id + "/first");
    expect(tables.memory.map((r) => r.id)).toEqual(["m2"]);
    expect(tables.kb_docs.map((r) => r.id)).toEqual(["d2"]);
    expect(tables.kb_doc_chunks.map((r) => r.docId)).toEqual(["d2"]);

    await svc.advance(ADMIN, started.id, {}); // verify
    const done = await svc.advance(ADMIN, started.id, {}); // finalize
    expect(done.state).toBe("completed");
    expect(done.summary?.counts).toEqual({ memory: 1, kb_docs: 1 });
  });

  it("never overwrites an existing first-backup reference", async () => {
    const { svc, repo } = makeSvc();
    const started = await svc.start(ADMIN, startDto());
    repo.rows[0]!.backupRef = "closure-backup://manual/first";
    const afterBackup = await svc.advance(ADMIN, started.id, {});
    expect(afterBackup.backupRef).toBe("closure-backup://manual/first");
    expect(afterBackup.checkpoints.steps.backup?.done).toBe(true);
  });

  it("reopens purge when verify finds leftovers and converges on retry", async () => {
    const { svc, tables, repo } = makeSvc();
    const started = await svc.start(ADMIN, startDto());
    await svc.advance(ADMIN, started.id, {}); // backup
    await svc.advance(ADMIN, started.id, {}); // purge

    // 模拟清理窗口内又冒出来的同主体写入（完成前栅栏尚未生效）
    tables.memory.push({ id: "m-rogue", owner_user_id: 42 });

    const failed = await svc.advance(ADMIN, started.id, {}); // verify -> fail
    expect(failed.state).toBe("failed");
    expect(failed.nextStep).toBe("purge");
    expect(failed.checkpoints.lastError).toContain(
      "verify_incomplete:memory=1",
    );
    expect(repo.rows[0]!.state).toBe("failed");

    const repurged = await svc.advance(ADMIN, started.id, {});
    expect(repurged.nextStep).toBe("verify");
    expect(repurged.checkpoints.steps.purge?.counts).toEqual({
      memory: 2,
      kb_docs: 1,
    });
    expect(tables.memory.map((r) => r.id)).toEqual(["m2"]);

    await svc.advance(ADMIN, started.id, {}); // verify ok
    const done = await svc.advance(ADMIN, started.id, {}); // finalize
    expect(done.state).toBe("completed");
    expect(done.summary?.counts).toEqual({ memory: 2, kb_docs: 1 });
  });

  it("export closure counts without deleting and reports no retained items", async () => {
    const { svc, tables } = makeSvc();
    const started = await svc.start(
      ADMIN,
      startDto({ kind: "export", idempotencyKey: "exp-1" }),
    );
    await svc.advance(ADMIN, started.id, {}); // backup
    await svc.advance(ADMIN, started.id, {}); // collect
    const done = await svc.advance(ADMIN, started.id, {}); // finalize
    expect(done.state).toBe("completed");
    expect(done.summary).toEqual({
      action: "exported",
      counts: { memory: 1, kb_docs: 1 },
      retainedItems: [],
      snapshot: { memory: 1, kb_docs: 1 },
    });
    expect(tables.memory).toHaveLength(2);
    expect(tables.kb_docs).toHaveLength(2);
  });

  it("rejects stale generation and unknown operation ids", async () => {
    const { svc } = makeSvc();
    const started = await svc.start(ADMIN, startDto());
    await expect(
      svc.advance(ADMIN, started.id, { expectedGeneration: 2 }),
    ).rejects.toMatchObject({ errorCode: "DATA_RETENTION_INVALID_STATE" });
    const ok = await svc.advance(ADMIN, started.id, { expectedGeneration: 1 });
    expect(ok.generation).toBe(1);
    await expect(svc.get(ADMIN, randomUUID())).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_NOT_FOUND",
    });
    await expect(svc.advance(ADMIN, randomUUID(), {})).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_NOT_FOUND",
    });
  });

  it("deletes employee memories and task executions by their own subject columns", async () => {
    const empSvc = makeSvc();
    const empStarted = await empSvc.svc.start(
      ADMIN,
      startDto({
        subjectType: "employee",
        subjectKey: EMP_A,
        idempotencyKey: "emp-1",
      }),
    );
    for (let i = 0; i < 4; i += 1) {
      await empSvc.svc.advance(ADMIN, empStarted.id, {});
    }
    expect(empSvc.tables.memory.map((r) => r.id)).toEqual(["m2"]);
    expect(empSvc.tables.kb_docs).toHaveLength(2);

    const taskSvc = makeSvc();
    const taskStarted = await taskSvc.svc.start(
      ADMIN,
      startDto({
        subjectType: "task",
        subjectKey: TASK_A,
        idempotencyKey: "task-1",
      }),
    );
    for (let i = 0; i < 4; i += 1) {
      await taskSvc.svc.advance(ADMIN, taskStarted.id, {});
    }
    expect(taskSvc.tables.task_executions.map((r) => r.id)).toEqual(["te2"]);
    expect(taskSvc.tables.memory).toHaveLength(2);
  });
});
