import { createHash } from "node:crypto";
import { FindOperator, QueryFailedError } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { NodeStatus } from "../entities/node.entity";
import { hashMachineToken, NodeService } from "../node.service";

/**
 * Phase 1 切片 4a：`NodeService` 单测（内存假仓储）。
 *
 * 覆盖任务书 §4「单测（service 状态机/权限/幂等/错误）」：
 *  - 注册：明文 token 只在服务端算 sha256、personal 固定属性落库；
 *  - 幂等：同 owner 重复注册复用同一行并轮换 hash / 置 online / 刷新心跳；
 *  - fail-closed：不同 owner 占用同一指纹 → 409 `RESOURCE_EXISTS`，不抢设备；
 *  - 并发：INSERT 撞 `uq_node_fingerprint` 后按同 owner 重读复用、跨 owner 409；
 *  - 状态机：heartbeat 仅 owner、markOffline/markOrphaned/revoke 条件写与非法转换；
 *  - R361 HTTP 主动下线：markOfflineForOwner 的 online→offline / offline 幂等零写入 /
 *    跨用户 422 / orphaned|revoked 400，且不改归属、凭据与心跳时间；
 *  - revoked 不可恢复、orphaned 需管理员回收、0 行后给出可解释错误；
 *  - 读面 listMine 过滤 / listAll 全量。
 *
 * 真实持久化/唯一索引行为由 `test/node-registration-real-pg.e2e-spec.ts`（真 PG）覆盖。
 */

const NOW = new Date("2026-12-09T00:00:00.000Z");

const matchCondition = (cond: unknown, actual: unknown): boolean => {
  if (cond instanceof FindOperator) {
    if (cond.type === "in") {
      return (cond.value as unknown[]).includes(actual);
    }
    throw new Error(`fake repo: unsupported FindOperator type '${cond.type}'`);
  }
  return actual === cond;
};

const matchWhere = (
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean =>
  Object.entries(where ?? {}).every(([key, cond]) =>
    matchCondition(cond, row[key]),
  );

interface FakeNodeRow extends Record<string, unknown> {
  id: string;
  deviceFingerprint: string;
  machineTokenHash: string;
  ownerUserId: number | null;
  capabilityProfile: string;
  status: NodeStatus;
  clientVersion: string | null;
  lastHeartbeatAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeRepo() {
  const rows: FakeNodeRow[] = [];
  const repo = {
    rows,
    findOne: jest.fn(async ({ where }: { where?: Record<string, unknown> }) => {
      return rows.find((r) => matchWhere(where, r)) ?? null;
    }),
    find: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
        order?: Record<string, unknown>;
      }) => rows.filter((r) => matchWhere(where, r)),
    ),
    insert: jest.fn(async (row: Partial<FakeNodeRow>) => {
      rows.push({
        id: row.id!,
        deviceFingerprint: row.deviceFingerprint!,
        machineTokenHash: row.machineTokenHash!,
        ownerUserId: row.ownerUserId ?? null,
        capabilityProfile: row.capabilityProfile ?? "personal",
        status: row.status ?? "offline",
        clientVersion: row.clientVersion ?? null,
        lastHeartbeatAt: row.lastHeartbeatAt ?? null,
        createdAt: row.createdAt ?? NOW,
        updatedAt: row.updatedAt ?? NOW,
      });
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          if (matchWhere(where, row)) {
            Object.assign(row, patch, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };
  return repo;
}

function seedRow(over: Partial<FakeNodeRow> = {}): FakeNodeRow {
  return {
    id: "node-1",
    deviceFingerprint: "fingerprint-1",
    machineTokenHash: hashMachineToken("old-token"),
    ownerUserId: 1,
    capabilityProfile: "personal",
    status: "offline",
    clientVersion: "1.0.0",
    lastHeartbeatAt: new Date("2026-12-08T00:00:00.000Z"),
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const appErrorOf = async (promise: Promise<unknown>): Promise<AppError> => {
  try {
    await promise;
  } catch (err: unknown) {
    // AppError 构造时按状态码把原型挂到 Nest 内置异常类上（见 app-error.ts），
    // 故 `instanceof AppError` 为 false；用稳定标记 `errorCode` 识别。
    if (
      err &&
      typeof err === "object" &&
      typeof (err as { errorCode?: unknown }).errorCode === "string"
    ) {
      return err as AppError;
    }
    throw err;
  }
  throw new Error("expected promise to reject, but it resolved");
};

const expectAppError = async (
  promise: Promise<unknown>,
  code: ErrorCode,
  status: number,
): Promise<AppError> => {
  const err = await appErrorOf(promise);
  expect(err.errorCode).toBe(code);
  expect(err.getStatus()).toBe(status);
  return err;
};

const duplicateFingerprintError = (): QueryFailedError =>
  new QueryFailedError("INSERT", [], {
    code: "23505",
    constraint: "uq_node_fingerprint",
    message:
      'duplicate key value violates unique constraint "uq_node_fingerprint"',
  } as any);

describe("NodeService（Phase 1 切片 4a）", () => {
  let service: NodeService;
  let repo: ReturnType<typeof makeRepo>;

  beforeEach(() => {
    repo = makeRepo();
    service = new NodeService(repo as never);
  });

  // ── 注册 / 幂等 ───────────────────────────────────────────────────────

  it("注册新设备：服务端 sha256(明文 token) 落库，status=online、personal 属性", async () => {
    const node = await service.registerPersonal(1, {
      deviceFingerprint: " fingerprint-new ",
      machineToken: "plain-token",
      clientVersion: "2.3.4",
    });

    expect(repo.insert).toHaveBeenCalledTimes(1);
    const inserted = repo.insert.mock.calls[0][0] as Partial<FakeNodeRow>;
    expect(inserted.machineTokenHash).toBe(
      createHash("sha256").update("plain-token", "utf8").digest("hex"),
    );
    // 绝不把明文当 hash 存。
    expect(inserted.machineTokenHash).not.toBe("plain-token");
    expect(inserted).toMatchObject({
      deviceFingerprint: "fingerprint-new",
      ownerUserId: 1,
      capabilityProfile: "personal",
      assetOwnership: "personal",
      status: "online",
      clientVersion: "2.3.4",
    });
    expect(inserted.lastHeartbeatAt).toBeInstanceOf(Date);
    expect(node.id).toBeTruthy();
    expect(node.status).toBe("online");
    expect(repo.rows).toHaveLength(1);
  });

  it("同 owner 重复注册：复用同一行、轮换 machineTokenHash、置 online 并刷新心跳", async () => {
    const existing = seedRow({ status: "offline" });
    repo.rows.push(existing);
    const oldHeartbeat = existing.lastHeartbeatAt;

    const node = await service.registerPersonal(1, {
      deviceFingerprint: "fingerprint-1",
      machineToken: "rotated-token",
      clientVersion: "3.0.0",
    });

    expect(repo.rows).toHaveLength(1);
    expect(repo.insert).not.toHaveBeenCalled();
    expect(node.id).toBe(existing.id);
    expect(node.status).toBe("online");
    expect(node.machineTokenHash).toBe(hashMachineToken("rotated-token"));
    expect(node.machineTokenHash).not.toBe(hashMachineToken("old-token"));
    expect(node.clientVersion).toBe("3.0.0");
    expect(node.lastHeartbeatAt!.getTime()).toBeGreaterThan(
      oldHeartbeat!.getTime(),
    );
    // 条件写：where 里带 owner + 允许的状态；patch 不得改 owner。
    const [where, patch] = repo.update.mock.calls[0];
    expect(where).toMatchObject({ id: existing.id, ownerUserId: 1 });
    expect(where.status).toBeInstanceOf(FindOperator);
    expect(patch).not.toHaveProperty("ownerUserId");
  });

  it("不同 owner 已占用同一指纹：409 RESOURCE_EXISTS，设备不被抢走", async () => {
    repo.rows.push(seedRow({ ownerUserId: 1 }));

    const err = await expectAppError(
      service.registerPersonal(2, {
        deviceFingerprint: "fingerprint-1",
        machineToken: "attacker-token",
      }),
      ErrorCode.RESOURCE_EXISTS,
      409,
    );
    expect(err.params).toMatchObject({ deviceFingerprint: "fingerprint-1" });
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.rows[0]).toMatchObject({
      ownerUserId: 1,
      machineTokenHash: hashMachineToken("old-token"),
    });
  });

  it("revoked 不可恢复：同 owner 重新注册 → VALIDATION_FAILED（detail 解释 revoke）", async () => {
    repo.rows.push(seedRow({ status: "revoked" }));

    const err = await expectAppError(
      service.registerPersonal(1, {
        deviceFingerprint: "fingerprint-1",
        machineToken: "new-token",
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(err.params?.detail)).toContain("revoked");
    expect(repo.rows[0].status).toBe("revoked");
    expect(repo.rows[0].machineTokenHash).toBe(hashMachineToken("old-token"));
  });

  it("orphaned 只能管理员回收：同 owner 重新注册 → VALIDATION_FAILED", async () => {
    repo.rows.push(seedRow({ status: "orphaned" }));
    const err = await expectAppError(
      service.registerPersonal(1, {
        deviceFingerprint: "fingerprint-1",
        machineToken: "new-token",
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(err.params?.detail)).toContain("orphaned");
  });

  it("并发重复注册：INSERT 撞 uq_node_fingerprint 后按同 owner 重读复用（幂等）", async () => {
    const raced = seedRow({ status: "offline" });
    repo.rows.push(raced);
    // 预读：模拟另一个并发请求尚未提交——这之后 findOne 回到真实假仓储实现。
    repo.findOne.mockResolvedValueOnce(null);
    repo.insert.mockRejectedValueOnce(duplicateFingerprintError());

    const node = await service.registerPersonal(1, {
      deviceFingerprint: "fingerprint-1",
      machineToken: "raced-token",
    });

    expect(node.id).toBe(raced.id);
    expect(node.status).toBe("online");
    expect(node.machineTokenHash).toBe(hashMachineToken("raced-token"));
    expect(node.ownerUserId).toBe(1);
  });

  it("并发重复注册：撞 23505 后重读到他人行 → 409，不抢设备", async () => {
    const raced = seedRow({ ownerUserId: 7 });
    repo.rows.push(raced);
    repo.findOne.mockResolvedValueOnce(null);
    repo.insert.mockRejectedValueOnce(duplicateFingerprintError());

    await expectAppError(
      service.registerPersonal(1, {
        deviceFingerprint: "fingerprint-1",
        machineToken: "raced-token",
      }),
      ErrorCode.RESOURCE_EXISTS,
      409,
    );
    expect(raced.ownerUserId).toBe(7);
  });

  it("非 uq_node_fingerprint 的 23505 原样抛出（不误报成设备已存在）", async () => {
    const other = new QueryFailedError("INSERT", [], {
      code: "23505",
      constraint: "uq_something_else",
      message: "duplicate",
    } as any);
    repo.insert.mockRejectedValueOnce(other);
    await expect(
      service.registerPersonal(1, {
        deviceFingerprint: "fingerprint-new",
        machineToken: "token",
      }),
    ).rejects.toBe(other);
  });

  // ── 心跳 ─────────────────────────────────────────────────────────────

  it("心跳：owner + offline → online，刷新 lastHeartbeatAt/clientVersion，不改 owner", async () => {
    repo.rows.push(seedRow({ status: "offline", ownerUserId: 1 }));

    const node = await service.heartbeat("node-1", 1, "9.9.9");

    expect(node.status).toBe("online");
    expect(node.clientVersion).toBe("9.9.9");
    expect(node.ownerUserId).toBe(1);
    const [where, patch] = repo.update.mock.calls[0];
    expect(where).toMatchObject({ id: "node-1", ownerUserId: 1 });
    expect(where.status).toBeInstanceOf(FindOperator);
    expect(patch).not.toHaveProperty("ownerUserId");
  });

  it("心跳：跨用户 / 不存在 / revoked 统一 422 RELATED_RESOURCE_NOT_FOUND（不泄露）", async () => {
    repo.rows.push(seedRow({ status: "revoked", ownerUserId: 1 }));

    await expectAppError(
      service.heartbeat("node-1", 2),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    await expectAppError(
      service.heartbeat("node-does-not-exist", 1),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    expect(repo.rows[0].status).toBe("revoked");
    expect(repo.rows[0].ownerUserId).toBe(1);
  });

  it("心跳：未上报 clientVersion 时保留旧值（不盖 NULL）", async () => {
    repo.rows.push(seedRow({ status: "online", clientVersion: "1.2.3" }));
    const node = await service.heartbeat("node-1", 1);
    expect(node.clientVersion).toBe("1.2.3");
    expect(repo.update.mock.calls[0][1]).not.toHaveProperty("clientVersion");
  });

  // ── 状态机 ───────────────────────────────────────────────────────────

  it("markOffline：online → offline 条件写；再次 markOffline → 400", async () => {
    repo.rows.push(seedRow({ status: "online" }));
    const node = await service.markOffline("node-1");
    expect(node.status).toBe("offline");
    expect(repo.update.mock.calls[0][0]).toMatchObject({
      id: "node-1",
      status: "online",
    });

    const err = await expectAppError(
      service.markOffline("node-1"),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(err.params?.detail)).toContain("mark offline");
    expect(repo.rows[0].status).toBe("offline");
  });

  // ── R361：HTTP 主动下线（owner 作用域 + 幂等）──────────────────────────

  it("markOfflineForOwner：owner online → offline，条件写带 owner，patch 只改 status", async () => {
    repo.rows.push(seedRow({ status: "online", ownerUserId: 1 }));
    const heartbeatBefore = repo.rows[0].lastHeartbeatAt;

    const node = await service.markOfflineForOwner("node-1", 1);

    expect(node.status).toBe("offline");
    expect(node.ownerUserId).toBe(1);
    const [where, patch] = repo.update.mock.calls[0];
    expect(where).toMatchObject({
      id: "node-1",
      ownerUserId: 1,
      status: "online",
    });
    // 不改归属 / 凭据 / 心跳时间：下线不是治理动作，也不伪造心跳。
    expect(patch).toEqual({ status: "offline" });
    expect(repo.rows[0].lastHeartbeatAt).toBe(heartbeatBefore);
    expect(repo.rows[0].machineTokenHash).toBe(hashMachineToken("old-token"));
  });

  it("markOfflineForOwner：offline 幂等直返当前行（零写入、心跳不变）", async () => {
    const heartbeatBefore = new Date("2026-12-08T00:00:00.000Z");
    const existing = seedRow({
      status: "offline",
      ownerUserId: 1,
      lastHeartbeatAt: heartbeatBefore,
    });
    repo.rows.push(existing);

    const node = await service.markOfflineForOwner("node-1", 1);

    expect(node.id).toBe(existing.id);
    expect(node.status).toBe("offline");
    // 唯一一次 update 是条件写尝试（0 行），幂等分支不得再写库。
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.rows[0].lastHeartbeatAt).toBe(heartbeatBefore);
    expect(repo.rows[0].updatedAt).toBe(NOW);
  });

  it("markOfflineForOwner：跨用户 / 不存在统一 422，行状态与归属不变", async () => {
    repo.rows.push(seedRow({ status: "online", ownerUserId: 1 }));

    await expectAppError(
      service.markOfflineForOwner("node-1", 2),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    await expectAppError(
      service.markOfflineForOwner("node-does-not-exist", 1),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );

    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({ status: "online", ownerUserId: 1 });
  });

  it("markOfflineForOwner：orphaned / revoked → 400，detail 含当前状态且行不变", async () => {
    repo.rows.push(seedRow({ id: "n-orphan", status: "orphaned" }));
    repo.rows.push(
      seedRow({
        id: "n-revoked",
        deviceFingerprint: "fp-r",
        status: "revoked",
      }),
    );

    const orphanErr = await expectAppError(
      service.markOfflineForOwner("n-orphan", 1),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(orphanErr.params?.detail)).toContain("orphaned");
    expect(String(orphanErr.params?.detail)).toContain("mark offline");

    const revokedErr = await expectAppError(
      service.markOfflineForOwner("n-revoked", 1),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(revokedErr.params?.detail)).toContain("revoked");

    expect(repo.rows[0].status).toBe("orphaned");
    expect(repo.rows[1].status).toBe("revoked");
  });

  it("markOrphaned：online/offline → orphaned；重复 orphaned → 400；不存在 → 422", async () => {
    repo.rows.push(seedRow({ status: "online" }));
    expect((await service.markOrphaned("node-1")).status).toBe("orphaned");

    const err = await expectAppError(
      service.markOrphaned("node-1"),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(err.params?.detail)).toContain("orphaned");

    await expectAppError(
      service.markOrphaned("missing-node"),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
  });

  it("revoke：online/offline/orphaned 均可吊销；revoked 不可再次吊销", async () => {
    repo.rows.push(seedRow({ status: "orphaned" }));
    expect((await service.revoke("node-1")).status).toBe("revoked");

    const err = await expectAppError(
      service.revoke("node-1"),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(String(err.params?.detail)).toContain("revoke");
    expect(repo.rows[0].status).toBe("revoked");
  });

  it("revoke：missing → 422", async () => {
    await expectAppError(
      service.revoke("missing-node"),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
  });

  // ── 读面 ─────────────────────────────────────────────────────────────

  it("listMine 只返回当前用户；listAll 返回全部", async () => {
    repo.rows.push(
      seedRow({ id: "n1", ownerUserId: 1 }),
      seedRow({ id: "n2", deviceFingerprint: "fp2", ownerUserId: 2 }),
      seedRow({ id: "n3", deviceFingerprint: "fp3", ownerUserId: 1 }),
    );
    const mine = await service.listMine(1);
    expect(mine.map((n) => n.id).sort()).toEqual(["n1", "n3"]);

    const all = await service.listAll();
    expect(all.map((n) => n.id).sort()).toEqual(["n1", "n2", "n3"]);
  });

  // ── 纯函数 ───────────────────────────────────────────────────────────

  it("hashMachineToken：sha256 十六进制，确定性且不等于明文", () => {
    expect(hashMachineToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(hashMachineToken("abc")).not.toBe("abc");
  });
});

describe("NodeService · bindExecutor（C4-d）", () => {
  it("node 已绑定不同 executor → 409 RESOURCE_EXISTS，不写库也不写成功审计", async () => {
    const repo = makeRepo();
    const row = seedRow();
    Object.assign(row, { executorId: "exec-1" });
    repo.rows.push(row);
    const manager = {
      query: jest.fn(async (sql: string, params: unknown[]) =>
        sql.includes('"node"')
          ? [{ id: "node-1" }]
          : sql.includes('"executors"')
            ? [{ id: params[0] }]
            : [],
      ),
      getRepository: jest.fn(() => repo),
    };
    (repo as unknown as { manager: unknown }).manager = {
      transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) =>
        fn(manager),
      ),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const service = new NodeService(repo as never, audit as never);

    await expectAppError(
      service.bindExecutor("node-1", "exec-2"),
      ErrorCode.RESOURCE_EXISTS,
      409,
    );
    expect(repo.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });
});
