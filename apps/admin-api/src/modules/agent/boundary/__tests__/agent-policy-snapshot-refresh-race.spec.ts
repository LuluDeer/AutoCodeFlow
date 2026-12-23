/**
 * 竞态回归：refresh 在途时到达的失效事件不能丢。
 *
 * 全部用内存替身（可挂起 findOne 的假 SystemConfigService）：
 * 旧 load 拿着旧 DB 值未返回期间 emit 失效，旧值落盘后必须再补刷一轮，
 * 最终快照必须等于新 DB 值；无失效时仍只 load 一轮；销毁后不再补刷。
 */
import { ConfigService } from "@nestjs/config";
import { SystemConfigService } from "../../../config/config.service";
import type { SystemConfig } from "../../../config/entities/system-config.entity";
import {
  AGENT_POLICY_KEYS,
  AgentPolicySnapshotService,
} from "../agent-policy-snapshot.service";

type RowValue = string | null | undefined;

function deferredSystemConfig(initial: Record<string, RowValue>) {
  const values: Record<string, RowValue> = { ...initial };
  const listeners = new Set<(key?: string) => void>();
  const held: Array<{ key: string; value: string; resolve: () => void }> = [];
  let holding = false;

  const findOne = jest.fn((key: string): Promise<SystemConfig> => {
    const value = values[key];
    if (value == null) {
      return Promise.reject(new Error(`CONFIG_ITEM_NOT_FOUND ${key}`));
    }
    if (!holding) {
      return Promise.resolve({ key, value } as SystemConfig);
    }
    return new Promise<SystemConfig>((resolve) => {
      held.push({
        key,
        value,
        resolve: () => resolve({ key, value } as SystemConfig),
      });
    });
  });

  const registerInvalidationListener = jest.fn((cb: (key?: string) => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  });

  return {
    values,
    findOne,
    registerInvalidationListener,
    listeners,
    emit(key?: string) {
      for (const cb of [...listeners]) cb(key);
    },
    /** 让接下来的一轮 load（4 次 findOne）挂起，并捕获调用时的 DB 值。 */
    holdNextLoad() {
      holding = true;
    },
    heldCount: () => held.length,
    /** 放行挂起的一轮；同时恢复正常直读，供后续补刷读到新值。 */
    resolveHeld() {
      holding = false;
      const batch = held.splice(0, held.length);
      for (const call of batch) call.resolve();
    },
    asService: () =>
      ({
        findOne,
        registerInvalidationListener,
      }) as unknown as SystemConfigService,
  };
}

const configStub = (env: Record<string, unknown> = {}) =>
  ({
    get: jest.fn((key: string) => env[key]),
  }) as unknown as ConfigService;

/** 只冲微任务队列：替身无真实 timer/IO。 */
const flush = async (times = 64) => {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
};

const KEYS = AGENT_POLICY_KEYS;

const initialValues = (): Record<string, string> => ({
  [KEYS.writeRequiresApproval]: "false",
  [KEYS.dangerousRequiresApproval]: "true",
  [KEYS.allowDangerous]: "true",
  [KEYS.executableSourceGate]: "true",
});

describe("AgentPolicySnapshotService · 在途刷新竞态", () => {
  it("在途刷新期间 emit 失效：旧 load 完成后必须补刷，最终快照等于新 DB 值", async () => {
    const db = deferredSystemConfig(initialValues());
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());
    svc.onModuleInit();
    try {
      await flush();
      expect(svc.getPolicy().allowDangerous).toBe(true);
      expect(db.findOne).toHaveBeenCalledTimes(4);

      db.holdNextLoad();
      const inFlight = svc.refresh();
      expect(db.heldCount()).toBe(4); // 旧读已发出但尚未返回

      // 管理员写 DB → upsert finally 广播；此时在途 load 仍拿着旧值。
      db.values[KEYS.allowDangerous] = "false";
      db.emit(KEYS.allowDangerous);

      db.resolveHeld(); // 旧 load 用「调用时读到的旧值」完成
      await inFlight;

      expect(svc.getPolicy().allowDangerous).toBe(false);
      expect(svc.getSnapshot().policy.allowDangerous).toBe(false);
      expect(db.findOne).toHaveBeenCalledTimes(12); // 预热 4 + 在途 4 + 补刷 4
    } finally {
      svc.onModuleDestroy();
    }
  });

  it("没有新失效事件时行为不变：一次 refresh 只 load 一轮，不产生额外循环", async () => {
    const db = deferredSystemConfig(initialValues());
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());

    await svc.refresh();
    expect(db.findOne).toHaveBeenCalledTimes(4);
    await flush();
    expect(db.findOne).toHaveBeenCalledTimes(4);
    expect(svc.getPolicy().allowDangerous).toBe(true);

    db.values[KEYS.allowDangerous] = "false";
    await svc.refresh();
    expect(db.findOne).toHaveBeenCalledTimes(8);
    await flush();
    expect(db.findOne).toHaveBeenCalledTimes(8);
    expect(svc.getPolicy().allowDangerous).toBe(false);
  });

  it("在途 load 读到旧值后立刻又有新 refresh：最终 snapshot 为新值", async () => {
    const db = deferredSystemConfig(initialValues());
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());

    db.holdNextLoad();
    const first = svc.refresh();
    expect(db.heldCount()).toBe(4);

    db.values[KEYS.allowDangerous] = "false";
    const second = svc.refresh(); // 在途命中：排队，不取消在途 load
    expect(second).toBe(first);

    db.resolveHeld();
    await Promise.all([first, second]);

    expect(svc.getPolicy().allowDangerous).toBe(false);
    expect(db.findOne).toHaveBeenCalledTimes(8);
  });

  it("在途 load 抛错后排队的新刷新仍会补刷，成功后快照切到新值", async () => {
    const db = deferredSystemConfig(initialValues());
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());
    await svc.refresh();
    expect(svc.getPolicy().allowDangerous).toBe(true);

    // load() 内 findOne 同步抛错 → load() reject → 走 catch 分支（保留旧快照）。
    db.findOne.mockImplementationOnce(() => {
      throw new Error("db down");
    });
    const first = svc.refresh();
    db.values[KEYS.allowDangerous] = "false";
    const second = svc.refresh(); // 在途期间又有新刷新请求

    await Promise.all([first, second]);

    expect(svc.getPolicy().allowDangerous).toBe(false);
    expect(db.findOne).toHaveBeenCalledTimes(4 + 1 + 4);
  });

  it("onModuleDestroy 清除已排队的刷新：旧 load 完成后不再触发补刷", async () => {
    const db = deferredSystemConfig(initialValues());
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());
    db.holdNextLoad();
    svc.onModuleInit(); // 注册监听并启动被挂起的预热 load
    expect(db.heldCount()).toBe(4);

    db.values[KEYS.allowDangerous] = "false";
    db.emit(KEYS.allowDangerous); // 在途期间排队
    svc.onModuleDestroy(); // 退订 + 清 timer + 清 pending

    db.resolveHeld();
    await flush();

    expect(db.findOne).toHaveBeenCalledTimes(4); // 只有被挂起的那一轮
    expect(svc.getPolicy().allowDangerous).toBe(true); // 在途旧读仍按原语义落盘
  });
});
