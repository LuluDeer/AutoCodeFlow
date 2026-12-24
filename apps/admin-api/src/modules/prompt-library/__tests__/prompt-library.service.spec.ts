import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { PromptLibraryService } from "../prompt-library.service";
import {
  extractPromptVariables,
  renderPromptBody,
} from "../prompt-template.util";

/**
 * W6-6 团队提示词库单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 变量提取：去重、按出现顺序、转义占位不计入；
 *  (b) 渲染：重复变量全部替换、转义输出字面量、缺失变量保留原文并上报；
 *  (c) 列表可见性：他人 private 不可见；team（无 key）/ org 全员可见；
 *  (d) 越权改他人 private → 404；可见 team 非属主改 → 403；属主改成功且版本 +1；
 *  (e) 归档后读取 409 ARCHIVED（owner）；
 *  (f) render 缺变量 → 400 + params.missing 全量列出；
 *  (g) use 走 increment（原子自增），不是读改写；
 *  (h) clone 生成私有副本 + 标题后缀；收藏两次仍只有一行（幂等）。
 */

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};

interface TemplateRow {
  id: string;
  title: string;
  description: string | null;
  body: string;
  category: string | null;
  variables: string[];
  visibility: "private" | "team" | "org";
  teamKey: string | null;
  ownerUserId: string;
  usageCount: number;
  version: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FavoriteRow {
  id: string;
  templateId: string;
  userId: string;
  createdAt: Date;
}

const BASE = new Date("2026-12-24T00:00:00Z");

const makeTemplate = (
  over: Partial<TemplateRow> & { id: string },
): TemplateRow => ({
  title: "示例模板",
  description: null,
  body: "hello",
  category: null,
  variables: [],
  visibility: "private",
  teamKey: null,
  ownerUserId: String(ALICE.id),
  usageCount: 0,
  version: 1,
  archivedAt: null,
  createdAt: BASE,
  updatedAt: BASE,
  ...over,
});

const escapeRegExp = (input: string): string =>
  input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** SQL LIKE 模式 → 正则（支持反斜杠转义、% 与 _ 通配，与 ILIKE 同语义）。 */
function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      out += escapeRegExp(pattern[i] ?? "");
      continue;
    }
    if (ch === "%") {
      out += ".*";
      continue;
    }
    if (ch === "_") {
      out += ".";
      continue;
    }
    out += escapeRegExp(ch);
  }
  return new RegExp("^" + out + "$", "i");
}

const matchField = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    switch (whereVal.type) {
      case "isNull":
        return rowVal === null || rowVal === undefined;
      case "in":
        return (whereVal.value as unknown[]).includes(rowVal);
      case "ilike":
        return (
          typeof rowVal === "string" &&
          likeToRegExp(String(whereVal.value)).test(rowVal)
        );
      default:
        return rowVal === whereVal.value;
    }
  }
  return rowVal === whereVal;
};

const matchWhere = (
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean => {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) =>
    matchField(expected, row[key]),
  );
};

const matchAny = (
  where: Record<string, unknown> | Record<string, unknown>[],
  row: Record<string, unknown>,
): boolean =>
  Array.isArray(where)
    ? where.some((branch) => matchWhere(branch, row))
    : matchWhere(where, row);

function makeTemplateRepo(source: TemplateRow[]) {
  const rows = source.map((row) => ({ ...row }));
  let autoId = 0;
  return {
    rows,
    findAndCount: jest.fn(
      async (opts: {
        where: Record<string, unknown> | Record<string, unknown>[];
      }) => {
        const matched = rows.filter((row) =>
          matchAny(opts.where, row as unknown as Record<string, unknown>),
        );
        return [matched.map((row) => ({ ...row })), matched.length];
      },
    ),
    findOne: jest.fn(
      async (opts: { where?: Record<string, unknown> }) =>
        rows.find((row) =>
          matchWhere(opts?.where, row as unknown as Record<string, unknown>),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = rows.find((row) =>
        matchWhere(opts.where, row as unknown as Record<string, unknown>),
      );
      if (!found) throw new Error("not found");
      return { ...found };
    }),
    create: jest.fn((entity: Partial<TemplateRow>) => {
      autoId += 1;
      return {
        id: "tpl-new-" + autoId,
        createdAt: BASE,
        updatedAt: BASE,
        ...entity,
      } as TemplateRow;
    }),
    insert: jest.fn(async (entity: TemplateRow) => {
      rows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        rows.forEach((row) => {
          if (!matchWhere(criteria, row as unknown as Record<string, unknown>))
            return;
          Object.assign(row, patch);
          row.updatedAt = new Date(BASE.getTime() + 1000);
          affected += 1;
        });
        return { affected };
      },
    ),
    /** 模拟 TypeORM increment（单条 SQL 自增，非读改写）。 */
    increment: jest.fn(
      async (
        criteria: Record<string, unknown>,
        propertyPath: string,
        value: number,
      ) => {
        let affected = 0;
        rows.forEach((row) => {
          if (!matchWhere(criteria, row as unknown as Record<string, unknown>))
            return;
          (row as unknown as Record<string, number>)[propertyPath] += value;
          affected += 1;
        });
        return { affected };
      },
    ),
  };
}

function makeFavoriteRepo(source: FavoriteRow[] = []) {
  const rows = source.map((row) => ({ ...row }));
  let autoId = 0;
  return {
    rows,
    find: jest.fn(async (opts: { where: Record<string, unknown> }) =>
      rows.filter((row) =>
        matchWhere(opts.where, row as unknown as Record<string, unknown>),
      ),
    ),
    create: jest.fn((entity: { templateId: string; userId: string }) => {
      autoId += 1;
      return { id: "fav-" + autoId, createdAt: BASE, ...entity };
    }),
    insert: jest.fn(async (entity: FavoriteRow) => {
      const duplicates = rows.some(
        (row) =>
          row.templateId === entity.templateId && row.userId === entity.userId,
      );
      if (duplicates) {
        // 模拟唯一索引冲突（PG 23505）
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }
      rows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (
          matchWhere(criteria, rows[i] as unknown as Record<string, unknown>)
        ) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
}

function makeService(templates: TemplateRow[], favorites: FavoriteRow[] = []) {
  const templateRepo = makeTemplateRepo(templates);
  const favoriteRepo = makeFavoriteRepo(favorites);
  const service = new PromptLibraryService(
    templateRepo as never,
    favoriteRepo as never,
  );
  return { service, templateRepo, favoriteRepo };
}

describe("prompt-template.util", () => {
  it("提取变量：去重、保持首次出现顺序、转义占位不计入", () => {
    expect(
      extractPromptVariables(
        "{{topic}} 与 {{ language }}，再来 {{topic}}，字面量 \\{{raw}}",
      ),
    ).toEqual(["topic", "language"]);
  });

  it("非法变量名不是占位符（不做表达式求值）", () => {
    expect(extractPromptVariables("{{a.b}} {{1x}} {{ x-y }}")).toEqual([]);
  });

  it("渲染：重复变量全部替换，转义输出字面量，缺失保留原文并上报", () => {
    const result = renderPromptBody("{{a}}-{{a}}-{{b}}-\\{{a}}", { a: "x" });
    expect(result.text).toBe("x-x-{{b}}-{{a}}");
    expect(result.missing).toEqual(["b"]);
    expect(result.usedVariables).toEqual(["a"]);
  });

  it("渲染：替换值里的 {{...}} 不二次展开（单 pass）", () => {
    const result = renderPromptBody("{{a}}", { a: "{{b}}" });
    expect(result.text).toBe("{{b}}");
    expect(result.missing).toEqual([]);
  });

  it("渲染：null 视为缺失，空串视为已填", () => {
    const nulls = renderPromptBody("{{a}}{{b}}", { a: null, b: "" });
    expect(nulls.missing).toEqual(["a"]);
    expect(nulls.text).toBe("{{a}}");
  });
});

describe("PromptLibraryService", () => {
  const rows: TemplateRow[] = [
    makeTemplate({
      id: "11111111-1111-4111-8111-111111111111",
      title: "Alice 私有",
      body: "私有 {{topic}}",
      variables: ["topic"],
      visibility: "private",
      ownerUserId: String(ALICE.id),
    }),
    makeTemplate({
      id: "22222222-2222-4222-8222-222222222222",
      title: "团队共享",
      body: "团队 {{topic}}",
      variables: ["topic"],
      visibility: "team",
      teamKey: null,
      ownerUserId: String(BOB.id),
      category: "写作",
    }),
    makeTemplate({
      id: "33333333-3333-4333-8333-333333333333",
      title: "组织模板",
      body: "组织 {{a}} {{b}}",
      variables: ["a", "b"],
      visibility: "org",
      ownerUserId: String(BOB.id),
    }),
    makeTemplate({
      id: "44444444-4444-4444-8444-444444444444",
      title: "Bob 私有",
      body: "bob {{topic}}",
      variables: ["topic"],
      visibility: "private",
      ownerUserId: String(BOB.id),
    }),
    makeTemplate({
      id: "55555555-5555-4555-8555-555555555555",
      title: "带团队键",
      body: "team key",
      visibility: "team",
      teamKey: "team-a",
      ownerUserId: String(BOB.id),
    }),
  ];

  it("列表只返回可见模板：他人 private / 带 teamKey 的 team 不出现", async () => {
    const { service } = makeService(rows);
    const list = await service.list(ALICE, { page: 1, pageSize: 20 });
    const ids = list.items.map((item) => item.id).sort();
    expect(ids).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ]);
  });

  it("列表支持 category / mine / favorites / q 过滤", async () => {
    const { service } = makeService(rows, [
      {
        id: "fav-1",
        templateId: "33333333-3333-4333-8333-333333333333",
        userId: String(ALICE.id),
        createdAt: BASE,
      },
    ]);

    const byCategory = await service.list(ALICE, {
      page: 1,
      pageSize: 20,
      category: "写作",
    });
    expect(byCategory.items.map((item) => item.id)).toEqual([
      "22222222-2222-4222-8222-222222222222",
    ]);

    const mine = await service.list(ALICE, {
      page: 1,
      pageSize: 20,
      mine: true,
    });
    expect(mine.items.map((item) => item.id)).toEqual([
      "11111111-1111-4111-8111-111111111111",
    ]);

    const favorites = await service.list(ALICE, {
      page: 1,
      pageSize: 20,
      favorites: true,
    });
    expect(favorites.items.map((item) => item.id)).toEqual([
      "33333333-3333-4333-8333-333333333333",
    ]);
    expect(favorites.items[0].favorited).toBe(true);

    const keyword = await service.list(ALICE, {
      page: 1,
      pageSize: 20,
      q: "组织",
    });
    expect(keyword.items.map((item) => item.id)).toEqual([
      "33333333-3333-4333-8333-333333333333",
    ]);
  });

  it("关键字里的 LIKE 元字符按字面量匹配（% 不会命中全表）", async () => {
    const { service } = makeService(rows);
    const result = await service.list(ALICE, { page: 1, pageSize: 20, q: "%" });
    expect(result.items).toEqual([]);
  });

  it("读取他人 private → 404", async () => {
    const { service } = makeService(rows);
    await expect(
      service.get(ALICE, "44444444-4444-4444-8444-444444444444"),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_NOT_FOUND" });
  });

  it("创建：variables 由正文提取，非 team 可见性清空 teamKey；非法可见性 400", async () => {
    const { service, templateRepo } = makeService([]);
    const created = await service.create(ALICE, {
      title: " 新模板 ",
      body: "请以 {{role}} 的口吻回答 {{topic}}",
      visibility: "team",
      teamKey: " team-a ",
    });
    expect(created.title).toBe("新模板");
    expect(created.variables).toEqual(["role", "topic"]);
    expect(created.teamKey).toBe("team-a");
    expect(templateRepo.rows[0].ownerUserId).toBe(String(ALICE.id));

    const org = await service.create(ALICE, {
      title: "组织模板",
      body: "无变量",
      visibility: "org",
      teamKey: "ignored",
    });
    expect(org.teamKey).toBeNull();

    await expect(
      service.create(ALICE, {
        title: "x",
        body: "y",
        // 绕过 DTO 直接喂非法值（内部调用不过 ValidationPipe）
        visibility: "public" as never,
      }),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_INVALID_VISIBILITY" });
  });

  it("越权改他人 private → 404；可见 team 非属主改 → 403；属主改成功且版本 +1", async () => {
    const { service, templateRepo } = makeService(rows);

    await expect(
      service.update(ALICE, "44444444-4444-4444-8444-444444444444", {
        title: "hack",
      }),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_NOT_FOUND" });

    await expect(
      service.update(ALICE, "22222222-2222-4222-8222-222222222222", {
        title: "hack",
      }),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_FORBIDDEN" });

    const updated = await service.update(
      ALICE,
      "11111111-1111-4111-8111-111111111111",
      { body: "改用 {{newVar}} 与 {{topic}}" },
    );
    expect(updated.version).toBe(2);
    expect(updated.variables).toEqual(["newVar", "topic"]);
    expect(
      templateRepo.rows.find(
        (row) => row.id === "11111111-1111-4111-8111-111111111111",
      )?.body,
    ).toBe("改用 {{newVar}} 与 {{topic}}");
  });

  it("ADMIN 可改他人模板（治理面）", async () => {
    const { service } = makeService(rows);
    const updated = await service.update(
      ADMIN,
      "44444444-4444-4444-8444-444444444444",
      { title: "管理员改名" },
    );
    expect(updated.title).toBe("管理员改名");
  });

  it("归档后：属主读取 → 409 ARCHIVED；他人 → 404", async () => {
    const { service } = makeService(rows);
    await service.remove(ALICE, "11111111-1111-4111-8111-111111111111");

    await expect(
      service.get(ALICE, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_ARCHIVED" });

    await expect(
      service.get(BOB, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_NOT_FOUND" });
  });

  it("render：缺变量 → 400 且 params.missing 全量列出；齐全时返回渲染正文", async () => {
    const { service } = makeService(rows);

    const failure = (await service
      .render(ALICE, "33333333-3333-4333-8333-333333333333", { a: "1" })
      .catch((err: unknown) => err)) as {
      errorCode?: string;
      params?: Record<string, unknown>;
      getStatus?: () => number;
    };
    expect(failure.errorCode).toBe("PROMPT_LIBRARY_MISSING_VARIABLES");
    expect(failure.params?.missing).toEqual(["b"]);
    expect(failure.getStatus?.()).toBe(400);

    const ok = await service.render(
      ALICE,
      "33333333-3333-4333-8333-333333333333",
      { a: "1", b: "2" },
    );
    expect(ok.text).toBe("组织 1 2");
    expect(ok.usedVariables).toEqual(["a", "b"]);
  });

  it("use：走 increment 原子自增，两次调用后计数为 2", async () => {
    const { service, templateRepo } = makeService(rows);
    const first = await service.use(
      ALICE,
      "22222222-2222-4222-8222-222222222222",
    );
    expect(first.usageCount).toBe(1);
    const second = await service.use(
      ALICE,
      "22222222-2222-4222-8222-222222222222",
    );
    expect(second.usageCount).toBe(2);

    expect(templateRepo.increment).toHaveBeenCalledTimes(2);
    expect(templateRepo.increment).toHaveBeenCalledWith(
      expect.objectContaining({ id: "22222222-2222-4222-8222-222222222222" }),
      "usageCount",
      1,
    );
    // 只走 increment，不得用 update 做「读 current + 1」
    expect(templateRepo.update).not.toHaveBeenCalled();
  });

  it("use：已归档 → 409", async () => {
    const { service } = makeService(rows);
    await service.remove(ALICE, "11111111-1111-4111-8111-111111111111");
    await expect(
      service.use(ALICE, "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_ARCHIVED" });
  });

  it("clone：复制为当前用户 private 副本，标题加 (副本)", async () => {
    const { service, templateRepo } = makeService(rows);
    const copy = await service.clone(
      ALICE,
      "22222222-2222-4222-8222-222222222222",
    );
    expect(copy.visibility).toBe("private");
    expect(copy.title).toBe("团队共享 (副本)");
    expect(copy.ownerUserId).toBe(String(ALICE.id));
    expect(copy.isMine).toBe(true);
    expect(copy.usageCount).toBe(0);
    expect(templateRepo.rows).toHaveLength(rows.length + 1);
  });

  it("收藏幂等：重复收藏仍只有一行；取消收藏幂等", async () => {
    const { service, favoriteRepo } = makeService(rows);
    const id = "33333333-3333-4333-8333-333333333333";

    await service.favorite(ALICE, id);
    await service.favorite(ALICE, id);
    expect(favoriteRepo.rows).toHaveLength(1);
    expect(favoriteRepo.rows[0]).toMatchObject({
      templateId: id,
      userId: String(ALICE.id),
    });

    await service.unfavorite(ALICE, id);
    expect(favoriteRepo.rows).toHaveLength(0);
    await service.unfavorite(ALICE, id);
    expect(favoriteRepo.rows).toHaveLength(0);
  });

  it("收藏不可见模板 → 404", async () => {
    const { service, favoriteRepo } = makeService(rows);
    await expect(
      service.favorite(ALICE, "44444444-4444-4444-8444-444444444444"),
    ).rejects.toMatchObject({ errorCode: "PROMPT_LIBRARY_NOT_FOUND" });
    expect(favoriteRepo.rows).toHaveLength(0);
  });
});
