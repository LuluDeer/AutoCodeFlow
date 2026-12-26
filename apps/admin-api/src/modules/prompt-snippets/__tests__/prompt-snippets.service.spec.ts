import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { PromptSnippet } from "../entities/prompt-snippet.entity";
import type { PromptSnippetVersion } from "../entities/prompt-snippet-version.entity";
import { computePromptLineDiff } from "../prompt-snippet-diff.util";
import {
  extractMacros,
  extractPlaceholders,
  getPromptSnippetMacroCatalog,
  mergeVariablesWithContent,
  normalizeSlashCommand,
  renderSnippetContent,
} from "../prompt-snippet-template.util";
import { PromptSnippetsError } from "../prompt-snippets.errors";
import { PromptSnippetsService } from "../prompt-snippets.service";

const alice: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const bob: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const admin: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeSnippet(overrides: Partial<PromptSnippet> = {}): PromptSnippet {
  const now = new Date("2026-12-26T10:00:00.000Z");
  return {
    id: "11111111-1111-4111-8111-111111111111",
    ownerUserId: alice.id,
    scope: "private",
    title: "每周巡检",
    description: "标准巡检话术",
    content: "请巡检 {{service}} 在 {{env}} 环境的健康状态",
    variables: [
      { name: "service", label: "服务名", required: true },
      { name: "env", label: "环境", defaultValue: "prod", required: true },
    ],
    category: "ops",
    tags: ["weekly", "sre"],
    employeeId: null,
    slashCommand: "/weekly-check",
    usageCount: 3,
    isPinned: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMockQueryBuilder(
  result: {
    many?: [PromptSnippet[], number];
    one?: PromptSnippet | null;
  } = {},
) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const qb: Record<string, jest.Mock> = {
    select: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    skip: jest.fn(),
    take: jest.fn(),
    getManyAndCount: jest.fn().mockResolvedValue(result.many ?? [[], 0]),
    getOne: jest.fn().mockResolvedValue(result.one ?? null),
  };
  for (const key of [
    "select",
    "where",
    "andWhere",
    "orderBy",
    "addOrderBy",
    "skip",
    "take",
  ]) {
    qb[key].mockImplementation((...args: unknown[]) => {
      calls.push({ method: key, args });
      return qb;
    });
  }
  return { qb, calls };
}

function matchVersionWhere(
  row: PromptSnippetVersion,
  where: Record<string, unknown>,
): boolean {
  if (where.snippetId !== undefined && row.snippetId !== where.snippetId) {
    return false;
  }
  if (where.version !== undefined) {
    if (typeof where.version === "number") {
      if (row.version !== where.version) return false;
    } else if (
      where.version &&
      typeof where.version === "object" &&
      "_type" in where.version &&
      (where.version as unknown as { _type: string; _value: number })._type ===
        "lessThan"
    ) {
      const bound = (
        where.version as unknown as { _type: string; _value: number }
      )._value;
      if (!(row.version < bound)) return false;
    }
  }
  return true;
}

function createFixture() {
  let seq = 1;
  let versionSeq = 1;
  const versionsStore: PromptSnippetVersion[] = [];

  const repo = {
    createQueryBuilder: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((data: Partial<PromptSnippet>) => ({
      id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
      createdAt: new Date("2026-12-26T10:00:00.000Z"),
      updatedAt: new Date("2026-12-26T10:00:00.000Z"),
      ...data,
    })),
    save: jest.fn(async (entity: PromptSnippet | PromptSnippet[]) => entity),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    increment: jest.fn().mockResolvedValue({ affected: 1 }),
  };

  const versionRepo = {
    create: jest.fn(
      (data: Partial<PromptSnippetVersion>): PromptSnippetVersion => ({
        id: `99999999-0000-4000-8000-${String(versionSeq++).padStart(12, "0")}`,
        snippetId: data.snippetId ?? "",
        version: data.version ?? 1,
        title: data.title ?? "",
        content: data.content ?? "",
        variablesJson: data.variablesJson ?? [],
        slashCommand: data.slashCommand ?? null,
        commitMessage: data.commitMessage ?? null,
        authorUserId: data.authorUserId ?? null,
        createdAt: new Date(
          Date.parse("2026-12-26T10:00:00.000Z") + versionSeq * 1000,
        ),
      }),
    ),
    save: jest.fn(async (entity: PromptSnippetVersion) => {
      versionsStore.push(entity);
      return entity;
    }),
    findOne: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        order?: { version?: "ASC" | "DESC" };
      }) => {
        const where = opts?.where ?? {};
        const matches = versionsStore.filter((r) =>
          matchVersionWhere(r, where),
        );
        if (opts?.order?.version === "DESC") {
          matches.sort((a, b) => b.version - a.version);
        } else {
          matches.sort((a, b) => a.version - b.version);
        }
        return matches[0] ?? null;
      },
    ),
    findAndCount: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        order?: { version?: "ASC" | "DESC" };
        skip?: number;
        take?: number;
      }) => {
        const where = opts?.where ?? {};
        const matches = versionsStore.filter((r) =>
          matchVersionWhere(r, where),
        );
        if (opts?.order?.version === "DESC") {
          matches.sort((a, b) => b.version - a.version);
        } else {
          matches.sort((a, b) => a.version - b.version);
        }
        const skip = opts?.skip ?? 0;
        const take = opts?.take ?? matches.length;
        return [matches.slice(skip, skip + take), matches.length] as const;
      },
    ),
    delete: jest.fn(async (where: { snippetId?: string }) => {
      if (where?.snippetId) {
        for (let i = versionsStore.length - 1; i >= 0; i -= 1) {
          if (versionsStore[i].snippetId === where.snippetId) {
            versionsStore.splice(i, 1);
          }
        }
      }
      return { affected: 1 };
    }),
  };

  const audit = {
    log: jest.fn().mockResolvedValue(undefined),
  };

  const service = new PromptSnippetsService(
    repo as never,
    versionRepo as never,
    audit as never,
  );
  return { repo, versionRepo, versionsStore, audit, service };
}

describe("prompt-snippet-template.util", () => {
  it("extractPlaceholders 去重保序并支持花括号内空白，自动排除内置上下文宏", () => {
    expect(
      extractPlaceholders(
        "检查 {{ service }} 与 {{env}}，日期 {{CURRENT_DATE}}，用户 {{USER_NAME}}，再次确认 {{service}}",
      ),
    ).toEqual(["service", "env"]);
    expect(
      extractMacros(
        "日期 {{CURRENT_DATE}}，剪贴板 {{CLIPBOARD}}，再次 {{CURRENT_DATE}}",
      ),
    ).toEqual(["CURRENT_DATE", "CLIPBOARD"]);
  });

  it("mergeVariablesWithContent 保留显式声明并自动补齐缺失占位符（100% 向后兼容普通 {{var}}）", () => {
    const merged = mergeVariablesWithContent(
      "部署 {{app}} 到 {{region}}，备注 {{note}}",
      [{ name: "app", label: "应用", required: true }],
    );
    expect(merged).toEqual([
      { name: "app", label: "应用", required: true },
      { name: "region", label: "region", required: false },
      { name: "note", label: "note", required: false },
    ]);
  });

  it("mergeVariablesWithContent 解析内联类型简写并排除内置宏", () => {
    const content = [
      "日期：{{CURRENT_DATE}} / 操作人：{{USER_NAME}} / 选区：{{SELECTED_TEXT}}",
      "环境：{{env | select:staging,prod | default=staging}}",
      "回溯小时：{{hours | number:min=1:max=168 | default=24}}",
      "摘要：{{summary | textarea | required | label=变更摘要 | placeholder=请输入变更说明}}",
      "发布日：{{releaseDate | date | default=2026-12-31}}",
      "演练模式：{{dryRun | boolean | default=true}}",
      "工单号：{{ticket | text:pattern=^INC-[0-9]+$ | required}}",
    ].join("\n");

    const merged = mergeVariablesWithContent(content, [
      { name: "env", label: "目标环境", required: true },
    ]);

    expect(merged).toEqual([
      {
        name: "env",
        label: "目标环境",
        defaultValue: "staging",
        required: true,
        type: "select",
        options: ["staging", "prod"],
      },
      {
        name: "hours",
        label: "hours",
        required: false,
        defaultValue: "24",
        type: "number",
        min: 1,
        max: 168,
      },
      {
        name: "summary",
        label: "变更摘要",
        required: true,
        placeholder: "请输入变更说明",
        type: "textarea",
      },
      {
        name: "releaseDate",
        label: "releaseDate",
        required: false,
        defaultValue: "2026-12-31",
        type: "date",
      },
      {
        name: "dryRun",
        label: "dryRun",
        required: false,
        defaultValue: "true",
        type: "boolean",
      },
      {
        name: "ticket",
        label: "ticket",
        required: true,
        type: "text",
        pattern: "^INC-[0-9]+$",
      },
    ]);
  });

  it("mergeVariablesWithContent 拒绝非法 min>max、空 select 选项与非法正则", () => {
    expect(() =>
      mergeVariablesWithContent("{{hours}}", [
        { name: "hours", type: "number", min: 100, max: 10 },
      ]),
    ).toThrow(PromptSnippetsError);

    expect(() =>
      mergeVariablesWithContent("{{env}}", [
        { name: "env", type: "select", options: [] },
      ]),
    ).toThrow(PromptSnippetsError);

    expect(() =>
      mergeVariablesWithContent("{{ticket}}", [
        { name: "ticket", type: "text", pattern: "[invalid(" },
      ]),
    ).toThrow(PromptSnippetsError);
  });

  it("normalizeSlashCommand 统一小写并拒绝非法字符或无前导斜杠", () => {
    expect(normalizeSlashCommand("  /Weekly-Check_1  ")).toBe(
      "/weekly-check_1",
    );
    expect(normalizeSlashCommand("")).toBeNull();
    expect(normalizeSlashCommand(null)).toBeNull();
    expect(() => normalizeSlashCommand("weekly-check")).toThrow(
      PromptSnippetsError,
    );
    expect(() => normalizeSlashCommand("/bad cmd!")).toThrow(
      PromptSnippetsError,
    );
  });

  it("renderSnippetContent 支持默认值回落、必填缺失检测与 $& 防注入", () => {
    const res1 = renderSnippetContent(
      "巡检 {{service}}({{env}}) 备注 {{note}}",
      [
        { name: "service", required: true },
        { name: "env", defaultValue: "prod", required: true },
        { name: "note", required: false },
      ],
      {},
    );
    expect(res1.missingRequired).toEqual(["service"]);
    expect(res1.rendered).toBe("巡检 {{service}}(prod) 备注 {{note}}");

    const res2 = renderSnippetContent(
      "巡检 {{service}}({{env}})",
      [
        { name: "service", required: true },
        { name: "env", defaultValue: "prod", required: true },
      ],
      { service: "billing-$&-v2", env: "staging" },
    );
    expect(res2.missingRequired).toEqual([]);
    expect(res2.rendered).toBe("巡检 billing-$&-v2(staging)");
  });

  it("renderSnippetContent 替换内联简写、解析内置宏、防客户端伪造系统宏且缺省 CLIPBOARD/SELECTED_TEXT 不报错", () => {
    const tpl =
      "[{{CURRENT_DATE}} {{CURRENT_TIME}} {{CURRENT_TIMEZONE}}] " +
      "{{USER_NAME}}({{USER_ROLE}}) proj={{ACTIVE_PROJECT}} emp={{ACTIVE_EMPLOYEE}} sid={{SESSION_ID}} " +
      "env={{env | select:staging,prod | default=staging}} h={{hours | number:min=1:max=168 | default=24}} " +
      "clip={{CLIPBOARD}} sel={{SELECTED_TEXT}}";

    const res = renderSnippetContent(
      tpl,
      [],
      {
        USER_NAME: "spoofed_root",
        USER_ROLE: "superadmin",
        hours: "48",
      },
      {
        now: new Date("2026-12-26T10:05:09.000Z"),
        timezone: "Asia/Shanghai",
        userName: "alice",
        userRole: "user",
        activeProject: "payments-core",
        activeEmployee: "sre-bot",
        sessionId: "sess-42",
      },
    );

    expect(res.missingRequired).toEqual([]);
    expect(res.validationErrors).toEqual([]);
    expect(res.rendered).toBe(
      "[2026-12-26 18:05:09 Asia/Shanghai] alice(user) proj=payments-core emp=sre-bot sid=sess-42 env=staging h=48 clip= sel=",
    );
    expect(res.resolvedMacros).toMatchObject({
      CURRENT_DATE: "2026-12-26",
      CURRENT_TIME: "18:05:09",
      CURRENT_TIMEZONE: "Asia/Shanghai",
      USER_NAME: "alice",
      USER_ROLE: "user",
      ACTIVE_PROJECT: "payments-core",
      ACTIVE_EMPLOYEE: "sre-bot",
      SESSION_ID: "sess-42",
      CLIPBOARD: "",
      SELECTED_TEXT: "",
    });
  });

  it("renderSnippetContent 对非法类型化取值返回 validationErrors", () => {
    const vars = mergeVariablesWithContent(
      "{{env | select:staging,prod}} {{hours | number:min=1:max=168}} {{d | date}} {{b | boolean}} {{t | text:pattern=^INC-[0-9]+$}}",
      [],
    );
    const res = renderSnippetContent(
      "{{env | select:staging,prod}} {{hours | number:min=1:max=168}} {{d | date}} {{b | boolean}} {{t | text:pattern=^INC-[0-9]+$}}",
      vars,
      {
        env: "dev",
        hours: "999",
        d: "2026-02-31",
        b: "maybe",
        t: "BUG-1",
      },
    );
    expect(res.validationErrors.map((e) => e.name)).toEqual([
      "env",
      "hours",
      "d",
      "b",
      "t",
    ]);
  });

  it("getPromptSnippetMacroCatalog 返回完整宏清单与简写示例", () => {
    const catalog = getPromptSnippetMacroCatalog();
    const names = catalog.macros.map((m) => m.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "CURRENT_DATE",
        "CURRENT_TIME",
        "CURRENT_DATETIME",
        "CURRENT_TIMEZONE",
        "USER_NAME",
        "USER_ROLE",
        "ACTIVE_PROJECT",
        "ACTIVE_EMPLOYEE",
        "SESSION_ID",
        "CLIPBOARD",
        "SELECTED_TEXT",
      ]),
    );
    expect(catalog.shorthandExamples.length).toBeGreaterThanOrEqual(5);
    expect(catalog.supportedVariableTypes).toEqual([
      "text",
      "textarea",
      "select",
      "number",
      "date",
      "boolean",
    ]);
  });

  it("computePromptLineDiff 精确输出增删改行与行号", () => {
    const diff = computePromptLineDiff(
      "line1\nold2\nline3",
      "line1\nnew2\nline3\nline4",
    );
    expect(diff.stats).toEqual({ added: 2, removed: 1, unchanged: 2 });
    expect(diff.lines).toEqual([
      { kind: "context", content: "line1", oldLineNumber: 1, newLineNumber: 1 },
      {
        kind: "remove",
        content: "old2",
        oldLineNumber: 2,
        newLineNumber: null,
      },
      { kind: "add", content: "new2", oldLineNumber: null, newLineNumber: 2 },
      { kind: "context", content: "line3", oldLineNumber: 3, newLineNumber: 3 },
      { kind: "add", content: "line4", oldLineNumber: null, newLineNumber: 4 },
    ]);
  });
});

describe("PromptSnippetsService", () => {
  it("create 自动提取占位符、校验斜杠指令唯一性并写入 v1 不可变版本快照", async () => {
    const { repo, versionsStore, service } = createFixture();
    const { qb } = makeMockQueryBuilder({ one: null });
    repo.createQueryBuilder.mockReturnValue(qb);

    const view = await service.create(alice, {
      title: "发布前核验",
      content: "请检查 {{repo}} 的 {{branch}} 分支（日期 {{CURRENT_DATE}}）",
      variables: [{ name: "repo", required: true }],
      slashCommand: "/Pre-Deploy",
      tags: ["release", " release ", ""],
      commitMessage: "初始发布核验模板",
    });

    expect(view.ownerUserId).toBe(alice.id);
    expect(view.scope).toBe("private");
    expect(view.slashCommand).toBe("/pre-deploy");
    expect(view.tags).toEqual(["release"]);
    expect(view.variables).toEqual([
      { name: "repo", required: true },
      { name: "branch", label: "branch", required: false },
    ]);
    expect(versionsStore).toHaveLength(1);
    expect(versionsStore[0]).toMatchObject({
      snippetId: view.id,
      version: 1,
      title: "发布前核验",
      slashCommand: "/pre-deploy",
      commitMessage: "初始发布核验模板",
      authorUserId: alice.id,
    });
  });

  it("create 斜杠指令冲突返回 409 PROMPT_SNIPPET_SLASH_CONFLICT", async () => {
    const { repo, service } = createFixture();
    const { qb } = makeMockQueryBuilder({ one: makeSnippet() });
    repo.createQueryBuilder.mockReturnValue(qb);

    await expect(
      service.create(alice, {
        title: "冲突指令",
        content: "hello",
        slashCommand: "/weekly-check",
      }),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_SLASH_CONFLICT",
    });
  });

  it("list 按 scope 严格隔离他人私有片段并支持多条件过滤", async () => {
    const { repo, service } = createFixture();
    const { qb, calls } = makeMockQueryBuilder({
      many: [[makeSnippet()], 1],
    });
    repo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.list(alice, {
      scope: "all",
      q: "巡检",
      category: "ops",
      employeeId: "22222222-2222-4222-8222-222222222222",
      slash: "weekly",
      page: 1,
      pageSize: 20,
    });

    expect(res.total).toBe(1);
    expect(res.items).toHaveLength(1);
    const whereClause = calls.find((c) => c.method === "where");
    expect(whereClause?.args[0]).toContain("s.scope = :team");
    expect(whereClause?.args[0]).toContain("s.owner_user_id = :uid");
    expect(whereClause?.args[1]).toMatchObject({ uid: alice.id });

    const slashClause = calls.find(
      (c) =>
        c.method === "andWhere" && String(c.args[0]).includes("slash_command"),
    );
    expect(slashClause?.args[1]).toEqual({ slashPrefix: "/weekly%" });
  });

  it("非属主（包括管理员）访问他人私有片段及其版本历史一律 404，绝不泄露存在性", async () => {
    const { repo, service } = createFixture();
    repo.findOne.mockResolvedValue(
      makeSnippet({ ownerUserId: alice.id, scope: "private" }),
    );

    await expect(
      service.detail(bob, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
    await expect(
      service.detail(admin, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
    await expect(
      service.listVersions(bob, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
    await expect(
      service.diffVersion(admin, "11111111-1111-4111-8111-111111111111", 1),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
    await expect(
      service.render(bob, "11111111-1111-4111-8111-111111111111", {
        values: {},
      }),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
  });

  it("团队共享片段：普通非创建者改删与回滚报 403，ADMIN 可改删且落证归属断言", async () => {
    const { repo, service } = createFixture();
    const teamSnippet = makeSnippet({ ownerUserId: alice.id, scope: "team" });
    repo.findOne.mockResolvedValue(teamSnippet);

    await expect(
      service.update(bob, teamSnippet.id, { title: "篡改" }),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_FORBIDDEN",
    });
    await expect(service.remove(bob, teamSnippet.id)).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_FORBIDDEN",
    });
    await expect(
      service.restoreVersion(bob, teamSnippet.id, 1),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_FORBIDDEN",
    });

    await runOwnershipScope(async () => {
      await service.update(admin, teamSnippet.id, {
        title: "管理员规范化标题",
        commitMessage: "规范团队标题",
      });
      expect(hasOwnershipAssertion("prompt-snippet", "write")).toBe(true);
    });
    expect(repo.update).toHaveBeenCalledWith(
      { id: teamSnippet.id, ownerUserId: alice.id },
      expect.objectContaining({ title: "管理员规范化标题" }),
    );

    await runOwnershipScope(async () => {
      await service.remove(admin, teamSnippet.id);
      expect(hasOwnershipAssertion("prompt-snippet", "write")).toBe(true);
    });
    expect(repo.delete).toHaveBeenCalledWith({
      id: teamSnippet.id,
      ownerUserId: alice.id,
    });
  });

  it("版本历史全链路：create v1 → update v2 → listVersions → diff (previous/current) → restore v1 生成 v3 + 审计留痕", async () => {
    const { repo, versionsStore, audit, service } = createFixture();
    const { qb } = makeMockQueryBuilder({ one: null });
    repo.createQueryBuilder.mockReturnValue(qb);

    let liveSnippet: PromptSnippet | null = null;
    repo.save.mockImplementation(
      async (entity: PromptSnippet | PromptSnippet[]) => {
        if (!Array.isArray(entity)) {
          liveSnippet = entity;
        }
        return entity;
      },
    );
    repo.findOne.mockImplementation(async () => liveSnippet);
    repo.update.mockImplementation(
      async (_where: unknown, patch: Partial<PromptSnippet>) => {
        if (liveSnippet) {
          liveSnippet = {
            ...liveSnippet,
            ...patch,
            updatedAt: new Date("2026-12-26T12:00:00.000Z"),
          };
        }
        return { affected: 1 };
      },
    );

    // 1. Create -> v1
    const created = await service.create(alice, {
      title: "发布巡检 v1",
      content: "第一行\n检查 {{env | select:staging,prod | default=staging}}",
      scope: "team",
      commitMessage: "创建巡检模板",
    });

    // 2. Update -> v2
    await runOwnershipScope(async () => {
      await service.update(alice, created.id, {
        title: "发布巡检 v2",
        content:
          "第一行\n检查 {{env | select:staging,prod | default=prod}}\n附带窗口 {{hours | number:min=1:max=168 | default=24}}",
        commitMessage: "增加回溯小时参数",
      });
    });

    // 3. listVersions (team snippet visible to bob)
    const history = await service.listVersions(bob, created.id);
    expect(history.total).toBe(2);
    expect(history.latestVersion).toBe(2);
    expect(history.items.map((v) => v.version)).toEqual([2, 1]);
    expect(history.items[0].commitMessage).toBe("增加回溯小时参数");

    // 4. diffVersion v2 vs previous (v1)
    const diffPrev = await service.diffVersion(bob, created.id, 2, {
      compareTo: "previous",
    });
    expect(diffPrev.hasChanges).toBe(true);
    expect(diffPrev.titleChanged).toBe(true);
    expect(diffPrev.variablesChanged).toBe(true);
    expect(diffPrev.from.version).toBe(1);
    expect(diffPrev.to.version).toBe(2);
    expect(diffPrev.stats.added).toBe(2);
    expect(diffPrev.stats.removed).toBe(1);
    expect(diffPrev.unifiedDiff).toContain("--- v1");
    expect(diffPrev.unifiedDiff).toContain("+++ v2");

    // 5. diffVersion v1 vs current
    const diffCurrent = await service.diffVersion(bob, created.id, 1, {
      compareTo: "current",
    });
    expect(diffCurrent.from.label).toBe("v1");
    expect(diffCurrent.to.label).toBe("current");
    expect(diffCurrent.hasChanges).toBe(true);

    // 6. restoreVersion v1 -> writes v3 ("Restored from v1") + audit
    const restored = await runOwnershipScope(async () => {
      const res = await service.restoreVersion(admin, created.id, 1);
      expect(hasOwnershipAssertion("prompt-snippet", "write")).toBe(true);
      return res;
    });

    expect(restored.restoredFromVersion).toBe(1);
    expect(restored.newVersion).toBe(3);
    expect(restored.snippet.title).toBe("发布巡检 v1");
    expect(restored.snippet.content).toBe(
      "第一行\n检查 {{env | select:staging,prod | default=staging}}",
    );
    expect(restored.version.commitMessage).toBe("Restored from v1");
    expect(restored.version.authorUserId).toBe(admin.id);
    expect(versionsStore).toHaveLength(3);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "prompt_snippet.restore_version",
        resourceId: created.id,
        detail: expect.objectContaining({
          restoredFromVersion: 1,
          newVersion: 3,
          commitMessage: "Restored from v1",
        }),
      }),
    );
  });

  it("diffVersion / restoreVersion 查询不存在版本返回 404 PROMPT_SNIPPET_VERSION_NOT_FOUND", async () => {
    const { repo, service } = createFixture();
    repo.findOne.mockResolvedValue(makeSnippet());

    await expect(
      service.diffVersion(alice, "11111111-1111-4111-8111-111111111111", 99),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_VERSION_NOT_FOUND",
    });
    await expect(
      service.restoreVersion(alice, "11111111-1111-4111-8111-111111111111", 99),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_VERSION_NOT_FOUND",
    });
  });

  it("render 注入当前登录用户上下文宏，且仅在无缺失必填项且无类型校验错误时自增 usage_count", async () => {
    const { repo, service } = createFixture();
    const snippet = makeSnippet({
      content:
        "[{{USER_NAME}}/{{ACTIVE_PROJECT}}] 巡检 {{service}}({{env}}) 窗口 {{hours | number:min=1:max=168 | default=24}}h {{CLIPBOARD}}",
      variables: [
        { name: "service", label: "服务名", required: true },
        { name: "env", label: "环境", defaultValue: "prod", required: true },
        { name: "hours", type: "number", min: 1, max: 168, defaultValue: "24" },
      ],
    });
    repo.findOne.mockResolvedValue(snippet);

    const missing = await service.render(alice, snippet.id, { values: {} });
    expect(missing.missingRequired).toEqual(["service"]);
    expect(repo.increment).not.toHaveBeenCalled();

    const invalidType = await service.render(alice, snippet.id, {
      values: { service: "admin-api", hours: "500" },
    });
    expect(invalidType.missingRequired).toEqual([]);
    expect(invalidType.validationErrors).toHaveLength(1);
    expect(repo.increment).not.toHaveBeenCalled();

    const ok = await service.render(alice, snippet.id, {
      values: { service: "admin-api", hours: "12" },
      context: { activeProject: "core-billing", clipboard: "err=502" },
    });
    expect(ok.missingRequired).toEqual([]);
    expect(ok.validationErrors).toEqual([]);
    expect(ok.rendered).toBe(
      "[alice/core-billing] 巡检 admin-api(prod) 窗口 12h err=502",
    );
    expect(repo.increment).toHaveBeenCalledWith(
      { id: snippet.id, ownerUserId: alice.id },
      "usageCount",
      1,
    );
  });

  it("importLocal 按标题大小写不敏感幂等去重、跳过空正文并自动提取变量及初始化 v1 快照", async () => {
    const { repo, versionsStore, service } = createFixture();
    repo.find.mockResolvedValue([{ id: "existing-1", title: "已有常用语" }]);

    const res = await service.importLocal(alice, {
      entries: [
        {
          id: "local-1",
          title: "已有常用语",
          content: "重复项应跳过",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "local-2",
          title: "  ",
          content: "   ",
        },
        {
          id: "local-3",
          title: "日报模板",
          content: "整理 {{team}} 今日进展",
        },
        {
          id: "local-4",
          title: "日报模板",
          content: "同批重复标题应跳过",
        },
        {
          id: "local-5",
          content: "无标题条目默认截取正文前24字符作为标题展示测试",
        },
      ],
    });

    expect(res.imported).toBe(2);
    expect(res.skipped).toBe(3);
    expect(res.items[0].title).toBe("日报模板");
    expect(res.items[0].variables).toEqual([
      { name: "team", label: "team", required: false },
    ]);
    expect(res.items[1].title).toBe(
      "无标题条目默认截取正文前24字符作为标题展示测试".slice(0, 24),
    );
    expect(versionsStore).toHaveLength(2);
    expect(versionsStore[0].commitMessage).toBe("Imported from local library");
  });
});
