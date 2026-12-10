/**
 * R292 · GET /agent/policy/snapshot —— 策略快照 HTTP 读面判据钉子（单测级）。
 *
 * 钉住 brief §五：
 *  ① 200 响应形状：policy 三枚布尔 + executableSourceGate + source 枚举 +
 *     refreshedAt(ISO 字符串) + fingerprint + keys；
 *  ② fingerprint 等于 `computeApprovalPolicyFingerprint` 直算值（同源，不另写一套）；
 *  ③ service 缺席 ⇒ 503 `DEPENDENCY_UNAVAILABLE`（不回 200 空信封）；
 *  ④ 响应体只含布尔/枚举/指纹/键名：无密钥、无原始 DB 字符串值。
 */
import { ServiceUnavailableException } from "@nestjs/common";
import { AgentController } from "../agent.controller";
import { AppError } from "../../../common/errors/app-error";
import {
  AGENT_POLICY_KEYS,
  type AgentPolicySnapshot,
} from "../boundary/agent-policy-snapshot.service";
import { computeApprovalPolicyFingerprint } from "../runtime/agent-approvals.service";

const DB_FIXTURE: AgentPolicySnapshot = {
  policy: {
    writeRequiresApproval: true,
    dangerousRequiresApproval: false,
    allowDangerous: false,
  },
  executableSourceGate: true,
  source: "db",
  refreshedAt: new Date("2026-12-09T08:00:00.000Z"),
};

const ENV_FIXTURE: AgentPolicySnapshot = {
  policy: {
    writeRequiresApproval: false,
    dangerousRequiresApproval: true,
    allowDangerous: false,
  },
  executableSourceGate: false,
  source: "env",
  refreshedAt: new Date("2026-12-09T08:01:00.000Z"),
};

/**
 * AgentController 构造参数全部 @Optional 尾参：前 4 个必需位，之后按声明顺序
 * 补齐占位（R202/R205/R207/R278/R308/R325/R327/N8 教训——新参只能接在末尾）。
 */
function harness(opts: { snapshot?: AgentPolicySnapshot | null }) {
  const policySnapshot =
    opts.snapshot === null
      ? null
      : { getSnapshot: () => opts.snapshot as AgentPolicySnapshot };
  const ctl = new AgentController(
    {} as never, // sessions (1)
    {} as never, // budget (2)
    {} as never, // approvals (3)
    {} as never, // queue (4)
    null, // config (5)
    null, // backlog (6)
    null, // queueStall (7)
    null, // queueIdle (8)
    null, // inbox (9)
    null, // systemConfig (10)
    null, // telemetryOptin (11)
    null, // secretsCrypto (12)
    null, // executors (13)
    null, // optinRows (14)
    null, // confirmation (15)
    null, // moduleRef (16)
    null, // northStarMetrics (17)
    null, // steerInbox (18)
    null, // eventStream (19)
    null, // reclaim (20)
    policySnapshot as never, // policySnapshot (21, R292)
  );
  return { ctl };
}

describe("AgentController · GET /agent/policy/snapshot 读面", () => {
  it("① 200 形状与类型：policy 三布尔 + gate + source 枚举 + ISO 时间 + 指纹 + keys", async () => {
    const { ctl } = harness({ snapshot: DB_FIXTURE });
    const out = await ctl.getPolicySnapshot();

    expect(out.policy).toEqual({
      writeRequiresApproval: true,
      dangerousRequiresApproval: false,
      allowDangerous: false,
    });
    expect(typeof out.policy.writeRequiresApproval).toBe("boolean");
    expect(typeof out.policy.dangerousRequiresApproval).toBe("boolean");
    expect(typeof out.policy.allowDangerous).toBe("boolean");

    expect(out.executableSourceGate).toBe(true);
    expect(typeof out.executableSourceGate).toBe("boolean");

    expect(out.source).toBe("db");
    expect(["db", "env"]).toContain(out.source);

    expect(out.refreshedAt).toBe(DB_FIXTURE.refreshedAt.toISOString());
    expect(typeof out.refreshedAt).toBe("string");
    expect(out.refreshedAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );

    expect(out.keys).toEqual(Object.values(AGENT_POLICY_KEYS));
    expect(out.keys).toHaveLength(4);
    expect(out.keys.every((k) => k.startsWith("agent.policy."))).toBe(true);
  });

  it("② fingerprint 等于 computeApprovalPolicyFingerprint 直算值（db 快照）", async () => {
    const { ctl } = harness({ snapshot: DB_FIXTURE });
    const out = await ctl.getPolicySnapshot();

    const expected = computeApprovalPolicyFingerprint({
      ...DB_FIXTURE.policy,
      executableSourceGate: DB_FIXTURE.executableSourceGate,
    });
    expect(out.fingerprint).toBe(expected);
    expect(out.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("②b env 回落快照：source=env 原样透出，指纹仍按当前布尔直算（不被误判为关闭）", async () => {
    const { ctl } = harness({ snapshot: ENV_FIXTURE });
    const out = await ctl.getPolicySnapshot();

    expect(out.source).toBe("env");
    expect(out.policy).toEqual({
      writeRequiresApproval: false,
      dangerousRequiresApproval: true,
      allowDangerous: false,
    });
    expect(out.executableSourceGate).toBe(false);
    expect(out.fingerprint).toBe(
      computeApprovalPolicyFingerprint({
        ...ENV_FIXTURE.policy,
        executableSourceGate: ENV_FIXTURE.executableSourceGate,
      }),
    );
  });

  it("③ service 缺席 ⇒ 503 + DEPENDENCY_UNAVAILABLE，不回 200 空信封", async () => {
    const { ctl } = harness({ snapshot: null });
    const err = await ctl.getPolicySnapshot().catch((e) => e);

    // AppError 构造后把原型挂到 503 内置类上：按类断言 + errorCode 钉码。
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe("DEPENDENCY_UNAVAILABLE");
    expect((err as AppError).getStatus()).toBe(503);
  });

  it("④ 响应体无密钥、无原始 DB 字符串值（只有布尔、枚举、指纹与键名）", async () => {
    const { ctl } = harness({ snapshot: DB_FIXTURE });
    const out = await ctl.getPolicySnapshot();
    const serialized = JSON.stringify(out);

    // 不允许携带配置原文 / 密钥类字段。
    for (const banned of ["secret", "password", "token", "value", "raw"]) {
      expect(serialized.toLowerCase()).not.toContain(banned);
    }
    // policy 与 gate 必须是真布尔，不是 DB 行里的 'true'/'false' 字符串。
    expect(typeof out.policy.writeRequiresApproval).toBe("boolean");
    expect(typeof out.policy.dangerousRequiresApproval).toBe("boolean");
    expect(typeof out.policy.allowDangerous).toBe("boolean");
    expect(typeof out.executableSourceGate).toBe("boolean");
    expect(serialized).not.toBe('"true"');
  });
});
