import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { PromptSnippet } from "../entities/prompt-snippet.entity";
import {
  extractPlaceholders,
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

function createFixture() {
  let seq = 1;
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
  const service = new PromptSnippetsService(repo as never, null);
  return { repo, service };
}

describe("prompt-snippet-template.util", () => {
  it("extractPlaceholders 去重保序并支持花括号内空白", () => {
    expect(
      extractPlaceholders(
        "检查 {{ service }} 与 {{env}}，再次确认 {{service}}",
      ),
    ).toEqual(["service", "env"]);
  });

  it("mergeVariablesWithContent 保留显式声明并自动补齐缺失占位符", () => {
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
});

describe("PromptSnippetsService", () => {
  it("create 自动提取占位符并校验斜杠指令唯一性", async () => {
    const { repo, service } = createFixture();
    const { qb } = makeMockQueryBuilder({ one: null });
    repo.createQueryBuilder.mockReturnValue(qb);

    const view = await service.create(alice, {
      title: "发布前核验",
      content: "请检查 {{repo}} 的 {{branch}} 分支",
      variables: [{ name: "repo", required: true }],
      slashCommand: "/Pre-Deploy",
      tags: ["release", " release ", ""],
    });

    expect(view.ownerUserId).toBe(alice.id);
    expect(view.scope).toBe("private");
    expect(view.slashCommand).toBe("/pre-deploy");
    expect(view.tags).toEqual(["release"]);
    expect(view.variables).toEqual([
      { name: "repo", required: true },
      { name: "branch", label: "branch", required: false },
    ]);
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

  it("非属主（包括管理员）访问他人私有片段一律 404，绝不泄露存在性", async () => {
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
      service.render(bob, "11111111-1111-4111-8111-111111111111", {
        values: {},
      }),
    ).rejects.toMatchObject({
      errorCode: "PROMPT_SNIPPET_NOT_FOUND",
    });
  });

  it("团队共享片段：普通非创建者改删报 403，ADMIN 可改删且落证归属断言", async () => {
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

    await runOwnershipScope(async () => {
      await service.update(admin, teamSnippet.id, {
        title: "管理员规范化标题",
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

  it("render 仅在无缺失必填项时自增 usage_count", async () => {
    const { repo, service } = createFixture();
    const snippet = makeSnippet();
    repo.findOne.mockResolvedValue(snippet);

    const missing = await service.render(alice, snippet.id, { values: {} });
    expect(missing.missingRequired).toEqual(["service"]);
    expect(repo.increment).not.toHaveBeenCalled();

    const ok = await service.render(alice, snippet.id, {
      values: { service: "admin-api" },
    });
    expect(ok.missingRequired).toEqual([]);
    expect(ok.rendered).toBe("请巡检 admin-api 在 prod 环境的健康状态");
    expect(repo.increment).toHaveBeenCalledWith(
      { id: snippet.id, ownerUserId: alice.id },
      "usageCount",
      1,
    );
  });

  it("importLocal 按标题大小写不敏感幂等去重、跳过空正文并自动提取变量", async () => {
    const { repo, service } = createFixture();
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
  });
});
