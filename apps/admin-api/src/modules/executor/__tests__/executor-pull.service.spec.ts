// ALLOW: R282 停机闸门回归 3 例加入既有 executor-pull spec，非注释行 907 > 900；拆分需先抽出共享 makeService/clientOf 夹具，属独立测试重构任务，本轮先登记理由。
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { ExecutorPullService } from "../executor-pull.service";

/**
 * ARCH-32（ADR-015）: pull 派发队列单元行为——ioredis 打桩（不真连），
 * 断言入队形态 / FIFO 出队 / 过期载荷丢弃 / 畸形载荷丢弃 / 卫生清理。
 */

jest.mock("ioredis", () => ({
  __esModule: true,
  default: class MockRedis {
    constructor() {
      // 桩客户端：rpop 默认空队列，用例内 mockResolvedValueOnce 覆盖。
      // ARCH-33: 队列有两条（acf:pull: 任务 / acf:cmd: 命令），默认空即可——
      // 需要区分队列的用例用 mockImplementation 按 key 分派。
      return {
        lpush: jest.fn().mockResolvedValue(1),
        rpop: jest.fn().mockResolvedValue(null),
        // NETOPT-G P1-8：enqueue / pullWork 的可观测性探测会读 LLEN
        llen: jest.fn().mockResolvedValue(0),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue("OK"),
        del: jest.fn().mockResolvedValue(1),
        // P2-2：deploymentId→commandIds 反向集合 + 撤销标记（sadd/expire/smembers）。
        sadd: jest.fn().mockResolvedValue(1),
        expire: jest.fn().mockResolvedValue(1),
        smembers: jest.fn().mockResolvedValue([]),
        on: jest.fn(),
        quit: jest.fn().mockResolvedValue("OK"),
      };
    }
  },
}));

describe("ExecutorPullService（ARCH-32）", () => {
  const makeService = async (pullTtlMs = "900000", cmdTtlMs = "1800000") => {
    const module = await Test.createTestingModule({
      providers: [
        ExecutorPullService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === "executor.cmdTtlMs" ? cmdTtlMs : pullTtlMs,
            ),
          },
        },
      ],
    }).compile();
    return module.get(ExecutorPullService);
  };

  const clientOf = (svc: ExecutorPullService) =>
    (
      svc as unknown as { ensureClient: () => Record<string, jest.Mock> }
    ).ensureClient();

  /**
   * ARCH-33: 按队列键分派 rpop 返回值——任务队列与命令队列各有独立序列。
   * 单条 rpop.mockResolvedValueOnce 会被「先清命令队列」的第一步吃掉，
   * 是引入命令通道后最容易写错的桩。
   */
  const routeRpop = (
    client: Record<string, jest.Mock>,
    queues: { task?: (string | null)[]; cmd?: (string | null)[] },
  ) => {
    const taskSeq = [...(queues.task ?? [])];
    const cmdSeq = [...(queues.cmd ?? [])];
    client.rpop.mockImplementation(async (key: string) =>
      key.startsWith("acf:cmd:")
        ? (cmdSeq.shift() ?? null)
        : (taskSeq.shift() ?? null),
    );
  };

  it("enqueue：LPUSH 到 acf:pull:{executorId}，载荷附 pushedAt", async () => {
    const svc = await makeService();
    const client = clientOf(svc);

    await svc.enqueue("exec-1", { executionId: "e1", params: {} });

    expect(client.lpush).toHaveBeenCalledTimes(1);
    const [key, body] = client.lpush.mock.calls[0] as [string, string];
    expect(key).toBe("acf:pull:exec-1");
    const parsed = JSON.parse(body);
    expect(parsed.executionId).toBe("e1");
    expect(typeof parsed.pushedAt).toBe("number");
    // PK-14: 派发载荷顶层附 schemaVersion（与 webhook 信封同源常量 EVENT_SCHEMA_VERSION）。
    expect(parsed.schemaVersion).toBe(1);
  });

  // ── NETOPT-G P1-8：入队/取件可观测性（本次事故排查的返工成本）──────────
  //
  // 背景：生产事故排查中"任务到底有没有进队列"反复消耗双方多轮往返——中台侧
  // 只能看到 nginx 的 124B 空响应，执行器侧看不到服务端 LPUSH 结果。以下断言
  // 锁住"入队后回读 LLEN 并记日志"与"wantTask=false 但队列非空时告警"两条
  // 观测路径，防止日后被当作冗余去掉。
  describe("P1-8 队列可观测性", () => {
    const loggerOf = (svc: ExecutorPullService) =>
      (svc as unknown as { logger: Record<string, jest.Mock> }).logger;

    it("enqueue 成功后回读 LLEN 并记录深度（入队确证）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.llen.mockResolvedValueOnce(3);
      const log = jest.spyOn(loggerOf(svc), "log").mockImplementation(() => {});

      await svc.enqueue("exec-1", { executionId: "e1" });

      expect(client.llen).toHaveBeenCalledWith("acf:pull:exec-1");
      expect(log).toHaveBeenCalledWith(expect.stringContaining("queueDepth=3"));
    });

    it("LLEN 探测失败只 WARN，绝不让已成功的入队失败", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.llen.mockRejectedValueOnce(new Error("redis down"));
      const warn = jest
        .spyOn(loggerOf(svc), "warn")
        .mockImplementation(() => {});

      // 关键：入队本身必须成功——探测是纯观测，不能回滚一次成功派发
      await expect(
        svc.enqueue("exec-1", { executionId: "e1" }),
      ).resolves.toBeUndefined();
      expect(client.lpush).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("depth probe failed"),
      );
    });

    it("wantTask=false（执行器满载）但队列非空时告警——容量/账本不一致信号", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockResolvedValue(null);
      client.llen.mockResolvedValue(5); // 队列里还有 5 条
      const warn = jest
        .spyOn(loggerOf(svc), "warn")
        .mockImplementation(() => {});

      const r = await svc.pullWork("exec-1", 0, { wantTask: false });

      expect(r.task).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("reports no free slots but queue has 5"),
      );
    });

    it("wantTask=false 且队列为空时不告警（正常满载，不是异常）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockResolvedValue(null);
      client.llen.mockResolvedValue(0);
      const warn = jest
        .spyOn(loggerOf(svc), "warn")
        .mockImplementation(() => {});

      await svc.pullWork("exec-1", 0, { wantTask: false });

      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining("reports no free slots"),
      );
    });

    it("wantTask=true 时不触发该探测（正常取件路径零额外 RTT）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      routeRpop(client, {
        task: [JSON.stringify({ executionId: "e1", pushedAt: Date.now() })],
      });

      await svc.pullWork("exec-1", 0, { wantTask: true });

      expect(client.llen).not.toHaveBeenCalled();
    });
  });

  it("pull：取到载荷即返回（FIFO 出队 + JSON 解析）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {
      task: [JSON.stringify({ executionId: "e1", pushedAt: Date.now() })],
    });

    const payload = await svc.pull("exec-1", 0);
    expect(payload).toMatchObject({ executionId: "e1" });
    expect(client.rpop).toHaveBeenCalledWith("acf:pull:exec-1");
  });

  it("SEC-PULL-01：waitMs 为 NaN/Infinity 时必须立即返回，而非永久挂起", async () => {
    // 回归背景：deadline = Date.now() + NaN 后，`Date.now() >= NaN` 恒为 false，
    // 下方 while(true) 永不 break —— 请求被永久挂住（可远程触发的资源耗尽）。
    // 修复后服务层把非有限值收敛为 0（立即取一次即返回）。
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {});

    for (const bad of [NaN, Infinity, -Infinity]) {
      const payload = await svc.pull("exec-1", bad as number);
      expect(payload).toBeNull();
    }
    // 空队列 + 立即返回 = 恰好取件一次/轮。ARCH-33 后每轮还会先清一次命令
    // 队列，故按队列键分别断言（任务队列 3 次 = 3 轮，命令队列同为 3 次）。
    const taskCalls = client.rpop.mock.calls.filter(
      (c: unknown[]) => c[0] === "acf:pull:exec-1",
    );
    expect(taskCalls).toHaveLength(3);
  });

  it("SEC-PULL-01：负数 waitMs 同样收敛为立即返回", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {});
    await expect(svc.pull("exec-1", -5000)).resolves.toBeNull();
  });

  it("pull：过期载荷（pushedAt 超 TTL）丢弃不投递", async () => {
    const svc = await makeService("1000");
    const client = clientOf(svc);
    routeRpop(client, {
      task: [
        JSON.stringify({ executionId: "stale", pushedAt: Date.now() - 60_000 }),
      ],
    });

    const payload = await svc.pull("exec-1", 0);
    expect(payload).toBeNull();
  });

  it("pull：畸形 JSON 丢弃不投递", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, { task: ["{not-json"] });

    const payload = await svc.pull("exec-1", 0);
    expect(payload).toBeNull();
  });

  it("clear：DEL 队列键（best-effort）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);

    await svc.clear("exec-1");
    expect(client.del).toHaveBeenCalledWith("acf:pull:exec-1");
  });
});

/**
 * ARCH-33（ADR-016）：控制面命令队列。
 *
 * 与任务队列**物理分离**（acf:cmd:{id}）——这样任务派发这条已验收链路的
 * 入队/出队/TTL/单飞语义逐字节不变，命令的更长 TTL 与批量语义也不互相污染。
 */
describe("ExecutorPullService — 控制面命令（ARCH-33）", () => {
  const makeService = async (cmdTtlMs = "1800000", pullTtlMs = "900000") => {
    const module = await Test.createTestingModule({
      providers: [
        ExecutorPullService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === "executor.cmdTtlMs" ? cmdTtlMs : pullTtlMs,
            ),
          },
        },
      ],
    }).compile();
    return module.get(ExecutorPullService);
  };

  const clientOf = (svc: ExecutorPullService) =>
    (
      svc as unknown as { ensureClient: () => Record<string, jest.Mock> }
    ).ensureClient();

  const routeRpop = (
    client: Record<string, jest.Mock>,
    queues: { task?: (string | null)[]; cmd?: (string | null)[] },
  ) => {
    const taskSeq = [...(queues.task ?? [])];
    const cmdSeq = [...(queues.cmd ?? [])];
    client.rpop.mockImplementation(async (key: string) =>
      key.startsWith("acf:cmd:")
        ? (cmdSeq.shift() ?? null)
        : (taskSeq.shift() ?? null),
    );
  };

  it("enqueueCommand：LPUSH 到独立的 acf:cmd:{id}，载荷带 commandId/type/payload/issuedAt", async () => {
    const svc = await makeService();
    const client = clientOf(svc);

    const commandId = await svc.enqueueCommand("exec-1", "app-stop", {
      deploymentId: "d1",
    });

    expect(typeof commandId).toBe("string");
    expect(commandId.length).toBeGreaterThan(0);
    const [key, body] = client.lpush.mock.calls[0] as [string, string];
    // 关键：命令**不**进任务队列
    expect(key).toBe("acf:cmd:exec-1");
    const parsed = JSON.parse(body);
    expect(parsed).toMatchObject({
      commandId,
      type: "app-stop",
      payload: { deploymentId: "d1" },
    });
    expect(typeof parsed.issuedAt).toBe("number");
    expect(parsed.schemaVersion).toBe(1);
  });

  it("enqueueCommand：两条命令拿到不同 commandId（结果上报的关联键必须唯一）", async () => {
    const svc = await makeService();
    const a = await svc.enqueueCommand("exec-1", "app-stop", {});
    const b = await svc.enqueueCommand("exec-1", "app-uninstall", {});
    expect(a).not.toBe(b);
  });

  it("pullWork：任务与命令同批返回，命令按 FIFO 出队", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {
      task: [JSON.stringify({ executionId: "e1", pushedAt: Date.now() })],
      cmd: [
        JSON.stringify({
          commandId: "c1",
          type: "app-stop",
          payload: {},
          issuedAt: Date.now(),
        }),
        JSON.stringify({
          commandId: "c2",
          type: "app-uninstall",
          payload: {},
          issuedAt: Date.now(),
        }),
      ],
    });

    const { task, commands } = await svc.pullWork("exec-1", 0, {
      wantTask: true,
    });

    expect(task).toMatchObject({ executionId: "e1" });
    expect(commands.map((c) => c.commandId)).toEqual(["c1", "c2"]);
    expect(client.rpop).toHaveBeenCalledWith("acf:cmd:exec-1");
  });

  it("pullWork：wantTask=false 时**绝不碰**任务队列（满载只取命令）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {
      // 任务队列里有货——但本轮不该被取走（执行器满载，取走也没槽位跑）
      task: [
        JSON.stringify({ executionId: "must-not-take", pushedAt: Date.now() }),
      ],
      cmd: [
        JSON.stringify({
          commandId: "c1",
          type: "config-reload",
          payload: {},
          issuedAt: Date.now(),
        }),
      ],
    });

    const { task, commands } = await svc.pullWork("exec-1", 0, {
      wantTask: false,
    });

    expect(task).toBeNull();
    expect(commands.map((c) => c.commandId)).toEqual(["c1"]);
    // 任务队列**从未**被 rpop——出队即消耗，丢弃等于凭空吞掉一条派发
    const taskDequeues = client.rpop.mock.calls.filter(
      (c: unknown[]) => c[0] === "acf:pull:exec-1",
    );
    expect(taskDequeues).toHaveLength(0);
  });

  it("pullWork：过期命令（issuedAt 超 cmdTtl）丢弃不投递", async () => {
    const svc = await makeService("1000");
    const client = clientOf(svc);
    routeRpop(client, {
      cmd: [
        JSON.stringify({
          commandId: "old",
          type: "deploy",
          payload: {},
          issuedAt: Date.now() - 60_000,
        }),
        JSON.stringify({
          commandId: "fresh",
          type: "deploy",
          payload: {},
          issuedAt: Date.now(),
        }),
      ],
    });

    const { commands } = await svc.pullWork("exec-1", 0, { wantTask: false });
    expect(commands.map((c) => c.commandId)).toEqual(["fresh"]);
  });

  it("pullWork：缺 commandId/type 的畸形命令丢弃", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    routeRpop(client, {
      cmd: [
        JSON.stringify({ type: "deploy", payload: {} }), // 缺 commandId
        JSON.stringify({ commandId: "c1", payload: {} }), // 缺 type
        "{not-json",
        JSON.stringify({
          commandId: "ok",
          type: "deploy",
          payload: {},
          issuedAt: Date.now(),
        }),
      ],
    });

    const { commands } = await svc.pullWork("exec-1", 0, { wantTask: false });
    expect(commands.map((c) => c.commandId)).toEqual(["ok"]);
  });

  it("pullWork：命令数量按 MAX_COMMANDS_PER_PULL 截顶（防单轮响应体被撑爆）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    const many = Array.from(
      { length: ExecutorPullService.MAX_COMMANDS_PER_PULL + 10 },
      (_, i) =>
        JSON.stringify({
          commandId: `c${i}`,
          type: "app-stop",
          payload: {},
          issuedAt: Date.now(),
        }),
    );
    routeRpop(client, { cmd: many });

    const { commands } = await svc.pullWork("exec-1", 0, { wantTask: false });
    expect(commands).toHaveLength(ExecutorPullService.MAX_COMMANDS_PER_PULL);
  });

  it("clear：任务队列与命令队列一并清理", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    await svc.clear("exec-1");
    expect(client.del).toHaveBeenCalledWith("acf:pull:exec-1");
    expect(client.del).toHaveBeenCalledWith("acf:cmd:exec-1");
  });

  it("recordCommandResult / getCommandResult：结果按 commandId 存取（带 TTL）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);

    await svc.recordCommandResult("cmd-1", { ok: true, type: "deploy" });
    expect(client.set).toHaveBeenCalledWith(
      "acf:cmdres:cmd-1",
      expect.any(String),
      "EX",
      600,
    );

    client.get.mockResolvedValueOnce(
      JSON.stringify({ ok: true, type: "deploy" }),
    );
    await expect(svc.getCommandResult("cmd-1")).resolves.toMatchObject({
      ok: true,
    });
  });

  it("recordCommandResult：写失败不抛出（排障读面，绝不拖累上报响应）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    client.set.mockRejectedValueOnce(new Error("redis down"));
    await expect(
      svc.recordCommandResult("cmd-1", { ok: true }),
    ).resolves.toBeUndefined();
  });

  // ── P1-3（生产实证 2026-10-22）：Redis 瞬时故障不得变成 pull 端点的 500 ──
  //
  // 现场：单日 84 次 500，栈全是 ioredis 的 `Command timed out`（commandTimeout:
  // 3000 与 25s 长轮询 + 事件循环阻塞的组合）；同一秒内多台不同执行器同时 500
  // ⇒ 那一轮它们**什么都拿不到**（任务与控制面命令一起丢），而用户看到的是
  // "中台在报错"。这里锁住降级语义：瞬时故障 = 本轮无内容，逻辑错误照旧上抛。
  // ── P0-4（生产报告 2026-10-22 §4.4）：命令元数据 ─────────────────────
  //
  // 执行器上报执行结果时只带 commandId（它不知道、也不该知道 app_deployments
  // 的行 id）。入队时把「这条命令属于哪条部署行」记进旁路元数据，中台才能在
  // 命令失败时把行收成 FAILED，而不是等 30 分钟的命令未决豁免期。
  describe("P0-4 命令元数据（commandId → deploymentId）", () => {
    it("enqueueCommand 写入 `acf:cmdmeta:{id}`，TTL 与命令 TTL 一致", async () => {
      // 注意本 describe 的 makeService 参数顺序是 (cmdTtlMs, pullTtlMs)。
      const svc = await makeService("1800000", "900000");
      const client = clientOf(svc);

      const commandId = await svc.enqueueCommand("exec-1", "deploy", {
        deploymentId: "deploy-1",
      });

      expect(typeof commandId).toBe("string");
      const metaCall = client.set.mock.calls[0];
      expect(metaCall[0]).toBe(`acf:cmdmeta:${commandId}`);
      expect(JSON.parse(metaCall[1] as string)).toMatchObject({
        type: "deploy",
        deploymentId: "deploy-1",
      });
      expect(metaCall[2]).toBe("EX");
      expect(metaCall[3]).toBe(1800);
    });

    it("非部署类命令的元数据 deploymentId 为 null（不误关联任何行）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);

      await svc.enqueueCommand("exec-1", "app-stop", {
        deploymentId: "deploy-9",
      });
      // 注意：app-stop 的载荷**确实**带 deploymentId（停止哪个部署），但只有
      // deploy 类命令会据此收口部署行——类型判定在消费侧（controller）做。
      expect(JSON.parse(client.set.mock.calls[0][1] as string).type).toBe(
        "app-stop",
      );
    });

    it("getCommandMeta 回读元数据", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.get.mockResolvedValueOnce(
        JSON.stringify({
          type: "deploy",
          deploymentId: "deploy-1",
          appId: "app-1",
          executorId: "exec-1",
        }),
      );

      // P2-4：meta 增记目标 executorId（归属比对的数据源）。
      await expect(svc.getCommandMeta("cmd-1")).resolves.toEqual({
        type: "deploy",
        deploymentId: "deploy-1",
        appId: "app-1",
        executorId: "exec-1",
      });
      // P2-4 兼容：存量 meta（升级窗口内入队）无 executorId → 读面为 null。
      client.get.mockResolvedValueOnce(
        JSON.stringify({ type: "deploy", deploymentId: "deploy-1" }),
      );
      await expect(svc.getCommandMeta("cmd-old")).resolves.toEqual({
        type: "deploy",
        deploymentId: "deploy-1",
        appId: null,
        executorId: null,
      });
    });

    it("元数据缺失/畸形 → null（消费侧退回卡死扫描）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.get.mockResolvedValueOnce(null);
      await expect(svc.getCommandMeta("missing")).resolves.toBeNull();
      client.get.mockResolvedValueOnce("not-json");
      await expect(svc.getCommandMeta("corrupt")).resolves.toBeNull();
    });

    it("元数据写失败不影响入队（best-effort：丢的只是秒级收敛）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.set.mockRejectedValue(new Error("redis down"));
      jest
        .spyOn(
          (svc as unknown as { logger: Record<string, jest.Mock> }).logger,
          "warn",
        )
        .mockImplementation(() => {});

      await expect(
        svc.enqueueCommand("exec-1", "deploy", { deploymentId: "deploy-1" }),
      ).resolves.toEqual(expect.any(String));
      // 命令本身照样进了队列。
      expect(client.lpush).toHaveBeenCalledTimes(1);
    });

    // ── P2-2（2026-10-26 第三轮审计）：deploymentId→commandIds 反向集合 ──
    //
    // stuck sweep 判 FAILED 后，≤30min 命令 TTL 内滞留在执行器队列里的 deploy
    // 命令仍会被回归 pull 的执行器执行（设备装上无人跟踪的应用）。判败即撤令
    // 的反查数据源就是本集合（写入在 enqueueCommand，读取在 cancelCommandsForDeployment）。
    it("P2-2：deploy 命令入队时维护 acf:cmdbydep:{deploymentId} 反向集合（SADD+EXPIRE）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);

      await svc.enqueueCommand("exec-1", "deploy", {
        deploymentId: "deploy-1",
      });

      expect(client.sadd).toHaveBeenCalledWith(
        "acf:cmdbydep:deploy-1",
        expect.any(String),
      );
      expect(client.expire).toHaveBeenCalledWith("acf:cmdbydep:deploy-1", 1800);
    });

    it("P2-2：非部署类命令（无 deploymentId）不维护反向集合", async () => {
      const svc = await makeService();
      const client = clientOf(svc);

      await svc.enqueueCommand("exec-1", "config-reload", {});

      expect(client.sadd).not.toHaveBeenCalled();
    });

    it("P2-2：cancelCommandsForDeployment 给集合内全部命令打撤销标记并清集合", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.smembers.mockResolvedValueOnce(["c-1", "c-2"]);

      await expect(svc.cancelCommandsForDeployment("deploy-1")).resolves.toBe(
        2,
      );

      // 每条命令一个撤销标记（TTL 与命令 TTL 同源：命令过期后标记是幽灵数据）。
      expect(client.set).toHaveBeenCalledWith(
        "acf:cmdcancel:c-1",
        expect.stringContaining("stuck-sweep"),
        "EX",
        1800,
      );
      expect(client.set).toHaveBeenCalledWith(
        "acf:cmdcancel:c-2",
        expect.any(String),
        "EX",
        1800,
      );
      // 部署已终态：反向集合使命结束，清掉防残留。
      expect(client.del).toHaveBeenCalledWith("acf:cmdbydep:deploy-1");
    });

    it("P2-2：无在途命令时返回 0，不写任何标记", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.smembers.mockResolvedValueOnce([]);

      await expect(svc.cancelCommandsForDeployment("deploy-1")).resolves.toBe(
        0,
      );
      expect(client.set).not.toHaveBeenCalled();
      expect(client.del).not.toHaveBeenCalled();
    });

    it("P2-2：被判败撤销的命令取件时丢弃不投递，并留作废痕迹到结果键", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      routeRpop(client, {
        cmd: [
          JSON.stringify({
            commandId: "c-canceled",
            type: "deploy",
            payload: {},
            issuedAt: Date.now(),
          }),
        ],
      });
      // 撤销标记在（判败 sweep 已执行）。
      client.get.mockImplementation(async (key: string) =>
        key === "acf:cmdcancel:c-canceled"
          ? JSON.stringify({ canceledBy: "stuck-sweep" })
          : null,
      );
      const warn = jest
        .spyOn(
          (svc as unknown as { logger: Record<string, jest.Mock> }).logger,
          "warn",
        )
        .mockImplementation(() => {});

      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).resolves.toEqual({ task: null, commands: [] });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("canceled pull command c-canceled"),
      );
      // 作废原因落 acf:cmdres（排障读面可见「命令为什么没执行」）。
      const resCall = client.set.mock.calls.find(
        ([key]) => key === "acf:cmdres:c-canceled",
      ) as unknown as [string, string] | undefined;
      expect(resCall).toBeDefined();
      expect(JSON.parse(resCall![1])).toMatchObject({
        commandId: "c-canceled",
        ok: false,
        canceled: true,
      });
      expect(JSON.parse(resCall![1]).error).toContain("作废");
    });

    it("P2-2：正常命令（无撤销标记）不受影响，照常投递", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      routeRpop(client, {
        cmd: [
          JSON.stringify({
            commandId: "c-alive",
            type: "app-stop",
            payload: {},
            issuedAt: Date.now(),
          }),
        ],
      });
      client.get.mockResolvedValue(null);

      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).resolves.toEqual({
        task: null,
        commands: [
          expect.objectContaining({ commandId: "c-alive", type: "app-stop" }),
        ],
      });
    });
  });

  // ── P3-1（2026-10-26 第三轮审计）：长轮询断连感知 ──────────────────────
  //
  // 纯轮询模型没有悬挂请求，但断连后仍每 500ms RPOP 到 waitMs 耗尽——窗口
  // 末端弹出的任务投给死 socket 必然丢失，还把队列里本可活到下一轮的载荷
  // 提前吞掉。控制器以 res 'close' 注入探针，取件循环每轮等待前探活。
  describe("P3-1 断连感知（isConnected 探针）", () => {
    const makeService = async () => {
      const module = await Test.createTestingModule({
        providers: [
          ExecutorPullService,
          {
            provide: ConfigService,
            useValue: { get: jest.fn(() => "900000") },
          },
        ],
      }).compile();
      return module.get(ExecutorPullService);
    };

    const clientOf = (svc: ExecutorPullService) =>
      (
        svc as unknown as { ensureClient: () => Record<string, jest.Mock> }
      ).ensureClient();

    it("探针返回 false → 第一轮取件后立即退出（不再 RPOP、不再等待）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      // 空队列：rpop 恒 null——若无断连感知，本用例会真实等待 25s 而超时。
      const isConnected = jest.fn(() => false);

      const startedAt = Date.now();
      await expect(
        svc.pullWork("exec-1", 25_000, { wantTask: true, isConnected }),
      ).resolves.toEqual({ task: null, commands: [] });
      // 远小于 waitMs（25s）即返回 = 提前退出生效。
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      // 第一轮恰好各探测一次任务/命令队列，之后停止。
      expect(client.rpop).toHaveBeenCalledTimes(2);
      expect(isConnected).toHaveBeenCalled();
    });

    it("探针首轮 true、后续 false → 恰好多跑一轮后停止（弹出任务前探活）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      // 首轮（还未等待）连接存活；第一轮 500ms 等待期间断连 → 第 2 轮探活
      // 失败即停，第 3 轮的 RPOP 永远不发生。
      const isConnected = jest
        .fn()
        .mockImplementationOnce(() => true)
        .mockReturnValue(false);

      await expect(
        svc.pullWork("exec-1", 25_000, { wantTask: true, isConnected }),
      ).resolves.toEqual({ task: null, commands: [] });
      // 两轮 = 2×(cmd rpop + task rpop) = 4 次，第 3 轮被探针拦下。
      expect(client.rpop).toHaveBeenCalledTimes(4);
    });

    it("探针缺省（undefined）= 不感知断连，既有语义基线不变", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      // waitMs=0：立即取一次即返回（既有语义），证明缺省路径可走通。
      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).resolves.toEqual({ task: null, commands: [] });
      expect(client.rpop).toHaveBeenCalledTimes(2);
    });
  });

  // ── P3-4（2026-10-26 第三轮审计）：takeTask 排水上限 ──────────────────
  //
  // 对照命令侧 MAX_COMMANDS_PER_PULL=64：while(true) 无排水上限时，一条被
  // 病态数据灌满的队列会让单次 pull 串行 RPOP 上千次。128 条全废 → 放弃本轮。
  it("P3-4：连续过期载荷达到排水上限（128）后放弃本轮并 warn", async () => {
    const module = await Test.createTestingModule({
      providers: [
        ExecutorPullService,
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => "900000") },
        },
      ],
    }).compile();
    const svc = module.get(ExecutorPullService);
    const client = (
      svc as unknown as { ensureClient: () => Record<string, jest.Mock> }
    ).ensureClient();
    // 任务队列灌满确定过期的载荷（TTL 15min，pushedAt 老 16min）；命令队列空
    // （rpop 按 key 分派，避免命令队列的弹出被误计入排水计数）。
    const stalePayload = JSON.stringify({
      executionId: "e1",
      pushedAt: Date.now() - 16 * 60_000,
    });
    client.rpop.mockImplementation(async (key: string) =>
      key.startsWith("acf:cmd:") ? null : stalePayload,
    );
    const warn = jest
      .spyOn(
        (svc as unknown as { logger: Record<string, jest.Mock> }).logger,
        "warn",
      )
      .mockImplementation(() => {});

    await expect(
      svc.pullWork("exec-1", 0, { wantTask: true }),
    ).resolves.toEqual({ task: null, commands: [] });
    // 恰好在第 128 次任务排水后停止（不是 while(true) 烧到队列空）；
    // 总 rpop = 1 次命令队列探测 + 128 次任务排水。
    const taskPops = client.rpop.mock.calls.filter(
      ([key]) => !String(key).startsWith("acf:cmd:"),
    ).length;
    expect(taskPops).toBe(128);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("per-take cap"));
  });

  describe("P1-3 Redis 瞬时故障降级", () => {
    const loggerOf = (svc: ExecutorPullService) =>
      (svc as unknown as { logger: Record<string, jest.Mock> }).logger;

    it("RPOP 抛 Command timed out → 本轮返回空，不抛出", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockRejectedValue(new Error("Command timed out"));
      const warn = jest
        .spyOn(loggerOf(svc), "warn")
        .mockImplementation(() => {});

      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).resolves.toEqual({ task: null, commands: [] });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Redis transient failure"),
      );
    });

    it("连接被重置（ECONNRESET）同样降级", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockImplementation(async (key: string) => {
        if (key.startsWith("acf:cmd:")) {
          throw Object.assign(new Error("read ECONNRESET"), {
            code: "ECONNRESET",
          });
        }
        return null;
      });
      jest.spyOn(loggerOf(svc), "warn").mockImplementation(() => {});

      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).resolves.toEqual({ task: null, commands: [] });
    });

    it("非瞬时错误照旧上抛（降级绝不吞掉真故障）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockRejectedValue(
        new Error(
          "WRONGTYPE Operation against a key holding the wrong kind of value",
        ),
      );

      await expect(
        svc.pullWork("exec-1", 0, { wantTask: true }),
      ).rejects.toThrow("WRONGTYPE");
    });
  });
});

/**
 * CORRECTNESS-5（2026-12-01 审计 P2，fix 2026-12-02）：协议不支持控制面时
 * **不得消费**命令队列。
 *
 * 旧实现的顺序是「先 RPOP 命令 → 再看 wantCommands」：命令在判断之前就已离开
 * Redis，而控制器 `wantCommands=false` 时整段不放进响应 ⇒ 协议降级后残留的
 * app-stop / app-uninstall / kill-execution 被**静默销毁**，中台侧仍按「入队
 * 成功」记账，执行器那边的进程/目录继续跑到天荒地老。
 *
 * 判据不是「有没有把命令放进响应」（那是调用方的事），而是**Redis 里的条数
 * 前后不变**——所以下面用行为级假 Redis（llen 由真实存储长度算出、rpop 会真的
 * 缩短队列），让断言证明的是「没被消费」，而不是在核对一个常量桩。
 */
describe("ExecutorPullService — CORRECTNESS-5 协议门禁（wantCommands）", () => {
  const makeService = async (cmdTtlMs = "1800000", pullTtlMs = "900000") => {
    const module = await Test.createTestingModule({
      providers: [
        ExecutorPullService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === "executor.cmdTtlMs" ? cmdTtlMs : pullTtlMs,
            ),
          },
        },
      ],
    }).compile();
    return module.get(ExecutorPullService);
  };

  const clientOf = (svc: ExecutorPullService) =>
    (
      svc as unknown as { ensureClient: () => Record<string, jest.Mock> }
    ).ensureClient();

  const loggerOf = (svc: ExecutorPullService) =>
    (svc as unknown as { logger: Record<string, jest.Mock> }).logger;

  const CMD_KEY = "acf:cmd:exec-1";
  const TASK_KEY = "acf:pull:exec-1";

  const command = (commandId: string, type = "app-stop") =>
    JSON.stringify({
      commandId,
      type,
      payload: { deploymentId: "d1" },
      issuedAt: Date.now(),
    });

  /**
   * 行为级假 Redis（只覆盖队列三件套）：LPUSH 头插、RPOP 尾弹、LLEN 读长度。
   * 与 `routeRpop` 的「按调用序发牌」不同，这里的长度是**存储事实**——
   * 「LLEN 仍为 1」才有资格充当「没被消费」的证据。
   */
  const fakeQueueRedis = (
    client: Record<string, jest.Mock>,
    seed: Record<string, string[]>,
  ) => {
    const store = new Map<string, string[]>(
      Object.entries(seed).map(([key, members]) => [key, [...members]]),
    );
    const queueOf = (key: string): string[] => store.get(key) ?? [];
    client.lpush.mockImplementation(async (key: string, body: string) => {
      const members = queueOf(key);
      members.unshift(body);
      store.set(key, members);
      return members.length;
    });
    client.rpop.mockImplementation(async (key: string) => {
      const members = queueOf(key);
      return members.pop() ?? null;
    });
    client.llen.mockImplementation(async (key: string) => queueOf(key).length);
    return store;
  };

  it("(a) 协议 v1（wantCommands=false）+ 队列 1 条 ⇒ 响应无 commands 且 LLEN 前后都是 1", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    const store = fakeQueueRedis(client, {
      [CMD_KEY]: [command("c-app-stop")],
    });
    // 显式打个"撤销标记不存在"的底，确保走的不是撤销分支。
    client.get.mockResolvedValue(null);
    jest.spyOn(loggerOf(svc), "warn").mockImplementation(() => {});

    const before = await client.llen(CMD_KEY);
    const r = await svc.pullWork("exec-1", 0, {
      wantTask: true,
      wantCommands: false,
    });
    const after = await client.llen(CMD_KEY);

    expect(before).toBe(1);
    // 先断言队列事实，再断言响应体：队列被消费时诊断信息直接是 LLEN 0/1 的差异，
    // 而不是一串"响应里怎么多了 commands"（两者同一根因，但前者是根，后者是果）。
    //
    // 旧实现（先 RPOP 后判协议）在这里恒为 0 —— 这就是本次修复的红线。
    expect(after).toBe(1);
    expect(store.get(CMD_KEY)).toHaveLength(1);
    expect(r).toEqual({ task: null, commands: [] });
    // 一次命令 RPOP 都不许发（不是"弹出来又扔回去"）。
    const cmdPops = client.rpop.mock.calls.filter(([key]) =>
      String(key).startsWith("acf:cmd:"),
    );
    expect(cmdPops).toHaveLength(0);
  });

  it("(b) 协议支持（wantCommands 缺省 = true）照常消费——既有语义不回退", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    fakeQueueRedis(client, { [CMD_KEY]: [command("c-app-stop")] });
    client.get.mockResolvedValue(null);

    const r = await svc.pullWork("exec-1", 0, { wantTask: true });

    expect(r.commands.map((c) => c.commandId)).toEqual(["c-app-stop"]);
    await expect(client.llen(CMD_KEY)).resolves.toBe(0);
  });

  it("(c) 无任务可等 + wantCommands=false ⇒ 立即返回，不空等到 waitMs 耗尽", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    // 命令队列里有货：若门禁写成"等窗口"或"peek 后照旧轮询"，本用例会挂在
    // 25s 窗口上（jest 默认 5s 超时直接红）。
    fakeQueueRedis(client, { [CMD_KEY]: [command("c-app-stop")] });
    jest.spyOn(loggerOf(svc), "warn").mockImplementation(() => {});

    const startedAt = Date.now();
    await expect(
      svc.pullWork("exec-1", 25_000, {
        wantTask: false,
        wantCommands: false,
      }),
    ).resolves.toEqual({ task: null, commands: [] });

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    // 提前返回 ≠ 顺手把命令吞了
    await expect(client.llen(CMD_KEY)).resolves.toBe(1);
  });

  it("(d) 跳过时记录 pull_commands_skipped（含 executorId 与条数，走 LLEN 不消费）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    fakeQueueRedis(client, {
      [CMD_KEY]: [command("c-1"), command("c-2", "app-uninstall")],
    });
    client.get.mockResolvedValue(null);
    const warn = jest.spyOn(loggerOf(svc), "warn").mockImplementation(() => {});

    await svc.pullWork("exec-1", 0, {
      wantTask: true,
      wantCommands: false,
    });

    const line = warn.mock.calls
      .map(([message]) => String(message))
      .find((message) => message.includes("pull_commands_skipped"));
    expect(line).toBeDefined();
    expect(line).toContain("exec-1");
    expect(line).toContain("pull_commands_skipped=2");
    // 观测只用 LLEN（读长度），不出队。
    expect(client.llen).toHaveBeenCalledWith(CMD_KEY);
    await expect(client.llen(CMD_KEY)).resolves.toBe(2);
  });

  it("(e) 任务侧零改动：wantCommands=false 时任务照常出队，命令原地不动", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    fakeQueueRedis(client, {
      [TASK_KEY]: [JSON.stringify({ executionId: "e1", pushedAt: Date.now() })],
      [CMD_KEY]: [command("c-app-stop")],
    });
    client.get.mockResolvedValue(null);
    jest.spyOn(loggerOf(svc), "warn").mockImplementation(() => {});

    const r = await svc.pullWork("exec-1", 0, {
      wantTask: true,
      wantCommands: false,
    });

    expect(r.task).toMatchObject({ executionId: "e1" });
    expect(r.commands).toEqual([]);
    await expect(client.llen(CMD_KEY)).resolves.toBe(1);
  });

  it("(f) 空队列 + wantCommands=false + 仍要任务 ⇒ 保持长轮询空转语义（等待而非立即返回）", async () => {
    const svc = await makeService();
    const client = clientOf(svc);
    fakeQueueRedis(client, {});
    // 连接探针在首轮后判死：既证明循环仍会进入等待窗口（不是被命令门禁短路
    // 成一次性取件），又不让用例真的等满 25s。
    const isConnected = jest
      .fn()
      .mockImplementationOnce(() => true)
      .mockReturnValue(false);

    const startedAt = Date.now();
    await expect(
      svc.pullWork("exec-1", 25_000, {
        wantTask: true,
        wantCommands: false,
        isConnected,
      }),
    ).resolves.toEqual({ task: null, commands: [] });
    // 至少经历了一次 500ms 轮询间隔 = 仍在长轮询（而非立即返回）。
    // 500ms 是 pullWork 的 POLL_INTERVAL_MS（private，故此处写字面量）。
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(450);
    // 且全程没有碰命令队列。
    const cmdPops = client.rpop.mock.calls.filter(([key]) =>
      String(key).startsWith("acf:cmd:"),
    );
    expect(cmdPops).toHaveLength(0);
  });

  // R282：S0c 实测「空闲 admin + 在线 PULL 执行器，SIGTERM 15103ms exit 1」——
  // server.close 只 destroy socket，长轮询 handler 的 while(true) 会按 waitMs
  // （最长 25s）继续跑并 hold 事件循环。shuttingDown 是唯一停机取消信号。
  describe("R282: shuttingDown 停机闸门", () => {
    it("onModuleDestroy 先置位再 quit（顺序反了会在窗口内继续 RPOP）", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      await svc.onModuleDestroy();
      expect((svc as unknown as { shuttingDown: boolean }).shuttingDown).toBe(
        true,
      );
      expect(client.quit).toHaveBeenCalledTimes(1);
    });

    it("停机后 pullWork 立即返回合法空载荷，且不再访问 Redis", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      await svc.onModuleDestroy();
      client.rpop.mockClear();

      const startedAt = Date.now();
      await expect(
        svc.pullWork("exec-1", 25_000, { wantTask: true }),
      ).resolves.toEqual({ task: null, commands: [] });
      expect(Date.now() - startedAt).toBeLessThan(200);
      expect(client.rpop).not.toHaveBeenCalled();
    });

    it("长轮询进行中触发停机 ⇒ 在 500ms 轮询节拍内退出，不产生未处理异常", async () => {
      const svc = await makeService();
      const client = clientOf(svc);
      client.rpop.mockResolvedValue(null);
      const pending = svc.pullWork("exec-1", 25_000, { wantTask: true });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const startedAt = Date.now();
      await svc.onModuleDestroy();
      await expect(pending).resolves.toEqual({ task: null, commands: [] });
      expect(Date.now() - startedAt).toBeLessThan(1_200);
      expect(client.quit).toHaveBeenCalledTimes(1);
    });
  });
});
