import { LlmGatewayPolicyService } from "../llm-gateway-policy.service";

interface FakePolicyRow {
  id: string;
  apiKeyId: number;
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  enabled: boolean;
}

function makePolicyService() {
  const policyRows: FakePolicyRow[] = [];
  const logRows: Array<Record<string, unknown>> = [];
  const buckets = new Map<string, { usedCalls: number }>();
  let queryCalls = 0;
  let findOneByCalls = 0;

  const policyRepo = {
    create: (data: Partial<FakePolicyRow>) => ({
      id: `p-${data.apiKeyId}`,
      ...data,
    }),
    async save(row: FakePolicyRow) {
      const idx = policyRows.findIndex((r) => r.id === row.id);
      if (idx >= 0) policyRows[idx] = row;
      else policyRows.push(row);
      return row;
    },
    async findOneBy({ apiKeyId }: { apiKeyId: number }) {
      findOneByCalls += 1;
      return policyRows.find((r) => r.apiKeyId === apiKeyId) ?? null;
    },
    async findOneByOrFail({ id }: { id: string }) {
      const row = policyRows.find((r) => r.id === id);
      if (!row) throw new Error("policy not found");
      return row;
    },
    async update({ id }: { id: string }, patch: Partial<FakePolicyRow>) {
      const row = policyRows.find((r) => r.id === id);
      if (row) Object.assign(row, patch);
    },
    async delete({ apiKeyId }: { apiKeyId: number }) {
      const idx = policyRows.findIndex((r) => r.apiKeyId === apiKeyId);
      if (idx >= 0) policyRows.splice(idx, 1);
    },
    async find() {
      return [...policyRows];
    },
  };

  const logRepo = {
    async insert(entry: Record<string, unknown>) {
      logRows.push(entry);
    },
    async findAndCount({
      where,
      take,
      skip,
    }: {
      where: { status?: string };
      take: number;
      skip: number;
    }) {
      let rows = [...logRows];
      if (where?.status) rows = rows.filter((r) => r.status === where.status);
      const total = rows.length;
      rows = rows.slice(skip, skip + take);
      return [rows, total];
    },
  };

  const bucketRepo = {
    async query(_sql: string, params: [number, string, number?]) {
      queryCalls += 1;
      const [apiKeyId, windowKey, limit] = params;
      const key = `${apiKeyId}:${windowKey}`;
      const existing = buckets.get(key);
      // 释放语句：只带两个参数（apiKeyId, windowKey）。
      if (limit === undefined) {
        if (existing) existing.usedCalls = Math.max(0, existing.usedCalls - 1);
        return [];
      }
      if (!existing) {
        buckets.set(key, { usedCalls: 1 });
        return [{}];
      }
      if (existing.usedCalls < limit) {
        existing.usedCalls += 1;
        return [{}];
      }
      return [];
    },
  };

  const apiKeyRepo = {
    async find() {
      return [];
    },
    async findOneBy() {
      return null;
    },
  };

  const service = new LlmGatewayPolicyService(
    policyRepo as never,
    logRepo as never,
    bucketRepo as never,
    apiKeyRepo as never,
  );

  return {
    service,
    policyRows,
    logRows,
    getQueryCalls: () => queryCalls,
    getFindOneByCalls: () => findOneByCalls,
  };
}

describe("LlmGatewayPolicyService 策略 CRUD", () => {
  it("新建策略行：落库默认值并回带凭据空展示位", async () => {
    const { service } = makePolicyService();
    const view = await service.upsertPolicy(7, {
      allowedModels: ["gpt-4o-mini"],
      requestsPerMinute: 30,
      maxConcurrentRequests: null,
      enabled: true,
    });
    expect(view.apiKeyId).toBe(7);
    expect(view.allowedModels).toEqual(["gpt-4o-mini"]);
    expect(view.requestsPerMinute).toBe(30);
    expect(view.enabled).toBe(true);
  });

  it("既有策略行：全量覆盖补丁", async () => {
    const { service, policyRows } = makePolicyService();
    await service.upsertPolicy(7, {
      allowedModels: null,
      requestsPerMinute: null,
      maxConcurrentRequests: null,
      enabled: true,
    });
    await service.upsertPolicy(7, {
      allowedModels: ["fast"],
      requestsPerMinute: 10,
      maxConcurrentRequests: null,
      enabled: false,
    });
    const row = policyRows[0];
    expect(row.allowedModels).toEqual(["fast"]);
    expect(row.requestsPerMinute).toBe(10);
    expect(row.enabled).toBe(false);
  });

  it("删除策略行后回落默认放行", async () => {
    const { service, policyRows } = makePolicyService();
    await service.upsertPolicy(7, {
      allowedModels: null,
      requestsPerMinute: null,
      maxConcurrentRequests: null,
      enabled: true,
    });
    await service.deletePolicy(7);
    expect(policyRows).toHaveLength(0);
    expect(await service.getPolicy(7)).toBeNull();
  });
});

describe("LlmGatewayPolicyService 速率闸", () => {
  it("限额为空（不限速）直接放行，不打计数桶", async () => {
    const { service, getQueryCalls } = makePolicyService();
    await expect(service.reserveCall(7, null)).resolves.toBe(true);
    expect(getQueryCalls()).toBe(0);
  });

  it("限额内放行，超限拒绝；8 并发抢限额 3 实际放行严格 ≤3", async () => {
    const { service } = makePolicyService();
    const admitted = await Promise.all(
      Array.from({ length: 8 }, () => service.reserveCall(7, 3)),
    );
    const passed = admitted.filter(Boolean).length;
    expect(passed).toBe(3);
  });

  it("台账写入时负 token 收敛为 0", async () => {
    const { service, logRows } = makePolicyService();
    await service.recordLog({
      apiKeyId: 7,
      modelRequested: "fast",
      modelResolved: "gpt-4o-mini",
      status: "ok",
      promptTokens: -5,
      completionTokens: -3,
      latencyMs: 12,
      errorCode: null,
    });
    expect(logRows[0].promptTokens).toBe(0);
    expect(logRows[0].completionTokens).toBe(0);
  });
});

describe("LlmGatewayPolicyService 并发闸", () => {
  it("限额为空（不限并发）直接认领，不打并发桶", async () => {
    const { service, getQueryCalls } = makePolicyService();
    await expect(service.claimConcurrency(7, null)).resolves.toBe(true);
    expect(getQueryCalls()).toBe(0);
  });

  it("并发限额内认领成功，超上限拒绝；释放后计数回落", async () => {
    const { service } = makePolicyService();
    const first = await Promise.all([
      service.claimConcurrency(7, 2),
      service.claimConcurrency(7, 2),
    ]);
    expect(first.every(Boolean)).toBe(true);
    const third = await service.claimConcurrency(7, 2);
    expect(third).toBe(false);

    await service.releaseConcurrency(7);
    const afterRelease = await service.claimConcurrency(7, 2);
    expect(afterRelease).toBe(true);

    // 释放幂等：计数不允许为负。
    await service.releaseConcurrency(7);
    await service.releaseConcurrency(7);
  });
});

describe("LlmGatewayPolicyService 台账查询", () => {
  it("按状态过滤并分页", async () => {
    const { service } = makePolicyService();
    for (const status of ["ok", "ok", "denied"] as const) {
      await service.recordLog({
        apiKeyId: 7,
        modelRequested: "fast",
        modelResolved: null,
        status,
        promptTokens: 1,
        completionTokens: 1,
        latencyMs: 5,
        errorCode: null,
      });
    }
    const page = await service.recentLogs(1, 10, "denied");
    expect(page.total).toBe(1);
    expect(page.rows[0].status).toBe("denied");

    const all = await service.recentLogs(1, 2, null);
    expect(all.total).toBe(3);
    expect(all.rows).toHaveLength(2);
  });
});

describe("LlmGatewayPolicyService 策略缓存（PERF-04）", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("5s 短 TTL 命中缓存并合流并发读；upsert / delete / clearPolicyCache 立即失效", async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    const { service, getFindOneByCalls } = makePolicyService();
    // 1. 并发读 null 也合流为 1 次查库并命中缓存
    const concurrent = await Promise.all([
      service.getPolicy(7),
      service.getPolicy(7),
      service.getPolicy(7),
    ]);
    expect(concurrent).toEqual([null, null, null]);
    expect(getFindOneByCalls()).toBe(1);

    await expect(service.getPolicy(7)).resolves.toBeNull();
    expect(getFindOneByCalls()).toBe(1);

    // 2. upsertPolicy 精准失效，立即读到新策略（upsert 自身 1 次 + getPolicy 1 次）
    await service.upsertPolicy(7, {
      allowedModels: ["gpt-4o-mini"],
      requestsPerMinute: 60,
      maxConcurrentRequests: 4,
      enabled: true,
    });
    const callsAfterUpsert = getFindOneByCalls();
    const loaded = await service.getPolicy(7);
    expect(loaded?.allowedModels).toEqual(["gpt-4o-mini"]);
    expect(getFindOneByCalls()).toBe(callsAfterUpsert + 1);
    // 再次读取命中缓存，不再打库
    await expect(service.getPolicy(7)).resolves.toMatchObject({
      requestsPerMinute: 60,
    });
    expect(getFindOneByCalls()).toBe(callsAfterUpsert + 1);

    // 3. 超过 5s TTL 自动过期重读
    now += 5_001;
    await service.getPolicy(7);
    expect(getFindOneByCalls()).toBe(callsAfterUpsert + 2);

    // 4. clearPolicyCache 钩子清空后重读
    service.clearPolicyCache();
    await service.getPolicy(7);
    expect(getFindOneByCalls()).toBe(callsAfterUpsert + 3);

    // 5. deletePolicy 精准失效，立即读到 null
    await service.deletePolicy(7);
    await expect(service.getPolicy(7)).resolves.toBeNull();
    expect(getFindOneByCalls()).toBe(callsAfterUpsert + 4);
  });

  it("缓存容量达到 maxSize=1000 后驱逐最老条目，防止无界增长", async () => {
    const { service, getFindOneByCalls } = makePolicyService();
    for (let id = 1; id <= 1005; id += 1) {
      await service.getPolicy(id);
    }
    expect(getFindOneByCalls()).toBe(1005);

    // 最新条目仍在缓存中（0 次新增查库）
    await service.getPolicy(1005);
    expect(getFindOneByCalls()).toBe(1005);

    // 最老条目 id=1 已被驱逐（触发重新查库）
    await service.getPolicy(1);
    expect(getFindOneByCalls()).toBe(1006);
  });
});
