import { ChangeLedgerService } from "../change-ledger.service";
import { AppError } from "../../../common/errors/app-error";
import type { ChangeLedgerEntry } from "../entities/change-ledger-entry.entity";
import { UserRole } from "../../../modules/users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

const admin: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@x.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const regular: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@x.local",
  role: UserRole.USER,
  isActive: true,
};

function makeEntry(over: Partial<ChangeLedgerEntry> = {}): ChangeLedgerEntry {
  return {
    id: "orig-1",
    assetType: "kb_article",
    assetId: "doc-1",
    assetVersion: 1,
    action: "update",
    beforeSnapshot: {
      title: "原标题",
      content: "原正文",
      folder: "",
      tags: ["b"],
    },
    afterSnapshot: {
      title: "旧标题",
      content: "旧正文",
      folder: "",
      tags: ["a"],
    },
    diffFields: [],
    actorId: 1,
    reason: null,
    rollbackOfId: null,
    rolledBackAt: null,
    rolledBackById: null,
    createdAt: new Date(),
    ...over,
  };
}

function makeRepo(rows: ChangeLedgerEntry[]) {
  const state = [...rows];
  return {
    state,
    findOne: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        order?: Record<string, "DESC" | "ASC">;
      }) => {
        const where = opts?.where ?? {};
        const matched = state.filter((r) =>
          Object.entries(where).every(
            ([k, v]) => r[k as keyof ChangeLedgerEntry] === v,
          ),
        );
        if (opts?.order?.assetVersion === "DESC") {
          return (
            matched.sort((a, b) => b.assetVersion - a.assetVersion)[0] ?? null
          );
        }
        return matched[0] ?? null;
      },
    ),
    find: jest.fn(async (opts: { where?: Record<string, unknown> }) =>
      state.filter((r) =>
        Object.entries(opts?.where ?? {}).every(
          ([k, v]) => r[k as keyof ChangeLedgerEntry] === v,
        ),
      ),
    ),
    create: jest.fn((data: Record<string, unknown>) => ({ ...data })),
    insert: jest.fn(async (entity: ChangeLedgerEntry) => {
      state.push(entity);
    }),
    update: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: () => {
      const qb: Record<string, unknown> = {
        where: () => qb,
        andWhere: () => qb,
        orderBy: () => qb,
        skip: () => qb,
        take: () => qb,
        getManyAndCount: async () => [state, state.length],
      };
      return qb;
    },
  };
}

function makeDataSource(snapshot: Record<string, unknown> | null) {
  const query = jest.fn(async () => (snapshot ? [snapshot] : []));
  const exec = async () => ({ affected: 1 });
  const chain = () => ({
    update: () => ({ set: () => ({ where: () => ({ execute: exec }) }) }),
  });
  return {
    query,
    transaction: jest.fn(async (cb: (em: unknown) => unknown) =>
      cb({ createQueryBuilder: chain }),
    ),
    createQueryBuilder: chain,
  };
}

function makeService(
  rows: ChangeLedgerEntry[],
  snapshot: Record<string, unknown> | null,
) {
  const repo = makeRepo(rows);
  const ds = makeDataSource(snapshot);
  const svc = new ChangeLedgerService(
    repo as never,
    ds as never,
    null as never,
    null as never,
    null as never,
  );
  return { svc, repo, ds };
}

describe("ChangeLedgerService 查询权限", () => {
  it("非管理员请求系统配置类列表被拒（403）", async () => {
    const { svc } = makeService([], null);
    await expect(
      svc.list(regular, { assetType: "system_config", page: 1, pageSize: 20 }),
    ).rejects.toMatchObject({ errorCode: "CHANGE_LEDGER_FORBIDDEN" });
  });

  it("非管理员读取系统配置条目详情被拒（403）", async () => {
    const entry = makeEntry({
      assetType: "system_config",
      assetId: "ai.provider",
    });
    const { svc } = makeService([entry], null);
    await expect(svc.getOne(regular, entry.id)).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_FORBIDDEN",
    });
  });

  it("非管理员列表自动只返回知识库文章", async () => {
    const kb = makeEntry({ assetType: "kb_article" });
    const { svc } = makeService([kb], null);
    const result = await svc.list(regular, { page: 1, pageSize: 20 });
    expect(result.items).toHaveLength(1);
  });
});

describe("ChangeLedgerService 回滚守卫分支", () => {
  it("条目不存在 → not_found", async () => {
    const { svc } = makeService([], null);
    await expect(svc.rollback(admin, "missing", {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_NOT_FOUND",
    });
  });

  it("回滚事件条目不允许再次回滚 → rollback_not_allowed", async () => {
    const entry = makeEntry({ action: "rollback", rollbackOfId: "orig-0" });
    const { svc } = makeService([entry], null);
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_ROLLBACK_NOT_ALLOWED",
    });
  });

  it("已被回滚的条目重复回滚 → already_rolled_back", async () => {
    const entry = makeEntry({
      rolledBackAt: new Date(),
      rolledBackById: "rb-1",
    });
    const { svc } = makeService([entry], null);
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_ALREADY_ROLLED_BACK",
    });
  });

  it("敏感键名的配置条目禁止回滚 → secret_key_forbidden", async () => {
    const entry = makeEntry({
      assetType: "system_config",
      assetId: "ai.openaiApiKey",
      afterSnapshot: {
        key: "ai.openaiApiKey",
        value: "sk-xxx",
        isSecret: true,
      },
    });
    const { svc } = makeService([entry], null);
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_SECRET_KEY_FORBIDDEN",
    });
  });

  it("标记 isSecret 的配置条目禁止回滚 → secret_key_forbidden", async () => {
    const entry = makeEntry({
      assetType: "system_config",
      assetId: "executor.sharedToken",
      afterSnapshot: {
        key: "executor.sharedToken",
        value: "tok",
        isSecret: true,
      },
    });
    const { svc } = makeService([entry], null);
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_SECRET_KEY_FORBIDDEN",
    });
  });

  it("资产已漂移且未显式放行 → 409 带安全元数据且不写任何账本条目", async () => {
    const entry = makeEntry();
    const diverged = {
      title: "后续改动标题",
      content: "后续正文",
      folder: "",
      tags: ["z"],
      version: 6,
    };
    const { svc, repo, ds } = makeService([entry], diverged);
    let caught: unknown;
    try {
      await svc.rollback(admin, entry.id, {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      errorCode: "CHANGE_LEDGER_STATE_DIVERGED",
      params: expect.objectContaining({
        ledgerId: entry.id,
        assetId: entry.assetId,
        currentAssetVersion: 6,
        targetAssetVersion: null,
        currentLedgerVersion: 1,
        currentUpdatedAt: entry.createdAt.toISOString(),
        currentRolledBackAt: null,
      }),
    });
    // 409 不得泄露任何资产正文 / 配置值 / 原因。
    const serialized = JSON.stringify((caught as AppError).params);
    for (const secret of ["后续改动标题", "后续正文", "原标题", "原正文"]) {
      expect(serialized).not.toContain(secret);
    }
    // 漂移拒绝路径没有任何写操作。
    expect(repo.state).toHaveLength(1);
    expect(repo.insert).not.toHaveBeenCalled();
    expect(ds.transaction).not.toHaveBeenCalled();
  });

  it("系统配置漂移 → 409 只带版本/时间元数据，不含配置值", async () => {
    const entry = makeEntry({
      assetType: "system_config",
      assetId: "ui.featureFlag",
      beforeSnapshot: { key: "ui.featureFlag", value: "old-value" },
      afterSnapshot: { key: "ui.featureFlag", value: "stale-value" },
    });
    const diverged = { key: "ui.featureFlag", value: "current-secret-value" };
    const { svc, repo, ds } = makeService([entry], diverged);
    let caught: unknown;
    try {
      await svc.rollback(admin, entry.id, {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      errorCode: "CHANGE_LEDGER_STATE_DIVERGED",
    });
    const params = (caught as AppError).params ?? {};
    expect(params).toMatchObject({
      ledgerId: entry.id,
      assetId: "ui.featureFlag",
      currentAssetVersion: null,
      targetAssetVersion: null,
      currentLedgerVersion: 1,
    });
    const serialized = JSON.stringify(params);
    for (const secret of ["old-value", "stale-value", "current-secret-value"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(repo.state).toHaveLength(1);
    expect(repo.insert).not.toHaveBeenCalled();
    expect(ds.transaction).not.toHaveBeenCalled();
  });

  it("不支持的资产类型 → unsupported_asset", async () => {
    const entry = makeEntry({ assetType: "system_config" });
    // 直接构造未知类型条目绕过 DTO 层，服务层兜底拒绝。
    (entry.assetType as string) = "sop";
    const { svc } = makeService([entry], null);
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_UNSUPPORTED_ASSET",
    });
  });
});

describe("ChangeLedgerService 回滚成功路径", () => {
  it("正常回滚：抢占成功、写入 rollback 条目并回写原条目指针", async () => {
    const entry = makeEntry();
    const { svc, repo } = makeService([entry], entry.afterSnapshot);

    const rollbackEntry = await svc.rollback(admin, entry.id, {
      reason: "误操作回滚",
    });

    expect(rollbackEntry.action).toBe("rollback");
    expect(rollbackEntry.rollbackOfId).toBe(entry.id);
    // 账本内新增一条回滚条目（原条目 + 回滚条目）。
    expect(repo.state).toHaveLength(2);
    const rollbackRow = repo.state.find((r) => r.action === "rollback");
    expect(rollbackRow?.rollbackOfId).toBe(entry.id);
    // 原条目 rolledBackById 指回滚条目。
    expect(repo.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: entry.id }),
      expect.objectContaining({ rolledBackById: rollbackEntry.id }),
    );
  });

  it("漂移时显式 allowDiverged=true 可放行回滚", async () => {
    const entry = makeEntry();
    const diverged = {
      title: "后续改动标题",
      content: "后续正文",
      folder: "",
      tags: ["z"],
    };
    const { svc, repo } = makeService([entry], diverged);

    const rollbackEntry = await svc.rollback(admin, entry.id, {
      allowDiverged: true,
    });
    expect(rollbackEntry.action).toBe("rollback");
    expect(repo.state).toHaveLength(2);
  });
});

describe("ChangeLedgerService.recordChange 脱敏落库", () => {
  it("敏感字段不出现明文，diff 记录变化事实", async () => {
    const { svc, repo } = makeService([], null);
    const saved = await svc.recordChange({
      assetType: "system_config",
      assetId: "ai.provider",
      action: "update",
      before: { password: "old", title: "t1" },
      after: { password: "new", title: "t2" },
      actorId: 99,
    });
    expect(saved.beforeSnapshot?.password).toBe("***");
    expect(saved.afterSnapshot?.password).toBe("***");
    const fields = (saved.diffFields as { field: string }[]).map(
      (d) => d.field,
    );
    expect(fields).toContain("password");
    expect(repo.state).toHaveLength(1);
  });
});

// 守卫异常形态断言：全局 AppError 按状态码挂到内置异常原型（见 app-error.ts），
// 这里断言 errorCode / status / 中文 message，不按 AppError 构造函数断言 instanceof。
describe("AppError 形态", () => {
  it("携带 errorCode / status / 中文 message", async () => {
    const { svc } = makeService([], null);
    const err = await svc
      .rollback(admin, "missing", {})
      .catch((e: unknown) => e);
    expect((err as AppError).errorCode).toBe("CHANGE_LEDGER_NOT_FOUND");
    expect((err as AppError).getStatus()).toBe(404);
    expect(typeof (err as AppError).message).toBe("string");
    expect((err as AppError).message).toContain("变更记录");
  });
});

// R93-G2：回滚幂等（R16 history-revert 范式）——现有实现已有原子抢占 + ALREADY_ROLLED_BACK，
// 这里用测试把三条性质钉死：并发抢占失败、成功后重复回滚、失败补偿后可重试。
describe("ChangeLedgerService 回滚幂等（R93 钉死）", () => {
  it("原子抢占被并发抢先（affected=0）→ already_rolled_back 且不写回滚条目", async () => {
    const entry = makeEntry();
    const { svc, repo, ds } = makeService([entry], entry.afterSnapshot);
    (ds as unknown as { transaction: unknown }).transaction = jest.fn(
      async (cb: (em: unknown) => unknown) =>
        cb({
          createQueryBuilder: () => ({
            update: () => ({
              set: () => ({
                where: () => ({ execute: async () => ({ affected: 0 }) }),
              }),
            }),
          }),
        }),
    );
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_ALREADY_ROLLED_BACK",
    });
    expect(repo.state).toHaveLength(1);
  });

  it("回滚成功后再次回滚同一条目 → already_rolled_back 且不再新增条目", async () => {
    const entry = makeEntry();
    const { svc, repo } = makeService([entry], entry.afterSnapshot);
    const rb = await svc.rollback(admin, entry.id, { reason: "第一次" });
    expect(repo.state).toHaveLength(2);
    // 真实库里条件 UPDATE 会把原条目置为已回滚；mock 的 update 不回写 state，手动模拟。
    entry.rolledBackAt = new Date();
    entry.rolledBackById = rb.id;
    await expect(svc.rollback(admin, entry.id, {})).rejects.toMatchObject({
      errorCode: "CHANGE_LEDGER_ALREADY_ROLLED_BACK",
    });
    expect(repo.state).toHaveLength(2);
  });

  it("回滚执行失败 → 释放抢占标记（补偿）并抛 rollback_failed；随后重试可成功", async () => {
    const entry = makeEntry();
    const { svc, repo, ds } = makeService([entry], entry.afterSnapshot);
    (ds as unknown as { createQueryBuilder: unknown }).createQueryBuilder =
      () => ({
        update: () => ({
          set: () => ({
            where: () => ({
              execute: async () => {
                throw new Error("boom");
              },
            }),
          }),
        }),
      });
    const err = await svc
      .rollback(admin, entry.id, {})
      .catch((e: unknown) => e);
    expect((err as { errorCode?: string }).errorCode).toBe(
      "CHANGE_LEDGER_ROLLBACK_FAILED",
    );
    // 补偿：把抢占标记释放回 null（否则账本卡在半回滚态）
    expect(repo.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: entry.id }),
      { rolledBackAt: null },
    );
    // 补偿后重试（同一条目）可成功
    (ds as unknown as { createQueryBuilder: unknown }).createQueryBuilder =
      () => ({
        update: () => ({
          set: () => ({
            where: () => ({ execute: async () => ({ affected: 1 }) }),
          }),
        }),
      });
    const rb = await svc.rollback(admin, entry.id, { reason: "retry" });
    expect(rb.action).toBe("rollback");
    expect(repo.state).toHaveLength(2);
  });
});
