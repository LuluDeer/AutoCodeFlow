// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 936 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { DataSource } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { ChangeImpactController } from "../change-impact.controller";
import { ChangeImpactService } from "../change-impact.service";
import {
  estimateCronDailyRuns,
  estimateFixedRateDailyRuns,
  estimateIntervalMinutesDailyRuns,
} from "../change-impact-scoring.util";

type QueryHandler = (
  sql: string,
  params?: unknown[],
) => unknown | Promise<unknown>;

function makeMockDataSource(handler: QueryHandler): {
  dataSource: DataSource;
  query: jest.Mock;
} {
  const query = jest.fn(async (sql: string, params?: unknown[]) =>
    handler(sql, params),
  );
  return {
    dataSource: { query } as unknown as DataSource,
    query,
  };
}

const UUID_EXEC = "11111111-1111-4111-8111-111111111111";
const UUID_MCP = "22222222-2222-4222-8222-222222222222";
const UUID_KB = "33333333-3333-4333-8333-333333333333";
const UUID_EMP = "44444444-4444-4444-8444-444444444444";
const UUID_SOP = "55555555-5555-4555-8555-555555555555";
const UUID_GRAPH = "66666666-6666-4666-8666-666666666666";
const UUID_TASK_1 = "77777777-7777-4777-8777-777777777771";
const UUID_TASK_2 = "77777777-7777-4777-8777-777777777772";

describe("ChangeImpactService & ChangeImpactController", () => {
  describe("scoring & schedule estimation helpers", () => {
    it("准确估算常见 5 字段 cron、fixed_rate（秒）与值守间隔（分钟）的日均运行次数", () => {
      expect(estimateCronDailyRuns("*/5 * * * *")).toBe(288);
      expect(estimateCronDailyRuns("0 2 * * *")).toBe(1);
      expect(estimateCronDailyRuns("0 */2 * * *")).toBe(12);
      expect(estimateCronDailyRuns("30 9 * * 1-5")).toBeCloseTo(0.7, 1);
      expect(estimateCronDailyRuns("")).toBe(0);

      expect(estimateFixedRateDailyRuns(3600)).toBe(24);
      expect(estimateFixedRateDailyRuns(60)).toBe(1440);
      expect(estimateFixedRateDailyRuns(0)).toBe(0);

      expect(estimateIntervalMinutesDailyRuns(30)).toBe(48);
      expect(estimateIntervalMinutesDailyRuns(1440)).toBe(1);
      expect(estimateIntervalMinutesDailyRuns(null)).toBe(0);
    });
  });

  describe("getTargetsCatalog", () => {
    it("返回全部 6 类目标资产与 4 类变更动作目录", () => {
      const { dataSource } = makeMockDataSource(() => []);
      const service = new ChangeImpactService(dataSource);
      const catalog = service.getTargetsCatalog();

      expect(catalog.targetKinds.map((t) => t.kind)).toEqual([
        "executor",
        "mcp_server",
        "ai_provider",
        "kb_doc",
        "employee",
        "sop",
      ]);
      expect(catalog.proposedActions.map((a) => a.action)).toEqual([
        "delete",
        "disable",
        "deprecate",
        "maintenance",
      ]);
    });
  });

  describe("executor blast-radius simulation", () => {
    it("识别固定绑定 SPOF 任务、编排 DAG、入站触发器、在途 SOP 工单与文件夹，并生成 P0 迁移清单", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "executors"') && sql.includes("LIMIT 1")) {
          return [
            {
              id: UUID_EXEC,
              appName: "prod-runner-a",
              address: "10.0.1.15:8002",
              status: "online",
              groupName: "finance-pool",
              dispatchMode: "pull",
              runningTaskCount: 2,
              projectId: null,
            },
          ];
        }
        if (sql.includes('AS "appPeers"')) {
          return [{ appPeers: 0, groupPeers: 1 }];
        }
        if (sql.includes('FROM "tasks"')) {
          return [
            {
              id: UUID_TASK_1,
              name: "夜间账务对账",
              status: "active",
              triggerType: "cron",
              cronExpression: "0 */1 * * *",
              fixedRate: null,
              executorId: UUID_EXEC,
              executorAppName: null,
              executorGroup: null,
              executeMode: "single",
              priority: "critical",
              hasWebhook: false,
            },
            {
              id: UUID_TASK_2,
              name: "分组弹性同步",
              status: "active",
              triggerType: "fixed_rate",
              cronExpression: null,
              fixedRate: 7200,
              executorId: null,
              executorAppName: null,
              executorGroup: "finance-pool",
              executeMode: "single",
              priority: "normal",
              hasWebhook: true,
            },
          ];
        }
        if (sql.includes('FROM "orchestration_node"')) {
          return [
            {
              node_id: "node-1",
              graph_id: UUID_GRAPH,
              graph_name: "月结编排图",
              graph_version: 3,
              graph_status: "active",
              node_key: "run_reconcile",
              node_type: "script",
              direct_exec_match: true,
            },
          ];
        }
        if (sql.includes('FROM "agent_inbound_triggers"')) {
          return [
            {
              id: "tr-in-1",
              name: "ERP 结账回调",
              source_type: "hmac_generic",
              target_id: UUID_TASK_1,
              task_name: "夜间账务对账",
              pinned_task: true,
            },
          ];
        }
        if (sql.includes('FROM "sop_assignments"')) {
          return [
            {
              id: "asg-1",
              sopId: UUID_SOP,
              sopVersion: "1.2.0",
              status: "in_progress",
            },
          ];
        }
        if (sql.includes('FROM "agent_session_folders"')) {
          return [{ id: "folder-1", name: "财务工作区", scope: "team" }];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "executor",
        targetId: UUID_EXEC,
        proposedAction: "disable",
      });

      expect(report.target.kind).toBe("executor");
      expect(report.target.route).toBe(`/executors/${UUID_EXEC}`);
      expect(report.summary.totalAffectedAssets).toBe(6);
      expect(report.summary.spofCount).toBe(4); // pinned task + orch node + inbound trigger + active sop assignment
      expect(report.summary.criticalCount).toBe(3);
      // 24 (hourly cron) + 12 (7200s fixed_rate) + 1 (webhook) + 1 (inbound trigger) = 38
      expect(report.summary.estimatedDailyRunsImpacted).toBe(38);
      expect(report.blastRadiusScore).toBeGreaterThanOrEqual(70);
      expect(["high", "critical"]).toContain(report.riskLevel);
      expect(report.degradedSources).toEqual([]);

      const taskGroup = report.affectedGroups.find(
        (g) => g.groupKey === "tasks",
      );
      expect(taskGroup?.count).toBe(2);
      expect(taskGroup?.spofCount).toBe(1);
      expect(taskGroup?.items[0].id).toBe(UUID_TASK_1);
      expect(taskGroup?.items[0].isSpof).toBe(true);
      expect(taskGroup?.items[0].route).toBe(`/tasks/${UUID_TASK_1}`);

      const orchGroup = report.affectedGroups.find(
        (g) => g.groupKey === "orchestrationGraphs",
      );
      expect(orchGroup?.items[0].route).toBe(
        `/orchestration-graphs/${UUID_GRAPH}`,
      );

      // Checklist ordered p0 -> p1 -> p2
      expect(report.remediationChecklist[0].priority).toBe("p0");
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "REASSIGN_PINNED_TASKS",
        ),
      ).toBe(true);
      expect(report.remediationChecklist.map((s) => s.order)).toEqual(
        report.remediationChecklist.map((_, idx) => idx + 1),
      );
    });

    it("空闲无依赖的执行器返回 blastRadiusScore=0 与 riskLevel=safe", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "executors"') && sql.includes("LIMIT 1")) {
          return [
            {
              id: UUID_EXEC,
              appName: "idle-runner",
              address: "10.0.1.99:8002",
              status: "online",
              groupName: null,
              dispatchMode: "pull",
              runningTaskCount: 0,
              projectId: null,
            },
          ];
        }
        if (sql.includes('AS "appPeers"')) {
          return [{ appPeers: 2, groupPeers: 0 }];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "executor",
        targetId: UUID_EXEC,
        proposedAction: "delete",
      });

      expect(report.blastRadiusScore).toBe(0);
      expect(report.riskLevel).toBe("safe");
      expect(report.summary).toEqual({
        totalAffectedAssets: 0,
        criticalCount: 0,
        spofCount: 0,
        estimatedDailyRunsImpacted: 0,
      });
      expect(report.remediationChecklist[0].code).toBe(
        "SAFE_TO_PROCEED_WITH_AUDIT",
      );
    });
  });

  describe("mcp_server blast-radius simulation", () => {
    it("聚合员工版本、细粒度授权、活跃会话、7 天调用频次与关联 SOP", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "mcp_client_servers"')) {
          return [
            {
              id: UUID_MCP,
              name: "jira-mcp",
              url: "https://mcp.internal/jira",
              enabled: true,
              status: "connected",
              toolCount: 8,
              toolsCache: [{ name: "get_issue" }, { name: "create_issue" }],
            },
          ];
        }
        if (sql.includes('FROM "employee_version"')) {
          return [
            {
              version_id: "ev-1",
              employee_id: UUID_EMP,
              version: 4,
              employee_name: "运维值班专员",
              employee_status: "published",
              direct_ref: true,
            },
          ];
        }
        if (sql.includes('FROM "employee_grant"')) {
          return [
            {
              id: "gr-1",
              employee_id: UUID_EMP,
              employee_name: "运维值班专员",
              principal_kind: "system",
              principal_ref: "system:schedule",
              user_id: null,
            },
          ];
        }
        if (sql.includes('FROM "agent_sessions"')) {
          return [
            {
              id: "sess-1",
              title: "线上告警排查",
              kind: "incident",
              status: "running",
              recent_calls: 14,
            },
          ];
        }
        if (
          sql.includes('FROM "agent_tool_calls"') &&
          sql.includes("COUNT(*)")
        ) {
          return [{ cnt: 70 }];
        }
        if (sql.includes('FROM "sops"')) {
          return [
            {
              id: UUID_SOP,
              slug: "incident-triage",
              title: "故障分诊 SOP",
              status: "published",
              currentVersion: "2.0.0",
            },
          ];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "mcp_server",
        targetId: UUID_MCP,
        proposedAction: "disable",
      });

      expect(report.target.name).toBe("jira-mcp");
      expect(report.summary.totalAffectedAssets).toBe(4);
      expect(report.summary.spofCount).toBe(3); // direct emp version + mcp grant + published sop
      expect(report.summary.estimatedDailyRunsImpacted).toBe(10); // 70 / 7
      expect(report.affectedGroups.map((g) => g.groupKey).sort()).toEqual([
        "agentSessions",
        "employeeGrants",
        "employeeVersions",
        "sops",
      ]);
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "MIGRATE_EMPLOYEE_MCP_BINDINGS",
        ),
      ).toBe(true);
    });
  });

  describe("ai_provider blast-radius simulation", () => {
    it("检测用途路由备选链覆盖率、网关别名/变体/Key 策略、模型预设与近 7 天日均调用量", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "system_configs"')) {
          return [
            {
              key: "ai.providers",
              value: JSON.stringify([
                {
                  id: "openai",
                  label: "OpenAI Prod",
                  transport: "openai",
                  baseUrl: "https://api.openai.com/v1",
                  model: "gpt-4o",
                  maxTokens: 4096,
                  timeoutMs: 60000,
                  supportsVideo: false,
                  enabled: true,
                },
                {
                  id: "qwen",
                  label: "Qwen Backup",
                  transport: "openai",
                  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
                  model: "qwen-max",
                  maxTokens: 4096,
                  timeoutMs: 60000,
                  supportsVideo: true,
                  enabled: true,
                },
              ]),
            },
            { key: "ai.provider", value: "openai" },
            { key: "ai.routes.agent.provider", value: "openai" },
            { key: "ai.routes.analysis.provider", value: "openai" },
            { key: "ai.routes.video.provider", value: "qwen" },
            {
              key: "ai.fallbacks.analysis",
              value: JSON.stringify({
                fallbacks: [
                  { provider: "qwen", model: "qwen-max", enabled: true },
                ],
              }),
            },
            {
              key: "llmGateway.aliases",
              value: JSON.stringify({
                reasoning: { providerId: "openai", model: "gpt-4o" },
                fast: { providerId: "qwen", model: "qwen-max" },
              }),
            },
          ];
        }
        if (sql.includes('FROM "llm_gateway_routing_variants"')) {
          return [
            {
              id: "var-1",
              alias: "reasoning",
              model: "gpt-4o",
              weight: 100,
              enabled: true,
            },
          ];
        }
        if (sql.includes('FROM "llm_gateway_key_policies"')) {
          return [
            {
              id: "pol-1",
              apiKeyId: 12,
              allowedModels: ["gpt-4o", "reasoning"],
              requestsPerMinute: 60,
            },
          ];
        }
        if (sql.includes('FROM "agent_session_model_preferences"')) {
          return [
            {
              session_id: "sess-pref-1",
              alias: "reasoning",
              provider: null,
              model: null,
              session_title: "架构评审会话",
              session_status: "running",
            },
          ];
        }
        if (sql.includes('FROM "model_presets"')) {
          return [
            {
              id: "preset-1",
              slug: "ops-deep",
              display_name: "深度排障预设",
              base_model_ref: "openai/gpt-4o",
            },
          ];
        }
        if (sql.includes('FROM "agent_session_folders"')) {
          return [];
        }
        if (sql.includes('FROM "employee_version"')) {
          return [];
        }
        if (sql.includes('FROM "ai_usage_ledger"')) {
          return [{ totalCalls: 1400 }];
        }
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [{ totalCalls: 700 }];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "ai_provider",
        targetId: "openai",
        proposedAction: "deprecate",
      });

      expect(report.target.id).toBe("openai");
      expect(report.target.metadata).toMatchObject({
        routedPurposeCount: 2,
        fallbackCoveredPurposes: 1,
        fallbackCoveragePct: 50,
        estimatedDailyLlmCalls: 300, // (1400 + 700) / 7
      });
      expect(report.summary.estimatedDailyRunsImpacted).toBe(300);
      // SPOFs: agent purpose route (no fallback), reasoning alias (no alt variant), var-1, pol-1 (exclusive allowlist)
      expect(report.summary.spofCount).toBe(4);
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "ENABLE_AI_FALLBACK_PROVIDER",
        ),
      ).toBe(true);
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "CUTOVER_LLM_GATEWAY_POLICIES",
        ),
      ).toBe(true);
    });

    it("未知且零引用的 ai_provider 返回 404 NotFoundException", async () => {
      const { dataSource } = makeMockDataSource(() => []);
      const service = new ChangeImpactService(dataSource);

      await expect(
        service.simulate({
          targetKind: "ai_provider",
          targetId: "non-existent-provider",
          proposedAction: "disable",
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("kb_doc blast-radius simulation", () => {
    it("扫描会话文件夹 bound_kb_doc_ids、模型预设、生效外部分享链接、员工与 SOP", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "kb_docs"')) {
          return [
            {
              id: UUID_KB,
              title: "发布冻结窗口规范",
              folder: "运维/变更规范",
              visibility: "project",
              sensitivity: "internal",
              projectId: "99999999-9999-4999-8999-999999999999",
              version: 3,
              archivedAt: null,
            },
          ];
        }
        if (sql.includes('FROM "agent_session_folders"')) {
          return [
            {
              id: "folder-kb-1",
              name: "变更评审空间",
              scope: "team",
              explicit_bind: true,
              kb_folder_prefix: null,
            },
          ];
        }
        if (sql.includes('FROM "model_presets"')) {
          return [
            {
              id: "preset-kb-1",
              slug: "change-reviewer",
              display_name: "变更审查助手",
              base_model_ref: "reasoning",
            },
          ];
        }
        if (sql.includes('FROM "kb_share_links"')) {
          return [
            {
              id: "share-1",
              titleSnapshot: "发布冻结窗口规范",
              expiresAt: new Date(Date.now() + 86_400_000),
              createdByUserId: "1",
            },
          ];
        }
        if (sql.includes('FROM "employee" e')) {
          return [
            {
              version_id: "ev-kb-1",
              employee_id: UUID_EMP,
              version: 2,
              employee_name: "变更审核官",
              employee_status: "published",
              direct_ref: true,
            },
          ];
        }
        if (sql.includes('FROM "sops"')) {
          return [
            {
              id: UUID_SOP,
              slug: "release-check",
              title: "发版前检查",
              status: "published",
            },
          ];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "kb_doc",
        targetId: UUID_KB,
        proposedAction: "delete",
      });

      expect(report.target.name).toBe("发布冻结窗口规范");
      expect(report.summary.totalAffectedAssets).toBe(5);
      expect(report.summary.spofCount).toBe(3); // team folder + preset + direct emp ref
      expect(report.affectedGroups.map((g) => g.groupKey).sort()).toEqual([
        "employeeVersions",
        "kbShareLinks",
        "modelPresets",
        "sessionFolders",
        "sops",
      ]);
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "UNBIND_KB_REFERENCES",
        ),
      ).toBe(true);
    });
  });

  describe("employee blast-radius simulation", () => {
    it("全景盘点授权、值守章程、定时触发、入站触发、IM 兜底路由、编排图与委派单", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "employee"') && sql.includes("LIMIT 1")) {
          return [
            {
              id: UUID_EMP,
              name: "SRE 值守官",
              title: "核心告警响应",
              status: "published",
              grade: "L2",
              project_id: null,
              current_version_id: "ev-cur",
            },
          ];
        }
        if (sql.includes('FROM "employee_grant"')) {
          return [
            {
              id: "grant-1",
              principal_kind: "user",
              principal_ref: null,
              user_id: 7,
              expiry_at: null,
            },
            {
              id: "grant-2",
              principal_kind: "system",
              principal_ref: "system:schedule",
              user_id: null,
              expiry_at: null,
            },
          ];
        }
        if (sql.includes('FROM "employee_duty_charters"')) {
          return [
            {
              id: "charter-1",
              name: "全局队列巡检",
              scopeType: "global_readonly",
              scopeRef: null,
              intervalMinutes: 15,
            },
          ];
        }
        if (sql.includes('FROM "employee_trigger"')) {
          return [
            {
              id: "etr-1",
              kind: "cron",
              cron_expression: "0 8 * * *",
              timezone: "Asia/Shanghai",
            },
          ];
        }
        if (sql.includes('FROM "agent_inbound_triggers"')) {
          return [
            {
              id: "inb-1",
              name: "Alertmanager 严重告警",
              source_type: "alertmanager",
              session_strategy: "reuse_active_steer",
            },
          ];
        }
        if (sql.includes('FROM "channel_route_rules"')) {
          return [
            {
              id: "ch-1",
              platform: "feishu",
              external_chat_id: "*",
              name: "飞书默认值班路由",
              mode: "employee_chat",
            },
          ];
        }
        if (sql.includes('FROM "orchestration_graph"')) {
          return [
            {
              graph_id: UUID_GRAPH,
              graph_name: "核心故障联动图",
              graph_version: 2,
              node_key: "triage_node",
              binding_role: "node_executor",
            },
          ];
        }
        if (sql.includes('FROM "employee_delegations"')) {
          return [
            {
              id: "del-1",
              title: "追踪磁盘打满根因",
              status: "accepted",
              dispatch_status: "dispatched",
              from_employee_id: "other-emp",
              to_employee_id: UUID_EMP,
            },
          ];
        }
        if (sql.includes('WHERE "manager_id"')) {
          return [
            {
              id: "sub-emp-1",
              name: "日志巡检专员",
              status: "published",
              grade: "L1",
            },
          ];
        }
        if (sql.includes('FROM "agent_session_folders"')) {
          return [];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const deleteReport = await service.simulate({
        targetKind: "employee",
        targetId: UUID_EMP,
        proposedAction: "delete",
      });
      const maintenanceReport = await service.simulate({
        targetKind: "employee",
        targetId: UUID_EMP,
        proposedAction: "maintenance",
      });

      expect(deleteReport.summary.totalAffectedAssets).toBe(9);
      // 96 (15m charter) + 1 (daily cron) + 1 (inbound) + 1 (channel route) = 99
      expect(deleteReport.summary.estimatedDailyRunsImpacted).toBe(99);
      expect(deleteReport.riskLevel).toBe("critical");
      expect(deleteReport.blastRadiusScore).toBeGreaterThanOrEqual(
        maintenanceReport.blastRadiusScore,
      );
      expect(
        deleteReport.remediationChecklist.some(
          (s) => s.code === "HANDOVER_DUTY_AND_SCHEDULES",
        ),
      ).toBe(true);
      expect(
        deleteReport.remediationChecklist.some(
          (s) => s.code === "REROUTE_INBOUND_AND_IM_CHANNELS",
        ),
      ).toBe(true);
    });
  });

  describe("sop blast-radius simulation", () => {
    it("支持通过 slug 回查 SOP 并发现任务、编排 DAG 节点、员工触发器与在途指派工单", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "sops"')) {
          return [
            {
              id: UUID_SOP,
              slug: "db-failover",
              title: "数据库主备切换 SOP",
              status: "published",
              currentVersion: "1.4.0",
              applicationId: null,
            },
          ];
        }
        if (sql.includes('FROM "tasks"')) {
          return [
            {
              id: UUID_TASK_1,
              name: "定期演练切换",
              status: "active",
              triggerType: "cron",
              cronExpression: "0 3 * * *",
              fixedRate: null,
              priority: "high",
              hasWebhook: false,
              direct_param_match: true,
            },
          ];
        }
        if (sql.includes('FROM "orchestration_node"')) {
          return [
            {
              graph_id: UUID_GRAPH,
              graph_name: "容灾演练图",
              graph_version: 1,
              node_key: "exec_failover",
              node_type: "sop",
            },
          ];
        }
        if (sql.includes('FROM "employee_trigger"')) {
          return [
            {
              id: "etr-sop-1",
              employee_id: UUID_EMP,
              employee_name: "DBA 值班员",
              cron_expression: "0 */6 * * *",
              timezone: "Asia/Shanghai",
            },
          ];
        }
        if (sql.includes('FROM "sop_assignments"')) {
          return [
            {
              id: "asg-sop-1",
              sopVersion: "1.4.0",
              status: "assigned",
              targetExecutorId: UUID_EXEC,
            },
          ];
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "sop",
        targetId: "db-failover",
        proposedAction: "deprecate",
      });

      expect(report.target.id).toBe(UUID_SOP);
      expect(report.summary.totalAffectedAssets).toBe(4);
      expect(report.summary.spofCount).toBe(3); // task + orch node + employee trigger
      expect(report.summary.estimatedDailyRunsImpacted).toBe(5); // 1 + 4
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "REPLACE_SOP_IN_WORKFLOWS_AND_TASKS",
        ),
      ).toBe(true);
    });
  });

  describe("fail-open resilience & validation safety", () => {
    it("单个可选源表异常时优雅降级记录 degradedSources、脱敏错误且不中断其余源分析", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "executors"') && sql.includes("LIMIT 1")) {
          return [
            {
              id: UUID_EXEC,
              appName: "edge-runner",
              address: "10.0.2.5:8002",
              status: "online",
              groupName: null,
              dispatchMode: "pull",
              runningTaskCount: 0,
              projectId: null,
            },
          ];
        }
        if (sql.includes('AS "appPeers"')) {
          return [{ appPeers: 0, groupPeers: 0 }];
        }
        if (sql.includes('FROM "tasks"')) {
          return [
            {
              id: UUID_TASK_1,
              name: "核心巡检",
              status: "active",
              triggerType: "cron",
              cronExpression: "0 * * * *",
              fixedRate: null,
              executorId: UUID_EXEC,
              executorAppName: null,
              executorGroup: null,
              executeMode: "single",
              priority: "high",
              hasWebhook: false,
            },
          ];
        }
        if (sql.includes('FROM "orchestration_node"')) {
          throw new Error(
            'relation "orchestration_node" failed with password=supersecretvalue123',
          );
        }
        return [];
      });

      const service = new ChangeImpactService(dataSource);
      const report = await service.simulate({
        targetKind: "executor",
        targetId: UUID_EXEC,
        proposedAction: "maintenance",
      });

      expect(report.summary.totalAffectedAssets).toBe(1);
      expect(report.degradedSources).toHaveLength(1);
      expect(report.degradedSources[0].source).toBe("orchestration_node");
      expect(report.degradedSources[0].reason).not.toContain(
        "supersecretvalue123",
      );
      expect(
        report.remediationChecklist.some(
          (s) => s.code === "VERIFY_DEGRADED_DEPENDENCY_SOURCES",
        ),
      ).toBe(true);
    });

    it("非法 UUID 或空白 targetId 安全拒绝，不执行 ::uuid SQL 导致 500", async () => {
      const { dataSource, query } = makeMockDataSource(() => []);
      const service = new ChangeImpactService(dataSource);

      await expect(
        service.simulate({
          targetKind: "kb_doc",
          targetId: "not-a-valid-uuid",
          proposedAction: "delete",
        }),
      ).rejects.toThrow(NotFoundException);
      expect(query).not.toHaveBeenCalled();

      await expect(
        service.simulate({
          targetKind: "employee",
          targetId: "   ",
          proposedAction: "disable",
        }),
      ).rejects.toThrow(BadRequestException);
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe("ChangeImpactController authz & HTTP contract", () => {
    it("控制器级 @Roles(UserRole.ADMIN)、无 @Public/@WriteGuard，且 POST simulate 返回 HTTP 200", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        ChangeImpactController,
      );
      expect(controllerPath).toBe("governance/change-impact");

      const classRoles = Reflect.getMetadata(ROLES_KEY, ChangeImpactController);
      expect(classRoles).toEqual([UserRole.ADMIN]);

      const classPublic = Reflect.getMetadata(
        IS_PUBLIC_KEY,
        ChangeImpactController,
      );
      expect(classPublic).toBeUndefined();

      const simulateHandler = ChangeImpactController.prototype.simulate;
      const targetsHandler = ChangeImpactController.prototype.getTargets;

      expect(Reflect.getMetadata(HTTP_CODE_METADATA, simulateHandler)).toBe(
        HttpStatus.OK,
      );
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, simulateHandler),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, simulateHandler),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, targetsHandler),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(METHOD_METADATA, simulateHandler),
      ).toBeDefined();
      expect(
        Reflect.getMetadata(METHOD_METADATA, targetsHandler),
      ).toBeDefined();
    });
  });
});
