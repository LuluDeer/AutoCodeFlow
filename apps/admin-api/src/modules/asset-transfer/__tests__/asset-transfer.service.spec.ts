import { AssetTransferService } from "../asset-transfer.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../modules/users/entities/user.entity";

/** 极简内存仓储：where 只匹配等值字段。 */
function memoryRepo<T extends Record<string, any>>(rows: T[] = []) {
  const state: T[] = [...rows];
  const matches = (row: T, where?: Record<string, unknown>) => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => row[k] === v);
  };
  return {
    state,
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) =>
      state.filter((r) => matches(r, opts?.where)),
    ),
    findOne: jest.fn(
      async (opts?: { where?: Record<string, unknown> }) =>
        state.find((r) => matches(r, opts?.where)) ?? null,
    ),
    save: jest.fn(async (row: T | T[]) => {
      const saved = (Array.isArray(row) ? row : [row]).map((r) => ({
        id: r.id ?? `id-${state.length}`,
        ...r,
      }));
      state.push(...saved);
      return Array.isArray(row) ? saved : saved[0];
    }),
    create: jest.fn((data: Record<string, unknown>) => ({ ...data })),
  };
}

const alice: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@x.local",
  role: UserRole.USER,
  isActive: true,
};
const bob: AuthUser = {
  id: 102,
  username: "bob",
  email: "bob@x.local",
  role: UserRole.USER,
  isActive: true,
};
const admin: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@x.local",
  role: UserRole.ADMIN,
  isActive: true,
};

function pendingReport(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "r1",
    fromUserId: 101,
    toUserId: 102,
    initiatorId: 101,
    status: "pending_confirmation",
    reason: null,
    items: [{ kind: "kb_doc", count: 1, ids: ["kb-1"], labels: ["操作手册"] }],
    resultSummary: null,
    confirmedBy: null,
    confirmedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function makeService(repo: unknown, userRepo: unknown, dataSource: unknown) {
  const audit = { log: jest.fn() };
  const service = new AssetTransferService(
    repo as never,
    userRepo as never,
    dataSource as never,
    audit as never,
  );
  return { service, audit };
}

describe("AssetTransferService 权限与发起", () => {
  it("预览：非本人且非管理员 → 403", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(
      service.preview(alice, { fromUserId: 102 }),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_FORBIDDEN" });
  });

  it("预览：管理员可代他人盘点", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    const result = await service.preview(admin, { fromUserId: 102 });
    expect(result.items).toEqual([]);
    expect(ds.query).toHaveBeenCalled();
  });

  it("发起：原持有人与接收人为同一人 → 400", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([alice]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(
      service.create(alice, { fromUserId: 101, toUserId: 101 }),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_SELF_TRANSFER" });
  });

  it("发起：接收人不存在或已停用 → 400", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(
      service.create(alice, { fromUserId: 101, toUserId: 102 }),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_TARGET_INVALID" });
  });

  it("发起：已有待确认单 → 409", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(
      service.create(alice, { fromUserId: 101, toUserId: 102 }),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_PENDING_EXISTS" });
  });

  it("发起：非本人且非管理员 → 403", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    const someone = { ...alice, id: 103 };
    await expect(
      service.create(someone, { fromUserId: 101, toUserId: 102 }),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_FORBIDDEN" });
  });

  it("发起：成功落库待确认单，快照 items 落表", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([bob]);
    const ds = {
      query: jest.fn(async () => [{ id: "kb-1", label: "操作手册" }]),
    };
    const { service, audit } = makeService(repo, userRepo, ds);
    const created = await service.create(alice, {
      fromUserId: 101,
      toUserId: 102,
      reason: "转岗交接",
    });
    expect(created.status).toBe("pending_confirmation");
    expect(repo.state[0].items[0].ids).toEqual(["kb-1"]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "asset_transfer.create" }),
    );
  });
});

describe("AssetTransferService 确认 / 拒绝 / 取消", () => {
  function confirmDataSource(
    locked: Record<string, unknown>,
    terminal: boolean,
  ) {
    const manager = {
      getRepository: () => ({
        findOne: jest.fn(async () => locked),
      }),
      query: jest.fn(async () => ({ rowCount: terminal ? 0 : 1 })),
    };
    return {
      transaction: async (cb: (m: typeof manager) => unknown) => cb(manager),
      query: jest.fn(async () => []),
    };
  }

  it("确认：非接收人且非管理员 → 403", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), false);
    const { service } = makeService(repo, userRepo, ds);
    const someone = { ...alice, id: 103 };
    await expect(service.confirm(someone, "r1")).rejects.toMatchObject({
      errorCode: "ASSET_TRANSFER_FORBIDDEN",
    });
  });

  it("确认：接收人确认成功，resultSummary 记录真实过户条数", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), false);
    const { service, audit } = makeService(repo, userRepo, ds);
    const result = await service.confirm(bob, "r1");
    expect(result.status).toBe("confirmed");
    expect(result.resultSummary?.[0].affected).toBe(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "asset_transfer.confirm" }),
    );
  });

  it("确认：已确认报告幂等返回，不再重复过户", async () => {
    const repo = memoryRepo([
      pendingReport({ status: "confirmed", confirmedBy: 102 }),
    ]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), true);
    const { service } = makeService(repo, userRepo, ds);
    const result = await service.confirm(bob, "r1");
    expect(result.status).toBe("confirmed");
  });

  it("确认：已取消报告 → 409 终态冲突", async () => {
    const repo = memoryRepo([pendingReport({ status: "cancelled" })]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), true);
    const { service } = makeService(repo, userRepo, ds);
    await expect(service.confirm(bob, "r1")).rejects.toMatchObject({
      errorCode: "ASSET_TRANSFER_ALREADY_PROCESSED",
    });
  });

  it("拒绝：接收人拒绝 → 报告 cancelled，资产零过户", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), false);
    const { service, audit } = makeService(repo, userRepo, ds);
    const result = await service.reject(bob, "r1");
    expect(result.status).toBe("cancelled");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "asset_transfer.reject" }),
    );
  });

  it("取消：发起人取消 → cancelled；无关人 → 403", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = confirmDataSource(pendingReport(), false);
    const { service } = makeService(repo, userRepo, ds);
    const result = await service.cancel(alice, "r1");
    expect(result.status).toBe("cancelled");

    const repo2 = memoryRepo([pendingReport()]);
    const ds2 = confirmDataSource(pendingReport(), false);
    const other = new AssetTransferService(
      repo2 as never,
      userRepo as never,
      ds2 as never,
      { log: jest.fn() } as never,
    );
    await expect(
      other.cancel({ ...alice, id: 104 }, "r1"),
    ).rejects.toMatchObject({
      errorCode: "ASSET_TRANSFER_FORBIDDEN",
    });
  });

  it("详情：非相关人员 → 403", async () => {
    const repo = memoryRepo([pendingReport()]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(
      service.getOne({ ...alice, id: 104 }, "r1"),
    ).rejects.toMatchObject({ errorCode: "ASSET_TRANSFER_FORBIDDEN" });
  });

  it("详情：不存在 → 404", async () => {
    const repo = memoryRepo([]);
    const userRepo = memoryRepo([bob]);
    const ds = { query: jest.fn(async () => []) };
    const { service } = makeService(repo, userRepo, ds);
    await expect(service.getOne(alice, "missing")).rejects.toMatchObject({
      errorCode: "ASSET_TRANSFER_NOT_FOUND",
    });
  });
});
