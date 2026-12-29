import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "node:crypto";
import type { Repository } from "typeorm";

import { AddSopRecipeTemplates1790000000451 } from "../../../../migrations/1790000000451-AddSopRecipeTemplates";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type {
  ProjectMember,
  ProjectRole,
} from "../../../project/entities/project-member.entity";
import { DEFAULT_PROJECT_ID } from "../../../project/project.entity";
import { UserRole } from "../../../users/entities/user.entity";
import {
  parseFrontMatterYaml,
  validateFrontMatter,
} from "../../sop-frontmatter";
import {
  CreateSopRecipeDto,
  ListSopRecipesQueryDto,
} from "../dto/sop-recipes.dto";
import type { SopRecipeTemplate } from "../entities/sop-recipe-template.entity";
import { SopRecipesService } from "../sop-recipes.service";
import {
  BUILTIN_SOP_RECIPES,
  BUILTIN_SOP_RECIPE_BY_SLUG,
  RecipeValidationError,
  normalizeRecipeSteps,
  renderAndValidateRecipe,
  substituteTemplateSinglePass,
  type SopRecipeDefinition,
} from "../sop-recipes.util";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const OWNER_USER: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const EDITOR_USER: AuthUser = {
  id: 12,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const VIEWER_USER: AuthUser = {
  id: 13,
  username: "charlie",
  email: "charlie@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OUTSIDER_USER: AuthUser = {
  id: 14,
  username: "dave",
  email: "dave@example.com",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_A = DEFAULT_PROJECT_ID;
const PROJECT_B = "11111111-1111-4111-8111-111111111111";

interface Harness {
  service: SopRecipesService;
  recipes: SopRecipeTemplate[];
  members: ProjectMember[];
  auditLogs: AuditLogPayload[];
  incrementSpy: jest.Mock;
  saveSpy: jest.Mock;
  addMembership: (userId: number, projectId: string, role: ProjectRole) => void;
}

function createHarness(): Harness {
  const recipes: SopRecipeTemplate[] = [];
  const members: ProjectMember[] = [];
  const auditLogs: AuditLogPayload[] = [];
  let seq = 1;

  const nextDate = () => new Date(Date.UTC(2026, 11, 1, 0, 0, seq++));

  const saveSpy = jest.fn(async (entity: SopRecipeTemplate) => {
    const existingIdx = recipes.findIndex((r) => r.id === entity.id);
    if (existingIdx >= 0) {
      const updated: SopRecipeTemplate = {
        ...recipes[existingIdx],
        ...entity,
        updatedAt: nextDate(),
      };
      recipes[existingIdx] = updated;
      return { ...updated };
    }
    const now = nextDate();
    const created: SopRecipeTemplate = {
      ...entity,
      id: entity.id || randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    recipes.push(created);
    return { ...created };
  });

  const incrementSpy = jest.fn(
    async (
      criteria: { id?: string },
      propertyPath: keyof SopRecipeTemplate,
      value: number,
    ) => {
      const row = recipes.find((r) => r.id === criteria.id);
      if (row && propertyPath === "usageCount") {
        row.usageCount = (row.usageCount || 0) + value;
      }
      return { affected: row ? 1 : 0 };
    },
  );

  const recipeRepo = {
    find: jest.fn(async () =>
      [...recipes].sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      ),
    ),
    findOne: jest.fn(async (opts?: { where?: Partial<SopRecipeTemplate> }) => {
      const where = opts?.where ?? {};
      const found = recipes.find((r) =>
        Object.entries(where).every(
          ([k, v]) => r[k as keyof SopRecipeTemplate] === v,
        ),
      );
      return found ? { ...found } : null;
    }),
    create: jest.fn((partial: Partial<SopRecipeTemplate>) => ({
      id: "",
      slug: "",
      name: "",
      category: "custom",
      description: "",
      version: 1,
      projectId: null,
      paramsSchemaJson: [],
      stepsJson: [],
      defaultRiskLevel: "low",
      isBuiltin: false,
      usageCount: 0,
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...partial,
    })),
    save: saveSpy,
    remove: jest.fn(async (entity: SopRecipeTemplate) => {
      const idx = recipes.findIndex((r) => r.id === entity.id);
      if (idx >= 0) recipes.splice(idx, 1);
      return entity;
    }),
    increment: incrementSpy,
  } as unknown as Repository<SopRecipeTemplate>;

  const projectMemberRepo = {
    findOne: jest.fn(async (opts?: { where?: Partial<ProjectMember> }) => {
      const where = opts?.where ?? {};
      return (
        members.find(
          (m) =>
            (where.projectId === undefined ||
              m.projectId === where.projectId) &&
            (where.userId === undefined || m.userId === where.userId),
        ) ?? null
      );
    }),
    find: jest.fn(async (opts?: { where?: Partial<ProjectMember> }) => {
      const where = opts?.where ?? {};
      return members.filter(
        (m) => where.userId === undefined || m.userId === where.userId,
      );
    }),
  } as unknown as Repository<ProjectMember>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new SopRecipesService(recipeRepo, projectMemberRepo, audit);

  return {
    service,
    recipes,
    members,
    auditLogs,
    incrementSpy,
    saveSpy,
    addMembership(userId: number, projectId: string, role: ProjectRole) {
      members.push({
        id: randomUUID(),
        userId,
        projectId,
        role,
        createdAt: new Date(),
      } as ProjectMember);
    },
  };
}

function makeCustomRecipeInput(
  overrides: Partial<CreateSopRecipeDto> = {},
): CreateSopRecipeDto {
  return {
    slug: "db-failover-drill",
    name: "Database Failover Readiness Drill",
    category: "sre_incident",
    description: "Parameterized database failover drill for {{cluster_name}}.",
    projectId: PROJECT_A,
    defaultRiskLevel: "medium",
    paramsSchema: [
      {
        key: "cluster_name",
        label: "Cluster Name",
        type: "string",
        required: true,
        defaultValue: "pg-primary-01",
        maxLength: 64,
      },
      {
        key: "environment",
        label: "Environment",
        type: "env",
        required: true,
        defaultValue: "staging",
      },
      {
        key: "dry_run_only",
        label: "Dry Run Only",
        type: "boolean",
        required: false,
        defaultValue: true,
      },
    ],
    steps: [
      {
        stepKey: "check_replication",
        order: 1,
        kind: "sop_step",
        title: "Verify replication lag on {{cluster_name}}",
        instruction:
          "Check replication lag in {{environment}} (dry_run_only={{dry_run_only}}).",
        targetRef: "db:{{cluster_name}}",
        riskLevel: "low",
        estimatedDurationSec: 60,
        dependsOn: [],
      },
      {
        stepKey: "approve_failover",
        order: 2,
        kind: "approval_gate",
        title: "Approve failover for {{cluster_name}} ({{environment}})",
        instruction: "Require DBA approval prior to promoting standby.",
        targetRef: "group:dba-leads",
        riskLevel: "high",
        requiresApproval: true,
        estimatedDurationSec: 180,
        dependsOn: ["check_replication"],
      },
    ],
    ...overrides,
  };
}

describe("Migration AddSopRecipeTemplates1790000000451", () => {
  it("declares symmetric up()/down() DDL with integer created_by and IF [NOT] EXISTS indexes", async () => {
    const migration = new AddSopRecipeTemplates1790000000451();
    expect(migration.name).toBe("AddSopRecipeTemplates1790000000451");

    const upSql: string[] = [];
    const downSql: string[] = [];
    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as never);
    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as never);

    expect(upSql[0]).toContain(
      'CREATE TABLE IF NOT EXISTS "sop_recipe_templates"',
    );
    expect(upSql[0]).toContain('"created_by" integer NULL');
    expect(upSql).toHaveLength(6); // 1 table + 5 indexes
    expect(downSql).toHaveLength(6); // 5 DROP INDEX IF EXISTS + 1 DROP TABLE IF EXISTS
    expect(downSql[downSql.length - 1]).toContain(
      'DROP TABLE IF EXISTS "sop_recipe_templates"',
    );
  });
});

describe("sop-recipes.util pure engine", () => {
  it("ships 4 built-in enterprise recipes that render valid SOP front-matter & deterministic sha256", () => {
    const slugs = BUILTIN_SOP_RECIPES.map((r) => r.slug);
    expect(slugs).toEqual([
      "prod-error-spike-triage",
      "release-preflight-verify",
      "cert-and-secret-expiry-sweep",
      "nightly-cost-anomaly-digest",
    ]);

    for (const recipe of BUILTIN_SOP_RECIPES) {
      const rendered = renderAndValidateRecipe(recipe, {});
      expect(rendered.valid).toBe(true);
      expect(rendered.errors).toEqual([]);
      expect(rendered.renderedTitle.length).toBeGreaterThan(0);
      expect(rendered.renderedTitle.length).toBeLessThanOrEqual(255);
      expect(rendered.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(rendered.estimatedDurationSec).toBeGreaterThan(0);
      expect(rendered.stepGraph.nodes.length).toBe(recipe.steps.length);

      // Materialized front-matter must parse and satisfy strict SOP front-matter validation!
      const parsedFm = parseFrontMatterYaml(
        rendered.draftPayload.frontMatterYaml,
      );
      const validated = validateFrontMatter(parsedFm, { strict: true });
      expect(validated.acceptance.length).toBeGreaterThan(0);
    }

    // High-risk vs low-risk approval gate distinction
    const triage = renderAndValidateRecipe(
      BUILTIN_SOP_RECIPE_BY_SLUG.get("prod-error-spike-triage")!,
      {},
    );
    expect(triage.requiresApprovalGate).toBe(true);
    expect(triage.hasExplicitApprovalGate).toBe(true);
    expect(triage.approvalGateMissing).toBe(false);
    expect(triage.highRiskStepKeys).toContain("approve_mitigation");

    const digest = renderAndValidateRecipe(
      BUILTIN_SOP_RECIPE_BY_SLUG.get("nightly-cost-anomaly-digest")!,
      {},
    );
    expect(digest.requiresApprovalGate).toBe(false);
    expect(digest.effectiveRiskLevel).toBe("low");
  });

  it("enforces typed parameter bounds, required checks, and flags missing approval gates on high-risk custom recipes", () => {
    const recipe: SopRecipeDefinition = {
      id: randomUUID(),
      slug: "custom-prod-purge",
      name: "Purge Queue",
      category: "custom",
      description: "",
      version: 1,
      projectId: null,
      defaultRiskLevel: "high",
      isBuiltin: false,
      usageCount: 0,
      createdBy: 1,
      createdAt: null,
      updatedAt: null,
      paramsSchema: [
        {
          key: "queue_name",
          label: "Queue",
          type: "string",
          required: true,
        },
        {
          key: "max_items",
          label: "Max Items",
          type: "number",
          required: true,
          min: 1,
          max: 100,
        },
        {
          key: "mode",
          label: "Mode",
          type: "enum",
          required: true,
          options: ["soft", "hard"],
        },
        {
          key: "target_env",
          label: "Env",
          type: "env",
          required: true,
        },
      ],
      steps: [
        {
          stepKey: "purge_now",
          order: 1,
          kind: "sop_step",
          title: "Purge {{queue_name}} ({{mode}})",
          instruction:
            "Purge up to {{max_items}} items from {{queue_name}} in {{target_env}}.",
          targetRef: null,
          riskLevel: "high",
          requiresApproval: true,
          estimatedDurationSec: 90,
          onFailure: "abort",
          dependsOn: [],
        },
      ],
    };

    const invalid = renderAndValidateRecipe(recipe, {
      queue_name: "a".repeat(257),
      max_items: 500,
      mode: "nuclear",
      target_env: "mars",
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "PARAM_TOO_LONG",
        "PARAM_OUT_OF_RANGE",
        "PARAM_INVALID_ENUM",
        "PARAM_INVALID_ENV",
      ]),
    );

    const validNoGate = renderAndValidateRecipe(recipe, {
      queue_name: "orders-dlq",
      max_items: 25,
      mode: "soft",
      target_env: "prod",
    });
    expect(validNoGate.valid).toBe(true);
    expect(validNoGate.requiresApprovalGate).toBe(true);
    expect(validNoGate.hasExplicitApprovalGate).toBe(false);
    expect(validNoGate.approvalGateMissing).toBe(true);
    expect(
      validNoGate.warnings.some((w) => w.code === "APPROVAL_GATE_RECOMMENDED"),
    ).toBe(true);
  });

  it("performs ReDoS-free single-pass substitution, blocks second-order template injection, and scrubs secrets", () => {
    const start = Date.now();
    const pathological =
      "{{".repeat(20_000) + "{{service}}" + "}}".repeat(5_000);
    const res = substituteTemplateSinglePass(pathological, {
      service: "billing",
    });
    expect(Date.now() - start).toBeLessThan(200);
    expect(res.referencedKeys).toEqual(["service"]);

    // Second-order substitution must NEVER happen.
    const injection = substituteTemplateSinglePass(
      "svc={{service}} env={{env}}",
      { service: "{{env}}", env: "prod" },
    );
    expect(injection.rendered).toBe("svc={{env}} env=prod");

    // Secrets accidentally supplied in params are scrubbed via sanitizeSecrets.
    const triage = BUILTIN_SOP_RECIPE_BY_SLUG.get("prod-error-spike-triage")!;
    const rendered = renderAndValidateRecipe(triage, {
      service_name: "Bearer sk-live-secret1234567890abcdef123456",
      environment: "prod",
      title_ignored: "x",
    });
    expect(rendered.valid).toBe(true);
    expect(rendered.renderedTitle).not.toContain(
      "sk-live-secret1234567890abcdef123456",
    );
    expect(rendered.draftPayload.bodyMarkdown).not.toContain(
      "sk-live-secret1234567890abcdef123456",
    );
    expect(rendered.warnings.some((w) => w.code === "PARAM_UNKNOWN")).toBe(
      true,
    );
  });

  it("rejects cyclic step dependencies", () => {
    expect(() =>
      normalizeRecipeSteps([
        {
          stepKey: "step_a",
          order: 1,
          kind: "sop_step",
          title: "Step A",
          instruction: "Run A",
          dependsOn: ["step_b"],
        },
        {
          stepKey: "step_b",
          order: 2,
          kind: "sop_step",
          title: "Step B",
          instruction: "Run B",
          dependsOn: ["step_a"],
        },
      ]),
    ).toThrow(RecipeValidationError);
  });
});

describe("SopRecipesService", () => {
  it("lists built-ins + visible custom recipes and enforces project read scope for non-ADMIN", async () => {
    const h = createHarness();
    h.addMembership(OWNER_USER.id, PROJECT_A, "editor");
    h.addMembership(VIEWER_USER.id, PROJECT_A, "viewer");

    await h.service.createRecipe(
      makeCustomRecipeInput({ slug: "proj-a-recipe", projectId: PROJECT_A }),
      OWNER_USER,
    );
    await h.service.createRecipe(
      makeCustomRecipeInput({ slug: "proj-b-recipe", projectId: PROJECT_B }),
      ADMIN_USER,
    );

    const adminList = await h.service.listRecipes({}, ADMIN_USER);
    expect(adminList.builtinCount).toBe(4);
    expect(adminList.customCount).toBe(2);
    expect(adminList.total).toBe(6);

    // Viewer of PROJECT_A sees built-ins + proj-a-recipe, NOT proj-b-recipe.
    const viewerList = await h.service.listRecipes({}, VIEWER_USER);
    expect(viewerList.items.map((i) => i.slug)).toContain("proj-a-recipe");
    expect(viewerList.items.map((i) => i.slug)).not.toContain("proj-b-recipe");

    // Non-member filtering by PROJECT_B is rejected with 403.
    await expect(
      h.service.listRecipes({ projectId: PROJECT_B }, VIEWER_USER),
    ).rejects.toThrow(ForbiddenException);

    // Keyword & category filtering works on merged list.
    const filtered = await h.service.listRecipes(
      { category: "cost_ops", q: "anomaly" },
      VIEWER_USER,
    );
    expect(filtered.items.map((i) => i.slug)).toEqual([
      "nightly-cost-anomaly-digest",
    ]);
  });

  it("enforces project write membership on create, rejects slug collisions, and audits sop_recipe.create", async () => {
    const h = createHarness();
    h.addMembership(VIEWER_USER.id, PROJECT_A, "viewer");
    h.addMembership(OWNER_USER.id, PROJECT_A, "editor");

    // Viewer cannot create in PROJECT_A
    await expect(
      h.service.createRecipe(makeCustomRecipeInput(), VIEWER_USER),
    ).rejects.toThrow(ForbiddenException);

    // Editor can create in PROJECT_A (DEFAULT_PROJECT_ID)
    const created = await h.service.createRecipe(
      makeCustomRecipeInput(),
      OWNER_USER,
    );
    expect(created.slug).toBe("db-failover-drill");
    expect(created.version).toBe(1);
    expect(created.projectId).toBe(PROJECT_A);
    expect(created.createdBy).toBe(OWNER_USER.id);
    expect(h.auditLogs.some((a) => a.action === "sop_recipe.create")).toBe(
      true,
    );

    // Built-in slug collision -> 409
    await expect(
      h.service.createRecipe(
        makeCustomRecipeInput({ slug: "prod-error-spike-triage" }),
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    // Duplicate DB slug -> 409
    await expect(
      h.service.createRecipe(makeCustomRecipeInput(), ADMIN_USER),
    ).rejects.toThrow(ConflictException);
  });

  it("enforces RBAC on PATCH (owner/editor/admin) and DELETE (owner/admin only) and blocks built-in mutations", async () => {
    const h = createHarness();
    h.addMembership(OWNER_USER.id, PROJECT_A, "editor");
    h.addMembership(EDITOR_USER.id, PROJECT_A, "editor");
    h.addMembership(VIEWER_USER.id, PROJECT_A, "viewer");

    const created = await h.service.createRecipe(
      makeCustomRecipeInput(),
      OWNER_USER,
    );

    // Built-ins cannot be updated or deleted (by slug or UUID).
    await expect(
      h.service.updateRecipe(
        "prod-error-spike-triage",
        { name: "Hacked" },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      h.service.deleteRecipe(BUILTIN_SOP_RECIPES[0].id, ADMIN_USER),
    ).rejects.toThrow(ForbiddenException);

    // Viewer / outsider cannot PATCH.
    await expect(
      h.service.updateRecipe(created.id, { name: "Nope" }, VIEWER_USER),
    ).rejects.toThrow(ForbiddenException);

    // Project editor (non-owner) CAN PATCH, incrementing version to 2.
    const patched = await h.service.updateRecipe(
      created.id,
      { name: "Updated Failover Drill" },
      EDITOR_USER,
    );
    expect(patched.version).toBe(2);
    expect(patched.name).toBe("Updated Failover Drill");
    expect(h.auditLogs.some((a) => a.action === "sop_recipe.update")).toBe(
      true,
    );

    // Non-owner editor CANNOT move recipe to PROJECT_B where they lack write membership.
    await expect(
      h.service.updateRecipe(created.id, { projectId: PROJECT_B }, EDITOR_USER),
    ).rejects.toThrow(ForbiddenException);

    // Non-owner project editor CANNOT DELETE (owner/admin only!).
    await expect(
      h.service.deleteRecipe(created.id, EDITOR_USER),
    ).rejects.toThrow(ForbiddenException);

    // Owner CAN DELETE.
    const deleted = await h.service.deleteRecipe(created.id, OWNER_USER);
    expect(deleted).toEqual({
      deleted: true,
      id: created.id,
      slug: "db-failover-drill",
    });
    expect(h.auditLogs.some((a) => a.action === "sop_recipe.delete")).toBe(
      true,
    );

    // Hidden project recipe returns 404 to outsiders on GET.
    const secretRecipe = await h.service.createRecipe(
      makeCustomRecipeInput({ slug: "secret-proj-b", projectId: PROJECT_B }),
      ADMIN_USER,
    );
    await expect(
      h.service.getRecipe(secretRecipe.id, OUTSIDER_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("performs zero-write dry-run and audited instantiate-draft with DB usage_count tracking", async () => {
    const h = createHarness();
    h.addMembership(OWNER_USER.id, PROJECT_A, "editor");

    const created = await h.service.createRecipe(
      makeCustomRecipeInput(),
      OWNER_USER,
    );
    h.saveSpy.mockClear();
    h.incrementSpy.mockClear();

    // Dry-run must perform ZERO writes.
    const dryRun = await h.service.dryRunRecipe(
      created.slug,
      { params: { cluster_name: "pg-orders-01", environment: "prod" } },
      OWNER_USER,
    );
    expect(dryRun.valid).toBe(true);
    expect(dryRun.requiresApprovalGate).toBe(true);
    expect(dryRun.renderedTitle).toContain("pg-orders-01");
    expect(dryRun.stepGraph.edges).toEqual([
      { from: "check_replication", to: "approve_failover" },
    ]);
    expect(h.saveSpy).not.toHaveBeenCalled();
    expect(h.incrementSpy).not.toHaveBeenCalled();

    // Invalid params on instantiate-draft throw 400 and do NOT increment usageCount.
    await expect(
      h.service.instantiateDraft(
        created.id,
        { params: { environment: "invalid-env" } },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.incrementSpy).not.toHaveBeenCalled();

    // Valid instantiate-draft on DB recipe increments usage_count & audits sop_recipe.instantiate.
    const inst = await h.service.instantiateDraft(
      created.id,
      {
        params: { cluster_name: "pg-orders-01", environment: "prod" },
        applicationId: DEFAULT_PROJECT_ID,
      },
      OWNER_USER,
    );
    expect(inst.usageCount).toBe(1);
    expect(inst.usageCountIncremented).toBe(true);
    expect(inst.sopDraft.applicationId).toBe(DEFAULT_PROJECT_ID);
    expect(inst.sopDraft.slug).toMatch(/^[a-z0-9][a-z0-9-]{0,127}$/);
    expect(inst.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(h.incrementSpy).toHaveBeenCalledTimes(1);
    expect(h.auditLogs.some((a) => a.action === "sop_recipe.instantiate")).toBe(
      true,
    );

    // Built-in instantiate works without incrementing DB usage_count.
    const builtinInst = await h.service.instantiateDraft(
      "release-preflight-verify",
      { params: { service_name: "billing-api", release_tag: "v3.1.0" } },
      OWNER_USER,
    );
    expect(builtinInst.isBuiltin).toBe(true);
    expect(builtinInst.usageCountIncremented).toBe(false);
    expect(builtinInst.sopDraft.title).toContain("billing-api");
    expect(builtinInst.sopDraft.title).toContain("v3.1.0");
  });

  it("previews recipe import params and applies draft overrides without tracking usage", async () => {
    const h = createHarness();
    h.addMembership(OWNER_USER.id, PROJECT_A, "editor");
    const created = await h.service.createRecipe(
      makeCustomRecipeInput(),
      OWNER_USER,
    );
    h.recipes[0].usageCount = 3;
    h.saveSpy.mockClear();
    const auditCount = h.auditLogs.length;

    const options = {
      params: {
        cluster_name: null,
        environment: " PROD ",
        dry_run_only: false,
        extra: "ignored",
      },
      titleOverride: "  Drill {{cluster_name}} / {{environment}}  ",
    };
    const preview = await h.service.dryRunRecipe(
      created.slug,
      { ...options, slugPrefix: " Ops / Wave 58 " },
      OWNER_USER,
    );
    expect(preview).toMatchObject({
      valid: true,
      renderedTitle: "Drill pg-primary-01 / prod",
      suggestedSlug: "ops-wave-58-db-failover-drill-prod",
    });
    expect(preview.resolvedParams).toEqual({
      cluster_name: "pg-primary-01",
      environment: "prod",
      dry_run_only: false,
    });
    expect(preview.warnings).toContainEqual(
      expect.objectContaining({ code: "PARAM_UNKNOWN", paramKey: "extra" }),
    );
    expect(preview.draftPreview).toMatchObject({
      title: preview.renderedTitle,
      slug: preview.suggestedSlug,
    });
    expect(preview.renderedSteps[0].instruction).toContain(
      "dry_run_only=false",
    );
    expect(h.auditLogs).toHaveLength(auditCount);

    const slugOverride = "db-failover-import-review";
    const applicationId = "22222222-2222-4222-8222-222222222222";
    const inst = await h.service.instantiateDraft(
      created.id,
      { ...options, slugOverride, applicationId, trackUsage: false },
      OWNER_USER,
    );
    expect(inst.sopDraft).toEqual({
      ...preview.draftPreview,
      slug: slugOverride,
      applicationId,
    });
    expect(inst.usageCount).toBe(3);
    expect(inst.usageCountIncremented).toBe(false);
    expect(h.recipes).toMatchObject([{ id: created.id, usageCount: 3 }]);
    expect(h.saveSpy).not.toHaveBeenCalled();
    expect(h.incrementSpy).not.toHaveBeenCalled();
    expect(h.auditLogs.slice(auditCount)).toMatchObject([
      {
        userId: OWNER_USER.id,
        action: "sop_recipe.instantiate",
        resource: "sop_recipe_template",
        resourceId: created.id,
        result: "success",
        detail: { suggestedSlug: slugOverride, usageCountIncremented: false },
      },
    ]);
  });

  it.each([
    {
      field: "slugOverride",
      dto: { slugOverride: "invalid_slug" },
      detail: "slugOverride must match /^[a-z0-9][a-z0-9-]{0,127}$/.",
    },
    {
      field: "applicationId",
      dto: { applicationId: "not-a-uuid" },
      detail: "applicationId must be a valid UUID.",
    },
  ])(
    "rejects invalid recipe import $field before successful writes",
    async ({ dto, detail }) => {
      const h = createHarness();
      h.addMembership(OWNER_USER.id, PROJECT_A, "editor");
      const created = await h.service.createRecipe(
        makeCustomRecipeInput(),
        OWNER_USER,
      );
      h.saveSpy.mockClear();

      await expect(
        h.service.instantiateDraft(created.id, dto, OWNER_USER),
      ).rejects.toMatchObject({
        errorCode: "STATUS_BAD_REQUEST",
        params: { detail },
      });
      expect(h.saveSpy).not.toHaveBeenCalled();
      expect(h.incrementSpy).not.toHaveBeenCalled();
      expect(h.recipes).toMatchObject([{ id: created.id, usageCount: 0 }]);
      expect(h.auditLogs).not.toContainEqual(
        expect.objectContaining({
          action: "sop_recipe.instantiate",
          result: "success",
        }),
      );
    },
  );

  it("accepts DEFAULT_PROJECT_ID in DTOs via @IsUuidShape()", async () => {
    const queryDto = plainToInstance(ListSopRecipesQueryDto, {
      projectId: DEFAULT_PROJECT_ID,
      category: "sre_incident",
    });
    expect(await validate(queryDto)).toEqual([]);

    const createDto = plainToInstance(CreateSopRecipeDto, {
      ...makeCustomRecipeInput({ projectId: DEFAULT_PROJECT_ID }),
    });
    expect(await validate(createDto)).toEqual([]);
  });
});
