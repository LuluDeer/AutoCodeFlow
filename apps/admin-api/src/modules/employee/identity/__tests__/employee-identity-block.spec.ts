import type { Repository } from "typeorm";

import type { AgentSession } from "../../../agent/entities/agent-session.entity";
import {
  applyRebuildExtensions,
  createEmptyRuntimeExtensionPorts,
} from "../../../agent/runtime/agent-runtime-extensions.helper";
import type { ProjectMember } from "../../../project/entities/project-member.entity";
import type { Employee } from "../../entities/employee.entity";
import type { EmployeeGrant } from "../../entities/employee-grant.entity";
import {
  buildEmployeeIdentityBlock,
  deriveEmployeeTenantScope,
  evaluateEmployeeIdentityAccess,
  parseSessionOwnerUserId,
  type EmployeeIdentityPromptResult,
} from "../employee-identity-block";
import { EmployeeIdentityBlockService } from "../employee-identity-block.service";

const EMP_ID = "11111111-1111-4111-8111-111111111111";
const PROJ_ID = "22222222-2222-4222-8222-222222222222";

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: EMP_ID,
    projectId: PROJ_ID,
    name: "财务小美",
    title: "财务专员",
    avatar: null,
    managerId: null,
    grade: "L1",
    currentVersionId: null,
    status: "published",
    createdBy: "owner-other",
    publishedBy: null,
    publishedAt: null,
    hiredAt: null,
    regularizedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    versions: [],
    ...overrides,
  } as Employee;
}

function makeService(opts: {
  employee?: Employee | null;
  grant?: Partial<EmployeeGrant> | null;
  projectMember?: Partial<ProjectMember> | null;
}): EmployeeIdentityBlockService {
  const employee = opts.employee ?? null;
  const employeeRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      employee && employee.id === where.id ? employee : null,
    ),
  } as unknown as Repository<Employee>;
  const grantRepo = {
    findOne: jest.fn(async () => opts.grant ?? null),
  } as unknown as Repository<EmployeeGrant>;
  const projectMemberRepo = {
    findOne: jest.fn(async () => opts.projectMember ?? null),
  } as unknown as Repository<ProjectMember>;
  return new EmployeeIdentityBlockService(
    employeeRepo,
    grantRepo,
    projectMemberRepo,
  );
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s-1",
    createdBy: "user:7",
    contextJson: { employeeId: EMP_ID },
    scopeJson: null,
    ...overrides,
  } as unknown as AgentSession;
}

describe("R16 employee identity block (pure)", () => {
  it("改名只改 display_name，不改 typed participant_id", () => {
    const first = buildEmployeeIdentityBlock(
      makeEmployee({ name: "财务小美" }),
    );
    const renamed = buildEmployeeIdentityBlock(
      makeEmployee({ name: "财务大美" }),
    );
    expect(first?.participantId).toBe(`employee:${EMP_ID}`);
    expect(renamed?.participantId).toBe(first?.participantId);
    expect(first?.displayName).toBe("财务小美");
    expect(renamed?.displayName).toBe("财务大美");
    expect(renamed?.promptBlock).toContain(
      `participant_id: employee:${EMP_ID}`,
    );
    expect(renamed?.promptBlock).not.toContain("财务小美");
  });

  it("tenant scope 由 projectId 派生，缺省 global；身份块含平台自述且不含 persona 正文", () => {
    expect(deriveEmployeeTenantScope(PROJ_ID)).toBe(`project:${PROJ_ID}`);
    expect(deriveEmployeeTenantScope(null)).toBe("global");
    expect(deriveEmployeeTenantScope("  ")).toBe("global");
    const block = buildEmployeeIdentityBlock({
      ...makeEmployee(),
      personaPrompt: "SECRET_PERSONA_TEXT",
    } as Employee);
    expect(block?.promptBlock).toContain("Platform self-description");
    expect(block?.promptBlock).toContain(
      "Employee identity (typed, immutable)",
    );
    expect(block?.promptBlock).toContain(`tenant_scope: project:${PROJ_ID}`);
    expect(block?.promptBlock).toContain("- grade: L1");
    expect(block?.promptBlock).not.toContain("SECRET_PERSONA_TEXT");
  });

  it("非法/空员工 id 返回 null（显式失败，不生成假身份）", () => {
    expect(buildEmployeeIdentityBlock({ id: "   " })).toBeNull();
    expect(buildEmployeeIdentityBlock(null)).toBeNull();
  });

  it("parseSessionOwnerUserId 解析 user:<id>/裸数字，system 主体返回 null", () => {
    expect(parseSessionOwnerUserId("user:42")).toBe(42);
    expect(parseSessionOwnerUserId("user:7|alice")).toBe(7);
    expect(parseSessionOwnerUserId("42")).toBe(42);
    expect(parseSessionOwnerUserId("system:employee_trigger")).toBeNull();
    expect(parseSessionOwnerUserId(null)).toBeNull();
  });

  it("owner 访问判据：系统主体/管理员/创建者/有效授权/项目成员放行，其余拒绝", () => {
    expect(
      evaluateEmployeeIdentityAccess({ createdBy: null, ownerUserId: null }),
    ).toBe("ok");
    expect(
      evaluateEmployeeIdentityAccess({
        createdBy: "owner-other",
        ownerUserId: 99,
        isAdmin: true,
      }),
    ).toBe("ok");
    expect(
      evaluateEmployeeIdentityAccess({
        createdBy: "user:7|alice",
        ownerUserId: 7,
      }),
    ).toBe("ok");
    expect(
      evaluateEmployeeIdentityAccess({
        createdBy: "owner-other",
        ownerUserId: 99,
        hasActiveGrant: true,
      }),
    ).toBe("ok");
    expect(
      evaluateEmployeeIdentityAccess({
        createdBy: "owner-other",
        ownerUserId: 99,
        isProjectMember: true,
      }),
    ).toBe("ok");
    expect(
      evaluateEmployeeIdentityAccess({
        createdBy: "owner-other",
        ownerUserId: 99,
      }),
    ).toBe("forbidden");
  });
});

describe("R16 EmployeeIdentityBlockService", () => {
  it("员工不存在返回显式 missing 与空 promptBlock", async () => {
    const svc = makeService({ employee: null });
    const res = await svc.resolveIdentityBlockForPrompt(EMP_ID, {
      sessionCreatedBy: "user:7",
    });
    expect(res.status).toBe("missing");
    expect(res.promptBlock).toBe("");
    expect(res.participantId).toBeNull();
    expect(res.identity).toBeNull();
  });

  it("非法 id 返回显式 invalid_employee_id", async () => {
    const svc = makeService({ employee: makeEmployee() });
    const res = await svc.resolveIdentityBlockForPrompt("   ");
    expect(res.status).toBe("invalid_employee_id");
  });

  it("系统主体会话（employee_run 的 system:employee_trigger）不按 owner 拦截，注入身份块", async () => {
    const svc = makeService({ employee: makeEmployee() });
    const res = await svc.resolveIdentityBlockForPrompt(EMP_ID, {
      sessionCreatedBy: "system:employee_trigger",
    });
    expect(res.status).toBe("ok");
    expect(res.participantId).toBe(`employee:${EMP_ID}`);
    expect(res.promptBlock).toContain("Platform self-description");
    expect(res.promptBlock).toContain(`participant_id: employee:${EMP_ID}`);
  });

  it("跨 owner 查询返回显式 forbidden，不落空串冒充成功", async () => {
    const svc = makeService({ employee: makeEmployee() });
    const res = await svc.resolveIdentityBlockForPrompt(EMP_ID, {
      sessionCreatedBy: "user:99",
    });
    expect(res.status).toBe("forbidden");
    expect(res.promptBlock).toBe("");
    expect(res.participantId).toBeNull();
  });

  it("创建者 / 有效员工授权 / 项目成员分别放行；过期授权不放行", async () => {
    const creatorSvc = makeService({
      employee: makeEmployee({ createdBy: "user:7|alice" }),
    });
    expect(
      (
        await creatorSvc.resolveIdentityBlockForPrompt(EMP_ID, {
          sessionCreatedBy: "user:7",
        })
      ).status,
    ).toBe("ok");

    const grantedSvc = makeService({
      employee: makeEmployee(),
      grant: { expiryAt: new Date(Date.now() + 60_000) },
    });
    expect(
      (
        await grantedSvc.resolveIdentityBlockForPrompt(EMP_ID, {
          sessionCreatedBy: "user:99",
        })
      ).status,
    ).toBe("ok");

    const expiredSvc = makeService({
      employee: makeEmployee(),
      grant: { expiryAt: new Date(Date.now() - 60_000) },
    });
    expect(
      (
        await expiredSvc.resolveIdentityBlockForPrompt(EMP_ID, {
          sessionCreatedBy: "user:99",
        })
      ).status,
    ).toBe("forbidden");

    const memberSvc = makeService({
      employee: makeEmployee(),
      projectMember: { projectId: PROJ_ID, userId: 99 },
    });
    expect(
      (
        await memberSvc.resolveIdentityBlockForPrompt(EMP_ID, {
          sessionCreatedBy: "user:99",
        })
      ).status,
    ).toBe("ok");
  });
});

describe("R16 applyRebuildExtensions identity block injection", () => {
  it("先注入身份块再注入受控配置摘要，并把会话 owner 上下文传给解析器", async () => {
    const ports = createEmptyRuntimeExtensionPorts();
    const identityResult: EmployeeIdentityPromptResult = {
      status: "ok",
      employeeId: EMP_ID,
      participantId: `employee:${EMP_ID}`,
      promptBlock: "IDENTITY_BLOCK",
      identity: null,
    };
    const resolveIdentityBlockForPrompt = jest.fn(async () => identityResult);
    const resolveSafeSummaryForPrompt = jest.fn(async () => ({
      promptBlock: "ENV_BLOCK",
    }));
    ports.employeeEnvSummaryResolver = {
      resolveSafeSummaryForPrompt,
      resolveIdentityBlockForPrompt,
    };

    const res = await applyRebuildExtensions(
      ports,
      makeSession(),
      [],
      "BASE_PROMPT",
    );
    expect(res.systemContent).toBe(
      "BASE_PROMPT\n\nIDENTITY_BLOCK\n\nENV_BLOCK",
    );
    expect(resolveIdentityBlockForPrompt).toHaveBeenCalledWith(EMP_ID, {
      sessionCreatedBy: "user:7",
    });
    expect(resolveSafeSummaryForPrompt).toHaveBeenCalledWith(EMP_ID);
  });

  it("身份解析 forbidden / 抛错均 fail-open，不追加身份块；env 摘要照常注入", async () => {
    const forbidden: EmployeeIdentityPromptResult = {
      status: "forbidden",
      employeeId: EMP_ID,
      participantId: null,
      promptBlock: "SHOULD_NOT_APPEAR",
      identity: null,
    };
    const ports = createEmptyRuntimeExtensionPorts();
    ports.employeeEnvSummaryResolver = {
      resolveSafeSummaryForPrompt: jest.fn(async () => ({
        promptBlock: "ENV_BLOCK",
      })),
      resolveIdentityBlockForPrompt: jest.fn(async () => forbidden),
    };
    const res = await applyRebuildExtensions(
      ports,
      makeSession(),
      [],
      "BASE_PROMPT",
    );
    expect(res.systemContent).toBe("BASE_PROMPT\n\nENV_BLOCK");
    expect(res.systemContent).not.toContain("SHOULD_NOT_APPEAR");

    const boomPorts = createEmptyRuntimeExtensionPorts();
    boomPorts.employeeEnvSummaryResolver = {
      resolveSafeSummaryForPrompt: jest.fn(async () => ({
        promptBlock: "ENV_BLOCK",
      })),
      resolveIdentityBlockForPrompt: jest.fn(async () => {
        throw new Error("identity unavailable");
      }),
    };
    const boomRes = await applyRebuildExtensions(
      boomPorts,
      makeSession(),
      [],
      "BASE_PROMPT",
    );
    expect(boomRes.systemContent).toBe("BASE_PROMPT\n\nENV_BLOCK");
  });

  it("旧调用方只实现 resolveSafeSummaryForPrompt 时行为不变；无 employeeId 不触发任一端点", async () => {
    const ports = createEmptyRuntimeExtensionPorts();
    const resolveSafeSummaryForPrompt = jest.fn(async () => ({
      promptBlock: "ENV_BLOCK",
    }));
    ports.employeeEnvSummaryResolver = { resolveSafeSummaryForPrompt };
    const res = await applyRebuildExtensions(
      ports,
      makeSession(),
      [],
      "BASE_PROMPT",
    );
    expect(res.systemContent).toBe("BASE_PROMPT\n\nENV_BLOCK");

    const noEmp = await applyRebuildExtensions(
      ports,
      makeSession({ contextJson: null, scopeJson: null }),
      [],
      "BASE_PROMPT",
    );
    expect(noEmp.systemContent).toBe("BASE_PROMPT");
    expect(resolveSafeSummaryForPrompt).toHaveBeenCalledTimes(1);
  });
});
