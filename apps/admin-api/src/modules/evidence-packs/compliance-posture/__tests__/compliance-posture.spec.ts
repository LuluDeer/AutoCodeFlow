import "reflect-metadata";
import { createHash } from "node:crypto";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import type { Response } from "express";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { CompliancePostureController } from "../compliance-posture.controller";
import { CompliancePostureService } from "../compliance-posture.service";
import { COMPLIANCE_CONTROL_IDS } from "../dto/compliance-posture.dto";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

type QueryResponder = (sql: string, params?: unknown[]) => Promise<unknown[]>;

function createHealthyResponder(): QueryResponder {
  return async (sql: string) => {
    if (sql.includes('FROM "sandbox_policies"')) {
      return [
        {
          totalPolicies: 3,
          enabledPolicies: 3,
          globalActivePolicies: 1,
          globalStrictPolicies: 1,
          failClosedPolicies: 3,
          disabledModePolicies: 0,
          unrestrictedNetPolicies: 0,
          coveredProjects: 2,
          coveredEmployees: 4,
        },
      ];
    }
    if (sql.includes('FROM "employee" e')) {
      return [
        {
          publishedEmployees: 4,
          employeesWithApprovalPolicy: 4,
        },
      ];
    }
    if (sql.includes('FROM "employee"')) {
      return [{ publishedEmployees: 4 }];
    }
    if (sql.includes('FROM "projects"')) {
      return [{ totalProjects: 2 }];
    }
    if (sql.includes('FROM "guardrail_policies"')) {
      return [
        {
          totalPolicies: 4,
          enabledPolicies: 4,
          outboundEnabledPolicies: 2,
          enforcingOutboundPolicies: 2,
          inboundEnabledPolicies: 2,
          builtinEnabledPolicies: 2,
        },
      ];
    }
    if (sql.includes('FROM "guardrail_hits"')) {
      return [{ hits30d: 18, outboundHits30d: 7, blockedHits30d: 5 }];
    }
    if (sql.includes('FROM "system_configs"') && sql.includes("LIMIT 1")) {
      return [{ value: "false" }];
    }
    if (sql.includes('FROM "system_configs"')) {
      return [
        { key: "agent.policy.allowDangerous", value: "false" },
        { key: "agent.policy.dangerousRequiresApproval", value: "true" },
        { key: "agent.policy.executableSourceGate", value: "true" },
        { key: "agent.policy.writeRequiresApproval", value: "true" },
      ];
    }
    if (sql.includes('FROM "user_credentials"')) {
      return [
        {
          activeCredentials: 6,
          expiredCredentials: 0,
          expiringCredentials: 0,
          refreshFailedCredentials: 0,
        },
      ];
    }
    if (sql.includes('FROM "api_keys" k')) {
      return [{ activeApiKeys: 5, cappedApiKeys: 5 }];
    }
    if (sql.includes('FROM "api_keys"')) {
      return [{ activeApiKeys: 5, expiredApiKeys: 0, expiringApiKeys: 0 }];
    }
    if (sql.includes('FROM "mcp_client_servers"')) {
      return [
        {
          totalServers: 2,
          enabledServers: 2,
          connectedServers: 2,
          errorServers: 0,
          disconnectedServers: 0,
          authRequiredServers: 0,
          staleProbeServers: 0,
          driftedServers: 0,
          privateNetworkServers: 0,
        },
      ];
    }
    if (sql.includes('FROM "budget_alert_rules"')) {
      return [
        { totalAlertRules: 2, enabledAlertRules: 2, globalAlertRules: 1 },
      ];
    }
    if (sql.includes('FROM "budget_allocation"')) {
      return [{ activeAllocations: 3 }];
    }
    if (sql.includes('FROM "approval_sla_rules"')) {
      return [{ totalSlaRules: 2, enabledSlaRules: 2, allSourceSlaRules: 1 }];
    }
    if (sql.includes('FROM "agent_approvals"')) {
      return [{ pendingApprovals: 1, stalePendingApprovals: 0 }];
    }
    if (sql.includes('FROM "runtime_kill_switches"')) {
      return [
        {
          totalRows: 1,
          globalRows: 1,
          globalPausedCount: 0,
          projectPausedCount: 0,
          lastUpdatedAt: "2026-12-20T08:00:00.000Z",
        },
      ];
    }
    if (sql.includes('FROM "agent_tool_permission_rules"')) {
      return [
        {
          enabledRules: 3,
          denyRules: 2,
          askRules: 1,
          allowRules: 0,
          globalWildcardAllowRules: 0,
        },
      ];
    }
    if (sql.includes('FROM "retention_policies"')) {
      return [
        {
          totalPolicies: 4,
          enabledPolicies: 4,
          compliantRetentionPolicies: 4,
          minRetentionDays: 90,
        },
      ];
    }
    if (sql.includes('FROM "legal_holds"')) {
      return [{ activeLegalHolds: 1 }];
    }
    if (sql.includes('FROM "audit_logs"')) {
      return [{ auditLogs30d: 120, hashedAuditLogs30d: 120 }];
    }
    if (sql.includes('FROM "evidence_packs"')) {
      return [{ totalPacks: 3, sealedPacks: 2, recentPacks90d: 2 }];
    }
    throw new Error(`Unexpected SQL in test harness: ${sql}`);
  };
}

function createService(responder: QueryResponder) {
  const queryMock = jest.fn(responder);
  const dataSource = { query: queryMock } as unknown as DataSource;
  const service = new CompliancePostureService(dataSource);
  return { service, queryMock };
}

describe("CompliancePostureService", () => {
  it("computes full 100/A audit-ready posture with verifiable Markdown SHA-256 and read-only zero-secret SQL", async () => {
    const { service, queryMock } = createService(createHealthyResponder());

    const report = await service.evaluatePosture({}, FIXED_NOW);

    expect(report.generatedAt).toBe(FIXED_NOW.toISOString());
    expect(report.overallScore).toBe(100);
    expect(report.grade).toBe("A");
    expect(report.auditReady).toBe(true);
    expect(report.controls).toHaveLength(COMPLIANCE_CONTROL_IDS.length);
    expect(report.summary.totalControls).toBe(10);
    expect(report.summary.passCount).toBe(10);
    expect(report.summary.warnCount).toBe(0);
    expect(report.summary.failCount).toBe(0);
    expect(report.summary.degradedCount).toBe(0);
    expect(report.summary.maxPossibleScore).toBe(100);
    expect(report.summary.earnedScore).toBe(100);
    expect(report.summary.topRisks).toEqual([]);

    expect(report.markdownReport).toBeTruthy();
    expect(report.markdownReport).toContain("# 企业治理合规态势与审计就绪报告");
    expect(report.markdownReport).toContain("100 / 100");
    expect(report.markdownReport).toContain("A 级（审计就绪）");
    for (const ctrl of report.controls) {
      expect(report.markdownReport).toContain(ctrl.title);
    }
    const expectedSha = createHash("sha256")
      .update(report.markdownReport ?? "", "utf8")
      .digest("hex");
    expect(report.reportSha256).toBe(expectedSha);

    // 全部查询均为只读 SELECT 且绝不触碰凭据密文/哈希列
    for (const call of queryMock.mock.calls) {
      const sql = String(call[0]).trim();
      expect(sql.toUpperCase().startsWith("SELECT")).toBe(true);
      expect(sql).not.toMatch(/payloadEnc|keyHash|bearerToken/i);
    }
  });

  it("scores critical governance gaps as grade D with auditReady=false and prioritized topRisks", async () => {
    const { service } = createService(async (sql) => {
      if (sql.includes('FROM "sandbox_policies"')) {
        return [
          {
            totalPolicies: 1,
            enabledPolicies: 1,
            globalActivePolicies: 0,
            globalStrictPolicies: 0,
            failClosedPolicies: 0,
            disabledModePolicies: 1,
            unrestrictedNetPolicies: 1,
            coveredProjects: 0,
            coveredEmployees: 0,
          },
        ];
      }
      if (sql.includes('FROM "employee" e')) {
        return [{ publishedEmployees: 5, employeesWithApprovalPolicy: 0 }];
      }
      if (sql.includes('FROM "employee"')) {
        return [{ publishedEmployees: 5 }];
      }
      if (sql.includes('FROM "projects"')) {
        return [{ totalProjects: 3 }];
      }
      if (sql.includes('FROM "guardrail_policies"')) {
        return [
          {
            totalPolicies: 2,
            enabledPolicies: 0,
            outboundEnabledPolicies: 0,
            enforcingOutboundPolicies: 0,
            inboundEnabledPolicies: 0,
            builtinEnabledPolicies: 0,
          },
        ];
      }
      if (sql.includes('FROM "guardrail_hits"')) {
        return [{ hits30d: 0, outboundHits30d: 0, blockedHits30d: 0 }];
      }
      if (sql.includes('FROM "system_configs"') && sql.includes("LIMIT 1")) {
        return [{ value: "true" }];
      }
      if (sql.includes('FROM "system_configs"')) {
        return [
          { key: "agent.policy.allowDangerous", value: "true" },
          { key: "agent.policy.dangerousRequiresApproval", value: "false" },
          { key: "agent.policy.executableSourceGate", value: "false" },
          { key: "agent.policy.writeRequiresApproval", value: "false" },
        ];
      }
      if (sql.includes('FROM "user_credentials"')) {
        return [
          {
            activeCredentials: 4,
            expiredCredentials: 2,
            expiringCredentials: 1,
            refreshFailedCredentials: 1,
          },
        ];
      }
      if (sql.includes('FROM "api_keys" k')) {
        return [{ activeApiKeys: 4, cappedApiKeys: 0 }];
      }
      if (sql.includes('FROM "api_keys"')) {
        return [{ activeApiKeys: 4, expiredApiKeys: 1, expiringApiKeys: 1 }];
      }
      if (sql.includes('FROM "mcp_client_servers"')) {
        return [
          {
            totalServers: 2,
            enabledServers: 2,
            connectedServers: 0,
            errorServers: 2,
            disconnectedServers: 0,
            authRequiredServers: 1,
            staleProbeServers: 2,
            driftedServers: 1,
            privateNetworkServers: 1,
          },
        ];
      }
      if (sql.includes('FROM "budget_alert_rules"')) {
        return [
          { totalAlertRules: 0, enabledAlertRules: 0, globalAlertRules: 0 },
        ];
      }
      if (sql.includes('FROM "budget_allocation"')) {
        return [{ activeAllocations: 0 }];
      }
      if (sql.includes('FROM "approval_sla_rules"')) {
        return [{ totalSlaRules: 0, enabledSlaRules: 0, allSourceSlaRules: 0 }];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [{ pendingApprovals: 8, stalePendingApprovals: 5 }];
      }
      if (sql.includes('FROM "runtime_kill_switches"')) {
        return [
          {
            totalRows: 1,
            globalRows: 1,
            globalPausedCount: 1,
            projectPausedCount: 0,
            lastUpdatedAt: "2026-12-26T11:30:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "agent_tool_permission_rules"')) {
        return [
          {
            enabledRules: 1,
            denyRules: 0,
            askRules: 0,
            allowRules: 1,
            globalWildcardAllowRules: 1,
          },
        ];
      }
      if (sql.includes('FROM "retention_policies"')) {
        return [
          {
            totalPolicies: 0,
            enabledPolicies: 0,
            compliantRetentionPolicies: 0,
            minRetentionDays: 0,
          },
        ];
      }
      if (sql.includes('FROM "legal_holds"')) {
        return [{ activeLegalHolds: 0 }];
      }
      if (sql.includes('FROM "audit_logs"')) {
        return [{ auditLogs30d: 100, hashedAuditLogs30d: 0 }];
      }
      if (sql.includes('FROM "evidence_packs"')) {
        return [{ totalPacks: 0, sealedPacks: 0, recentPacks90d: 0 }];
      }
      return [];
    });

    const report = await service.evaluatePosture({}, FIXED_NOW);

    expect(report.overallScore).toBeLessThan(60);
    expect(report.grade).toBe("D");
    expect(report.auditReady).toBe(false);
    expect(report.summary.failCount).toBeGreaterThanOrEqual(8);
    expect(report.summary.topRisks.length).toBeGreaterThan(0);
    expect(report.summary.topRisks[0]).toContain("[FAIL]");

    const toolGuard = report.controls.find(
      (c) => c.id === "high_risk_tool_boundary_guard",
    );
    expect(toolGuard?.status).toBe("fail");
    expect(toolGuard?.score).toBe(0);

    const killSwitch = report.controls.find(
      (c) => c.id === "kill_switch_readiness",
    );
    expect(killSwitch?.status).toBe("warn");
    expect(killSwitch?.scoreRatio).toBe(50);
  });

  it("fails open via Promise.allSettled when underlying tables fail and scrubs secrets from degradedReason", async () => {
    const healthy = createHealthyResponder();
    const { service } = createService(async (sql, params) => {
      if (sql.includes('FROM "sandbox_policies"')) {
        throw new Error(
          'relation "sandbox_policies" does not exist (Authorization: Bearer sk-live-secret-999999999999)',
        );
      }
      if (sql.includes('FROM "runtime_kill_switches"')) {
        throw new Error("connection pool timeout");
      }
      return healthy(sql, params);
    });

    const report = await service.evaluatePosture({}, FIXED_NOW);

    expect(report.summary.degradedCount).toBe(2);
    expect(report.summary.passCount).toBe(8);
    expect(report.summary.failCount).toBe(0);
    expect(report.overallScore).toBe(80);
    expect(report.grade).toBe("B");
    // 即使总分达到 80，存在 degraded 控制点也不得判定为 auditReady
    expect(report.auditReady).toBe(false);

    const sandbox = report.controls.find(
      (c) => c.id === "sandbox_isolation_coverage",
    );
    expect(sandbox?.status).toBe("degraded");
    expect(sandbox?.score).toBe(0);
    expect(sandbox?.degradedReason).toBeTruthy();
    expect(sandbox?.degradedReason).not.toContain(
      "sk-live-secret-999999999999",
    );
    expect(report.markdownReport).not.toContain("sk-live-secret-999999999999");
    expect(report.markdownReport).toContain("降级 (DEGRADED)");
  });

  it("supports includeMarkdown=false, clamps query bounds, and enforces ADMIN guard metadata on controller", async () => {
    const { service } = createService(createHealthyResponder());

    const compact = await service.evaluatePosture(
      {
        expiringWithinDays: 999,
        staleApprovalHours: 0,
        mcpStaleProbeHours: -5,
        includeMarkdown: false,
      },
      FIXED_NOW,
    );

    expect(compact.parameters).toEqual({
      expiringWithinDays: 90,
      staleApprovalHours: 1,
      mcpStaleProbeHours: 1,
    });
    expect(compact.markdownReport).toBeNull();
    expect(compact.reportSha256).toBeNull();

    // 验证控制器类级鉴权装饰器（JwtAuthGuard + ADMIN 角色）
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      CompliancePostureController,
    );
    const roles = Reflect.getMetadata(ROLES_KEY, CompliancePostureController);
    expect(guards).toContain(JwtAuthGuard);
    expect(roles).toEqual([UserRole.ADMIN]);

    // 验证一键导出端点响应头与正文完整性
    const controller = new CompliancePostureController(service);
    const headers: Record<string, string> = {};
    let sentBody = "";
    const res = {
      setHeader: jest.fn((name: string, value: string) => {
        headers[name] = value;
      }),
      send: jest.fn((body: string) => {
        sentBody = body;
      }),
    } as unknown as Response;

    await controller.exportMarkdown({}, res);

    expect(headers["Content-Type"]).toBe("text/markdown; charset=utf-8");
    expect(headers["Content-Disposition"]).toMatch(
      /^attachment; filename="compliance-posture-\d{8}T\d{6}Z\.md"$/,
    );
    expect(headers["X-Compliance-Score"]).toBe("100");
    expect(headers["X-Compliance-Grade"]).toBe("A");
    expect(headers["X-Compliance-Audit-Ready"]).toBe("true");
    expect(headers["X-Compliance-Sha256"]).toBe(
      createHash("sha256").update(sentBody, "utf8").digest("hex"),
    );
    expect(sentBody).toContain("# 企业治理合规态势与审计就绪报告");
  });
});
