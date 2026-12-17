import { ServiceUnavailableException } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";
import type { ApprovalPhraseDto } from "../dto/approval-phrase.dto";
import type { AgentApproval } from "../entities/agent-approval.entity";
import {
  AgentApprovalsService,
  computeApprovalPolicyFingerprint,
} from "../runtime/agent-approvals.service";

/**
 * phrase 审批的 policyFingerprint 必须取自 DB 策略快照（R291
 * `AgentPolicySnapshotService`，与审批落库 / boundary 闸门 /
 * `currentPolicyFingerprintSnapshot()` 同源），不是 env-only ConfigService。
 *
 * 验证级别：单测 / 内存替身（假 sessions、假 approvals、假 config、假 snapshot）。
 */

const SESSION = "11111111-1111-4111-8111-111111111111";
const KEY = "apr-11111111-1111-4111-8111-111111111111-dddddddddddddddd";
const admin = { id: 1, username: "alice", role: UserRole.ADMIN } as never;

const ENV_POLICY = {
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
};
const ENV_CONFIG: Record<string, unknown> = {
  "agent.policy.writeRequiresApproval": false,
  "agent.policy.dangerousRequiresApproval": true,
  "agent.policy.allowDangerous": false,
  "agent.policy.executableSourceGate": true,
};
const ENV_SNAPSHOT = { policy: ENV_POLICY, executableSourceGate: true };

const DB_POLICY = { ...ENV_POLICY, writeRequiresApproval: true };
const DB_SNAPSHOT = { policy: DB_POLICY, executableSourceGate: true };

const FP_ENV = computeApprovalPolicyFingerprint({
  ...ENV_POLICY,
  executableSourceGate: ENV_SNAPSHOT.executableSourceGate,
});
const FP_DB = computeApprovalPolicyFingerprint({
  ...DB_POLICY,
  executableSourceGate: DB_SNAPSHOT.executableSourceGate,
});

type SnapshotFixture = {
  policy: typeof ENV_POLICY;
  executableSourceGate: boolean;
};

function harness(
  options: {
    snapshot?: SnapshotFixture | null | "missing";
    config?: Record<string, unknown>;
  } = {},
) {
  const approval = {
    approvalKey: KEY,
    sessionId: SESSION,
    toolName: "update_task",
    status: "pending",
  } as Partial<AgentApproval>;
  const sessions = { requireById: jest.fn(async () => ({ id: SESSION })) };
  const approvals = {
    findByKey: jest.fn(async () => approval),
    decideByPhrase: jest.fn(async () => ({ status: "granted" })),
  };
  const config = {
    get: jest.fn((key: string) => options.config?.[key]),
  };
  const snapshotValue =
    options.snapshot === undefined ? ENV_SNAPSHOT : options.snapshot;
  const policySnapshot =
    snapshotValue === "missing"
      ? undefined
      : { getSnapshot: jest.fn(() => snapshotValue) };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as unknown as AgentApprovalsService,
    { add: jest.fn() } as never,
    config as never,
    ...Array(15).fill(null),
    policySnapshot as never,
  );
  return { ctl, approvals, config, policySnapshot };
}

describe("phrase 审批指纹来源 · DB 策略快照（不是 env ConfigService）", () => {
  it("DB 收紧（writeRequiresApproval=true）而 env 默认 false ⇒ 传 DB 指纹，不是 env 指纹", async () => {
    const h = harness({ snapshot: DB_SNAPSHOT, config: ENV_CONFIG });
    await h.ctl.decideApprovalByPhrase(
      SESSION,
      KEY,
      { phrase: "allow" },
      admin,
    );

    expect(FP_DB).not.toBe(FP_ENV);
    expect(h.approvals.decideByPhrase).toHaveBeenCalledWith(
      KEY,
      "allow",
      "alice",
      FP_DB,
    );
    expect(h.approvals.decideByPhrase).not.toHaveBeenCalledWith(
      KEY,
      "allow",
      "alice",
      FP_ENV,
    );
  });

  it("反向：env 收紧而 DB 默认 ⇒ 仍传 DB 指纹", async () => {
    const h = harness({
      snapshot: ENV_SNAPSHOT,
      config: { ...ENV_CONFIG, "agent.policy.writeRequiresApproval": true },
    });
    await h.ctl.decideApprovalByPhrase(
      SESSION,
      KEY,
      { phrase: "allow" },
      admin,
    );

    expect(h.approvals.decideByPhrase).toHaveBeenCalledWith(
      KEY,
      "allow",
      "alice",
      FP_ENV,
    );
  });

  it("executableSourceGate 也取自同一份快照（不进指纹则红）", async () => {
    const snapshot = { policy: DB_POLICY, executableSourceGate: false };
    const h = harness({ snapshot, config: ENV_CONFIG });
    await h.ctl.decideApprovalByPhrase(
      SESSION,
      KEY,
      { phrase: "allow" },
      admin,
    );

    expect(h.approvals.decideByPhrase).toHaveBeenCalledWith(
      KEY,
      "allow",
      "alice",
      computeApprovalPolicyFingerprint({
        ...snapshot.policy,
        executableSourceGate: snapshot.executableSourceGate,
      }),
    );
  });

  it("请求体自报 policyFingerprint 仍被忽略（即使自报旧 env 指纹）", async () => {
    const h = harness({ snapshot: DB_SNAPSHOT, config: ENV_CONFIG });
    const body = {
      phrase: "allow",
      decidedBy: "attacker",
      policyFingerprint: FP_ENV,
    } as unknown as ApprovalPhraseDto;

    await h.ctl.decideApprovalByPhrase(SESSION, KEY, body, admin);

    expect(h.approvals.decideByPhrase).toHaveBeenCalledWith(
      KEY,
      "allow",
      "alice",
      FP_DB,
    );
  });
});

describe("phrase 审批 · 策略快照缺席 ⇒ 503 DEPENDENCY_UNAVAILABLE", () => {
  it("未注入 policySnapshot（undefined）⇒ 503，且不调 decideByPhrase", async () => {
    const h = harness({ snapshot: "missing", config: ENV_CONFIG });
    const err = await h.ctl
      .decideApprovalByPhrase(SESSION, KEY, { phrase: "allow" }, admin)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe(ErrorCode.DEPENDENCY_UNAVAILABLE);
    expect((err as AppError).getStatus()).toBe(503);
    expect(h.approvals.decideByPhrase).not.toHaveBeenCalled();
  });

  it("policySnapshot.getSnapshot() 返回 null ⇒ 503，且不调 decideByPhrase", async () => {
    const h = harness({ snapshot: null, config: ENV_CONFIG });
    const err = await h.ctl
      .decideApprovalByPhrase(SESSION, KEY, { phrase: "allow" }, admin)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe(ErrorCode.DEPENDENCY_UNAVAILABLE);
    expect((err as AppError).getStatus()).toBe(503);
    expect(h.approvals.decideByPhrase).not.toHaveBeenCalled();
  });
});
