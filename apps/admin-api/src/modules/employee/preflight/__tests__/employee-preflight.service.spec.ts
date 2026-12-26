import type { DataSource } from "typeorm";

import { ErrorCode } from "../../../../common/errors/error-codes";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { SessionModelPreferenceService } from "../../../agent/model-preference/session-model-preference.service";
import type { AgentToolPermissionService } from "../../../agent/tool-permission/agent-tool-permission.service";
import type { EffectiveSandboxPolicyDto } from "../../../sandbox-policy/dto/sandbox-policy.dto";
import type { SandboxPolicyService } from "../../../sandbox-policy/sandbox-policy.service";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeePreflightService } from "../employee-preflight.service";

const EMP_ID = "11111111-1111-4111-8111-111111111111";
const VER_ID = "22222222-2222-4222-8222-222222222222";
const PROJ_ID = "00000000-0000-0000-0000-000000000001";
const CRED_OK_ID = "33333333-3333-4333-8333-333333333333";
const CRED_EXPIRING_ID = "44444444-4444-4444-8444-444444444444";
const CRED_REVOKED_ID = "55555555-5555-4555-8555-555555555555";
const CRED_MISSING_ID = "66666666-6666-4666-8666-666666666666";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const ADMIN_ACTOR: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@local",
  role: UserRole.ADMIN,
  isActive: true,
};

interface MockWorld {
  employee?: Record<string, unknown> | null;
  version?: Record<string, unknown> | null;
  capabilities?: string[];
  toolRules?: Array<Record<string, unknown>>;
  envBindings?: Array<Record<string, unknown>>;
}

function createMockDataSource(world: MockWorld): {
  dataSource: DataSource;
  executedSql: string[];
} {
  const executedSql: string[] = [];

  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    executedSql.push(sql);
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (normalized.includes('FROM "employee"')) {
      return world.employee ? [world.employee] : [];
    }
    if (normalized.includes('FROM "employee_version"')) {
      return world.version ? [world.version] : [];
    }
    if (normalized.includes('FROM "capabilities"')) {
      const requested = Array.isArray(params?.[0])
        ? (params[0] as string[])
        : [];
      const existing = new Set(world.capabilities ?? requested);
      return requested.filter((k) => existing.has(k)).map((key) => ({ key }));
    }
    if (normalized.includes('FROM "agent_tool_permission_rules"')) {
      return world.toolRules ?? [];
    }
    if (normalized.includes('FROM "employee_env_bindings"')) {
      return world.envBindings ?? [];
    }
    return [];
  });

  return {
    dataSource: { query } as unknown as DataSource,
    executedSql,
  };
}

function makeHealthyEmployee(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: EMP_ID,
    project_id: PROJ_ID,
    name: "财务巡检专员",
    title: "每日对账与异常通报",
    grade: "L1",
    status: "published",
    current_version_id: VER_ID,
    ...overrides,
  };
}

function makeHealthyVersion(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: VER_ID,
    employee_id: EMP_ID,
    version: 3,
    persona_prompt:
      "你是企业财务巡检数字员工，负责核对每日账单异常并输出结构化巡检报告，禁止擅自删除业务数据。",
    capability_set: ["notify.send", "deliverable.declare"],
    memory_policy: { modelPreference: "balanced" },
    trigger_config: [],
    approval_policy: {
      tools: {
        "notify.send": "ask",
      },
    },
    input_schema: {
      version: 1,
      title: "巡检启动参数",
      fields: [
        {
          key: "env",
          label: "目标环境",
          kind: "single_select",
          required: true,
          options: [
            { value: "staging", label: "预发" },
            { value: "prod", label: "生产" },
          ],
        },
        {
          key: "limit",
          label: "最大条数",
          kind: "number",
          required: false,
          defaultValue: 50,
          min: 1,
          max: 500,
        },
        {
          key: "dryRun",
          label: "仅演练",
          kind: "boolean",
          required: false,
          defaultValue: true,
        },
      ],
    },
    status: "draft",
    changelog: "v3 preflight check",
    ...overrides,
  };
}

function makeSandboxSnapshot(
  overrides: Partial<EffectiveSandboxPolicyDto> = {},
): EffectiveSandboxPolicyDto {
  return {
    mode: "workspace_only",
    failClosedWhenUnavailable: true,
    allowedReadPaths: ["/workspace"],
    allowedWritePaths: ["/workspace/out"],
    deniedCommands: ["rm -rf"],
    networkMode: "allowlist",
    allowedHosts: ["api.erp.internal"],
    maxMemoryMb: 512,
    maxCpuSeconds: 60,
    hasMatchedPolicy: true,
    primaryPolicyId: "77777777-7777-4777-8777-777777777777",
    matchedScopes: ["employee", "project"],
    appliedPolicies: [
      {
        id: "77777777-7777-4777-8777-777777777777",
        name: "employee-strict",
        scopeType: "employee",
        scopeId: EMP_ID,
        mode: "workspace_only",
        networkMode: "allowlist",
        failClosedWhenUnavailable: true,
      },
    ],
    scopeContext: {
      projectId: PROJ_ID,
      employeeId: EMP_ID,
      capabilityId: null,
    },
    snapshotHash: "sha256:abcdef123456",
    resolvedAt: FIXED_NOW.toISOString(),
    ...overrides,
  };
}

function makeModelPrefService(
  overrides: Partial<{
    aliases: Array<{
      alias: "fast" | "balanced" | "reasoning";
      configured: boolean;
      healthy: boolean;
      target: { provider: string; providerLabel: string; model: string } | null;
    }>;
    models: Array<{
      provider: string;
      providerLabel: string;
      model: string;
      label: string;
      healthy: boolean;
      inCooldown: boolean;
      isDefault: boolean;
    }>;
    defaultSelection: {
      alias: "fast" | "balanced" | "reasoning" | null;
      provider: string | null;
      model: string | null;
    };
  }> = {},
): SessionModelPreferenceService {
  return {
    listAvailableModels: jest.fn(async () => ({
      aliases: overrides.aliases ?? [
        {
          alias: "balanced",
          label: "均衡通用",
          description: "desc",
          tier: "balanced",
          configured: true,
          healthy: true,
          target: {
            provider: "openai",
            providerLabel: "OpenAI",
            model: "gpt-4.1",
          },
          capabilities: {
            vision: true,
            tools: true,
            contextWindow: 128000,
            tier: "balanced",
          },
        },
      ],
      models: overrides.models ?? [
        {
          provider: "openai",
          providerLabel: "OpenAI",
          model: "gpt-4.1",
          label: "OpenAI / gpt-4.1",
          healthy: true,
          inCooldown: false,
          isDefault: true,
          capabilities: {
            vision: true,
            tools: true,
            contextWindow: 128000,
            tier: "balanced",
          },
        },
      ],
      defaultSelection: overrides.defaultSelection ?? {
        alias: "balanced",
        provider: "openai",
        model: "gpt-4.1",
      },
      restrictedByPolicy: false,
    })),
  } as unknown as SessionModelPreferenceService;
}

describe("EmployeePreflightService", () => {
  it("returns ready (score 100) with complete 5-dimension report and strictly read-only SQL", async () => {
    const { dataSource, executedSql } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion(),
      capabilities: ["notify.send", "deliverable.declare"],
      toolRules: [
        {
          id: "rule-1",
          scopeType: "employee",
          scopeId: EMP_ID,
          toolPattern: "web_search",
          ruleContent: null,
          behavior: "deny",
          priority: 10,
          enabled: true,
        },
      ],
      envBindings: [
        {
          id: "env-1",
          envKey: "ERP_BASE_URL",
          valueKind: "plain_config",
          hasPlainValue: true,
          credentialId: null,
          description: "ERP 业务端点",
          enabled: true,
          credFoundId: null,
          credProviderKey: null,
          credLabel: null,
          credKind: null,
          credExpiresAt: null,
          credRefreshState: null,
          credRevokedAt: null,
        },
        {
          id: "env-2",
          envKey: "ERP_API_TOKEN",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_OK_ID,
          description: "ERP 认证凭据",
          enabled: true,
          credFoundId: CRED_OK_ID,
          credProviderKey: "erp",
          credLabel: "生产只读号",
          credKind: "api_key",
          credExpiresAt: new Date("2027-03-01T00:00:00.000Z"),
          credRefreshState: "ok",
          credRevokedAt: null,
        },
      ],
    });

    const sandboxService = {
      resolveEffectivePolicy: jest.fn(async () => makeSandboxSnapshot()),
    } as unknown as SandboxPolicyService;

    const service = new EmployeePreflightService(
      dataSource,
      sandboxService,
      null,
      null,
      makeModelPrefService(),
      null,
    );

    const res = await service.runPreflight(
      EMP_ID,
      {
        versionId: VER_ID,
        sampleInputs: { env: "staging" },
        samplePrompt: "请生成今日对账巡检日报",
      },
      ADMIN_ACTOR,
      FIXED_NOW,
    );

    expect(res.readiness).toBe("ready");
    expect(res.score).toBe(100);
    expect(res.blockers).toEqual([]);
    expect(res.warnings).toEqual([]);

    // 维度 1：配置完整度与模型偏好
    expect(res.configSummary.hasPrompt).toBe(true);
    expect(res.configSummary.missingCapabilities).toEqual([]);
    expect(res.configSummary.modelPreference).toMatchObject({
      configured: true,
      valid: true,
      source: "explicit_alias",
      alias: "balanced",
      provider: "openai",
      model: "gpt-4.1",
    });

    // 维度 2：结构化入参校验（合并默认值）
    expect(res.inputValidation.hasSchema).toBe(true);
    expect(res.inputValidation.valid).toBe(true);
    expect(res.inputValidation.errors).toEqual([]);
    expect(res.inputValidation.resolvedInputs).toEqual({
      env: "staging",
      limit: 50,
      dryRun: true,
    });

    // 维度 3：核心工具权限决策矩阵
    const notifyRow = res.toolMatrix.find((t) => t.toolName === "notify.send");
    const presentRow = res.toolMatrix.find((t) => t.toolName === "present");
    const webSearchRow = res.toolMatrix.find(
      (t) => t.toolName === "web_search",
    );
    const rememberRow = res.toolMatrix.find((t) => t.toolName === "remember");
    const dangerousRow = res.toolMatrix.find(
      (t) => t.toolName === "delete_application",
    );

    expect(notifyRow?.decision).toBe("require_approval");
    expect(presentRow?.decision).toBe("allow");
    expect(webSearchRow?.decision).toBe("deny");
    expect(rememberRow?.decision).toBe("deny"); // 未授予 memory.write 能力
    expect(dangerousRow?.decision).toBe("deny"); // 危险工具默认拒绝
    expect(res.toolMatrixSummary.total).toBe(res.toolMatrix.length);
    expect(
      res.toolMatrixSummary.allow +
        res.toolMatrixSummary.requireApproval +
        res.toolMatrixSummary.deny,
    ).toBe(res.toolMatrixSummary.total);

    // 维度 4：环境变量健康检查且无明文泄露
    expect(res.envChecks).toHaveLength(2);
    expect(res.envChecks[0]).toMatchObject({
      envKey: "ERP_BASE_URL",
      status: "ok",
    });
    expect(res.envChecks[1]).toMatchObject({
      envKey: "ERP_API_TOKEN",
      status: "ok",
      credentialRef: `ref:user_credential:${CRED_OK_ID}`,
      credentialProvider: "erp",
    });
    expect(JSON.stringify(res.envChecks)).not.toContain("payloadEnc");
    expect(JSON.stringify(res.envChecks)).not.toContain("plainValue");

    // 维度 5：最严沙箱交集快照
    expect(sandboxService.resolveEffectivePolicy).toHaveBeenCalledWith({
      employeeId: EMP_ID,
      projectId: PROJ_ID,
    });
    expect(res.sandboxPreview).toMatchObject({
      available: true,
      mode: "workspace_only",
      networkMode: "allowlist",
      allowedReadPaths: ["/workspace"],
      allowedWritePaths: ["/workspace/out"],
      allowedHosts: ["api.erp.internal"],
      appliedPolicyCount: 1,
    });

    // Prompt 预览包含身份、提示词、环境变量名、结构化入参与样例指令
    expect(res.renderedPromptPreview).toContain("财务巡检专员");
    expect(res.renderedPromptPreview).toContain(
      "ERP_API_TOKEN [credential_ref]",
    );
    expect(res.renderedPromptPreview).toContain("目标环境 (env): staging");
    expect(res.renderedPromptPreview).toContain("请生成今日对账巡检日报");

    // 严格只读：全部 SQL 必须为 SELECT，且绝不触及 payloadEnc
    expect(executedSql.length).toBeGreaterThan(0);
    for (const sql of executedSql) {
      expect(sql.trim().toUpperCase().startsWith("SELECT")).toBe(true);
      expect(sql).not.toContain("payloadEnc");
    }
  });

  it("throws EMPLOYEE_NOT_FOUND / EMPLOYEE_VERSION_NOT_FOUND for invalid or missing targets", async () => {
    const { dataSource } = createMockDataSource({
      employee: null,
    });
    const service = new EmployeePreflightService(dataSource);

    await expect(service.runPreflight("not-a-uuid")).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_NOT_FOUND,
    });
    await expect(service.runPreflight(EMP_ID)).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_NOT_FOUND,
    });

    const { dataSource: ds2 } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: null,
    });
    const service2 = new EmployeePreflightService(ds2);
    await expect(
      service2.runPreflight(EMP_ID, { versionId: VER_ID }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_VERSION_NOT_FOUND,
    });
  });

  it("blocks archived employee, empty prompt, unknown capability, and invalid model preference", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee({ status: "archived" }),
      version: makeHealthyVersion({
        persona_prompt: "   ",
        capability_set: ["notify.send", "ghost.capability"],
        memory_policy: { modelPreference: "ultra-nonexistent" },
        input_schema: null,
      }),
      capabilities: ["notify.send"],
    });

    const service = new EmployeePreflightService(dataSource);
    const res = await service.runPreflight(EMP_ID, {}, ADMIN_ACTOR, FIXED_NOW);

    expect(res.readiness).toBe("blocked");
    expect(res.score).toBeLessThanOrEqual(59);
    const blockerCodes = res.blockers.map((b) => b.code);
    expect(blockerCodes).toEqual(
      expect.arrayContaining([
        "EMPLOYEE_ARCHIVED",
        "PROMPT_EMPTY",
        "CAPABILITY_UNKNOWN",
        "MODEL_PREFERENCE_INVALID",
      ]),
    );
    expect(res.configSummary.missingCapabilities).toEqual(["ghost.capability"]);
    expect(res.configSummary.modelPreference.valid).toBe(false);
    // SandboxPolicyService 缺席时按 fail-open 降级
    expect(res.sandboxPreview.available).toBe(false);
  });

  it("validates input_schema fields strictly for required, enum, range, type, date, pattern, and unknown keys", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion({
        memory_policy: {},
        input_schema: {
          version: 1,
          fields: [
            {
              key: "env",
              label: "目标环境",
              kind: "single_select",
              required: true,
              options: [
                { value: "staging", label: "预发" },
                { value: "prod", label: "生产" },
              ],
            },
            {
              key: "tags",
              label: "巡检维度",
              kind: "multi_select",
              required: true,
              options: [
                { value: "billing", label: "账单" },
                { value: "tax", label: "税务" },
              ],
            },
            {
              key: "limit",
              label: "条数上限",
              kind: "number",
              required: true,
              min: 10,
              max: 100,
            },
            {
              key: "bizDate",
              label: "业务日期",
              kind: "date",
              required: true,
            },
            {
              key: "ticketNo",
              label: "工单号",
              kind: "text",
              required: true,
              pattern: "^FIN-[0-9]{4}$",
            },
            {
              key: "missingRequired",
              label: "审批人",
              kind: "text",
              required: true,
            },
          ],
        },
      }),
      capabilities: ["notify.send", "deliverable.declare"],
    });

    const service = new EmployeePreflightService(dataSource);
    const res = await service.runPreflight(
      EMP_ID,
      {
        sampleInputs: {
          env: "dev",
          tags: ["billing", "invalid-tag"],
          limit: 5,
          bizDate: "2026-02-30",
          ticketNo: "BAD-1",
          extraKey: "unexpected",
        },
      },
      ADMIN_ACTOR,
      FIXED_NOW,
    );

    expect(res.readiness).toBe("blocked");
    expect(res.inputValidation.valid).toBe(false);
    expect(res.inputValidation.unknownKeys).toEqual(["extraKey"]);
    expect(res.inputValidation.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "env", code: "ENUM_INVALID" }),
        expect.objectContaining({ field: "tags", code: "ENUM_INVALID" }),
        expect.objectContaining({ field: "limit", code: "BELOW_MIN" }),
        expect.objectContaining({ field: "bizDate", code: "FORMAT_INVALID" }),
        expect.objectContaining({
          field: "ticketNo",
          code: "PATTERN_MISMATCH",
        }),
        expect.objectContaining({
          field: "missingRequired",
          code: "REQUIRED",
        }),
      ]),
    );
    expect(res.blockers.map((b) => b.code)).toContain(
      "INPUT_SCHEMA_VALIDATION_FAILED",
    );
    expect(res.warnings.map((w) => w.code)).toContain("INPUT_UNKNOWN_KEYS");
  });

  it("detects missing, revoked, expired, refresh_failed, and expiring-within-7d credentials without leaking secrets", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion({
        input_schema: null,
        memory_policy: {},
      }),
      capabilities: ["notify.send", "deliverable.declare"],
      envBindings: [
        {
          id: "e1",
          envKey: "MISSING_CRED",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_MISSING_ID,
          description: "已删除凭据",
          enabled: true,
          credFoundId: null,
          credProviderKey: null,
          credLabel: null,
          credKind: null,
          credExpiresAt: null,
          credRefreshState: null,
          credRevokedAt: null,
        },
        {
          id: "e2",
          envKey: "REVOKED_CRED",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_REVOKED_ID,
          description: "已吊销凭据",
          enabled: true,
          credFoundId: CRED_REVOKED_ID,
          credProviderKey: "jira",
          credLabel: "旧号",
          credKind: "api_key",
          credExpiresAt: null,
          credRefreshState: "none",
          credRevokedAt: new Date("2026-12-20T00:00:00.000Z"),
        },
        {
          id: "e3",
          envKey: "EXPIRING_CRED",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_EXPIRING_ID,
          description: "即将到期凭据",
          enabled: true,
          credFoundId: CRED_EXPIRING_ID,
          credProviderKey: "erp",
          credLabel: "临时令牌",
          credKind: "oauth2",
          credExpiresAt: new Date("2026-12-30T12:00:00.000Z"), // 4 days from FIXED_NOW
          credRefreshState: "ok",
          credRevokedAt: null,
        },
        {
          id: "e4",
          envKey: "DISABLED_CRED",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_REVOKED_ID,
          description: "已禁用绑定不阻断",
          enabled: false,
          credFoundId: CRED_REVOKED_ID,
          credProviderKey: "jira",
          credLabel: "旧号",
          credKind: "api_key",
          credExpiresAt: null,
          credRefreshState: "none",
          credRevokedAt: new Date("2026-12-20T00:00:00.000Z"),
        },
      ],
    });

    const service = new EmployeePreflightService(dataSource);
    const res = await service.runPreflight(EMP_ID, {}, ADMIN_ACTOR, FIXED_NOW);

    expect(res.readiness).toBe("blocked");
    const byKey = new Map(res.envChecks.map((c) => [c.envKey, c]));
    expect(byKey.get("MISSING_CRED")?.status).toBe("missing");
    expect(byKey.get("REVOKED_CRED")?.status).toBe("revoked");
    expect(byKey.get("EXPIRING_CRED")).toMatchObject({
      status: "expiring_soon",
      daysUntilExpiry: 4,
    });
    expect(byKey.get("DISABLED_CRED")?.status).toBe("disabled");

    expect(res.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining([
        "ENV_CREDENTIAL_MISSING",
        "ENV_CREDENTIAL_REVOKED",
      ]),
    );
    expect(res.warnings.map((w) => w.code)).toContain(
      "ENV_CREDENTIAL_EXPIRING_SOON",
    );
  });

  it("handles warnings-only state (expiring credential + sandbox empty allowlist + short prompt) cleanly", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion({
        persona_prompt: "简单巡检助手",
        input_schema: null,
        memory_policy: {},
      }),
      capabilities: ["notify.send", "deliverable.declare"],
      envBindings: [
        {
          id: "e3",
          envKey: "SOON_EXPIRING_TOKEN",
          valueKind: "credential_ref",
          hasPlainValue: false,
          credentialId: CRED_EXPIRING_ID,
          description: "即将到期",
          enabled: true,
          credFoundId: CRED_EXPIRING_ID,
          credProviderKey: "erp",
          credLabel: "临时令牌",
          credKind: "oauth2",
          credExpiresAt: new Date("2026-12-29T12:00:00.000Z"), // 3 days
          credRefreshState: "ok",
          credRevokedAt: null,
        },
      ],
    });

    const sandboxService = {
      resolveEffectivePolicy: jest.fn(async () =>
        makeSandboxSnapshot({
          networkMode: "allowlist",
          allowedHosts: [],
        }),
      ),
    } as unknown as SandboxPolicyService;

    const toolPermissions = {
      list: jest.fn(async () => []),
    } as unknown as AgentToolPermissionService;

    const service = new EmployeePreflightService(
      dataSource,
      sandboxService,
      null,
      toolPermissions,
      null,
      null,
    );

    const res = await service.runPreflight(EMP_ID, {}, ADMIN_ACTOR, FIXED_NOW);

    expect(res.readiness).toBe("warnings");
    expect(res.blockers).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining([
        "PROMPT_TOO_SHORT",
        "ENV_CREDENTIAL_EXPIRING_SOON",
        "SANDBOX_EMPTY_HOST_ALLOWLIST",
      ]),
    );
    expect(res.score).toBeGreaterThanOrEqual(60);
    expect(res.score).toBeLessThan(100);
    expect(toolPermissions.list).toHaveBeenCalledTimes(1);
  });

  it("fails open when SandboxPolicyService throws instead of crashing preflight", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion({
        input_schema: null,
        memory_policy: {},
      }),
      capabilities: ["notify.send", "deliverable.declare"],
    });

    const sandboxService = {
      resolveEffectivePolicy: jest.fn(async () => {
        throw new Error("sandbox store unreachable");
      }),
    } as unknown as SandboxPolicyService;

    const service = new EmployeePreflightService(dataSource, sandboxService);
    const res = await service.runPreflight(EMP_ID, {}, ADMIN_ACTOR, FIXED_NOW);

    expect(res.readiness).toBe("warnings");
    expect(res.sandboxPreview.available).toBe(false);
    expect(res.sandboxPreview.note).toContain("sandbox store unreachable");
    expect(res.warnings.map((w) => w.code)).toContain(
      "SANDBOX_POLICY_RESOLVE_FAILED",
    );
  });

  it("warns instead of blocking when sampleInputs is omitted for a schema with required fields", async () => {
    const { dataSource } = createMockDataSource({
      employee: makeHealthyEmployee(),
      version: makeHealthyVersion({ memory_policy: {} }),
      capabilities: ["notify.send", "deliverable.declare"],
    });

    const service = new EmployeePreflightService(dataSource);
    const res = await service.runPreflight(EMP_ID, {}, ADMIN_ACTOR, FIXED_NOW);

    expect(res.readiness).toBe("warnings");
    expect(res.blockers).toEqual([]);
    expect(res.inputValidation.valid).toBe(false);
    expect(res.inputValidation.sampleProvided).toBe(false);
    expect(res.inputValidation.errors).toEqual([
      expect.objectContaining({ field: "env", code: "REQUIRED" }),
    ]);
    expect(res.warnings.map((w) => w.code)).toContain(
      "INPUT_SCHEMA_SAMPLE_MISSING",
    );
  });
});
