import { BadRequestException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "crypto";
import type {
  FindManyOptions,
  FindOneOptions,
  QueryRunner,
  Repository,
} from "typeorm";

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
import { AddAgentSessionBookmarks1790000000410 } from "../../../../migrations/1790000000410-AddAgentSessionBookmarks";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSession } from "../../entities/agent-session.entity";
import { AgentSessionBookmarksController } from "../agent-session-bookmarks.controller";
import { AgentSessionBookmarksService } from "../agent-session-bookmarks.service";
import {
  BatchTagSessionBookmarksDto,
  ListSessionBookmarksQueryDto,
  MAX_BATCH_TAG_SESSIONS,
  MAX_SESSION_BOOKMARK_TAGS,
  UpsertSessionBookmarkDto,
} from "../dto/session-bookmark.dto";
import { AgentSessionBookmark } from "../entities/agent-session-bookmark.entity";

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@local",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@local",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@local",
  role: UserRole.ADMIN,
  isActive: true,
};

const SESS_ALICE_1 = "aaaa0000-0000-4000-8000-000000000001";
const SESS_ALICE_2 = "aaaa0000-0000-4000-8000-000000000002";
const SESS_BOB_1 = "bbbb0000-0000-4000-8000-000000000001";
const SESS_SHARED_TO_BOB = "cccc0000-0000-4000-8000-000000000001";
const SESS_MISSING = "dddd0000-0000-4000-8000-000000000099";

function matchValue(actual: unknown, expected: unknown): boolean {
  if (
    expected &&
    typeof expected === "object" &&
    "_type" in expected &&
    (expected as { _type?: string })._type === "in"
  ) {
    const arr = (expected as { _value?: unknown[] })._value ?? [];
    return arr.includes(actual);
  }
  return actual === expected;
}

function matchWhere<T extends object>(
  row: T,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) =>
    matchValue((row as Record<string, unknown>)[k], v),
  );
}

function cloneRow(row: AgentSessionBookmark): AgentSessionBookmark {
  return {
    ...row,
    tags: [...row.tags],
    pinnedAt: row.pinnedAt ? new Date(row.pinnedAt.getTime()) : null,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
  };
}

function createHarness() {
  const bookmarkRows: AgentSessionBookmark[] = [];
  const sessionRows: Array<
    Pick<AgentSession, "id" | "createdBy" | "assignedToUserId">
  > = [
    { id: SESS_ALICE_1, createdBy: "user:alice", assignedToUserId: null },
    { id: SESS_ALICE_2, createdBy: "user:alice", assignedToUserId: null },
    { id: SESS_BOB_1, createdBy: "user:bob", assignedToUserId: null },
    {
      id: SESS_SHARED_TO_BOB,
      createdBy: "user:alice",
      assignedToUserId: BOB.id,
    },
  ];

  let tick = 1_700_000_000_000;
  const nextDate = () => new Date((tick += 1000));
  const auditLogs: Array<Record<string, unknown>> = [];
  const txQueries: string[] = [];

  const bookmarksRepo = {
    create: jest.fn((partial: Partial<AgentSessionBookmark>) => ({
      id: partial.id ?? randomUUID(),
      userId: partial.userId!,
      sessionId: partial.sessionId!,
      pinned: partial.pinned ?? false,
      starred: partial.starred ?? false,
      tags: Array.isArray(partial.tags) ? [...partial.tags] : [],
      color: partial.color ?? null,
      note: partial.note ?? null,
      pinnedAt: partial.pinnedAt ?? null,
      createdAt: nextDate(),
      updatedAt: nextDate(),
    })),
    insert: jest.fn(async (entity: AgentSessionBookmark) => {
      const dup = bookmarkRows.find(
        (r) => r.userId === entity.userId && r.sessionId === entity.sessionId,
      );
      if (dup) {
        const err = Object.assign(new Error("duplicate key value"), {
          code: "23505",
        });
        throw err;
      }
      bookmarkRows.push(cloneRow(entity));
      return { identifiers: [{ id: entity.id }] };
    }),
    find: jest.fn(async (opts?: FindManyOptions<AgentSessionBookmark>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return bookmarkRows
        .filter((r) => matchWhere(r, where))
        .map((r) => cloneRow(r));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<AgentSessionBookmark>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      const hit = bookmarkRows.find((r) => matchWhere(r, where));
      return hit ? cloneRow(hit) : null;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Partial<AgentSessionBookmark>,
      ) => {
        let affected = 0;
        for (const row of bookmarkRows) {
          if (matchWhere(row, criteria)) {
            Object.assign(row, {
              ...patch,
              ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
              updatedAt: nextDate(),
            });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = bookmarkRows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(bookmarkRows[i], criteria)) {
          bookmarkRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
    manager: {
      transaction: jest.fn(async <T>(cb: (em: unknown) => Promise<T>) => {
        const snapshot = bookmarkRows.map(cloneRow);
        const em = {
          getRepository: (entity: unknown) => {
            if (entity === AgentSessionBookmark) return bookmarksRepo;
            if (entity === AgentSession) return sessionsRepo;
            throw new Error(`Unexpected entity repository: ${String(entity)}`);
          },
          query: jest.fn(async (sql: string) => {
            txQueries.push(sql);
            return [];
          }),
        };
        try {
          return await cb(em);
        } catch (err) {
          bookmarkRows.splice(0, bookmarkRows.length, ...snapshot);
          throw err;
        }
      }),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === AgentSessionBookmark) return bookmarksRepo;
        if (entity === AgentSession) return sessionsRepo;
        throw new Error(`Unexpected entity repository: ${String(entity)}`);
      }),
    },
  };

  const sessionsRepo = {
    find: jest.fn(async (opts?: FindManyOptions<AgentSession>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return sessionRows
        .filter((r) => matchWhere(r, where))
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<AgentSession>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      const hit = sessionRows.find((r) => matchWhere(r, where));
      return hit ? { ...hit } : null;
    }),
  };

  const auditService = {
    log: jest.fn(async (entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    }),
  };

  const service = new AgentSessionBookmarksService(
    bookmarksRepo as unknown as Repository<AgentSessionBookmark>,
    sessionsRepo as unknown as Repository<AgentSession>,
    auditService as never,
  );

  return {
    service,
    bookmarkRows,
    sessionRows,
    bookmarksRepo,
    sessionsRepo,
    auditLogs,
    txQueries,
  };
}

describe("AgentSessionBookmarksService", () => {
  describe("upsert 幂等、pinnedAt 维护与空行自动清理", () => {
    it("首次置顶自动写入 pinnedAt，重复置顶与修改其它字段保持原 pinnedAt 不变", async () => {
      const { service, bookmarkRows } = createHarness();

      const first = await runOwnershipScope(async () => {
        const res = await service.upsert(ALICE, SESS_ALICE_1, {
          pinned: true,
          tags: ["  urgent  ", "prod", "urgent"],
          color: "#3b82f6",
          note: "  跟进发布窗口  ",
        });
        expect(hasOwnershipAssertion("agent_session", "write")).toBe(true);
        return res;
      });

      expect(first.cleanedUp).toBe(false);
      expect(first.id).toBeTruthy();
      expect(first.pinned).toBe(true);
      expect(first.starred).toBe(false);
      expect(first.tags).toEqual(["urgent", "prod"]);
      expect(first.color).toBe("#3b82f6");
      expect(first.note).toBe("跟进发布窗口");
      expect(first.pinnedAt).toBeInstanceOf(Date);
      expect(bookmarkRows).toHaveLength(1);

      const originalPinnedAt = first.pinnedAt!.getTime();

      // 再次置顶并顺带开启星标，不传 tags/color/note：保留原值与原 pinnedAt
      const second = await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: true,
        starred: true,
      });
      expect(second.pinned).toBe(true);
      expect(second.starred).toBe(true);
      expect(second.tags).toEqual(["urgent", "prod"]);
      expect(second.color).toBe("#3b82f6");
      expect(second.note).toBe("跟进发布窗口");
      expect(second.pinnedAt?.getTime()).toBe(originalPinnedAt);

      // 取消置顶：pinnedAt 归 null，其余星标与标签保留
      const unpinned = await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: false,
      });
      expect(unpinned.pinned).toBe(false);
      expect(unpinned.pinnedAt).toBeNull();
      expect(unpinned.starred).toBe(true);
      expect(unpinned.tags).toEqual(["urgent", "prod"]);
    });

    it("全部为空且 pinned=false && starred=false 时自动清理空行且不落空记录", async () => {
      const { service, bookmarkRows } = createHarness();

      // 对尚无书签的会话写全空状态：不落库
      const noop = await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: false,
        starred: false,
        tags: [],
        color: null,
        note: "",
      });
      expect(noop.cleanedUp).toBe(true);
      expect(noop.id).toBeNull();
      expect(bookmarkRows).toHaveLength(0);

      // 先落一条仅置顶的书签
      await service.upsert(ALICE, SESS_ALICE_1, { pinned: true });
      expect(bookmarkRows).toHaveLength(1);

      // 取消置顶后变为全空，自动删行
      const cleaned = await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: false,
      });
      expect(cleaned.cleanedUp).toBe(true);
      expect(cleaned.id).toBeNull();
      expect(cleaned.pinned).toBe(false);
      expect(cleaned.starred).toBe(false);
      expect(cleaned.tags).toEqual([]);
      expect(cleaned.pinnedAt).toBeNull();
      expect(bookmarkRows).toHaveLength(0);
    });

    it("并发插入触发唯一约束 23505 时自动回读合并更新而不抛 500", async () => {
      const { service, bookmarkRows, bookmarksRepo } = createHarness();

      // 模拟首次 findOne 未命中，但 insert 时另一并发请求已先写入同一 (userId, sessionId)
      const originalFindOne = bookmarksRepo.findOne.getMockImplementation()!;
      let intercepted = false;
      bookmarksRepo.findOne.mockImplementationOnce(async () => {
        if (!intercepted) {
          intercepted = true;
          bookmarkRows.push({
            id: randomUUID(),
            userId: ALICE.id,
            sessionId: SESS_ALICE_1,
            pinned: true,
            starred: false,
            tags: ["existing"],
            color: null,
            note: null,
            pinnedAt: new Date("2026-01-01T00:00:00.000Z"),
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          });
          return null;
        }
        return originalFindOne();
      });

      const merged = await service.upsert(ALICE, SESS_ALICE_1, {
        starred: true,
      });
      expect(merged.cleanedUp).toBe(false);
      expect(merged.pinned).toBe(true);
      expect(merged.starred).toBe(true);
      expect(merged.tags).toEqual(["existing"]);
      expect(bookmarkRows).toHaveLength(1);
    });
  });

  describe("属主校验与跨用户隔离", () => {
    it("非属主且非交接接收人访问他人会话返回同形 404 且不落属主证据", async () => {
      const { service, bookmarkRows } = createHarness();

      await runOwnershipScope(async () => {
        await expect(
          service.upsert(BOB, SESS_ALICE_1, { pinned: true }),
        ).rejects.toThrow(NotFoundException);
        expect(hasOwnershipAssertion("agent_session", "write")).toBe(false);
      });

      await expect(
        service.upsert(ALICE, SESS_MISSING, { starred: true }),
      ).rejects.toThrow(NotFoundException);

      expect(bookmarkRows).toHaveLength(0);
    });

    it("交接接收人与管理员可维护各自私有书签，跨用户完全隔离互不干扰", async () => {
      const { service } = createHarness();

      await service.upsert(ALICE, SESS_SHARED_TO_BOB, {
        pinned: true,
        tags: ["alice-only"],
      });
      await service.upsert(BOB, SESS_SHARED_TO_BOB, {
        starred: true,
        tags: ["bob-only"],
      });
      await service.upsert(ADMIN, SESS_ALICE_1, {
        tags: ["audit"],
      });

      const aliceList = await service.list(ALICE);
      expect(aliceList.items).toHaveLength(1);
      expect(aliceList.items[0].tags).toEqual(["alice-only"]);
      expect(aliceList.tagCounts).toEqual([{ tag: "alice-only", count: 1 }]);

      const bobList = await service.list(BOB);
      expect(bobList.items).toHaveLength(1);
      expect(bobList.items[0].tags).toEqual(["bob-only"]);
      expect(bobList.items[0].pinned).toBe(false);
      expect(bobList.items[0].starred).toBe(true);
      expect(bobList.tagCounts).toEqual([{ tag: "bob-only", count: 1 }]);

      const adminList = await service.list(ADMIN);
      expect(adminList.items).toHaveLength(1);
      expect(adminList.items[0].sessionId).toBe(SESS_ALICE_1);
    });
  });

  describe("list 过滤、排序与全量 tagCounts 聚合", () => {
    it("按 pinned / starred / tag 过滤 items，但 tagCounts 始终返回用户全量可读标签计数", async () => {
      const { service, sessionRows } = createHarness();

      await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: true,
        starred: false,
        tags: ["prod", "p0"],
      });
      await service.upsert(ALICE, SESS_ALICE_2, {
        pinned: false,
        starred: true,
        tags: ["prod", "followup"],
      });
      await service.upsert(ALICE, SESS_SHARED_TO_BOB, {
        pinned: true,
        starred: true,
        tags: ["followup"],
      });

      // 全量列表：置顶优先（后置顶的排前），然后星标
      const all = await service.list(ALICE);
      expect(all.items.map((i) => i.sessionId)).toEqual([
        SESS_SHARED_TO_BOB,
        SESS_ALICE_1,
        SESS_ALICE_2,
      ]);
      expect(all.tagCounts).toEqual([
        { tag: "followup", count: 2 },
        { tag: "prod", count: 2 },
        { tag: "p0", count: 1 },
      ]);

      // 叠加过滤 ?pinned=true&tag=prod
      const filtered = await service.list(ALICE, {
        pinned: true,
        tag: "prod",
      });
      expect(filtered.items.map((i) => i.sessionId)).toEqual([SESS_ALICE_1]);
      // tagCounts 不受筛选收缩，方便切换标签云
      expect(filtered.tagCounts).toEqual([
        { tag: "followup", count: 2 },
        { tag: "prod", count: 2 },
        { tag: "p0", count: 1 },
      ]);

      // 过滤 ?starred=true
      const starredOnly = await service.list(ALICE, { starred: true });
      expect(starredOnly.items.map((i) => i.sessionId)).toEqual([
        SESS_SHARED_TO_BOB,
        SESS_ALICE_2,
      ]);

      // 若底层会话被删除，列表与 tagCounts 自动剔除不可读会话不泄露
      sessionRows.splice(
        sessionRows.findIndex((s) => s.id === SESS_ALICE_2),
        1,
      );
      const afterDelete = await service.list(ALICE);
      expect(afterDelete.items.map((i) => i.sessionId)).toEqual([
        SESS_SHARED_TO_BOB,
        SESS_ALICE_1,
      ]);
      expect(afterDelete.tagCounts).toEqual([
        { tag: "followup", count: 1 },
        { tag: "p0", count: 1 },
        { tag: "prod", count: 1 },
      ]);
    });
  });

  describe("batchTag 事务内逐条归属校验、标签上限与自动清理", () => {
    it("批量追加与移除标签幂等落库，移除后变空的记录自动清理，并落属主证据", async () => {
      const { service, bookmarkRows, bookmarksRepo } = createHarness();

      await service.upsert(ALICE, SESS_ALICE_1, {
        pinned: true,
        tags: ["draft", "keep"],
      });

      const addResult = await runOwnershipScope(async () => {
        const res = await service.batchTag(ALICE, {
          sessionIds: [SESS_ALICE_1, SESS_ALICE_2, SESS_ALICE_1],
          addTags: ["release", "keep"],
        });
        expect(hasOwnershipAssertion("agent_session", "write")).toBe(true);
        return res;
      });

      expect(bookmarksRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(addResult.processedCount).toBe(2);
      expect(addResult.updatedCount).toBe(2);
      expect(addResult.cleanedUpCount).toBe(0);
      expect(addResult.items[0].tags).toEqual(["draft", "keep", "release"]);
      expect(addResult.items[1].tags).toEqual(["release", "keep"]);
      expect(bookmarkRows).toHaveLength(2);

      // 批量移除：SESS_ALICE_1 仍置顶保留行，SESS_ALICE_2 标签全空自动清理
      const removeResult = await service.batchTag(ALICE, {
        sessionIds: [SESS_ALICE_1, SESS_ALICE_2],
        removeTags: ["draft", "keep", "release"],
      });
      expect(removeResult.processedCount).toBe(2);
      expect(removeResult.updatedCount).toBe(2);
      expect(removeResult.cleanedUpCount).toBe(1);
      expect(removeResult.items[0].id).toBeTruthy();
      expect(removeResult.items[0].pinned).toBe(true);
      expect(removeResult.items[0].tags).toEqual([]);
      expect(removeResult.items[1].id).toBeNull();
      expect(removeResult.items[1].tags).toEqual([]);
      expect(bookmarkRows).toHaveLength(1);
    });

    it("批次中混入任意他人会话时事务整体回滚，不产生半写入", async () => {
      const { service, bookmarkRows } = createHarness();

      await runOwnershipScope(async () => {
        await expect(
          service.batchTag(ALICE, {
            sessionIds: [SESS_ALICE_1, SESS_BOB_1],
            addTags: ["batch-a"],
          }),
        ).rejects.toThrow(NotFoundException);
        expect(hasOwnershipAssertion("agent_session", "write")).toBe(false);
      });

      expect(bookmarkRows).toHaveLength(0);
    });

    it("批次中任一会话合并标签超 10 个时事务整体回滚，已改会话一并撤销", async () => {
      const { service, bookmarkRows } = createHarness();

      await service.upsert(ALICE, SESS_ALICE_2, {
        tags: ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"],
      });

      await expect(
        service.batchTag(ALICE, {
          sessionIds: [SESS_ALICE_1, SESS_ALICE_2],
          addTags: ["new-a", "new-b"],
        }),
      ).rejects.toThrow(BadRequestException);

      // SESS_ALICE_1 的新增写入也因事务回滚而被撤销
      expect(bookmarkRows).toHaveLength(1);
      expect(bookmarkRows[0].sessionId).toBe(SESS_ALICE_2);
      expect(bookmarkRows[0].tags).toHaveLength(9);
    });
  });

  describe("输入防滥用校验与 DTO 约束", () => {
    it("服务层拦截超 10 个标签、空标签、超 32 字符标签、非法色标与超长备注", async () => {
      const { service } = createHarness();

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, {
          tags: Array.from(
            { length: MAX_SESSION_BOOKMARK_TAGS + 1 },
            (_, i) => `t${i}`,
          ),
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, { tags: ["   "] }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, { tags: ["x".repeat(33)] }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, { tags: ["bad\ntag"] }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, { color: "red; url(x)" }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.upsert(ALICE, SESS_ALICE_1, { note: "a".repeat(241) }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.batchTag(ALICE, { sessionIds: [SESS_ALICE_1] }),
      ).rejects.toThrow(BadRequestException);
    });

    it("DTO 校验器严格拦截查询布尔非法值、标签数/长度越界与批量超 50 会话", async () => {
      const validQuery = plainToInstance(ListSessionBookmarksQueryDto, {
        pinned: "true",
        starred: "false",
        tag: "urgent",
      });
      expect(await validate(validQuery)).toHaveLength(0);
      expect(validQuery.pinned).toBe(true);
      expect(validQuery.starred).toBe(false);

      const badQuery = plainToInstance(ListSessionBookmarksQueryDto, {
        pinned: "not-a-bool",
      });
      expect((await validate(badQuery)).length).toBeGreaterThan(0);

      const badUpsert = plainToInstance(UpsertSessionBookmarkDto, {
        tags: ["   "],
      });
      expect((await validate(badUpsert)).length).toBeGreaterThan(0);

      const tooManySessions = plainToInstance(BatchTagSessionBookmarksDto, {
        sessionIds: Array.from(
          { length: MAX_BATCH_TAG_SESSIONS + 1 },
          () => SESS_ALICE_1,
        ),
        addTags: ["ok"],
      });
      expect((await validate(tooManySessions)).length).toBeGreaterThan(0);
    });
  });

  describe("控制器守卫元数据与迁移对称幂等性", () => {
    it("写面端点挂 @WriteGuard('agent_session', { scope: 'ownership' }) 且全类不与 @Roles 共存", () => {
      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        AgentSessionBookmarksController,
      );
      expect(classRoles).toBeUndefined();

      for (const method of ["list", "upsert", "batchTag"] as const) {
        const handler = AgentSessionBookmarksController.prototype[method];
        expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      }

      const upsertGuard = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        AgentSessionBookmarksController.prototype.upsert,
      ) as WriteGuardMetadata | undefined;
      expect(upsertGuard).toEqual({
        resource: "agent_session",
        scope: "ownership",
      });

      const batchGuard = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        AgentSessionBookmarksController.prototype.batchTag,
      ) as WriteGuardMetadata | undefined;
      expect(batchGuard).toEqual({
        resource: "agent_session",
        scope: "ownership",
      });
    });

    it("迁移 AddAgentSessionBookmarks1790000000410 up/down 严格对称幂等", async () => {
      const migration = new AddAgentSessionBookmarks1790000000410();
      expect(migration.name).toBe("AddAgentSessionBookmarks1790000000410");

      const upSql: string[] = [];
      const downSql: string[] = [];
      const upRunner = {
        query: jest.fn(async (sql: string) => {
          upSql.push(sql);
        }),
      } as unknown as QueryRunner;
      const downRunner = {
        query: jest.fn(async (sql: string) => {
          downSql.push(sql);
        }),
      } as unknown as QueryRunner;

      await migration.up(upRunner);
      await migration.down(downRunner);

      expect(upSql).toHaveLength(3);
      expect(upSql[0]).toContain(
        'CREATE TABLE IF NOT EXISTS "agent_session_bookmarks"',
      );
      expect(upSql[0]).toContain('"user_id" integer NOT NULL');
      expect(upSql[1]).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_bookmarks_user_session"',
      );
      expect(upSql[2]).toContain(
        'CREATE INDEX IF NOT EXISTS "idx_agent_session_bookmarks_user_pinned"',
      );

      expect(downSql).toEqual([
        'DROP INDEX IF EXISTS "idx_agent_session_bookmarks_user_pinned"',
        'DROP INDEX IF EXISTS "uq_agent_session_bookmarks_user_session"',
        'DROP TABLE IF EXISTS "agent_session_bookmarks"',
      ]);
    });
  });
});
