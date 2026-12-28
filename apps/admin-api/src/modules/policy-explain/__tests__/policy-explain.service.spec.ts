import { ConfigService } from "@nestjs/config";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { AgentBoundaryService } from "../../agent/boundary/agent-boundary.service";
import type { AgentDurableApprovalsService } from "../../agent/durable-approvals/agent-durable-approvals.service";
import { buildDurableApprovalPattern } from "../../agent/durable-approvals/durable-approval-pattern.util";
import type { AgentKillSwitchService } from "../../agent/kill-switch/agent-kill-switch.service";
import { computeApprovalPolicyFingerprint } from "../../agent/runtime/agent-approvals.service";
import type { AgentToolPermissionService } from "../../agent/tool-permission/agent-tool-permission.service";
import type { ExecutorNetworkPolicyService } from "../../executors/network-policy/executor-network-policy.service";
import type { GuardrailsService } from "../../guardrails/guardrails.service";
import type { SandboxPolicyService } from "../../sandbox-policy/sandbox-policy.service";
import { UserRole } from "../../users/entities/user.entity";
import { PolicyExplainController } from "../policy-explain.controller";
import { PolicyExplainService } from "../policy-explain.service";

function makeBoundary(overrides: Record<string, unknown> = {}) {
  const cfg = {
    get: (key: string) => overrides[key],
  } as unknown as ConfigService;
  return new AgentBoundaryService(cfg);
}

function makeAllowAllDeps(
  overrides: {
    dataSource?: Partial<DataSource> | null;
    killSwitch?: Partial<AgentKillSwitchService> | null;
    boundary?: AgentBoundaryService | null;
    toolPermissions?: Partial<AgentToolPermissionService> | null;
    sandboxPolicy?: Partial<SandboxPolicyService> | null;
    executorNetworkPolicy?: Partial<ExecutorNetworkPolicyService> | null;
    guardrails?: Partial<GuardrailsService> | null;
    durableApprovals?: Partial<AgentDurableApprovalsService> | null;
  } = {},
) {
  const killSwitch =
    overrides.killSwitch === undefined
      ? ({
          checkRuntimeAllowed: jest.fn().mockResolvedValue({ allowed: true }),
        } as unknown as AgentKillSwitchService)
      : (overrides.killSwitch as AgentKillSwitchService | null);

  const boundary =
    overrides.boundary === undefined ? makeBoundary() : overrides.boundary;

  const toolPermissions =
    overrides.toolPermissions === undefined
      ? ({
          evaluateFor: jest.fn().mockResolvedValue({
            matched: false,
            effect: null,
            behavior: "default",
            ruleId: null,
            ruleName: null,
            matchedScopeType: null,
            matchedPriority: null,
            reason: "未命中工具权限规则",
            effectiveRules: [],
          }),
        } as unknown as AgentToolPermissionService)
      : (overrides.toolPermissions as AgentToolPermissionService | null);

  const sandboxPolicy =
    overrides.sandboxPolicy === undefined
      ? ({
          resolveEffectivePolicy: jest.fn().mockResolvedValue({
            mode: "workspace_only",
            failClosedWhenUnavailable: true,
            allowedReadPaths: ["/workspace"],
            allowedWritePaths: ["/workspace"],
            deniedCommands: ["nc"],
            networkMode: "allowlist",
            allowedHosts: ["api.github.com", "*.example.com"],
            maxMemoryMb: 1024,
            maxCpuSeconds: 60,
            hasMatchedPolicy: true,
            primaryPolicyId: "00000000-0000-0000-0000-000000000101",
            matchedScopes: ["global"],
            appliedPolicies: [
              {
                id: "00000000-0000-0000-0000-000000000101",
                name: "Global Default",
                scopeType: "global",
                scopeId: null,
                mode: "workspace_only",
                networkMode: "allowlist",
                failClosedWhenUnavailable: true,
              },
            ],
            scopeContext: {
              projectId: null,
              employeeId: null,
              capabilityId: null,
            },
            snapshotHash: "hash-1",
            resolvedAt: new Date().toISOString(),
          }),
        } as unknown as SandboxPolicyService)
      : (overrides.sandboxPolicy as SandboxPolicyService | null);

  const executorNetworkPolicy =
    overrides.executorNetworkPolicy === undefined
      ? ({
          effective: jest.fn().mockResolvedValue({
            executorId: null,
            source: "global",
            proxyUrl: "http://proxy.corp:8080",
            noProxy: "localhost,.corp.local",
            caCert: "[CONFIGURED]",
            caCertConfigured: true,
            allowHosts: ["api.github.com", "sub.example.com"],
            denyPrivateNetwork: true,
            enabled: true,
            processEnv: {
              HTTP_PROXY: "http://proxy.corp:8080",
              HTTPS_PROXY: "http://proxy.corp:8080",
              NO_PROXY: "localhost,.corp.local",
            },
          }),
        } as unknown as ExecutorNetworkPolicyService)
      : (overrides.executorNetworkPolicy as ExecutorNetworkPolicyService | null);

  const guardrails =
    overrides.guardrails === undefined
      ? ({
          evaluateText: jest.fn().mockResolvedValue({
            action: "allow",
            blocked: false,
            output: "ok",
            hits: [],
          }),
        } as unknown as GuardrailsService)
      : (overrides.guardrails as GuardrailsService | null);

  const dataSource =
    overrides.dataSource === undefined
      ? null
      : (overrides.dataSource as DataSource | null);

  const service = new PolicyExplainService(
    null,
    dataSource,
    killSwitch,
    boundary,
    toolPermissions,
    sandboxPolicy,
    executorNetworkPolicy,
    guardrails,
    (overrides.durableApprovals as AgentDurableApprovalsService | null) ?? null,
  );

  return {
    service,
    killSwitch,
    boundary,
    toolPermissions,
    sandboxPolicy,
    executorNetworkPolicy,
    guardrails,
  };
}

describe("PolicyExplainService", () => {
  it("returns ordered 7-layer catalog with live service availability", () => {
    const { service } = makeAllowAllDeps();
    const catalog = service.getLayerCatalog();

    expect(catalog.totalLayers).toBe(7);
    expect(catalog.layers.map((l) => l.precedence)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(catalog.layers.map((l) => l.layerKey)).toEqual([
      "kill_switch",
      "hard_boundary",
      "tool_permission",
      "sandbox_policy",
      "executor_network_policy",
      "content_guardrails",
      "durable_approval",
    ]);
    expect(catalog.layers[0].serviceAvailable).toBe(true);
    expect(catalog.precedenceRules.length).toBeGreaterThanOrEqual(5);
  });

  it("denies at layer 1 (kill_switch) when runtime is paused while keeping full 7-layer trace", async () => {
    const { service } = makeAllowAllDeps({
      killSwitch: {
        checkRuntimeAllowed: jest.fn().mockResolvedValue({
          allowed: false,
          scope: "global",
          reason: "紧急变更冻结窗口",
          pausedAt: "2026-12-26T20:00:00.000Z",
        }),
      },
    });

    const res = await service.explain({
      toolName: "list_tasks",
      targetHost: "api.github.com",
    });

    expect(res.effectiveVerdict).toBe("deny");
    expect(res.decidingLayer).toBe("kill_switch");
    expect(res.trace).toHaveLength(7);
    expect(res.trace[0].decided).toBe(true);
    expect(res.trace[0].verdict).toBe("deny");
    expect(res.fixItHints.some((h) => h.route === "/settings")).toBe(true);
  });

  it("blocks non-overridable destructive commands at layer 2 (hard_boundary)", async () => {
    const { service } = makeAllowAllDeps({
      toolPermissions: {
        evaluateFor: jest.fn().mockResolvedValue({
          matched: true,
          effect: "allow",
          behavior: "allow",
          ruleId: "rule-allow-all",
          ruleName: "Allow All",
          matchedScopeType: "global",
          matchedPriority: 100,
          reason: "显式允许",
          effectiveRules: [],
        }),
      },
    });

    const res = await service.explain({
      toolName: "trigger_task",
      command: "rm -rf /",
    });

    expect(res.effectiveVerdict).toBe("deny");
    expect(res.decidingLayer).toBe("hard_boundary");
    expect(res.trace[1].matchedRule).toBe("destructive_rm_root");
    expect(res.trace[1].decided).toBe(true);
  });

  it("denies at layer 3 (tool_permission) when an explicit deny rule matches", async () => {
    const { service } = makeAllowAllDeps({
      toolPermissions: {
        evaluateFor: jest.fn().mockResolvedValue({
          matched: true,
          effect: "deny",
          behavior: "deny",
          ruleId: "rule-deny-exec",
          ruleName: "Block Production Exec",
          matchedScopeType: "project",
          matchedPriority: 50,
          reason: "生产项目禁止自动触发任务",
          effectiveRules: [],
        }),
      },
    });

    const res = await service.explain({
      projectId: "00000000-0000-0000-0000-000000000009",
      toolName: "trigger_task",
    });

    expect(res.effectiveVerdict).toBe("deny");
    expect(res.decidingLayer).toBe("tool_permission");
    expect(res.trace[2].verdict).toBe("deny");
    expect(res.trace[2].decided).toBe(true);
  });

  it("denies at layer 4 (sandbox_policy) when command/path/host violates effective ceiling", async () => {
    const { service } = makeAllowAllDeps();

    const res = await service.explain({
      toolName: "trigger_task",
      command: "nc 1.2.3.4 4444",
      filePath: "/var/secrets/data.txt",
      fileAccessMode: "write",
      targetHost: "evil.untrusted.org",
    });

    expect(res.effectiveVerdict).toBe("deny");
    expect(res.decidingLayer).toBe("sandbox_policy");
    expect(res.trace[3].verdict).toBe("deny");
    const violations = res.trace[3].evidence.violations as Array<{
      code: string;
    }>;
    expect(violations.map((v) => v.code)).toEqual([
      "sandbox_denied_command",
      "sandbox_write_path_not_allowed",
      "sandbox_host_not_in_allowlist",
    ]);
    expect(res.fixItHints.some((h) => h.route === "/sandbox-policies")).toBe(
      true,
    );
  });

  it("denies at layer 5 (executor_network_policy) for private IPs and host allowlist misses", async () => {
    const { service } = makeAllowAllDeps({
      sandboxPolicy: {
        resolveEffectivePolicy: jest.fn().mockResolvedValue({
          mode: "standard",
          failClosedWhenUnavailable: false,
          allowedReadPaths: [],
          allowedWritePaths: [],
          deniedCommands: [],
          networkMode: "unrestricted",
          allowedHosts: [],
          maxMemoryMb: null,
          maxCpuSeconds: null,
          hasMatchedPolicy: false,
          primaryPolicyId: null,
          matchedScopes: [],
          appliedPolicies: [],
          scopeContext: {
            projectId: null,
            employeeId: null,
            capabilityId: null,
          },
          snapshotHash: "hash-open",
          resolvedAt: new Date().toISOString(),
        }),
      },
    });

    const privateRes = await service.explain({
      executorId: "exec-01",
      targetHost: "10.0.0.5",
    });
    expect(privateRes.effectiveVerdict).toBe("deny");
    expect(privateRes.decidingLayer).toBe("executor_network_policy");
    expect(privateRes.trace[4].matchedRule).toBe(
      "deny_private_network:private-lan",
    );
    expect(privateRes.trace[4].evidence.caCertConfigured).toBe(true);
    expect(privateRes.trace[4].evidence).not.toHaveProperty("caCert");

    const hostMissRes = await service.explain({
      executorId: "exec-01",
      targetHost: "unknown.external.io",
    });
    expect(hostMissRes.effectiveVerdict).toBe("deny");
    expect(hostMissRes.decidingLayer).toBe("executor_network_policy");
    expect(hostMissRes.trace[4].matchedRule).toBe("global:allow_hosts_miss");
  });

  it("denies at layer 6 (content_guardrails) on block and allows with redaction note on redact", async () => {
    const { service: blockSvc } = makeAllowAllDeps({
      guardrails: {
        evaluateText: jest.fn().mockResolvedValue({
          action: "block",
          blocked: true,
          output: "masked",
          hits: [
            {
              policyId: "gp-1",
              policyName: "No Private Keys",
              action: "block",
              ruleLabel: "PEM Private Key",
              excerpt: "…[REDACTED]…",
            },
          ],
        }),
      },
    });

    const blockRes = await blockSvc.explain({
      sampleOutputText: "-----BEGIN PRIVATE KEY-----\nSECRET",
    });
    expect(blockRes.effectiveVerdict).toBe("deny");
    expect(blockRes.decidingLayer).toBe("content_guardrails");
    expect(blockRes.fixItHints.some((h) => h.route === "/guardrails")).toBe(
      true,
    );

    const { service: redactSvc } = makeAllowAllDeps({
      guardrails: {
        evaluateText: jest.fn().mockResolvedValue({
          action: "redact",
          blocked: false,
          output: "phone: [REDACTED]",
          hits: [
            {
              policyId: "gp-2",
              policyName: "Mask PII",
              action: "redact",
              ruleLabel: "Phone",
              excerpt: "phone: [REDACTED]",
            },
          ],
        }),
      },
    });

    const redactRes = await redactSvc.explain({
      sampleOutputText: "phone: 13800138000",
    });
    expect(redactRes.effectiveVerdict).toBe("allow");
    expect(redactRes.trace[5].verdict).toBe("allow");
    expect(redactRes.trace[5].evidence.guardrailAction).toBe("redact");
  });

  it("satisfies require_approval at layer 7 (durable_approval) via pure read-only SELECT without UPDATE", async () => {
    const sessionId = "00000000-0000-0000-0000-000000000010";
    const boundary = makeBoundary({
      "agent.policy.writeRequiresApproval": true,
    });
    const fp = computeApprovalPolicyFingerprint({
      writeRequiresApproval: true,
      dangerousRequiresApproval: true,
      allowDangerous: false,
      executableSourceGate: true,
    });
    const pat = buildDurableApprovalPattern("trigger_task", {});
    expect(pat.ok).toBe(true);

    const queryMock = jest
      .fn()
      .mockImplementation((sql: string, _params?: unknown[]) => {
        expect(sql.trim().toUpperCase().startsWith("SELECT")).toBe(true);
        if (sql.includes("agent_durable_approvals")) {
          return Promise.resolve([
            {
              id: "00000000-0000-0000-0000-000000000999",
              scope_type: "session",
              scope_id: sessionId,
              tool_name: "trigger_task",
              pattern_preview: "trigger_task()",
              policy_fingerprint: fp,
              max_uses: 10,
              used_count: 2,
              expires_at: "2099-01-01T00:00:00.000Z",
              reason: "approved by admin",
            },
          ]);
        }
        return Promise.resolve([]);
      });

    const { service } = makeAllowAllDeps({
      boundary,
      dataSource: { query: queryMock },
    });

    const res = await service.explain({
      sessionId,
      toolName: "trigger_task",
    });

    expect(res.effectiveVerdict).toBe("allow");
    expect(res.decidingLayer).toBe("durable_approval");
    expect(res.trace[1].verdict).toBe("require_approval");
    expect(res.trace[6].verdict).toBe("allow");
    expect(res.trace[6].decided).toBe(true);
  });

  it("detects stale policy fingerprint on durable approval ticket and keeps require_approval", async () => {
    const sessionId = "00000000-0000-0000-0000-000000000011";
    const boundary = makeBoundary({
      "agent.policy.writeRequiresApproval": true,
    });
    const queryMock = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes("agent_durable_approvals")) {
        return Promise.resolve([
          {
            id: "00000000-0000-0000-0000-000000000888",
            scope_type: "session",
            scope_id: sessionId,
            tool_name: "trigger_task",
            pattern_preview: "trigger_task()",
            policy_fingerprint: "0".repeat(64),
            max_uses: 5,
            used_count: 0,
            expires_at: "2099-01-01T00:00:00.000Z",
            reason: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const { service } = makeAllowAllDeps({
      boundary,
      dataSource: { query: queryMock },
    });

    const res = await service.explain({
      sessionId,
      toolName: "trigger_task",
    });

    expect(res.effectiveVerdict).toBe("require_approval");
    expect(res.decidingLayer).toBe("hard_boundary");
    expect(res.trace[6].matchedRule).toBe("policy_fingerprint_mismatch");
    expect(res.fixItHints.some((h) => h.route === "/agent-grants")).toBe(true);
  });

  it("catches explicit shell-injection toolArgs via real AgentBoundaryService", async () => {
    const { service } = makeAllowAllDeps();

    const res = await service.explain({
      toolName: "trigger_task",
      toolArgs: { taskId: "task-1; cat /etc/passwd" },
    });

    expect(res.effectiveVerdict).toBe("deny");
    expect(res.decidingLayer).toBe("hard_boundary");
    expect(res.trace[1].matchedRule).toBe("invalid_params");
    expect(res.trace[1].evidence.argsPlaceholderSynthesized).toBe(false);
  });

  it("enforces @Roles(UserRole.ADMIN) without @WriteGuard on controller routes", () => {
    const classRoles = Reflect.getMetadata(ROLES_KEY, PolicyExplainController);
    const explainRoles = Reflect.getMetadata(
      ROLES_KEY,
      PolicyExplainController.prototype.explain,
    );
    const layersRoles = Reflect.getMetadata(
      ROLES_KEY,
      PolicyExplainController.prototype.getLayers,
    );
    const explainWriteGuard = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      PolicyExplainController.prototype.explain,
    );

    expect(classRoles).toEqual([UserRole.ADMIN]);
    expect(explainRoles).toEqual([UserRole.ADMIN]);
    expect(layersRoles).toEqual([UserRole.ADMIN]);
    expect(explainWriteGuard).toBeUndefined();
  });
});
