import axios from "axios";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../../common/utils/safe-http.util";
import {
  AiEmbeddingsCollaborator,
  AiEmbeddingsError,
} from "../../ai/ai-embeddings.collaborator";
import type { AiKeyPoolService } from "../../ai/ai-key-pool.service";
import type { SystemConfigService } from "../../config/config.service";
import type { ConfigService } from "@nestjs/config";

jest.mock("axios");
jest.mock("../../../common/utils/safe-http.util", () => ({
  assertAndPinHttpUrl: jest.fn(),
  pinnedAxiosConfig: jest.fn(),
}));

const mockedPost = axios.post as jest.MockedFunction<typeof axios.post>;
const mockedPin = assertAndPinHttpUrl as jest.MockedFunction<
  typeof assertAndPinHttpUrl
>;
const mockedPinCfg = pinnedAxiosConfig as jest.MockedFunction<
  typeof pinnedAxiosConfig
>;

const PROVIDERS = JSON.stringify([
  {
    id: "openai",
    label: "OpenAI",
    transport: "openai",
    baseUrl: "https://llm.example.com/v1",
    model: "gpt-4o-mini",
    maxTokens: 4096,
    timeoutMs: 60000,
    enabled: true,
  },
  {
    id: "ollama",
    label: "Ollama",
    transport: "ollama",
    baseUrl: "http://localhost:11434",
    model: "llama3",
    maxTokens: 512,
    timeoutMs: 60000,
    enabled: true,
  },
  {
    id: "off",
    label: "Disabled",
    transport: "openai",
    baseUrl: "https://off.example.com/v1",
    model: "off-model",
    maxTokens: 1024,
    timeoutMs: 30000,
    enabled: false,
  },
]);

function setup(
  opts: {
    configs?: Record<string, string>;
    key?: string | undefined;
  } = {},
): {
  collaborator: AiEmbeddingsCollaborator;
} {
  const rows = new Map<string, string>(Object.entries(opts.configs ?? {}));
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      rows.has(key) ? { key, value: rows.get(key) } : null,
    ),
  } as unknown as SystemConfigService;
  const config = {
    get: jest.fn((_key: string, def?: unknown) => def),
  } as unknown as ConfigService;
  const keyPool = {
    invokeWithKeys: jest.fn(
      async (_providerId: string, fn: (key?: string) => Promise<unknown>) =>
        fn(opts.key),
    ),
  } as unknown as AiKeyPoolService;
  return {
    collaborator: new AiEmbeddingsCollaborator(systemConfig, config, keyPool),
  };
}

function catchEmbeddingsError(err: unknown): AiEmbeddingsError {
  expect(err).toBeInstanceOf(AiEmbeddingsError);
  return err as AiEmbeddingsError;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockedPin.mockImplementation(async (rawUrl: string) => ({
    url: new URL(rawUrl),
    pinnedIp: "93.184.216.34",
    pinned: true,
  }));
  mockedPinCfg.mockReturnValue({ httpsAgent: {} as never });
  mockedPost.mockResolvedValue({
    data: {
      model: "text-embedding-3-small",
      data: [
        { index: 0, embedding: [0.1, 0.2] },
        { index: 1, embedding: [0.3, 0.4] },
      ],
      usage: { prompt_tokens: 7, total_tokens: 7 },
    },
  } as never);
});

describe("AiEmbeddingsCollaborator.createEmbeddings", () => {
  it("解析注册表 provider，带 SSRF pin + Bearer Key 调用 /embeddings 并解析 usage", async () => {
    const { collaborator } = setup({
      configs: {
        "ai.providers": PROVIDERS,
        "ai.providers.openai.apiKey": "sk-test",
      },
    });
    const result = await collaborator.createEmbeddings({
      providerId: "openai",
      model: "text-embedding-3-small",
      input: "hello",
      encodingFormat: "float",
      dimensions: 256,
    });
    expect(mockedPin).toHaveBeenCalledWith("https://llm.example.com/v1", {
      allowPrivateNetwork: false,
    });
    expect(mockedPost).toHaveBeenCalledTimes(1);
    const [url, body, cfg] = mockedPost.mock.calls[0];
    expect(url).toBe("https://llm.example.com/v1/embeddings");
    expect(body).toEqual({
      model: "text-embedding-3-small",
      input: "hello",
      encoding_format: "float",
      dimensions: 256,
    });
    expect(
      (cfg as { headers: Record<string, string> }).headers.Authorization,
    ).toBe("Bearer sk-test");
    expect((cfg as { maxRedirects: number }).maxRedirects).toBe(0);
    expect((cfg as { httpsAgent?: unknown }).httpsAgent).toBeDefined();
    expect(result).toEqual({
      provider: "openai",
      model: "text-embedding-3-small",
      data: [
        { object: "embedding", index: 0, embedding: [0.1, 0.2] },
        { object: "embedding", index: 1, embedding: [0.3, 0.4] },
      ],
      usage: { promptTokens: 7, totalTokens: 7 },
    });
  });

  it("多 Key 池轮换：使用池返回的 Key 覆盖单 Key", async () => {
    const { collaborator } = setup({
      configs: {
        "ai.providers": PROVIDERS,
        "ai.providers.openai.apiKey": "sk-single",
      },
      key: "sk-pooled",
    });
    await collaborator.createEmbeddings({
      providerId: "openai",
      model: "text-embedding-3-small",
      input: ["a", "b"],
    });
    const cfg = mockedPost.mock.calls[0][2] as {
      headers: Record<string, string>;
    };
    expect(cfg.headers.Authorization).toBe("Bearer sk-pooled");
  });

  it("未指定 provider 时按模型名 / 全局 ai.provider 回落", async () => {
    const { collaborator } = setup({
      configs: {
        "ai.providers": PROVIDERS,
        "ai.providers.openai.apiKey": "sk-test",
        "ai.provider": "openai",
      },
    });
    await collaborator.createEmbeddings({
      model: "text-embedding-3-small",
      input: "hello",
    });
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost.mock.calls[0][0]).toBe(
      "https://llm.example.com/v1/embeddings",
    );
  });

  it("未知 provider 返回 TARGET_UNKNOWN 且不出站", async () => {
    const { collaborator } = setup({
      configs: { "ai.providers": PROVIDERS },
    });
    const err = catchEmbeddingsError(
      await collaborator
        .createEmbeddings({ providerId: "nope", model: "m", input: "x" })
        .catch((e: unknown) => e),
    );
    expect(err.code).toBe("EMBEDDINGS_TARGET_UNKNOWN");
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it("禁用 / 非 OpenAI 传输 / 出域 deny / 模型策略拒绝 → TARGET_UNAVAILABLE", async () => {
    for (const [providerId, model, extra] of [
      ["off", "off-model", {}],
      ["ollama", "llama3", {}],
      ["openai", "denied-model", { "ai.provider.use.denied": '["openai"]' }],
      ["openai", "gpt-4o-mini", {}],
    ] as const) {
      let providers = PROVIDERS;
      if (providerId === "openai" && model === "gpt-4o-mini") {
        providers = JSON.stringify([
          {
            id: "openai",
            label: "OpenAI",
            transport: "openai",
            baseUrl: "https://llm.example.com/v1",
            model: "gpt-4o-mini",
            maxTokens: 4096,
            timeoutMs: 60000,
            enabled: true,
            allowedModels: ["only-this-model"],
          },
        ]);
      }
      const { collaborator } = setup({
        configs: {
          "ai.providers": providers,
          "ai.providers.openai.apiKey": "sk-test",
          ...extra,
        },
      });
      const err = catchEmbeddingsError(
        await collaborator
          .createEmbeddings({ providerId, model, input: "x" })
          .catch((e: unknown) => e),
      );
      expect(err.code).toBe("EMBEDDINGS_TARGET_UNAVAILABLE");
    }
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it("provider 未配置 API Key → TARGET_UNAVAILABLE 且不出站", async () => {
    const { collaborator } = setup({
      configs: { "ai.providers": PROVIDERS },
      key: undefined,
    });
    const err = catchEmbeddingsError(
      await collaborator
        .createEmbeddings({ providerId: "openai", model: "m", input: "x" })
        .catch((e: unknown) => e),
    );
    expect(err.code).toBe("EMBEDDINGS_TARGET_UNAVAILABLE");
    expect(err.message).toContain("API Key");
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it("上游响应缺少 data → EMBEDDINGS_UPSTREAM", async () => {
    mockedPost.mockResolvedValueOnce({ data: { usage: {} } } as never);
    const { collaborator } = setup({
      configs: {
        "ai.providers": PROVIDERS,
        "ai.providers.openai.apiKey": "sk-test",
      },
    });
    const err = catchEmbeddingsError(
      await collaborator
        .createEmbeddings({ providerId: "openai", model: "m", input: "x" })
        .catch((e: unknown) => e),
    );
    expect(err.code).toBe("EMBEDDINGS_UPSTREAM");
  });

  it("axios 失败收敛为 EMBEDDINGS_UPSTREAM", async () => {
    mockedPost.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const { collaborator } = setup({
      configs: {
        "ai.providers": PROVIDERS,
        "ai.providers.openai.apiKey": "sk-test",
      },
    });
    const err = catchEmbeddingsError(
      await collaborator
        .createEmbeddings({ providerId: "openai", model: "m", input: "x" })
        .catch((e: unknown) => e),
    );
    expect(err.code).toBe("EMBEDDINGS_UPSTREAM");
    expect(err.message).toContain("ECONNREFUSED");
  });
});
