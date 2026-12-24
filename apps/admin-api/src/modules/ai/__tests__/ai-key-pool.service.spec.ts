/**
 * W3-2：多 Key 池轮换单测。
 *
 * 替身：状态仓库内存实现；SystemConfig 内存 store；ConfigService 空壳（不连真实
 * Redis / DB）。覆盖：429/401 冷却当前 Key 后轮换下一把健康 Key；非 Key 级错误
 * 不轮换直接上抛。
 */
import { AiKeyPoolService } from "../ai-key-pool.service";
import type { AiProviderKeyState } from "../entities/ai-provider-key-state.entity";
import { fingerprintSecret } from "../ai-quota.util";

function makeStateRepo() {
  const rows: AiProviderKeyState[] = [];
  const match = (where: Record<string, unknown>) =>
    rows.filter((r) =>
      Object.entries(where).every(
        ([k, v]) => r[k as keyof AiProviderKeyState] === v,
      ),
    );
  return {
    rows,
    async find({ where }: { where: Record<string, unknown> }) {
      return match(where);
    },
    async findOneBy(where: Record<string, unknown>) {
      return match(where)[0] ?? null;
    },
    async insert(row: Partial<AiProviderKeyState>) {
      rows.push({
        id: `id-${rows.length}`,
        consecutiveFailures: 0,
        totalCalls: "0",
        totalFailures: "0",
        cooldownUntil: null,
        lastFailureAt: null,
        lastSuccessAt: null,
        ...row,
      } as AiProviderKeyState);
    },
    create(row: Partial<AiProviderKeyState>) {
      return {
        id: `id-${rows.length}`,
        consecutiveFailures: 0,
        totalCalls: "0",
        totalFailures: "0",
        cooldownUntil: null,
        lastFailureAt: null,
        lastSuccessAt: null,
        ...row,
      } as AiProviderKeyState;
    },
    async save(row: AiProviderKeyState) {
      const i = rows.findIndex((r) => r.id === row.id);
      if (i >= 0) rows[i] = { ...rows[i], ...row };
      else rows.push(row);
      return row;
    },
    async remove(row: AiProviderKeyState) {
      const i = rows.findIndex((r) => r.id === row.id);
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

function makeService(store: Record<string, string>) {
  const stateRepo = makeStateRepo();
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      key in store ? { value: store[key] } : null,
    ),
    upsert: jest.fn(async (dto: { key: string; value: string }) => {
      store[dto.key] = dto.value;
    }),
  };
  const config = { get: jest.fn() };
  const service = new AiKeyPoolService(
    stateRepo as never,
    systemConfig as never,
    config as never,
  );
  return { service, stateRepo, systemConfig };
}

describe("AiKeyPoolService 轮换", () => {
  it("429 冷却当前 Key → 轮换下一把健康 Key 成功", async () => {
    const store: Record<string, string> = {};
    const { service, stateRepo } = makeService(store);
    await service.saveKeys("p1", ["sk-key-1", "sk-key-2"]);

    const calls: string[] = [];
    const fn = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 429 } })
      .mockResolvedValueOnce("ok");

    const out = await service.invokeWithKeys("p1", async (key) => {
      calls.push(key ?? "");
      return fn(key);
    });

    expect(out).toBe("ok");
    expect(calls).toEqual(["sk-key-1", "sk-key-2"]);
    expect(fn).toHaveBeenCalledTimes(2);

    const fp1 = fingerprintSecret("sk-key-1");
    const fp2 = fingerprintSecret("sk-key-2");
    const row1 = stateRepo.rows.find((r) => r.keyFingerprint === fp1);
    const row2 = stateRepo.rows.find((r) => r.keyFingerprint === fp2);
    expect(row1?.cooldownUntil).not.toBeNull();
    expect(row1?.consecutiveFailures).toBe(1);
    expect(row2?.cooldownUntil).toBeNull();
    expect(row2?.consecutiveFailures).toBe(0);
  });

  it("401 同样轮换；非 Key 级错误（500）不轮换直接上抛", async () => {
    const store: Record<string, string> = {};
    const { service } = makeService(store);
    await service.saveKeys("p1", ["sk-a", "sk-b"]);

    const calls: string[] = [];
    const fn401 = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce("ok");
    const out1 = await service.invokeWithKeys("p1", async (key) => {
      calls.push(key ?? "");
      return fn401(key);
    });
    expect(out1).toBe("ok");
    expect(calls).toEqual(["sk-a", "sk-b"]);

    // 500：不轮换
    const calls2: string[] = [];
    const fn500 = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 500 } });
    await expect(
      service.invokeWithKeys("p1", async (key) => {
        calls2.push(key ?? "");
        return fn500(key);
      }),
    ).rejects.toBeTruthy();
    expect(calls2).toHaveLength(1);
  });

  it("删除指定指纹 Key；视图只含指纹与掩码，不含明文", async () => {
    const store: Record<string, string> = {};
    const { service } = makeService(store);
    await service.saveKeys("p1", ["sk-delete-me", skKeep()]);
    const before = await service.listKeyViews("p1");
    expect(before).toHaveLength(2);
    const target = before.find((k) => k.maskedPreview.startsWith("sk-"));
    await service.removeKey("p1", before[0].fingerprint);
    const after = await service.listKeyViews("p1");
    expect(after).toHaveLength(1);
    const serialized = JSON.stringify(after);
    expect(serialized).not.toContain("sk-delete-me");
    expect(target).toBeDefined();
  });
});

function skKeep() {
  return "sk-keep-123456";
}
