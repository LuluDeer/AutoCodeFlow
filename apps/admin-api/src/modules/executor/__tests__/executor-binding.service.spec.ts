import { NotFoundException } from "@nestjs/common";
import type { Repository } from "typeorm";
import { ExecutorBindingService } from "../executor-binding.service";
import {
  ExecutorUserBinding,
  type ExecutorBindingSource,
} from "../entities/executor-user-binding.entity";

/**
 * Round3 D1 独立单测：内存 fake Repository，不连真 PG（对齐同目录
 * executor-dispatch-ranking.collaborator.spec.ts 的直构 harness 风格）。
 */
interface Row {
  id: string;
  executorId: string;
  userId: number;
  source: ExecutorBindingSource;
  createdAt: Date;
}

type Where = Partial<Pick<Row, "id" | "executorId" | "userId" | "source">>;

const T0 = new Date("2026-01-01T00:00:00.000Z");

function matches(row: Row, where: Where): boolean {
  return Object.keys(where).every(
    (key) => row[key as keyof Row] === where[key as keyof Where],
  );
}

function buildFakeRepo(seed: Array<Partial<Row>> = []) {
  let seq = 0;
  const rows: Row[] = seed.map((s) => ({
    id: s.id ?? `bind-${(seq += 1)}`,
    executorId: s.executorId ?? "executor-default",
    userId: s.userId ?? 1,
    source: s.source ?? "login",
    createdAt: s.createdAt ?? new Date(T0.getTime()),
  }));

  const findOne = jest.fn(
    async ({ where }: { where: Where }) =>
      rows.find((row) => matches(row, where)) ?? null,
  );
  const create = jest.fn(
    (partial: Partial<Row>) =>
      ({
        id: `bind-${(seq += 1)}`,
        executorId: partial.executorId ?? "executor-default",
        userId: partial.userId ?? 1,
        source: partial.source ?? "login",
        createdAt: new Date(),
      }) satisfies Row,
  );
  const save = jest.fn(async (row: Row) => {
    const idx = rows.findIndex(
      (r) =>
        r.id === row.id ||
        (r.executorId === row.executorId && r.userId === row.userId),
    );
    if (idx >= 0) {
      // 已存在行：id 与 createdAt 不可被 upsert 覆盖。
      const merged: Row = {
        ...rows[idx],
        ...row,
        id: rows[idx].id,
        createdAt: rows[idx].createdAt,
      };
      rows[idx] = merged;
      return merged;
    }
    const inserted: Row = {
      ...row,
      id: row.id ?? `bind-${(seq += 1)}`,
      createdAt: row.createdAt ?? new Date(),
    };
    rows.push(inserted);
    return inserted;
  });
  const find = jest.fn(
    async ({
      where,
      order,
    }: {
      where?: Where;
      order?: { createdAt?: "ASC" | "DESC" };
    } = {}) => {
      const filtered = rows.filter((row) => !where || matches(row, where));
      const dir = order?.createdAt === "DESC" ? -1 : 1;
      return [...filtered].sort(
        (a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir,
      );
    },
  );
  const count = jest.fn(
    async ({ where }: { where?: Where } = {}) =>
      rows.filter((row) => !where || matches(row, where)).length,
  );
  const del = jest.fn(async (where: Where) => {
    const before = rows.length;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (matches(rows[i], where)) rows.splice(i, 1);
    }
    return { affected: before - rows.length };
  });

  return {
    rows,
    spies: { findOne, create, save, find, count, del },
    repo: { findOne, create, save, find, count, delete: del },
  };
}

function makeService(
  fake: ReturnType<typeof buildFakeRepo>,
): ExecutorBindingService {
  return new ExecutorBindingService(
    fake.repo as unknown as Repository<ExecutorUserBinding>,
  );
}

async function caught(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err: unknown) {
    return err;
  }
  throw new Error("expected rejection but the promise resolved");
}

describe("ExecutorBindingService（D1 数据层，内存 fake Repository）", () => {
  it("bind 幂等：同 (executorId,userId,source) 重绑不新增行、createdAt 不变", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    const first = await svc.bind("e1", 7, "login");
    const second = await svc.bind("e1", 7, "login");

    expect(fake.rows).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);
    expect(fake.spies.save).toHaveBeenCalledTimes(1);
  });

  it("bind 幂等 upsert：已存在行只更新 source，id/createdAt 保持", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    const first = await svc.bind("e1", 7, "login");
    const updated = await svc.bind("e1", 7, "direct");

    expect(updated.source).toBe("direct");
    expect(updated.id).toBe(first.id);
    expect(updated.createdAt).toBe(first.createdAt);
    expect(fake.rows).toHaveLength(1);
  });

  it("unbind 删除存在的绑定返回 true，重复解绑返回 false", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");

    expect(await svc.unbind("e1", 7)).toBe(true);
    expect(fake.rows).toHaveLength(0);
    expect(await svc.unbind("e1", 7)).toBe(false);
  });

  it("isBound 正：已绑定返回 true", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");

    expect(await svc.isBound(7, "e1")).toBe(true);
  });

  it("isBound 反：未绑定 / 跨用户 / 跨设备均返回 false", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");

    expect(await svc.isBound(8, "e1")).toBe(false);
    expect(await svc.isBound(7, "e2")).toBe(false);
    expect(await svc.isBound(99, "e9")).toBe(false);
  });

  it("listUserExecutors：单用户多设备返回全部绑定行（带 source）", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");
    await svc.bind("e2", 7, "direct");
    await svc.bind("e3", 8, "login");

    const rows = await svc.listUserExecutors(7);
    expect(rows.map((r) => r.executorId)).toEqual(["e1", "e2"]);
    expect(rows.map((r) => r.source)).toEqual(["login", "direct"]);
    expect(rows.every((r) => r.userId === 7)).toBe(true);
  });

  it("listExecutorUsers：多用户共设备返回全部绑定行", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");
    await svc.bind("e1", 8, "direct");
    await svc.bind("e2", 9, "login");

    const rows = await svc.listExecutorUsers("e1");
    expect(rows.map((r) => r.userId).sort()).toEqual([7, 8]);
    expect(rows.every((r) => r.executorId === "e1")).toBe(true);
  });

  it("assertUserCanManage：isAdmin=true 直接放行，零仓储查询", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);

    await expect(
      svc.assertUserCanManage(999, "never-bound", true),
    ).resolves.toBeUndefined();
    expect(fake.spies.count).not.toHaveBeenCalled();
    expect(fake.spies.findOne).not.toHaveBeenCalled();
  });

  it("assertUserCanManage：属主放行", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");

    await expect(
      svc.assertUserCanManage(7, "e1", false),
    ).resolves.toBeUndefined();
  });

  it("assertUserCanManage：非属主（他人已绑定）抛 NotFoundException", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);
    await svc.bind("e1", 7, "login");

    const err = await caught(() => svc.assertUserCanManage(8, "e1", false));
    // AppError(404) 刻意把原型对齐 NotFoundException（见 app-error.ts），
    // 所以仍断 404 类，同时钉住业务码——裸 NotFoundException 没有 errorCode。
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as { errorCode?: string }).errorCode).toBe(
      "EXECUTOR_NOT_FOUND",
    );
  });

  it("assertUserCanManage：设备无任何绑定也抛同一 404（不泄漏存在性）", async () => {
    const fake = buildFakeRepo();
    const svc = makeService(fake);

    const err = await caught(() => svc.assertUserCanManage(7, "e1", false));
    // AppError(404) 刻意把原型对齐 NotFoundException（见 app-error.ts），
    // 所以仍断 404 类，同时钉住业务码——裸 NotFoundException 没有 errorCode。
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as { errorCode?: string }).errorCode).toBe(
      "EXECUTOR_NOT_FOUND",
    );
  });
});
