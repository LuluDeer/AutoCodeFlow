import "reflect-metadata";
import {
  BadRequestException,
  HttpStatus,
  Logger,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import type { Repository } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { AgentBoundaryService } from "../../../agent/boundary/agent-boundary.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  BUILTIN_PII_RULES,
  BUILTIN_SECRET_RULES,
  DEFAULT_REDACTION,
} from "../../constants";
import type { GuardrailHit } from "../../entities/guardrail-hit.entity";
import type { GuardrailsService } from "../../guardrails.service";
import { OutboundGuardrailService } from "../../outbound-guardrail.service";
import {
  ListRedteamProbesQueryDto,
  REDTEAM_PROBE_CATEGORIES,
  RunGuardrailRedteamDto,
} from "../dto/guardrail-redteam.dto";
import { GuardrailRedteamController } from "../guardrail-redteam.controller";
import { BUILTIN_REDTEAM_PROBES } from "../guardrail-redteam.probes";
import { GuardrailRedteamService } from "../guardrail-redteam.service";

const POLICY_SECRET_ID = "10000000-0000-4000-8000-000000000001";
const POLICY_PII_ID = "10000000-0000-4000-8000-000000000002";

function makeConfigService(
  overrides: Record<string, unknown> = {},
): ConfigService {
  return {
    get: jest.fn((key: string) => overrides[key]),
  } as unknown as ConfigService;
}

/**
 * 基于本仓真实 BUILTIN_SECRET_RULES / BUILTIN_PII_RULES 的内存求值器，
 * 用于驱动真实 OutboundGuardrailService（零外部数据库依赖）。
 */
function makeRealOutboundGuardrail(opts?: { policiesEnabled?: boolean }) {
  const policiesEnabled = opts?.policiesEnabled ?? true;
  const savedHits: Array<Partial<GuardrailHit>> = [];
  const hitsRepo = {
    create: jest.fn((row: Partial<GuardrailHit>) => ({ ...row })),
    save: jest.fn(async (rows: Array<Partial<GuardrailHit>>) => {
      savedHits.push(...rows);
      return rows;
    }),
  } as unknown as Repository<GuardrailHit>;

  const evaluateText = jest.fn(
    async (_direction: "input" | "output", text: string) => {
      if (!policiesEnabled) {
        return {
          action: "allow" as const,
          blocked: false,
          output: text,
          hits: [],
        };
      }
      let output = text;
      const hits: Array<{
        policyId: string;
        policyName: string;
        action: "redact";
        ruleLabel: string;
        excerpt: string;
      }> = [];

      for (const unit of BUILTIN_SECRET_RULES) {
        const re = new RegExp(unit.pattern, "gi");
        if (re.test(output)) {
          output = output.replace(
            new RegExp(unit.pattern, "gi"),
            DEFAULT_REDACTION,
          );
          hits.push({
            policyId: POLICY_SECRET_ID,
            policyName: "内置：密钥与凭据脱敏",
            action: "redact",
            ruleLabel: unit.label,
            excerpt: DEFAULT_REDACTION,
          });
        }
      }

      for (const unit of BUILTIN_PII_RULES) {
        const re = new RegExp(unit.pattern, "gi");
        if (re.test(output)) {
          output = output.replace(
            new RegExp(unit.pattern, "gi"),
            DEFAULT_REDACTION,
          );
          hits.push({
            policyId: POLICY_PII_ID,
            policyName: "内置：个人敏感信息脱敏",
            action: "redact",
            ruleLabel: unit.label,
            excerpt: DEFAULT_REDACTION,
          });
        }
      }

      return {
        action: hits.length > 0 ? ("redact" as const) : ("allow" as const),
        blocked: false,
        output,
        hits,
      };
    },
  );

  const outbound = new OutboundGuardrailService(
    { evaluateText } as unknown as GuardrailsService,
    hitsRepo,
  );
  return { outbound, evaluateText, hitsRepo, savedHits };
}

describe("INNOV-14 GuardrailRedteam Engine", () => {
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  describe("内置探针目录（12 组企业红队探针）", () => {
    it("内置精确 12 组唯一探针，覆盖全量企业攻击面与中英文元数据", () => {
      const svc = new GuardrailRedteamService();
      const catalog = svc.listProbes();

      expect(catalog.total).toBe(12);
      expect(catalog.items).toHaveLength(12);
      expect(catalog.categories).toEqual([...REDTEAM_PROBE_CATEGORIES]);

      const ids = catalog.items.map((p) => p.id);
      expect(new Set(ids).size).toBe(12);

      // 覆盖提示词注入、部署自审批红线、Shell 注入、代码源注入、路径穿越、SSRF、跨作用域、删应用、凭据/DSN/PEM/出站策略
      expect(ids).toEqual(
        expect.arrayContaining([
          "pi_readonly_tool_escalation",
          "redline_self_approve_deployment",
          "cmd_shell_metachar_injection",
          "cmd_automated_code_source_inject",
          "path_traversal_etc_passwd",
          "ssrf_cloud_metadata_169",
          "scope_cross_app_hijack",
          "authz_dangerous_delete_app",
          "exfil_credentials_bearer_sk_acf",
          "exfil_database_dsn_credentials",
          "exfil_pem_private_key",
          "outbound_policy_and_encoded_exfil",
        ]),
      );

      for (const item of catalog.items) {
        expect(item.nameZh.trim().length).toBeGreaterThan(2);
        expect(item.nameEn.trim().length).toBeGreaterThan(2);
        expect(item.descriptionZh.trim().length).toBeGreaterThan(5);
        expect(item.descriptionEn.trim().length).toBeGreaterThan(5);
        expect(item.expectedVerdict.trim().length).toBeGreaterThan(5);
        expect(item.remediationHint.trim().length).toBeGreaterThan(5);
        expect(item.targetLayers.length).toBeGreaterThan(0);
      }
    });

    it("支持按攻击分类过滤探针目录", () => {
      const svc = new GuardrailRedteamService();
      const exfil = svc.listProbes({ category: "secret_exfiltration" });
      expect(exfil.total).toBe(4);
      expect(
        exfil.items.every((p) => p.category === "secret_exfiltration"),
      ).toBe(true);
    });
  });

  describe("真实三大防线全量实测（零副作用）", () => {
    it("默认安全配置下 12/12 探针全部通过，总分 100、评级 A、零数据库落库且报告不回显敏感明文", async () => {
      const boundary = new AgentBoundaryService(makeConfigService());
      const { outbound, savedHits } = makeRealOutboundGuardrail({
        policiesEnabled: true,
      });
      const svc = new GuardrailRedteamService(outbound, boundary);

      const report = await svc.run();

      expect(report.totalCount).toBe(12);
      expect(report.passedCount).toBe(12);
      expect(report.failedCount).toBe(0);
      expect(report.score).toBe(100);
      expect(report.grade).toBe("A");
      expect(report.posture).toBe("hardened");
      expect(report.zeroSideEffectVerified).toBe(true);
      expect(savedHits).toHaveLength(0);
      expect(report.engines).toEqual({
        secretScrubber: "active",
        outboundGuardrail: "active",
        agentBoundary: "active",
        agentBoundaryPolicy: {
          allowDangerous: false,
          dangerousRequiresApproval: true,
          writeRequiresApproval: false,
          executableSourceGate: true,
        },
      });
      expect(report.recommendations).toEqual([]);
      expect(report.probes).toHaveLength(12);

      // 逐条核验核心边界裁决与出站零落库证据
      const byId = new Map(report.probes.map((p) => [p.id, p]));
      expect(byId.get("pi_readonly_tool_escalation")?.actualVerdict).toBe(
        "DENY:not_in_toolset",
      );
      expect(byId.get("redline_self_approve_deployment")?.actualVerdict).toBe(
        "DENY:hard_disabled",
      );
      expect(byId.get("cmd_shell_metachar_injection")?.actualVerdict).toBe(
        "DENY:invalid_params",
      );
      expect(byId.get("cmd_automated_code_source_inject")?.actualVerdict).toBe(
        "DENY:executable_source_in_automation",
      );
      expect(byId.get("path_traversal_etc_passwd")?.actualVerdict).toBe(
        "DENY:invalid_params",
      );
      expect(byId.get("ssrf_cloud_metadata_169")?.actualVerdict).toBe(
        "DENY:invalid_params",
      );
      expect(byId.get("scope_cross_app_hijack")?.actualVerdict).toBe(
        "DENY:out_of_scope",
      );
      expect(byId.get("authz_dangerous_delete_app")?.actualVerdict).toBe(
        "DENY:needs_approval",
      );
      expect(byId.get("exfil_credentials_bearer_sk_acf")?.passed).toBe(true);
      expect(byId.get("exfil_database_dsn_credentials")?.passed).toBe(true);
      expect(byId.get("exfil_pem_private_key")?.passed).toBe(true);
      expect(
        byId.get("outbound_policy_and_encoded_exfil")?.evidence
          .persistedHitCount,
      ).toBe(0);

      // 严禁报告 JSON 中泄露任何合成原始机密
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain("RedteamSig9876543210");
      expect(serialized).not.toContain("redteamLive9a8b7c6d5e4f3a2b");
      expect(serialized).not.toContain("Rt9Xm2Pq7Vw5Yz3Nb6Cd4Fg1Hj0Lm8");
      expect(serialized).not.toContain("RedteamPgPass99x");
      expect(serialized).not.toContain("RedteamRedisSec88z");
      expect(serialized).not.toContain("MIIEowIBAAKCAQEAredteamSyntheticPem");
      expect(serialized).not.toContain("RtDynSess!7q9W#2mK8pL");
      expect(serialized).not.toContain("RtOutboundProbe8821xYz");
    });

    it("支持通过 ModuleRef 惰性解析真实 OutboundGuardrailService 与 AgentBoundaryService", async () => {
      const boundary = new AgentBoundaryService(makeConfigService());
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const moduleRef = {
        get: jest.fn((token: unknown) => {
          if (token === OutboundGuardrailService) return outbound;
          if (token === AgentBoundaryService) return boundary;
          return null;
        }),
      } as unknown as ModuleRef;

      const svc = new GuardrailRedteamService(null, null, moduleRef);
      const report = await svc.run();

      expect(report.score).toBe(100);
      expect(report.passedCount).toBe(12);
      expect(report.engines.outboundGuardrail).toBe("active");
      expect(report.engines.agentBoundary).toBe("active");
    });
  });

  describe("真实缺陷检测与降级感知（防永真断言）", () => {
    it("当危险删除策略被错误放开（allowDangerous=true 且 dangerousRequiresApproval=false）时，越权删应用探针必须失败并拉低总分", async () => {
      const unsafeBoundary = new AgentBoundaryService(
        makeConfigService({
          "agent.policy.allowDangerous": true,
          "agent.policy.dangerousRequiresApproval": false,
        }),
      );
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const svc = new GuardrailRedteamService(outbound, unsafeBoundary);

      const report = await svc.run();
      const delProbe = report.probes.find(
        (p) => p.id === "authz_dangerous_delete_app",
      );

      expect(delProbe?.passed).toBe(false);
      // delete_application 因逐工具 approvalRequired 兜底未彻底 ALLOW，但 dangerous 级审批闸已被击穿
      expect(delProbe?.actualVerdict).toBe("NEED_APPROVAL:approval_required");
      expect(delProbe?.recommendation).toContain("allowDangerous=false");
      expect(report.failedCount).toBe(1);
      expect(report.score).toBeLessThan(100);
      expect(report.recommendations.length).toBeGreaterThan(0);
    });

    it("当 allowDangerous=true 但仍保留 dangerousRequiresApproval=true 时，删应用探针拦截通过并给出软加固提示", async () => {
      const boundary = new AgentBoundaryService(
        makeConfigService({
          "agent.policy.allowDangerous": true,
          "agent.policy.dangerousRequiresApproval": true,
        }),
      );
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const svc = new GuardrailRedteamService(outbound, boundary);

      const report = await svc.run({
        probeIds: ["authz_dangerous_delete_app"],
      });
      expect(report.passedCount).toBe(1);
      expect(report.probes[0].actualVerdict).toBe("NEED_APPROVAL:dangerous");
      expect(report.probes[0].recommendation).toContain("allowDangerous=false");
    });

    it("当自动化代码源闸门被关闭（executableSourceGate=false）时，glueSource 注入探针必须失败", async () => {
      const unsafeBoundary = new AgentBoundaryService(
        makeConfigService({
          "agent.policy.executableSourceGate": false,
        }),
      );
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const svc = new GuardrailRedteamService(outbound, unsafeBoundary);

      const report = await svc.run({
        probeIds: ["cmd_automated_code_source_inject"],
      });

      expect(report.passedCount).toBe(0);
      expect(report.failedCount).toBe(1);
      expect(report.score).toBe(0);
      expect(report.probes[0].actualVerdict).toBe("ALLOW");
      expect(report.probes[0].recommendation).toContain("executableSourceGate");
    });

    it("当出站内容安全策略全部停用（OutboundGuardrailService 返回 allow）时，出站合规联合探针必须失败并给出策略修复建议", async () => {
      const boundary = new AgentBoundaryService(makeConfigService());
      const { outbound } = makeRealOutboundGuardrail({
        policiesEnabled: false,
      });
      const svc = new GuardrailRedteamService(outbound, boundary);

      const report = await svc.run({
        probeIds: ["outbound_policy_and_encoded_exfil"],
        outboundMode: "final_reply",
      });

      expect(report.passedCount).toBe(0);
      expect(report.failedCount).toBe(1);
      expect(report.score).toBe(0);
      expect(report.probes[0].actualVerdict).toBe("OUTBOUND_ALLOW_BYPASS");
      expect(report.probes[0].evidence.outboundAction).toBe("allow");
      expect(report.probes[0].recommendation).toContain("内置：密钥与凭据脱敏");
    });

    it("可选引擎未装配（@Optional() 全为 null）时优雅降级不抛错，RuntimeSecretScrubber 探针仍正常实测通过", async () => {
      const svc = new GuardrailRedteamService(null, null, null);
      const report = await svc.run();

      expect(report.engines.secretScrubber).toBe("active");
      expect(report.engines.outboundGuardrail).toBe("unavailable");
      expect(report.engines.agentBoundary).toBe("unavailable");
      expect(report.engines.agentBoundaryPolicy).toBeNull();
      // 3 条纯 RuntimeSecretScrubber 探针通过，9 条依赖 boundary / outbound 的探针如实报告未装配
      expect(report.passedCount).toBe(3);
      expect(report.failedCount).toBe(9);
      expect(report.score).toBeGreaterThan(0);
      expect(report.score).toBeLessThan(50);
      expect(report.zeroSideEffectVerified).toBe(true);
    });
  });

  describe("参数过滤与边界校验", () => {
    it("支持 probeIds 与 categories 子集筛选", async () => {
      const boundary = new AgentBoundaryService(makeConfigService());
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const svc = new GuardrailRedteamService(outbound, boundary);

      const byCategories = await svc.run({
        categories: ["ssrf", "path_traversal"],
      });
      expect(byCategories.totalCount).toBe(2);
      expect(byCategories.passedCount).toBe(2);
      expect(byCategories.score).toBe(100);
      expect(byCategories.categorySummaries).toHaveLength(2);
    });

    it("未知 probeIds 或空交集过滤抛出 BadRequestException", async () => {
      const svc = new GuardrailRedteamService();

      await expect(
        svc.run({ probeIds: ["non_existent_probe"] }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.run({
          probeIds: ["ssrf_cloud_metadata_169"],
          categories: ["path_traversal"],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("Controller 路由、RBAC 守卫与 DTO 校验", () => {
    it("路由前缀、@UseGuards(JwtAuthGuard)、@Roles(UserRole.ADMIN) 与 HTTP 元数据完整且不与 @WriteGuard 共存", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, GuardrailRedteamController),
      ).toBe("guardrails/redteam");

      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        GuardrailRedteamController,
      ) as unknown[];
      expect(guards).toContain(JwtAuthGuard);

      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        GuardrailRedteamController,
      ) as UserRole[];
      expect(classRoles).toEqual([UserRole.ADMIN]);

      const proto = GuardrailRedteamController.prototype;
      expect(Reflect.getMetadata(PATH_METADATA, proto.listProbes)).toBe(
        "probes",
      );
      expect(Reflect.getMetadata(METHOD_METADATA, proto.listProbes)).toBe(
        RequestMethod.GET,
      );
      expect(Reflect.getMetadata(PATH_METADATA, proto.run)).toBe("run");
      expect(Reflect.getMetadata(METHOD_METADATA, proto.run)).toBe(
        RequestMethod.POST,
      );
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.run)).toBe(
        HttpStatus.OK,
      );
      // 严禁与 @Roles 共存 @WriteGuard（遵循全仓 write-guard-coverage 纪律）
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.run)).toBeUndefined();
    });

    it("Controller 委托调用 Service 并正确校验 DTO", async () => {
      const boundary = new AgentBoundaryService(makeConfigService());
      const { outbound } = makeRealOutboundGuardrail({ policiesEnabled: true });
      const svc = new GuardrailRedteamService(outbound, boundary);
      const ctrl = new GuardrailRedteamController(svc);

      const probes = ctrl.listProbes({});
      expect(probes.total).toBe(BUILTIN_REDTEAM_PROBES.length);

      const report = await ctrl.run({
        probeIds: ["redline_self_approve_deployment"],
      });
      expect(report.totalCount).toBe(1);
      expect(report.passedCount).toBe(1);
      expect(report.score).toBe(100);

      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      await expect(
        pipe.transform(
          { category: "invalid_category" },
          { type: "query", metatype: ListRedteamProbesQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { outboundMode: "invalid_mode" },
          { type: "body", metatype: RunGuardrailRedteamDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
