/**
 * C9 · 会话审批历史：所有者只读 + 白名单投影（单测级 / 内存替身）。
 *
 * 缺口：`@Get("sessions/:id/approvals")` 挂在类级 `@Roles(ADMIN)` 下，方法没有
 * 覆盖，且只 `requireById` 不校验归属 ⇒ 普通 USER（桌面 acf-console 登录态）
 * 看不到自己会话的**已决**审批：一张单被批准/拒绝后从待办消失，员工侧就再没有
 * 「谁批的、批成什么、once 还是 session、何时批的」的任何事实。
 *
 * 本 spec 钉住四件事：
 *  ① 方法级 `@Roles(ADMIN, USER)` 覆盖类级（元数据级断言，防有人删掉注释里的
 *    放行面又悄悄退回 ADMIN-only）；
 *  ② USER 本人 200、他人 404 **同形**（与不存在逐字一致，不泄露会话存在性），
 *    且越权时**零仓储读**（不因为报错路径去查审批行）；
 *  ③ ADMIN 行为不变（他人会话照常可达）；
 *  ④ 响应是**白名单投影**：键集逐字固定，`policyFingerprint` / `revokedAt` /
 *    `revokedBy` / `requiredApprovers` / `cosignStatus` 一律不出域；
 *    admin-web 审批表依赖的 `preview` / `argsDigest` 保留（同一份脱敏+截断实现
 *    已通过 `GET /agent/approvals/pending` 对会话所有者可见，不新增泄密面）；
 *  ⑤ C8：`expiresAt` **改为一并下发**，但只给服务端算好的**绝对值**
 *    （= `createdAt` + `AGENT_APPROVAL_TTL_MS`），期限口径本身仍不出域；
 *    `status='expired'` 时再给 `expiredAt`（= `decidedAt`）。
 *    上一轮把 `expiresAt` 列进「管理面」的理由是「客户端拿到只会误读成还能用多久」
 *    ——那条理由针对的是「让客户端自己按天加」，而不是「给到期那一刻」。
 *
 * 断言层级：**单测 / 内存替身**——只证明权限判定与投影这一分支成立，不证明真实
 * PG 持久化与桌面/浏览器路径（那需要第 3 / 4 级验证）。
 */
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AppError } from "../../../common/errors/app-error";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";
import type { AgentApproval } from "../entities/agent-approval.entity";
import {
  AGENT_APPROVAL_TTL_MS,
  AgentApprovalsService,
} from "../runtime/agent-approvals.service";

const SID = "11111111-1111-4111-8111-111111111111";
const OTHER_SID = "22222222-2222-4222-8222-222222222222";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;
const OTHER = { ...OWNER, id: 22, username: "u2" } as AuthUser;
const ADMIN = {
  ...OWNER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
} as AuthUser;

/** 一行「什么都有」的审批单：用来证明投影确实在剔除字段，而不是恰好没带。 */
function decidedRow(overrides: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "a-1",
    approvalKey: "apr-s-1-granted",
    sessionId: SID,
    toolName: "update_task",
    reason: "write 类操作需要人工点头",
    argsDigest: "b".repeat(64),
    preview: '{"truncated":false,"args":"{\\"taskId\\":42}"}',
    status: "granted",
    scope: "once",
    policyFingerprint: "c".repeat(64),
    expiresAt: null,
    decidedBy: "u1",
    decidedAt: new Date("2026-01-02T03:04:05.000Z"),
    consumedAt: new Date("2026-01-02T03:05:00.000Z"),
    revokedAt: null,
    revokedBy: null,
    requiredApprovers: 2,
    cosignStatus: "complete",
    createdAt: new Date("2026-01-02T03:00:00.000Z"),
    ...overrides,
  } as AgentApproval;
}

/** 白名单键集（顺序无关；排序后逐字比较）。新增/删除字段必须先改这里。 */
const PROJECTED_KEYS = [
  "approvalKey",
  "argsDigest",
  "consumedAt",
  "createdAt",
  "decidedAt",
  "decidedBy",
  "expiredAt",
  "expiresAt",
  "id",
  "preview",
  "reason",
  "scope",
  "sessionGrantEligible",
  "sessionId",
  "status",
  "toolName",
].sort();

/** 管理面字段：投影后一个都不能出现。 */
const MANAGEMENT_KEYS = [
  "policyFingerprint",
  "revokedAt",
  "revokedBy",
  "requiredApprovers",
  "cosignStatus",
];

interface HarnessOptions {
  createdBy?: string | null;
  rows?: AgentApproval[];
  /** true = 会话不存在（requireById 抛与越权同形的 404）。 */
  missing?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const {
    createdBy = "user:11",
    rows = [decidedRow()],
    missing = false,
  } = options;
  const approvals = {
    listForSession: jest.fn(async () => rows),
    isSessionGrantEligible: jest.fn(() => false),
  };
  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (missing)
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      return { id, status: "succeeded", createdBy };
    }),
  };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as unknown as AgentApprovalsService,
    { add: jest.fn() } as never,
    { get: () => false } as never,
  );
  return { ctl, approvals, sessions };
}

describe("C9 · listApprovals 方法级放行（元数据）", () => {
  const proto = AgentController.prototype as unknown as Record<string, unknown>;
  const rolesOf = (method: string): unknown =>
    Reflect.getMetadata(ROLES_KEY, proto[method] as object);

  it("方法级 @Roles(ADMIN, USER) 覆盖类级 ADMIN-only", () => {
    // 静态探查口径：类级仍是 ADMIN（其余管理面不放行），本方法显式放行 USER。
    expect(Reflect.getMetadata(ROLES_KEY, AgentController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(rolesOf("listApprovals")).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("仍与 grant/deny/phrase 的放行面一致（同一切片不许只放一半）", () => {
    for (const method of [
      "grantApproval",
      "denyApproval",
      "decideApprovalByPhrase",
    ]) {
      expect(rolesOf(method)).toEqual([UserRole.ADMIN, UserRole.USER]);
    }
  });
});

describe("C9 · listApprovals 归属判定", () => {
  it("USER 本人会话 200：返回该会话的已决审批行", async () => {
    const { ctl, approvals } = harness({ createdBy: "user:11" });
    const out = await ctl.listApprovals(SID, OWNER);
    expect(approvals.listForSession).toHaveBeenCalledWith(SID);
    expect(out).toHaveLength(1);
    expect(out[0].approvalKey).toBe("apr-s-1-granted");
  });

  it("USER 本人会话（createdBy 走 user:<数字 id> 历史形态）同样 200", async () => {
    const { ctl } = harness({ createdBy: "11" });
    const out = await ctl.listApprovals(SID, OWNER);
    expect(out).toHaveLength(1);
  });

  it("USER 他人会话 404，且与不存在同形（同码/同文案/同状态码）", async () => {
    const denied = harness({ createdBy: "user:11" });
    const missing = harness({ missing: true });

    const deniedErr = await denied.ctl
      .listApprovals(SID, OTHER)
      .catch((e: unknown) => e);
    const missingErr = await missing.ctl
      .listApprovals(SID, OTHER)
      .catch((e: unknown) => e);

    // AppError 会把原型挂到 Nest 内置异常类上（保住既有按类断言），因此这里
    // 不断言 instanceof AppError，只断言可观测事实：同业务码 + 同文案 + 同状态码。
    const a = deniedErr as AppError;
    const b = missingErr as AppError;
    expect(a.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(b.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    // 同形 = 人看不出「这个会话不存在」与「它存在但不是你的」的区别。
    expect(a.message).toBe(b.message);
    expect(a.getStatus()).toBe(b.getStatus());
    expect(a.message).not.toContain(OTHER.username);
  });

  it("越权时零审批读：不因为报错路径去查审批行（不会拿到别人的数据）", async () => {
    const { ctl, approvals } = harness({ createdBy: "user:11" });
    await expect(ctl.listApprovals(SID, OTHER)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(approvals.listForSession).not.toHaveBeenCalled();
    expect(approvals.isSessionGrantEligible).not.toHaveBeenCalled();
  });

  it("createdBy 为空的存量行：USER 不可达（无法归属即不放行）", async () => {
    const { ctl } = harness({ createdBy: null });
    await expect(ctl.listApprovals(OTHER_SID, OWNER)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("ADMIN 他人会话照常 200（行为不变）", async () => {
    const { ctl, approvals } = harness({ createdBy: "user:11" });
    const out = await ctl.listApprovals(SID, ADMIN);
    expect(approvals.listForSession).toHaveBeenCalledWith(SID);
    expect(out).toHaveLength(1);
  });
});

describe("C9 · listApprovals 白名单投影", () => {
  it("键集逐字固定：不随实体新增列自动外溢", async () => {
    const { ctl } = harness();
    const [row] = await ctl.listApprovals(SID, OWNER);
    expect(Object.keys(row).sort()).toEqual(PROJECTED_KEYS);
  });

  it.each(MANAGEMENT_KEYS)("管理面字段 %s 不出域", async (key) => {
    const { ctl } = harness();
    const [row] = await ctl.listApprovals(SID, OWNER);
    expect(row).not.toHaveProperty(key);
  });

  it("保留员工侧要看的决定事实：status/scope/decidedBy/decidedAt/createdAt", async () => {
    const { ctl } = harness();
    const [row] = await ctl.listApprovals(SID, OWNER);
    expect(row.status).toBe("granted");
    expect(row.scope).toBe("once");
    expect(row.decidedBy).toBe("u1");
    expect(row.decidedAt).toEqual(new Date("2026-01-02T03:04:05.000Z"));
    expect(row.createdAt).toEqual(new Date("2026-01-02T03:00:00.000Z"));
    expect(row.consumedAt).toEqual(new Date("2026-01-02T03:05:00.000Z"));
  });

  /**
   * C8：`expiresAt` 从「管理面」改成「员工读面」——但只给服务端算好的绝对值。
   *
   * 反证两件事：① 它就是 `createdAt + AGENT_APPROVAL_TTL_MS` 那一刻（不是客户端
   * 自己加出来的）；② 口径本身（`ttlMs` / `ttlDays`）**没有**跟着下发，客户端
   * 无从「自己按天加」。
   */
  it("C8：expiresAt = createdAt + TTL（服务端绝对值），口径本身不下发", async () => {
    const { ctl } = harness();
    const [row] = await ctl.listApprovals(SID, OWNER);

    expect(row.expiresAt).toEqual(
      new Date(
        new Date("2026-01-02T03:00:00.000Z").getTime() + AGENT_APPROVAL_TTL_MS,
      ),
    );
    expect(row).not.toHaveProperty("ttlMs");
    expect(row).not.toHaveProperty("ttlDays");
    // granted 且已被执行过 ⇒ 没被系统关掉，expiredAt 必须是 null（不猜）。
    expect(row.expiredAt).toBeNull();
  });

  it("C8：只有 status='expired' 的行给 expiredAt（= decidedAt）", async () => {
    const decidedAt = new Date("2026-01-09T00:00:02.000Z");
    const expired = harness({
      rows: [
        decidedRow({
          status: "expired",
          decidedBy: "system:approval-ttl",
          decidedAt,
          consumedAt: null,
        }),
      ],
    });

    const [row] = await expired.ctl.listApprovals(SID, OWNER);
    expect(row.expiredAt).toEqual(decidedAt);
    expect(row.decidedBy).toBe("system:approval-ttl");
  });

  it("保留 admin-web「入参」列依赖的 preview/argsDigest（兼容性约束）", async () => {
    const { ctl } = harness();
    const [row] = await ctl.listApprovals(SID, OWNER);
    // pages/AgentSessionsPage.tsx 的 ApprovalArgsCell 直接读这两列；pending 面
    // 已经对 USER 透出同一份「脱敏 + 截断」信封 ⇒ 这里不新增泄密面。
    expect(row.preview).toContain("truncated");
    expect(row.argsDigest).toBe("b".repeat(64));
  });

  it("sessionGrantEligible 按工具白名单计算（只读派生字段，不回写源行）", async () => {
    const row = decidedRow({ toolName: "rollback_task_version" });
    const approvals = {
      listForSession: jest.fn(async () => [row]),
      isSessionGrantEligible: jest.fn(
        (tool: string) => tool === "rollback_task_version",
      ),
    };
    const ctl = new AgentController(
      {
        requireById: jest.fn(async (id: string) => ({
          id,
          status: "succeeded",
          createdBy: "user:11",
        })),
      } as never,
      { resolveBudget: jest.fn() } as never,
      approvals as unknown as AgentApprovalsService,
      { add: jest.fn() } as never,
      { get: () => false } as never,
    );
    const [out] = await ctl.listApprovals(SID, OWNER);
    expect(out.sessionGrantEligible).toBe(true);
    expect(row).not.toHaveProperty("sessionGrantEligible");
  });

  it("preview 为 NULL 的旧单：原样 null，不臆造空串/假参数", async () => {
    const { ctl } = harness({
      rows: [decidedRow({ argsDigest: null, preview: null })],
    });
    const [row] = await ctl.listApprovals(SID, OWNER);
    expect(row.argsDigest).toBeNull();
    expect(row.preview).toBeNull();
  });

  it("空会话：返回空数组而不是 404 / null", async () => {
    const { ctl } = harness({ rows: [] });
    await expect(ctl.listApprovals(SID, OWNER)).resolves.toEqual([]);
  });
});
