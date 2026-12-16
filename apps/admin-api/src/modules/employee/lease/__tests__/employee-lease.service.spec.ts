import { AppError } from "../../../../common/errors/app-error";
import {
  EmployeeLeaseService,
  RESOURCE_LEASE_ADVISORY_LOCK_SQL,
} from "../employee-lease.service";
import type { ResourceLeaseMode } from "../entities/resource-lease.entity";

/**
 * P2-B 租约服务分支（验收第 2 级：内存替身）。
 *
 * 用「按顺序消费 SQL 计划」的假 DataSource/EntityManager 证明：
 * acquire 的四条分支、renew/release 的 token 与过期判定、fencing 条件写
 * 0 行 → 409，以及 token 跨删除单调（counter 连续 +1）。
 * 真 PG 的锁/唯一约束/DDL 由 `resource-lease.real-pg.spec.ts` 覆盖。
 */

interface LeaseRow {
  id: string;
  resource_key: string;
  holder_run_id: string;
  mode: ResourceLeaseMode;
  fencing_token: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
  expired?: boolean;
}

function leaseRow(overrides: Partial<LeaseRow> = {}): LeaseRow {
  const now = Date.now();
  return {
    id: "00000000-0000-4000-8000-000000000001",
    resource_key: "task:t1",
    holder_run_id: "session-a",
    mode: "exclusive",
    fencing_token: "7",
    expires_at: new Date(now + 120_000).toISOString(),
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    expired: false,
    ...overrides,
  };
}

interface QueryStep {
  match: RegExp;
  rows?: unknown;
  error?: Error;
}

function makeHarness(steps: QueryStep[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let cursor = 0;
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      const step = steps[cursor];
      cursor += 1;
      if (!step) {
        throw new Error(`unexpected query #${cursor}: ${sql}`);
      }
      if (!step.match.test(sql)) {
        throw new Error(`query #${cursor} did not match: ${sql}`);
      }
      if (step.error) throw step.error;
      return step.rows ?? [];
    }),
  };
  const dataSource = {
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
    manager,
  };
  const service = new EmployeeLeaseService(dataSource as never);
  return { service, calls, manager, dataSource };
}

async function captureAppError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err: unknown) {
    // AppError 在构造时把原型挂到 Nest 内置异常类上（保住 instanceof
    // BadRequestException 等），因此 `instanceof AppError` 恒为 false；
    // 这里按稳定码字段识别。
    expect(err).toBeInstanceOf(Error);
    expect(typeof (err as AppError).errorCode).toBe("string");
    return err as AppError;
  }
  throw new Error("expected AppError, but call resolved");
}

describe("EmployeeLeaseService.acquire（P2-B §4）", () => {
  it("无行 ⇒ counter 从 1 开始，插入新租约", async () => {
    const { service, calls } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [] },
      {
        match: /INSERT INTO "resource_lease_counter"/,
        rows: [{ last_token: "1" }],
      },
      {
        match: /INSERT INTO "resource_lease"/,
        rows: [leaseRow({ fencing_token: "1" })],
      },
    ]);

    const lease = await service.acquire("task:t1", "session-a", 120);

    expect(lease).toMatchObject({
      resourceKey: "task:t1",
      holderRunId: "session-a",
      mode: "exclusive",
      fencingToken: 1,
    });
    expect(calls[0].params).toEqual(["task:t1"]);
    expect(calls[0].sql).toBe(RESOURCE_LEASE_ADVISORY_LOCK_SQL);
    expect(calls[3].params).toEqual([
      "task:t1",
      "session-a",
      "exclusive",
      "1",
      120,
    ]);
  });

  it("未过期且同 holder ⇒ 续租并返回同一 token（不碰 counter）", async () => {
    const { service, calls } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [leaseRow()] },
      {
        match: /UPDATE "resource_lease"/,
        rows: [
          leaseRow({ expires_at: new Date(Date.now() + 60_000).toISOString() }),
        ],
      },
    ]);

    const lease = await service.acquire("task:t1", "session-a", 60);

    expect(lease.fencingToken).toBe(7);
    expect(calls.some((c) => c.sql.includes("resource_lease_counter"))).toBe(
      false,
    );
    expect(calls[2].params).toEqual(["task:t1", 60]);
  });

  it("未过期且 holder 不同 ⇒ 409 CONFLICT，params 带当前 holder 与到期时间", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      {
        match: /SELECT[\s\S]*FROM "resource_lease"/,
        rows: [leaseRow({ holder_run_id: "session-b", expires_at: expiresAt })],
      },
    ]);

    const err = await captureAppError(() =>
      service.acquire("task:t1", "session-a", 120),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_CONFLICT");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      resourceKey: "task:t1",
      holderRunId: "session-b",
    });
    expect(String(err.params?.expiresAt)).toContain("T");
  });

  it("已过期 ⇒ 取更大 token 接管（即使 holder 相同）", async () => {
    const { service, calls } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      {
        match: /SELECT[\s\S]*FROM "resource_lease"/,
        rows: [leaseRow({ expired: true })],
      },
      {
        match: /INSERT INTO "resource_lease_counter"/,
        rows: [{ last_token: "8" }],
      },
      {
        match: /UPDATE "resource_lease"/,
        rows: [
          leaseRow({
            fencing_token: "8",
            holder_run_id: "session-b",
            expired: false,
          }),
        ],
      },
    ]);

    const lease = await service.acquire("task:t1", "session-b", 120);

    expect(lease.fencingToken).toBe(8);
    expect(lease.fencingToken).toBeGreaterThan(7);
    expect(lease.holderRunId).toBe("session-b");
    expect(calls[3].params).toEqual([
      "task:t1",
      "session-b",
      "exclusive",
      "8",
      120,
    ]);
  });

  it("token 跨 release 删除保持单调：counter 连续 +1", async () => {
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [] },
      {
        match: /INSERT INTO "resource_lease_counter"/,
        rows: [{ last_token: "1" }],
      },
      {
        match: /INSERT INTO "resource_lease"/,
        rows: [leaseRow({ fencing_token: "1" })],
      },
      // release：按 id 查行 + 删除
      {
        match: /SELECT[\s\S]*FROM "resource_lease"/,
        rows: [leaseRow({ fencing_token: "1" })],
      },
      { match: /DELETE FROM "resource_lease"/, rows: [] },
      // 第二次 acquire：行已被删除，但 counter 仍从 2 继续
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [] },
      {
        match: /INSERT INTO "resource_lease_counter"/,
        rows: [{ last_token: "2" }],
      },
      {
        match: /INSERT INTO "resource_lease"/,
        rows: [leaseRow({ fencing_token: "2" })],
      },
    ]);

    const first = await service.acquire("task:t1", "session-a", 120);
    await service.release(first.id, first.fencingToken);
    const second = await service.acquire("task:t1", "session-a", 120);

    expect(first.fencingToken).toBe(1);
    expect(second.fencingToken).toBe(2);
    expect(second.fencingToken).toBeGreaterThan(first.fencingToken);
  });

  it("非法 TTL / key / holder ⇒ 400 VALIDATION_FAILED，不进入事务", async () => {
    const { service, dataSource } = makeHarness([]);

    const badTtl = await captureAppError(() =>
      service.acquire("task:t1", "session-a", 0),
    );
    const badKey = await captureAppError(() =>
      service.acquire("   ", "session-a", 120),
    );
    const badHolder = await captureAppError(() =>
      service.acquire("task:t1", "", 120),
    );

    for (const err of [badTtl, badKey, badHolder]) {
      expect(err.errorCode).toBe("VALIDATION_FAILED");
      expect(err.getStatus()).toBe(400);
    }
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});

describe("EmployeeLeaseService.renew（P2-B §4）", () => {
  it("token 匹配且未过期 ⇒ 刷新 expires_at，token 不变", async () => {
    const { service, calls } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [leaseRow()] },
      {
        match: /UPDATE "resource_lease"/,
        rows: [
          leaseRow({
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          }),
        ],
      },
    ]);

    const lease = await service.renew(leaseRow().id, 7, 300);

    expect(lease.fencingToken).toBe(7);
    expect(calls[1].params).toEqual([leaseRow().id, 300]);
  });

  it("token 不匹配 ⇒ 409 FENCED", async () => {
    const { service } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [leaseRow()] },
    ]);

    const err = await captureAppError(() =>
      service.renew(leaseRow().id, 6, 120),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(err.getStatus()).toBe(409);
  });

  it("已过期（即使 token 相同）⇒ 409 FENCED", async () => {
    const { service } = makeHarness([
      {
        match: /SELECT[\s\S]*FROM "resource_lease"/,
        rows: [leaseRow({ expired: true })],
      },
    ]);

    const err = await captureAppError(() =>
      service.renew(leaseRow().id, 7, 120),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_FENCED");
  });

  it("行不存在 ⇒ 404 NOT_FOUND", async () => {
    const { service } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [] },
    ]);

    const err = await captureAppError(() =>
      service.renew(leaseRow().id, 7, 120),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
  });
});

describe("EmployeeLeaseService.release（P2-B §4）", () => {
  it("token 匹配 ⇒ 删除行", async () => {
    const { service, calls } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [leaseRow()] },
      { match: /DELETE FROM "resource_lease"/, rows: [] },
    ]);

    await expect(service.release(leaseRow().id, "7")).resolves.toBeUndefined();
    expect(calls[1].params).toEqual([leaseRow().id]);
  });

  it("token 不匹配 ⇒ 409 FENCED，不删除", async () => {
    const { service, calls } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [leaseRow()] },
    ]);

    const err = await captureAppError(() => service.release(leaseRow().id, 6));

    expect(err.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(calls.some((c) => c.sql.startsWith("DELETE"))).toBe(false);
  });

  it("行已不存在 ⇒ 幂等成功（重复释放 204 语义）", async () => {
    const { service, calls } = makeHarness([
      { match: /SELECT[\s\S]*FROM "resource_lease"/, rows: [] },
    ]);

    await expect(service.release(leaseRow().id, 7)).resolves.toBeUndefined();
    expect(calls.some((c) => c.sql.startsWith("DELETE"))).toBe(false);
  });

  it("token 非法 ⇒ 400 VALIDATION_FAILED", async () => {
    const { service } = makeHarness([]);
    const err = await captureAppError(() =>
      service.release(leaseRow().id, "abc"),
    );
    expect(err.errorCode).toBe("VALIDATION_FAILED");
  });
});

describe("EmployeeLeaseService fencing 条件写（P2-B §4）", () => {
  it("assertFencingToken：条件更新命中 ⇒ 通过", async () => {
    const { service, calls } = makeHarness([
      { match: /UPDATE "resource_lease"/, rows: [{ id: leaseRow().id }] },
    ]);

    await expect(
      service.assertFencingToken("task:t1", 7),
    ).resolves.toBeUndefined();
    expect(calls[0].params).toEqual(["task:t1", "7"]);
    expect(calls[0].sql).toContain('"fencing_token" = $2::bigint');
  });

  it("assertFencingToken：旧 token 0 行 ⇒ 409 FENCED", async () => {
    const { service } = makeHarness([
      { match: /UPDATE "resource_lease"/, rows: [] },
    ]);

    const err = await captureAppError(() =>
      service.assertFencingToken("task:t1", 6),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(err.getStatus()).toBe(409);
  });

  it("runFencedWrite：旧 token 在进入业务写前 409，work 不执行", async () => {
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /UPDATE "resource_lease"/, rows: [] },
    ]);
    const work = jest.fn(async () => "written");

    const err = await captureAppError(() =>
      service.runFencedWrite("task:t1", 6, work),
    );

    expect(err.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(work).not.toHaveBeenCalled();
  });

  it("runFencedWrite：token 有效 ⇒ 在同一事务内执行 work", async () => {
    const { service, manager } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /UPDATE "resource_lease"/, rows: [{ id: leaseRow().id }] },
    ]);
    const work = jest.fn(async (m: unknown) => (m === manager ? "ok" : "bad"));

    await expect(service.runFencedWrite("task:t1", 7, work)).resolves.toBe(
      "ok",
    );
    expect(work).toHaveBeenCalledTimes(1);
  });
});
