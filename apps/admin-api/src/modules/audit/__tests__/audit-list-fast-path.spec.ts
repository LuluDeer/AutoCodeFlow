import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AuditService, escapeLikePattern } from "../audit.service";
import { AuditLog } from "../entities/audit-log.entity";

/**
 * R6（api-runtime-round2）：审计列表的 `action` 过滤从 `ILIKE '%…%'` 改成
 * **等值**（`= :action`），且 COUNT 与页查询并行。
 *
 * 本文件专门钉两件单测里最容易"看起来绿"的事：
 *
 *   ① **结果等价**（验收 c）：同一份夹具下，等值实现与旧 ILIKE 实现在
 *      「值来自 `GET /audit/actions` 的精确动作名」这一**文档化用法**上，
 *      行集、顺序、total、分页切片必须逐条相同。为了这一步有意义，假仓库
 *      **按生产实际发出的谓词形态**执行（`=` 用相等、`ILIKE` 用子串），
 *      而不是永远按"更正确"的那一种跑——否则把生产改回 ILIKE 时本文件照样
 *      全绿（ADR-008："mock 比生产更正确"的老坑，本仓已踩过两次）。
 *
 *   ② **反证**（验收 d）：断言本身必须"有齿"——把 action 谓词改回
 *      `ILIKE '%…%'` 时，①的等价用例与等值参数断言必须变红。文件末尾既给了
 *      源码守卫（`log.action = :action` 必须存在、不带 Like 的 `:action`
 *      ILIKE 必须不存在），也给"守卫确实能拒绝旧写法"的自检。
 *
 * 语义边界（**有意**改变、已在此显式登记）：`action` 一旦是自由文本片段
 * （如 `auth`），等值不再命中 `auth.login`。这是 R6 的代价，出口是显式的
 * `actionLike`（保留子串检索）。见下方 "语义边界自我声明" 用例与
 * `applyAuditFilters` 的 action 段注释。
 */

interface Row {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  result: string;
  ip: string | null;
  createdAt: Date;
}

/**
 * 夹具：5 个动作、10 行，其中 `task.trigger` 两行**同毫秒**（专打排序决胜键），
 * 且每个动作名都不是另一个动作名的子串——于是"等值"与"子串"在本夹具上
 * 对**精确动作名**必然给出同一行集，等价性断言才有意义（若夹具里存在
 * `auth.login` 与 `auth.login_failed`，两者本就该给出不同的行，等值就不是
 * 等价改造而是语义变更）。
 */
const T = (iso: string) => new Date(iso);

const ROWS: Row[] = [
  ...[
    [10, "auth.login", "admin", "2026-01-01T00:00:10.000Z"],
    [9, "auth.login", "admin", "2026-01-01T00:00:09.000Z"],
    [8, "auth.login", "ops", "2026-01-01T00:00:08.000Z"],
    [7, "auth.logout", "admin", "2026-01-01T00:00:07.000Z"],
    [6, "auth.logout", "ops", "2026-01-01T00:00:06.000Z"],
    [5, "task.trigger", "admin", "2026-01-01T00:00:05.500Z"],
    [4, "task.trigger", "ops", "2026-01-01T00:00:05.500Z"],
    [3, "task.trigger", "ops", "2026-01-01T00:00:03.000Z"],
    [2, "user.update", "admin", "2026-01-01T00:00:02.000Z"],
    [1, "apikey.used", "ops", "2026-01-01T00:00:01.000Z"],
  ].map(([id, action, username, at]) => ({
    id: id as number,
    userId: username === "admin" ? 1 : 2,
    username: username as string,
    action: action as string,
    resource: (action as string).split(".")[0],
    resourceId: `r-${id}`,
    result: "success",
    ip: "10.0.0.1",
    createdAt: T(at as string),
  })),
];

/** 旧实现的排序契约（A-8）：`createdAt DESC, id DESC`——两条路径同款。 */
const compareDesc = (a: Row, b: Row): number => {
  const t = b.createdAt.getTime() - a.createdAt.getTime();
  if (t !== 0) return t;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

const escapeRe = (ch: string) => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 把 PG 的 LIKE 模式串翻译成等价正则（只支持本端点会用到的语法）：
 *   · `%` → 任意串；`_` → 任意单字符；
 *   · `\x` → 字面量 x（`escapeLikePattern` 产出的形态）。
 *
 * 单独实现（而不是 `String.includes`）是刻意的：`%a\_b%` 必须**不**匹配
 * `aXb`——否则"转义"这条既有承诺在本文件里没人守。
 */
const likeToRegExp = (pattern: string, caseInsensitive: boolean): RegExp => {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[++i];
      if (next === undefined) {
        out += escapeRe("\\");
        break;
      }
      out += escapeRe(next);
      continue;
    }
    if (ch === "%") {
      out += "[\\s\\S]*";
      continue;
    }
    if (ch === "_") {
      out += "[\\s\\S]";
      continue;
    }
    out += escapeRe(ch);
  }
  return new RegExp(`${out}$`, caseInsensitive ? "i" : "");
};

/** 生产发出的**谓词形态**（不是"我以为是的那一种"）。 */
type Predicate = (r: Row) => boolean;

const buildPredicate = (
  rawSql: string,
  params: Record<string, unknown>,
): Predicate => {
  const sql = rawSql.trim();
  if (sql === "log.action = :action") {
    const needle = String(params.action);
    return (r) => r.action === needle;
  }
  if (sql === "log.action ILIKE :actionLike") {
    const re = likeToRegExp(String(params.actionLike), true);
    return (r) => re.test(r.action);
  }
  if (sql === "log.username ILIKE :username") {
    const re = likeToRegExp(String(params.username), true);
    return (r) => re.test(r.username ?? "");
  }
  if (sql === "log.resource = :resource") {
    const needle = String(params.resource);
    return (r) => r.resource === needle;
  }
  if (sql === "log.resourceId = :resourceId") {
    const needle = String(params.resourceId);
    return (r) => r.resourceId === needle;
  }
  if (sql === "log.userId = :userId") {
    const needle = Number(params.userId);
    return (r) => r.userId === needle;
  }
  if (sql === "log.result = :result") {
    const needle = String(params.result);
    return (r) => r.result === needle;
  }
  // 认不出的谓词**直接炸**：静默忽略会让"过滤没生效"看起来像"过滤生效且命中"。
  throw new Error(`假仓库不认识这条谓词：${sql}`);
};

/** 内存假仓库：按已装配的谓词真的过滤 / 排序 / 分页。 */
function makeAuditRepo(rowset: () => Row[]) {
  const state = {
    /** 页查询入口调用次数（并行断言用）。 */
    getManyCalls: 0,
    getCountCalls: 0,
    /**
     * **并行性证据**：COUNT 触发那一刻，页查询是否已经在途。
     *
     * 生产实现是 `Promise.all([qb.getMany(), countQb.getCount()])` —— 两块
     * 查询在同一个同步块内被发起，故 getCount 执行时 `rowsInFlight` 为 true。
     * 串行实现（`const total = await countQb.getCount()` 先落定、再 getMany）
     * 下它只会是 false。
     */
    countWhileRowsPending: null as boolean | null,
  };
  let rowsInFlight = false;

  const exec = (
    preds: Predicate[],
    take: number | null,
    skip: number | null,
  ) => {
    let rows = rowset().filter((r) => preds.every((p) => p(r)));
    rows = [...rows].sort(compareDesc);
    if (skip != null) rows = rows.slice(skip);
    return take == null ? rows : rows.slice(0, take);
  };

  const makeQb = (initial: Predicate[] = []) => {
    const preds: Predicate[] = [...initial];
    let take: number | null = null;
    let skip: number | null = null;
    const qb: any = {
      orderBy: jest.fn(() => qb),
      addOrderBy: jest.fn(() => qb),
      andWhere: jest.fn((sql: string, params: Record<string, unknown>) => {
        preds.push(buildPredicate(sql, params));
        return qb;
      }),
      skip: jest.fn((n: number) => {
        skip = n;
        return qb;
      }),
      take: jest.fn((n: number) => {
        take = n;
        return qb;
      }),
      getMany: jest.fn(() => {
        state.getManyCalls += 1;
        const result = exec(preds, take, skip);
        rowsInFlight = true;
        // 结果在**微任务**里落定：`Promise.all([getMany(), getCount()])` 在同一个
        // 同步块内发起两块查询，于是 getCount 执行时 rowsInFlight 仍为 true。
        // 串行实现（先 await count）下 getCount 执行时它还是 false。
        return new Promise<Row[]>((resolve) => {
          queueMicrotask(() => {
            rowsInFlight = false;
            resolve(result);
          });
        });
      }),
      getCount: jest.fn(async () => {
        state.getCountCalls += 1;
        // 页查询是否**已经在途**（Promise.all 的并行证据）
        state.countWhileRowsPending = rowsInFlight;
        return exec(preds, null, null).length;
      }),
      // R6：clone 必须是**独立快照**（真 typeorm 给独立 expressionMap）。
      clone: jest.fn(() => makeQb(preds)),
    };
    return qb;
  };

  const repo: any = {
    createQueryBuilder: jest.fn(() => makeQb()),
    create: jest.fn((d: unknown) => d),
    save: jest.fn((e: unknown) => Promise.resolve(e)),
    find: jest.fn(),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
  };

  return { repo, state };
}

const build = async (rowset: () => Row[]) => {
  const made = makeAuditRepo(rowset);
  const module = await Test.createTestingModule({
    providers: [
      AuditService,
      { provide: getRepositoryToken(AuditLog), useValue: made.repo },
      { provide: DataSource, useValue: { transaction: jest.fn() } },
    ],
  }).compile();
  return { service: module.get(AuditService), ...made };
};

// ─── 旧实现（改造前）的参照实现：`log.action ILIKE '%<转义后的值>%'` ─────────
const legacyActionPage = (action: string, page: number, pageSize: number) => {
  const pattern = `%${escapeLikePattern(action.trim().slice(0, 100))}%`;
  const re = likeToRegExp(pattern, true);
  const hit = ROWS.filter((r) => re.test(r.action)).sort(compareDesc);
  return {
    ids: hit.slice((page - 1) * pageSize, page * pageSize).map((r) => r.id),
    total: hit.length,
  };
};

describe("R6 审计列表 action 等值快路径（GET /audit）", () => {
  // ── 验收 c：结果与旧实现一致（同夹具）──────────────────────────────────
  describe("验收 c：精确动作名（枚举端点给出的值）下结果与旧 ILIKE 实现逐条一致", () => {
    const enumValues = [
      "auth.login",
      "auth.logout",
      "task.trigger",
      "user.update",
      "apikey.used",
    ];

    it.each(enumValues)(
      "action=%s：每一页的行集、顺序、total 都与旧实现相同",
      async (value) => {
        const { service } = await build(() => ROWS);
        for (const page of [1, 2, 3]) {
          const pageSize = 4;
          const res = await service.findAll({ action: value, page, pageSize });
          const legacy = legacyActionPage(value, page, pageSize);
          expect(res.data.map((r) => r.id)).toEqual(legacy.ids);
          // total 是**过滤后的真实总数**，与旧 getManyAndCount 同值同量纲
          expect(res.total).toBe(legacy.total);
        }
      },
    );

    it("等价性的前提被夹具满足（没有动作名是另一个动作名的子串）", () => {
      for (const a of enumValues) {
        for (const b of enumValues) {
          if (a === b) continue;
          expect(b.toLowerCase().includes(a.toLowerCase())).toBe(false);
        }
      }
    });

    it("排序与分页边界不变：pageSize 上限 100、skip=(page-1)*pageSize", async () => {
      const { service, repo } = await build(() => ROWS);
      await service.findAll({
        action: "task.trigger",
        page: 3,
        pageSize: 9999,
      });
      const qb = repo.createQueryBuilder.mock.results[0].value;
      expect(qb.take).toHaveBeenCalledWith(100);
      expect(qb.skip).toHaveBeenCalledWith(200);
    });

    it("过滤结果与固定排序组合后仍无重复、无丢行（同毫秒两行都在）", async () => {
      const { service } = await build(() => ROWS);
      const res = await service.findAll({
        action: "task.trigger",
        page: 1,
        pageSize: 20,
      });
      expect(res.data.map((r) => r.id)).toEqual([5, 4, 3]);
      expect(res.total).toBe(3);
    });
  });

  // ── 验收 b：count 与页查询并行（时序断言）────────────────────────────────
  describe("验收 b：COUNT 与页查询同时在途", () => {
    it("getMany 与 getCount 并发（不是 count → rows 的串行链）", async () => {
      const { service, repo, state } = await build(() => ROWS);
      await service.findAll({ action: "auth.login", page: 1, pageSize: 4 });

      expect(state.getManyCalls).toBe(1);
      expect(state.getCountCalls).toBe(1);
      // 时序断言：COUNT 发出时页查询**仍在途**（同一个 Promise.all 的同步块）
      expect(state.countWhileRowsPending).toBe(true);

      // count 侧是独立快照，且从未被施加分页（clone 取在 skip/take 之前）
      const qb = repo.createQueryBuilder.mock.results[0].value;
      const countSide = qb.clone.mock.results[0].value;
      expect(countSide.getCount).toHaveBeenCalledTimes(1);
      expect(countSide.skip).not.toHaveBeenCalled();
      expect(countSide.take).not.toHaveBeenCalled();
    });
  });

  // ── 语义边界自我声明（**有意**改变，不是回归）────────────────────────────
  describe("语义边界：自由文本片段不再命中（出口是显式的 actionLike）", () => {
    it("action='auth' 在旧实现命中 5 行，等值实现命中 0 行（前端须改传 actionLike）", async () => {
      const { service } = await build(() => ROWS);
      const res = await service.findAll({ action: "auth" });
      expect(res.total).toBe(0);
      // 旧实现的答案（子串）留在这里作为对照，防止将来有人"顺手改回子串"
      // 却以为只是优化：这是一次**可感知的语义收紧**。
      expect(legacyActionPage("auth", 1, 20).total).toBe(5);
    });

    it("同一片段改传 actionLike 后回到子串语义（能力没丢，只是要显式要）", async () => {
      const { service } = await build(() => ROWS);
      const res = await service.findAll({
        actionLike: "auth",
        page: 1,
        pageSize: 20,
      });
      expect(res.total).toBe(5);
      // createdAt DESC, id DESC：10,9,8 是 auth.login，7,6 是 auth.logout
      expect(res.data.map((r) => r.id)).toEqual([10, 9, 8, 7, 6]);
    });
  });

  // ── 验收 d：反证——把 action 改回 ILIKE，验收 a/c 必须变红 ─────────────────
  describe("验收 d：反证（守卫必须有齿）", () => {
    /** 等值判据：action 谓词是 `=`，且绑定值里没有 `%`。 */
    const assertEqualityActionPredicate = (
      calls: Array<[string, Record<string, unknown>?]>,
    ) => {
      expect(calls).toHaveLength(1);
      const [sql, params] = calls[0];
      expect(sql).toBe("log.action = :action");
      expect(String(params?.action)).not.toContain("%");
      expect(sql).not.toContain("ILIKE");
    };

    it("生产实现下发的谓词通过等值判据", async () => {
      const { service, repo } = await build(() => ROWS);
      await service.findAll({ action: "auth.login" });
      const qb = repo.createQueryBuilder.mock.results[0].value;
      assertEqualityActionPredicate(
        qb.andWhere.mock.calls as Array<[string, Record<string, unknown>?]>,
      );
    });

    it("有齿校验：把谓词换回旧写法（ILIKE '%…%'）时判据立刻抛错", () => {
      // 这一条是"断言本身有效"的自检——旧写法必须被同一判据拒绝，
      // 否则上面那条通过与否都不说明任何问题。
      expect(() =>
        assertEqualityActionPredicate([
          ["log.action ILIKE :action", { action: "%auth.login%" }],
        ]),
      ).toThrow();
      // 反例也覆盖"值里混了 %"（前导通配）这种半改状态
      expect(() =>
        assertEqualityActionPredicate([
          ["log.action = :action", { action: "%auth.login%" }],
        ]),
      ).toThrow();
    });

    it("源码守卫：action 分支是 `=`，不存在不带 Like 的 `:action` ILIKE", () => {
      const rawSrc = readFileSync(
        join(__dirname, "..", "audit.service.ts"),
        "utf-8",
      );
      // 剥注释：本文件的头注与源码注释里**引用**了旧写法（`ILIKE '%x%'`）
      // 作为反例说明，不剥的话守卫会把"解释缺陷的注释"当成缺陷本身。
      const src = rawSrc
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(src).toMatch(/log\.action = :action/);
      // 模糊只允许挂在 actionLike 上（`:action` 后面不能跟 Like 以外的东西）
      expect(src).not.toMatch(/log\.action ILIKE :action(?!Like)/);
      // 有齿校验：旧字符串形态确实会被上面那条正则命中
      expect("log.action ILIKE :action").toMatch(
        /log\.action ILIKE :action(?!Like)/,
      );
      expect("log.action ILIKE :actionLike").not.toMatch(
        /log\.action ILIKE :action(?!Like)/,
      );
    });
  });
});
