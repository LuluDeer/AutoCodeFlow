import { FindOperator } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { SearchService } from "../search.service";
import { MIN_QUERY_LENGTH } from "../search.constants";

/**
 * W6-5 全局搜索服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 空 q / 过短 q → 400 SEARCH_QUERY_TOO_SHORT（不是空结果）；
 *  (b) 类型白名单：未知 type → 400 SEARCH_INVALID_TYPE；大小写不敏、顺序归一到白名单序；
 *  (c) LIKE 元字符转义：q="50%" 只命中字面含 "50%" 的行，不把 % 当通配符；
 *  (d) 权限过滤：用户只见本人任务 / 已发布 SOP 与本人草稿 / 已发布员工 /
 *      未归档且可见的知识库 / 本人会话 / enabled 且可见的技能 / 默认项目与成员项目；
 *      ADMIN 见全量；
 *  (e) 分组截断：超 limit 时只返回 limit 条且 truncated=true；
 *  (f) 建议接口只查四类、按 limit 截断。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const DEFAULT_PROJECT = "00000000-0000-0000-0000-000000000001";
const PROJECT_MEMBER = "11111111-1111-4111-8111-111111111111";
const PROJECT_OTHER = "22222222-2222-4222-8222-222222222222";

/** ILIKE 模式串 → 正则：反斜杠转义按字面量、% → .*、_ → .。 */
function ilikeToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      source += escapeRegExp(pattern[i] ?? "");
    } else if (ch === "%") {
      source += ".*";
    } else if (ch === "_") {
      source += ".";
    } else {
      source += escapeRegExp(ch);
    }
  }
  return new RegExp("^" + source + "$", "is");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) {
    switch (expected.type) {
      case "ilike":
        return (
          typeof actual === "string" &&
          ilikeToRegExp(String(expected.value)).test(actual)
        );
      // capability-visibility 的私有行谓词用 Like（PG 语义大小写敏感）。
      case "like":
        return (
          typeof actual === "string" &&
          new RegExp(ilikeToRegExp(String(expected.value)).source, "s").test(
            actual,
          )
        );
      case "in":
        return (expected.value as unknown[]).includes(actual);
      case "not":
        return actual !== expected.value;
      case "isNull":
        return actual === null || actual === undefined;
      default:
        throw new Error("unsupported FindOperator: " + String(expected.type));
    }
  }
  return actual === expected;
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) =>
    matchesValue(row[key], expected),
  );
}

interface FindArgs {
  where?: Record<string, unknown> | Record<string, unknown>[];
  order?: Record<string, "ASC" | "DESC">;
  take?: number;
}

/** 假仓储：支持 find（where 数组 = OR、对象 = AND、order/take）。 */
function makeRepo<T extends Record<string, unknown>>(source: T[]) {
  const rows = source.map((row) => ({ ...row }));
  return {
    rows,
    find: jest.fn(async (args: FindArgs = {}) => {
      const filters = Array.isArray(args.where)
        ? args.where
        : args.where
          ? [args.where]
          : [];
      let list =
        filters.length === 0
          ? [...rows]
          : rows.filter((row) =>
              filters.some((where) => matchesWhere(row, where)),
            );
      const order = args.order;
      if (order) {
        const keys = Object.keys(order);
        list = list.sort((a, b) => {
          for (const key of keys) {
            const direction = order[key] === "ASC" ? 1 : -1;
            const av = a[key] as unknown as string | number | Date;
            const bv = b[key] as unknown as string | number | Date;
            if (av === bv) continue;
            return (av > bv ? 1 : -1) * direction;
          }
          return 0;
        });
      }
      if (typeof args.take === "number") list = list.slice(0, args.take);
      return list.map((row) => ({ ...row }));
    }),
    findOne: jest.fn(async () => null),
  };
}

const T0 = new Date("2026-01-01T00:00:00Z");
const T1 = new Date("2026-02-01T00:00:00Z");
const T2 = new Date("2026-03-01T00:00:00Z");

function taskRow(over: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    name: "磁盘 50% 使用告警",
    description: null as string | null,
    status: "active",
    ownerUserId: ALICE.id as number | null,
    updatedAt: T0,
    ...over,
  };
}

type Row = Record<string, unknown>;

function makeService(over: {
  tasks?: Row[];
  projects?: Row[];
  members?: Row[];
  sops?: Row[];
  employees?: Row[];
  kbDocs?: Row[];
  sessions?: Row[];
  skills?: Row[];
}) {
  const tasks = makeRepo(over.tasks ?? [taskRow()]);
  const sops = makeRepo(over.sops ?? []);
  const employees = makeRepo(over.employees ?? []);
  const kbDocs = makeRepo(over.kbDocs ?? []);
  const sessions = makeRepo(over.sessions ?? []);
  const skills = makeRepo(over.skills ?? []);
  const projects = makeRepo(over.projects ?? []);
  const members = makeRepo(over.members ?? []);

  const service = new SearchService(
    tasks as never,
    sops as never,
    employees as never,
    kbDocs as never,
    sessions as never,
    skills as never,
    projects as never,
    members as never,
  );
  return {
    service,
    tasks,
    sops,
    employees,
    kbDocs,
    sessions,
    skills,
    projects,
  };
}

/** 断言被拒且带域内稳定码。 */
async function expectReject(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ errorCode: code });
  const err = await promise.catch((e: unknown) => e);
  expect((err as { getStatus: () => number }).getStatus()).toBe(status);
}

describe("SearchService", () => {
  it("空 q / 单字符 q 抛 SEARCH_QUERY_TOO_SHORT（400），不做全表扫", async () => {
    const { service, tasks } = makeService({});
    await expectReject(
      service.search(ALICE, { q: "" }),
      "SEARCH_QUERY_TOO_SHORT",
      400,
    );
    await expectReject(
      service.search(ALICE, { q: "  a  " }),
      "SEARCH_QUERY_TOO_SHORT",
      400,
    );
    await expectReject(
      service.search(ALICE, {}),
      "SEARCH_QUERY_TOO_SHORT",
      400,
    );
    expect(tasks.find).not.toHaveBeenCalled();
    expect(MIN_QUERY_LENGTH).toBe(2);
  });

  it("未知类型抛 SEARCH_INVALID_TYPE（400），合法类型大小写不敏且归一到白名单序", async () => {
    const { service } = makeService({});
    await expectReject(
      service.search(ALICE, { q: "告警", types: "tasks,unknown" }),
      "SEARCH_INVALID_TYPE",
      400,
    );

    const result = await service.search(ALICE, {
      q: "告警",
      types: "TASKS",
    });
    expect(result.groups.map((group) => group.type)).toEqual(["tasks"]);
    expect(result.query).toBe("告警");
  });

  it("对 q 做 LIKE 元字符转义：50% 只命中字面含 % 的行", async () => {
    const { service } = makeService({
      tasks: [
        taskRow({ id: "t-literal", name: "磁盘 50% 使用告警", updatedAt: T2 }),
        taskRow({
          id: "t-wildcard",
          name: "磁盘 50GB 使用告警",
          updatedAt: T1,
        }),
        taskRow({ id: "t-underscore", name: "磁盘 5_% 使用", updatedAt: T0 }),
      ],
    });

    const result = await service.search(ALICE, { q: "50%", types: "tasks" });
    const items = result.groups[0]?.items ?? [];
    expect(items.map((item) => item.id)).toEqual(["t-literal"]);
    expect(items[0]?.href).toBe("/tasks/t-literal");
  });

  it("非 ADMIN 只见本人任务；ADMIN 见全量", async () => {
    const tasks = [
      taskRow({ id: "t-own", ownerUserId: ALICE.id, updatedAt: T2 }),
      taskRow({ id: "t-other", ownerUserId: 99, updatedAt: T1 }),
      taskRow({ id: "t-null-owner", ownerUserId: null, updatedAt: T0 }),
    ];

    const userView = await makeService({ tasks }).service.search(ALICE, {
      q: "使用告警",
      types: "tasks",
    });
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual(["t-own"]);

    const adminView = await makeService({ tasks }).service.search(ADMIN, {
      q: "使用告警",
      types: "tasks",
    });
    expect(adminView.groups[0]?.items.map((item) => item.id)).toEqual([
      "t-own",
      "t-other",
      "t-null-owner",
    ]);
  });

  it("SOP：非 ADMIN 只见已发布与本人创建的草稿", async () => {
    const sops = [
      {
        id: "s-pub",
        title: "发布流程",
        slug: "release",
        status: "published",
        createdBy: "user:99",
        updatedAt: T2,
      },
      {
        id: "s-draft-own",
        title: "发布流程草稿",
        slug: "release-draft",
        status: "draft",
        createdBy: "user:2",
        updatedAt: T1,
      },
      {
        id: "s-draft-other",
        title: "发布流程他稿",
        slug: "release-other",
        status: "draft",
        createdBy: "user:99",
        updatedAt: T0,
      },
    ];

    const userView = await makeService({ sops }).service.search(ALICE, {
      q: "发布流程",
      types: "sops",
    });
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual([
      "s-pub",
      "s-draft-own",
    ]);
    expect(userView.groups[0]?.items[0]?.href).toBe("/sops?sop=s-pub");

    const adminView = await makeService({ sops }).service.search(ADMIN, {
      q: "发布流程",
      types: "sops",
    });
    expect(adminView.groups[0]?.items.map((item) => item.id)).toHaveLength(3);
  });

  it("员工：非 ADMIN 只见已发布", async () => {
    const employees = [
      {
        id: "e-pub",
        name: "财务小美",
        title: "会计",
        status: "published",
        updatedAt: T1,
      },
      {
        id: "e-draft",
        name: "财务小强",
        title: "出纳",
        status: "draft",
        updatedAt: T0,
      },
    ];
    const userView = await makeService({ employees }).service.search(ALICE, {
      q: "财务",
      types: "employees",
    });
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual(["e-pub"]);
    expect(userView.groups[0]?.items[0]?.href).toBe("/employees/e-pub");
  });

  it("知识库：剔除归档、他人 private；保留 authenticated / 本人 / 成员项目文档", async () => {
    const kbDocs = [
      {
        id: "kb-auth",
        title: "考勤制度",
        folder: "人事",
        visibility: "authenticated",
        ownerUserId: 99,
        projectId: null,
        archivedAt: null,
        updatedAt: T2,
      },
      {
        id: "kb-own-private",
        title: "考勤草稿",
        folder: "",
        visibility: "private",
        ownerUserId: ALICE.id,
        projectId: null,
        archivedAt: null,
        updatedAt: T1,
      },
      {
        id: "kb-other-private",
        title: "考勤他人",
        folder: "",
        visibility: "private",
        ownerUserId: 99,
        projectId: null,
        archivedAt: null,
        updatedAt: T1,
      },
      {
        id: "kb-project-member",
        title: "考勤项目",
        folder: "",
        visibility: "project",
        ownerUserId: 99,
        projectId: PROJECT_MEMBER,
        archivedAt: null,
        updatedAt: T0,
      },
      {
        id: "kb-project-other",
        title: "考勤他项目",
        folder: "",
        visibility: "project",
        ownerUserId: 99,
        projectId: PROJECT_OTHER,
        archivedAt: null,
        updatedAt: T0,
      },
      {
        id: "kb-archived",
        title: "考勤归档",
        folder: "",
        visibility: "authenticated",
        ownerUserId: 99,
        projectId: null,
        archivedAt: T0,
        updatedAt: T0,
      },
    ];
    const members = [
      {
        id: "m-1",
        projectId: PROJECT_MEMBER,
        userId: ALICE.id,
        role: "viewer",
      },
    ];

    const userView = await makeService({ kbDocs, members }).service.search(
      ALICE,
      { q: "考勤", types: "kbDocs" },
    );
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual([
      "kb-auth",
      "kb-own-private",
      "kb-project-member",
    ]);
    expect(userView.groups[0]?.items[0]?.href).toBe("/knowledge-base");
  });

  it("会话：只命中本人 createdBy token（user:<id> 与 user:<username>）", async () => {
    const sessions = [
      {
        id: "s-own-id",
        createdBy: "user:2",
        title: "离线排查",
        summary: null,
        kind: "incident",
        updatedAt: T2,
      },
      {
        id: "s-own-name",
        createdBy: "user:alice",
        title: "离线排查 2",
        summary: "摘要",
        kind: "incident",
        updatedAt: T1,
      },
      {
        id: "s-other",
        createdBy: "user:99",
        title: "离线排查 3",
        summary: null,
        kind: "incident",
        updatedAt: T0,
      },
      {
        id: "s-system",
        createdBy: null,
        title: "离线巡检",
        summary: null,
        kind: "ops_watch",
        updatedAt: T0,
      },
    ];
    const userView = await makeService({ sessions }).service.search(ALICE, {
      q: "离线",
      types: "sessions",
    });
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual([
      "s-own-id",
      "s-own-name",
    ]);
    expect(userView.groups[0]?.items[0]?.href).toBe(
      "/agent-sessions?session=s-own-id",
    );
  });

  it("技能：只命中 kind=skill 且 enabled；他人 private 不可见", async () => {
    const skills = [
      {
        id: "c-global",
        key: "browser",
        label: "浏览器技能",
        description: null,
        kind: "skill",
        enabled: true,
        visibility: "global",
        createdBy: null,
        owner: null,
        updatedAt: T2,
      },
      {
        id: "c-disabled",
        key: "browser-old",
        label: "浏览器技能旧版",
        description: null,
        kind: "skill",
        enabled: false,
        visibility: "global",
        createdBy: null,
        owner: null,
        updatedAt: T1,
      },
      {
        id: "c-private-own",
        key: "browser-mine",
        label: "浏览器技能私有",
        description: null,
        kind: "skill",
        enabled: true,
        visibility: "private",
        createdBy: "user:2|alice",
        owner: null,
        updatedAt: T1,
      },
      {
        id: "c-private-other",
        key: "browser-their",
        label: "浏览器技能他人",
        description: null,
        kind: "skill",
        enabled: true,
        visibility: "private",
        createdBy: "user:99|x",
        owner: null,
        updatedAt: T0,
      },
      {
        id: "c-mcp",
        key: "browser-mcp",
        label: "浏览器 MCP",
        description: null,
        kind: "mcp",
        enabled: true,
        visibility: "global",
        createdBy: null,
        owner: null,
        updatedAt: T0,
      },
    ];
    const userView = await makeService({ skills }).service.search(ALICE, {
      q: "浏览器",
      types: "skills",
    });
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual([
      "c-global",
      "c-private-own",
    ]);
  });

  it("项目：非 ADMIN 只见默认项目与成员项目", async () => {
    const projects = [
      {
        id: DEFAULT_PROJECT,
        name: "结算项目",
        description: null,
        updatedAt: T2,
      },
      {
        id: PROJECT_MEMBER,
        name: "结算合作项目",
        description: "成员项目",
        updatedAt: T1,
      },
      {
        id: PROJECT_OTHER,
        name: "结算他人项目",
        description: null,
        updatedAt: T0,
      },
    ];
    const members = [
      {
        id: "m-1",
        projectId: PROJECT_MEMBER,
        userId: ALICE.id,
        role: "editor",
      },
    ];

    const userView = await makeService({ projects, members }).service.search(
      ALICE,
      { q: "结算", types: "projects" },
    );
    expect(userView.groups[0]?.items.map((item) => item.id)).toEqual([
      DEFAULT_PROJECT,
      PROJECT_MEMBER,
    ]);
    expect(userView.groups[0]?.items[0]?.href).toBe(
      "/projects/" + DEFAULT_PROJECT,
    );
  });

  it("分组截断：超 limit 只返回 limit 条且 truncated=true", async () => {
    const tasks = [
      taskRow({ id: "t-1", name: "批量作业 1", updatedAt: T2 }),
      taskRow({ id: "t-2", name: "批量作业 2", updatedAt: T1 }),
    ];
    const result = await makeService({ tasks }).service.search(ALICE, {
      q: "批量作业",
      types: "tasks",
      limit: "1",
    });
    expect(result.groups[0]?.items.map((item) => item.id)).toEqual(["t-1"]);
    expect(result.truncated).toBe(true);
  });

  it("无命中的分组不出现在 groups；limit 非法值回落缺省", async () => {
    const result = await makeService({}).service.search(ALICE, {
      q: "不存在的关键词",
      limit: "abc",
    });
    expect(result.groups).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it("建议接口只查四类，轮转交错并按 limit 截断", async () => {
    const tasks = [
      taskRow({ id: "t-1", name: "日报 1", updatedAt: T2 }),
      taskRow({ id: "t-2", name: "日报 2", updatedAt: T1 }),
    ];
    const sops = [
      {
        id: "s-1",
        title: "日报流程",
        slug: "daily",
        status: "published",
        createdBy: "user:99",
        updatedAt: T0,
      },
    ];
    const { service, sessions } = makeService({ tasks, sops });

    const result = await service.suggest(ALICE, { q: "日报", limit: "3" });
    // 轮转交错：tasks[0] → sops[0] → tasks[1]，不是把 3 个名额全给第一类。
    expect(result.items.map((item) => item.id)).toEqual(["t-1", "s-1", "t-2"]);
    expect(result.items.map((item) => item.type)).toEqual([
      "tasks",
      "sops",
      "tasks",
    ]);
    expect(result.items).toHaveLength(3);
    // 建议面不碰会话：只查四类标题。
    expect(sessions.find).not.toHaveBeenCalled();
  });
});
