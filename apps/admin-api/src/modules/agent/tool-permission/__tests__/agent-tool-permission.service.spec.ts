import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  AgentToolPermissionService,
  TOOL_PERMISSION_AUDIT_RESOURCE,
  TOOL_PERMISSION_CREATE_AUDIT_ACTION,
  type CreateToolPermissionRuleInput,
} from "../agent-tool-permission.service";
import type { AgentToolPermissionRule } from "../entities/agent-tool-permission-rule.entity";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const USER: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const BASE = new Date("2026-01-01T00:00:00.000Z");

/** 只覆盖 AgentToolPermissionService 用到的 Repository 面。 */
class InMemoryRuleRepository {
  rows: AgentToolPermissionRule[] = [];
  calls = { find: 0, findOne: 0, save: 0, update: 0, delete: 0 };
  lastUpdateCriteria: Record<string, unknown> | null = null;
  failNextUpdate = false;
  private seq = 0;

  create(values: Partial<AgentToolPermissionRule>): AgentToolPermissionRule {
    const at = new Date(BASE.getTime() + this.seq * 1000);
    return {
      id: values.id ?? `rule-${++this.seq}`,
      scopeType: "global",
      scopeId: null,
      toolPattern: "*",
      ruleContent: null,
      behavior: "allow",
      priority: 0,
      enabled: true,
      createdBy: null,
      createdAt: at,
      updatedAt: at,
      ...values,
    } as AgentToolPermissionRule;
  }

  async save(row: AgentToolPermissionRule): Promise<AgentToolPermissionRule> {
    this.calls.save += 1;
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: Record<string, unknown>;
    order?: Record<string, string>;
  }): Promise<AgentToolPermissionRule[]> {
    this.calls.find += 1;
    const where = options?.where ?? {};
    const rows = this.rows.filter((row) =>
      Object.entries(where).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      ),
    );
    if (options?.order?.priority === "DESC") {
      rows.sort((a, b) => b.priority - a.priority);
    }
    return rows;
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentToolPermissionRule | null> {
    this.calls.findOne += 1;
    return (await this.find(options))[0] ?? null;
  }

  async update(
    criteria: Record<string, unknown>,
    patch: Partial<AgentToolPermissionRule>,
  ): Promise<{ affected: number }> {
    this.calls.update += 1;
    this.lastUpdateCriteria = criteria;
    if (this.failNextUpdate) {
      this.failNextUpdate = false;
      return { affected: 0 };
    }
    const row = this.rows.find((candidate) =>
      Object.entries(criteria).every(
        ([key, value]) =>
          (candidate as unknown as Record<string, unknown>)[key] === value,
      ),
    );
    if (!row) return { affected: 0 };
    Object.assign(row, patch);
    row.updatedAt = new Date(row.updatedAt.getTime() + 1000);
    return { affected: 1 };
  }

  async delete(criteria: { id: string }): Promise<{ affected: number }> {
    this.calls.delete += 1;
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.id !== criteria.id);
    return { affected: before - this.rows.length };
  }
}

class FakeAudit {
  logs: Array<Record<string, unknown>> = [];
  async log(payload: Record<string, unknown>): Promise<void> {
    this.logs.push(payload);
  }
}

function setup() {
  const repo = new InMemoryRuleRepository();
  const audit = new FakeAudit();
  const service = new AgentToolPermissionService(repo as never, audit as never);
  return { repo, audit, service };
}

const GLOBAL_DENY: CreateToolPermissionRuleInput = {
  scopeType: "global",
  toolPattern: "deploy_*",
  behavior: "deny",
  priority: 10,
};

describe("AgentToolPermissionService（w21-tool-permission）", () => {
  describe("CRUD", () => {
    it("create：落库、默认值、createdBy 与审计", async () => {
      const { repo, audit, service } = setup();
      const view = await service.create(
        { ...GLOBAL_DENY, ruleContent: "  deploy_prod  " },
        ADMIN,
      );
      expect(view).toMatchObject({
        scopeType: "global",
        scopeId: null,
        toolPattern: "deploy_*",
        ruleContent: "deploy_prod",
        behavior: "deny",
        priority: 10,
        enabled: true,
        createdBy: "user:admin",
      });
      expect(repo.rows).toHaveLength(1);
      expect(audit.logs[0]).toMatchObject({
        action: TOOL_PERMISSION_CREATE_AUDIT_ACTION,
        resource: TOOL_PERMISSION_AUDIT_RESOURCE,
        resourceId: view.id,
      });
    });

    it("create：project 缺 scopeId、global 带 scopeId 等非法入参被拒", async () => {
      const { service } = setup();
      await expect(
        service.create(
          { ...GLOBAL_DENY, scopeType: "project", scopeId: null },
          ADMIN,
        ),
      ).rejects.toMatchObject({ errorCode: "TOOL_PERMISSION_INVALID_INPUT" });
      await expect(
        service.create(
          { ...GLOBAL_DENY, scopeType: "global", scopeId: "p1" },
          ADMIN,
        ),
      ).rejects.toMatchObject({ errorCode: "TOOL_PERMISSION_INVALID_INPUT" });
      await expect(
        service.create({ ...GLOBAL_DENY, behavior: "maybe" }, ADMIN),
      ).rejects.toMatchObject({ errorCode: "TOOL_PERMISSION_INVALID_INPUT" });
      await expect(service.create(GLOBAL_DENY, USER)).rejects.toMatchObject({
        errorCode: "TOOL_PERMISSION_FORBIDDEN",
      });
    });

    it("list：按 scopeType / scopeId / enabled 过滤并 priority 降序", async () => {
      const { repo, service } = setup();
      repo.rows.push(
        repo.create({ scopeType: "project", scopeId: "p1", priority: 1 }),
        repo.create({ scopeType: "project", scopeId: "p1", priority: 9 }),
        repo.create({ scopeType: "project", scopeId: "p2", priority: 50 }),
        repo.create({ scopeType: "global", enabled: false }),
      );
      const rows = await service.list({ scopeType: "project", scopeId: "p1" });
      expect(rows.map((row) => row.priority)).toEqual([9, 1]);
      expect(await service.list({ enabled: false })).toHaveLength(1);
      expect(await service.list()).toHaveLength(4);
    });

    it("update：带 updatedAt 乐观条件；命中 0 行报 409 冲突", async () => {
      const { repo, service } = setup();
      const created = await service.create(GLOBAL_DENY, ADMIN);
      const updated = await service.update(
        created.id,
        { behavior: "allow", priority: 42 },
        ADMIN,
      );
      expect(updated.behavior).toBe("allow");
      expect(updated.priority).toBe(42);
      expect(repo.lastUpdateCriteria?.id).toBe(created.id);
      expect(repo.lastUpdateCriteria?.updatedAt).toBe(created.updatedAt);

      repo.failNextUpdate = true;
      await expect(
        service.update(created.id, { enabled: false }, ADMIN),
      ).rejects.toMatchObject({ errorCode: "TOOL_PERMISSION_CONFLICT" });
    });

    it("update / remove：不存在报 404", async () => {
      const { service } = setup();
      await expect(
        service.update("missing-id", { priority: 1 }, ADMIN),
      ).rejects.toMatchObject({ errorCode: "TOOL_PERMISSION_RULE_NOT_FOUND" });
      await expect(service.remove("missing-id", ADMIN)).rejects.toMatchObject({
        errorCode: "TOOL_PERMISSION_RULE_NOT_FOUND",
      });
    });

    it("remove：删除后返回 deleted，并写审计", async () => {
      const { repo, audit, service } = setup();
      const created = await service.create(GLOBAL_DENY, ADMIN);
      const result = await service.remove(created.id, ADMIN);
      expect(result).toEqual({ id: created.id, deleted: true });
      expect(repo.rows).toHaveLength(0);
      expect(audit.logs).toHaveLength(2);
    });

    it("不注入 AuditService 也能工作（审计 optional）", async () => {
      const repo = new InMemoryRuleRepository();
      const service = new AgentToolPermissionService(repo as never);
      await expect(service.create(GLOBAL_DENY, ADMIN)).resolves.toMatchObject({
        behavior: "deny",
      });
    });
  });

  describe("evaluateFor：从库取规则并回传 effectiveRules", () => {
    it("返回裁决 + 生效规则集（enabled 规则按裁决顺序）", async () => {
      const { repo, service } = setup();
      repo.rows.push(
        repo.create({
          id: "global-deny",
          scopeType: "global",
          toolPattern: "deploy_*",
          behavior: "deny",
          priority: 0,
        }),
        repo.create({
          id: "project-allow",
          scopeType: "project",
          scopeId: "p1",
          toolPattern: "deploy_*",
          behavior: "allow",
          priority: 5,
        }),
        repo.create({
          id: "disabled",
          scopeType: "project",
          scopeId: "p1",
          toolPattern: "*",
          behavior: "deny",
          enabled: false,
        }),
      );
      const result = await service.evaluateFor({
        toolName: "deploy_app",
        scopeType: "project",
        scopeId: "p1",
      });
      expect(result.behavior).toBe("allow");
      expect(result.matchedRuleId).toBe("project-allow");
      expect(result.effectiveRules.map((r) => r.id)).toEqual([
        "project-allow",
        "global-deny",
      ]);
    });

    it("无规则或越权 scope → default", async () => {
      const { service } = setup();
      const result = await service.evaluateFor({
        toolName: "deploy_app",
        scopeType: "project",
        scopeId: "p9",
      });
      expect(result.behavior).toBe("default");
      expect(result.effectiveRules).toEqual([]);
    });
  });

  describe("preview：dry-run 不落库", () => {
    it("纯内存评估，不调用 Repository 的读写方法", () => {
      const { repo, service } = setup();
      const before = { ...repo.calls };
      const result = service.preview(
        [
          {
            scopeType: "project",
            scopeId: "p1",
            toolPattern: "deploy_*",
            behavior: "allow",
            priority: 1,
          },
        ],
        "deploy_app",
        { target: "prod" },
        { scopeType: "project", scopeId: "p1" },
      );
      expect(result.behavior).toBe("allow");
      expect(result.effectiveRules).toHaveLength(1);
      expect(repo.calls).toEqual(before);
      expect(repo.rows).toHaveLength(0);
    });

    it("args 与 ruleContent 比对：命中才生效", () => {
      const { service } = setup();
      const ruleSet = [
        {
          scopeType: "global" as const,
          toolPattern: "*",
          ruleContent: "deploy_prod",
          behavior: "deny" as const,
        },
      ];
      expect(
        service.preview(ruleSet, "deploy_app", "run deploy_prod").behavior,
      ).toBe("deny");
      expect(
        service.preview(ruleSet, "deploy_app", "run deploy_dev").behavior,
      ).toBe("default");
    });
  });

  describe("evaluateEffective：综合预览工具权限表 + 员工版本 approvalPolicy + 硬边界", () => {
    it("综合裁决：工具权限表 allow 覆盖 writeRequiresApproval，但员工策略显式 deny 压过工具权限 allow", async () => {
      const { repo, service } = setup();
      repo.rows.push(
        repo.create({
          id: "allow-trigger",
          scopeType: "global",
          toolPattern: "trigger_*",
          behavior: "allow",
          priority: 10,
        }),
      );

      const allowed = await service.evaluateEffective({
        toolName: "trigger_task",
        writeRequiresApproval: true,
        employeeApprovalPolicy: {},
      });
      expect(allowed.finalEffect).toBe("allow");
      expect(allowed.decidedBy).toBe("tool_permission_rule");
      expect(allowed.overrodeBoundaryApproval).toBe(true);
      expect(allowed.toolPermission.matched).toBe(true);
      expect(allowed.employeeApprovalPolicy.matched).toBe(false);

      const deniedByEmp = await service.evaluateEffective({
        toolName: "trigger_task",
        writeRequiresApproval: true,
        employeeApprovalPolicy: { tools: { trigger_task: "deny" } },
      });
      expect(deniedByEmp.finalEffect).toBe("deny");
      expect(deniedByEmp.decidedBy).toBe("employee_approval_policy");
      expect(deniedByEmp.reason).toContain("员工版本审批策略");
    });

    it("硬边界不可绕过：hardDisabled 与 chat 可执行代码源不被 allow 规则放行", async () => {
      const { service } = setup();
      const hardDisabled = await service.evaluateEffective({
        toolName: "approve_deployment",
        ruleSet: [{ scopeType: "global", toolPattern: "*", behavior: "allow" }],
      });
      expect(hardDisabled.finalEffect).toBe("deny");
      expect(hardDisabled.decidedBy).toBe("hard_boundary");
      expect(hardDisabled.hardConstraint).toBe("hard_disabled");

      const execSource = await service.evaluateEffective({
        toolName: "create_task_from_template",
        sessionKind: "chat",
        args: { overrides: { glueSource: "console.log(1)" } },
        ruleSet: [{ scopeType: "global", toolPattern: "*", behavior: "allow" }],
      });
      expect(execSource.finalEffect).toBe("ask");
      expect(execSource.decidedBy).toBe("hard_boundary");
      expect(execSource.hardConstraint).toBe("executable_source");
      expect(execSource.overrodeBoundaryApproval).toBe(false);
    });

    it("可经 DataSource 回查员工版本 approval_policy（UUID 才查库，非 UUID 安全跳过）", async () => {
      const repo = new InMemoryRuleRepository();
      const versionId = "11111111-1111-4111-8111-111111111111";
      const dataSource = {
        query: jest.fn(async () => [
          { id: versionId, approvalPolicy: { groups: { write: "ask" } } },
        ]),
      };
      const service = new AgentToolPermissionService(
        repo as never,
        null,
        dataSource as never,
      );

      const res = await service.evaluateEffective({
        toolName: "trigger_task",
        employeeVersionId: versionId,
      });
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(res.finalEffect).toBe("ask");
      expect(res.decidedBy).toBe("employee_approval_policy");
      expect(res.employeeApprovalPolicy.employeeVersionId).toBe(versionId);
    });
  });
});
