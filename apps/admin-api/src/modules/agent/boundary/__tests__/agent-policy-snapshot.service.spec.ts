/**
 * R291 · 同步策略快照单测（内存替身：假 SystemConfigService / 假 ConfigService）。
 *
 * 钉住：首帧 fail-closed、DB true/false 覆盖 env、缺行/脏值逐键回退、
 * 失效回调原子替换、30s 定时兜底、销毁清理。
 */
import { ConfigService } from "@nestjs/config";
import { SystemConfigService } from "../../../config/config.service";
import type { SystemConfig } from "../../../config/entities/system-config.entity";
import {
  AGENT_POLICY_KEYS,
  AGENT_POLICY_SNAPSHOT_REFRESH_MS,
  AgentPolicySnapshotService,
  parsePolicyBool,
} from "../agent-policy-snapshot.service";
import { DEFAULT_APPROVAL_POLICY } from "../agent-boundary.service";

type RowValue = string | null | undefined;

function fakeSystemConfig(
  initial: Record<string, RowValue>,
  rejectKeys: string[] = [],
) {
  const values: Record<string, RowValue> = { ...initial };
  const listeners = new Set<(key?: string) => void>();
  const findOne = jest.fn(async (key: string): Promise<SystemConfig> => {
    if (rejectKeys.includes(key) || values[key] == null) {
      throw new Error(`CONFIG_ITEM_NOT_FOUND ${key}`);
    }
    return { key, value: values[key] as string } as SystemConfig;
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

/** 只冲微任务队列：findOne 替身立即 resolve，不需要跑真实 timer。 */
const flush = async (times = 16) => {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
};

const KEYS = AGENT_POLICY_KEYS;

describe("AgentPolicySnapshotService · R291 同步策略快照", () => {
  describe("parsePolicyBool（DB 值解析纪律）", () => {
    it("只认 true/false 字面量（大小写/空白容错），boolean 直通，其余 null", () => {
      expect(parsePolicyBool("true")).toBe(true);
      expect(parsePolicyBool(" FALSE ")).toBe(false);
      expect(parsePolicyBool(true)).toBe(true);
      expect(parsePolicyBool(false)).toBe(false);
      for (const dirty of ["1", "0", "yes", "", null, undefined, 1, {}]) {
        expect(parsePolicyBool(dirty)).toBeNull();
      }
    });
  });

  it("首帧 fail-closed：构造即默认策略 + 源闸 true，且一次 DB 都没读", () => {
    const db = fakeSystemConfig({
      [KEYS.allowDangerous]: "true",
      [KEYS.executableSourceGate]: "false",
    });
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());

    const snap = svc.getSnapshot();
    expect(snap.policy).toEqual(DEFAULT_APPROVAL_POLICY);
    expect(snap.policy.dangerousRequiresApproval).toBe(true);
    expect(snap.policy.allowDangerous).toBe(false);
    expect(snap.executableSourceGate).toBe(true);
    expect(snap.source).toBe("env");
    expect(db.findOne).not.toHaveBeenCalled();
  });

  it("DB true/false 覆盖 env（预热后同步读面立即改口径）；四键齐全 ⇒ source=db", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: " FALSE ",
      [KEYS.dangerousRequiresApproval]: "TRUE",
      [KEYS.allowDangerous]: "false",
      [KEYS.executableSourceGate]: "true",
    });
    const svc = new AgentPolicySnapshotService(
      configStub({
        [KEYS.writeRequiresApproval]: "true",
        [KEYS.dangerousRequiresApproval]: "false",
        [KEYS.allowDangerous]: "true",
        [KEYS.executableSourceGate]: "false",
      }),
      db.asService(),
    );

    await svc.refresh();

    expect(svc.getPolicy()).toEqual({
      writeRequiresApproval: false,
      dangerousRequiresApproval: true,
      allowDangerous: false,
    });
    expect(svc.getExecutableSourceGate()).toBe(true);
    expect(svc.getSnapshot().source).toBe("db");
    expect(db.findOne).toHaveBeenCalledTimes(4);
  });

  it("缺行/DB 异常/脏值逐键回退 env/default（不牵连已配好的键）", async () => {
    const db = fakeSystemConfig(
      {
        [KEYS.writeRequiresApproval]: "true",
        // 脏值不能把 dangerous 悄悄改向 fail-open
        [KEYS.dangerousRequiresApproval]: "yes",
        [KEYS.allowDangerous]: "true",
        // executableSourceGate 缺行 ⇒ 回落 env
      },
      [KEYS.allowDangerous], // 即便上面写了值，这里模拟一次真实 DB 异常覆盖该键
    );
    const svc = new AgentPolicySnapshotService(
      configStub({
        [KEYS.writeRequiresApproval]: "false",
        [KEYS.dangerousRequiresApproval]: "false",
        [KEYS.allowDangerous]: "false",
        [KEYS.executableSourceGate]: "false",
      }),
      db.asService(),
    );

    await svc.refresh();

    expect(svc.getPolicy()).toEqual({
      writeRequiresApproval: true, // DB 生效
      dangerousRequiresApproval: false, // 脏值 ⇒ env
      allowDangerous: false, // 异常 ⇒ env（fail-closed）
    });
    expect(svc.getExecutableSourceGate()).toBe(false); // 缺行 ⇒ env
    expect(svc.getSnapshot().source).toBe("env");
  });

  it("SystemConfigService 缺席（既有单测装配）⇒ 纯 env/default，不抛错", async () => {
    const svc = new AgentPolicySnapshotService(
      configStub({
        [KEYS.writeRequiresApproval]: "1",
        [KEYS.dangerousRequiresApproval]: "0",
        [KEYS.allowDangerous]: "false",
        [KEYS.executableSourceGate]: "0",
      }),
      null,
    );

    await svc.refresh();

    expect(svc.getPolicy()).toEqual({
      writeRequiresApproval: true,
      dangerousRequiresApproval: false,
      allowDangerous: false,
    });
    expect(svc.getExecutableSourceGate()).toBe(false);
    expect(svc.getSnapshot().source).toBe("env");
  });

  it("DB 全故障时逐键回退 env/default，仍 fail-closed（不退化成 allow）", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: "true",
      [KEYS.dangerousRequiresApproval]: "false",
      [KEYS.allowDangerous]: "true",
      [KEYS.executableSourceGate]: "false",
    });
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());
    await svc.refresh();
    expect(svc.getPolicy().allowDangerous).toBe(true);

    // 四键全部 DB 故障：不能沿用旧放开值，也不能变成空快照放行。
    db.findOne.mockRejectedValue(new Error("db down"));
    await svc.refresh();

    expect(svc.getPolicy()).toEqual(DEFAULT_APPROVAL_POLICY);
    expect(svc.getExecutableSourceGate()).toBe(true);
    expect(svc.getSnapshot().source).toBe("env");
  });

  it("失效回调触发原子替换：旧快照冻结不变、新快照一次性可见", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: "false",
      [KEYS.dangerousRequiresApproval]: "true",
      [KEYS.allowDangerous]: "false",
      [KEYS.executableSourceGate]: "true",
    });
    const svc = new AgentPolicySnapshotService(configStub(), db.asService());
    svc.onModuleInit();
    await flush();
    expect(db.registerInvalidationListener).toHaveBeenCalledTimes(1);
    const before = svc.getSnapshot();
    expect(before.policy.allowDangerous).toBe(false);

    db.values[KEYS.allowDangerous] = "true";
    db.values[KEYS.executableSourceGate] = "false";
    db.emit(KEYS.allowDangerous); // 本地写 / 远端 evict 都走这个回调
    await flush();

    const after = svc.getSnapshot();
    expect(after).not.toBe(before);
    expect(before.policy.allowDangerous).toBe(false); // 旧对象不可变
    expect(after.policy.allowDangerous).toBe(true);
    expect(after.executableSourceGate).toBe(false);
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after.policy)).toBe(true);
    svc.onModuleDestroy();
  });

  it("定时兜底：无事件时 30s 自刷（leader 无关，每实例自刷）", async () => {
    jest.useFakeTimers();
    try {
      const db = fakeSystemConfig({
        [KEYS.writeRequiresApproval]: "false",
        [KEYS.dangerousRequiresApproval]: "true",
        [KEYS.allowDangerous]: "false",
        [KEYS.executableSourceGate]: "true",
      });
      const svc = new AgentPolicySnapshotService(configStub(), db.asService());
      svc.onModuleInit();
      await flush();
      expect(svc.getPolicy().allowDangerous).toBe(false);

      // 事件丢失：只改 DB，不发回调。
      db.values[KEYS.allowDangerous] = "true";
      jest.advanceTimersByTime(AGENT_POLICY_SNAPSHOT_REFRESH_MS);
      await flush();

      expect(svc.getPolicy().allowDangerous).toBe(true);
      svc.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("销毁清理：定时器清零 + 退订后广播/定时都不再刷新", async () => {
    jest.useFakeTimers();
    try {
      const db = fakeSystemConfig({
        [KEYS.writeRequiresApproval]: "false",
        [KEYS.dangerousRequiresApproval]: "true",
        [KEYS.allowDangerous]: "false",
        [KEYS.executableSourceGate]: "true",
      });
      const svc = new AgentPolicySnapshotService(configStub(), db.asService());
      svc.onModuleInit();
      await flush();
      expect(jest.getTimerCount()).toBe(1);
      const callsAfterInit = (db.findOne as jest.Mock).mock.calls.length;

      svc.onModuleDestroy();
      expect(jest.getTimerCount()).toBe(0);
      expect(db.listeners.size).toBe(0);

      db.values[KEYS.allowDangerous] = "true";
      db.emit();
      jest.advanceTimersByTime(AGENT_POLICY_SNAPSHOT_REFRESH_MS * 2);
      await flush();

      expect(db.findOne).toHaveBeenCalledTimes(callsAfterInit);
    } finally {
      jest.useRealTimers();
    }
  });
});
