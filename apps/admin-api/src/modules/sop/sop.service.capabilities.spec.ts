import { SopService } from "./sop.service";

/**
 * FindOperator 语义（in / isNull）：条件 UPDATE 的 where 可能带前置断言
 * （pulledAt IS NULL / status IN (...)），fake 必须按真实语义求值。
 */
function matchesOperator(actual: unknown, expected: unknown): boolean {
  if (
    expected &&
    typeof expected === "object" &&
    "type" in (expected as Record<string, unknown>)
  ) {
    const op = expected as {
      type: string;
      value?: unknown;
      child?: unknown;
    };
    if (op.type === "in") return (op.value as unknown[]).includes(actual);
    if (op.type === "isNull") return actual === null || actual === undefined;
    // R34-A1：ACK 游标用 Or(IsNull(), LessThan(stamp)) 表达「本次推进的合法
    // 起始状态」——fake 必须按真实语义求值，否则该守卫在测试里是隐形的。
    if (op.type === "or")
      return (op.value as unknown[]).some((v) => matchesOperator(actual, v));
    if (op.type === "and")
      return (op.value as unknown[]).every((v) => matchesOperator(actual, v));
    if (op.type === "lessThan") {
      if (actual === null || actual === undefined) return false;
      return (
        new Date(actual as string).getTime() <
        new Date(op.value as string).getTime()
      );
    }
    throw new Error(`fake 不支持的操作符: ${op.type}`);
  }
  return actual === expected;
}

function harness(required: string[] = []) {
  const sop = {
    id: "sop-1",
    slug: "demo",
    title: "Demo",
    currentVersion: "1.0.0",
    status: "published",
  };
  const version = {
    version: "1.0.0",
    contentHash: "hash",
    frontMatterJson: { acceptance: [], capabilities: required },
    bodyMarkdown: "Do the work",
  };
  const rows: any[] = [];
  const clarificationRows: any[] = [];
  const sops = {
    update: jest.fn(async () => ({ affected: 1 })),
    findOne: jest.fn().mockResolvedValue(sop),
  };
  const versions = { findOne: jest.fn().mockResolvedValue(version) };
  const assignments = {
    create: jest.fn((value: unknown) => value),
    save: jest.fn(async (value: unknown) => value),
    find: jest.fn(async () => rows),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((candidate) =>
          Object.entries(where).every(([k, v]) => candidate[k] === v),
        ) ?? null,
    ),
    update: jest.fn(
      async (where: { id: string }, patch: Record<string, unknown>) => {
        const row = rows.find((candidate) => candidate.id === where.id);
        if (!row) return { affected: 0 };
        // R33-A2：条件 UPDATE 的前置断言必须真实求值（FindOperator 语义）——
        // 只比 id 的 fake 会让「无条件覆写」与「带前置条件」看起来一样，
        // 状态守卫就永远测不出来。
        for (const [key, expected] of Object.entries(where)) {
          if (key === "id") continue;
          if (!matchesOperator(row[key], expected)) return { affected: 0 };
        }
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
  };
  const clarifications = {
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      clarificationRows.filter((candidate) =>
        Object.entries(where).every(([k, v]) => candidate[k] === v),
      ),
    ),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        clarificationRows.find((candidate) =>
          Object.entries(where).every(([k, v]) => candidate[k] === v),
        ) ?? null,
    ),
    // B-11：pendingReplyItems 走 createQueryBuilder 下推游标条件——fake 按
    // 服务层发送的 SQL 片段语义过滤（assignmentId 精确、resolution 非空、
    // updatedAt 晚于游标），保证既有投递语义断言仍然成立。
    createQueryBuilder: jest.fn(() => {
      let assignmentId = "";
      let requireResolution = false;
      let cursor: Date | null = null;
      const chain = {
        where: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (/c\.assignmentId = :assignmentId/.test(sql) && params) {
            assignmentId = String(params.assignmentId);
          }
          return chain;
        }),
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (/resolution IS NOT NULL/.test(sql)) requireResolution = true;
          if (/updatedAt > :cursor/.test(sql) && params) {
            cursor = new Date(params.cursor as unknown as string);
          }
          return chain;
        }),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () =>
          clarificationRows
            .filter((r) => r.assignmentId === assignmentId)
            .filter((r) => !requireResolution || r.resolution !== null)
            .filter(
              (r) =>
                !cursor || new Date(r.updatedAt).getTime() > cursor!.getTime(),
            )
            .sort((x, y) => x.round - y.round),
        ),
      };
      return chain;
    }),
  };
  const executors = {
    getAgentCapabilities: jest.fn().mockResolvedValue(["agent:sop"]),
  };
  const service = Object.assign(Object.create(SopService.prototype), {
    sops,
    versions,
    assignments,
    clarifications,
    executors,
  }) as SopService;
  return {
    service,
    rows,
    clarificationRows,
    assignments,
    executors,
    clarifications,
  };
}

describe("SOP Agent capability lease at assignment and poll", () => {
  it("requires agent:sop and every published SOP capability at assignment", async () => {
    const h = harness(["gui"]);
    h.executors.getAgentCapabilities.mockResolvedValueOnce([]);
    await expect(
      h.service.assign({
        sopId: "sop-1",
        executorId: "e1",
        assignedBy: "test",
      }),
    ).rejects.toThrow("有效 Agent 能力");
    h.executors.getAgentCapabilities.mockResolvedValueOnce([
      "agent:sop",
      "browser",
    ]);
    await expect(
      h.service.assign({
        sopId: "sop-1",
        executorId: "e1",
        assignedBy: "test",
      }),
    ).rejects.toThrow("有效 Agent 能力");
    expect(h.assignments.save).not.toHaveBeenCalled();

    h.executors.getAgentCapabilities.mockResolvedValueOnce([
      "agent:sop",
      "gui",
    ]);
    await h.service.assign({
      sopId: "sop-1",
      executorId: "e1",
      assignedBy: "test",
    });
    expect(h.assignments.save).toHaveBeenCalledTimes(1);
  });

  // 收尾提速：每轮投递上限 1→3。两张待领单同一轮全部下发。
  it("delivers up to three assignments per poll (2 pending → both in one round)", async () => {
    const h = harness();
    h.rows.push(
      {
        id: "a1",
        sopId: "sop-1",
        sopVersion: "1.0.0",
        status: "assigned",
        pulledAt: null,
        maxRounds: 5,
        clarificationRound: 0,
      },
      {
        id: "a2",
        sopId: "sop-1",
        sopVersion: "1.0.0",
        status: "assigned",
        pulledAt: null,
        maxRounds: 5,
        clarificationRound: 0,
      },
    );

    const first = (await h.service.pollPending({ executorId: "e1" })) as Array<{
      kind: string;
      assignmentId: string;
    }>;
    expect(first.map((item) => item.assignmentId)).toEqual(["a1", "a2"]);
    expect(h.rows[0].pulledAt).toBeInstanceOf(Date);
    expect(h.rows[1].pulledAt).toBeInstanceOf(Date);
    // B-11：澄清回复查询改走 createQueryBuilder（游标条件下推）
    expect(h.clarifications.createQueryBuilder).toHaveBeenCalled();

    // 全部领取后，后续 poll 无指派可投
    const second = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{ kind: string; assignmentId: string }>;
    expect(second).toEqual([]);
  });

  it("caps delivery at three per poll and leaves the rest unclaimed", async () => {
    const h = harness();
    for (const id of ["a1", "a2", "a3", "a4"]) {
      h.rows.push({
        id,
        sopId: "sop-1",
        sopVersion: "1.0.0",
        status: "assigned",
        pulledAt: null,
        maxRounds: 5,
        clarificationRound: 0,
      });
    }

    const first = (await h.service.pollPending({ executorId: "e1" })) as Array<{
      assignmentId: string;
    }>;
    expect(first.map((item) => item.assignmentId)).toEqual(["a1", "a2", "a3"]);
    expect(h.rows[3].pulledAt).toBeNull(); // a4 留在队列

    const second = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{
      assignmentId: string;
    }>;
    expect(second.map((item) => item.assignmentId)).toEqual(["a4"]);
    expect(h.rows[3].pulledAt).toBeInstanceOf(Date);
  });

  it("requeues undelivered resend assignments beyond the per-poll cap for later polls", async () => {
    const h = harness();
    for (const id of ["a1", "a2", "a3", "a4"]) {
      h.rows.push({
        id,
        sopId: "sop-1",
        sopVersion: "1.0.0",
        status: "in_progress",
        pulledAt: new Date(),
        maxRounds: 5,
        clarificationRound: 0,
      });
    }

    // resendAll：超出本轮上限(3)的 a4 不投递且重新排队（pulledAt=null）
    const first = (await h.service.pollPending({
      executorId: "e1",
      resendAssignments: true,
    })) as Array<{ assignmentId: string }>;
    expect(first.map((item) => item.assignmentId)).toEqual(["a1", "a2", "a3"]);
    expect(h.rows[3].pulledAt).toBeNull();

    const second = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{ assignmentId: string }>;
    expect(second.map((item) => item.assignmentId)).toEqual(["a4"]);
  });

  it("claims one unpulled assignment once across concurrent polls", async () => {
    const h = harness();
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "assigned",
      pulledAt: null,
    });
    const results = await Promise.all([
      h.service.pollPending({ executorId: "e1" }),
      h.service.pollPending({ executorId: "e1" }),
    ]);
    expect(
      results.flat().filter((item: any) => item.kind === "assignment"),
    ).toHaveLength(1);
  });

  it("does not claim GUI work when the current Agent lease lacks gui", async () => {
    const h = harness(["gui"]);
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "assigned",
      pulledAt: null,
    });
    const items = await h.service.pollPending({ executorId: "e1" });
    expect(items).toEqual([]);
    expect(h.assignments.update).not.toHaveBeenCalled();
  });

  it("delivers replied clarifications at least once and advances the cursor only on ack", async () => {
    // P7d 双端 ACK：resolution 落定的回复随 poll 投递（投递不推游标 = 至少
    // 一次），执行器消费落盘后经 ackClarificationReply 确认才推进游标。
    const h = harness();
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "in_progress",
      pulledAt: new Date(),
      targetExecutorId: "e1",
      lastReplyDeliveredAt: null,
    });
    const repliedAt = new Date("2026-01-02T00:00:00.000Z");
    h.clarificationRows.push({
      id: "clr-1",
      assignmentId: "a1",
      round: 1,
      resolution: "answered",
      answer: "在页面右上角",
      updatedAt: repliedAt,
    });

    const first = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{ kind: string; clarificationId: string; answer: string }>;
    expect(first).toHaveLength(1);
    expect(first[0].kind).toBe("clarification_reply");
    expect(first[0].clarificationId).toBe("clr-1");
    expect(first[0].answer).toBe("在页面右上角");

    // ACK 前：游标不动，回复随每次 poll 重发（至少一次投递）
    expect(await h.service.pollPending({ executorId: "e1" })).toHaveLength(1);
    expect(h.rows[0].lastReplyDeliveredAt).toBeNull();

    await h.service.ackClarificationReply({
      assignmentId: "a1",
      executorId: "e1",
      clarificationId: "clr-1",
    });
    expect(h.rows[0].lastReplyDeliveredAt).toEqual(repliedAt);
    // ACK 后：不再投递
    expect(await h.service.pollPending({ executorId: "e1" })).toEqual([]);
  });

  it("ack rejects cross-executor confirmation and unresolved clarifications", async () => {
    const h = harness();
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "blocked",
      pulledAt: new Date(),
      targetExecutorId: "e1",
      lastReplyDeliveredAt: null,
    });
    h.clarificationRows.push({
      id: "clr-1",
      assignmentId: "a1",
      round: 1,
      resolution: null,
      updatedAt: new Date(),
    });
    // 未回复的澄清不可确认
    await expect(
      h.service.ackClarificationReply({
        assignmentId: "a1",
        executorId: "e1",
        clarificationId: "clr-1",
      }),
    ).rejects.toThrow("尚未回复");
    // 别人的机器不能推游标
    h.clarificationRows[0].resolution = "answered";
    await expect(
      h.service.ackClarificationReply({
        assignmentId: "a1",
        executorId: "e2",
        clarificationId: "clr-1",
      }),
    ).rejects.toThrow("不属于该执行器");
    expect(h.rows[0].lastReplyDeliveredAt).toBeNull();
  });
});

// B-6：stalled 不是终局——心跳即存活证据，投递集合纳入 stalled 后
// 执行器复活路径完整（progress → in_progress → 失联扫描重新覆盖）。
describe("SOP stalled recovery (B-6)", () => {
  it("recordProgress 把 stalled 复活为 in_progress 并刷新心跳", async () => {
    const h = harness();
    const stalledAt = new Date("2026-01-01T00:00:00.000Z");
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "stalled",
      pulledAt: new Date(),
      targetExecutorId: "e1",
      lastProgressAt: stalledAt,
      maxRounds: 5,
      clarificationRound: 0,
    });

    await h.service.recordProgress({
      assignmentId: "a1",
      executorId: "e1",
      progressJson: { step: "retry" },
    });

    expect(h.rows[0].status).toBe("in_progress");
    expect(h.rows[0].lastProgressAt).not.toBe(stalledAt);
    expect(h.rows[0].progressJson).toEqual({ step: "retry" });
  });

  it("stalled 指派的澄清回复经 poll 投递（此前被 activeStatuses 排除）", async () => {
    const h = harness();
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "stalled",
      pulledAt: new Date(),
      targetExecutorId: "e1",
      lastReplyDeliveredAt: null,
    });
    h.clarificationRows.push({
      id: "clr-1",
      assignmentId: "a1",
      round: 1,
      resolution: "answered",
      answer: "已恢复，继续",
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    });

    const items = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{ kind: string; clarificationId: string }>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "clarification_reply",
      clarificationId: "clr-1",
    });
  });
});

// B-11（最小步）：澄清投递游标条件下推 SQL，内存过滤保留兜底。
describe("SOP clarification reply cursor pushdown (B-11)", () => {
  it("游标存在时查询带上 updatedAt > cursor 条件；兜底过滤丢弃未过游标的行", async () => {
    const h = harness();
    h.rows.push({
      id: "a1",
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "in_progress",
      pulledAt: new Date(),
      targetExecutorId: "e1",
      lastReplyDeliveredAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    // 这行 resolution 已落定但 updatedAt 早于游标——fake getMany 按游标
    // 条件（SQL 语义）会滤掉它；再手工注入一条「漏网」行验证内存兜底。
    h.clarificationRows.push({
      id: "clr-old",
      assignmentId: "a1",
      round: 1,
      resolution: "answered",
      answer: "旧答复",
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    h.clarificationRows.push({
      id: "clr-new",
      assignmentId: "a1",
      round: 2,
      resolution: "sop_amended",
      answer: "新答复",
      // R34-A1：真实的 sop_amended 答复一定带版本锚（投递载荷是修订版本身；
      // 半成品行不投递，见 pendingReplyItems 的投递闸）。本用例钉的是游标，
      // 补上这个字段才符合它声称在测的「一条可投递的新答复」。
      newSopVersion: "1.0.1",
      updatedAt: new Date("2026-01-03T00:00:00.000Z"),
    });

    const items = (await h.service.pollPending({
      executorId: "e1",
    })) as Array<{ clarificationId: string }>;
    // SQL 层（fake 按 SQL 语义）只回 clr-new；兜底过滤双保险
    expect(items.map((i) => i.clarificationId)).toEqual(["clr-new"]);

    // 下推断言：qb 收到游标条件
    const qbResults = (h.clarifications.createQueryBuilder as jest.Mock).mock
      .results;
    const qbInstance = qbResults[qbResults.length - 1].value;
    expect(qbInstance.andWhere).toHaveBeenCalledWith(
      "c.updatedAt > :cursor",
      expect.objectContaining({ cursor: expect.anything() }),
    );
  });
});
