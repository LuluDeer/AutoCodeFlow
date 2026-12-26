import { Repository } from "typeorm";
import { AddNotificationTemplates1790000000388 } from "../../../../migrations/1790000000388-AddNotificationTemplates";
import { UserRole } from "../../../users/entities/user.entity";
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  EVENT_VARIABLE_CATALOG,
  getDefaultSampleVariables,
} from "../notification-template.defaults";
import { NotificationTemplate } from "../notification-template.entity";
import { NotificationTemplateRenderer } from "../notification-template.renderer";
import {
  CORE_NOTIFICATION_EVENT_TYPES,
  NotificationTemplateChannel,
} from "../notification-template.types";
import { NotificationTemplatesService } from "../notification-templates.service";

function createInMemoryRepo() {
  const rows: NotificationTemplate[] = [];
  let seq = 0;

  const matches = (
    row: NotificationTemplate,
    where: Partial<NotificationTemplate>,
  ): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
    );

  const repo = {
    find: jest.fn(
      async (opts?: {
        where?:
          Partial<NotificationTemplate> | Array<Partial<NotificationTemplate>>;
      }) => {
        if (!opts?.where) return [...rows];
        const clauses = Array.isArray(opts.where) ? opts.where : [opts.where];
        return rows.filter((row) => clauses.some((c) => matches(row, c)));
      },
    ),
    findOne: jest.fn(async (opts: { where: Partial<NotificationTemplate> }) => {
      return rows.find((row) => matches(row, opts.where)) ?? null;
    }),
    create: jest.fn((data: Partial<NotificationTemplate>) => {
      const now = new Date();
      return {
        id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
        createdAt: now,
        updatedAt: now,
        ...data,
      } as NotificationTemplate;
    }),
    save: jest.fn(async (entity: NotificationTemplate) => {
      const idx = rows.findIndex(
        (r) => r.eventType === entity.eventType && r.channel === entity.channel,
      );
      entity.updatedAt = new Date();
      if (idx >= 0) {
        rows[idx] = { ...rows[idx], ...entity };
        return rows[idx];
      }
      rows.push(entity);
      return entity;
    }),
    delete: jest.fn(async (where: Partial<NotificationTemplate>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], where)) rows.splice(i, 1);
      }
      return { affected: before - rows.length };
    }),
  };

  return {
    rows,
    repo: repo as unknown as Repository<NotificationTemplate>,
    mock: repo,
  };
}

describe("NotificationTemplateRenderer & Defaults (W44-10)", () => {
  it("all 7 core events have catalog entries and clean bilingual default templates", () => {
    expect(CORE_NOTIFICATION_EVENT_TYPES).toHaveLength(7);

    for (const eventType of CORE_NOTIFICATION_EVENT_TYPES) {
      const catalog = EVENT_VARIABLE_CATALOG[eventType];
      const def = DEFAULT_NOTIFICATION_TEMPLATES[eventType];
      expect(catalog).toBeDefined();
      expect(def).toBeDefined();
      expect(catalog.variables.length).toBeGreaterThanOrEqual(5);

      const allowed = catalog.variables.map((v) => v.key);
      const sample = getDefaultSampleVariables(eventType);

      const zh = NotificationTemplateRenderer.render({
        titleTemplate: def.titleTemplate,
        bodyTemplate: def.bodyTemplate,
        format: def.format,
        variables: sample,
        allowedVariables: allowed,
      });
      expect(zh.missingVariables).toEqual([]);
      expect(zh.unknownVariables).toEqual([]);
      expect(zh.title).not.toContain("{{");
      expect(zh.body).not.toContain("{{");

      const en = NotificationTemplateRenderer.render({
        titleTemplate: def.titleTemplateEn,
        bodyTemplate: def.bodyTemplateEn,
        format: def.format,
        variables: sample,
        allowedVariables: allowed,
      });
      expect(en.missingVariables).toEqual([]);
      expect(en.unknownVariables).toEqual([]);
      expect(en.title).not.toContain("{{");
      expect(en.body).not.toContain("{{");
    }
  });

  it("escapes HTML values in html format and prevents recursive/prototype injection", () => {
    const rendered = NotificationTemplateRenderer.render({
      titleTemplate: "Alert: {{taskName}}",
      bodyTemplate:
        "<p>{{errorMessage}}</p><span>{{constructor}}</span><em>{{unknownKey}}</em>",
      format: "html",
      variables: {
        taskName: "<script>alert(1)</script>",
        errorMessage: 'OOM & "fatal" <img src=x onerror=1> {{taskName}}',
      },
      allowedVariables: ["taskName", "errorMessage"],
    });

    expect(rendered.title).toBe("Alert: &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered.body).toContain(
      "<p>OOM &amp; &quot;fatal&quot; &lt;img src=x onerror=1&gt; {{taskName}}</p>",
    );
    expect(rendered.body).toContain("<span>{{constructor}}</span>");
    expect(rendered.unknownVariables).toEqual(["constructor", "unknownKey"]);
    expect(rendered.missingVariables).toEqual([]);
  });

  it("separates missingVariables from unknownVariables accurately", () => {
    const rendered = NotificationTemplateRenderer.render({
      titleTemplate: "{{taskName}} - {{ticketNo}}",
      bodyTemplate: "{{errorMessage}} {{typoVar}}",
      format: "markdown",
      variables: {
        taskName: "Daily Sync",
      },
      allowedVariables: ["taskName", "ticketNo", "errorMessage"],
    });

    expect(rendered.missingVariables).toEqual(["ticketNo", "errorMessage"]);
    expect(rendered.unknownVariables).toEqual(["typoVar"]);
  });
});

describe("NotificationTemplatesService (W44-10)", () => {
  const adminUser = {
    id: 1,
    username: "ops-admin",
    email: "admin@example.com",
    role: UserRole.ADMIN,
    isActive: true,
  };

  it("merges built-in defaults with custom overrides and supports CRUD + preview", async () => {
    const { repo } = createInMemoryRepo();
    const service = new NotificationTemplatesService(repo);

    // 1. Initial list returns all 7 built-in defaults + eventCatalog
    const initial = await service.listTemplates();
    expect(initial.items).toHaveLength(7);
    expect(initial.items.every((i) => i.source === "builtin")).toBe(true);
    expect(initial.eventCatalog).toHaveLength(7);
    expect(initial.channels).toContain("feishu");

    // 2. Upsert feishu override for task.failed
    const saved = await service.upsertTemplate(
      "task.failed",
      "feishu",
      {
        name: "飞书值班群·失败告警",
        titleTemplate: "[飞书紧急] {{taskName}} 失败 ({{ticketNo}})",
        bodyTemplate: "执行器 {{executorName}} 报错：{{errorMessage}}",
        format: "markdown",
        enabled: true,
      },
      adminUser,
    );
    expect(saved.source).toBe("custom");
    expect(saved.channel).toBe("feishu");
    expect(saved.updatedBy).toBe("ops-admin");

    const afterUpsert = await service.listTemplates({
      eventType: "task.failed",
    });
    expect(afterUpsert.items.map((i) => `${i.channel}:${i.source}`)).toEqual([
      "all:builtin",
      "feishu:custom",
    ]);

    // 3. Preview without saving reports missing and unknown variables
    const preview = service.previewTemplate({
      eventType: "task.failed",
      channel: "email",
      titleTemplate: "<b>{{taskName}}</b>",
      bodyTemplate: "<p>{{errorMessage}} {{notReal}}</p>",
      format: "html",
      sampleVariables: { taskName: "A & B" },
    });
    expect(preview.title).toBe("<b>A &amp; B</b>");
    expect(preview.missingVariables).toEqual(["errorMessage"]);
    expect(preview.unknownVariables).toEqual(["notReal"]);
    expect(preview.valid).toBe(false);

    // 4. Reset feishu override restores fallback to built-in default
    const reset = await service.resetTemplate("task.failed", "feishu");
    expect(reset.deleted).toBe(true);
    expect(reset.fallbackTemplate?.source).toBe("builtin");
    expect(reset.fallbackTemplate?.channel).toBe("all");
  });

  it("renderForEvent resolves enabled channel custom -> enabled all custom -> builtin -> null", async () => {
    const { repo, mock } = createInMemoryRepo();
    const service = new NotificationTemplatesService(repo);

    await service.upsertTemplate(
      "task.failed",
      "all",
      {
        titleTemplate: "[ALL] {{taskName}}",
        bodyTemplate: "All body: {{errorMessage}}",
        format: "markdown",
        enabled: true,
      },
      adminUser,
    );
    await service.upsertTemplate(
      "task.failed",
      "feishu",
      {
        titleTemplate: "[FEISHU] {{taskName}}",
        bodyTemplate: "Feishu body: {{errorMessage}}",
        format: "markdown",
        enabled: true,
      },
      adminUser,
    );

    const vars = { taskName: "Job1", errorMessage: "boom" };

    // Channel custom wins
    const feishuRes = await service.renderForEvent(
      "task.failed",
      "feishu",
      vars,
    );
    expect(feishuRes?.source).toBe("custom");
    expect(feishuRes?.matchedChannel).toBe("feishu");
    expect(feishuRes?.title).toBe("[FEISHU] Job1");

    // Other channel falls back to 'all' custom
    const slackRes = await service.renderForEvent("task.failed", "slack", vars);
    expect(slackRes?.source).toBe("custom");
    expect(slackRes?.matchedChannel).toBe("all");
    expect(slackRes?.title).toBe("[ALL] Job1");

    // Disabling feishu custom skips it and falls back to 'all' custom
    await service.upsertTemplate(
      "task.failed",
      "feishu",
      { enabled: false },
      adminUser,
    );
    const feishuDisabled = await service.renderForEvent(
      "task.failed",
      "feishu",
      vars,
    );
    expect(feishuDisabled?.matchedChannel).toBe("all");
    expect(feishuDisabled?.title).toBe("[ALL] Job1");

    // Disabling 'all' custom falls back to built-in default (supports locale='en')
    await service.upsertTemplate(
      "task.failed",
      "all",
      { enabled: false },
      adminUser,
    );
    const builtinEn = await service.renderForEvent(
      "task.failed",
      "feishu" as NotificationTemplateChannel,
      { ...getDefaultSampleVariables("task.failed"), taskName: "Job1" },
      { locale: "en" },
    );
    expect(builtinEn?.source).toBe("builtin");
    expect(builtinEn?.title).toContain("[Alert] Task Failed: Job1");

    // DB error fails open to built-in default
    mock.find.mockRejectedValueOnce(new Error("connection reset"));
    const failOpen = await service.renderForEvent(
      "executor.offline",
      "dingtalk",
      getDefaultSampleVariables("executor.offline"),
    );
    expect(failOpen?.source).toBe("builtin");
    expect(failOpen?.missingVariables).toEqual([]);

    // Unknown event without custom template returns null
    const unknown = await service.renderForEvent(
      "custom.unregistered",
      "email",
      {},
    );
    expect(unknown).toBeNull();
  });
});

describe("AddNotificationTemplates1790000000388 migration", () => {
  it("executes idempotent up/down DDL symmetrically", async () => {
    const queries: string[] = [];
    const runner = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
      }),
    };

    const migration = new AddNotificationTemplates1790000000388();
    expect(migration.name).toBe("AddNotificationTemplates1790000000388");

    await migration.up(runner as never);
    expect(
      queries.some((q) =>
        q.includes('CREATE TABLE IF NOT EXISTS "notification_templates"'),
      ),
    ).toBe(true);
    expect(
      queries.some((q) =>
        q.includes(
          'CREATE UNIQUE INDEX IF NOT EXISTS "uq_notification_templates_event_channel"',
        ),
      ),
    ).toBe(true);

    queries.length = 0;
    await migration.down(runner as never);
    expect(
      queries.some((q) =>
        q.includes(
          'DROP INDEX IF EXISTS "uq_notification_templates_event_channel"',
        ),
      ),
    ).toBe(true);
    expect(
      queries.some((q) =>
        q.includes('DROP TABLE IF EXISTS "notification_templates"'),
      ),
    ).toBe(true);
  });
});
