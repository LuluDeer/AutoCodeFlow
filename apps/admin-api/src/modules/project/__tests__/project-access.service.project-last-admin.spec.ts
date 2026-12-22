import { ProjectAccessService } from "../project-access.service";
import { User } from "../../users/entities/user.entity";

/**
 * R33-C1：有效 admin = role='admin' 且 users.isActive=true。
 * 从 project-access.service.spec.ts 拆出，替身/断言逐条保留。
 */
describe("ProjectAccessService — R33-C1 有效 admin（users.isActive）", () => {
  type Row = {
    id: string;
    projectId: string;
    userId: number;
    role: string;
    createdAt: Date;
  };
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
    );

  // R33-C1：有效 admin = role='admin' 且 users.isActive=true。以下替身带
  // manager.transaction + admin/用户活跃状态：锁查询与联查 users 的计数查询
  // 都走事务内的同一个仓储。
  const makeActiveAwareRepo = (
    initial: Array<{ userId: number; role: string; active: boolean }>,
  ) => {
    const rows: Row[] = initial.map((r, i) => ({
      id: `m${i + 1}`,
      projectId: "p1",
      userId: r.userId,
      role: r.role,
      createdAt: new Date(i + 1),
    }));
    const active = new Map<number, boolean>(
      initial.map((r) => [r.userId, r.active]),
    );
    const makeQb = () => {
      let onlyActive = false;
      const qb: Record<string, jest.Mock> = {
        setLock: jest.fn(() => qb),
        innerJoin: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn((sql: string) => {
          if (sql.includes("u.isActive")) onlyActive = true;
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        getMany: jest.fn(async () => rows.filter((r) => r.role === "admin")),
        getCount: jest.fn(
          async () =>
            rows.filter(
              (r) =>
                r.role === "admin" &&
                (!onlyActive || active.get(r.userId) === true),
            ).length,
        ),
      };
      return qb;
    };
    const txRepo: Record<string, jest.Mock> = {
      findOne: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((r) => matches(r, where)) ?? null,
      ),
      find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((r) => matches(r, where)),
      ),
      update: jest.fn(
        async (
          where: Record<string, unknown>,
          patch: Record<string, unknown>,
        ) => {
          const hit = rows.filter((r) => matches(r, where));
          hit.forEach((r) => Object.assign(r, patch));
          return { affected: hit.length };
        },
      ),
      delete: jest.fn(async (where: Record<string, unknown>) => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (matches(rows[i], where)) rows.splice(i, 1);
        }
        return { affected: before - rows.length };
      }),
      create: jest.fn((x: unknown) => x),
      save: jest.fn(async (x: Record<string, unknown>) => {
        const row = {
          id: `m${rows.length + 1}`,
          createdAt: new Date(),
          ...x,
        } as Row;
        rows.push(row);
        return row;
      }),
      createQueryBuilder: jest.fn(() => makeQb()),
    };
    const usersRepo = {
      findOne: jest.fn(async ({ where }: { where: { id: number } }) =>
        active.has(where.id)
          ? { id: where.id, isActive: active.get(where.id) === true }
          : null,
      ),
    };
    const manager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === User ? usersRepo : txRepo,
      ),
      transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)),
    };
    (txRepo as Record<string, unknown>).manager = manager;
    const svc = new ProjectAccessService({ manager } as never, null as never);
    return { svc, repo: txRepo, rows, usersRepo, manager };
  };

  it("⑨ 已停用 admin 不算有效 admin：唯一活跃 admin 的 remove/降级/upsert 降级均 409", async () => {
    const h = makeActiveAwareRepo([
      { userId: 1, role: "admin", active: true },
      { userId: 2, role: "admin", active: false },
    ]);

    await expect(h.svc.removeMember("p1", 1)).rejects.toMatchObject({
      errorCode: "PROJECT_LAST_ADMIN",
      status: 409,
    });
    await expect(h.svc.updateMember("p1", 1, "viewer")).rejects.toMatchObject({
      errorCode: "PROJECT_LAST_ADMIN",
      status: 409,
    });
    await expect(h.svc.addMember("p1", 1, "editor")).rejects.toMatchObject({
      errorCode: "PROJECT_LAST_ADMIN",
      status: 409,
    });
    expect(h.repo.delete).not.toHaveBeenCalled();
    expect(h.repo.update).not.toHaveBeenCalled();
    expect(h.rows.map((r) => `${r.userId}:${r.role}`)).toEqual([
      "1:admin",
      "2:admin",
    ]);
    // 第二次 createQueryBuilder 是计数查询：联 users 且只计 isActive=true。
    const countQb = (h.repo.createQueryBuilder as jest.Mock).mock.results.map(
      (r: { value: Record<string, jest.Mock> }) => r.value,
    )[1];
    expect(countQb.innerJoin).toHaveBeenCalledWith(
      User,
      "u",
      "u.id = m.userId",
    );
    expect(countQb.andWhere).toHaveBeenCalledWith("u.isActive = true");
    expect(countQb.getCount).toHaveBeenCalled();
    // 目标账号 isActive 也从同一个事务 manager 的 User 仓储读。
    expect(h.usersRepo.findOne).toHaveBeenCalledWith({
      where: { id: 1 },
      select: { id: true, isActive: true },
    });
  });

  it("⑩ 已停用 admin 行不是有效 admin：可被移除/降级，仅剩停用 admin 也可清理", async () => {
    const h = makeActiveAwareRepo([
      { userId: 1, role: "admin", active: true },
      { userId: 2, role: "admin", active: false },
    ]);
    await expect(h.svc.removeMember("p1", 2)).resolves.toEqual({
      deleted: true,
    });
    expect(
      h.rows.filter((r) => r.role === "admin").map((r) => r.userId),
    ).toEqual([1]);

    const h2 = makeActiveAwareRepo([
      { userId: 1, role: "admin", active: true },
      { userId: 2, role: "admin", active: false },
    ]);
    await expect(h2.svc.updateMember("p1", 2, "viewer")).resolves.toMatchObject(
      { role: "viewer" },
    );
    expect(h2.rows.find((r) => r.userId === 2)?.role).toBe("viewer");

    const h3 = makeActiveAwareRepo([
      { userId: 3, role: "admin", active: false },
    ]);
    await expect(h3.svc.removeMember("p1", 3)).resolves.toEqual({
      deleted: true,
    });
    expect(h3.rows).toHaveLength(0);
  });
});
