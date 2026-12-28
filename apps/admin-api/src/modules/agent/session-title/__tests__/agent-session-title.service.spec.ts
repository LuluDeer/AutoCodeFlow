import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import {
  AgentSessionTitleService,
  buildFallbackTitle,
  type TitleModelCaller,
  type TitleModelCallerRequest,
} from "../agent-session-title.service";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const LONG_TEXT =
  "请帮我检查一下今天凌晨所有执行器的离线告警并且整理原因与处理步骤以及影响范围";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    title: null,
    titleSource: null,
    titleGeneratedAt: null,
    titleMessageSeqs: [],
    ...overrides,
  } as unknown as AgentSession;
}

function makeStep(
  seq: number,
  role: string,
  content: string | null,
): AgentStep {
  return {
    id: `step-${seq}`,
    sessionId: SESSION_ID,
    seq,
    role,
    content,
  } as unknown as AgentStep;
}

interface RecordedUpdate {
  patch: Record<string, unknown>;
  where: string[];
  params: Record<string, unknown>;
}

/** 内存版会话仓储：只实现服务走到的 findOne + createQueryBuilder().update().set().where().execute() 链。 */
function makeRepo(session: AgentSession) {
  const state = { updates: [] as RecordedUpdate[] };
  const repo = {
    state,
    findOne: jest.fn(async () => session),
    createQueryBuilder: jest.fn(() => {
      let patch: Record<string, unknown> = {};
      const where: string[] = [];
      const params: Record<string, unknown> = {};
      const qb = {
        update: () => qb,
        set: (next: Record<string, unknown>) => {
          patch = next;
          return qb;
        },
        where: (clause: string, p?: Record<string, unknown>) => {
          where.push(clause);
          if (p) Object.assign(params, p);
          return qb;
        },
        andWhere: (clause: string, p?: Record<string, unknown>) => {
          where.push(clause);
          if (p) Object.assign(params, p);
          return qb;
        },
        execute: async () => {
          state.updates.push({
            patch,
            where: [...where],
            params: { ...params },
          });
          const guardsUserPin = where.some(
            (clause) =>
              clause.includes("titleSource") && clause.includes("<> 'user'"),
          );
          if (guardsUserPin && session.titleSource === "user") {
            return { affected: 0 };
          }
          Object.assign(session, patch);
          return { affected: 1 };
        },
      };
      return qb;
    }),
  };
  return repo;
}

function makeHarness(
  session: AgentSession,
  steps: AgentStep[] = [makeStep(1, "user", "请帮我排查服务器频繁重启的原因")],
) {
  const repo = makeRepo(session);
  const sessionService = {
    requireById: jest.fn(async (id: string) => {
      if (id !== session.id) throw new Error("session not found");
      return session;
    }),
    findById: jest.fn(async (id: string) =>
      id === session.id ? session : null,
    ),
    listSteps: jest.fn(async () => steps),
  };
  const service = new AgentSessionTitleService(
    repo as never,
    sessionService as never,
  );
  return { service, repo, sessionService };
}

function callerOf(
  fn: (
    request: TitleModelCallerRequest,
  ) => Promise<string | null> | string | null,
): TitleModelCaller & { generateTitle: jest.Mock } {
  const generateTitle = jest.fn(fn);
  return { generateTitle } as unknown as TitleModelCaller & {
    generateTitle: jest.Mock;
  };
}

describe("AgentSessionTitleService.generateTitle", () => {
  it("调用器成功：titleSource=auto，写 titleGeneratedAt 与首轮 seq 列表", async () => {
    const session = makeSession();
    const { service, repo } = makeHarness(session);
    const caller = callerOf(async (request) => {
      expect(request).toEqual({
        sessionId: SESSION_ID,
        userText: "请帮我排查服务器频繁重启的原因",
        messageSeqs: [1],
      });
      return " 服务器频繁重启排查 ";
    });

    const view = await service.generateTitle(SESSION_ID, { caller });

    expect(view.title).toBe("服务器频繁重启排查");
    expect(view.titleSource).toBe("auto");
    expect(view.titleGeneratedAt).toBeInstanceOf(Date);
    expect(session.title).toBe("服务器频繁重启排查");
    expect(session.titleSource).toBe("auto");
    expect(session.titleMessageSeqs).toEqual([1]);
    expect(session.titleGeneratedAt).toBe(view.titleGeneratedAt);
    expect(repo.state.updates).toHaveLength(1);
    expect(repo.state.updates[0].where.join(" ")).toContain("titleSource");
    expect(repo.state.updates[0].where.join(" ")).toContain("IS NULL");
    expect(repo.state.updates[0].where.join(" ")).toContain("<> 'user'");
  });

  it("调用器抛错：降级 fallback，标题 = 首条 user 文本前 30 字", async () => {
    const session = makeSession();
    const { service } = makeHarness(session, [makeStep(1, "user", LONG_TEXT)]);
    const caller = callerOf(async () => {
      throw new Error("模型超时");
    });

    const view = await service.generateTitle(SESSION_ID, { caller });

    expect(view.titleSource).toBe("fallback");
    expect(view.title).toBe(Array.from(LONG_TEXT).slice(0, 30).join(""));
    expect(Array.from(view.title ?? "")).toHaveLength(30);
    expect(view.title).toBe(buildFallbackTitle(LONG_TEXT));
    expect(session.titleSource).toBe("fallback");
  });

  it("调用器返回 null 或空白：同样走 fallback", async () => {
    for (const value of [null, "   "]) {
      const session = makeSession();
      const { service } = makeHarness(session);
      const caller = callerOf(async () => value);
      const view = await service.generateTitle(SESSION_ID, { caller });
      expect(view.titleSource).toBe("fallback");
      expect(view.title).toBe("请帮我排查服务器频繁重启的原因".slice(0, 30));
    }
  });

  it("没有调用器 / 没有 user 文本：不编造，无 user 文本时不写", async () => {
    const noCallerSession = makeSession();
    const a = makeHarness(noCallerSession);
    const viewA = await a.service.generateTitle(SESSION_ID);
    expect(viewA.titleSource).toBe("fallback");

    const noTextSession = makeSession();
    const b = makeHarness(noTextSession, [makeStep(1, "assistant", "你好")]);
    const before = b.repo.state.updates.length;
    const viewB = await b.service.generateTitle(SESSION_ID);
    expect(viewB.title).toBeNull();
    expect(b.repo.state.updates.length).toBe(before);
  });
});

describe("AgentSessionTitleService 用户 pin 与重复生成", () => {
  it("用户 pin 后 generate / regenerate 不再覆盖，也不调用调用器", async () => {
    const session = makeSession({
      title: "用户自己的标题",
      titleSource: "user",
    });
    const { service, repo } = makeHarness(session);
    const caller = callerOf(async () => "生成的标题");

    await expect(
      service.generateTitle(SESSION_ID, { caller }),
    ).resolves.toEqual({
      title: "用户自己的标题",
      titleSource: "user",
      titleGeneratedAt: null,
    });
    await expect(
      service.regenerate(SESSION_ID, undefined, { caller }),
    ).resolves.toEqual({
      title: "用户自己的标题",
      titleSource: "user",
      titleGeneratedAt: null,
    });

    expect(caller.generateTitle).not.toHaveBeenCalled();
    expect(repo.state.updates).toHaveLength(0);
    expect(session.title).toBe("用户自己的标题");
  });

  it("已有 auto/fallback 非空标题：generateTitle 不重复生成（只写一次）", async () => {
    const session = makeSession();
    const { service, repo } = makeHarness(session);
    const caller = callerOf(async () => "第一次标题");

    await service.generateTitle(SESSION_ID, { caller });
    await service.generateTitle(SESSION_ID, { caller });
    await service.generateTitle(SESSION_ID, { caller });

    expect(caller.generateTitle).toHaveBeenCalledTimes(1);
    expect(repo.state.updates).toHaveLength(1);
    expect(session.title).toBe("第一次标题");
  });

  it("regenerate 可以覆盖 auto，但绝不覆盖 user pin", async () => {
    const session = makeSession({
      title: "旧标题",
      titleSource: "auto",
      titleGeneratedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const { service, repo } = makeHarness(session);
    const caller = callerOf(async () => "新标题");

    const view = await service.regenerate(SESSION_ID, undefined, { caller });

    expect(caller.generateTitle).toHaveBeenCalledTimes(1);
    expect(view.title).toBe("新标题");
    expect(view.titleSource).toBe("auto");
    expect(repo.state.updates).toHaveLength(1);
  });

  it("setUserTitle 写 titleSource=user 且清空 titleGeneratedAt", async () => {
    const session = makeSession({
      title: "旧标题",
      titleSource: "auto",
      titleGeneratedAt: new Date(),
      titleMessageSeqs: [1],
    });
    const { service, repo } = makeHarness(session);

    const view = await service.setUserTitle(
      SESSION_ID,
      "  我改的标题  ",
      undefined,
    );

    expect(view).toEqual({
      title: "我改的标题",
      titleSource: "user",
      titleGeneratedAt: null,
    });
    expect(session.title).toBe("我改的标题");
    expect(session.titleSource).toBe("user");
    expect(session.titleGeneratedAt).toBeNull();
    expect(session.titleMessageSeqs).toEqual([]);
    expect(repo.state.updates).toHaveLength(1);

    const caller = callerOf(async () => "不该出现");
    const after = await service.generateTitle(SESSION_ID, { caller });
    expect(after.title).toBe("我改的标题");
    expect(caller.generateTitle).not.toHaveBeenCalled();
  });

  it("条件写命中 0 行时返回当前用户 pin，不覆盖", async () => {
    const session = makeSession();
    const { service } = makeHarness(session);
    const caller = callerOf(async () => {
      // 模拟读后写窗口里用户 PATCH 已把 titleSource 置 user。
      session.title = "用户抢到了标题";
      session.titleSource = "user";
      return "模型标题";
    });

    const view = await service.generateTitle(SESSION_ID, { caller });

    expect(view.title).toBe("用户抢到了标题");
    expect(view.titleSource).toBe("user");
    expect(session.title).toBe("用户抢到了标题");
  });
});

describe("AgentSessionTitleService.setUserTitle 空标题校验", () => {
  it.each(["", "   ", "\t\n"])(
    "空标题 %p 抛 SESSION_TITLE_EMPTY，不写库",
    async (title) => {
      const session = makeSession();
      const { service, repo } = makeHarness(session);
      await expect(
        service.setUserTitle(SESSION_ID, title, undefined),
      ).rejects.toMatchObject({ errorCode: "SESSION_TITLE_EMPTY" });
      expect(repo.state.updates).toHaveLength(0);
    },
  );

  it("超过 255 字抛 SESSION_TITLE_TOO_LONG", async () => {
    const session = makeSession();
    const { service } = makeHarness(session);
    await expect(
      service.setUserTitle(SESSION_ID, "字".repeat(256), undefined),
    ).rejects.toMatchObject({ errorCode: "SESSION_TITLE_TOO_LONG" });
  });
});
