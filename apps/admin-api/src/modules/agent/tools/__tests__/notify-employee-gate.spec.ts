/**
 * Phase 1 切片 3b-2 · `notify.send` 的 employee_run 能力门禁（假仓储 + 假 ModuleRef）。
 *
 * 覆盖任务书要求的四条门禁语义：
 *  ① employee_run + evaluator deny → 抛错含 reasonCode，**不调用 notifications.notify**；
 *  ② employee_run + evaluator allow → 继续既有发送路径（notify 被调用）；
 *  ③ 非 employee_run（chat 等）→ **不解析/不调用 evaluator**，行为与门禁前一致；
 *  ④ evaluator 未装配（ModuleRef 缺失）→ employee_run fail-closed（明确装配错误、零发送）。
 *
 * 另钉住：`context.employeeId` 缺失时 fail-closed（不从模型参数兜底）。
 */
import { ToolBinderService } from "../tool-binder.service";
import { AlertChannel } from "../../../notification/notification.service";

type Any = Record<string, any>;

/** AgentApiClient 假体：登记 handler 供直接调用。 */
function fakeApi() {
  const handlers = new Map<
    string,
    (args: Record<string, unknown>, ctx?: unknown) => Promise<unknown>
  >();
  return {
    register: jest.fn(
      (
        name: string,
        handler: (
          args: Record<string, unknown>,
          ctx?: unknown,
        ) => Promise<unknown>,
      ) => {
        handlers.set(name, handler);
      },
    ),
    implementedTools: jest.fn(() => [...handlers.keys()].sort()),
    handlers,
    async call(
      name: string,
      args: Record<string, unknown>,
      ctx?: {
        sessionId?: string;
        approvalKey?: string;
        approvedApprovalKey?: string;
      },
    ) {
      const h = handlers.get(name);
      if (!h) throw new Error(`tool ${name} not bound`);
      return h(args, ctx);
    },
  };
}

/** 渠道配置假体：只启用 EMAIL 且给出非空配置，保证 allow 分支能走到发送。 */
function fakeStore(empty = false) {
  return {
    get: jest.fn((key: string) =>
      empty || key !== AlertChannel.EMAIL
        ? undefined
        : { smtpHost: "smtp.example.com" },
    ),
    isEnabled: jest.fn((key: string) => !empty && key === AlertChannel.EMAIL),
  };
}

function makeEvaluator(decision: "allow" | "deny" | "ask") {
  return {
    evaluateSystemEmployeeRun: jest.fn(async () => ({
      decision,
      reasonCode:
        decision === "allow"
          ? null
          : decision === "deny"
            ? "NOT_IN_EMPLOYEE"
            : "ASK_PENDING_APPROVAL",
      effectiveCapabilities: decision === "allow" ? ["notify.send"] : [],
      details: {},
    })),
  };
}

function harness(opts: {
  kind?: string;
  employeeId?: string | null;
  projectId?: string | null;
  evaluator?: ReturnType<typeof makeEvaluator>;
  omitModuleRef?: boolean;
  omitSessionRepo?: boolean;
  moduleRefThrows?: boolean;
  notifications?: { notify: jest.Mock };
  emptyChannels?: boolean;
}) {
  const api = fakeApi();
  const notifications = opts.notifications ?? {
    notify: jest.fn(async () => ({})),
  };
  const channelStore = fakeStore(opts.emptyChannels);
  const evaluator = opts.evaluator ?? makeEvaluator("allow");
  const moduleRef = opts.omitModuleRef
    ? undefined
    : {
        get: jest.fn(() => {
          if (opts.moduleRefThrows) throw new Error("provider not found");
          return evaluator;
        }),
      };
  const sessionRepo = {
    findOne: jest.fn(async () => ({
      id: "sess-1",
      kind: opts.kind ?? "employee_run",
      contextJson: {
        employeeId: opts.employeeId === undefined ? "emp-1" : opts.employeeId,
        projectId: opts.projectId ?? null,
      },
    })),
  };
  // 其余依赖该工具路径不触碰，按位置传空假体（构造器 15 个位置参数）。
  const svc = new ToolBinderService(
    api as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    moduleRef as never,
    notifications as never,
    channelStore as never,
    (opts.omitSessionRepo ? undefined : sessionRepo) as never,
  );
  svc.onModuleInit();
  return {
    api,
    notifications,
    channelStore,
    sessionRepo,
    evaluator,
    moduleRef,
  };
}

const NOTIFY_ARGS = { title: "巡检日报", content: "今日无异常" };

describe("notify.send · employee_run 能力门禁", () => {
  it("evaluator deny → 抛错含 reasonCode，零发送（notifications.notify 未调用）", async () => {
    const evaluator = makeEvaluator("deny");
    const { api, notifications } = harness({ evaluator });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("notify.send: 员工能力求值拒绝（NOT_IN_EMPLOYEE）");

    expect(notifications.notify).not.toHaveBeenCalled();
    expect(evaluator.evaluateSystemEmployeeRun).toHaveBeenCalledTimes(1);
    expect(evaluator.evaluateSystemEmployeeRun).toHaveBeenCalledWith({
      employeeId: "emp-1",
      projectId: null,
      capabilityKey: "notify.send",
      args: NOTIFY_ARGS,
      // R287-A：executor 侧写唯一审计行，binder 侧不重复落审计。
      audit: false,
    });
  });

  it("evaluator ask + 无已批准上下文 → 仍拒绝（fail-closed，零发送）", async () => {
    const evaluator = makeEvaluator("ask");
    const { api, notifications } = harness({ evaluator });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("ASK_PENDING_APPROVAL");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("evaluator ask + 已批准键与本次键相等 → 跳过能力门，落到渠道门（无可用渠道报错，证明未被能力门拦下）", async () => {
    const evaluator = makeEvaluator("ask");
    const { api, notifications } = harness({ evaluator, emptyChannels: true });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, {
        sessionId: "sess-1",
        approvalKey: "apr-sess-1-notify.send",
        approvedApprovalKey: "apr-sess-1-notify.send",
      }),
    ).rejects.toThrow("当前范围内无可用通知渠道");
    // 能力门已放行：evaluator 被调用过，且没有抛 ASK_PENDING_APPROVAL。
    expect(evaluator.evaluateSystemEmployeeRun).toHaveBeenCalledTimes(1);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("evaluator ask + 已批准键与本次键不相等 → 仍拒绝（fail-closed）", async () => {
    const evaluator = makeEvaluator("ask");
    const { api, notifications } = harness({ evaluator });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, {
        sessionId: "sess-1",
        approvalKey: "apr-sess-1-notify.send",
        approvedApprovalKey: "apr-sess-other-notify.send",
      }),
    ).rejects.toThrow("ASK_PENDING_APPROVAL");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("evaluator deny + 已批准键相等 → 仍拒绝（deny 优先，不被批准键覆盖）", async () => {
    const evaluator = makeEvaluator("deny");
    const { api, notifications } = harness({ evaluator });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, {
        sessionId: "sess-1",
        approvalKey: "apr-sess-1-notify.send",
        approvedApprovalKey: "apr-sess-1-notify.send",
      }),
    ).rejects.toThrow("NOT_IN_EMPLOYEE");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("evaluator allow → 继续既有发送路径（notify 调用一次）", async () => {
    const evaluator = makeEvaluator("allow");
    const { api, notifications } = harness({ evaluator });

    const res = (await api.call("notify.send", NOTIFY_ARGS, {
      sessionId: "sess-1",
    })) as Any;

    expect(res).toMatchObject({
      ok: true,
      channels: [AlertChannel.EMAIL],
    });
    expect(evaluator.evaluateSystemEmployeeRun).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it("非 employee_run（chat）→ 不解析/不调用 evaluator，行为不变", async () => {
    const { api, notifications, moduleRef, evaluator } = harness({
      kind: "chat",
    });

    await api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" });

    expect(moduleRef!.get).not.toHaveBeenCalled();
    expect(evaluator.evaluateSystemEmployeeRun).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it("evaluator 未装配 → employee_run fail-closed（明确装配错误，零发送）", async () => {
    const { api, notifications } = harness({ omitModuleRef: true });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("EmployeeEvaluationService 未装配");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("ModuleRef 解析抛错 → 同样按装配错误 fail-closed", async () => {
    const { api, notifications } = harness({ moduleRefThrows: true });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("EmployeeEvaluationService 未装配");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("会话仓储未装配且有 sessionId → fail-closed（无法判定会话类型），零发送", async () => {
    const { api, notifications } = harness({ omitSessionRepo: true });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("会话仓储未装配");
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("会话快照缺 employeeId → fail-closed，不调用 evaluator、零发送", async () => {
    const evaluator = makeEvaluator("allow");
    const { api, notifications } = harness({ evaluator, employeeId: null });

    await expect(
      api.call("notify.send", NOTIFY_ARGS, { sessionId: "sess-1" }),
    ).rejects.toThrow("缺少 employeeId 快照");
    expect(evaluator.evaluateSystemEmployeeRun).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});
