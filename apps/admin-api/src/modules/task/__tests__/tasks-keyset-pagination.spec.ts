import { BadRequestException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { DataSource } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { DECORATORS } from "@nestjs/swagger";
import { TaskService } from "../task.service";
import {
  Task,
  TaskRuntime,
  TaskStatus,
  TaskTriggerType,
} from "../entities/task.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
import { ExecutionReport } from "../../metrics/entities/execution-report.entity";
import { PaginatedTaskListDto } from "../dto/task-response.dto";
import { decodeKeysetCursor } from "../../../common/utils/keyset-cursor.util";

/**
 * §2.1 游标分页（推广到 `GET /tasks`）· **服务层**定向 spec。
 *
 * 与 `executions-keyset-pagination.spec.ts` 同构，但它面对的端点更复杂，
 * 故三条验收线各自多一层：
 *
 *   ① **不带 cursor 时旧路径逐字节不变**——任务书硬要求，且本端点比 executions
 *      多了 sortBy / lastStatus / fields 三个正交开关，任何一个被新代码碰到都会
 *      在四端造成回归。故逐键比对 + JSON 逐字节比对 + `"nextCursor" in res === false`
 *      三条全上，并额外钉住"旧路径仍走 findAndCount 且 order 是默认的
 *      createdAt DESC"。
 *
 *   ② **带 cursor 时翻完 N 页不漏不重**——造一批**同一 createdAt** 的任务专打
 *      决胜键；并且断言 SQL 参数绑的是 **`Date` 而不是字符串**（这是本轮实测出的
 *      时区陷阱：naive `timestamp` + 会话 UTC+8 下，字符串参数会让游标早 8 小时，
 *      静默跳过大量行，见 task.service.findAllByKeyset 头注）。
 *
 *   ③ **不可组合的参数一律 400**——sortBy / lastStatus 与 cursor 同时给出必须
 *      显式拒绝，绝不静默组合出语义错乱的结果；非法游标同样 400 且**不降级**到
 *      第一页（降级 = 翻页死循环）。
 *
 * ## 为什么用"内存表 + 真元组过滤"的假仓库，而不是断言 SQL 字符串
 *
 * 只断言 `andWhere` 被调过、或 SQL 里含某子串，**证明不了不漏不重**——排序方向
 * 反了、决胜键写反、毫秒桶算错，SQL 字符串看起来都可以是对的。这里让假仓库真的
 * 按 `(createdAt DESC, id DESC)` 排序、真的执行**行值比较**的字典序判断，于是
 * "翻完所有页收集到的 id 集合 === 全量 id 集合且无重复"成为可判定的事实。
 *
 * ⚠️ 关键：本假仓库把 `createdAt` 建模到**微秒**（`Row.micro`），因为真实列就是
 * `timestamp(6)`。若只建模毫秒，"同毫秒不同微秒"的行会被视为相等，**毫秒半开
 * 区间那版缺陷就永远测不出来**——这正是它当初能全绿的原因。把生产改回半开区间
 * 时，下方「同毫秒不同微秒」与「游标行被删除」两条用例会红。
 */

import {
  Row,
  SAME_INSTANT,
  compareDesc,
  makeRows,
  makeTaskRepo,
} from "./helpers-task-keyset-fake-repo";

describe("§2.1 TaskService.findAll — OFFSET / keyset 双路径", () => {
  let service: TaskService;
  let rowset: Row[];
  let taskRepo: ReturnType<typeof makeTaskRepo>["repo"];
  let state: ReturnType<typeof makeTaskRepo>["state"];

  const build = async () => {
    const made = makeTaskRepo(rowset);
    taskRepo = made.repo;
    state = made.state;
    const noopRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      save: jest.fn((e: unknown) => Promise.resolve(e)),
      create: jest.fn((e: unknown) => e),
      createQueryBuilder: jest.fn(() => ({})),
    };
    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: noopRepo },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: noopRepo },
        { provide: getRepositoryToken(TaskVersion), useValue: noopRepo },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: SchedulerService,
          useValue: { stop: jest.fn(), scheduleOne: jest.fn() },
        },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        { provide: ConfigService, useValue: { get: jest.fn(() => "") } },
        { provide: ExecutorService, useValue: {} },
        {
          provide: DomainEventBus,
          useValue: {
            emit: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
            listenerCount: jest.fn().mockReturnValue(0),
          },
        },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as never),
        },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
      ],
    }).compile();
    service = module.get(TaskService);
  };

  beforeEach(async () => {
    rowset = makeRows();
    await build();
  });

  // ── ① 旧路径逐字节等价（任务书硬要求，三条全上） ──────────────────────
  describe("不带 cursor：旧路径逐字节不变", () => {
    it("响应对象的键集合与改动前完全一致（**没有** nextCursor 键）", async () => {
      const res: any = await service.findAll({ page: 1, pageSize: 20 });

      // 逐键比对（顺序也钉住：信封键序是既有产物的一部分）
      expect(Object.keys(res)).toEqual([
        "list",
        "items",
        "total",
        "page",
        "pageSize",
        "totalPages",
      ]);
      // 显式再钉一次"这个键不存在"——防止将来有人改成"恒下发 null"
      expect("nextCursor" in res).toBe(false);
      expect(res.nextCursor).toBeUndefined();
    });

    it("响应体经 JSON 序列化后与改动前逐字节一致（线上形态）", async () => {
      const res = await service.findAll({ page: 1, pageSize: 3 });
      // 手写一份"改动前的期望产物"再序列化比对，而不是只比键集合：
      // JSON 是四端真正看到的东西，undefined 值在那里会被整个丢掉，
      // 这正是旧路径能保持逐字节不变的机制。
      const expected = {
        list: res.list,
        items: res.items,
        total: 9,
        page: 1,
        pageSize: 3,
        totalPages: 3,
      };
      expect(JSON.stringify(res)).toBe(JSON.stringify(expected));
      expect(JSON.stringify(res)).not.toContain("nextCursor");
    });

    it("仍走 findAndCount + skip/take，且 order 是默认的 createdAt DESC（没有偷换成 QueryBuilder、也没有悄悄加决胜键）", async () => {
      await service.findAll({ page: 2, pageSize: 4 });
      expect(taskRepo.findAndCount).toHaveBeenCalledTimes(1);
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
      const opts = state.lastFindAndCount as any;
      expect(opts.skip).toBe(4);
      expect(opts.take).toBe(4);
      // db-8（第 3 轮 db 审计残差，**推翻了 F-03 当时"必须单键"的结论**）：
      // 缺省排序现在是稳定双键 (createdAt DESC, id DESC)。
      //
      // 当时的理由是"加决胜键会改变同刻行的相对顺序，属旧路径变了"。这个理由
      // 站不住：单键下同刻行的顺序**本来就是未定义**的（PG 不保证，换计划/换
      // 并行度就会变），所以"旧顺序"不存在可被破坏的契约；而代价是真实缺陷——
      // skip/take 翻页在并列行上会重复或漏行（见下面"翻两页无重复无遗漏"用例，
      // 那里的桩按 order 真实排序、并列顺序随调用轮转）。响应字段、行集、total、
      // totalPages 全不变，只有并列行的相对顺序从"未定义"变成"确定"。
      expect(opts.order).toEqual({ createdAt: "DESC", id: "DESC" });
    });

    it("total 语义不变（全量实数，不是当前页条数）", async () => {
      const res = await service.findAll({ page: 2, pageSize: 3 });
      expect(res.total).toBe(9);
      expect(res.items).toHaveLength(3);
      expect(res.totalPages).toBe(3);
      expect(res.page).toBe(2);
    });

    it("sortBy / lastStatus / fields 单独使用时行为不变（拒绝只在带 cursor 时生效）", async () => {
      // sortBy 单独：仍走 findAndCount，排序按其指定
      const byName: any = await service.findAll({
        page: 1,
        pageSize: 5,
        sortBy: "name",
        sortOrder: "asc",
      });
      expect(taskRepo.findAndCount).toHaveBeenCalled();
      // db-8：显式 sortBy 也只是"主键"，`id` 恒为次级决胜键（稳定全序），
      // 否则同值行在 OFFSET 翻页时会重复/漏行。方向跟随主排序。
      expect((state.lastFindAndCount as any).order).toEqual({
        name: "ASC",
        id: "ASC",
      });
      expect("nextCursor" in byName).toBe(false);

      // status / runtime / q 过滤仍生效（过滤装配抽成 buildTaskListWhere 后不得漂移）
      const filtered: any = await service.findAll({
        page: 1,
        pageSize: 20,
        status: TaskStatus.ACTIVE,
      });
      expect(filtered.total).toBe(5);
      const byKeyword: any = await service.findAll({
        page: 1,
        pageSize: 20,
        q: "older",
      });
      expect(byKeyword.total).toBe(4);
      expect("nextCursor" in byKeyword).toBe(false);
    });

    it("SEC-02：默认投影下 secrets 仍被脱敏", async () => {
      const res: any = await service.findAll({ page: 1, pageSize: 20 });
      const masked = res.items.filter((t: Row) => t.secrets);
      expect(masked.length).toBeGreaterThan(0);
      for (const t of masked) {
        expect(JSON.stringify(t.secrets)).toContain("******");
      }
    });
  });

  // ── ①-b db-8：OFFSET 翻页在并列排序值上必须无重复、无遗漏 ──────────────
  describe("db-8：OFFSET 翻页的稳定全序（并列 createdAt 不重复/不遗漏）", () => {
    // 夹具：5 条同一时刻 + 4 条更早（见 makeRows）。同一时刻这 5 行的相对顺序
    // 在单键排序下是**未定义**的——本 spec 的 findAndCount 桩按 order 真实排序，
    // 并把并列组按调用序号轮转，模拟 PG 换计划/换并行顺序（见 sortByOrder）。
    it("缺省 order 是双键 (createdAt DESC, id DESC)", async () => {
      await service.findAll({ page: 1, pageSize: 3 });
      expect((state.lastFindAndCount as any).order).toEqual({
        createdAt: "DESC",
        id: "DESC",
      });
    });

    it("翻完所有页：9 行正好各出现一次（无重复、无遗漏）", async () => {
      const collected: string[] = [];
      let pages = 0;
      for (let page = 1; page <= 5; page++) {
        const res: any = await service.findAll({ page, pageSize: 3 });
        pages += 1;
        for (const t of res.items) collected.push(t.id);
        if (res.items.length < 3) break;
      }
      expect(pages).toBe(4); // 9 行 / 每页 3 → 3 满页 + 1 空页
      expect(collected).toHaveLength(9);
      expect(new Set(collected).size).toBe(9);
      // 顺序也必须是确定的：同一时刻 5 行按 id DESC（夹具里 same-instant-4 最大）
      expect(collected[0]).toBe("ffffffff-ffff-4fff-8fff-000000000004");
    });

    it("sortBy=id 时不重复追加次级键（单键 id 已是全序）", async () => {
      await service.findAll({
        page: 1,
        pageSize: 3,
        sortBy: "id",
        sortOrder: "desc",
      });
      expect((state.lastFindAndCount as any).order).toEqual({ id: "DESC" });
    });
  });

  // ── ② 新路径翻完 N 页不漏不重 ────────────────────────────────────────
  describe("带 cursor：keyset 翻页不漏不重", () => {
    /** 从第一页一路翻到底，返回收集到的 id 序列与页数。 */
    const walkAllPages = async (pageSize: number) => {
      const collected: string[] = [];
      // 首次请求用**空串游标**进入 keyset 模式（OFFSET 分支按设计不下发
      // nextCursor，故空串就是官方引导入口）。
      let cursor: string | null = "";
      let pages = 0;
      for (;;) {
        const res: any = await service.findAll({
          page: 1,
          pageSize,
          cursor: cursor as string,
        });
        pages++;
        expect(res.items.length).toBeLessThanOrEqual(pageSize);
        collected.push(...res.items.map((r: Row) => r.id));
        cursor = res.nextCursor;
        expect(
          typeof res.nextCursor === "string" || res.nextCursor === null,
        ).toBe(true);
        if (cursor === null) break;
        // 防御：游标必须能解码（坏游标会让下面的断言变成空转）
        expect(decodeKeysetCursor(cursor!).createdAt).toBeTruthy();
        expect(pages).toBeLessThan(50); // 死循环保险
      }
      return { collected, pages };
    };

    it("keyset 入口（空串）与 OFFSET 首页返回**同一批行**（两种模式结果一致）", async () => {
      const offset: any = await service.findAll({ page: 1, pageSize: 3 });
      const keyset: any = await service.findAll({
        page: 1,
        pageSize: 3,
        cursor: "",
      });
      // 这是"过渡期两种模式共存"必须成立的性质：同一个"第一页"语义。
      expect(keyset.items.map((r: Row) => r.id)).toEqual(
        offset.items.map((r: Row) => r.id),
      );
      expect(keyset.total).toBe(offset.total);
    });

    it("pageSize=2 翻完全部页：恰好覆盖 9 条，无重复、无遗漏", async () => {
      const { collected } = await walkAllPages(2);
      const expected = [...rowset].sort(compareDesc).map((r) => r.id);

      expect(collected).toHaveLength(expected.length);
      expect(new Set(collected).size).toBe(collected.length); // 无重复
      expect(collected).toEqual(expected); // 顺序正确且无遗漏
    });

    it("同一 createdAt 的 5 条被跨页切开时也不漏不重（决胜键生效）", async () => {
      // pageSize=3 会把这 5 条同一时刻的行切成 2+2+1，横跨三页——单键排序
      // 在这里必然重复返回或跳过。
      const { collected } = await walkAllPages(3);
      const sameInstant = rowset.filter(
        (r) => r.createdAt.getTime() === SAME_INSTANT.getTime(),
      );
      expect(sameInstant).toHaveLength(5);
      for (const row of sameInstant) {
        expect(collected.filter((id) => id === row.id)).toHaveLength(1);
      }
      expect(new Set(collected).size).toBe(collected.length);
    });

    it("pageSize=1 逐条翻：页数 === 行数，每页恰好 1 条", async () => {
      const { collected, pages } = await walkAllPages(1);
      expect(collected).toHaveLength(9);
      expect(pages).toBe(9);
    });

    it("末页 nextCursor 为 null，且该键**出现**（与 OFFSET 分支的「键不存在」相对）", async () => {
      const single: any = await service.findAll({ page: 1, pageSize: 100 });
      expect("nextCursor" in single).toBe(false); // OFFSET 分支

      let last: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      let guard = 0;
      while (last.nextCursor !== null && guard++ < 50) {
        last = await service.findAll({
          page: 1,
          pageSize: 2,
          cursor: last.nextCursor,
        });
      }
      expect(last.nextCursor).toBeNull();
      expect("nextCursor" in last).toBe(true);
    });

    it("keyset 分支的 total 仍是**真实总数**（同过滤条件，不受游标影响）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      const second: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: first.nextCursor,
      });
      // 9 条全量，与第一页一致——不是"剩余条数"、也不是 -1
      expect(second.total).toBe(9);
      expect(second.total).toBe(first.total);
    });

    it("C2：count 与页查询 **clone 分体**（count 在独立 builder 上定格，两条查询同拍下发）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      const clonesAfterFirstPage = state.cloneCalls;
      // 先翻到第二页：此时页查询**带游标**，而 count 必须仍看全量。
      const second: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: first.nextCursor,
      });

      // ① 结构：每个 keyset 请求恰好 clone 一次；count 跑在**克隆体**上，
      //    页查询跑在原件上（两次请求 → 两次 clone）。
      expect(clonesAfterFirstPage).toBe(1);
      expect(state.cloneCalls).toBe(2);
      expect(state.countExecutedOn).toBe(state.clonedBuilderId);
      expect(state.pageExecutedOn).not.toBe(state.countExecutedOn);

      // ② 定格点：clone 发生在加游标 / 加 take **之前**——快照里只有过滤条件
      //    与排序，没有游标谓词、也没有多取一行的 take。
      const snapshot = state.cloneSnapshot!;
      expect(snapshot.wheres.join("\n")).not.toContain("cursor:");
      expect(snapshot.takeApplied).toBe(false);
      expect(snapshot.order).toEqual([
        ["task.createdAt", "DESC"],
        ["task.id", "DESC"],
      ]);

      // ③ count 执行时它自己那份 builder 上同样没有游标谓词 ⇒ total 是全量。
      //    （若退化成"同一个 qb 先加游标再 count"，这里会看到 cursor:…，
      //      且 second.total 会退化成"剩余条数"。）
      expect(state.countWheres.join("\n")).not.toContain("cursor:");
      expect(second.total).toBe(9);
      expect(second.total).toBe(first.total);

      // ④ 页查询确实带了游标（否则翻页原地打转）。
      expect(state.lastKeysetParams).not.toBeNull();

      // ⑤ 并行：页查询在 count 还没落地时就已发出（串行实现这里是 false）。
      expect(state.pageIssuedWhileCountInFlight).toBe(true);

      // ⑥ 返回行不变：第二页就是全量序里 skip(2) 的接下来两条。
      const expected = [...rowset].sort(compareDesc).map((r) => r.id);
      expect(second.items.map((r: Row) => r.id)).toEqual(expected.slice(2, 4));
    });

    it("keyset 分支 page 回显 1（不与 OFFSET 的页码坐标系混用）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      const res: any = await service.findAll({
        page: 7, // 调用方若同时传 page，keyset 分支必须忽略它
        pageSize: 2,
        cursor: first.nextCursor,
      });
      expect(res.page).toBe(1);
      expect(res.items[0].id).not.toBe(first.items[0].id);
    });

    it("status 过滤在 keyset 分支同样生效（不与游标条件互相覆盖）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      const res: any = await service.findAll({
        page: 1,
        pageSize: 20,
        status: TaskStatus.PAUSED,
        cursor: first.nextCursor,
      });
      expect(res.items.every((r: Row) => r.status === TaskStatus.PAUSED)).toBe(
        true,
      );
      // PAUSED 只有 4 条（older-*），且它们全在游标那批之后
      expect(res.total).toBe(4);
      expect(res.items).toHaveLength(4);
    });

    it("软删中间态（status=deleted + deletedAt=NULL）在 OFFSET / keyset 两条读面都取不到", async () => {
      // 构造 remove() 两步之间可能残留的中间态行：status 已写为 deleted，
      // deletedAt 仍为空。本假仓库不建模 deletedAt，故任何 DELETED 行即等价于
      // 该中间态——TypeORM 自动软删过滤只挡 deletedAt 非空，必须靠显式
      // status != DELETED 兜底。
      const ghost: Row = {
        id: "ghost-deleted-0000-4000-8000-000000000000",
        name: "ghost-deleted",
        status: TaskStatus.DELETED,
        runtime: TaskRuntime.PYTHON,
        applicationId: null,
        projectId: null,
        description: null,
        secrets: null,
        createdAt: SAME_INSTANT,
      };
      rowset = [...makeRows(), ghost];
      await build();

      // 不带显式 status：两条分支都靠 Not(DELETED) 基线挡住中间态
      const offset: any = await service.findAll({ page: 1, pageSize: 20 });
      expect(offset.total).toBe(9);
      expect(offset.items.map((r: Row) => r.id)).not.toContain(ghost.id);

      const keyset: any = await service.findAll({
        page: 1,
        pageSize: 20,
        cursor: "",
      });
      expect(keyset.total).toBe(9);
      expect(keyset.items.map((r: Row) => r.id)).not.toContain(ghost.id);

      // 显式 ?status=deleted：读面兜底退化为安全空集，中间态行同样取不到
      const offsetDeleted: any = await service.findAll({
        page: 1,
        pageSize: 20,
        status: TaskStatus.DELETED,
      });
      expect(offsetDeleted.total).toBe(0);
      expect(offsetDeleted.items).toHaveLength(0);

      const keysetDeleted: any = await service.findAll({
        page: 1,
        pageSize: 20,
        cursor: "",
        status: TaskStatus.DELETED,
      });
      expect(keysetDeleted.total).toBe(0);
      expect(keysetDeleted.items).toHaveLength(0);
    });

    it("q 关键字过滤在 keyset 分支同样生效（数组 where 经 qb.where 传入后未被游标条件覆盖）", async () => {
      const res: any = await service.findAll({
        page: 1,
        pageSize: 20,
        q: "same-instant",
        cursor: "",
      });
      expect(res.total).toBe(5);
      expect(
        res.items.every((r: Row) => r.name.startsWith("same-instant")),
      ).toBe(true);
    });

    it("排序键与游标元组同源：order 恒为 (createdAt DESC, id DESC)", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: first.nextCursor,
      });
      expect(state.lastKeysetOrder).toEqual([
        ["task.createdAt", "DESC"],
        ["task.id", "DESC"],
      ]);
    });

    it("SQL 谓词是**行值比较**形态（不是毫秒半开区间——那版在微秒打平时漏/重）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: first.nextCursor,
      });
      const predicate = state.lastKeysetPredicate as string;
      expect(predicate).toBeTruthy();
      // 必须是行值比较 (task."createdAt", task.id) < (子查询取游标行的精确值)
      expect(predicate).toMatch(
        /\(\s*task\.\"?createdAt\"?\s*,\s*task\.id\s*\)\s*</,
      );
      expect(predicate).toContain("SELECT");
      const params = state.lastKeysetParams as any;
      expect(params.cursorId).toBe(first.items[1].id); // 上一页最后一行
      // ⚠️ 反面断言：绝不能再出现毫秒区间那套（时间参数 at/atNext）
      expect(predicate).not.toContain(":atNext");
      expect(params.at).toBeUndefined();
      expect(params.atNext).toBeUndefined();
    });

    /**
     * ⚠️ 微秒打平的回归防线（本轮真实缺陷的直接防线）。
     *
     * 构造「**同毫秒**、微秒与 id **反序**」的行——这是半开区间漏行的精确触发条件
     * （同毫秒内存在微秒更小但 id 更大的行 → `id < cursorId` 判它不满足 → 漏行）。
     * id 与微秒同序时缺陷不显形，故这里刻意反序。
     */
    it("同毫秒不同微秒的行跨页切开时不漏不重（行值比较才成立）", async () => {
      const ms = new Date("2026-05-06T07:08:09.000Z");
      // 微秒递增 .000100→.000400，而 id 字典序递减（f…→0…）——正好反序
      rowset = [
        { micro: 100, id: "ffffffff-ffff-4fff-8fff-000000000001" },
        { micro: 200, id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000002" },
        { micro: 300, id: "55555555-5555-4555-8555-000000000003" },
        { micro: 400, id: "00000000-0000-4000-8000-000000000004" },
      ].map(({ micro, id }) => ({
        id,
        name: `micro-${micro}`,
        status: TaskStatus.ACTIVE,
        runtime: TaskRuntime.PYTHON,
        applicationId: null,
        projectId: null,
        description: null,
        secrets: null,
        createdAt: ms,
        micro,
      }));
      await build();

      const collected: string[] = [];
      let cursor: string | null = "";
      let pages = 0;
      for (;;) {
        const res: any = await service.findAll({
          page: 1,
          pageSize: 1, // 每页 1 条 → 每行都要单独跨一次游标
          cursor: cursor as string,
        });
        pages++;
        collected.push(...res.items.map((r: Row) => r.id));
        cursor = res.nextCursor;
        if (cursor === null) break;
        expect(pages).toBeLessThan(20);
      }

      const expected = [...rowset].sort(compareDesc).map((r) => r.id);
      expect(collected).toEqual(expected);
      expect(new Set(collected).size).toBe(collected.length);
      expect(collected).toHaveLength(4);
    });

    /**
     * 已知且**有意**的语义：游标行被删除 → 该页为空（不是报错、也不错行）。
     *
     * 行值比较依赖"游标行仍在库里"（子查询按主键取值）。这条用例把它钉成契约：
     * 将来若有人想改回"毫秒近似值硬续"，会先撞上这条断言。
     */
    it("游标行已被删除 → 返回空 items + nextCursor:null（安全提前结束，不错行）", async () => {
      const first: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
      });
      expect(first.nextCursor).toBeTruthy();

      // 删掉游标那一行（它正是上一页的最后一行）
      const cursorRowId = (first.items[1] as Row).id;
      rowset = rowset.filter((r) => r.id !== cursorRowId);
      await build();

      const res: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: first.nextCursor,
      });
      // 空页 + 末页标记：不抛错、不返回游标之前的行
      expect(res.items).toEqual([]);
      expect(res.list).toEqual([]);
      expect(res.nextCursor).toBeNull();
      // total 仍是真实总数（与游标无关）
      expect(res.total).toBe(rowset.length);
    });

    it("F-10 投影在 keyset 分支也生效（?fields= 只选白名单列；游标列恒额外取回）", async () => {
      const res: any = await service.findAll({
        page: 1,
        pageSize: 2,
        cursor: "",
        fields: "id,name",
      });
      // 修复前 select 只有 [id,name]：TypeORM 不补 createdAt，rows 无该列，
      // nextKeysetCursor 返回 null → hasMore=true 却下发末页游标（静默漏页）。
      expect(state.lastKeysetSelect).toEqual([
        "task.id",
        "task.name",
        "task.createdAt",
      ]);
      expect(typeof res.nextCursor).toBe("string");
      // 投影契约：已请求的保留，未请求的游标列不泄漏到响应。
      expect(res.list[0]).toHaveProperty("id");
      expect(res.list[0]).toHaveProperty("name");
      expect(res.list[0]).not.toHaveProperty("createdAt");
    });

    it("反证：?fields= 完全不含 id/createdAt 时仍能翻完所有页（不静默截断）", async () => {
      const seen: string[] = [];
      let cursor = "";
      // 最多 rowset.length+2 轮，防止缺陷实现下死循环/停滞。
      for (let i = 0; i < rowset.length + 2; i++) {
        const res: any = await service.findAll({
          page: 1,
          pageSize: 2,
          cursor,
          fields: "name", // 两列游标键都未请求——真实生产里 rows 拿不到它们
        });
        // 根因反证：SQL 必须把两列取回来，否则翻页在第二页就断。
        expect(state.lastKeysetSelect).toContain("task.createdAt");
        expect(state.lastKeysetSelect).toContain("task.id");
        for (const item of res.list) {
          expect(item).not.toHaveProperty("id");
          expect(item).not.toHaveProperty("createdAt");
          seen.push(item.name);
        }
        cursor = res.nextCursor;
        if (cursor === null) break;
      }
      // 修复前：第一页 nextCursor 就是 null，seen 只有 2 条。
      expect(seen).toHaveLength(rowset.length);
      expect(new Set(seen).size).toBe(rowset.length);
    });
  });

  // ── ③ 不可组合的参数 / 非法游标：一律 400，绝不静默 ──────────────────
  describe("cursor 与 sortBy / lastStatus 组合：显式 400 拒绝", () => {
    const expectRejected = async (
      params: Record<string, unknown>,
      detailIncludes: string,
    ) => {
      let caught: unknown;
      try {
        await service.findAll(params as never);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BadRequestException);
      const err = caught as BadRequestException & { errorCode?: string };
      expect(err.errorCode).toBe("VALIDATION_FAILED");
      const body = err.getResponse() as { params?: { detail?: string } };
      expect(String(body.params?.detail)).toContain(detailIncludes);
      // 关键：**没有**降级去查数据（降级正是死循环/静默错乱的入口）
      expect(taskRepo.findAndCount).not.toHaveBeenCalled();
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
    };

    it("cursor + sortBy=priority → 400（游标只对 createdAt 序有意义）", async () => {
      await expectRejected(
        { page: 1, pageSize: 2, sortBy: "priority", cursor: "" },
        "sortBy",
      );
      expect(taskRepo.findAndCount).not.toHaveBeenCalled();
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("cursor + sortBy=createdAt 也拒（契约只有一种正确姿势，避免恰好正确才放行）", async () => {
      await expectRejected(
        { page: 1, pageSize: 2, sortBy: "createdAt", cursor: "" },
        "sortBy",
      );
    });

    it("cursor + lastStatus → 400（子查询分支不支持游标，明确拒绝而非静默错乱）", async () => {
      await expectRejected(
        {
          page: 1,
          pageSize: 2,
          lastStatus: "success",
          cursor: "",
        },
        "lastStatus",
      );
    });

    it("不带 cursor 时 sortBy / lastStatus 仍正常工作（拒绝是加性的）", async () => {
      // sortBy 单独：走 findAndCount，排序按其指定——证明新守卫没有误伤它。
      const byPriority: any = await service.findAll({
        page: 1,
        pageSize: 2,
        sortBy: "priority",
      });
      expect(taskRepo.findAndCount).toHaveBeenCalled();
      // db-8：主排序键 + id 决胜键（稳定全序，OFFSET 翻页才不漏不重）。
      expect((state.lastFindAndCount as any).order).toEqual({
        priority: "DESC",
        id: "DESC",
      });
      expect("nextCursor" in byPriority).toBe(false);

      // lastStatus 单独：走 findAllByLastStatus 的 QB 分支。本 spec 的假仓库
      // 没有实现 execRepo 的 EXISTS 子查询链（那是既有 task.service.spec.ts 的
      // 职责），故这里**只**断言"没有被新守卫拦截"——判定方式是错误不再是
      // VALIDATION_FAILED 的游标/sortBy 提示，且确实进了 QB 分支。
      let caught: unknown;
      try {
        await service.findAll({
          page: 1,
          pageSize: 2,
          lastStatus: "success",
        } as never);
      } catch (err) {
        caught = err;
      }
      if (caught) {
        // 走到子查询装配阶段才失败 = 守卫已放行（守卫在 findAll 开头抛，
        // 不会走到 execRepo）
        const msg = String((caught as Error).message);
        expect(msg).not.toContain("cursor 不能与");
      }
    });
  });

  describe("非法 cursor：一律 400，绝不静默从第一页开始", () => {
    const expectBadRequest = async (cursor: string) => {
      let caught: unknown;
      try {
        await service.findAll({ page: 1, pageSize: 2, cursor });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BadRequestException);
      const err = caught as BadRequestException & { errorCode?: string };
      // 沿用既有通用 400 码 + detail 点名游标
      expect(err.errorCode).toBe("VALIDATION_FAILED");
      const body = err.getResponse() as { params?: { detail?: string } };
      expect(body.params?.detail).toContain("游标");
      // 关键：**没有**降级去查数据（降级正是死循环的入口）
      expect(taskRepo.findAndCount).not.toHaveBeenCalled();
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
    };

    it("乱码", () => expectBadRequest("not-a-cursor"));
    it("合法 base64 但内容不对", () =>
      expectBadRequest(Buffer.from("hello", "utf8").toString("base64url")));
    it("uuid 不合法", () =>
      expectBadRequest(
        Buffer.from("2026-01-02T03:04:05.123Z|nope", "utf8").toString(
          "base64url",
        ),
      ));
    it("时间不合法（2 月 30 日会被 Date 静默归一化，必须拒绝）", () =>
      expectBadRequest(
        Buffer.from(
          "2026-02-30T00:00:00.000Z|ffffffff-ffff-4fff-8fff-000000000000",
          "utf8",
        ).toString("base64url"),
      ));
    it("字段数不对（三段）", () =>
      expectBadRequest(
        Buffer.from("2026-01-02T03:04:05.123Z|id|extra", "utf8").toString(
          "base64url",
        ),
      ));
  });

  // ── ④ 响应契约：nextCursor 可选，既有 6 键一个不少 ────────────────────
  describe("PaginatedTaskListDto 契约（§2.1 只加不改）", () => {
    it("既有 6 键全部保留（四端消费的字段一个都不能动）", () => {
      const declared = (Reflect.getMetadata(
        DECORATORS.API_MODEL_PROPERTIES_ARRAY,
        PaginatedTaskListDto.prototype,
      ) ?? []) as string[];
      const names = declared.map((n) => n.replace(/^:/, ""));
      for (const key of [
        "list",
        "items",
        "total",
        "page",
        "pageSize",
        "totalPages",
      ]) {
        expect(names).toContain(key);
      }
    });

    it("nextCursor 声明为**可选**（OFFSET 分支不下发它；声明成必填会让契约与真实响应不符）", () => {
      const meta = Reflect.getMetadata(
        DECORATORS.API_MODEL_PROPERTIES,
        PaginatedTaskListDto.prototype,
        "nextCursor",
      ) as Record<string, unknown> | undefined;
      expect(meta).toBeDefined();
      expect(meta?.required).toBe(false);
      expect(meta?.type).toBe(String);
      expect(meta?.nullable).toBe(true);
      expect(String(meta?.description)).toContain("cursor");
    });
  });
});

/**
 * 上述用例依赖的枚举值确实存在于实体（编译期防线：若实体改了名字，这里会先红，
 * 而不是让上面 `as never` 的调用静默通过）。
 */
describe("依赖的实体枚举形状", () => {
  it("TaskStatus / TaskRuntime / TaskTriggerType 取值未变", () => {
    expect(TaskStatus.ACTIVE).toBe("active");
    expect(TaskStatus.PAUSED).toBe("paused");
    expect(TaskStatus.DELETED).toBe("deleted");
    expect(TaskRuntime.PYTHON).toBe("python");
    expect(TaskTriggerType.CRON).toBe("cron");
  });
});
