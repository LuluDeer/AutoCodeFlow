/**
 * R291-C · 收件箱 stalled 判定的策略指纹必须与执行体同源。
 *
 * 反证口径：把 `AgentInboxService.currentPolicyFingerprint()` 的 reader 分支
 * 字节还原成原 env-only 实现，用例 ① 立刻红（stalled 行按 ENV_FP 比对 ⇒
 * policy_changed）；恢复 reader 分支则绿。②③④ 钉住异常语义与 env 回退。
 */
import { Logger } from "@nestjs/common";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { AgentBoundaryService } from "../boundary/agent-boundary.service";
import type { AgentApproval } from "../entities/agent-approval.entity";
import { computeApprovalPolicyFingerprint } from "../runtime/agent-approvals.service";
import { AgentInboxService } from "../runtime/agent-inbox.service";

type PolicyReader = Pick<
  AgentBoundaryService,
  "resolveApprovalPolicy" | "resolveExecutableSourceGate"
>;
type PolicyValues = Parameters<typeof computeApprovalPolicyFingerprint>[0];

const SESSION = "11111111-1111-4111-8111-111111111111";
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.test",
  role: UserRole.ADMIN,
  isActive: true,
};

// env 与 reader 刻意全反：两者指纹必须不同，① 才有反证力。
const ENV_POLICY: PolicyValues = {
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
};
const READER_POLICY: PolicyValues = {
  writeRequiresApproval: true,
  dangerousRequiresApproval: false,
  allowDangerous: true,
  executableSourceGate: false,
};
const ENV_FP = computeApprovalPolicyFingerprint(ENV_POLICY);
const READER_FP = computeApprovalPolicyFingerprint(READER_POLICY);

const CONFIG_KEYS: Record<keyof PolicyValues, string> = {
  writeRequiresApproval: "agent.policy.writeRequiresApproval",
  dangerousRequiresApproval: "agent.policy.dangerousRequiresApproval",
  allowDangerous: "agent.policy.allowDangerous",
  executableSourceGate: "agent.policy.executableSourceGate",
};

function readerFor(policy: PolicyValues): PolicyReader {
  return {
    resolveApprovalPolicy: jest.fn(() => ({
      writeRequiresApproval: policy.writeRequiresApproval,
      dangerousRequiresApproval: policy.dangerousRequiresApproval,
      allowDangerous: policy.allowDangerous,
    })),
    resolveExecutableSourceGate: jest.fn(() => policy.executableSourceGate),
  };
}

function harness(opts: {
  reader?: PolicyReader | null;
  stalledFingerprint: string;
  configPolicy?: PolicyValues;
}) {
  const row = {
    id: "row-stalled-1",
    approvalKey: "apr-stalled-1",
    sessionId: SESSION,
    toolName: "write_file",
    reason: "write requires approval",
    argsDigest: null,
    preview: null,
    status: "granted",
    scope: "once",
    policyFingerprint: opts.stalledFingerprint,
    expiresAt: null,
    decidedBy: "admin",
    decidedAt: new Date("2026-12-01T00:00:00.000Z"),
    consumedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
  } as AgentApproval;

  const isStalled = (where?: { status?: string; scope?: string }) =>
    where?.status === "granted" && where?.scope === "once";

  const approvals = {
    find: jest.fn(
      async (args: { where?: { status?: string; scope?: string } }) =>
        isStalled(args?.where) ? [row] : [],
    ),
    count: jest.fn(
      async (args: { where?: { status?: string; scope?: string } }) =>
        isStalled(args?.where) ? 1 : 0,
    ),
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn(async () => ({ n: "1" })),
    })),
  };
  const sessionRepo = {
    find: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  };
  const sessionService = {
    list: jest.fn(async () => ({ items: [], total: 0 })),
  };
  const backlog = {
    findBacklogged: jest.fn(async () => ({
      sessionIds: [],
      count: 0,
      probed: 0,
      truncated: false,
    })),
  };
  const queueStall = {
    inspect: jest.fn(async () => ({
      stalled: false,
      reason: null,
      pendingJobs: 0,
      degraded: false,
      degradedCounts: false,
      workersKnown: true,
      snapshot: {},
    })),
  };
  const deployments = {
    findAll: jest.fn(async () => ({ data: [], total: 0 })),
  };

  const configPolicy = opts.configPolicy ?? ENV_POLICY;
  const config = {
    get: jest.fn((key: string) => {
      const field = (
        Object.keys(CONFIG_KEYS) as Array<keyof PolicyValues>
      ).find((k) => CONFIG_KEYS[k] === key);
      return field ? configPolicy[field] : undefined;
    }),
  };

  const svc = new AgentInboxService(
    approvals as never,
    sessionRepo as never,
    sessionService as never,
    backlog as never,
    queueStall as never,
    deployments as never,
    config as never,
  );
  if (opts.reader) svc.attachPolicyReader(opts.reader);
  return { svc };
}

async function consumeFailureOf(svc: AgentInboxService) {
  const res = await svc.pending({ viewer: ADMIN });
  expect(res.stalled).toHaveLength(1);
  return res.stalled[0].consumeFailure;
}

describe("R291-C · 收件箱策略指纹 reader", () => {
  afterEach(() => jest.restoreAllMocks());

  it("① reader 与 env 不同：stalled 行按 reader 指纹判定（旧实现会红）", async () => {
    expect(ENV_FP).not.toBe(READER_FP); // 反证前提：两把指纹确实不同
    const { svc } = harness({
      reader: readerFor(READER_POLICY),
      stalledFingerprint: READER_FP,
    });

    // 命中 ⇒ not_granted；env-only 实现会拿 ENV_FP 比对 ⇒ policy_changed。
    expect(await consumeFailureOf(svc)).toBe("not_granted");
  });

  it("② reader 抛错 ⇒ 指纹 null ⇒ policy_changed，并留 warn", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const broken: PolicyReader = {
      resolveApprovalPolicy: jest.fn(() => {
        throw new Error("snapshot down");
      }),
      resolveExecutableSourceGate: jest.fn(() => true),
    };
    const { svc } = harness({
      reader: broken,
      stalledFingerprint: READER_FP,
    });

    expect(await consumeFailureOf(svc)).toBe("policy_changed");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("reader unreadable"),
    );
  });

  it("③ 无 reader：既有 env 路径不变（env 指纹命中）", async () => {
    const { svc } = harness({ stalledFingerprint: ENV_FP });

    expect(await consumeFailureOf(svc)).toBe("not_granted");
  });

  it("④ 无 reader：行指纹与 env 不同仍判 policy_changed（旧语义保留）", async () => {
    const { svc } = harness({ stalledFingerprint: READER_FP });

    expect(await consumeFailureOf(svc)).toBe("policy_changed");
  });
});
