/**
 * R291 · boundary setter 同源钉子（内存替身）。
 *
 * ① attachPolicySnapshot 后 resolve* 与快照服务逐字同源；
 * ② 快照原子替换后 resolve* 同步变化，指纹 = 同一份快照的指纹；
 * ③ 反证：不挂 setter 时 DB 改写对 boundary 完全不可见（仍只读 env）。
 */
import { ConfigService } from "@nestjs/config";
import { AgentBoundaryService } from "../agent-boundary.service";
import {
  AGENT_POLICY_KEYS,
  AgentPolicySnapshotService,
} from "../agent-policy-snapshot.service";
import type { SystemConfigService } from "../../../config/config.service";
import type { SystemConfig } from "../../../config/entities/system-config.entity";
import { computeApprovalPolicyFingerprint } from "../../runtime/agent-approvals.service";

const KEYS = AGENT_POLICY_KEYS;

const configStub = (env: Record<string, unknown> = {}) =>
  ({
    get: jest.fn((key: string) => env[key]),
  }) as unknown as ConfigService;

function fakeSystemConfig(values: Record<string, string>) {
  const listeners = new Set<(key?: string) => void>();
  const findOne = jest.fn(async (key: string): Promise<SystemConfig> => {
    const value = values[key];
    if (value === undefined) throw new Error(`CONFIG_ITEM_NOT_FOUND ${key}`);
    return { key, value } as SystemConfig;
  });
  return {
    values,
    findOne,
    asService: () =>
      ({
        findOne,
        registerInvalidationListener: (cb: (key?: string) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      }) as unknown as SystemConfigService,
    emit: () => {
      for (const cb of [...listeners]) cb();
    },
  };
}

const flush = async (times = 16) => {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
};

function fingerprintOf(boundary: AgentBoundaryService): string {
  return computeApprovalPolicyFingerprint({
    ...boundary.resolveApprovalPolicy(),
    executableSourceGate: boundary.resolveExecutableSourceGate(),
  });
}

describe("AgentBoundaryService.attachPolicySnapshot · R291 同源", () => {
  const env = {
    [KEYS.writeRequiresApproval]: "false",
    [KEYS.dangerousRequiresApproval]: "false",
    [KEYS.allowDangerous]: "true",
    [KEYS.executableSourceGate]: "false",
  };

  it("挂上快照后 resolve* 逐字等于快照服务（DB 覆盖 env）", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: "true",
      [KEYS.dangerousRequiresApproval]: "true",
      [KEYS.allowDangerous]: "false",
      [KEYS.executableSourceGate]: "true",
    });
    const snapshot = new AgentPolicySnapshotService(
      configStub(env),
      db.asService(),
    );
    await snapshot.refresh();
    const boundary = new AgentBoundaryService(configStub(env));
    boundary.attachPolicySnapshot(snapshot);

    expect(boundary.resolveApprovalPolicy()).toEqual(snapshot.getPolicy());
    expect(boundary.resolveExecutableSourceGate()).toBe(
      snapshot.getExecutableSourceGate(),
    );
    expect(boundary.resolveApprovalPolicy()).toEqual({
      writeRequiresApproval: true,
      dangerousRequiresApproval: true,
      allowDangerous: false,
    });
    expect(boundary.resolveExecutableSourceGate()).toBe(true);
  });

  it("快照原子替换后 resolve* 同步变化；指纹函数读的是同一份快照", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: "false",
      [KEYS.dangerousRequiresApproval]: "true",
      [KEYS.allowDangerous]: "false",
      [KEYS.executableSourceGate]: "true",
    });
    const snapshot = new AgentPolicySnapshotService(
      configStub(env),
      db.asService(),
    );
    snapshot.onModuleInit();
    await flush();
    const boundary = new AgentBoundaryService(configStub(env));
    boundary.attachPolicySnapshot(snapshot);
    const before = fingerprintOf(boundary);
    const beforeFromSnapshot = computeApprovalPolicyFingerprint({
      ...snapshot.getPolicy(),
      executableSourceGate: snapshot.getExecutableSourceGate(),
    });
    expect(before).toBe(beforeFromSnapshot);

    db.values[KEYS.allowDangerous] = "true";
    db.values[KEYS.executableSourceGate] = "false";
    db.emit(); // 等价于本地写 / 远端 evict 触发 invalidation listener
    await flush();

    const after = fingerprintOf(boundary);
    expect(after).not.toBe(before);
    expect(boundary.resolveApprovalPolicy()).toEqual(snapshot.getPolicy());
    expect(boundary.resolveExecutableSourceGate()).toBe(
      snapshot.getExecutableSourceGate(),
    );
    expect(boundary.resolveApprovalPolicy().allowDangerous).toBe(true);
    expect(boundary.resolveExecutableSourceGate()).toBe(false);
    expect(after).toBe(
      computeApprovalPolicyFingerprint({
        ...snapshot.getPolicy(),
        executableSourceGate: snapshot.getExecutableSourceGate(),
      }),
    );
    snapshot.onModuleDestroy();
  });

  it("反证：去掉 setter（不挂快照）时 DB 改写对 boundary 不可见，仍只读 env", async () => {
    const db = fakeSystemConfig({
      [KEYS.writeRequiresApproval]: "false",
      [KEYS.dangerousRequiresApproval]: "true",
      [KEYS.allowDangerous]: "false",
      [KEYS.executableSourceGate]: "true",
    });
    const snapshot = new AgentPolicySnapshotService(
      configStub(env),
      db.asService(),
    );
    await snapshot.refresh();
    const bare = new AgentBoundaryService(configStub(env));
    const attached = new AgentBoundaryService(configStub(env));
    attached.attachPolicySnapshot(snapshot);

    // env 里 allowDangerous=true / 源闸=false；DB 里相反。
    expect(bare.resolveApprovalPolicy().allowDangerous).toBe(true);
    expect(bare.resolveExecutableSourceGate()).toBe(false);
    expect(attached.resolveApprovalPolicy().allowDangerous).toBe(false);
    expect(attached.resolveExecutableSourceGate()).toBe(true);

    // DB 改写并刷新快照：只有挂了 setter 的 boundary 看得见。
    db.values[KEYS.allowDangerous] = "true";
    db.values[KEYS.executableSourceGate] = "false";
    await snapshot.refresh();
    expect(attached.resolveApprovalPolicy().allowDangerous).toBe(true);
    expect(attached.resolveExecutableSourceGate()).toBe(false);
    expect(bare.resolveApprovalPolicy().allowDangerous).toBe(true); // 本来就是 env 值，未受 DB 影响
    expect(fingerprintOf(bare)).toBe(
      computeApprovalPolicyFingerprint({
        writeRequiresApproval: false,
        dangerousRequiresApproval: false,
        allowDangerous: true,
        executableSourceGate: false,
      }),
    );
  });

  it("缺席 setter 时逐字保持原 readBool 口径（既有单测装配零影响）", () => {
    const boundary = new AgentBoundaryService(
      configStub({
        [KEYS.writeRequiresApproval]: "1",
        [KEYS.dangerousRequiresApproval]: "0",
        [KEYS.allowDangerous]: "yes", // 非法 ⇒ fallback false
        [KEYS.executableSourceGate]: "0",
      }),
    );

    expect(boundary.resolveApprovalPolicy()).toEqual({
      writeRequiresApproval: true,
      dangerousRequiresApproval: false,
      allowDangerous: false,
    });
    expect(boundary.resolveExecutableSourceGate()).toBe(false);
  });
});
