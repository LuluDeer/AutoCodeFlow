import { BadRequestException, ValidationPipe } from "@nestjs/common";

import { AgentController } from "../agent.controller";
import { AgentApprovalGrantDto } from "../dto/agent-approval-grant.dto";
import {
  AgentApprovalsService,
  computeApprovalPolicyFingerprint,
} from "../runtime/agent-approvals.service";

/**
 * R295 · 审批「仅本次 / 本会话」选择权（后端，默认行为不变）。
 *
 * 覆盖六个断言点，分两级装配：
 *   · **服务级**（真实 `AgentApprovalsService` + 内存假仓储）：直接查仓储表里
 *     是否真有 `aprs-` 派生行，不靠「接口返回 200」推断派生与否。
 *   · **控制器装配层**（直调 controller 方法，不经 HTTP 框架 / 守卫 / 全局管道）：
 *     验证 grant 端点把 `scope` 透传到 service；派生与否同样查内存仓储真实行。
 *   · **DTO 400**：用与 `main.ts` 同参的真实 `ValidationPipe`（whitelist +
 *     forbidNonWhitelisted + transform）校验请求体，机械证明 `decidedBy` 等
 *     自报字段被拒绝。
 *
 * 白名单门槛：派生只对 `rollback_task_version` / `stop_deployment` /
 * `upgrade_deployment` 生效；非白名单工具（`notify.send`）即使默认 scope 也
 * 不派生——这条断言把白名单门槛一并钉住。
 */

const SESSION_ID = "s-1";
const KEY = "apr-s-1-0123456789abcdef";

/** 与 boundary 默认策略一致（config.get 恒 undefined ⇒ 全默认）。 */
const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

function pendingRow(toolName: string): Record<string, unknown> {
  return {
    id: "row-1",
    approvalKey: KEY,
    sessionId: SESSION_ID,
    toolName,
    reason: "r",
    argsDigest: "a".repeat(64),
    preview: null,
    status: "pending",
    scope: "once",
    policyFingerprint: FP,
    decidedBy: null,
    decidedAt: null,
    expiresAt: null,
  };
}

/** 忠实模拟 TypeORM 的最小内存表（谓词逐键求值，与真库语义一致）。 */
function makeRepo(initial: Array<Record<string, unknown>>) {
  const table = initial.map((r) => ({ ...r }));
  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ) => Object.entries(where).every(([k, v]) => row[k] === v);

  const repo = {
    __table: table,
    create: jest.fn((x: unknown) => x),
    save: jest.fn(async (x: Record<string, unknown>) => {
      table.push({ ...x });
      return x;
    }),
    insert: jest.fn(async (x: Record<string, unknown>) => {
      if (table.some((r) => r.approvalKey === x.approvalKey)) {
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }
      table.push({ ...x });
      return x;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const hit = table.find((r) => matches(r, opts.where));
      return hit ? { ...hit } : null;
    }),
    find: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return table.filter((r) => matches(r, opts.where)).map((r) => ({ ...r }));
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const hits = table.filter((r) => matches(r, criteria));
        for (const r of hits) Object.assign(r, patch);
        return { affected: hits.length };
      },
    ),
  };
  return repo;
}

const aprsRows = (repo: ReturnType<typeof makeRepo>) =>
  repo.__table.filter((r) => String(r.approvalKey).startsWith("aprs-"));

/** 控制器装配：真实 service 挂内存仓储；sessions / queue 为替身。 */
function makeControllerHarness(toolName: string) {
  const repo = makeRepo([pendingRow(toolName)]);
  const svc = new AgentApprovalsService(repo as never);
  const sessionRow = {
    id: SESSION_ID,
    status: "waiting_input",
    totalSteps: 7,
    createdBy: "someone-else",
  };
  const sessions = {
    requireById: jest.fn(async () => sessionRow),
    findById: jest.fn(async () => sessionRow),
    settleToolCallByApprovalId: jest.fn(async () => 1),
    listSteps: jest.fn(async () => [{ id: "st-1" }]),
    listToolCalls: jest.fn(async () => [{ id: "tc-1", toolName: "get_task" }]),
    findChildren: jest.fn(async () => []),
    reopenForResume: jest.fn(async () => true),
    create: jest.fn(),
    list: jest.fn(),
    budget: jest.fn(),
  };
  const queue = { add: jest.fn(async () => undefined) };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    svc as never,
    queue as never,
    { get: () => false } as never,
  );
  return { ctl, repo, svc, sessions, queue };
}

const admin = { id: 1, username: "alice", role: "admin" } as never;

describe("R295 · service 级：派生开关（真实 service + 内存仓储真实行）", () => {
  it("① granted + deriveSessionGrant:false → 源单 granted，无 aprs- 派生行", async () => {
    const repo = makeRepo([pendingRow("stop_deployment")]);
    const svc = new AgentApprovalsService(repo as never);

    const out = await svc.decide(KEY, "granted", "alice", undefined, {
      deriveSessionGrant: false,
    });

    expect(out?.status).toBe("granted");
    expect(aprsRows(repo)).toHaveLength(0);
  });

  it("② 默认（不传第 5 参）+ 白名单工具 stop_deployment → 有 aprs- 派生行", async () => {
    const repo = makeRepo([pendingRow("stop_deployment")]);
    const svc = new AgentApprovalsService(repo as never);

    const out = await svc.decide(KEY, "granted", "alice");

    expect(out?.status).toBe("granted");
    expect(aprsRows(repo)).toHaveLength(1);
    expect(String(aprsRows(repo)[0].approvalKey)).toMatch(
      /^aprs-s-1-[0-9a-f]{16}$/,
    );
  });

  it("③ 默认 + 非白名单工具 notify.send → 无 aprs- 派生行（白名单门槛钉住）", async () => {
    const repo = makeRepo([pendingRow("notify.send")]);
    const svc = new AgentApprovalsService(repo as never);

    const out = await svc.decide(KEY, "granted", "alice");

    expect(out?.status).toBe("granted");
    expect(aprsRows(repo)).toHaveLength(0);
  });

  it("⑥ deny + deriveSessionGrant:false → denied，无 aprs- 派生行（deny 永不派生）", async () => {
    const repo = makeRepo([pendingRow("stop_deployment")]);
    const svc = new AgentApprovalsService(repo as never);

    const out = await svc.decide(KEY, "denied", "alice", undefined, {
      deriveSessionGrant: false,
    });

    expect(out?.status).toBe("denied");
    expect(aprsRows(repo)).toHaveLength(0);
  });
});

describe("R295 · 控制器装配层：grant 端点透传 scope（直调方法，查内存仓储真实行）", () => {
  it('④-a HTTP 路径 scope="once" → 200 语义（ok:true）且无派生行', async () => {
    const { ctl, repo } = makeControllerHarness("stop_deployment");

    const out = await ctl.grantApproval(SESSION_ID, KEY, admin, {
      scope: "once",
    });

    expect(out.ok).toBe(true);
    expect(out.approval.status).toBe("granted");
    expect(aprsRows(repo)).toHaveLength(0);
  });

  it("④-b HTTP 路径无 body → 200 语义（ok:true），白名单工具时派生行存在", async () => {
    const { ctl, repo } = makeControllerHarness("stop_deployment");

    const out = await ctl.grantApproval(SESSION_ID, KEY, admin, undefined);

    expect(out.ok).toBe(true);
    expect(out.approval.status).toBe("granted");
    expect(aprsRows(repo)).toHaveLength(1);
  });

  it("⑥-b HTTP 路径 deny → denied，无 aprs- 派生行（deny 永不派生）", async () => {
    const { ctl, repo } = makeControllerHarness("stop_deployment");

    const out = await ctl.denyApproval(SESSION_ID, KEY, admin);

    expect(out.ok).toBe(true);
    expect(out.approval.status).toBe("denied");
    expect(aprsRows(repo)).toHaveLength(0);
  });
});

describe("R295 · DTO 校验：自报字段被 forbidNonWhitelisted 机械拒绝（真实 ValidationPipe）", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  function validate(value: object): Promise<AgentApprovalGrantDto> {
    return pipe.transform(value, {
      type: "body",
      metatype: AgentApprovalGrantDto,
    }) as Promise<AgentApprovalGrantDto>;
  }

  it('⑤ 请求体带 {"decidedBy":"x"} → 400（参数自报禁止）', async () => {
    await expect(validate({ decidedBy: "x" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("⑤-b 请求体带 policyFingerprint → 同样 400（指纹不得自报）", async () => {
    await expect(
      validate({ policyFingerprint: "c".repeat(64) }),
    ).rejects.toThrow(BadRequestException);
  });

  it('合法 body：{scope:"once"} 与空 body 均通过（缺省等价 session）', async () => {
    const once = await validate({ scope: "once" });
    expect(once.scope).toBe("once");

    const empty = await validate({});
    expect(empty.scope).toBeUndefined();
  });

  it("非法 scope 值 → 400（@IsIn 白名单）", async () => {
    await expect(validate({ scope: "forever" })).rejects.toThrow(
      BadRequestException,
    );
  });
});
