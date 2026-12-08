import { PrivateNetworkPreflightService } from "../private-network-preflight.service";

/**
 * P1.4：启动期私网出站预检的分类与 warn 口径。
 *
 * 锁定两条契约：
 * ① 开关只解锁 RFC1918 private-lan；loopback / 元数据等恒拒类别不在「建议开开关」范围内；
 * ② warn 不抛异常、不阻断启动；开关已放开、渠道已停用时不再提醒。
 */

const PROVIDERS_JSON = JSON.stringify([
  {
    id: "local",
    label: "local",
    transport: "openai",
    baseUrl: "http://10.0.0.5:11434",
    model: "m",
    maxTokens: 100,
    timeoutMs: 60000,
    supportsVideo: false,
    enabled: true,
  },
]);

function makeService(opts: {
  aiAllow: boolean;
  notifAllow: boolean;
  providersRaw?: string;
  routeProvider?: string;
  channels?: Array<{
    key: string;
    config: Record<string, string>;
    enabled: boolean;
  }>;
}) {
  const config = {
    get: (key: string): boolean => {
      if (key === "ai.allowPrivateNetwork") return opts.aiAllow;
      if (key === "notification.allowPrivateNetwork") return opts.notifAllow;
      return false;
    },
  };
  const systemConfig = {
    findOne: async (key: string) => {
      const map: Record<string, string> = {
        "ai.providers": opts.providersRaw ?? "",
        "ai.routes.agent.provider": opts.routeProvider ?? "",
      };
      const value = map[key];
      if (value === undefined) {
        throw new Error("CONFIG_ITEM_NOT_FOUND");
      }
      return { value };
    },
  };
  const channelStore = {
    listPersisted: async () => opts.channels ?? [],
  };
  const service = new PrivateNetworkPreflightService(
    config as never,
    systemConfig as never,
    channelStore as never,
  );
  const warns: string[] = [];
  // 替换内部 Logger，捕获 warn 文本（启动期不阻断，仅观测输出）。
  (service as unknown as { logger: { warn: (msg: string) => void } }).logger = {
    warn: (msg: string) => warns.push(msg),
  };
  return { service, warns };
}

describe("PrivateNetworkPreflightService", () => {
  it("AI 路由指向 RFC1918 且开关关闭时，打一条 AI warn", async () => {
    const { service, warns } = makeService({
      aiAllow: false,
      notifAllow: false,
      providersRaw: PROVIDERS_JSON,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("AI_ALLOW_PRIVATE_NETWORK");
    expect(warns[0]).toContain("10.0.0.5");
  });

  it("AI 开关已放开时不再提醒", async () => {
    const { service, warns } = makeService({
      aiAllow: true,
      notifAllow: false,
      providersRaw: PROVIDERS_JSON,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(0);
  });

  it("公网端点不触发 AI warn", async () => {
    const providersPublic = JSON.stringify([
      {
        id: "cloud",
        label: "cloud",
        transport: "openai",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: "m",
        maxTokens: 100,
        timeoutMs: 60000,
        supportsVideo: false,
        enabled: true,
      },
    ]);
    const { service, warns } = makeService({
      aiAllow: false,
      notifAllow: false,
      providersRaw: providersPublic,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(0);
  });

  it("loopback 不属于开关解锁范围，不打 AI warn", async () => {
    const providersLoopback = JSON.stringify([
      {
        id: "ollama",
        label: "ollama",
        transport: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "llama3",
        maxTokens: 100,
        timeoutMs: 60000,
        supportsVideo: false,
        enabled: true,
      },
    ]);
    const { service, warns } = makeService({
      aiAllow: false,
      notifAllow: false,
      providersRaw: providersLoopback,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(0);
  });

  it("启用的内网通知渠道打 NOTIF warn；已停用渠道不提醒", async () => {
    const channels = [
      {
        key: "webhook",
        config: { url: "http://192.168.1.20:9000/alerts" },
        enabled: true,
      },
      {
        key: "slack",
        config: { url: "http://192.168.1.21:9000" },
        enabled: false,
      },
    ];
    const { service, warns } = makeService({
      aiAllow: false,
      notifAllow: false,
      channels,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("NOTIF_ALLOW_PRIVATE_NETWORK");
    expect(warns[0]).toContain("192.168.1.20");
  });

  it("通知开关已放开时不再提醒", async () => {
    const channels = [
      {
        key: "webhook",
        config: { url: "http://192.168.1.20:9000/alerts" },
        enabled: true,
      },
    ];
    const { service, warns } = makeService({
      aiAllow: false,
      notifAllow: true,
      channels,
    });
    await service.onModuleInit();
    expect(warns).toHaveLength(0);
  });
});
