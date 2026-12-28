// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1009 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { BadRequestException, HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AuditLogPayload, AuditService } from "../../audit.service";
import { ComplianceExportController } from "../compliance-export.controller";
import { ComplianceExportService } from "../compliance-export.service";
import {
  COMPLIANCE_CHAIN_GENESIS,
  COMPLIANCE_EXPORT_AUDIT_ACTION,
  type AgentApprovalRawRow,
  type ApprovalAutoPolicyRawRow,
  type AuditLogRawRow,
  type ComplianceEvidenceRecordInput,
} from "../compliance-export.types";
import {
  EMPTY_CHAIN_HEAD_SHA256,
  canonicalJson,
  classifyControlPillar,
  computeAuditEvidenceChain,
  sha256Hex,
  verifyAuditEvidenceChain,
} from "../compliance-export.util";
import {
  GenerateComplianceExportDto,
  VerifyComplianceBundleDto,
} from "../dto/compliance-export.dto";

const FIXED_NOW = new Date("2026-12-27T12:00:00.000Z");

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "sec-admin",
  email: "sec-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const VALID_DIGEST_64 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeSampleAuditRows(): AuditLogRawRow[] {
  return [
    {
      id: 101,
      userId: 1,
      username: "alice",
      action: "permission_rules.update",
      resource: "permission_rule",
      resourceId: "rule-1",
      detail: {
        reason: "tighten shell access",
        apiKey: "sk-proj-supersecretkeyvalue1234567890",
      },
      ip: "10.0.0.5",
      result: "success",
      createdAt: "2026-12-20T08:00:00.000Z",
    },
    {
      id: 102,
      userId: 2,
      username: "bob",
      action: "guardrails.inbound_blocked",
      resource: "guardrail",
      resourceId: "gr-9",
      detail: {
        reason:
          "blocked Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      },
      ip: "10.0.0.6",
      result: "failure",
      createdAt: "2026-12-21T09:30:00.000Z",
    },
    {
      id: 103,
      userId: 1,
      username: "alice",
      action: "env_promotion.bundle.apply",
      resource: "env_promotion",
      resourceId: "promo-42",
      detail: {
        targetEnv: "production",
        dsn: "postgres://admin:TopSecretPass99@db.internal:5432/acf",
      },
      ip: "10.0.0.5",
      result: "success",
      createdAt: "2026-12-22T10:15:00.000Z",
    },
    {
      id: 104,
      userId: 3,
      username: "carol",
      action: "saved_view.create",
      resource: "saved_view",
      resourceId: "view-1",
      detail: { name: "my dashboard" },
      ip: "10.0.0.7",
      result: "success",
      createdAt: "2026-12-22T11:00:00.000Z",
    },
  ];
}

function makeSampleApprovalRows(): AgentApprovalRawRow[] {
  return [
    {
      id: "11111111-1111-4111-8111-111111111111",
      approvalKey: "apr-sess1-abcd1234",
      sessionId: "22222222-2222-4222-8222-222222222222",
      toolName: "task_trigger",
      reason: "Triggered with password=MyDbPassword123! on prod job",
      argsDigest: VALID_DIGEST_64,
      status: "granted",
      scope: "once",
      policyFingerprint: VALID_DIGEST_64,
      decidedBy: "sec-admin",
      decidedAt: "2026-12-23T14:00:00.000Z",
      consumedAt: "2026-12-23T14:01:00.000Z",
      revokedAt: null,
      revokedBy: null,
      requiredApprovers: 2,
      cosignStatus: "complete",
      createdAt: "2026-12-23T13:55:00.000Z",
    },
  ];
}

function makeSampleAutoPolicyRows(): ApprovalAutoPolicyRawRow[] {
  return [
    {
      id: "33333333-3333-4333-8333-333333333333",
      name: "Read-only diagnostics auto-approve",
      description: "Allows low-risk read-only checks",
      enabled: true,
      priority: 10,
      scopeType: "global",
      scopeId: null,
      matchConditions: {
        toolPatterns: ["read_*"],
        maxRiskLevel: "low",
        readOnlyOnly: true,
      },
      action: "auto_approve",
      guardrails: {
        maxPerHour: 30,
        maxPerSession: 10,
        tripOnConsecutiveErrors: 3,
      },
      breakerTripped: false,
      breakerTrippedReason: null,
      expiresAt: null,
      createdBy: 1,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-24T08:00:00.000Z",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Nightly deployment auto-policy",
      description: "Tripped breaker policy",
      enabled: true,
      priority: 20,
      scopeType: "project",
      scopeId: "55555555-5555-4555-8555-555555555555",
      matchConditions: {
        toolPatterns: ["deploy_*"],
        maxRiskLevel: "medium",
        readOnlyOnly: false,
      },
      action: "require_cosign",
      guardrails: {
        maxPerHour: 5,
        maxPerSession: 2,
        tripOnConsecutiveErrors: 2,
      },
      breakerTripped: true,
      breakerTrippedReason:
        "consecutive errors with token=ghp_1234567890abcdef1234567890abcdef1234",
      expiresAt: null,
      createdBy: 1,
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-25T16:30:00.000Z",
    },
  ];
}

function makeHarness(options?: {
  auditRows?: AuditLogRawRow[] | Error;
  approvalRows?: AgentApprovalRawRow[] | Error;
  approvalLegacyRows?: AgentApprovalRawRow[];
  autoPolicyRows?: ApprovalAutoPolicyRawRow[] | Error;
  auditFail?: boolean;
}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const auditEntries: AuditLogPayload[] = [];

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('FROM "audit_logs"')) {
        if (options?.auditRows instanceof Error) throw options.auditRows;
        return options?.auditRows ?? makeSampleAuditRows();
      }
      if (sql.includes('FROM "agent_approvals"')) {
        if (
          sql.includes('"cosignStatus"') &&
          options?.approvalRows instanceof Error
        ) {
          throw options.approvalRows;
        }
        if (!sql.includes('"cosignStatus"') && options?.approvalLegacyRows) {
          return options.approvalLegacyRows;
        }
        if (options?.approvalRows instanceof Error) throw options.approvalRows;
        return options?.approvalRows ?? makeSampleApprovalRows();
      }
      if (sql.includes('FROM "approval_auto_policy_rules"')) {
        if (options?.autoPolicyRows instanceof Error) {
          throw options.autoPolicyRows;
        }
        return options?.autoPolicyRows ?? makeSampleAutoPolicyRows();
      }
      return [];
    }),
  } as unknown as DataSource;

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (options?.auditFail) {
        throw new Error("audit table busy");
      }
      auditEntries.push(payload);
    }),
  } as unknown as AuditService;

  const service = new ComplianceExportService(dataSource, auditService);
  const controller = new ComplianceExportController(service);

  return {
    service,
    controller,
    dataSource,
    auditService,
    queries,
    auditEntries,
  };
}

function makePgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe("Tamper-Evident Audit Chain Verifier & Compliance Evidence Bundle Exporter", () => {
  describe("computeAuditEvidenceChain & verifyAuditEvidenceChain", () => {
    const sampleInputs: ComplianceEvidenceRecordInput[] = [
      {
        id: "audit:20",
        source: "audit_logs",
        timestamp: "2026-12-20T10:00:00.000Z",
        pillar: "change_management_and_promotions",
        action: "sop.publish",
        actor: "alice",
        resource: "sop",
        resourceId: "sop-1",
        outcome: "success",
        summary: "Published SOP v2",
        metadata: { version: 2, env: "prod" },
      },
      {
        id: "audit:10",
        source: "audit_logs",
        timestamp: "2026-12-20T09:00:00.000Z",
        pillar: "access_and_rbac",
        action: "apikey.create",
        actor: "admin",
        resource: "apikey",
        resourceId: "key-9",
        outcome: "success",
        summary: "Created scoped API key",
        metadata: { b: 2, a: 1 },
      },
      {
        id: "approval:aa",
        source: "agent_approvals",
        timestamp: "2026-12-20T10:00:00.000Z",
        pillar: "human_in_the_loop_approvals",
        action: "agent_approval.granted",
        actor: "sec-admin",
        resource: "agent_approval",
        resourceId: "apr-1",
        outcome: "success",
        summary: "Approved execution",
        metadata: { scope: "once" },
      },
    ];

    it("sorts deterministically by (timestamp ASC, id ASC) and computes exact SHA-256 chain from GENESIS", () => {
      const chainA = computeAuditEvidenceChain(sampleInputs);
      const chainB = computeAuditEvidenceChain([...sampleInputs].reverse());

      expect(chainA.chainHeadSha256).toBe(chainB.chainHeadSha256);
      expect(chainA.records.map((r) => r.id)).toEqual([
        "audit:10",
        "approval:aa", // same timestamp as audit:20, but "approval:aa" < "audit:20"
        "audit:20",
      ]);

      // Verify exact cryptographic link formula: H_i = sha256(H_{i-1} + '|' + canonicalJson(record_i))
      expect(chainA.records[0].prevHash).toBe(COMPLIANCE_CHAIN_GENESIS);
      const {
        sequence: _s0,
        prevHash: _p0,
        entryHash: h0,
        ...payload0
      } = chainA.records[0];
      expect(h0).toBe(
        sha256Hex(`${COMPLIANCE_CHAIN_GENESIS}|${canonicalJson(payload0)}`),
      );

      expect(chainA.records[1].prevHash).toBe(h0);
      const {
        sequence: _s1,
        prevHash: _p1,
        entryHash: h1,
        ...payload1
      } = chainA.records[1];
      expect(h1).toBe(sha256Hex(`${h0}|${canonicalJson(payload1)}`));

      expect(chainA.chainHeadSha256).toBe(chainA.records[2].entryHash);

      const verification = verifyAuditEvidenceChain({
        chainHeadSha256: chainA.chainHeadSha256,
        records: chainA.records,
      });
      expect(verification.valid).toBe(true);
      expect(verification.verifiedCount).toBe(3);
      expect(verification.firstMismatchIndex).toBeUndefined();
    });

    it("handles empty chain deterministically and detects empty-head tampering", () => {
      const empty = computeAuditEvidenceChain([]);
      expect(empty.chainHeadSha256).toBe(EMPTY_CHAIN_HEAD_SHA256);
      expect(empty.records).toEqual([]);

      expect(
        verifyAuditEvidenceChain({
          chainHeadSha256: empty.chainHeadSha256,
          records: [],
        }).valid,
      ).toBe(true);

      const badEmpty = verifyAuditEvidenceChain({
        chainHeadSha256: "f".repeat(64),
        records: [],
      });
      expect(badEmpty.valid).toBe(false);
      expect(badEmpty.reason).toBe("chain_head_mismatch");
    });

    it("detects an altered record payload with exact firstMismatchIndex and hashes", () => {
      const chain = computeAuditEvidenceChain(sampleInputs);
      const tampered = chain.records.map((rec, idx) =>
        idx === 1 ? { ...rec, actor: "attacker" } : { ...rec },
      );

      const res = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: tampered,
      });
      expect(res.valid).toBe(false);
      expect(res.verifiedCount).toBe(1);
      expect(res.firstMismatchIndex).toBe(1);
      expect(res.reason).toBe("entry_hash_mismatch");
      expect(res.actualHash).toBe(chain.records[1].entryHash);
      expect(res.expectedHash).not.toBe(res.actualHash);
    });

    it("detects an altered record even if attacker forges its entryHash", () => {
      const chain = computeAuditEvidenceChain(sampleInputs);
      const tampered = chain.records.map((r) => ({ ...r }));
      tampered[0] = {
        ...tampered[0],
        summary: "Forged summary",
      };
      const {
        sequence: _s,
        prevHash: _p,
        entryHash: _e,
        ...payload0
      } = tampered[0];
      tampered[0].entryHash = sha256Hex(
        `${COMPLIANCE_CHAIN_GENESIS}|${canonicalJson(payload0)}`,
      );

      const res = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: tampered,
      });
      expect(res.valid).toBe(false);
      expect(res.firstMismatchIndex).toBe(1);
      expect(res.reason).toBe("prev_hash_mismatch");
    });

    it("detects removed records (first, middle, and last)", () => {
      const chain = computeAuditEvidenceChain(sampleInputs);

      // Delete first record
      const missingFirst = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: chain.records.slice(1),
      });
      expect(missingFirst.valid).toBe(false);
      expect(missingFirst.firstMismatchIndex).toBe(0);
      expect(missingFirst.reason).toBe("prev_hash_mismatch");

      // Delete middle record
      const missingMiddle = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: [chain.records[0], chain.records[2]],
      });
      expect(missingMiddle.valid).toBe(false);
      expect(missingMiddle.firstMismatchIndex).toBe(1);
      expect(missingMiddle.reason).toBe("prev_hash_mismatch");

      // Delete last record
      const missingLast = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: chain.records.slice(0, 2),
      });
      expect(missingLast.valid).toBe(false);
      expect(missingLast.firstMismatchIndex).toBe(2);
      expect(missingLast.reason).toBe("chain_head_mismatch");
      expect(missingLast.expectedHash).toBe(chain.chainHeadSha256);
      expect(missingLast.actualHash).toBe(chain.records[1].entryHash);
    });

    it("detects added/injected records", () => {
      const chain = computeAuditEvidenceChain(sampleInputs);
      const injected = {
        ...chain.records[2],
        id: "audit:999",
        sequence: 3,
        prevHash: chain.chainHeadSha256,
        timestamp: "2026-12-20T11:00:00.000Z",
      };
      const {
        sequence: _s,
        prevHash: _p,
        entryHash: _e,
        ...injectedPayload
      } = injected;
      injected.entryHash = sha256Hex(
        `${chain.chainHeadSha256}|${canonicalJson(injectedPayload)}`,
      );

      const res = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: [...chain.records, injected],
      });
      expect(res.valid).toBe(false);
      expect(res.reason).toBe("chain_head_mismatch");
    });

    it("detects reordered records (both with hashes and with hashes stripped)", () => {
      const chain = computeAuditEvidenceChain(sampleInputs);

      const swappedWithHashes = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: [chain.records[1], chain.records[0], chain.records[2]],
      });
      expect(swappedWithHashes.valid).toBe(false);
      expect(swappedWithHashes.firstMismatchIndex).toBe(0);

      // Even if an attacker strips sequence/prevHash/entryHash before swapping
      const strippedSwapped = [
        chain.records[1],
        chain.records[0],
        chain.records[2],
      ].map(({ sequence: _s, prevHash: _p, entryHash: _e, ...rest }) => rest);
      const resStripped = verifyAuditEvidenceChain({
        chainHeadSha256: chain.chainHeadSha256,
        records: strippedSwapped,
      });
      expect(resStripped.valid).toBe(false);
      expect(resStripped.reason).toBe("out_of_order");
      expect(resStripped.firstMismatchIndex).toBe(1);
    });
  });

  describe("4 enterprise control pillars classification", () => {
    it("classifies representative AutoCodeFlow actions across all 4 control pillars", () => {
      // 1. access_and_rbac
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "permission_rules.update",
        }),
      ).toBe("access_and_rbac");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "apikey.create",
        }),
      ).toBe("access_and_rbac");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "member.grant",
        }),
      ).toBe("access_and_rbac");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "employee.grant.revoke",
        }),
      ).toBe("access_and_rbac");

      // 2. human_in_the_loop_approvals
      expect(
        classifyControlPillar({
          source: "agent_approvals",
          action: "agent_approval.denied",
        }),
      ).toBe("human_in_the_loop_approvals");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "workbench.approval_decided",
        }),
      ).toBe("human_in_the_loop_approvals");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "decision.escalate",
        }),
      ).toBe("human_in_the_loop_approvals");
      expect(
        classifyControlPillar({
          source: "approval_auto_policy_rules",
          action: "auto_approve",
          breakerTripped: false,
        }),
      ).toBe("human_in_the_loop_approvals");

      // 3. high_risk_blocks_and_guardrails
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "guardrails.inbound_blocked",
        }),
      ).toBe("high_risk_blocks_and_guardrails");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "task.killExecution",
        }),
      ).toBe("high_risk_blocks_and_guardrails");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "approval_auto_policy.breaker_tripped",
        }),
      ).toBe("high_risk_blocks_and_guardrails");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "node.surface.approve",
        }),
      ).toBe("high_risk_blocks_and_guardrails");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "node.dispatch.denied",
        }),
      ).toBe("high_risk_blocks_and_guardrails");
      expect(
        classifyControlPillar({
          source: "approval_auto_policy_rules",
          action: "require_cosign",
          breakerTripped: true,
        }),
      ).toBe("high_risk_blocks_and_guardrails");

      // 4. change_management_and_promotions
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "sop.publish",
        }),
      ).toBe("change_management_and_promotions");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "env_promotion.bundle.apply",
        }),
      ).toBe("change_management_and_promotions");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "config.update",
        }),
      ).toBe("change_management_and_promotions");
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "blueprint.publish",
        }),
      ).toBe("change_management_and_promotions");

      // Non-governance noise & self-export excluded
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: "saved_view.create",
        }),
      ).toBeNull();
      expect(
        classifyControlPillar({
          source: "audit_logs",
          action: COMPLIANCE_EXPORT_AUDIT_ACTION,
        }),
      ).toBeNull();
    });
  });

  describe("ComplianceExportService.generate & verify", () => {
    it("generates a scrubbed, verifiable SOC2 JSON dossier across all 4 pillars and writes metadata-only audit log", async () => {
      const { service, auditEntries } = makeHarness();

      const res = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          framework: "soc2",
          format: "json",
        },
        {
          id: ADMIN_USER.id,
          username: ADMIN_USER.username,
          role: ADMIN_USER.role,
        },
        FIXED_NOW,
      );

      expect(res.framework).toBe("soc2");
      expect(res.format).toBe("json");
      expect(res.scrubbed).toBe(true);
      expect(res.recordCount).toBe(6); // 3 classified audit logs + 1 approval + 2 auto policies (saved_view skipped)
      expect(res.controlSummary.unclassifiedCount).toBe(1);
      expect(res.controlSummary.access_and_rbac.count).toBe(1);
      expect(res.controlSummary.access_and_rbac.controlRefs).toContain("CC6.1");
      expect(res.controlSummary.human_in_the_loop_approvals.count).toBe(2);
      expect(res.controlSummary.high_risk_blocks_and_guardrails.count).toBe(2);
      expect(res.controlSummary.change_management_and_promotions.count).toBe(1);
      expect(res.degradedSources).toEqual([]);

      // Every record is stamped scrubbed: true and NO plaintext secrets remain anywhere
      for (const rec of res.bundle.records) {
        expect(rec.scrubbed).toBe(true);
      }
      expect(res.content).not.toContain("sk-proj-supersecretkeyvalue");
      expect(res.content).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
      expect(res.content).not.toContain("TopSecretPass99");
      expect(res.content).not.toContain("MyDbPassword123!");
      expect(res.content).not.toContain("ghp_1234567890abcdef");
      expect(res.content).toContain("[REDACTED");

      // Safe SHA-256 digests on known digest columns are preserved for reconciliation
      const approvalRecord = res.bundle.records.find(
        (r) => r.source === "agent_approvals",
      );
      expect(approvalRecord?.metadata.argsDigest).toBe(VALID_DIGEST_64);
      expect(approvalRecord?.metadata.policyFingerprint).toBe(VALID_DIGEST_64);

      // Verbatim round-trip verification of exported JSON content
      const parsedBundle = JSON.parse(res.content) as VerifyComplianceBundleDto;
      const verified = service.verify(parsedBundle);
      expect(verified.valid).toBe(true);
      expect(verified.verifiedCount).toBe(6);
      expect(verified.computedChainHeadSha256).toBe(res.chainHeadSha256);

      // Wrapped { bundle } verification also works
      const verifiedWrapped = service.verify({
        bundle: res.bundle as unknown as Record<string, unknown>,
      });
      expect(verifiedWrapped.valid).toBe(true);

      // Metadata-only audit log written with exact action literal and NO dossier content or secrets
      expect(auditEntries).toHaveLength(1);
      expect(auditEntries[0].action).toBe("audit.compliance_bundle.export");
      expect(auditEntries[0].userId).toBe(1);
      expect(auditEntries[0].username).toBe("sec-admin");
      expect(auditEntries[0].detail?.chainHeadSha256).toBe(res.chainHeadSha256);
      expect(auditEntries[0].detail?.recordCount).toBe(6);
      expect(auditEntries[0].detail).not.toHaveProperty("content");
      expect(auditEntries[0].detail).not.toHaveProperty("records");
      expect(JSON.stringify(auditEntries[0].detail)).not.toContain(
        "TopSecretPass99",
      );
    });

    it("renders deterministic ISO-27001 Markdown dossier with scrubbed entries", async () => {
      const { service } = makeHarness();

      const res1 = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          framework: "iso27001",
          format: "markdown",
        },
        undefined,
        FIXED_NOW,
      );
      const res2 = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          framework: "iso27001",
          format: "markdown",
        },
        undefined,
        FIXED_NOW,
      );

      expect(res1.content).toBe(res2.content);
      expect(res1.mimeType).toBe("text/markdown");
      expect(res1.filename).toMatch(/^compliance-evidence-iso27001-.*\.md$/);
      expect(res1.content).toContain(
        "ISO/IEC 27001:2022 Governance Evidence Dossier",
      );
      expect(res1.content).toContain(res1.chainHeadSha256);
      expect(res1.content).toContain("A.5.15");
      expect(res1.content).toContain("A.8.32");
      expect(res1.content).not.toContain("sk-proj-supersecretkeyvalue");
      expect(res1.content).not.toContain("MyDbPassword123!");
    });

    it("supports domains filtering by pillar key and audit domain prefix", async () => {
      const { service } = makeHarness();

      const pillarFiltered = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          domains: ["access_and_rbac"],
        },
        undefined,
        FIXED_NOW,
      );
      expect(pillarFiltered.recordCount).toBe(1);
      expect(pillarFiltered.bundle.records[0].pillar).toBe("access_and_rbac");

      const domainFiltered = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          domains: ["env_promotion"],
        },
        undefined,
        FIXED_NOW,
      );
      expect(domainFiltered.recordCount).toBe(1);
      expect(domainFiltered.bundle.records[0].action).toBe(
        "env_promotion.bundle.apply",
      );
    });

    it("enforces bounded 1..90 day window cap and max 2000 record limit", async () => {
      const { service } = makeHarness();

      // > 90 days rejected
      await expect(
        service.generate(
          {
            from: "2026-09-20T00:00:00.000Z",
            to: "2026-12-27T00:00:00.000Z",
          },
          undefined,
          FIXED_NOW,
        ),
      ).rejects.toThrow(BadRequestException);

      // Verify structured errorCode on rejected window
      try {
        await service.generate(
          {
            from: "2026-09-20T00:00:00.000Z",
            to: "2026-12-27T00:00:00.000Z",
          },
          undefined,
          FIXED_NOW,
        );
        fail("expected BadRequestException");
      } catch (err) {
        expect(err).toBeInstanceOf(BadRequestException);
        const body = (err as BadRequestException).getResponse() as {
          errorCode?: string;
        };
        expect(body.errorCode).toBe("VALIDATION_FAILED");
      }

      // days = 0 or days = 91 rejected
      await expect(
        service.generate({ days: 0 }, undefined, FIXED_NOW),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.generate({ days: 91 }, undefined, FIXED_NOW),
      ).rejects.toThrow(BadRequestException);

      // from >= to rejected
      await expect(
        service.generate(
          {
            from: "2026-12-27T00:00:00.000Z",
            to: "2026-12-26T00:00:00.000Z",
          },
          undefined,
          FIXED_NOW,
        ),
      ).rejects.toThrow(BadRequestException);

      // limit > 2000 or < 1 rejected
      await expect(
        service.generate({ days: 7, limit: 2001 }, undefined, FIXED_NOW),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.generate({ days: 7, limit: 0 }, undefined, FIXED_NOW),
      ).rejects.toThrow(BadRequestException);

      // Exact 90-day window accepted
      const ninetyDays = await service.generate(
        { days: 90 },
        undefined,
        FIXED_NOW,
      );
      expect(ninetyDays.windowDays).toBe(90);

      // Explicit limit caps results and sets truncated: true
      const capped = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          limit: 2,
        },
        undefined,
        FIXED_NOW,
      );
      expect(capped.recordCount).toBe(2);
      expect(capped.truncated).toBe(true);
    });

    it("sets bundle.truncated=true when auditRead hits fetchCap even if domain filter matches fewer than limit rows", async () => {
      // With limit=10, auditFetchCap = Math.min(10 + 500, 4001) = 510.
      // Provide 510 audit rows where only 1 matches `access_and_rbac` and 509 do not.
      const limit = 10;
      const auditFetchCap = limit + 500;
      const denseAuditRows: AuditLogRawRow[] = [
        {
          id: 1,
          userId: 1,
          username: "alice",
          action: "permission_rules.update",
          resource: "permission_rule",
          resourceId: "rule-1",
          detail: { reason: "matched domain" },
          ip: "10.0.0.1",
          result: "success",
          createdAt: "2026-12-20T08:00:00.000Z",
        },
      ];
      for (let i = 2; i <= auditFetchCap; i += 1) {
        denseAuditRows.push({
          id: i,
          userId: 2,
          username: "bob",
          action: "env_promotion.bundle.apply",
          resource: "env_promotion",
          resourceId: `promo-${i}`,
          detail: { targetEnv: "staging" },
          ip: "10.0.0.2",
          result: "success",
          createdAt: "2026-12-21T08:00:00.000Z",
        });
      }

      const { service } = makeHarness({
        auditRows: denseAuditRows,
        approvalRows: [],
        autoPolicyRows: [],
      });

      const res = await service.generate(
        {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
          domains: ["access_and_rbac"],
          limit,
        },
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(res.recordCount).toBe(1);
      expect(res.recordCount).toBeLessThan(limit);
      expect(res.truncated).toBe(true);
      expect(res.bundle.truncated).toBe(true);
    });

    it("degrades fail-open on missing optional tables (PG 42P01) and handles legacy agent_approvals (PG 42703)", async () => {
      const { service } = makeHarness({
        approvalRows: makePgError(
          "42P01",
          'relation "agent_approvals" does not exist',
        ),
        autoPolicyRows: makePgError(
          "42P01",
          'relation "approval_auto_policy_rules" does not exist',
        ),
      });

      const res = await service.generate(
        { days: 30, framework: "general", format: "json" },
        undefined,
        FIXED_NOW,
      );

      expect(res.recordCount).toBe(3); // audit_logs still exported
      expect(res.degradedSources).toEqual([
        "agent_approvals",
        "approval_auto_policy_rules",
      ]);
      expect(
        service.verify({
          chainHeadSha256: res.chainHeadSha256,
          records: res.bundle.records as unknown as Record<string, unknown>[],
        }).valid,
      ).toBe(true);

      // Legacy agent_approvals schema missing cosignStatus (PG 42703) falls back cleanly
      const legacyHarness = makeHarness({
        approvalRows: makePgError(
          "42703",
          'column "cosignStatus" does not exist',
        ),
        approvalLegacyRows: [
          {
            id: "99999999-9999-4999-8999-999999999999",
            approvalKey: "apr-legacy-1",
            sessionId: "88888888-8888-4888-8888-888888888888",
            toolName: "shell_exec",
            reason: "legacy approval",
            status: "denied",
            decidedBy: "admin",
            decidedAt: "2026-12-24T12:00:00.000Z",
            createdAt: "2026-12-24T11:55:00.000Z",
          },
        ],
      });
      const legacyRes = await legacyHarness.service.generate(
        { days: 30 },
        undefined,
        FIXED_NOW,
      );
      expect(legacyRes.degradedSources).toEqual([]);
      expect(
        legacyRes.bundle.records.some(
          (r) => r.id === "approval:99999999-9999-4999-8999-999999999999",
        ),
      ).toBe(true);
    });

    it("fails open if AuditService.log throws without aborting compliance export", async () => {
      const { service } = makeHarness({ auditFail: true });
      const res = await service.generate({ days: 7 }, ADMIN_USER, FIXED_NOW);
      expect(res.recordCount).toBeGreaterThan(0);
      expect(res.chainHeadSha256).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("Controller ADMIN-only authz & DTO validation", () => {
    it("declares class-level JwtAuthGuard + ADMIN-only @Roles, NO @WriteGuard, NO @Public, HTTP 200 on both POST routes", () => {
      const classPath = Reflect.getMetadata(
        PATH_METADATA,
        ComplianceExportController,
      );
      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        ComplianceExportController,
      ) as unknown[];
      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        ComplianceExportController,
      ) as UserRole[];
      const classPublic = Reflect.getMetadata(
        IS_PUBLIC_KEY,
        ComplianceExportController,
      );

      expect(classPath).toBe("audit/compliance-export");
      expect(classGuards).toEqual([JwtAuthGuard]);
      expect(classRoles).toEqual([UserRole.ADMIN]);
      expect(classPublic).toBeUndefined();

      for (const [handlerName, expectedPath] of [
        ["generate", "generate"],
        ["verify", "verify"],
      ] as const) {
        const handler = ComplianceExportController.prototype[handlerName];
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(expectedPath);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
          RequestMethod.POST,
        );
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(
          HttpStatus.OK,
        );
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
        expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      }
    });

    it("validates GenerateComplianceExportDto & VerifyComplianceBundleDto under strict forbidNonWhitelisted", async () => {
      const validGen = plainToInstance(GenerateComplianceExportDto, {
        framework: "ISO-27001",
        format: "Markdown",
        days: 30,
        domains: "access_and_rbac, apikey",
        limit: 500,
      });
      expect(validGen.framework).toBe("iso27001");
      expect(validGen.format).toBe("markdown");
      expect(validGen.domains).toEqual(["access_and_rbac", "apikey"]);
      expect(
        await validate(validGen, {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).toHaveLength(0);

      const invalidGen = plainToInstance(GenerateComplianceExportDto, {
        days: 91,
        limit: 5000,
        framework: "hipaa",
      });
      const genErrors = await validate(invalidGen, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(genErrors.length).toBeGreaterThanOrEqual(3);

      // Full exported bundle JSON passes forbidNonWhitelisted cleanly on /verify
      const { service } = makeHarness();
      const exported = await service.generate(
        { days: 30, framework: "soc2", format: "json" },
        ADMIN_USER,
        FIXED_NOW,
      );
      const verifyDto = plainToInstance(
        VerifyComplianceBundleDto,
        JSON.parse(exported.content) as Record<string, unknown>,
      );
      expect(
        await validate(verifyDto, {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).toHaveLength(0);
    });
    it("delegates controller.generate and controller.verify cleanly and rejects malformed verify payloads", async () => {
      const { controller, auditEntries } = makeHarness();

      const generated = await controller.generate(
        { days: 7, framework: "soc2", format: "json" },
        ADMIN_USER,
      );
      expect(generated.recordCount).toBeGreaterThan(0);
      expect(auditEntries).toHaveLength(1);
      expect(auditEntries[0].action).toBe("audit.compliance_bundle.export");
      expect(auditEntries[0].username).toBe("sec-admin");

      const verified = controller.verify({
        chainHeadSha256: generated.chainHeadSha256,
        records: generated.bundle.records as unknown as Record<
          string,
          unknown
        >[],
      });
      expect(verified.valid).toBe(true);

      expect(() =>
        controller.verify({ chainHeadSha256: "", records: [] }),
      ).toThrow(BadRequestException);
      expect(() =>
        controller.verify({
          chainHeadSha256: generated.chainHeadSha256,
          records: "not-an-array" as unknown as Record<string, unknown>[],
        }),
      ).toThrow(BadRequestException);
    });
  });
});
