import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

/**
 * C6（Wave 29）：发送幂等键 `clientMessageId` 贯穿「追加消息 + 续跑」。
 *
 * 级别：**单测 + 真内存状态机 + 假 PG 端口**。断言的是**实际副作用**——写了几条
 * user 步、入队/steer 几次、第二次请求拿到了什么，不是「接口返回 200」。
 *
 * ⚠ 未覆盖（需要真 PG，本 spec 不做）：部分唯一索引本身的 DDL 行为（并发插入是否
 * 真的只留一条、down 是否可回滚）。这里用替身**模拟**该索引的语义（同 key 第二次
 * 插入抛 23505 + constraint 名），只能证明服务端在「索引已存在且按契约报错」时的
 * 处理正确；索引是否被正确创建由迁移 spec + 真 PG e2e 负责。
 */
import { AgentMessageDto } from "../dto/agent-interaction.dto";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";

type Any = Record<string, any>;

const SID = "44444444-4444-4444-8444-444444444444";
const CLIENT_ID = "o1m9z3-ab12cd";

/** 模拟 `uq_agent_steps_client_message` 的 23505（与 PG 一样带约束名）。 */
function uniqueViolation(constraint = "uq_agent_steps_client_message"): Error {
  return Object.assign(
    new Error("duplicate key value violates unique constraint"),
    {
      code: "23505",
      constraint,
    },
  );
}

/**
 * 假会话端口：`agent_steps` 用内存数组模拟，`(sessionId, clientMessageId)` 非空重复时
 * 抛 23505——语义与部分唯一索引一致（NULL 键永不冲突）。
 */
function makeSessions(status: string = "pending") {
  const session: Any = {
    id: SID,
    kind: "chat",
    status,
    totalSteps: 0,
    contextJson: null,
  };
  const rows: Any[] = [];
  const appended: Any[] = [];
  let seq = 0;
  const sessions = {
    requireById: jest.fn(async () => session),
    findStepByClientMessageId: jest.fn(
      async (sid: string, key: string) =>
        rows.find(
          (row) => row.sessionId === sid && row.clientMessageId === key,
        ) ?? null,
    ),
    appendStep: jest.fn(async (sid: string, input: Any) => {
      const key = input.clientMessageId ?? null;
      if (
        key &&
        rows.some((row) => row.sessionId === sid && row.clientMessageId === key)
      ) {
        throw uniqueViolation();
      }
      seq += 1;
      const row = {
        id: `step-${seq}`,
        sessionId: sid,
        seq,
        eventSeq: seq + 100,
        ...input,
      };
      rows.push(row);
      appended.push({ seq, ...input });
      return row;
    }),
    reopenForResume: jest.fn(async () => false),
  };
  return { session, sessions, rows, appended };
}

function makeStream(status: string = "pending") {
  const fixture = makeSessions(status);
  const config = { get: jest.fn(() => undefined) };
  const svc = new AgentEventStreamService(
    config as never,
    fixture.sessions as never,
    { query: jest.fn() } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  const publishDurableEvent = jest.fn();
  (svc as Any).publishDurableEvent = publishDurableEvent;
  const redis = {
    rpush: jest.fn(async () => 1),
    expire: jest.fn(async () => 1),
    lrange: jest.fn(async () => []),
    del: jest.fn(async () => 1),
    set: jest.fn(async () => "OK"),
  };
  (svc as Any).getPublisher = () => redis;
  const enqueued: Any[] = [];
  svc.enqueueResume = async (sid: string, stepSeq: number, mode: string) => {
    enqueued.push({ sid, stepSeq, mode });
  };
  return { ...fixture, svc, redis, enqueued, publishDurableEvent };
}

describe("C6 发送幂等键：同 (sessionId, clientMessageId) 只落一条、只续跑一轮", () => {
  it("同 id 两次 ⇒ 一条 user 步、一次入队，第二次 deduplicated 且 stepSeq 指向首次", async () => {
    const { svc, sessions, appended, enqueued } = makeStream("pending");

    const first = await svc.sendMessageAndResume(SID, {
      content: "按这个方案改",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });
    const second = await svc.sendMessageAndResume(SID, {
      content: "按这个方案改",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });

    // 副作用：只写了一条 step、只入队一次。
    expect(appended).toHaveLength(1);
    expect(enqueued).toHaveLength(1);
    expect(sessions.appendStep).toHaveBeenCalledTimes(1);
    // 首次响应：老形状 + 无 deduplicated（缺省 undefined，不破坏旧消费方）。
    expect(first).toMatchObject({
      sessionId: SID,
      stepSeq: 1,
      action: "enqueued",
    });
    expect(first.deduplicated).toBeUndefined();
    // 重放响应：同形 + deduplicated:true，stepSeq 是**首次**那条。
    expect(second).toMatchObject({
      sessionId: SID,
      stepSeq: 1,
      action: "enqueued",
      deduplicated: true,
    });
    expect(second.deduplicated).toBe(true);
  });

  it("content 不同但 id 相同 ⇒ 以首次落库为准，绝不覆盖正文", async () => {
    const { svc, rows } = makeStream("pending");
    await svc.sendMessageAndResume(SID, {
      content: "第一版",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });
    const second = await svc.sendMessageAndResume(SID, {
      content: "改了几个字的第二版",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe("[alice] 第一版");
    expect(rows[0].content).not.toContain("第二版");
    expect(second.deduplicated).toBe(true);
  });

  it("不同 id ⇒ 两条 user 步、两轮续跑（幂等不是「同会话一次」）", async () => {
    const { svc, appended, enqueued } = makeStream("pending");
    const a = await svc.sendMessageAndResume(SID, {
      content: "第一句",
      actor: "alice",
      clientMessageId: "id-a",
    });
    const b = await svc.sendMessageAndResume(SID, {
      content: "第二句",
      actor: "alice",
      clientMessageId: "id-b",
    });

    expect(appended).toHaveLength(2);
    expect(enqueued).toHaveLength(2);
    expect(a.stepSeq).toBe(1);
    expect(b.stepSeq).toBe(2);
    expect(b.deduplicated).toBeUndefined();
  });

  it("不带 id ⇒ 行为逐字不变（不去重、不查键、响应无 deduplicated）", async () => {
    const { svc, appended, sessions } = makeStream("pending");
    const a = await svc.sendMessageAndResume(SID, {
      content: "再来一条",
      actor: "bob",
    });
    const b = await svc.sendMessageAndResume(SID, {
      content: "再来一条",
      actor: "bob",
    });

    expect(appended).toHaveLength(2);
    expect(sessions.findStepByClientMessageId).not.toHaveBeenCalled();
    expect(a.deduplicated).toBeUndefined();
    expect(b.deduplicated).toBeUndefined();
    // 没带键 ⇒ 列上不写值（否则空串会把所有消息塞进同一个幂等域）。
    expect(appended[0].clientMessageId).toBeUndefined();
    expect(appended[1].clientMessageId).toBeUndefined();
  });

  it("非法 id（含空格/超长）在服务层被忽略：不去重、不落列", async () => {
    const { svc, appended, sessions } = makeStream("pending");
    await svc.sendMessageAndResume(SID, {
      content: "一",
      actor: "bob",
      clientMessageId: "bad id!",
    });
    await svc.sendMessageAndResume(SID, {
      content: "二",
      actor: "bob",
      clientMessageId: "bad id!",
    });

    expect(appended).toHaveLength(2);
    expect(appended[0].clientMessageId).toBeUndefined();
    expect(sessions.findStepByClientMessageId).not.toHaveBeenCalled();
  });

  it("运行中会话：同 id 只 steer 一次，第二次按 deduplicated 返回 steered", async () => {
    const { svc, redis, appended } = makeStream("running");
    const first = await svc.sendMessageAndResume(SID, {
      content: "换个方向查",
      mode: "steer",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });
    const second = await svc.sendMessageAndResume(SID, {
      content: "换个方向查",
      mode: "steer",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });

    expect(first).toMatchObject({ action: "steered", stepSeq: 1 });
    expect(second).toMatchObject({ action: "steered", deduplicated: true });
    expect(appended).toHaveLength(1);
    expect(redis.rpush).toHaveBeenCalledTimes(1);
  });

  it("并发重放：唯一索引抛 23505 ⇒ 回读首次行按幂等成功返回（不当错误外抛）", async () => {
    const { svc, sessions, rows } = makeStream("pending");
    // 首次请求已落库，但第一次读面看不到它（模拟另一副本/读延迟）；插入时撞唯一索引。
    rows.push({
      id: "step-9",
      sessionId: SID,
      seq: 9,
      clientMessageId: CLIENT_ID,
      content: "[alice] 首次",
    });
    sessions.findStepByClientMessageId.mockImplementationOnce(async () => null);

    const result = await svc.sendMessageAndResume(SID, {
      content: "首次",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });

    expect(result).toMatchObject({
      sessionId: SID,
      stepSeq: 9,
      deduplicated: true,
    });
    expect(sessions.appendStep).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it("撞的是别的唯一索引（seq 冲突）⇒ 原样外抛，绝不吞成幂等成功", async () => {
    const { svc, sessions, rows } = makeStream("pending");
    rows.push({
      id: "step-1",
      sessionId: SID,
      seq: 1,
      clientMessageId: "other-key",
      content: "[alice] 别的消息",
    });
    sessions.findStepByClientMessageId.mockImplementationOnce(async () => null);
    sessions.appendStep.mockRejectedValueOnce(
      uniqueViolation("idx_agent_steps_sessionId_seq"),
    );

    await expect(
      svc.sendMessageAndResume(SID, {
        content: "撞 seq",
        actor: "alice",
        clientMessageId: CLIENT_ID,
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("终态会话 + 幂等命中 ⇒ 返回 deduplicated（不是 rejected_terminal）", async () => {
    // 首次请求把会话跑到 succeeded，客户端响应丢了再重试：这条消息**早已落库**，
    // 回 rejected_terminal 会让客户端以为没送达、把条目永远留在待发送队列里。
    const { svc, rows, enqueued } = makeStream("succeeded");
    rows.push({
      id: "step-3",
      sessionId: SID,
      seq: 3,
      clientMessageId: CLIENT_ID,
      content: "[alice] 早已落库",
    });

    const result = await svc.sendMessageAndResume(SID, {
      content: "早已落库",
      actor: "alice",
      clientMessageId: CLIENT_ID,
    });

    expect(result).toMatchObject({ stepSeq: 3, deduplicated: true });
    expect(result.action).not.toBe("rejected_terminal");
    expect(enqueued).toHaveLength(0);
  });

  it("终态会话 + 新 id ⇒ 仍然 rejected_terminal，零写入（旧契约不变）", async () => {
    const { svc, appended } = makeStream("succeeded");
    const result = await svc.sendMessageAndResume(SID, {
      content: "追加",
      actor: "alice",
      clientMessageId: "never-seen",
    });
    expect(result).toMatchObject({ stepSeq: 0, action: "rejected_terminal" });
    expect(result.deduplicated).toBeUndefined();
    expect(appended).toHaveLength(0);
  });
});

/**
 * DTO 层：`clientMessageId` 是**可选**字段，非法格式必须被 class-validator 拦下（HTTP 面
 * `ValidationPipe` 判 400）。这里直接对 DTO 跑 validate——与仓库其它 dto.spec 同口径。
 */
describe("AgentMessageDto.clientMessageId 形状", () => {
  const validateMessage = (body: Record<string, unknown>) =>
    validate(plainToInstance(AgentMessageDto, body));

  it("缺省/合法键通过（含 outbox 形态 id 与 64 字符边界）", async () => {
    expect(await validateMessage({ content: "hi" })).toHaveLength(0);
    expect(
      await validateMessage({ content: "hi", clientMessageId: CLIENT_ID }),
    ).toHaveLength(0);
    expect(
      await validateMessage({ content: "hi", clientMessageId: "a".repeat(64) }),
    ).toHaveLength(0);
    expect(
      await validateMessage({ content: "hi", clientMessageId: "A_z-9" }),
    ).toHaveLength(0);
  });

  it.each([
    ["空串", ""],
    ["65 字符", "a".repeat(65)],
    ["含空格", "a b"],
    ["含斜杠", "a/b"],
    ["含中文", "消息id"],
    ["含冒号", "a:b"],
  ])("%s 被拒（HTTP 面 400）", async (_label, value) => {
    const errors = await validateMessage({
      content: "hi",
      clientMessageId: value,
    });
    expect(errors.map((e) => e.property)).toContain("clientMessageId");
  });

  it("非字符串（数字/对象）被拒", async () => {
    for (const value of [1, { a: 1 }, ["x"]]) {
      const errors = await validateMessage({
        content: "hi",
        clientMessageId: value,
      });
      expect(errors.map((e) => e.property)).toContain("clientMessageId");
    }
  });
});
