import { FindOperator } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AnnouncementsService } from "../announcements.service";
import type { Announcement } from "../entities/announcement.entity";
import { AnnouncementRead } from "../entities/announcement-read.entity";

/**
 * W7-1 公司公告与已读回执服务单测（内存替身仓储，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 普通用户可见面：published + 未过期 + 受众（all / role / project）匹配；
 *      不可见与不存在同形 404；ADMIN 详情可见任意，列表默认可见、scope=all 全量；
 *  (b) 未读计数与 read 标记（已读回执批量判定）；
 *  (c) 创建 / 更新 / 发布 / 归档 / 删除的管理员门控与错误码
 *      （403 FORBIDDEN、409 INVALID_STATE、400 INVALID_AUDIENCE）；
 *  (d) 已读回执幂等（重复调用不重复插入，返回首次已读时间）；
 *  (e) 删除在事务内同时清理 reads 与公告；
 *  (f) 审计 fail-open（审计抛错不阻断业务）。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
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

const baseDate = new Date("2026-12-24T10:00:00Z");
const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";
const ID_D = "44444444-4444-4444-8444-444444444444";
const ID_E = "55555555-5555-4555-8555-555555555555";
const ID_F = "66666666-6666-4666-8666-666666666666";
const ID_G = "77777777-7777-4777-8777-777777777777";
const ID_H = "88888888-8888-4888-8888-888888888888";

function seedAnnouncement(overrides: Partial<Announcement> = {}): Announcement {
  return {
    id: ID_A,
    title: "公告",
    content: "正文",
    category: null,
    priority: "normal",
    audienceType: "all",
    audienceRoles: [],
    audienceProjectIds: [],
    status: "published",
    pinned: false,
    publishedAt: baseDate,
    expiresAt: null,
    createdByUserId: "1",
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

/** 构造一组合法公告：A 置顶已读 / B 角色 / C 草稿 / D 过期 / E 项目 / F 角色admin / G 未来过期 / H 归档。 */
function seedAnnouncements(): Announcement[] {
  return [
    seedAnnouncement({ id: ID_A, title: "置顶公告", pinned: true }),
    seedAnnouncement({
      id: ID_B,
      title: "角色公告",
      audienceType: "role",
      audienceRoles: ["user"],
    }),
    seedAnnouncement({
      id: ID_C,
      title: "草稿公告",
      status: "draft",
      publishedAt: null,
    }),
    seedAnnouncement({
      id: ID_D,
      title: "过期公告",
      expiresAt: pastDate,
    }),
    seedAnnouncement({
      id: ID_E,
      title: "项目公告",
      audienceType: "project",
      audienceProjectIds: ["proj-1"],
    }),
    seedAnnouncement({
      id: ID_F,
      title: "管理员公告",
      audienceType: "role",
      audienceRoles: ["admin"],
    }),
    seedAnnouncement({
      id: ID_G,
      title: "长期公告",
      expiresAt: futureDate,
    }),
    seedAnnouncement({
      id: ID_H,
      title: "归档公告",
      status: "archived",
    }),
  ];
}

// ── 轻量 FindOptionsWhere 求值器（只覆盖本服务用到的操作符） ────────────────

function evalOperator(actual: unknown, op: FindOperator<unknown>): boolean {
  switch (op.type) {
    case "isNull":
      return actual === null || actual === undefined;
    case "moreThan": {
      if (!(actual instanceof Date)) return false;
      return actual.getTime() > new Date(op.value as Date).getTime();
    }
    case "in":
      return (op.value as unknown[]).includes(actual);
    case "not": {
      const child = op.child;
      if (child) return !evalOperator(actual, child);
      return actual !== op.value;
    }
    case "or": {
      const values = op.value as FindOperator<unknown>[];
      return (
        Array.isArray(values) &&
        values.some((inner) => evalOperator(actual, inner))
      );
    }
    case "raw": {
      const params = op.objectLiteralParameters ?? {};
      const probes = Object.values(params).map((value) => {
        try {
          return JSON.parse(String(value)) as unknown;
        } catch {
          return value;
        }
      });
      return probes.some((probe) => {
        if (!Array.isArray(actual) || !Array.isArray(probe)) return false;
        return probe.some((item) => actual.includes(item));
      });
    }
    default:
      return true;
  }
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) return evalOperator(actual, expected);
  return actual === expected;
}

function matchesWhere(row: Record<string, unknown>, where: unknown): boolean {
  if (!where) return true;
  if (Array.isArray(where)) {
    return where.some((condition) => matchesWhere(row, condition));
  }
  if (typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(
    ([key, value]) => matchesValue(row[key], value),
  );
}

function compareRows(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  order: Record<string, "ASC" | "DESC">,
): number {
  for (const [key, direction] of Object.entries(order)) {
    const av = a[key];
    const bv = b[key];
    if (av === bv) continue;
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull || bNull) {
      const nullFirst = direction === "DESC";
      if (aNull && bNull) continue;
      return aNull === nullFirst ? -1 : 1;
    }
    const aVal = av instanceof Date ? av.getTime() : av;
    const bVal = bv instanceof Date ? bv.getTime() : bv;
    const cmp = aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
    if (cmp !== 0) return direction === "ASC" ? cmp : -cmp;
  }
  return 0;
}

interface MembershipSeed {
  userId: number;
  projectId: string;
}

interface RepoOptions {
  memberships?: MembershipSeed[];
  queryError?: boolean;
}

function makeFakeRepos(
  seedAnnouncements: Announcement[],
  seedReads: AnnouncementRead[],
  options: RepoOptions = {},
) {
  let seq = 0;
  const nextId = () =>
    "00000000-0000-4000-8000-" + String(++seq).padStart(12, "0");

  const announcementRows = seedAnnouncements.map((row) => ({ ...row }));
  const readRows = seedReads.map((row) => ({ ...row }));

  const reads = {
    rows: readRows,
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        readRows.find((row) => matchesWhere(row, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: { where?: unknown } = {}) =>
      readRows.filter((row) => matchesWhere(row, where)),
    ),
    create: jest.fn((partial: Partial<AnnouncementRead>) => ({ ...partial })),
    save: jest.fn(async (entity: AnnouncementRead) => {
      const duplicate = readRows.find(
        (row) =>
          row.announcementId === entity.announcementId &&
          row.userId === entity.userId,
      );
      if (duplicate) {
        const err = new Error("duplicate key") as Error & { code?: string };
        err.code = "23505";
        throw err;
      }
      const saved: AnnouncementRead = {
        id: entity.id ?? nextId(),
        announcementId: entity.announcementId,
        userId: entity.userId,
        readAt: entity.readAt ?? new Date(),
      };
      readRows.push(saved);
      return saved;
    }),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = readRows.length - 1; i >= 0; i -= 1) {
        if (
          matchesWhere(readRows[i] as unknown as Record<string, unknown>, where)
        ) {
          readRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };

  const manager = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (options.queryError) throw new Error("project_members unavailable");
      if (!sql.includes("project_members")) return [];
      const userId = Number(params[0]);
      return (options.memberships ?? [])
        .filter((item) => item.userId === userId)
        .map((item) => ({ projectId: item.projectId }));
    }),
    transaction: jest.fn(
      async <T>(
        work: (em: {
          getRepository: (entity: unknown) => unknown;
        }) => Promise<T>,
      ): Promise<T> =>
        work({
          getRepository: (entity: unknown) =>
            entity === AnnouncementRead ? reads : announcements,
        }),
    ),
  };

  const announcements = {
    rows: announcementRows,
    manager,
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        announcementRows.find((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, where),
        ) ?? null,
    ),
    findAndCount: jest.fn(
      async ({
        where,
        order = {},
        skip = 0,
        take = 20,
      }: {
        where?: unknown;
        order?: Record<string, "ASC" | "DESC">;
        skip?: number;
        take?: number;
      }) => {
        const filtered = announcementRows
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, where),
          )
          .sort((a, b) =>
            compareRows(
              a as unknown as Record<string, unknown>,
              b as unknown as Record<string, unknown>,
              order,
            ),
          );
        return [filtered.slice(skip, skip + take), filtered.length] as const;
      },
    ),
    count: jest.fn(
      async ({ where }: { where?: unknown } = {}) =>
        announcementRows.filter((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, where),
        ).length,
    ),
    create: jest.fn((partial: Partial<Announcement>) => ({ ...partial })),
    save: jest.fn(async (entity: Announcement) => {
      const now = new Date();
      const saved: Announcement = {
        id: entity.id ?? nextId(),
        title: entity.title,
        content: entity.content,
        category: entity.category ?? null,
        priority: entity.priority ?? "normal",
        audienceType: entity.audienceType ?? "all",
        audienceRoles: entity.audienceRoles ?? [],
        audienceProjectIds: entity.audienceProjectIds ?? [],
        status: entity.status ?? "draft",
        pinned: entity.pinned ?? false,
        publishedAt: entity.publishedAt ?? null,
        expiresAt: entity.expiresAt ?? null,
        createdByUserId: entity.createdByUserId,
        createdAt: entity.createdAt ?? now,
        updatedAt: entity.updatedAt ?? now,
      };
      announcementRows.push(saved);
      return saved;
    }),
    update: jest.fn(
      async (where: Record<string, unknown>, patch: Partial<Announcement>) => {
        const matched = announcementRows.filter((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, where),
        );
        for (const row of matched) Object.assign(row, patch);
        return { affected: matched.length, raw: [], generatedMaps: [] };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = announcementRows.length - 1; i >= 0; i -= 1) {
        if (
          matchesWhere(
            announcementRows[i] as unknown as Record<string, unknown>,
            where,
          )
        ) {
          announcementRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };

  return { announcements, reads, manager };
}

function makeService(
  options: {
    announcements?: Announcement[];
    reads?: AnnouncementRead[];
    memberships?: MembershipSeed[];
    queryError?: boolean;
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const repos = makeFakeRepos(
    options.announcements ?? seedAnnouncements(),
    options.reads ?? [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        announcementId: ID_A,
        userId: String(ALICE.id),
        readAt: baseDate,
      },
    ],
    {
      memberships: options.memberships ?? [
        { userId: ALICE.id, projectId: "proj-1" },
      ],
      queryError: options.queryError,
    },
  );
  const audit =
    options.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : options.audit;
  const service = new AnnouncementsService(
    repos.announcements as never,
    repos.reads as never,
    audit as never,
  );
  return { service, ...repos, audit };
}

async function expectAppError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("AnnouncementsService", () => {
  describe("可见面", () => {
    it("普通用户列表只返回 published + 未过期 + 受众匹配的公告，并带 read 标记", async () => {
      const { service } = makeService();

      const result = await service.list(ALICE, { page: 1, pageSize: 20 });
      const ids = result.items.map((item) => item.id).sort();

      expect(ids).toEqual([ID_A, ID_B, ID_E, ID_G].sort());
      expect(result.total).toBe(4);
      expect(result.items.find((item) => item.id === ID_A)?.read).toBe(true);
      expect(result.items.find((item) => item.id === ID_B)?.read).toBe(false);
    });

    it("普通用户传非 published 状态过滤返回空列表", async () => {
      const { service } = makeService();

      const result = await service.list(ALICE, {
        page: 1,
        pageSize: 20,
        status: "draft",
      });
      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
    });

    it("ADMIN 默认同样走可见过滤；scope=all 可看全部含草稿 / 归档", async () => {
      const { service } = makeService();

      const defaultList = await service.list(ADMIN, { page: 1, pageSize: 20 });
      expect(defaultList.total).toBe(3);
      expect(defaultList.items.map((item) => item.id).sort()).toEqual(
        [ID_A, ID_F, ID_G].sort(),
      );

      const all = await service.list(ADMIN, {
        page: 1,
        pageSize: 20,
        scope: "all",
      });
      expect(all.total).toBe(8);
      expect(all.items.map((item) => item.id)).toEqual(
        expect.arrayContaining([ID_C, ID_D, ID_H]),
      );
    });

    it("普通用户传 scope=all 不会放宽可见面", async () => {
      const { service } = makeService();
      const result = await service.list(ALICE, {
        page: 1,
        pageSize: 20,
        scope: "all",
      });
      expect(result.total).toBe(4);
    });

    it("详情：不可见与不存在同形 404；ADMIN 可见任意", async () => {
      const { service } = makeService();

      await expectAppError(
        service.get(ALICE, ID_C),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
      await expectAppError(
        service.get(ALICE, ID_D),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
      await expectAppError(
        service.get(ALICE, ID_F),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
      await expectAppError(
        service.get(ALICE, "99999999-9999-4999-8999-999999999999"),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );

      const visible = await service.get(ALICE, ID_A);
      expect(visible.id).toBe(ID_A);
      expect(visible.read).toBe(true);

      const draft = await service.get(ADMIN, ID_C);
      expect(draft.status).toBe("draft");
    });

    it("项目受众依赖 project_members；查询失败按不匹配处理不抛错", async () => {
      const ok = makeService();
      await expect(ok.service.get(ALICE, ID_E)).resolves.toMatchObject({
        id: ID_E,
      });

      const failed = makeService({ queryError: true });
      await expectAppError(
        failed.service.get(ALICE, ID_E),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
      const list = await failed.service.list(ALICE, { page: 1, pageSize: 20 });
      expect(list.items.map((item) => item.id)).not.toContain(ID_E);
    });

    it("未读计数 = 可见公告数 - 当前用户已读数", async () => {
      const { service } = makeService();
      await expect(service.unreadCount(ALICE)).resolves.toEqual({ count: 3 });

      const noneRead = makeService({ reads: [] });
      await expect(noneRead.service.unreadCount(ALICE)).resolves.toEqual({
        count: 4,
      });
    });
  });

  describe("管理面写操作", () => {
    it("非管理员创建 / 更新 / 发布 / 归档 / 删除一律 403 FORBIDDEN", async () => {
      const { service } = makeService();

      await expectAppError(
        service.create(ALICE, { title: "标题", content: "正文" }),
        "ANNOUNCEMENT_FORBIDDEN",
        403,
      );
      await expectAppError(
        service.update(ALICE, ID_A, { title: "改标题" }),
        "ANNOUNCEMENT_FORBIDDEN",
        403,
      );
      await expectAppError(
        service.publish(ALICE, ID_C),
        "ANNOUNCEMENT_FORBIDDEN",
        403,
      );
      await expectAppError(
        service.archive(ALICE, ID_A),
        "ANNOUNCEMENT_FORBIDDEN",
        403,
      );
      await expectAppError(
        service.remove(ALICE, ID_A),
        "ANNOUNCEMENT_FORBIDDEN",
        403,
      );
    });

    it("ADMIN 创建默认落草稿并写审计；受众字段与 expiresAt 校验", async () => {
      const { service, announcements, audit } = makeService();

      const created = await service.create(ADMIN, {
        title: "新公告",
        content: "正文内容",
      });
      expect(created.status).toBe("draft");
      expect(created.priority).toBe("normal");
      expect(created.audienceType).toBe("all");
      expect(created.audienceRoles).toEqual([]);
      expect(created.audienceProjectIds).toEqual([]);
      expect(created.pinned).toBe(false);
      expect(created.publishedAt).toBeNull();
      expect(created.read).toBe(false);
      expect(announcements.rows).toHaveLength(9);
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.create",
          resource: "announcement",
          resourceId: created.id,
        }),
      );

      await expectAppError(
        service.create(ADMIN, {
          title: "角色公告",
          content: "正文",
          audienceType: "role",
        }),
        "ANNOUNCEMENT_INVALID_AUDIENCE",
        400,
      );
      await expectAppError(
        service.create(ADMIN, {
          title: "项目公告",
          content: "正文",
          audienceType: "project",
          audienceProjectIds: [],
        }),
        "ANNOUNCEMENT_INVALID_AUDIENCE",
        400,
      );
      await expectAppError(
        service.create(ADMIN, {
          title: "过期公告",
          content: "正文",
          expiresAt: pastDate.toISOString(),
        }),
        "INVALID_VALUE_FORMAT",
        400,
      );

      const roleAnnouncement = await service.create(ADMIN, {
        title: "角色公告",
        content: "正文",
        audienceType: "role",
        audienceRoles: ["user", "user"],
        audienceProjectIds: ["proj-1"],
        expiresAt: futureDate.toISOString(),
      });
      expect(roleAnnouncement.audienceType).toBe("role");
      expect(roleAnnouncement.audienceRoles).toEqual(["user"]);
      expect(roleAnnouncement.audienceProjectIds).toEqual([]);
      expect(roleAnnouncement.expiresAt).toBeInstanceOf(Date);
    });

    it("ADMIN 更新字段；已归档 409；受众缺省沿用旧值校验", async () => {
      const { service, announcements, audit } = makeService();

      const updated = await service.update(ADMIN, ID_A, {
        title: "新标题",
        content: "新正文",
        category: "行政",
        priority: "urgent",
        pinned: false,
        expiresAt: null,
      });
      expect(updated.title).toBe("新标题");
      expect(updated.content).toBe("新正文");
      expect(updated.category).toBe("行政");
      expect(updated.priority).toBe("urgent");
      expect(updated.pinned).toBe(false);
      expect(updated.expiresAt).toBeNull();
      expect(announcements.rows.find((row) => row.id === ID_A)?.title).toBe(
        "新标题",
      );
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.update",
          resource: "announcement",
          resourceId: ID_A,
        }),
      );

      await expectAppError(
        service.update(ADMIN, ID_H, { content: "改归档内容" }),
        "ANNOUNCEMENT_INVALID_STATE",
        409,
      );

      await expectAppError(
        service.update(ADMIN, ID_A, { audienceType: "role" }),
        "ANNOUNCEMENT_INVALID_AUDIENCE",
        400,
      );

      const audienceUpdated = await service.update(ADMIN, ID_B, {
        audienceType: "project",
        audienceProjectIds: ["proj-1", "proj-2"],
      });
      expect(audienceUpdated.audienceType).toBe("project");
      expect(audienceUpdated.audienceRoles).toEqual([]);
      expect(audienceUpdated.audienceProjectIds).toEqual(["proj-1", "proj-2"]);
    });

    it("发布：draft → published 写 publishedAt；重复发布 / 非 draft 409", async () => {
      const { service, announcements, audit } = makeService();

      const published = await service.publish(ADMIN, ID_C);
      expect(published.status).toBe("published");
      expect(published.publishedAt).toBeInstanceOf(Date);
      expect(announcements.rows.find((row) => row.id === ID_C)?.status).toBe(
        "published",
      );
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.publish",
          resource: "announcement",
          resourceId: ID_C,
        }),
      );

      await expectAppError(
        service.publish(ADMIN, ID_C),
        "ANNOUNCEMENT_INVALID_STATE",
        409,
      );
      await expectAppError(
        service.publish(ADMIN, ID_H),
        "ANNOUNCEMENT_INVALID_STATE",
        409,
      );
    });

    it("归档：draft/published → archived；重复归档 409", async () => {
      const { service, announcements, audit } = makeService();

      const archived = await service.archive(ADMIN, ID_A);
      expect(archived.status).toBe("archived");
      expect(announcements.rows.find((row) => row.id === ID_A)?.status).toBe(
        "archived",
      );
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.archive",
          resource: "announcement",
          resourceId: ID_A,
        }),
      );

      const archivedDraft = await service.archive(ADMIN, ID_C);
      expect(archivedDraft.status).toBe("archived");

      await expectAppError(
        service.archive(ADMIN, ID_A),
        "ANNOUNCEMENT_INVALID_STATE",
        409,
      );
    });

    it("删除：事务内同时删 reads 与公告并写审计", async () => {
      const { service, announcements, reads, manager, audit } = makeService();

      await service.remove(ADMIN, ID_A);

      expect(manager.transaction).toHaveBeenCalledTimes(1);
      expect(reads.delete).toHaveBeenCalledWith({ announcementId: ID_A });
      expect(announcements.delete).toHaveBeenCalledWith({ id: ID_A });
      expect(announcements.rows.find((row) => row.id === ID_A)).toBeUndefined();
      expect(
        reads.rows.find((row) => row.announcementId === ID_A),
      ).toBeUndefined();
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.delete",
          resource: "announcement",
          resourceId: ID_A,
        }),
      );

      await expectAppError(
        service.remove(ADMIN, "99999999-9999-4999-8999-999999999999"),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
    });
  });

  describe("已读回执", () => {
    it("可见公告写入回执；重复调用幂等返回首次 readAt", async () => {
      const { service, reads, audit } = makeService();

      const first = await service.markRead(ALICE, ID_E);
      expect(first.announcementId).toBe(ID_E);
      expect(first.readAt).toBeInstanceOf(Date);
      expect(
        reads.rows.filter((row) => row.announcementId === ID_E),
      ).toHaveLength(1);

      const second = await service.markRead(ALICE, ID_E);
      expect(second.readAt).toEqual(first.readAt);
      expect(
        reads.rows.filter((row) => row.announcementId === ID_E),
      ).toHaveLength(1);
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "announcement.read",
          resource: "announcement",
          resourceId: ID_E,
        }),
      );
    });

    it("不可见公告写回执 404；ADMIN 可对草稿写回执", async () => {
      const { service, reads } = makeService();

      await expectAppError(
        service.markRead(ALICE, ID_C),
        "ANNOUNCEMENT_NOT_FOUND",
        404,
      );
      expect(
        reads.rows.find((row) => row.announcementId === ID_C),
      ).toBeUndefined();

      const adminReceipt = await service.markRead(ADMIN, ID_C);
      expect(adminReceipt.announcementId).toBe(ID_C);
    });

    it("并发重复命中唯一约束时回读既有回执（23505 兜底）", async () => {
      const { service, reads } = makeService({ reads: [] });
      const originalSave = reads.save.getMockImplementation();
      reads.save.mockImplementationOnce(async (entity: AnnouncementRead) => {
        // 模拟并发插入：先落一条同键行，再抛唯一冲突。
        reads.rows.push({
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          announcementId: entity.announcementId,
          userId: entity.userId,
          readAt: new Date("2026-12-24T09:00:00Z"),
        });
        const err = new Error("duplicate key") as Error & { code?: string };
        err.code = "23505";
        throw err;
      });

      const result = await service.markRead(ALICE, ID_E);
      expect(result.readAt).toEqual(new Date("2026-12-24T09:00:00Z"));
      expect(
        reads.rows.filter((row) => row.announcementId === ID_E),
      ).toHaveLength(1);
      if (originalSave) reads.save.mockImplementation(originalSave);
    });
  });

  it("审计 fail-open：审计抛错不阻断业务写入", async () => {
    const failingAudit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const { service } = makeService({ audit: failingAudit });

    const created = await service.create(ADMIN, {
      title: "审计失败也成功",
      content: "正文",
    });
    expect(created.id).toBeTruthy();
    expect(failingAudit.log).toHaveBeenCalled();
  });
});
