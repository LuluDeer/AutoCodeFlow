import { BadRequestException } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import type { Repository } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { RequestUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { Sop } from "../../entities/sop.entity";
import type { SopVersion } from "../../entities/sop-version.entity";
import { SopStepDebugController } from "../sop-step-debug.controller";
import { SopStepDebugService } from "../sop-step-debug.service";
import {
  extractCandidateParams,
  parseSopSteps,
  validateJsonSchemaDefinition,
  validateSopParamsStatic,
  validateValueAgainstJsonSchema,
} from "../sop-params.util";

const SOP_ID = "11111111-2222-4333-8444-555555555555";

const VALID_PARAMETERIZED_SOP = `---
capabilities:
  - http
parameters:
  - name: targetEnv
    label: 目标环境
    type: select
    required: true
    default: staging
    options:
      - staging
      - prod
  - name: serviceName
    label: 服务名称
    type: text
    required: true
  - name: replicaCount
    label: 副本数
    type: number
    required: false
    default: 2
  - name: dryCheckOnly
    label: 仅预检
    type: boolean
    required: false
    default: false
  - name: releaseNotes
    label: 发布说明
    type: textarea
    required: false
    default: routine release
  - name: deployTokenEnv
    label: 部署凭据变量名
    type: env_ref
    required: false
    default: DEPLOY_API_TOKEN
stepGates:
  - stepKey: check_health
    requireApproval: false
    approverPolicy: owner
    timeoutMinutes: 15
    schemaEnforcement: warn
    outputSchema:
      type: object
      required:
        - status
        - healthyReplicas
      properties:
        status:
          type: string
          enum:
            - ok
            - degraded
        healthyReplicas:
          type: integer
          minimum: 1
  - stepKey: rollout_release
    requireApproval: true
    approverPolicy: cosign
    timeoutMinutes: 45
    schemaEnforcement: strict
    outputSchema:
      type: object
      required:
        - deployedVersion
        - success
      properties:
        deployedVersion:
          type: string
          minLength: 3
        success:
          type: boolean
      additionalProperties: false
---
# 滚动发布 SOP

## Step 1: 检查集群健康 {#check_health}
查询 {{serviceName}} 在 {{targetEnv}} 环境的当前副本状态（目标副本 {{replicaCount}}，dryCheck={{dryCheckOnly}}）。
使用凭据变量 {{deployTokenEnv}} 完成只读探针检查。

\`\`\`bash
# 这里的注释不应被解析成步骤标题
kubectl get deploy/{{serviceName}} -n {{targetEnv}}
\`\`\`

## Step 2: 执行滚动发布 {#rollout_release}
基于上游健康检查结果 {{steps.check_health.output.status}}（健康副本 {{steps.check_health.output.healthyReplicas}}），
在 {{targetEnv}} 发布 {{serviceName}}，发布说明：{{releaseNotes}}。
`;

function makeUser(id: number, role: UserRole): RequestUser {
  return {
    id,
    username: `user-${id}`,
    role,
  } as RequestUser;
}

function makeSop(overrides: Partial<Sop> = {}): Sop {
  return {
    id: SOP_ID,
    slug: "rolling-deploy",
    title: "滚动发布 SOP",
    currentVersion: "1.0.0",
    status: "published",
    applicationId: null,
    frontMatterJson: {
      capabilities: ["http"],
      parameters: [
        {
          name: "targetEnv",
          label: "目标环境",
          type: "select",
          required: true,
          default: "staging",
          options: ["staging", "prod"],
        },
        {
          name: "serviceName",
          label: "服务名称",
          type: "text",
          required: true,
        },
      ],
      stepGates: [
        {
          stepKey: "rollout_release",
          requireApproval: true,
          approverPolicy: "admin",
          timeoutMinutes: 30,
          schemaEnforcement: "strict",
          outputSchema: {
            type: "object",
            required: ["deployedVersion"],
            properties: {
              deployedVersion: { type: "string", minLength: 2 },
            },
          },
        },
      ],
    },
    bodyMarkdown: [
      "## Step 1: 检查健康 {#check_health}",
      "检查 {{serviceName}} 在 {{targetEnv}} 的状态。",
      "",
      "## Step 2: 滚动发布 {#rollout_release}",
      "根据 {{steps.check_health.output.status}} 发布 {{serviceName}} 到 {{targetEnv}}。",
    ].join("\n"),
    createdBy: "user:10",
    convertKey: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-02T00:00:00Z"),
    ...overrides,
  };
}

function createServiceHarness(
  sop: Sop | null,
  version: SopVersion | null = null,
) {
  const sopsRepo = {
    findOne: jest.fn().mockResolvedValue(sop),
    save: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const versionsRepo = {
    findOne: jest.fn().mockResolvedValue(version),
  };
  const service = new SopStepDebugService(
    sopsRepo as unknown as Repository<Sop>,
    versionsRepo as unknown as Repository<SopVersion>,
  );
  return { service, sopsRepo, versionsRepo };
}

describe("sop-params.util — parser, static validator & candidate extractor", () => {
  it("parses typed parameters, stepGates, headed steps, and placeholders cleanly", () => {
    const res = validateSopParamsStatic(VALID_PARAMETERIZED_SOP);

    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.parameters.map((p) => [p.name, p.type, p.required])).toEqual([
      ["targetEnv", "select", true],
      ["serviceName", "text", true],
      ["replicaCount", "number", false],
      ["dryCheckOnly", "boolean", false],
      ["releaseNotes", "textarea", false],
      ["deployTokenEnv", "env_ref", false],
    ]);
    expect(res.steps.map((s) => s.stepKey)).toEqual([
      "check_health",
      "rollout_release",
    ]);
    expect(res.steps[0].referencedParams).toEqual([
      "serviceName",
      "targetEnv",
      "replicaCount",
      "dryCheckOnly",
      "deployTokenEnv",
    ]);
    expect(res.steps[1].referencedUpstreamKeys).toEqual(["check_health"]);
    expect(res.stepGates).toHaveLength(2);
    expect(res.stepGates[1]).toMatchObject({
      stepKey: "rollout_release",
      requireApproval: true,
      approverPolicy: "cosign",
      timeoutMinutes: 45,
      schemaEnforcement: "strict",
    });
    // Required param `serviceName` without default triggers non-blocking warning by default
    expect(res.warnings.map((w) => w.code)).toContain(
      "SOP_PARAM_REQUIRED_NO_DEFAULT",
    );
  });

  it("reports undeclared {{param}} placeholder references with line and stepKey", () => {
    const md = `---
parameters:
  - name: targetEnv
    type: text
    required: true
    default: staging
---
## Step 1: Deploy {#deploy}
Deploy {{unknownService}} to {{targetEnv}} with {{missingLimit}}.
`;
    const res = validateSopParamsStatic(md);

    expect(res.valid).toBe(false);
    const undeclared = res.errors.filter(
      (e) => e.code === "SOP_PARAM_UNDECLARED",
    );
    expect(undeclared.map((e) => e.paramName)).toEqual([
      "unknownService",
      "missingLimit",
    ]);
    expect(undeclared[0].stepKey).toBe("deploy");
    expect(undeclared[0].line).toBeGreaterThan(0);
  });

  it("reports missing required param values when params or strictDefaults are provided", () => {
    const resWithEmptyParams = validateSopParamsStatic(
      VALID_PARAMETERIZED_SOP,
      { params: {} },
    );
    expect(resWithEmptyParams.valid).toBe(false);
    expect(resWithEmptyParams.errors).toContainEqual(
      expect.objectContaining({
        code: "SOP_PARAM_REQUIRED_MISSING",
        paramName: "serviceName",
      }),
    );

    const resStrictDefaults = validateSopParamsStatic(VALID_PARAMETERIZED_SOP, {
      strictDefaults: true,
    });
    expect(resStrictDefaults.valid).toBe(false);
    expect(resStrictDefaults.errors).toContainEqual(
      expect.objectContaining({
        code: "SOP_PARAM_REQUIRED_MISSING",
        paramName: "serviceName",
      }),
    );
  });

  it("reports dangling stepGates.stepKey referencing non-existent steps", () => {
    const md = `---
stepGates:
  - stepKey: ghost_step
    requireApproval: true
    approverPolicy: admin
    timeoutMinutes: 20
---
## Step 1: Real Step {#real_step}
Run diagnostics.
`;
    const res = validateSopParamsStatic(md);

    expect(res.valid).toBe(false);
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: "SOP_STEP_GATE_DANGLING",
        stepKey: "ghost_step",
      }),
    );
  });

  it("reports duplicate step keys across explicit keys and duplicate numbered steps", () => {
    const mdExplicit = `## Step 1: Inspect {#dup_step}
Check health.

## Step 2: Apply {#dup_step}
Apply patch.
`;
    const resExplicit = validateSopParamsStatic(mdExplicit);
    expect(resExplicit.valid).toBe(false);
    expect(resExplicit.errors).toContainEqual(
      expect.objectContaining({
        code: "SOP_STEP_DUPLICATE_KEY",
        stepKey: "dup_step",
      }),
    );

    const mdNumbered = `## Step 1: First
One.

## Step 1: Second
Two.
`;
    const resNumbered = validateSopParamsStatic(mdNumbered);
    expect(resNumbered.valid).toBe(false);
    expect(resNumbered.errors).toContainEqual(
      expect.objectContaining({
        code: "SOP_STEP_DUPLICATE_KEY",
        stepKey: "step-1",
      }),
    );
  });

  it("rejects invalid JSON Schema definitions in stepGates.outputSchema", () => {
    const md = `---
stepGates:
  - stepKey: step-1
    requireApproval: false
    schemaEnforcement: strict
    outputSchema:
      type: not_a_valid_type
      required: not-an-array
      properties:
        badPattern:
          type: string
          pattern: "[unclosed"
---
1. Execute check
`;
    const res = validateSopParamsStatic(md);
    expect(res.valid).toBe(false);
    const schemaErrors = res.errors.filter(
      (e) => e.code === "SOP_STEP_GATE_INVALID_OUTPUT_SCHEMA",
    );
    expect(schemaErrors.length).toBeGreaterThanOrEqual(3);

    expect(validateJsonSchemaDefinition({ garbageKeyOnly: true })).toHaveLength(
      1,
    );
  });

  it("rejects ReDoS-prone outputSchema patterns in <5ms and enforces 4096-char regex test cap (P1-5)", () => {
    const evilInput = `${"a".repeat(32)}!`;
    const redosPatterns = [
      "^(a|aa)+$",
      "(a{1,20})+",
      "(?:a|ab)+$",
      "(a?)+$",
      "((a))+$",
      "^([a-z]+)\\1+$",
    ];

    for (const pattern of redosPatterns) {
      const schema = {
        type: "string",
        pattern,
      };
      const t0 = performance.now();
      const defIssues = validateJsonSchemaDefinition(schema);
      const valResult = validateValueAgainstJsonSchema(
        evilInput,
        schema,
        "strict",
      );
      const elapsedMs = performance.now() - t0;

      expect(defIssues.length).toBeGreaterThan(0);
      expect(valResult.valid).toBe(false);
      expect(valResult.blocked).toBe(true);
      expect(elapsedMs).toBeLessThan(5);
    }

    // Safe patterns remain valid and functional
    const safeSchema = {
      type: "string",
      pattern: "^(staging|prod)-[a-z0-9-]+$",
    };
    expect(validateJsonSchemaDefinition(safeSchema)).toEqual([]);
    expect(
      validateValueAgainstJsonSchema("prod-api-1", safeSchema, "strict").valid,
    ).toBe(true);

    // Oversized strings (> 4096 chars) are rejected cleanly before RegExp.test
    const oversized = `prod-${"a".repeat(4100)}`;
    const oversizedRes = validateValueAgainstJsonSchema(
      oversized,
      safeSchema,
      "strict",
    );
    expect(oversizedRes.valid).toBe(false);
    expect(oversizedRes.blocked).toBe(true);
    expect(oversizedRes.errors[0]).toContain("4096");
  });

  it("supports numbered list steps and inline sop:meta blocks without mutating front-matter", () => {
    const md = `# Lightweight Runbook

<!-- sop:meta
parameters:
  - name: env
    type: select
    required: true
    default: staging
    options: [staging, prod]
stepGates:
  - stepKey: step-2
    requireApproval: true
    approverPolicy: owner
-->

1. Inspect pods in {{env}}
2. Restart pods in {{env}}
`;
    const res = validateSopParamsStatic(md);
    expect(res.valid).toBe(true);
    expect(res.parameters).toHaveLength(1);
    expect(res.steps.map((s) => s.stepKey)).toEqual(["step-1", "step-2"]);
    expect(res.stepGates[0].stepKey).toBe("step-2");

    const parsedSteps = parseSopSteps("1. First step\n2. Second step");
    expect(parsedSteps.map((s) => s.stepKey)).toEqual(["step-1", "step-2"]);
  });

  it("suggests reusable {{param}} substitutions for repeated literals without mutating source", () => {
    const sourceMarkdown = `# Incident Playbook

## Step 1: Check metrics
Query billing-api in staging with limit 500 and replicas 3.

## Step 2: Restart pods
Verify deploy/billing-api in staging namespace using limit 500 and replicas 3.
`;
    const snapshot = `${sourceMarkdown}`;
    const suggestions = extractCandidateParams(sourceMarkdown);

    // Pure / non-mutating
    expect(sourceMarkdown).toBe(snapshot);

    const categories = suggestions.map((s) => s.category);
    expect(categories).toContain("env");
    expect(categories).toContain("service_slug");
    expect(categories).toContain("limit");

    const envSuggestion = suggestions.find((s) => s.category === "env");
    expect(envSuggestion).toMatchObject({
      literal: "staging",
      suggestedType: "select",
      occurrences: 2,
      replacementToken: "{{targetEnv}}",
    });

    const svcSuggestion = suggestions.find(
      (s) => s.category === "service_slug",
    );
    expect(svcSuggestion).toMatchObject({
      literal: "billing-api",
      suggestedType: "text",
      occurrences: 2,
    });
  });
});

describe("SopStepDebugService & SopStepDebugController", () => {
  it("extracts schema, steps, stepGates, and assembled markdown from a saved SOP", async () => {
    const sop = makeSop();
    const { service } = createServiceHarness(sop);

    const schema = await service.getSchema(SOP_ID, makeUser(99, UserRole.USER));

    expect(schema.sopId).toBe(SOP_ID);
    expect(schema.slug).toBe("rolling-deploy");
    expect(schema.markdown).toContain("targetEnv");
    expect(schema.parameters.map((p) => p.name)).toEqual([
      "targetEnv",
      "serviceName",
    ]);
    expect(schema.steps.map((s) => s.stepKey)).toEqual([
      "check_health",
      "rollout_release",
    ]);
    expect(schema.stepGates[0].stepKey).toBe("rollout_release");
  });

  it("returns 404 (SOP_NOT_FOUND) when SOP does not exist or private draft belongs to another user", async () => {
    const { service: missingSvc } = createServiceHarness(null);
    await expect(
      missingSvc.getSchema(SOP_ID, makeUser(1, UserRole.ADMIN)),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.SOP_NOT_FOUND,
    } satisfies Partial<AppError>);

    const privateDraft = makeSop({ status: "draft", createdBy: "user:10" });
    const { service: draftSvc } = createServiceHarness(privateDraft);

    await expect(
      draftSvc.getSchema(SOP_ID, makeUser(22, UserRole.USER)),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.SOP_NOT_FOUND,
    } satisfies Partial<AppError>);

    // Owner and Admin can both read private draft
    const ownerRes = await draftSvc.getSchema(
      SOP_ID,
      makeUser(10, UserRole.USER),
    );
    expect(ownerRes.sopId).toBe(SOP_ID);

    const adminRes = await draftSvc.getSchema(
      SOP_ID,
      makeUser(1, UserRole.ADMIN),
    );
    expect(adminRes.sopId).toBe(SOP_ID);
  });

  it("renders isolated single step with mockUpstreamOutputs, gateTriggered, and strict vs warn outputSchema", async () => {
    const { service, sopsRepo } = createServiceHarness(makeSop());

    // 1. Strict schema failure (missing required field + additional property)
    const strictFail = await service.debugStep(
      "draft",
      {
        markdown: VALID_PARAMETERIZED_SOP,
        stepKey: "rollout_release",
        params: {
          serviceName: "order-service",
          targetEnv: "prod",
        },
        mockUpstreamOutputs: {
          check_health: {
            status: "ok",
            healthyReplicas: 4,
          },
          precheck_extra: {
            cluster: "cn-east-1",
          },
        },
        sampleOutput: {
          deployedVersion: "v1", // violates minLength: 3
          unexpectedExtra: true, // violates additionalProperties: false
        },
      },
      makeUser(1, UserRole.ADMIN),
    );

    expect(strictFail.dryRunOnly).toBe(true);
    expect(strictFail.dryRunTools).toBe(true);
    expect(strictFail.sopId).toBe("draft");
    expect(strictFail.stepKey).toBe("rollout_release");
    expect(strictFail.missingParams).toEqual([]);
    expect(strictFail.gateTriggered).toBe(true);
    expect(strictFail.gatePolicy).toMatchObject({
      stepKey: "rollout_release",
      requireApproval: true,
      approverPolicy: "cosign",
      timeoutMinutes: 45,
      schemaEnforcement: "strict",
      hasOutputSchema: true,
    });
    expect(strictFail.resolvedPrompt).toContain("[DRY-RUN ONLY");
    expect(strictFail.resolvedPrompt).toContain("order-service");
    expect(strictFail.resolvedPrompt).toContain("prod");
    expect(strictFail.resolvedPrompt).toContain("健康副本 4");
    expect(strictFail.resolvedPrompt).toContain('"cluster": "cn-east-1"');
    // Strict mode blocks invalid sampleOutput with errors populated
    expect(strictFail.outputSchemaResult.checked).toBe(true);
    expect(strictFail.outputSchemaResult.enforcement).toBe("strict");
    expect(strictFail.outputSchemaResult.valid).toBe(false);
    expect(strictFail.outputSchemaResult.blocked).toBe(true);
    expect(strictFail.outputSchemaResult.errors.length).toBeGreaterThanOrEqual(
      3,
    );
    expect(strictFail.outputSchemaResult.warnings).toEqual([]);

    // 2. Strict schema pass
    const strictPass = await service.debugStep(
      "draft",
      {
        markdown: VALID_PARAMETERIZED_SOP,
        stepKey: "rollout_release",
        params: { serviceName: "order-service" },
        mockUpstreamOutputs: {
          check_health: { status: "ok", healthyReplicas: 3 },
        },
        sampleOutput: {
          deployedVersion: "v2.4.1",
          success: true,
        },
      },
      makeUser(1, UserRole.ADMIN),
    );
    expect(strictPass.outputSchemaResult).toEqual({
      checked: true,
      enforcement: "strict",
      valid: true,
      blocked: false,
      errors: [],
      warnings: [],
    });

    // 3. Warn mode schema mismatch (non-blocking: blocked=false, warnings populated)
    const warnFail = await service.debugStep(
      "draft",
      {
        markdown: VALID_PARAMETERIZED_SOP,
        stepKey: "check_health",
        params: {}, // serviceName missing -> captured in missingParams
        sampleOutput: {
          status: "unknown_state",
          healthyReplicas: 0,
        },
      },
      makeUser(1, UserRole.ADMIN),
    );
    expect(warnFail.gateTriggered).toBe(false);
    expect(warnFail.missingParams).toEqual(["serviceName"]);
    expect(warnFail.outputSchemaResult.checked).toBe(true);
    expect(warnFail.outputSchemaResult.enforcement).toBe("warn");
    expect(warnFail.outputSchemaResult.valid).toBe(false);
    expect(warnFail.outputSchemaResult.blocked).toBe(false);
    expect(warnFail.outputSchemaResult.errors).toEqual([]);
    expect(warnFail.outputSchemaResult.warnings.length).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      warnFail.warnings.some((w) => w.startsWith("outputSchema(warn):")),
    ).toBe(true);

    // Zero DB writes in all dry-run calls
    expect(sopsRepo.save).not.toHaveBeenCalled();
    expect(sopsRepo.update).not.toHaveBeenCalled();
    expect(sopsRepo.delete).not.toHaveBeenCalled();
  });

  it("scrubs secrets from mockUpstreamOutputs and params via sanitizeSecrets", async () => {
    const { service } = createServiceHarness(makeSop());

    const rawBearer =
      "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const rawApiKey = "sk-proj-secretKeyValue1234567890abcdef";
    const rawDsn = "postgres://admin:UltraSecretPass99@db.internal:5432/prod";

    const res = await service.debugStep(
      SOP_ID,
      {
        stepKey: "rollout_release",
        params: {
          serviceName: `order-svc token=${rawApiKey}`,
          targetEnv: "staging",
        },
        mockUpstreamOutputs: {
          check_health: {
            status: `ok auth=${rawBearer}`,
            apiKey: rawApiKey,
            dsn: rawDsn,
            password: "tiny-password",
          },
        },
      },
      makeUser(1, UserRole.ADMIN),
    );

    expect(res.resolvedPrompt).not.toContain(rawApiKey);
    expect(res.resolvedPrompt).not.toContain("UltraSecretPass99");
    expect(res.resolvedPrompt).not.toContain(
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    );
    expect(res.resolvedPrompt).not.toContain("tiny-password");
    expect(res.resolvedPrompt).toContain("[REDACTED]");
    expect(res.warnings).toContain(
      "已自动脱敏解析结果或模拟上下文中的敏感凭据片段",
    );
  });

  it("rejects dryRunTools=false to guarantee zero production mutation", async () => {
    const { service } = createServiceHarness(makeSop());

    await expect(
      service.debugStep(
        SOP_ID,
        {
          stepKey: "check_health",
          dryRunTools: false,
        },
        makeUser(1, UserRole.ADMIN),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("declares controller route, @Roles(ADMIN, USER), NO @WriteGuard, and static route ordering", () => {
    expect(Reflect.getMetadata(PATH_METADATA, SopStepDebugController)).toBe(
      "sop-step-debug",
    );
    expect(Reflect.getMetadata(ROLES_KEY, SopStepDebugController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, SopStepDebugController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        SopStepDebugController.prototype.validateMarkdown,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        SopStepDebugController.prototype.getSchema,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        SopStepDebugController.prototype.debugStep,
      ),
    ).toBeUndefined();

    // Ensure static route validate-markdown is declared before parameterized :sopId routes
    const protoMethods = Object.getOwnPropertyNames(
      SopStepDebugController.prototype,
    ).filter((m) => m !== "constructor");
    expect(protoMethods.indexOf("validateMarkdown")).toBeLessThan(
      protoMethods.indexOf("getSchema"),
    );
    expect(protoMethods.indexOf("validateMarkdown")).toBeLessThan(
      protoMethods.indexOf("debugStep"),
    );
  });
});
