import { randomUUID } from "node:crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { FindOperator } from "typeorm";

import { AddMemoryConsolidationRevisions1790000000418 } from "../../../migrations/1790000000418-AddMemoryConsolidationRevisions";
import { Memory } from "../../memory/entities/memory.entity";
import { UserRole } from "../../users/entities/user.entity";
import { MemoryConsolidateController } from "../memory-consolidate.controller";
import {
  DEFAULT_MEMORY_CONSOLIDATE_CONFIG,
  MEMORY_CONSOLIDATE_ENV_KEYS,
  MemoryConsolidateService,
} from "../memory-consolidate.service";
import { MemoryConsolidationRevision } from "../memory-consolidation-revision.entity";
import {
  buildContentPreview,
  buildRollbackRestoreTargets,
  groupConsolidationOperations,
  MEMORY_CONSOLIDATION_LOCK_KEY,
  MemoryConsolidationRevisionService,
} from "../memory-consolidation-revision.service";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const OLD = new Date(NOW.getTime() - 45 * 86_400_000);
const IDLE_2H = new Date(NOW.getTime() - 120 * 60_000);
const EMP = "11111111-1111-4111-8111-111111111111";

function makeMemory(overrides: Partial<Memory> = {}): Memory {
  return {
    id: overrides.id ?? randomUUID(),
    employeeId: overrides.employeeId ?? EMP,
    scope: overrides.scope ?? "role",
    ownerUserId: overrides.ownerUserId ?? null,
    teamId: overrides.teamId ?? null,
    threadId: overrides.threadId ?? null,
    content: overrides.content ?? "关键生产运维规范：每日凌晨两点执行全量备份",
    sensitivity: overrides.sensitivity ?? "internal",
    sourceThreadId: null,
    promotedFrom: null,
    ttlAt: null,
    kind: overrides.kind ?? "fact",
    outcome: null,
    sourceType: null,
    sourceId: null,
    tags: null,
    importance: overrides.importance ?? 0.8,
    status: overrides.status ?? "active",
    supersededById: overrides.supersededById ?? null,
    lastAccessedAt:
      overrides.lastAccessedAt !== undefined
        ? overrides.lastAccessedAt
        : IDLE_2H,
    accessCount: overrides.accessCount ?? 0,
    vitality: overrides.vitality ?? 1,
    createdAt: overrides.createdAt ?? OLD,
    updatedAt: overrides.updatedAt ?? OLD,
  };
}

function matchesCriterion(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) {
    if (expected.type === "isNull") {
      return actual === null || actual === undefined;
    }
    if (expected.type === "not" && expected.child instanceof FindOperator) {
      return !matchesCriterion(actual, expected.child);
    }
    if (expected.type === "not") {
      return actual !== expected.value;
    }
  }
  return actual === expected;
}

function makeInMemoryHarness(
  initialMemories: Memory[],
  configOverrides: Partial<typeof DEFAULT_MEMORY_CONSOLIDATE_CONFIG> = {},
) {
  const memories: Memory[] = initialMemories.map((m) => ({ ...m }));
  const revisions: MemoryConsolidationRevision[] = [];
  const queries: { sql: string; params?: unknown[] }[] = [];

  const memoryRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      return memories
        .filter((row) =>
          Object.entries(where).every(([k, v]) =>
            matchesCriterion((row as unknown as Record<string, unknown>)[k], v),
          ),
        )
        .map((row) => ({ ...row }));
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of memories) {
          const hit = Object.entries(criteria).every(([k, v]) =>
            matchesCriterion((row as unknown as Record<string, unknown>)[k], v),
          );
          if (hit) {
            Object.assign(row, patch);
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };

  const revisionRepo = {
    create: jest.fn((data: Partial<MemoryConsolidationRevision>) => ({
      id: data.id ?? randomUUID(),
      revisionSeq: data.revisionSeq ?? 1,
      triggerMode: data.triggerMode ?? "manual",
      actorUserId: data.actorUserId ?? null,
      summaryJson: data.summaryJson!,
      operationsJson: data.operationsJson ?? [],
      affectedCount: data.affectedCount ?? 0,
      rolledBackAt: data.rolledBackAt ?? null,
      rolledBackByUserId: data.rolledBackByUserId ?? null,
      createdAt:
        data.createdAt ?? new Date(NOW.getTime() + revisions.length * 1000),
    })),
    save: jest.fn(async (entity: MemoryConsolidationRevision) => {
      const copy = {
        ...entity,
        operationsJson: JSON.parse(JSON.stringify(entity.operationsJson)),
        summaryJson: JSON.parse(JSON.stringify(entity.summaryJson)),
      };
      revisions.push(copy);
      return { ...copy };
    }),
    find: jest.fn(
      async (opts?: {
        order?: { revisionSeq?: "ASC" | "DESC" };
        take?: number;
      }) => {
        const sorted = [...revisions].sort((a, b) =>
          opts?.order?.revisionSeq === "DESC"
            ? b.revisionSeq - a.revisionSeq
            : a.revisionSeq - b.revisionSeq,
        );
        const sliced =
          typeof opts?.take === "number" ? sorted.slice(0, opts.take) : sorted;
        return sliced.map((r) => ({ ...r }));
      },
    ),
    findOne: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      const where = opts?.where ?? {};
      const found = revisions.find((row) =>
        Object.entries(where).every(([k, v]) =>
          matchesCriterion((row as unknown as Record<string, unknown>)[k], v),
        ),
      );
      return found ? { ...found } : null;
    }),
    findAndCount: jest.fn(
      async (opts?: {
        where?: Record<string, unknown>;
        select?:
          | (keyof MemoryConsolidationRevision)[]
          | Partial<Record<keyof MemoryConsolidationRevision, boolean>>;
        skip?: number;
        take?: number;
      }) => {
        const where = opts?.where ?? {};
        const filtered = revisions
          .filter((row) =>
            Object.entries(where).every(([k, v]) =>
              matchesCriterion(
                (row as unknown as Record<string, unknown>)[k],
                v,
              ),
            ),
          )
          .sort((a, b) => b.revisionSeq - a.revisionSeq);
        const start = opts?.skip ?? 0;
        const end =
          typeof opts?.take === "number" ? start + opts.take : filtered.length;
        const pageRows = filtered.slice(start, end).map((row) => {
          if (!opts?.select) return { ...row };
          const keys = Array.isArray(opts.select)
            ? opts.select
            : (Object.entries(opts.select)
                .filter(([, enabled]) => enabled === true)
                .map(([key]) => key) as (keyof MemoryConsolidationRevision)[]);
          const projected: Record<string, unknown> = {};
          for (const key of keys) {
            projected[key] = row[key];
          }
          return projected as unknown as MemoryConsolidationRevision;
        });
        return [pageRows, filtered.length] as const;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of revisions) {
          const hit = Object.entries(criteria).every(([k, v]) =>
            matchesCriterion((row as unknown as Record<string, unknown>)[k], v),
          );
          if (hit) {
            Object.assign(row, patch);
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };

  const manager = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      return [];
    }),
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Memory) return memoryRepo;
      if (entity === MemoryConsolidationRevision) return revisionRepo;
      throw new Error(`Unexpected repository: ${String(entity)}`);
    }),
    findOne: jest.fn(
      async (entity: unknown, opts: { where?: Record<string, unknown> }) => {
        if (entity === MemoryConsolidationRevision) {
          return revisionRepo.findOne(opts);
        }
        throw new Error(`Unexpected findOne entity: ${String(entity)}`);
      },
    ),
    update: jest.fn(
      async (
        entity: unknown,
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        if (entity === Memory) return memoryRepo.update(criteria, patch);
        if (entity === MemoryConsolidationRevision) {
          return revisionRepo.update(criteria, patch);
        }
        throw new Error(`Unexpected update entity: ${String(entity)}`);
      },
    ),
  };

  const dataSource = {
    transaction: jest.fn(
      async <T>(cb: (m: typeof manager) => Promise<T>): Promise<T> => {
        const memBackup = memories.map((m) => ({ ...m }));
        const revBackup = revisions.map((r) => ({ ...r }));
        try {
          return await cb(manager);
        } catch (err) {
          memories.splice(0, memories.length, ...memBackup);
          revisions.splice(0, revisions.length, ...revBackup);
          throw err;
        }
      },
    ),
  };

  const values = { ...DEFAULT_MEMORY_CONSOLIDATE_CONFIG, ...configOverrides };
  const configService = {
    get: jest.fn((key: string) => {
      const prefix = "memory.consolidate.";
      if (key.startsWith(prefix)) {
        return (values as unknown as Record<string, unknown>)[
          key.slice(prefix.length)
        ];
      }
      for (const [prop, envKey] of Object.entries(
        MEMORY_CONSOLIDATE_ENV_KEYS,
      )) {
        if (key === envKey) {
          return (values as unknown as Record<string, unknown>)[prop];
        }
      }
      return undefined;
    }),
  };

  const auditLog = jest.fn(async () => undefined);
  const revisionService = new MemoryConsolidationRevisionService(
    revisionRepo as never,
    dataSource as never,
    { log: auditLog } as never,
  );
  const consolidateService = new MemoryConsolidateService(
    memoryRepo as never,
    configService as never,
    null,
    { log: auditLog } as never,
    revisionService,
    dataSource as never,
  );

  return {
    memories,
    revisions,
    queries,
    memoryRepo,
    revisionRepo,
    manager,
    dataSource,
    auditLog,
    revisionService,
    consolidateService,
  };
}

describe("Memory Consolidation Revisions（Audit Diff & Atomic Rollback）", () => {
  it("迁移 418：表结构、约束与 3 条索引的 up / down 严格对称且幂等", async () => {
    const upSql: string[] = [];
    const downSql: string[] = [];
    const migration = new AddMemoryConsolidationRevisions1790000000418();

    expect(migration.name).toBe("AddMemoryConsolidationRevisions1790000000418");

    await migration.up({
      query: jest.fn(async (sql: string) => {
        upSql.push(sql);
      }),
    } as never);
    const upJoined = upSql.join("\n");
    expect(upJoined).toContain(
      'CREATE TABLE IF NOT EXISTS "memory_consolidation_revisions"',
    );
    expect(upJoined).toContain('"revision_seq" integer NOT NULL');
    expect(upJoined).toContain('"trigger_mode" varchar(16) NOT NULL');
    expect(upJoined).toContain('"actor_user_id" integer NULL');
    expect(upJoined).toContain('"summary_json" jsonb NOT NULL');
    expect(upJoined).toContain('"operations_json" jsonb NOT NULL');
    expect(upJoined).toContain('"affected_count" integer NOT NULL DEFAULT 0');
    expect(upJoined).toContain('"rolled_back_at" timestamptz NULL');
    expect(upJoined).toContain('"rolled_back_by_user_id" integer NULL');
    expect(upJoined).toContain("uq_memory_consolidation_revisions_seq");
    expect(upJoined).toContain("idx_memory_consolidation_revisions_created_at");
    expect(upJoined).toContain(
      "idx_memory_consolidation_revisions_rolled_back_at",
    );

    await migration.down({
      query: jest.fn(async (sql: string) => {
        downSql.push(sql);
      }),
    } as never);
    expect(downSql).toEqual([
      'DROP INDEX IF EXISTS "idx_memory_consolidation_revisions_rolled_back_at"',
      'DROP INDEX IF EXISTS "idx_memory_consolidation_revisions_created_at"',
      'DROP INDEX IF EXISTS "uq_memory_consolidation_revisions_seq"',
      'DROP TABLE IF EXISTS "memory_consolidation_revisions"',
    ]);
  });

  it("非 dryRun 整合在事务内落盘修订、捕获四类操作（含 decay+archive 复合变更），dryRun 不落盘", async () => {
    const mDecayAndArchive = makeMemory({
      id: "10000000-0000-4000-8000-000000000001",
      vitality: 0.16, // 0.16 * 0.92 = 0.1472 <= 0.15 => 先 decayed 再 archived
      importance: 0.9,
      lastAccessedAt: IDLE_2H,
      content: "关键值班告警规则：数据库连接池超过 85% 立即升级至主值班",
    });
    const mKeep = makeMemory({
      id: "10000000-0000-4000-8000-000000000002",
      vitality: 0.95,
      importance: 0.95,
      lastAccessedAt: NOW,
      content: "客户默认发布窗口为每周四晚 22:00 避开结算峰值",
    });
    const mDrop = makeMemory({
      id: "10000000-0000-4000-8000-000000000003",
      vitality: 0.9,
      importance: 0.4,
      lastAccessedAt: NOW,
      content: "客户默认发布窗口为每周四晚 22:00 避开结算峰值",
    });
    const mGc = makeMemory({
      id: "10000000-0000-4000-8000-000000000004",
      vitality: 0.8,
      importance: 0.3, // < 0.55 且 idle >= 30 天 => 先 decayed 再 gc
      lastAccessedAt: OLD,
      content: "临时排障笔记：某测试环境镜像版本回退验证记录",
    });

    const harness = makeInMemoryHarness([mDecayAndArchive, mKeep, mDrop, mGc], {
      maxActiveAtoms: 2,
    });

    // 1) dryRun 不写修订
    const dryRes = await harness.consolidateService.consolidate({
      dryRun: true,
      now: NOW,
      triggerMode: "manual",
      actorUserId: 7,
    });
    expect(dryRes.revisionId).toBeUndefined();
    expect(harness.revisions).toHaveLength(0);

    // 2) 真跑：同事务拿 advisory lock 并落盘 revision #1
    const realRes = await harness.consolidateService.consolidate({
      dryRun: false,
      now: NOW,
      triggerMode: "manual",
      actorUserId: 7,
      actorUsername: "ops-admin",
    });

    expect(realRes.revisionSeq).toBe(1);
    expect(realRes.revisionId).toBeDefined();
    expect(harness.revisions).toHaveLength(1);
    expect(
      harness.queries.some(
        (q) =>
          q.sql.includes("pg_advisory_xact_lock") &&
          q.params?.[0] === MEMORY_CONSOLIDATION_LOCK_KEY,
      ),
    ).toBe(true);

    const rev = harness.revisions[0];
    expect(rev.triggerMode).toBe("manual");
    expect(rev.actorUserId).toBe(7);
    // 3 条不同记忆受影响：mDecayAndArchive, mDrop, mGc（mKeep 保持 active 未改）
    expect(rev.affectedCount).toBe(3);

    const diff = await harness.revisionService.getRevisionDiff(rev.id);
    expect(diff.groupCounts).toEqual({
      decayed: 2, // mDecayAndArchive + mGc
      archived: 1, // mDecayAndArchive
      merged: 1, // mDrop -> mKeep
      gc: 1, // mGc
    });
    expect(diff.operationCount).toBe(5);
    expect(diff.groups.merged[0]).toMatchObject({
      memoryId: mDrop.id,
      action: "merged",
      before: { status: "active", supersededById: null },
      after: { status: "superseded", supersededById: mKeep.id },
      meta: { keepId: mKeep.id },
    });
  });

  it("rollbackRevision 事务内原子恢复全部记忆至整合前初态，写审计并拒绝二次回滚（409）", async () => {
    const longContent =
      "A".repeat(200) + " — 这段完整正文绝不能被截断的 contentPreview 覆盖";
    const mCompound = makeMemory({
      id: "20000000-0000-4000-8000-000000000001",
      vitality: 0.16,
      importance: 0.9,
      lastAccessedAt: IDLE_2H,
      content: longContent,
    });
    const mKeep = makeMemory({
      id: "20000000-0000-4000-8000-000000000002",
      vitality: 0.95,
      importance: 0.9,
      lastAccessedAt: NOW,
      content: "相同核心策略：核心交易链路发布需双人复核",
    });
    const mDrop = makeMemory({
      id: "20000000-0000-4000-8000-000000000003",
      vitality: 0.88,
      importance: 0.4,
      lastAccessedAt: NOW,
      content: "相同核心策略：核心交易链路发布需双人复核",
    });
    const mDeletedLater = makeMemory({
      id: "20000000-0000-4000-8000-000000000004",
      vitality: 0.75,
      importance: 0.2,
      lastAccessedAt: OLD,
      content: "事后被清理的孤立记忆",
    });

    const harness = makeInMemoryHarness(
      [mCompound, mKeep, mDrop, mDeletedLater],
      { maxActiveAtoms: 1 },
    );

    const runRes = await harness.consolidateService.consolidate({
      now: NOW,
      triggerMode: "manual",
      actorUserId: 11,
    });
    const revId = runRes.revisionId!;

    // 确认整合后状态已变化
    expect(harness.memories.find((m) => m.id === mCompound.id)).toMatchObject({
      status: "archived",
      vitality: 0.1472,
    });
    expect(harness.memories.find((m) => m.id === mDrop.id)).toMatchObject({
      status: "superseded",
      supersededById: mKeep.id,
    });

    // 模拟其中一条记忆在整合后被物理删除
    const idx = harness.memories.findIndex((m) => m.id === mDeletedLater.id);
    harness.memories.splice(idx, 1);

    // 执行原子回滚
    const rb = await harness.revisionService.rollbackRevision(revId, {
      userId: 99,
      username: "sec-admin",
    });

    expect(rb).toMatchObject({
      id: revId,
      revisionSeq: 1,
      affectedCount: 3,
      restoredCount: 2,
      skippedCount: 1,
      missingMemoryIds: [mDeletedLater.id],
      rolledBackByUserId: 99,
    });

    // 复合变更行恢复到**首次变更前**的原始 vitality=0.16 且 status=active，完整正文未受影响
    const restoredCompound = harness.memories.find(
      (m) => m.id === mCompound.id,
    )!;
    expect(restoredCompound.status).toBe("active");
    expect(restoredCompound.vitality).toBe(0.16);
    expect(restoredCompound.supersededById).toBeNull();
    expect(restoredCompound.content).toBe(longContent);

    // 合并行恢复为 active 且清空 supersededById
    const restoredDrop = harness.memories.find((m) => m.id === mDrop.id)!;
    expect(restoredDrop.status).toBe("active");
    expect(restoredDrop.vitality).toBe(0.88);
    expect(restoredDrop.supersededById).toBeNull();

    // 审计日志落盘
    expect(harness.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "memory_governance.memory_consolidate_rollback",
        resource: "memory_consolidation_revision",
        resourceId: revId,
        userId: 99,
        username: "sec-admin",
      }),
    );

    // 二次回滚必须返回 409 Conflict（幂等护栏）
    await expect(
      harness.revisionService.rollbackRevision(revId, { userId: 99 }),
    ).rejects.toBeInstanceOf(ConflictException);

    // 不存在的修订返回 404 NotFound
    await expect(
      harness.revisionService.rollbackRevision(
        "99999999-9999-4999-8999-999999999999",
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      harness.revisionService.getRevisionDiff(
        "99999999-9999-4999-8999-999999999999",
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("listRevisions 分页倒序、支持 triggerMode/rolledBack 过滤且列表不携带大体积 operationsJson", async () => {
    const harness = makeInMemoryHarness([
      makeMemory({
        id: "30000000-0000-4000-8000-000000000001",
        vitality: 0.9,
        lastAccessedAt: IDLE_2H,
      }),
    ]);

    const r1 = await harness.consolidateService.consolidate({
      now: NOW,
      triggerMode: "cron",
    });
    const r2 = await harness.consolidateService.consolidate({
      now: NOW,
      triggerMode: "manual",
      actorUserId: 5,
    });
    await harness.revisionService.rollbackRevision(r1.revisionId!, {
      userId: 5,
    });

    const pageAll = await harness.revisionService.listRevisions({
      page: 1,
      pageSize: 10,
    });
    expect(pageAll.total).toBe(2);
    expect(pageAll.items.map((i) => i.revisionSeq)).toEqual([2, 1]);
    expect("operationsJson" in pageAll.items[0]).toBe(false);
    expect("operations" in pageAll.items[0]).toBe(false);

    const onlyCron = await harness.revisionService.listRevisions({
      triggerMode: "cron",
    });
    expect(onlyCron.items).toHaveLength(1);
    expect(onlyCron.items[0].id).toBe(r1.revisionId);

    const onlyRolledBack = await harness.revisionService.listRevisions({
      rolledBack: "true",
    });
    expect(onlyRolledBack.items).toHaveLength(1);
    expect(onlyRolledBack.items[0].rolledBackByUserId).toBe(5);

    const onlyActive = await harness.revisionService.listRevisions({
      rolledBack: "false",
    });
    expect(onlyActive.items).toHaveLength(1);
    expect(onlyActive.items[0].id).toBe(r2.revisionId);
  });

  it("fail-safe：修订持久化抛错时回滚 SAVEPOINT，不中断整合本身", async () => {
    const m = makeMemory({
      id: "40000000-0000-4000-8000-000000000001",
      vitality: 0.5,
      lastAccessedAt: IDLE_2H,
    });
    const harness = makeInMemoryHarness([m]);
    harness.revisionRepo.save.mockRejectedValueOnce(
      new Error("relation memory_consolidation_revisions does not exist"),
    );

    const result = await harness.consolidateService.consolidate({
      now: NOW,
      triggerMode: "manual",
      actorUserId: 1,
    });

    expect(result.counts.decayed).toBe(1);
    expect(result.revisionId).toBeUndefined();
    expect(harness.memories[0].vitality).toBe(0.46);
    expect(
      harness.queries.some((q) =>
        q.sql.includes("ROLLBACK TO SAVEPOINT mem_consol_rev_rec"),
      ),
    ).toBe(true);
  });

  it("cron 触发标记 triggerMode=cron；controller 透传 manual actor 与修订查询/回滚", async () => {
    const harness = makeInMemoryHarness([
      makeMemory({
        id: "50000000-0000-4000-8000-000000000001",
        vitality: 0.5,
        lastAccessedAt: IDLE_2H,
      }),
    ]);

    await harness.consolidateService.handleDailyConsolidate();
    expect(harness.revisions).toHaveLength(1);
    expect(harness.revisions[0].triggerMode).toBe("cron");
    expect(harness.revisions[0].actorUserId).toBeNull();

    const controller = new MemoryConsolidateController(
      harness.consolidateService,
      harness.revisionService,
    );
    const adminUser = {
      id: 42,
      username: "admin",
      email: "admin@example.com",
      role: UserRole.ADMIN,
      isActive: true,
    };

    const runResult = await controller.run({ dryRun: false }, adminUser);
    expect(runResult.revisionSeq).toBe(2);

    const list = await controller.listRevisions({ page: 1, pageSize: 20 });
    expect(list.total).toBe(2);
    expect(list.items[0].actorUserId).toBe(42);
    expect(list.items[0].triggerMode).toBe("manual");

    const diff = await controller.getRevisionDiff(runResult.revisionId!);
    expect(diff.revisionSeq).toBe(2);

    const rb = await controller.rollbackRevision(
      runResult.revisionId!,
      adminUser,
    );
    expect(rb.rolledBackByUserId).toBe(42);
  });

  it("纯函数边界：buildContentPreview / groupConsolidationOperations / buildRollbackRestoreTargets", () => {
    expect(buildContentPreview("  a \n\n  b\tc  ", 20)).toBe("a b c");
    expect(buildContentPreview("123456789012345", 10)).toBe("123456789…");
    expect(buildContentPreview(null)).toBe("");

    expect(groupConsolidationOperations(null)).toEqual({
      merged: [],
      decayed: [],
      archived: [],
      gc: [],
    });

    const targets = buildRollbackRestoreTargets([
      {
        memoryId: "m1",
        action: "decayed",
        before: {
          status: "active",
          vitality: 0.5,
          supersededById: null,
          contentPreview: "p",
        },
        after: {
          status: "active",
          vitality: 0.46,
          supersededById: null,
          contentPreview: "p",
        },
      },
      {
        memoryId: "m1",
        action: "archived",
        before: {
          status: "active",
          vitality: 0.46,
          supersededById: null,
          contentPreview: "p",
        },
        after: {
          status: "archived",
          vitality: 0.46,
          supersededById: null,
          contentPreview: "p",
        },
      },
    ]);
    expect(targets.get("m1")).toEqual({
      status: "active",
      vitality: 0.5,
      supersededById: null,
      contentPreview: "p",
    });
  });
});
