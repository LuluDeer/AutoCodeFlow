import { IsNull } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { UserNotification } from "../entities/user-notification.entity";
import { UserNotificationService } from "../user-notification.service";

const ALICE = 2;
const BOB = 3;

/** 假仓储对 TypeORM IsNull() FindOperator 的最小模拟（真 PG 由切片 C 覆盖）。 */
function matchesReadAt(row: UserNotification, cond: unknown): boolean {
  const isNull =
    !!cond &&
    typeof cond === "object" &&
    (cond as { type?: string }).type === "isNull";
  return isNull ? row.readAt === null : row.readAt === cond;
}

/** 内存假仓储：findOne/update 的 where 逐字段模拟 TypeORM，归属过滤可证伪。 */
function makeRepo() {
  const rows: UserNotification[] = [];
  let seq = 0;
  const repo: any = {
    insert: jest.fn(async (row: any) => {
      seq += 1;
      rows.push({
        ...row,
        id: `note-${seq}`,
        createdAt: new Date(Date.UTC(2026, 0, seq)),
      } as UserNotification);
      return { identifiers: [{ id: row.id }] };
    }),
    findAndCount: jest.fn(async ({ where, order: _order, skip, take }: any) => {
      const matched = rows.filter((row) => row.userId === where.userId);
      const sorted = [...matched].sort((a, b) => {
        const cmp = b.createdAt.getTime() - a.createdAt.getTime();
        return cmp !== 0 ? cmp : b.id.localeCompare(a.id);
      });
      return [
        sorted.slice(skip ?? 0, (skip ?? 0) + (take ?? sorted.length)),
        matched.length,
      ];
    }),
    count: jest.fn(
      async ({ where }: any) =>
        rows.filter(
          (row) =>
            row.userId === where.userId && matchesReadAt(row, where.readAt),
        ).length,
    ),
    findOne: jest.fn(async ({ where }: any) => {
      return (
        rows.find(
          (row) => row.id === where.id && row.userId === where.userId,
        ) ?? null
      );
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of rows) {
        if (row.userId !== where.userId) continue;
        if (where.id !== undefined && row.id !== where.id) continue;
        if ("readAt" in where && !matchesReadAt(row, where.readAt)) continue;
        Object.assign(row, patch);
        affected += 1;
      }
      return { affected };
    }),
  };
  return { repo, rows };
}

async function seed(
  service: UserNotificationService,
  userId: number,
  count: number,
  read = false,
) {
  for (let i = 0; i < count; i += 1) {
    await service.create({
      userId,
      kind: "employee.grant.request.approved",
      payload: { requestId: `req-${i}`, employeeId: "emp-1" },
    });
  }
  if (read) {
    await service.markAllRead(userId);
  }
}

describe("UserNotificationService (R359)", () => {
  it("create 写入本人一行，返回含 kind/payload/readAt=null", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    const row = await service.create({
      userId: ALICE,
      kind: "employee.grant.request.rejected",
      payload: { requestId: "req-1", employeeId: "emp-1" },
    });
    expect(row).toMatchObject({
      userId: ALICE,
      kind: "employee.grant.request.rejected",
      payload: { requestId: "req-1", employeeId: "emp-1" },
      readAt: null,
    });
  });

  it("list 只返回本人行，createdAt DESC，分页 20/100 钳制，不泄露 userId", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    await seed(service, ALICE, 3);
    await seed(service, BOB, 2);

    const page1 = await service.list(ALICE, {
      page: 1,
      pageSize: 2,
    });
    expect(page1.total).toBe(3);
    expect(page1.data).toHaveLength(2);
    expect(page1.data.map((row) => row.id)).toEqual(["note-3", "note-2"]);
    expect(page1.data[0]).not.toHaveProperty("userId");

    const page2 = await service.list(ALICE, { page: 2, pageSize: 2 });
    expect(page2.data.map((row) => row.id)).toEqual(["note-1"]);

    const clamped = await service.list(ALICE, { pageSize: 999 });
    expect(clamped.pageSize).toBe(100);
  });

  it("unreadCount 只数本人未读行", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    await seed(service, ALICE, 2);
    await service.markAllRead(ALICE);
    await service.create({
      userId: ALICE,
      kind: "employee.grant.request.approved",
      payload: {},
    });
    await seed(service, BOB, 3);
    expect(await service.unreadCount(ALICE)).toEqual({ count: 1 });
    expect(await service.unreadCount(BOB)).toEqual({ count: 3 });
  });

  it("单条已读：仅本人行写 readAt，重复调用幂等且不再写库", async () => {
    const { repo, rows } = makeRepo();
    const service = new UserNotificationService(repo);
    await seed(service, ALICE, 1);
    const first = await service.markRead(ALICE, "note-1");
    expect(first.readAt).toBeInstanceOf(Date);
    expect(rows[0].readAt).toBeInstanceOf(Date);
    expect(repo.update).toHaveBeenCalledTimes(1);

    const second = await service.markRead(ALICE, "note-1");
    expect(second.readAt).toEqual(first.readAt);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it("单条已读：他人行与不存在行一律 404 NOTIFICATION_NOT_FOUND，零写入", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    await seed(service, ALICE, 1);
    await expect(service.markRead(BOB, "note-1")).rejects.toMatchObject({
      errorCode: "NOTIFICATION_NOT_FOUND",
      params: { notificationId: "note-1" },
    });
    await expect(service.markRead(ALICE, "missing")).rejects.toMatchObject({
      errorCode: "NOTIFICATION_NOT_FOUND",
    });
    expect(repo.update).not.toHaveBeenCalled();
    expect((await service.unreadCount(ALICE)).count).toBe(1);
  });

  it("全部已读：只更新本人未读行，updated 为实际行数且幂等", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    await seed(service, ALICE, 3);
    await seed(service, BOB, 2);
    expect(await service.markAllRead(ALICE)).toEqual({ updated: 3 });
    expect(await service.markAllRead(ALICE)).toEqual({ updated: 0 });
    expect((await service.unreadCount(ALICE)).count).toBe(0);
    expect((await service.unreadCount(BOB)).count).toBe(2);
    expect(repo.update).toHaveBeenCalledWith(
      { userId: ALICE, readAt: IsNull() },
      { readAt: expect.any(Date) },
    );
  });

  it("404 是 404 状态码 + NOTIFICATION_NOT_FOUND（AppError 按状态码改挂 Nest 原型）", async () => {
    const { repo } = makeRepo();
    const service = new UserNotificationService(repo);
    try {
      await service.markRead(ALICE, "note-x");
      throw new Error("应当抛出 NOTIFICATION_NOT_FOUND");
    } catch (err) {
      expect((err as AppError).errorCode).toBe("NOTIFICATION_NOT_FOUND");
      expect((err as AppError).getStatus()).toBe(404);
    }
  });
});
