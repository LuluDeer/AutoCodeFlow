/**
 * R38 / P0-1：可见性谓词真值表（**单测级**，无 DB / 无 Nest）。
 *
 * 两件事必须**同时**成立，缺一条可见性就等于没做：
 *   ① 单行判定 `canViewCapability`（详情面）——私有/他项目行对非属主一律 false；
 *   ② 列表 WHERE `buildCapabilityListWhere`（列表面）——同一口径下推成 SQL 片段，
 *      且 `?visibility=` 只能**收窄**不能放宽（写成覆盖会让非 ADMIN 用
 *      `?visibility=private` 读到**全部**私人行）。
 *
 * typeorm 与 audit.service 按仓内既有做法做最小替身（capability.service.spec 先例）：
 * 前者只需要操作符构造器可观测，后者只需要 escapeLikePattern（其真实实现与元字符
 * 判据由 memory-private.spec 覆盖，这里只验证"调用它并包上 %"这一点）。
 */
jest.mock("typeorm", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Column: deco,
    CreateDateColumn: deco,
    Entity: deco,
    Index: deco,
    PrimaryGeneratedColumn: deco,
    UpdateDateColumn: deco,
    In: (values: unknown[]) => ({ __op: "in", values }),
    Like: (pattern: string) => ({ __op: "like", pattern }),
    ILike: (pattern: string) => ({ __op: "ilike", pattern }),
    Raw: (fn: (alias: string) => string, params?: Record<string, unknown>) => ({
      __op: "raw",
      fn,
      params,
    }),
  };
});

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
  // 与 audit.service 的 export function escapeLikePattern 同形（先反斜线再 %/_）。
  escapeLikePattern: (input: string) =>
    input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&"),
}));

jest.mock("../../users/entities/user.entity", () => ({
  UserRole: { ADMIN: "admin", USER: "user" },
}));

jest.mock("../dto/create-capability.dto", () => ({
  CAPABILITY_KINDS: ["skill", "mcp", "agent", "provider", "template"],
  CAPABILITY_VISIBILITIES: ["global", "project", "private"],
}));

import {
  buildCapabilityListWhere,
  canViewCapability,
  isAdminViewer,
  visibleScopeWhere,
  type CapabilityViewer,
} from "../capability-visibility";

type Where = Record<string, unknown>;

const ADMIN: CapabilityViewer = { id: 1, username: "root", role: "admin" };
const ALICE: CapabilityViewer = { id: 7, username: "alice", role: "user" };
const BOB: CapabilityViewer = { id: 8, username: "bob", role: "user" };
/** 无身份信息的主体（残缺/机器凭据）——必须按 fail-closed 处理。 */
const ANON: CapabilityViewer = {};

const row = (
  visibility: string,
  createdBy: string | null = null,
  owner: string | null = null,
) => ({ visibility, createdBy, owner });

describe("canViewCapability（R38 / P0-1 单行判定）", () => {
  it("ADMIN 不受收窄：三档可见性都看得到（治理面读者）", () => {
    expect(isAdminViewer(ADMIN)).toBe(true);
    expect(canViewCapability(row("global"), ADMIN)).toBe(true);
    expect(canViewCapability(row("private", "user:9|carol"), ADMIN)).toBe(true);
    expect(canViewCapability(row("project", "user:9|carol"), ADMIN)).toBe(true);
  });

  it("global：任何登录主体可见（含无身份信息的机器主体）", () => {
    expect(canViewCapability(row("global"), ALICE)).toBe(true);
    expect(canViewCapability(row("global"), ANON)).toBe(true);
    expect(canViewCapability(row("global"), undefined)).toBe(true);
  });

  it("private：只有属主可见（createdBy 与 owner 两条路径都算属主）", () => {
    expect(canViewCapability(row("private", "user:7|alice"), ALICE)).toBe(true);
    expect(canViewCapability(row("private", null, "user:7|alice"), ALICE)).toBe(
      true,
    );
    expect(canViewCapability(row("private", "user:8|bob"), ALICE)).toBe(false);
    expect(
      canViewCapability(row("private", null, "role:platform-eng"), ALICE),
    ).toBe(false);
    expect(canViewCapability(row("private", "user:7|alice"), BOB)).toBe(false);
  });

  it("private：按 id 判定，id 前缀不会跨号命中（user:7 不能命中 user:70）", () => {
    expect(canViewCapability(row("private", "user:70|alice"), ALICE)).toBe(
      false,
    );
  });

  it("private：历史裸 username 形态仍可命中（迁移前的 legacy 行）", () => {
    expect(canViewCapability(row("private", "alice"), ALICE)).toBe(true);
    expect(canViewCapability(row("private", "alice"), BOB)).toBe(false);
  });

  it("project：无项目归属列 ⇒ 非 ADMIN 一律不可见（fail-closed，方向不能反）", () => {
    expect(canViewCapability(row("project", "user:7|alice"), ALICE)).toBe(
      false,
    );
    expect(canViewCapability(row("project"), BOB)).toBe(false);
  });

  it("未知可见性值 fail-closed（不因为字段脏就放行）", () => {
    expect(canViewCapability(row("tenant", "user:7|alice"), ALICE)).toBe(false);
  });

  it("无身份信息的主体：private 不可见（不把'不知道是谁'当成'谁都能看'）", () => {
    expect(canViewCapability(row("private", "user:7|alice"), ANON)).toBe(false);
    expect(canViewCapability(row("private", "user:7|alice"), undefined)).toBe(
      false,
    );
  });
});

describe("visibleScopeWhere（R38 / P0-1 列表口径）", () => {
  it("ADMIN ⇒ 单元素空条件（不产生的额外谓词）", () => {
    expect(visibleScopeWhere(ADMIN)).toEqual([{}]);
  });

  it("普通主体 ⇒ global ∪ 自己的 private（按 id 前缀 + legacy 裸 username）", () => {
    const where = visibleScopeWhere(ALICE) as Where[];
    expect(where[0]).toEqual({ visibility: "global" });
    const privateRows = where.slice(1);
    expect(privateRows.length).toBeGreaterThan(0);
    for (const r of privateRows) {
      expect(r.visibility).toBe("private");
      // 每一行都必须带属主谓词——裸 { visibility: 'private' } 就是"看到全部私人行"。
      expect(r.createdBy !== undefined || r.owner !== undefined).toBe(true);
    }
    const idLike = privateRows.filter(
      (r) => (r.createdBy as Where | undefined)?.__op === "like",
    );
    expect(idLike.length).toBeGreaterThan(0);
    expect((idLike[0].createdBy as Where).pattern).toBe("user:7|%");
  });

  it("无身份信息的主体 ⇒ 只有 global（fail-closed）", () => {
    expect(visibleScopeWhere(ANON)).toEqual([{ visibility: "global" }]);
  });
});

describe("buildCapabilityListWhere（R38 / P0-1 过滤下推）", () => {
  it("?visibility= 只收窄不放宽：非 ADMIN 指定 private 时没有裸 private 行", () => {
    const where = buildCapabilityListWhere(ALICE, {
      visibility: "private",
    }) as Where[];
    expect(where.length).toBeGreaterThan(0);
    for (const r of where) {
      expect(r.visibility).toBe("private");
      expect(r.createdBy !== undefined || r.owner !== undefined).toBe(true);
    }
  });

  it("?visibility=global 对非 ADMIN 只剩 global 行（不会凭空造出 private 全量）", () => {
    const where = buildCapabilityListWhere(ALICE, {
      visibility: "global",
    }) as Where[];
    expect(where).toEqual([{ visibility: "global" }]);
  });

  it("ADMIN + visibility 过滤 ⇒ 单行带该值（列表可用同一下拉）", () => {
    expect(buildCapabilityListWhere(ADMIN, { visibility: "project" })).toEqual([
      { visibility: "project" },
    ]);
  });

  it("kind 精确匹配下推到每一行可见性条件上", () => {
    const where = buildCapabilityListWhere(ADMIN, { kind: "mcp" }) as Where[];
    expect(where).toEqual([{ kind: "mcp" }]);
  });

  it("sourceType 下推成 jsonb 表达式（source ->> 'type'），带参数化值", () => {
    const where = buildCapabilityListWhere(ADMIN, {
      sourceType: "git",
    }) as Where[];
    const raw = where[0].source as Where;
    expect(raw.__op).toBe("raw");
    expect((raw.fn as (a: string) => string)("c.source")).toBe(
      "c.source ->> 'type' = :sourceType",
    );
    expect(raw.params).toEqual({ sourceType: "git" });
  });

  it("q ⇒ key/label/description 三列 OR（每行可见性条件各展开成三条）", () => {
    const where = buildCapabilityListWhere(ALICE, { q: "browser" }) as Where[];
    // 可见性行数 × 3（三列 OR）——比不传 q 时多出两倍，说明是 OR 而不是覆盖。
    const scopeRows = visibleScopeWhere(ALICE).length;
    expect(where.length).toBe(scopeRows * 3);
    const columns = new Set(
      where.map((r) => {
        for (const key of ["key", "label", "description"]) {
          if ((r[key] as Where | undefined)?.__op === "ilike") return key;
        }
        return "none";
      }),
    );
    expect([...columns].sort()).toEqual(["description", "key", "label"]);
  });

  it("q 的元字符转义：'50%' 按字面量匹配，不当通配符", () => {
    const where = buildCapabilityListWhere(ADMIN, { q: "50%" }) as Where[];
    const like = (where[0].key as Where).pattern;
    expect(like).toBe("%50\\%%");
  });

  it("q 全空白视同未传（不生成空 ILIKE）", () => {
    expect(buildCapabilityListWhere(ADMIN, { q: "   " })).toEqual([{}]);
  });
});
