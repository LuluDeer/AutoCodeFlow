import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { DATA_RETENTION_CODES } from "../../../common/errors/catalog/data-retention-codes";
import { ERROR_CATALOG } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { DataRetentionService } from "../data-retention.service";
import {
  RETENTION_DATA_CLASSES,
  returningRows,
} from "../data-retention.sweep-sql";
import { LegalHold } from "../entities/legal-hold.entity";
import { RetentionPolicy } from "../entities/retention-policy.entity";

// 并行切片自检：lead 合并 error-codes.ts 后的运行态等价于这份注入（幂等）。
Object.assign(ERROR_CATALOG, DATA_RETENTION_CODES);

/**
 * W16-1 数据保留服务冒烟单测（内存替身 repo + query 函数，未接真实 PG / Nest）。
 *
 * 覆盖：ADMIN 门控、dryRun 不删、active 法律保留（data_class / user / task）
 * 优先保护、每类 500 行上限、释放状态机、审计只记计数不记正文。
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

interface CandidateRow {
  id: string;
  createdAt: Date;
  userId?: number;
  ownerUserId?: number;
  taskId?: string;
  executionId?: string;
  employeeId?: string;
  resource?: string;
  resourceId?: string;
}

const FIXTURE: Record<string, CandidateRow[]> = {
  audit_logs: [
    { id: "1", createdAt: new Date("2026-01-01T00:00:00Z"), userId: 42 },
    { id: "2", createdAt: new Date("2026-01-02T00:00:00Z"), userId: 7 },
  ],
  execution_log_lines: [
    {
      id: "10",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      executionId: "exec-protected",
    },
    {
      id: "11",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      executionId: "exec-other",
    },
  ],
  llm_gateway_call_logs: [
    { id: "log-1", createdAt: new Date("2026-01-01T00:00:00Z") },
  ],
  task_executions: [
    {
      id: "exec-protected",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      taskId: "task-9",
    },
    {
      id: "exec-other",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      taskId: "task-1",
    },
  ],
  memory: [
    {
      id: "mem-protected",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ownerUserId: 42,
      employeeId: "emp-1",
    },
    {
      id: "mem-other",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ownerUserId: 7,
      employeeId: "emp-2",
    },
  ],
  kb_docs: [
    {
      id: "doc-protected",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ownerUserId: 42,
    },
    {
      id: "doc-other",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ownerUserId: 7,
    },
  ],
};

function makePolicy(
  dataClass: string,
  retentionDays = 30,
  enabled = true,
): RetentionPolicy {
  return {
    id: `policy-${dataClass}`,
    dataClass,
    retentionDays,
    maxBytes: null,
    truncateColumns: [],
    enabled,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeHold(
  subjectType: LegalHold["subjectType"],
  subjectId: string,
): LegalHold {
  return {
    id: `hold-${subjectType}-${subjectId}`,
    subjectType,
    subjectId,
    reason: "法务保全",
    status: "active",
    createdByUserId: "1",
    releasedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

class Harness extends DataRetentionService {
  readonly queries: Array<{ sql: string; params: unknown[] }> = [];
  readonly deletedByTable: Record<string, string[]> = {};
  policyRows: RetentionPolicy[] = RETENTION_DATA_CLASSES.map((s) =>
    makePolicy(s.dataClass),
  );
  holdRows: LegalHold[] = [];
  auditCalls: Array<{ action: string; detail?: Record<string, unknown> }> = [];

  constructor() {
    super(
      {
        find: async () => this.policyRows,
      } as never,
      {
        find: async (opts?: { where?: { status?: string } }) =>
          opts?.where?.status
            ? this.holdRows.filter((h) => h.status === opts.where?.status)
            : this.holdRows,
        findOne: async ({ where }: { where: { id: string } }) =>
          this.holdRows.find((h) => h.id === where.id) ?? null,
        update: async ({ id, status }: { id: string; status: string }) => {
          const row = this.holdRows.find((h) => h.id === id);
          if (!row || row.status !== status) return { affected: 0 };
          row.status = "released";
          row.releasedAt = new Date();
          return { affected: 1 };
        },
      } as never,
      { query: async () => [] } as never,
      {
        log: async (entry: {
          action: string;
          detail?: Record<string, unknown>;
        }) => {
          this.auditCalls.push(entry);
        },
      } as never,
    );
  }

  protected async dataSourceQuery(
    sql: string,
    params: unknown[],
  ): Promise<unknown> {
    this.queries.push({ sql, params });
    const spec = RETENTION_DATA_CLASSES.find((s) =>
      sql.includes(`"${s.table}"`),
    );
    if (!spec) return [];

    const cutoff = params[0] as Date;
    const dataClassHolds = params[1] as string[];
    const userHolds = params[2] as string[];
    const taskHolds = params[3] as string[];
    const employeeHolds = params[4] as string[];

    if (sql.trimStart().startsWith("SELECT")) {
      const expired = (FIXTURE[spec.table] ?? [])
        .filter((row) => row.createdAt < cutoff)
        .slice(0, 500);
      return expired.map((row) => {
        const protectedByClass = dataClassHolds.includes(spec.dataClass);
        const protectedByRow =
          (row.userId !== undefined &&
            userHolds.includes(String(row.userId))) ||
          (row.ownerUserId !== undefined &&
            userHolds.includes(String(row.ownerUserId))) ||
          (row.taskId !== undefined && taskHolds.includes(row.taskId)) ||
          (row.employeeId !== undefined &&
            employeeHolds.includes(row.employeeId)) ||
          (row.resource === "task" &&
            row.resourceId !== undefined &&
            taskHolds.includes(row.resourceId)) ||
          (spec.dataClass === "execution_log_lines" &&
            taskHolds.includes("task-9") &&
            row.executionId === "exec-protected");
        return { id: row.id, protected: protectedByClass || protectedByRow };
      });
    }

    const ids = params[1] as Array<string | number>;
    this.deletedByTable[spec.table] = [
      ...(this.deletedByTable[spec.table] ?? []),
      ...ids.map(String),
    ];
    return ids.map((id) => ({ id }));
  }
}

describe("DataRetentionService (smoke)", () => {
  it("rejects non-admin access", async () => {
    const svc = new Harness();
    await expect(svc.sweep(REGULAR, {})).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_FORBIDDEN",
    });
  });

  it("dryRun computes counts without deleting", async () => {
    const svc = new Harness();
    svc.holdRows.push(makeHold("user", "42"));
    svc.holdRows.push(makeHold("task", "task-9"));

    const result = await svc.sweep(ADMIN, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(
      result.results.find((r) => r.dataClass === "audit_logs"),
    ).toMatchObject({
      deleted: 1,
      skippedByHold: 1,
    });
    expect(
      result.results.find((r) => r.dataClass === "task_executions"),
    ).toMatchObject({
      deleted: 1,
      skippedByHold: 1,
    });
    expect(result.results.find((r) => r.dataClass === "memory")).toMatchObject({
      deleted: 1,
      skippedByHold: 1,
    });
    expect(result.results.find((r) => r.dataClass === "kb_docs")).toMatchObject(
      {
        deleted: 1,
        skippedByHold: 1,
      },
    );
    expect(svc.deletedByTable).toEqual({});
    const lastAudit = svc.auditCalls[svc.auditCalls.length - 1];
    expect(lastAudit?.action).toBe("data_retention.sweep");
    const detail = lastAudit?.detail;
    expect(JSON.stringify(detail)).not.toContain("法务保全");
    expect(detail?.classes).toHaveLength(6);
    for (const cls of detail?.classes as Array<Record<string, unknown>>) {
      expect(Object.keys(cls).sort()).toEqual([
        "dataClass",
        "deleted",
        "skippedByHold",
      ]);
    }
  });

  it("data_class hold freezes the entire class; real sweep deletes only unprotected rows", async () => {
    const svc = new Harness();
    svc.holdRows.push(makeHold("data_class", "llm_gateway_call_logs"));
    svc.holdRows.push(makeHold("task", "task-9"));

    const result = await svc.sweep(ADMIN, {});
    expect(
      result.results.find((r) => r.dataClass === "llm_gateway_call_logs"),
    ).toMatchObject({
      deleted: 0,
      skippedByHold: 1,
    });
    expect(
      result.results.find((r) => r.dataClass === "execution_log_lines"),
    ).toMatchObject({
      deleted: 1,
      skippedByHold: 1,
    });
    expect(svc.deletedByTable["llm_gateway_call_logs"]).toBeUndefined();
    expect(svc.deletedByTable["audit_logs"]).toEqual(["1", "2"]);
    expect(svc.deletedByTable["task_executions"]).toEqual(["exec-other"]);
  });

  it("memory / kb_docs：user 法律保留命中行跳过，未保护行删除并连带清理子表", async () => {
    const svc = new Harness();
    svc.holdRows.push(makeHold("user", "42"));

    const result = await svc.sweep(ADMIN, {});

    const mem = result.results.find((r) => r.dataClass === "memory");
    expect(mem).toMatchObject({ deleted: 1, skippedByHold: 1 });
    const docs = result.results.find((r) => r.dataClass === "kb_docs");
    expect(docs).toMatchObject({ deleted: 1, skippedByHold: 1 });

    expect(svc.deletedByTable["memory"]).toEqual(["mem-other"]);
    expect(svc.deletedByTable["kb_docs"]).toEqual(["doc-other"]);

    // 无 FK 级联的派生子表：血缘 origins 与检索分块 chunks 随主行连带清理。
    const childCleanup = svc.queries
      .map((q) => q.sql)
      .filter((sql) =>
        /DELETE FROM "(memory_origins|kb_doc_chunks)"/.test(sql),
      );
    expect(childCleanup).toHaveLength(2);

    // 审计只记类级计数，不记保全原因或正文。
    const lastAudit = svc.auditCalls[svc.auditCalls.length - 1];
    const memAudit = (
      lastAudit?.detail?.classes as Array<Record<string, unknown>>
    ).find((c) => c.dataClass === "memory");
    expect(memAudit).toMatchObject({ deleted: 1, skippedByHold: 1 });
  });

  it("releaseHold enforces active state", async () => {
    const svc = new Harness();
    const hold = makeHold("user", "42");
    svc.holdRows.push(hold);
    const released = await svc.releaseHold(ADMIN, hold.id);
    expect(released.status).toBe("released");
    expect(released.releasedAt).toBeInstanceOf(Date);
    await expect(svc.releaseHold(ADMIN, hold.id)).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_INVALID_STATE",
    });
    await expect(svc.releaseHold(ADMIN, "missing")).rejects.toMatchObject({
      errorCode: "DATA_RETENTION_NOT_FOUND",
    });
  });

  it("returningRows handles pg [rows, count] tuples", () => {
    expect(returningRows([[{ id: "a" }], 1])).toEqual([{ id: "a" }]);
    expect(returningRows([{ id: "a" }])).toEqual([{ id: "a" }]);
  });
});
