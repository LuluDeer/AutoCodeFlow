/**
 * ADR-045 — release-policy.adapter 的单测（releasePolicyAdapter / readBool）。
 *
 * 目标：四项策略键经 readBool -> ApprovalPolicySnapshot -> 指纹；
 * 读不到配置或算指纹失败时 fail-closed 返回 null（旧审批不发布）。
 * computeApprovalPolicyFingerprint 用替身，以便逐字断言快照口径（覆盖项集合不漂移）。
 * 验收级别：单测 / 依赖替身，非真实 ConfigService / Nest DI。
 */
import type { ConfigService } from "@nestjs/config";
import { computeApprovalPolicyFingerprint } from "../../agent/runtime/agent-approvals.service";
import { releasePolicyAdapter } from "../release-policy.adapter";

jest.mock("../../agent/runtime/agent-approvals.service", () => ({
  computeApprovalPolicyFingerprint: jest.fn(),
}));

const mockedFingerprint =
  computeApprovalPolicyFingerprint as jest.MockedFunction<
    typeof computeApprovalPolicyFingerprint
  >;

const KEY = {
  write: "agent.policy.writeRequiresApproval",
  dangerous: "agent.policy.dangerousRequiresApproval",
  allow: "agent.policy.allowDangerous",
  executable: "agent.policy.executableSourceGate",
} as const;

const configWith = (values: Record<string, unknown>): ConfigService =>
  ({
    get: jest.fn((key: string) => values[key]),
  }) as unknown as ConfigService;

describe("releasePolicyAdapter.currentFingerprint", () => {
  beforeEach(() => {
    mockedFingerprint.mockReset();
    mockedFingerprint.mockReturnValue("fp-test");
  });

  it("happy path: true/false/1/0 strings map to the snapshot and return its fingerprint", () => {
    const config = configWith({
      [KEY.write]: "true",
      [KEY.dangerous]: "false",
      [KEY.allow]: "1",
      [KEY.executable]: "0",
    });

    expect(releasePolicyAdapter(config).currentFingerprint()).toBe("fp-test");
    expect(mockedFingerprint).toHaveBeenCalledTimes(1);
    expect(mockedFingerprint).toHaveBeenCalledWith({
      writeRequiresApproval: true,
      dangerousRequiresApproval: false,
      allowDangerous: true,
      executableSourceGate: false,
    });
  });

  it("null/undefined config values use the declared per-key fallbacks", () => {
    const config = configWith({
      [KEY.write]: null,
      [KEY.dangerous]: undefined,
      [KEY.allow]: null,
      [KEY.executable]: undefined,
    });

    expect(releasePolicyAdapter(config).currentFingerprint()).toBe("fp-test");
    expect(mockedFingerprint).toHaveBeenCalledWith({
      writeRequiresApproval: false,
      dangerousRequiresApproval: true,
      allowDangerous: false,
      executableSourceGate: true,
    });
  });

  it("trims/lower-cases strings and falls back on unrecognized values", () => {
    const config = configWith({
      [KEY.write]: " TRUE ",
      [KEY.dangerous]: "FALSE",
      [KEY.allow]: "yes",
      [KEY.executable]: 2,
    });

    expect(releasePolicyAdapter(config).currentFingerprint()).toBe("fp-test");
    expect(mockedFingerprint).toHaveBeenCalledWith({
      writeRequiresApproval: true,
      dangerousRequiresApproval: false,
      allowDangerous: false,
      executableSourceGate: true,
    });
  });

  it("error branch: config.get throws -> null (fail-closed), no fingerprint call", () => {
    const config = {
      get: jest.fn(() => {
        throw new Error("config unavailable");
      }),
    } as unknown as ConfigService;

    expect(releasePolicyAdapter(config).currentFingerprint()).toBeNull();
    expect(mockedFingerprint).not.toHaveBeenCalled();
  });

  it("error branch: fingerprint computation throws -> null (fail-closed)", () => {
    mockedFingerprint.mockImplementation(() => {
      throw new Error("hash failure");
    });
    const config = configWith({
      [KEY.write]: true,
      [KEY.dangerous]: true,
      [KEY.allow]: false,
      [KEY.executable]: true,
    });

    expect(releasePolicyAdapter(config).currentFingerprint()).toBeNull();
  });
});
