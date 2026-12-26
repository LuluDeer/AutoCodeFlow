import { ExecutorPullService } from "../executor-pull.service";

/**
 * W38-3 · POST /api/executors/pull/ack 的服务层（ackPullClaim）。
 *
 * 判据（lead 裁决后的两档语义靠它落库）：
 *   ｜ 同一 (executionId, attemptSeq) 重复 ack ⇒ 幂等、changed=false、不写；
 *   ｜ 只接受 RUNNING + attemptSeq 相符 + 属于调用方执行器，否则 409；
 *   ｜ execution 不存在 ⇒ 404；execRepo 缺席 ⇒ EXECUTOR_PULL_UNAVAILABLE（不静默成功）。
 */
const ACTOR = { id: "exec-1", address: "10.0.0.1:9000" };

function row(over: Record<string, unknown> = {}) {
  return {
    id: "exec-1-uuid",
    status: "running",
    attemptSeq: 2,
    claimedAt: null as Date | null,
    claimedAttemptSeq: null as number | null,
    executorId: "exec-1",
    executorAddress: "10.0.0.1:9000",
    ...over,
  };
}

function makeRepo(seed: ReturnType<typeof row>[]) {
  const rows = seed.map((r) => ({ ...r }));
  return {
    rows,
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      return rows.find((r) => r.id === where.id) ?? null;
    }),
    update: jest.fn(
      async (
        where: { id: string; status?: string; attemptSeq?: number },
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const r of rows) {
          if (
            r.id === where.id &&
            (where.status === undefined || r.status === where.status) &&
            (where.attemptSeq === undefined ||
              r.attemptSeq === where.attemptSeq)
          ) {
            Object.assign(r, patch);
            affected += 1;
          }
        }
        return { affected, raw: [] };
      },
    ),
  };
}

function makeService(repo: unknown) {
  // 构造器第 2 个 @Optional 仓储就是 execRepo；第 1 个 configService 在 ack 路径用不到。
  return new ExecutorPullService({} as never, repo as never);
}

const input = {
  executionId: "exec-1-uuid",
  attemptSeq: 2,
  claimedAt: 1_700_000_000_000,
};

describe("ExecutorPullService.ackPullClaim（已领取回执）", () => {
  it("首次 ack：写 claimedAt + claimedAttemptSeq，changed=true", async () => {
    const repo = makeRepo([row()]);
    const svc = makeService(repo);
    const res = await svc.ackPullClaim(input, ACTOR);
    expect(res).toMatchObject({
      executionId: "exec-1-uuid",
      attemptSeq: 2,
      changed: true,
    });
    expect(repo.rows[0].claimedAttemptSeq).toBe(2);
    expect(repo.rows[0].claimedAt).toBeInstanceOf(Date);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it("同一 (executionId, attemptSeq) 重复 ack：幂等、changed=false、不再写", async () => {
    const repo = makeRepo([
      row({ claimedAt: new Date(1), claimedAttemptSeq: 2 }),
    ]);
    const svc = makeService(repo);
    const res = await svc.ackPullClaim(input, ACTOR);
    expect(res.changed).toBe(false);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("attemptSeq 不符 ⇒ 409（RESOURCE_LEASE_FENCED），不写", async () => {
    const repo = makeRepo([row({ attemptSeq: 3 })]);
    const svc = makeService(repo);
    await expect(svc.ackPullClaim(input, ACTOR)).rejects.toMatchObject({
      errorCode: "RESOURCE_LEASE_FENCED",
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("不是 RUNNING ⇒ 409", async () => {
    const repo = makeRepo([row({ status: "failed" })]);
    const svc = makeService(repo);
    await expect(svc.ackPullClaim(input, ACTOR)).rejects.toMatchObject({
      errorCode: "RESOURCE_LEASE_FENCED",
    });
  });

  it("不属于调用方执行器 ⇒ 409", async () => {
    const repo = makeRepo([row({ executorId: "other" })]);
    const svc = makeService(repo);
    await expect(svc.ackPullClaim(input, ACTOR)).rejects.toMatchObject({
      errorCode: "RESOURCE_LEASE_FENCED",
    });
  });

  it("execution 不存在 ⇒ 404 TASK_EXECUTION_NOT_FOUND", async () => {
    const repo = makeRepo([]);
    const svc = makeService(repo);
    await expect(svc.ackPullClaim(input, ACTOR)).rejects.toMatchObject({
      errorCode: "TASK_EXECUTION_NOT_FOUND",
    });
  });

  it("execRepo 缺席 ⇒ EXECUTOR_PULL_UNAVAILABLE（不静默成功）", async () => {
    const svc = makeService(null);
    await expect(svc.ackPullClaim(input, ACTOR)).rejects.toMatchObject({
      errorCode: "EXECUTOR_PULL_UNAVAILABLE",
    });
  });

  it("入参非法 ⇒ VALIDATION_FAILED，不查库", async () => {
    const repo = makeRepo([row()]);
    const svc = makeService(repo);
    await expect(
      svc.ackPullClaim({ ...input, executionId: "../etc" }, ACTOR),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      svc.ackPullClaim({ ...input, attemptSeq: -1 }, ACTOR),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it("引用外部包时不会触碰 Redis（ack 是纯 DB 路径）", async () => {
    const repo = makeRepo([row()]);
    const svc = makeService(repo);
    await svc.ackPullClaim(input, ACTOR);
    // ack 路径不依赖 Redis：没有任何 client 访问（服务构造时 client 为 null）
    expect((svc as unknown as { client: unknown }).client).toBeNull();
  });
});
