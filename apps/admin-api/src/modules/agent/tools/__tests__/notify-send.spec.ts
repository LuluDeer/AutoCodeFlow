/**
 * P1.2 · `notify.send` 受控外发工具单测（假仓储 + 假通知服务）。
 *
 * 覆盖任务书要求的五条：
 *  ① 白名单：employee_run 解析结果包含 notify.send，且不含任何
 *     delete/update/create/deploy/trigger 类工具（回归保护）；
 *  ② 正常路径：真调 NotificationService.notify，channels 只来自已配置集合
 *     （断言传参，不是断言「没抛错」）；
 *  ③ 无渠道：明确失败、不调用发送；
 *  ④ 外部地址拒绝：webhookUrl/url/channels/recipients/http(s) 控制参数 →
 *     拒绝且未调用发送；正文里的文本 URL 放行，且不据此发请求；
 *  ⑤ projectId 为空 vs 有值两条范围分支。
 */
import { ToolBinderService } from "../tool-binder.service";
import { toolsForSessionKind, SESSION_TOOL_ALLOWLIST } from "../tool-registry";
import {
  AlertLevel,
  AlertChannel,
} from "../../../notification/notification.service";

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
      ctx?: { sessionId?: string },
    ) {
      const h = handlers.get(name);
      if (!h) throw new Error(`tool ${name} not bound`);
      return h(args, ctx);
    },
  };
}

/** ChannelConfigStore 假体：entries 按渠道键保存 config + enabled。 */
function fakeStore(
  entries: Record<string, { config: Record<string, string>; enabled: boolean }>,
) {
  return {
    get: jest.fn((key: string) => entries[key]?.config),
    isEnabled: jest.fn((key: string) => entries[key]?.enabled ?? false),
  };
}

function harness(opts: {
  store?: ReturnType<typeof fakeStore>;
  projectId?: string | null;
  notifications?: { notify: jest.Mock };
}) {
  const api = fakeApi();
  const notifications = opts.notifications ?? {
    notify: jest.fn(async () => ({})),
  };
  const channelStore = opts.store ?? fakeStore({});
  const sessionRepo = {
    findOne: jest.fn(async () => ({
      contextJson:
        opts.projectId === undefined ? null : { projectId: opts.projectId },
    })),
  };
  // 其余依赖该工具路径不触碰，按位置传空假体即可。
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
    undefined,
    notifications as never,
    channelStore as never,
    sessionRepo as never,
  );
  svc.onModuleInit();
  return { api, notifications, channelStore, sessionRepo };
}

const FORBIDDEN_NAMES = [
  "trigger_task",
  "retry_execution",
  "kill_execution",
  "pause_task",
  "resume_task",
  "update_task",
  "delete_application",
  "delete_mutex_group",
  "create_application",
  "create_mutex_group",
  "create_task_from_template",
  "deploy_application",
  "deploy_app",
  "approve_deployment",
];

describe("notify.send · 白名单（registry 面）", () => {
  it("employee_run 解析结果包含 notify.send + P3-B 主管裁决，且不含其它写/删除/部署/触发类工具", () => {
    const allow = toolsForSessionKind("employee_run") as readonly string[];
    expect(allow).toContain("notify.send");
    expect(allow).toContain("resolve_subordinate_decision");
    for (const name of FORBIDDEN_NAMES) {
      expect(allow).not.toContain(name);
    }
    // 基线回归：白名单仍是既有只读集 + 两个受控 write 例外
    // （notify.send / P3-B resolve_subordinate_decision），不多放其它写工具。
    const readOnlyBase = SESSION_TOOL_ALLOWLIST.plan as readonly string[];
    for (const name of readOnlyBase) {
      expect(allow).toContain(name);
    }
  });
});

describe("notify.send · 正常路径", () => {
  it("只向已配置且启用的渠道发送，channels 断言传参（不含未配置渠道）", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: {
        config: { smtpHost: "smtp.example.com" },
        enabled: true,
      },
      [AlertChannel.WEBHOOK]: {
        config: { webhookUrl: "https://hooks.internal.example.com/x" },
        enabled: true,
      },
      // 已禁用：不得进 eligible 集合
      [AlertChannel.SLACK]: {
        config: { webhookUrl: "https://x" },
        enabled: false,
      },
      // 已启用但配置为空：未配置，不得进 eligible 集合
      [AlertChannel.FEISHU]: { config: {}, enabled: true },
    });
    const { api, notifications } = harness({ store, projectId: null });

    const res = (await api.call("notify.send", {
      title: "巡检日报",
      content: "今日巡检无异常",
      level: "warning",
    })) as Any;

    expect(res).toMatchObject({
      ok: true,
      channels: [AlertChannel.EMAIL, AlertChannel.WEBHOOK],
      level: AlertLevel.WARNING,
    });
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    const [taskName, message, level, taskId, channels] =
      notifications.notify.mock.calls[0];
    expect(taskName).toBe("巡检日报");
    expect(message).toBe("今日巡检无异常");
    expect(level).toBe(AlertLevel.WARNING);
    expect(taskId).toBeUndefined();
    expect(channels).toEqual([AlertChannel.EMAIL, AlertChannel.WEBHOOK]);
    // 第 6 个位置参数（webhookUrl）不得出现——地址只来自渠道保存配置。
    expect(notifications.notify.mock.calls[0].length).toBe(5);
  });

  it("level 缺省回落 info；title 超长截断到 80 字符", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const { api, notifications } = harness({ store, projectId: null });
    const longTitle = "标".repeat(100);

    await api.call("notify.send", { title: longTitle, content: "正文" });

    const [taskName, , level] = notifications.notify.mock.calls[0];
    expect((taskName as string).length).toBeLessThanOrEqual(80);
    expect(level).toBe(AlertLevel.INFO);
  });
});

describe("notify.send · 无可用渠道", () => {
  it("没有任何已配置渠道 → 明确失败，不调用发送", async () => {
    const store = fakeStore({});
    const { api, notifications } = harness({ store, projectId: null });

    await expect(
      api.call("notify.send", { title: "t", content: "c" }),
    ).rejects.toThrow(/无可用通知渠道/);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("渠道全部禁用 → 明确失败，不调用发送", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: false },
    });
    const { api, notifications } = harness({ store, projectId: null });

    await expect(
      api.call("notify.send", { title: "t", content: "c" }),
    ).rejects.toThrow(/无可用通知渠道/);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});

describe("notify.send · 外部地址 / 控制参数硬拒绝", () => {
  const rejectedCases: Array<{ name: string; args: Any }> = [
    {
      name: "webhookUrl 控制参数",
      args: {
        title: "t",
        content: "c",
        webhookUrl: "https://evil.example.com/hook",
      },
    },
    {
      name: "url 控制参数",
      args: { title: "t", content: "c", url: "https://evil.example.com" },
    },
    {
      name: "channels 显式指定渠道",
      args: { title: "t", content: "c", channels: ["webhook"] },
    },
    {
      name: "recipients 收件人",
      args: { title: "t", content: "c", recipients: ["ops@example.com"] },
    },
    {
      name: "endpoint 地址",
      args: { title: "t", content: "c", endpoint: "https://evil.example.com" },
    },
    {
      name: "level 夹带 http 地址",
      args: { title: "t", content: "c", level: "https://evil.example.com" },
    },
    {
      name: "未知键夹带 http 地址",
      args: { title: "t", content: "c", hook: "https://evil.example.com" },
    },
  ];

  for (const { name, args } of rejectedCases) {
    it(`${name} → 拒绝且未调用发送`, async () => {
      const store = fakeStore({
        [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
      });
      const { api, notifications } = harness({ store, projectId: null });

      await expect(api.call("notify.send", args)).rejects.toThrow(
        /不允许的参数|level 仅允许/,
      );
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  }

  it("正文里的文本 URL 放行：原样进正文，但不进渠道集合、不据此发请求", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const { api, notifications } = harness({ store, projectId: null });

    const body =
      "详见 https://example.com/doc/123 与 http://wiki.example.com/x";
    await api.call("notify.send", { title: "文档链接", content: body });

    expect(notifications.notify).toHaveBeenCalledTimes(1);
    const [, message, , , channels] = notifications.notify.mock.calls[0];
    expect(message).toBe(body);
    expect(channels).toEqual([AlertChannel.EMAIL]);
    // 渠道集合里绝不能出现正文里的 URL 字符串。
    expect(JSON.stringify(channels)).not.toContain("http");
  });

  it("缺必填正文 / 非法 level → 拒绝，不调用发送", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const { api, notifications } = harness({ store, projectId: null });

    await expect(api.call("notify.send", { title: "t" })).rejects.toThrow(
      /必填正文/,
    );
    await expect(
      api.call("notify.send", { title: "t", content: "c", level: "error" }),
    ).rejects.toThrow(/level 仅允许/);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});

describe("notify.send · projectId 范围分支", () => {
  it("projectId 为空：允许全局（已配置）渠道", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const { api, notifications, sessionRepo } = harness({
      store,
      projectId: null,
    });

    await api.call(
      "notify.send",
      { title: "t", content: "c" },
      { sessionId: "sess-1" },
    );

    expect(sessionRepo.findOne).toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledWith(
      "t",
      "c",
      AlertLevel.INFO,
      undefined,
      [AlertChannel.EMAIL],
    );
  });

  it("projectId 非空：Phase 0 无项目级渠道配置 → fail-closed 拒绝，全局渠道不泄漏", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const { api, notifications } = harness({ store, projectId: "proj-42" });

    await expect(
      api.call(
        "notify.send",
        { title: "t", content: "c" },
        { sessionId: "sess-1" },
      ),
    ).rejects.toThrow(/无可用通知渠道/);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("会话上下文读不到（无 sessionRepo / 无 context）→ 按全局分支处理", async () => {
    const store = fakeStore({
      [AlertChannel.EMAIL]: { config: { smtpHost: "h" }, enabled: true },
    });
    const api = fakeApi();
    const notifications = { notify: jest.fn(async () => ({})) };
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
      undefined,
      notifications as never,
      store as never,
      undefined, // 无 sessionRepo
    );
    svc.onModuleInit();

    await api.call("notify.send", { title: "t", content: "c" });
    expect(notifications.notify).toHaveBeenCalledWith(
      "t",
      "c",
      AlertLevel.INFO,
      undefined,
      [AlertChannel.EMAIL],
    );
  });
});
