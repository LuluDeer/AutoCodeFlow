/**
 * R295-B：审批列表透出「是否可派生会话授权」只读字段（后端读面）。
 *
 * 两片断言（内存替身 / fake service，不依赖真 PG）：
 *  ① 服务层 public 只读方法 `isSessionGrantEligible` **委托**既有
 *    `isSessionScopeEligible`——白名单三工具 true，排除清单 / 未知 / 空串 false；
 *  ② controller `listApprovals` 投影：每条审批行带 `sessionGrantEligible`，
 *    值与工具匹配，且原有字段一个不少（approvalKey/status/toolName/sessionId/…）。
 *
 * 边界：不改 grant/deny 语义；`listForSession` 仍只列 scope=once 的源单，
 * 派生的 `aprs-` 行不在列表里。
 *
 * 断言层级：单测 / 内存替身——只证明「读面投影与判定透传」这一分支成立，
 * 不证明真实进程内持久化与浏览器路径。
 */
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";
import type { AgentApproval } from "../entities/agent-approval.entity";
import {
  AgentApprovalsService,
  isSessionScopeEligible,
} from "../runtime/agent-approvals.service";

/** 白名单：批准后会派生「本会话同参免审」的工具。 */
const ELIGIBLE_TOOLS = [
  "rollback_task_version",
  "stop_deployment",
  "upgrade_deployment",
] as const;

/** 非白名单：排除清单 + 别的工具 + 空串 + 未知工具。 */
const INELIGIBLE_TOOLS = [
  "notify.send",
  "sop_publish",
  "update_task",
  "",
  "__unknown_tool__",
] as const;

describe("R295-B · AgentApprovalsService.isSessionGrantEligible（白名单只读投影）", () => {
  // 仓储替身：本判定路径不读库，构造器仅持有引用。
  const svc = new AgentApprovalsService({} as never);

  it.each(ELIGIBLE_TOOLS)(
    "白名单工具 %s → true，且与既有派生判定同源",
    (tool) => {
      expect(svc.isSessionGrantEligible(tool)).toBe(true);
      // 委托而非复制第二份白名单：public 方法与内部派生用的是同一个判定。
      expect(svc.isSessionGrantEligible(tool)).toBe(
        isSessionScopeEligible(tool),
      );
    },
  );

  it.each(INELIGIBLE_TOOLS)(
    "非白名单工具 %s → false，且与既有判定同源",
    (tool) => {
      expect(svc.isSessionGrantEligible(tool)).toBe(false);
      expect(svc.isSessionGrantEligible(tool)).toBe(
        isSessionScopeEligible(tool),
      );
    },
  );
});

describe("R295-B · GET sessions/:id/approvals 投影 sessionGrantEligible", () => {
  function harness(rows: Array<Partial<AgentApproval>>) {
    const approvals = {
      listForSession: jest.fn(async () => rows),
      // fake service：判定直接委托导出的既有函数，controller 只负责投影。
      isSessionGrantEligible: jest.fn((tool: string) =>
        isSessionScopeEligible(tool),
      ),
    };
    const sessions = {
      requireById: jest.fn(async () => ({
        id: "s-1",
        status: "waiting_input",
      })),
    };
    const queue = { add: jest.fn(async () => undefined) };
    const ctl = new AgentController(
      sessions as never,
      { resolveBudget: jest.fn() } as never,
      approvals as unknown as AgentApprovalsService,
      queue as never,
      { get: () => false } as never,
    );
    return { ctl, approvals };
  }

  const eligibleRow: Partial<AgentApproval> = {
    id: "a-1",
    approvalKey: "apr-s-1-eligible",
    sessionId: "s-1",
    toolName: "rollback_task_version",
    reason: "回滚任务版本",
    status: "pending",
    scope: "once",
    argsDigest: "f".repeat(64),
    preview: '{"truncated":false,"args":"{}"}',
    policyFingerprint: "c".repeat(64),
  };

  const excludedRow: Partial<AgentApproval> = {
    id: "a-2",
    approvalKey: "apr-s-1-excluded",
    sessionId: "s-1",
    toolName: "update_task",
    reason: "更新任务",
    status: "pending",
    scope: "once",
    argsDigest: "b".repeat(64),
    preview: '{"truncated":false,"args":"{}"}',
    policyFingerprint: "c".repeat(64),
  };

  /**
   * C9：读面改成**白名单投影**（方法级放行 USER 后，整行不再随 `...row` 出域）。
   * 这里逐字段钉住「保留了哪些」：admin-web 审批表读 approvalKey/status/toolName/
   * reason/preview/argsDigest/decidedBy/decidedAt/consumedAt/createdAt/
   * sessionGrantEligible，缺一个页面就退化；多一个就是管理面外溢。
   */
  const ROW_FIELDS = [
    "id",
    "approvalKey",
    "status",
    "scope",
    "toolName",
    "sessionId",
    "reason",
    "argsDigest",
    "preview",
    "decidedBy",
    "decidedAt",
    "consumedAt",
    "createdAt",
    // C8：时效（服务端算好的绝对值）+ 系统收口时刻（仅 expired 行非空）。
    "expiresAt",
    "expiredAt",
  ] as const;

  /** 管理面字段：白名单投影后**不允许**出现在响应里。 */
  const MANAGEMENT_FIELDS = [
    "policyFingerprint",
    "revokedAt",
    "revokedBy",
    "requiredApprovers",
    "cosignStatus",
  ] as const;

  const ADMIN = {
    id: 1,
    username: "admin",
    email: "admin@example.test",
    role: UserRole.ADMIN,
    isActive: true,
  } as AuthUser;

  it("两条行各带匹配的 sessionGrantEligible，白名单字段齐全、管理面字段不出域", async () => {
    const { ctl, approvals } = harness([eligibleRow, excludedRow]);
    const out = await ctl.listApprovals("s-1", ADMIN);

    expect(approvals.listForSession).toHaveBeenCalledWith("s-1");
    expect(out).toHaveLength(2);

    const [first, second] = out;
    expect(first.sessionGrantEligible).toBe(true);
    expect(second.sessionGrantEligible).toBe(false);

    // 白名单字段逐值保留（理由/预览/摘要/工具名都还在）。
    expect(first).toMatchObject({
      approvalKey: eligibleRow.approvalKey,
      toolName: eligibleRow.toolName,
      reason: eligibleRow.reason,
      status: eligibleRow.status,
      scope: eligibleRow.scope,
      argsDigest: eligibleRow.argsDigest,
      preview: eligibleRow.preview,
    });
    expect(second).toMatchObject({
      approvalKey: excludedRow.approvalKey,
      toolName: excludedRow.toolName,
      scope: excludedRow.scope,
    });
    for (const field of ROW_FIELDS) {
      expect(first).toHaveProperty(field);
      expect(second).toHaveProperty(field);
    }
    // 管理面字段显式剔除（策略指纹曾是 `...row` 顺带出域的字段）。
    for (const field of MANAGEMENT_FIELDS) {
      expect(first).not.toHaveProperty(field);
      expect(second).not.toHaveProperty(field);
    }
    expect(first).not.toHaveProperty("policyFingerprint");

    // 新字段是只读投影，不回写源行对象。
    expect(eligibleRow).not.toHaveProperty("sessionGrantEligible");
    expect(excludedRow).not.toHaveProperty("sessionGrantEligible");
  });

  it("判定随工具名走：update_task 落在 false 位，toolName 原样回传", async () => {
    const { ctl } = harness([excludedRow]);
    const [out] = await ctl.listApprovals("s-1", ADMIN);
    expect(out.toolName).toBe("update_task");
    expect(out.sessionGrantEligible).toBe(false);
  });
});
