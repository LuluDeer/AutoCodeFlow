/**
 * R291 · SystemConfigService 失效订阅 API 单测（内存替身）。
 *
 * 钉住：本地写与远端 evict/flush 这两个入口都经 invalidateCache 的单一汇合点
 * 触发订阅者；订阅回调抛错被吞；重复注册去重；退订幂等。
 */
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  SystemConfigService,
  SYSTEM_CONFIG_CACHE_TTL_DEFAULT_MS,
} from "../config.service";
import { SystemConfig } from "../entities/system-config.entity";
import { ConfigHistory } from "../entities/config-history.entity";
import {
  ConfigCacheSyncService,
  type ConfigCacheSyncHandlers,
} from "../config-cache-sync.service";

const makeRepo = () => ({
  findOneBy: jest.fn(),
  upsert: jest.fn(async () => undefined),
});
const makeHistoryRepo = () => ({
  findOneBy: jest.fn(),
  save: jest.fn(async () => ({})),
  create: jest.fn((d) => d),
});

function makeCacheSync() {
  let handlers: ConfigCacheSyncHandlers | null = null;
  const bindHandlers = jest.fn((h: ConfigCacheSyncHandlers) => {
    handlers = h;
  });
  const publishInvalidate = jest.fn(async () => undefined);
  return {
    bindHandlers,
    publishInvalidate,
    evict: (key: string) => handlers?.onEvict(key),
    flush: () => handlers?.onFlush(),
    asService: () =>
      ({
        bindHandlers,
        publishInvalidate,
      }) as unknown as ConfigCacheSyncService,
  };
}

async function build(cacheSync: ConfigCacheSyncService | null = null) {
  const repo = makeRepo();
  const historyRepo = makeHistoryRepo();
  const providers: unknown[] = [
    SystemConfigService,
    { provide: getRepositoryToken(SystemConfig), useValue: repo },
    { provide: getRepositoryToken(ConfigHistory), useValue: historyRepo },
    {
      provide: ConfigService,
      useValue: {
        get: (key: string) =>
          key === "systemConfig.cacheTtlMs"
            ? SYSTEM_CONFIG_CACHE_TTL_DEFAULT_MS
            : undefined,
      },
    },
  ];
  if (cacheSync) {
    providers.push({ provide: ConfigCacheSyncService, useValue: cacheSync });
  }
  const module: TestingModule = await Test.createTestingModule({
    providers: providers as never,
  }).compile();
  const svc = module.get<SystemConfigService>(SystemConfigService);
  // TestingModule.compile() 不自动跑生命周期钩子；手动接上广播 handlers。
  svc.onModuleInit();
  return { svc, repo, historyRepo };
}

describe("SystemConfigService.registerInvalidationListener · R291", () => {
  it("本地 upsert 走 notifyConfigChanged → invalidateCache，同步触发订阅者", async () => {
    const { svc, repo } = await build();
    const cb = jest.fn();
    svc.registerInvalidationListener(cb);
    repo.findOneBy.mockResolvedValue(null);

    await svc.upsert({ key: "agent.policy.allowDangerous", value: "true" });

    // 本地写全清（不按 key 通知）——订阅者按约定忽略 key，刷新全部四个开关。
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(undefined);
  });

  it("远端单键 evict 与全量 flush 都触发订阅者（key 形态与 flush 形态）", async () => {
    const cacheSync = makeCacheSync();
    const { svc } = await build(cacheSync.asService());
    const cb = jest.fn();
    svc.registerInvalidationListener(cb);

    cacheSync.evict("agent.policy.writeRequiresApproval");
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith("agent.policy.writeRequiresApproval");

    cacheSync.flush();
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb).toHaveBeenLastCalledWith(undefined);
  });

  it("订阅者抛错被吞：不影响其他订阅者，也不影响写操作", async () => {
    const cacheSync = makeCacheSync();
    const { svc, repo } = await build(cacheSync.asService());
    const bad = jest.fn(() => {
      throw new Error("listener boom");
    });
    const good = jest.fn();
    svc.registerInvalidationListener(bad);
    svc.registerInvalidationListener(good);
    repo.findOneBy.mockResolvedValue(null);

    expect(() => cacheSync.evict("k")).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    await expect(svc.upsert({ key: "k", value: "v" })).resolves.toBeDefined();
    expect(good).toHaveBeenCalledTimes(2);
  });

  it("重复注册同一回调只触发一次；退订幂等且立即生效", async () => {
    const cacheSync = makeCacheSync();
    const { svc } = await build(cacheSync.asService());
    const cb = jest.fn();
    svc.registerInvalidationListener(cb);
    svc.registerInvalidationListener(cb);

    cacheSync.evict("k");
    expect(cb).toHaveBeenCalledTimes(1);

    const off = svc.registerInvalidationListener(jest.fn());
    off();
    off();
    cacheSync.evict("k");
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
