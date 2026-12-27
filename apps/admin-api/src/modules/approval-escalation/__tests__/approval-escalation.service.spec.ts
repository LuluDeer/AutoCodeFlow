// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 928 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "crypto";
import type { DataSource, QueryRunner, Repository } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddApprovalEscalationRules1790000000427 } from "../../../migrations/1790000000427-AddApprovalEscalationRules";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { ApprovalEscalationController } from "../approval-escalation.controller";
import {
  inferApprovalRiskLevel,
  isHourWithinQuietWindow,
  matchesToolPattern,
} from "../approval-escalation.engine";
import { ApprovalEscalationEngineService } from "../approval-escalation.service";
import {
  APPROVAL_ESCALATION_AUDIT_ACTIONS,
  type ApprovalEscalationQuietHours,
  type ApprovalEscalationTier,
} from "../approval-escalation.types";
import {
  CreateApprovalEscalationRuleDto,
  SimulateApprovalEscalationDto,
} from "../dto/approval-escalation.dto";
import { ApprovalEscalationRule } from "../entities/approval-escalation-rule.entity";

const ADMIN_USER: AuthUser = {
  id: 7,
  username: "ops.admin",
  email: "ops.admin@corp.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "dev.alice",
  email: "alice@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const PROD_PROJECT_ID = "11111111-1111-4111-8111-111111111111";

interface PendingDbRow {
  approvalId: string;
  approvalKey?: string;
  toolName: string;
  reason?: string | null;
  preview?: string | null;
  createdAt: Date | string;
  expiresAt?: Date | string | null;
  projectId?: string | null;
}

function createHarness(options?: {
  pendingRows?: PendingDbRow[];
  pendingQueryError?: Error;
  auditShouldThrow?: boolean;
  omitDataSource?: boolean;
}) {
  const store = new Map<string, ApprovalEscalationRule>();
  const auditLogs: AuditLogPayload[] = [];
  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
  let createdTick = 0;

  const ruleRepo = {
    create(partial: Partial<ApprovalEscalationRule>): ApprovalEscalationRule {
      const now = new Date(Date.UTC(2026, 11, 26, 0, 0, createdTick++));
      return {
        id: partial.id ?? randomUUID(),
        name: partial.name ?? "",
        description: partial.description ?? null,
        enabled: partial.enabled ?? true,
        priority: partial.priority ?? 100,
        projectId: partial.projectId ?? null,
        riskLevels: partial.riskLevels ? [...partial.riskLevels] : [],
        toolPattern: partial.toolPattern ?? null,
        tiers: partial.tiers ? partial.tiers.map((t) => ({ ...t })) : [],
        quietHours: partial.quietHours ? { ...partial.quietHours } : null,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async save(
      entity: ApprovalEscalationRule,
    ): Promise<ApprovalEscalationRule> {
      const copy: ApprovalEscalationRule = {
        ...entity,
        riskLevels: [...entity.riskLevels],
        tiers: entity.tiers.map((t) => ({ ...t })),
        quietHours: entity.quietHours ? { ...entity.quietHours } : null,
        updatedAt: new Date(),
      };
      store.set(copy.id, copy);
      return copy;
    },
    async find(opts?: {
      where?: Partial<Pick<ApprovalEscalationRule, "enabled" | "projectId">>;
    }): Promise<ApprovalEscalationRule[]> {
      let rows = Array.from(store.values());
      if (opts?.where?.enabled !== undefined) {
        rows = rows.filter((r) => r.enabled === opts.where?.enabled);
      }
      if (opts?.where?.projectId !== undefined) {
        rows = rows.filter((r) => r.projectId === opts.where?.projectId);
      }
      rows.sort(
        (a, b) =>
          a.priority - b.priority ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      );
      return rows.map((r) => ({
        ...r,
        riskLevels: [...r.riskLevels],
        tiers: r.tiers.map((t) => ({ ...t })),
        quietHours: r.quietHours ? { ...r.quietHours } : null,
      }));
    },
    async findOne(opts: {
      where: { id: string };
    }): Promise<ApprovalEscalationRule | null> {
      const found = store.get(opts.where.id);
      if (!found) return null;
      return {
        ...found,
        riskLevels: [...found.riskLevels],
        tiers: found.tiers.map((t) => ({ ...t })),
        quietHours: found.quietHours ? { ...found.quietHours } : null,
      };
    },
    async delete(id: string): Promise<{ affected: number }> {
      const existed = store.delete(id);
      return { affected: existed ? 1 : 0 };
    },
  } as unknown as Repository<ApprovalEscalationRule>;

  const dataSource = options?.omitDataSource
    ? undefined
    : ({
        async query(sql: string, params: unknown[] = []) {
          executedQueries.push({ sql, params });
          if (options?.pendingQueryError) {
            throw options.pendingQueryError;
          }
          return options?.pendingRows ?? [];
        },
      } as unknown as DataSource);

  const audit = {
    async log(payload: AuditLogPayload): Promise<void> {
      if (options?.auditShouldThrow) {
        throw new Error("audit sink unavailable");
      }
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const service = new ApprovalEscalationEngineService(
    ruleRepo,
    dataSource,
    audit,
  );

  return { service, store, auditLogs, executedQueries };
}

const STANDARD_TIERS: ApprovalEscalationTier[] = [
  {
    tier: 1,
    afterMinutes: 15,
    targetType: "oncall",
    targetRef: "sre-primary",
    action: "notify",
  },
  {
    tier: 2,
    afterMinutes: 45,
    targetType: "role",
    targetRef: "admin",
    action: "reassign",
  },
  {
    tier: 3,
    afterMinutes: 120,
    targetType: "channel",
    targetRef: "ops-alerts",
    action: "auto_expire",
  },
];

describe("ApprovalEscalationEngineService", () => {
  describe("CRUD & audit trail", () => {
    it("creates, lists, updates, and deletes rules while recording integer createdBy and audit logs", async () => {
      const { service, auditLogs } = createHarness();

      const created = await service.createRule(
        {
          name: "  高危部署三级升级  ",
          description: "生产变更超时催办",
          priority: 20,
          projectId: DEFAULT_PROJECT_ID,
          riskLevels: ["high", "critical"],
          toolPattern: "deploy_*",
          tiers: STANDARD_TIERS,
          quietHours: {
            enabled: true,
            timezone: "Asia/Shanghai",
            startHour: 22,
            endHour: 8,
            deferNonCritical: true,
          },
        },
        ADMIN_USER,
      );

      expect(created.name).toBe("高危部署三级升级");
      expect(created.enabled).toBe(true);
      expect(created.priority).toBe(20);
      expect(created.projectId).toBe(DEFAULT_PROJECT_ID);
      expect(created.createdBy).toBe(7);
      expect(typeof created.createdBy).toBe("number");
      expect(created.tiers).toHaveLength(3);
      expect(auditLogs).toHaveLength(1);
      expect(auditLogs[0]).toMatchObject({
        userId: 7,
        username: "ops.admin",
        action: APPROVAL_ESCALATION_AUDIT_ACTIONS.CREATE,
        resource: "approval_escalation_rule",
        resourceId: created.id,
        result: "success",
      });

      const list = await service.listRules();
      expect(list.total).toBe(1);
      expect(list.items[0].id).toBe(created.id);

      const updated = await service.updateRule(
        created.id,
        {
          name: "高危部署二级升级",
          priority: 10,
          toolPattern: null,
          quietHours: null,
          tiers: [
            {
              tier: 1,
              afterMinutes: 10,
              targetType: "user",
              targetRef: "alice",
              action: "notify",
            },
            {
              tier: 2,
              afterMinutes: 30,
              targetType: "role",
              targetRef: "admin",
              action: "reassign",
            },
          ],
        },
        ADMIN_USER,
      );

      expect(updated.name).toBe("高危部署二级升级");
      expect(updated.priority).toBe(10);
      expect(updated.toolPattern).toBeNull();
      expect(updated.quietHours).toBeNull();
      expect(updated.tiers).toHaveLength(2);
      expect(auditLogs[1]).toMatchObject({
        action: APPROVAL_ESCALATION_AUDIT_ACTIONS.UPDATE,
        resourceId: created.id,
      });

      const deleted = await service.deleteRule(created.id, ADMIN_USER);
      expect(deleted).toEqual({ deleted: true, id: created.id });
      expect(auditLogs[2]).toMatchObject({
        action: APPROVAL_ESCALATION_AUDIT_ACTIONS.DELETE,
        resourceId: created.id,
      });

      const emptyList = await service.listRules();
      expect(emptyList).toEqual({ items: [], total: 0 });
    });

    it("throws NotFoundException when updating or deleting an unknown rule", async () => {
      const { service } = createHarness();
      const missingId = randomUUID();

      await expect(
        service.updateRule(missingId, { enabled: false }, ADMIN_USER),
      ).rejects.toThrow(NotFoundException);

      await expect(service.deleteRule(missingId, ADMIN_USER)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("fails open if AuditService throws during CRUD", async () => {
      const { service } = createHarness({ auditShouldThrow: true });
      const created = await service.createRule(
        {
          name: "审计异常容错规则",
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );
      expect(created.id).toBeTruthy();
    });
  });

  describe("Rule priority & specificity matching (simulate)", () => {
    it("matches highest priority (lowest numeric priority) enabled rule and skips disabled rules", async () => {
      const { service } = createHarness();

      await service.createRule(
        {
          name: "禁用高优规则",
          enabled: false,
          priority: 1,
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );

      const fallbackRule = await service.createRule(
        {
          name: "默认兜底规则",
          priority: 100,
          riskLevels: [],
          tiers: [
            {
              tier: 1,
              afterMinutes: 60,
              targetType: "role",
              targetRef: "admin",
              action: "notify",
            },
          ],
        },
        ADMIN_USER,
      );

      const deployRule = await service.createRule(
        {
          name: "高危部署优先规则",
          priority: 20,
          riskLevels: ["high", "critical"],
          toolPattern: "deploy_*",
          tiers: STANDARD_TIERS,
        },
        ADMIN_USER,
      );

      const deploySim = await service.simulate({
        riskLevel: "high",
        toolName: "deploy_production",
        simulatedAt: "2026-12-26T04:00:00.000Z",
      });
      expect(deploySim.matchedRuleId).toBe(deployRule.id);
      expect(deploySim.matchedRuleName).toBe(deployRule.name);
      expect(deploySim.timeline).toHaveLength(3);

      const otherSim = await service.simulate({
        riskLevel: "low",
        toolName: "read_metrics",
        simulatedAt: "2026-12-26T04:00:00.000Z",
      });
      expect(otherSim.matchedRuleId).toBe(fallbackRule.id);
      expect(otherSim.timeline).toHaveLength(1);
    });

    it("breaks equal-priority ties by specificity (projectId > toolPattern > riskLevels)", async () => {
      const { service } = createHarness();

      await service.createRule(
        {
          name: "全局同优规则",
          priority: 50,
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );

      await service.createRule(
        {
          name: "工具匹配同优规则",
          priority: 50,
          toolPattern: "k8s_*",
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );

      const projectRule = await service.createRule(
        {
          name: "项目精准同优规则",
          priority: 50,
          projectId: PROD_PROJECT_ID,
          toolPattern: "k8s_*",
          riskLevels: ["high"],
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );

      const sim = await service.simulate({
        riskLevel: "high",
        toolName: "k8s_rollout",
        projectId: PROD_PROJECT_ID,
      });
      expect(sim.matchedRuleId).toBe(projectRule.id);
    });

    it("returns null match and empty timeline when no rule matches", async () => {
      const { service } = createHarness();

      await service.createRule(
        {
          name: "仅匹配特定项目",
          projectId: PROD_PROJECT_ID,
          riskLevels: ["critical"],
          tiers: [STANDARD_TIERS[0]],
        },
        ADMIN_USER,
      );

      const sim = await service.simulate({
        riskLevel: "low",
        toolName: "list_tasks",
      });
      expect(sim).toEqual({
        matchedRuleId: null,
        matchedRuleName: null,
        timeline: [],
      });
    });
  });

  describe("Quiet hours deferral", () => {
    const overnightQuietHours: ApprovalEscalationQuietHours = {
      enabled: true,
      timezone: "Asia/Shanghai", // UTC+8
      startHour: 22,
      endHour: 8,
      deferNonCritical: true,
    };

    it("defers non-critical tiers firing inside overnight quiet window, including tier-level boundary transitions", async () => {
      const { service } = createHarness();

      await service.createRule(
        {
          name: "夜间静默策略",
          priority: 10,
          tiers: [
            {
              tier: 1,
              afterMinutes: 5,
              targetType: "oncall",
              targetRef: "sre-1",
              action: "notify",
            },
            {
              tier: 2,
              afterMinutes: 30,
              targetType: "role",
              targetRef: "admin",
              action: "reassign",
            },
          ],
          quietHours: overnightQuietHours,
        },
        ADMIN_USER,
      );

      // 2026-12-26T13:50:00Z = 2026-12-26 21:50 Asia/Shanghai
      // Tier 1 (+5m) -> 21:55 CST (outside 22..08) -> not deferred
      // Tier 2 (+30m) -> 22:20 CST (inside 22..08) -> deferred
      const boundarySim = await service.simulate({
        riskLevel: "medium",
        toolName: "update_config",
        simulatedAt: "2026-12-26T13:50:00.000Z",
      });
      expect(boundarySim.timeline[0].quietHoursDeferred).toBe(false);
      expect(boundarySim.timeline[1].quietHoursDeferred).toBe(true);

      // 2026-12-26T18:00:00Z = 2026-12-27 02:00 Asia/Shanghai (inside overnight window)
      // Critical risk must bypass quiet hours deferral!
      const criticalSim = await service.simulate({
        riskLevel: "critical",
        toolName: "deploy_prod",
        simulatedAt: "2026-12-26T18:00:00.000Z",
      });
      expect(criticalSim.timeline.every((t) => !t.quietHoursDeferred)).toBe(
        true,
      );

      // High risk at 02:00 CST is non-critical -> deferred
      const highSim = await service.simulate({
        riskLevel: "high",
        toolName: "deploy_staging",
        simulatedAt: "2026-12-26T18:00:00.000Z",
      });
      expect(highSim.timeline.every((t) => t.quietHoursDeferred)).toBe(true);
    });

    it("does not defer when quietHours.enabled or deferNonCritical is false", async () => {
      const { service } = createHarness();
      await service.createRule(
        {
          name: "关闭静默延后",
          priority: 10,
          tiers: [STANDARD_TIERS[0]],
          quietHours: {
            enabled: true,
            timezone: "UTC",
            startHour: 0,
            endHour: 23,
            deferNonCritical: false,
          },
        },
        ADMIN_USER,
      );

      const sim = await service.simulate({
        riskLevel: "low",
        simulatedAt: "2026-12-26T12:00:00.000Z",
      });
      expect(sim.timeline[0].quietHoursDeferred).toBe(false);
    });

    it("handles daytime, overnight, and 24-hour quiet windows cleanly", () => {
      expect(isHourWithinQuietWindow(10, 9, 17)).toBe(true);
      expect(isHourWithinQuietWindow(17, 9, 17)).toBe(false);
      expect(isHourWithinQuietWindow(23, 22, 8)).toBe(true);
      expect(isHourWithinQuietWindow(3, 22, 8)).toBe(true);
      expect(isHourWithinQuietWindow(8, 22, 8)).toBe(false);
      expect(isHourWithinQuietWindow(14, 0, 0)).toBe(true);
    });
  });

  describe("Pending-SLA evaluation (ok / warning / breached & fail-open)", () => {
    it("computes ok, warning, breached states with nextTier and minutesUntilEscalation using parameterized SQL", async () => {
      const now = new Date("2026-12-26T12:00:00.000Z");
      const minutesAgo = (m: number) =>
        new Date(now.getTime() - m * 60_000).toISOString();

      const { service, executedQueries } = createHarness({
        pendingRows: [
          {
            approvalId: "apr-ok",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(10), // 10m / 20m = 50% -> ok
          },
          {
            approvalId: "apr-warning",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(16), // 16m / 20m = 80% (>= 75%) -> warning
          },
          {
            approvalId: "apr-breached-mid",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(35), // past tier1 (20m), before tier2 (60m) -> breached, nextTier=2
          },
          {
            approvalId: "apr-breached-all",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(90), // past all tiers -> breached, nextTier=null
          },
        ],
      });

      await service.createRule(
        {
          name: "高危工具双阶梯",
          priority: 10,
          riskLevels: ["high"],
          toolPattern: "deploy_*",
          tiers: [
            {
              tier: 1,
              afterMinutes: 20,
              targetType: "oncall",
              targetRef: "sre-1",
              action: "notify",
            },
            {
              tier: 2,
              afterMinutes: 60,
              targetType: "role",
              targetRef: "admin",
              action: "reassign",
            },
          ],
        },
        ADMIN_USER,
      );

      const result = await service.getPendingSla(undefined, ADMIN_USER, now);

      // Verify parameterized query was used with session join and expiry filter
      expect(executedQueries).toHaveLength(1);
      expect(executedQueries[0].sql).toContain('FROM "agent_approvals"');
      expect(executedQueries[0].sql).toContain(
        'INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"',
      );
      expect(executedQueries[0].sql).toContain(
        '(a."expiresAt" IS NULL OR a."expiresAt" > now())',
      );
      expect(executedQueries[0].sql).toContain("$1");
      expect(executedQueries[0].params[0]).toBe("pending");

      // Sorted by severity: breached (desc elapsed) -> warning -> ok
      expect(result.items.map((i) => i.approvalId)).toEqual([
        "apr-breached-all",
        "apr-breached-mid",
        "apr-warning",
        "apr-ok",
      ]);

      expect(result.items[0]).toMatchObject({
        approvalId: "apr-breached-all",
        riskLevel: "high",
        elapsedMinutes: 90,
        nextTier: null,
        minutesUntilEscalation: null,
        slaState: "breached",
      });

      expect(result.items[1]).toMatchObject({
        approvalId: "apr-breached-mid",
        elapsedMinutes: 35,
        nextTier: 2,
        minutesUntilEscalation: 25,
        slaState: "breached",
      });

      expect(result.items[2]).toMatchObject({
        approvalId: "apr-warning",
        elapsedMinutes: 16,
        nextTier: 1,
        minutesUntilEscalation: 4,
        slaState: "warning",
      });

      expect(result.items[3]).toMatchObject({
        approvalId: "apr-ok",
        elapsedMinutes: 10,
        nextTier: 1,
        minutesUntilEscalation: 10,
        slaState: "ok",
      });
    });

    it("enforces non-ADMIN session ownership, excludes expired approvals, and filters by real SQL projectId without stamping", async () => {
      const now = new Date("2026-12-26T12:00:00.000Z");
      const minutesAgo = (m: number) =>
        new Date(now.getTime() - m * 60_000).toISOString();

      const { service, executedQueries } = createHarness({
        pendingRows: [
          {
            approvalId: "apr-prod-active",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(12),
            expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
            projectId: PROD_PROJECT_ID,
          },
          {
            approvalId: "apr-expired",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(25),
            expiresAt: minutesAgo(5), // already expired!
            projectId: PROD_PROJECT_ID,
          },
          {
            approvalId: "apr-other-project",
            toolName: "deploy_app",
            reason: "risk=high",
            createdAt: minutesAgo(12),
            expiresAt: null,
            projectId: DEFAULT_PROJECT_ID,
          },
        ],
      });

      // Rule scoped strictly to PROD_PROJECT_ID (tier1 at 10m) vs global rule (tier1 at 60m)
      await service.createRule(
        {
          name: "Prod Strict SLA",
          priority: 10,
          projectId: PROD_PROJECT_ID,
          riskLevels: ["high"],
          toolPattern: "deploy_*",
          tiers: [
            {
              tier: 1,
              afterMinutes: 10,
              targetType: "oncall",
              targetRef: "sre-prod",
              action: "notify",
            },
          ],
        },
        ADMIN_USER,
      );
      await service.createRule(
        {
          name: "Global Relaxed SLA",
          priority: 50,
          riskLevels: ["high"],
          toolPattern: "deploy_*",
          tiers: [
            {
              tier: 1,
              afterMinutes: 60,
              targetType: "role",
              targetRef: "admin",
              action: "notify",
            },
          ],
        },
        ADMIN_USER,
      );

      // 1. Non-ADMIN query with projectId filter
      const res = await service.getPendingSla(
        { projectId: PROD_PROJECT_ID },
        REGULAR_USER,
        now,
      );

      expect(executedQueries).toHaveLength(1);
      const { sql, params } = executedQueries[0];
      expect(sql).toContain(
        'INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"',
      );
      expect(sql).toContain(`s."scopeJson"->>'projectId' AS "projectId"`);
      expect(sql).toContain(`(a."expiresAt" IS NULL OR a."expiresAt" > now())`);
      expect(sql).toContain(`s."scopeJson"->>'projectId' = $2`);
      expect(sql).toContain(`s."createdBy" = ANY($3::text[])`);
      expect(sql).toContain(`s."assignedToUserId" = $4`);
      expect(params[0]).toBe("pending");
      expect(params[1]).toBe(PROD_PROJECT_ID);
      expect(params[2]).toEqual(
        expect.arrayContaining([
          "dev.alice",
          "user:dev.alice",
          "42",
          "user:42",
        ]),
      );
      expect(params[3]).toBe(42);

      // Expired approval MUST be excluded even if returned by a mock
      expect(res.items.map((i) => i.approvalId)).not.toContain("apr-expired");

      // Row projectId must come from SQL row (not stamped from query param):
      // apr-prod-active matches prodRule (10m -> breached at 12m, nextTier=null), while
      // apr-other-project (projectId=DEFAULT_PROJECT_ID) must NOT be stamped with PROD_PROJECT_ID
      // and therefore matches globalRule (60m -> ok at 12m, minutesUntilEscalation=48).
      const prodItem = res.items.find(
        (i) => i.approvalId === "apr-prod-active",
      )!;
      const otherProjItem = res.items.find(
        (i) => i.approvalId === "apr-other-project",
      )!;
      expect(prodItem).toMatchObject({
        slaState: "breached",
        nextTier: null,
        minutesUntilEscalation: null,
      });
      expect(otherProjItem).toMatchObject({
        slaState: "ok",
        nextTier: 1,
        minutesUntilEscalation: 48,
      });

      // 2. ADMIN query does NOT inject createdBy/assignedToUserId ownership restriction
      await service.getPendingSla(undefined, ADMIN_USER, now);
      expect(executedQueries).toHaveLength(2);
      expect(executedQueries[1].sql).not.toContain(`s."createdBy"`);
      expect(executedQueries[1].sql).not.toContain(`s."assignedToUserId"`);

      // 3. Missing viewer fails closed without executing SQL
      const noViewerRes = await service.getPendingSla(undefined, null, now);
      expect(noViewerRes).toEqual({ items: [] });
      expect(executedQueries).toHaveLength(2);
    });

    it("fails open with empty items when agent_approvals table is missing or DataSource is omitted", async () => {
      const missingTable = createHarness({
        pendingQueryError: new Error(
          'relation "agent_approvals" does not exist',
        ),
      });
      await expect(
        missingTable.service.getPendingSla(undefined, ADMIN_USER),
      ).resolves.toEqual({
        items: [],
      });

      const noDs = createHarness({ omitDataSource: true });
      await expect(
        noDs.service.getPendingSla(undefined, ADMIN_USER),
      ).resolves.toEqual({
        items: [],
      });
    });

    it("infers risk levels deterministically from tool name and reason", () => {
      expect(inferApprovalRiskLevel("run_shell", "rm -rf /var/tmp")).toBe(
        "critical",
      );
      expect(
        inferApprovalRiskLevel("deploy_service", "production rollout"),
      ).toBe("critical");
      expect(inferApprovalRiskLevel("exec_sql", "update staging")).toBe("high");
      expect(inferApprovalRiskLevel("list_deployments", "read only")).toBe(
        "low",
      );
      expect(inferApprovalRiskLevel("custom_action", "standard op")).toBe(
        "medium",
      );
      expect(inferApprovalRiskLevel("custom_action", "risk=critical")).toBe(
        "critical",
      );
    });
  });

  describe("DTO validation & wildcard safety", () => {
    it("rejects non-ascending tier afterMinutes, invalid timezone, and out-of-range values", async () => {
      const badDto = plainToInstance(CreateApprovalEscalationRuleDto, {
        name: "a".repeat(121),
        priority: 20000,
        riskLevels: ["extreme"],
        tiers: [
          {
            tier: 1,
            afterMinutes: 30,
            targetType: "oncall",
            targetRef: "sre",
            action: "notify",
          },
          {
            tier: 2,
            afterMinutes: 15, // NOT ascending!
            targetType: "role",
            targetRef: "admin",
            action: "reassign",
          },
        ],
        quietHours: {
          enabled: true,
          timezone: "Mars/Olympus_Mons",
          startHour: 25,
          endHour: -1,
          deferNonCritical: true,
        },
      });

      const errors = await validate(badDto);
      const props = errors.map((e) => e.property);
      expect(props).toEqual(
        expect.arrayContaining([
          "name",
          "priority",
          "riskLevels",
          "tiers",
          "quietHours",
        ]),
      );

      const { service } = createHarness();
      await expect(
        service.createRule(
          {
            name: "equal-minutes",
            tiers: [
              {
                tier: 1,
                afterMinutes: 15,
                targetType: "oncall",
                targetRef: "sre",
                action: "notify",
              },
              {
                tier: 2,
                afterMinutes: 15,
                targetType: "role",
                targetRef: "admin",
                action: "reassign",
              },
            ],
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("accepts valid CreateApprovalEscalationRuleDto & SimulateApprovalEscalationDto (including default project UUID)", async () => {
      const validCreate = plainToInstance(CreateApprovalEscalationRuleDto, {
        name: "标准审批升级规则",
        projectId: DEFAULT_PROJECT_ID,
        riskLevels: ["HIGH", "critical"],
        toolPattern: "deploy_*",
        tiers: STANDARD_TIERS,
        quietHours: {
          enabled: true,
          timezone: "Asia/Shanghai",
          startHour: 22,
          endHour: 8,
          deferNonCritical: true,
        },
      });
      expect(await validate(validCreate)).toHaveLength(0);

      const validSim = plainToInstance(SimulateApprovalEscalationDto, {
        riskLevel: "HIGH",
        toolName: "deploy_prod",
        projectId: DEFAULT_PROJECT_ID,
        simulatedAt: "2026-12-26T10:00:00.000Z",
      });
      expect(await validate(validSim)).toHaveLength(0);
    });

    it("matches wildcard tool patterns safely in linear time", () => {
      expect(matchesToolPattern("deploy_*", "DEPLOY_PROD")).toBe(true);
      expect(matchesToolPattern("k8s_?_pod", "k8s_1_pod")).toBe(true);
      expect(matchesToolPattern("k8s_?_pod", "k8s_12_pod")).toBe(false);
      expect(matchesToolPattern(null, "anything")).toBe(true);
      expect(matchesToolPattern("deploy_*", null)).toBe(false);
      // Adversarial pattern must finish instantaneously (linear-time matcher)
      expect(matchesToolPattern("*a*a*a*a*a*a*a*a*b", "a".repeat(80))).toBe(
        false,
      );
    });
  });

  describe("Migration 1790000000427 & Controller AuthZ / Route hygiene", () => {
    it("executes symmetric up() and down() with integer created_by and migration-only indexes", async () => {
      const migration = new AddApprovalEscalationRules1790000000427();
      const upSql: string[] = [];
      const downSql: string[] = [];

      const upRunner = {
        query: async (sql: string) => {
          upSql.push(sql);
        },
      } as unknown as QueryRunner;
      const downRunner = {
        query: async (sql: string) => {
          downSql.push(sql);
        },
      } as unknown as QueryRunner;

      await migration.up(upRunner);
      await migration.down(downRunner);

      const upJoined = upSql.join("\n");
      const downJoined = downSql.join("\n");

      expect(upJoined).toContain(
        'CREATE TABLE IF NOT EXISTS "approval_escalation_rules"',
      );
      expect(upJoined).toContain('"created_by" integer NULL');
      expect(upJoined).not.toContain('"created_by" uuid');
      expect(upJoined).toContain(
        "idx_approval_escalation_rules_enabled_priority",
      );
      expect(upJoined).toContain("idx_approval_escalation_rules_project_id");
      expect(upJoined).not.toContain("CONCURRENTLY");

      expect(downJoined).toContain(
        'DROP INDEX IF EXISTS "idx_approval_escalation_rules_project_id"',
      );
      expect(downJoined).toContain(
        'DROP INDEX IF EXISTS "idx_approval_escalation_rules_enabled_priority"',
      );
      expect(downJoined).toContain(
        'DROP TABLE IF EXISTS "approval_escalation_rules"',
      );
    });

    it("declares static routes before :id routes and uses @Roles without @WriteGuard", () => {
      const proto = ApprovalEscalationController.prototype;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (m) => m !== "constructor",
      );
      const routePaths: string[] = [];

      for (const methodName of methods) {
        const handler = proto[
          methodName as keyof ApprovalEscalationController
        ] as unknown as object;
        const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
          string | undefined;
        const roles = Reflect.getMetadata(ROLES_KEY, handler) as
          UserRole[] | undefined;
        const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);

        expect(routePath).toBeDefined();
        expect(roles && roles.length > 0).toBe(true);
        expect(writeGuard).toBeUndefined();
        routePaths.push(routePath ?? "");
      }

      const firstParamIdx = routePaths.findIndex((p) => p.includes(":id"));
      const lastStaticIdx = routePaths.reduce(
        (acc, p, idx) => (!p.includes(":id") ? idx : acc),
        -1,
      );
      expect(firstParamIdx).toBeGreaterThan(lastStaticIdx);
    });
  });
});
