import { Test } from "@nestjs/testing";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  AiService,
  type MultimodalRequest,
  type MultimodalResponse,
  type ToolCall,
} from "../../ai/ai.service";
import { Executor } from "../../executor/entities/executor.entity";
import { ExecutorService } from "../../executor/executor.service";
import { SopCollabController } from "../sop-collab.controller";

type Provider = Awaited<
  ReturnType<AiService["listProviderViews"]>
>["providers"][number];
type RelayBody = Parameters<SopCollabController["llmRelay"]>[0];
type Message = NonNullable<RelayBody["messages"]>[number];

const machine = { address: "desk:8002", deviceFingerprint: "a".repeat(64) };
const auth = "Bearer test-only";
const user = { role: "user", content: "检查状态" };
const call: ToolCall = {
  id: "read-1",
  type: "function",
  function: { name: "status", arguments: "{}" },
};

function provider(id: string, overrides: Partial<Provider> = {}): Provider {
  return {
    id,
    label: "",
    transport: "openai",
    baseUrl: "https://provider.invalid/v1",
    model: "chat",
    maxTokens: 4096,
    timeoutMs: 30000,
    supportsVideo: false,
    enabled: true,
    deniedForUse: false,
    hasApiKey: true,
    legacy: false,
    ...overrides,
  };
}

async function harness(providers: Provider[] = []) {
  const executor = Object.assign(new Executor(), machine, { id: "exec-1" });
  const executors = {
    validateTokenByAddress: jest.fn(async (): Promise<boolean> => true),
    findByAddress: jest.fn(async () => executor),
    isSharedToken: jest.fn(async () => false),
    getAgentCapabilities: jest.fn(async () => ["agent:sop"]),
  } satisfies Partial<ExecutorService>;
  const ai = {
    listProviderViews: jest.fn(async () => ({ providers, errors: [] })),
    chatMultimodal: jest.fn(
      async (_req: MultimodalRequest): Promise<MultimodalResponse> => ({
        content: "ok",
        model: "chat",
        usage: { tokensIn: 2, tokensOut: 1 },
      }),
    ),
  } satisfies Partial<AiService>;
  const module = await Test.createTestingModule({
    controllers: [SopCollabController],
    providers: [
      { provide: ExecutorService, useValue: executors },
      { provide: AiService, useValue: ai },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const ctl = module.get(SopCollabController);
  const relay = (body: Omit<RelayBody, "address">) =>
    ctl.llmRelay({ ...machine, ...body }, auth);
  return { ctl, relay, ai, executors };
}

describe("SopCollabController · 可选模型与路由", () => {
  it("未通过机器校验不读清单；未声明 agent:sop 的机器能读但不能推理", async () => {
    const { ctl, relay, ai, executors } = await harness([provider("cloud")]);
    executors.validateTokenByAddress.mockResolvedValueOnce(false);
    await expect(ctl.listModels(machine, auth)).rejects.toMatchObject({
      errorCode: ErrorCode.SOP_COLLAB_EXECUTOR_TOKEN_INVALID,
    });
    expect(ai.listProviderViews).not.toHaveBeenCalled();
    executors.getAgentCapabilities.mockResolvedValue([]);
    await expect(ctl.listModels(machine, auth)).resolves.toMatchObject({
      models: [{ id: "cloud/chat" }],
    });
    await expect(relay({ messages: [user] })).rejects.toMatchObject({
      errorCode: ErrorCode.SOP_COLLAB_AGENT_SOP_CAPABILITY_MISSING,
    });
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
  });

  it("过滤不可用端点，按模型策略去重，只公开标识、标签和能力", async () => {
    const { ctl } = await harness([
      provider("disabled", { enabled: false }),
      provider("denied", { deniedForUse: true }),
      provider("unconfigured", { baseUrl: "" }),
      provider("invalid", { baseUrl: "ftp://provider.invalid" }),
      provider("missing", { hasApiKey: false }),
      provider("cloud", {
        label: "云端",
        model: "not-allowed",
        supportsVideo: true,
        allowedModels: ["", "chat", "chat", "blocked", "off", "bad/name"],
        deniedModels: ["blocked"],
        modelEnabled: { off: false },
      }),
      provider("cloud"),
      provider("local", {
        transport: "ollama",
        hasApiKey: false,
        model: " chat ",
      }),
    ]);
    await expect(ctl.listModels(machine, auth)).resolves.toStrictEqual({
      models: [
        {
          id: "cloud/chat",
          label: "云端 · chat",
          provider: "cloud",
          supportsVision: true,
          supportsTools: true,
        },
        {
          id: "local/chat",
          label: "local · chat",
          provider: "local",
          supportsVision: false,
          supportsTools: true,
        },
      ],
    });
  });

  it("跨端点按顺序截取前 200 个可选模型，端点内默认模型优先", async () => {
    const names = Array.from({ length: 100 }, (_, i) => `m${i}`);
    const { ctl } = await harness([
      provider("first"),
      provider("a", { model: "m99", allowedModels: names }),
      provider("b", { model: "m0", allowedModels: names }),
      provider("last"),
    ]);
    const { models } = await ctl.listModels(machine, auth);
    expect(models.map(({ id }) => id)).toEqual([
      "first/chat",
      "a/m99",
      ...names.slice(0, 99).map((m) => `a/${m}`),
      ...names.slice(0, 99).map((m) => `b/${m}`),
    ]);
  });

  it("列表选项带 variant 时只覆盖本次路由；__relay__ 还原默认路由", async () => {
    const { ctl, relay, ai } = await harness([
      provider("cloud", { model: "chat#high" }),
    ]);
    const { models } = await ctl.listModels(machine, auth);
    await relay({ messages: [user], model: ` ${models[0].id} ` });
    await relay({ messages: [user], model: "__relay__" });
    expect(ai.chatMultimodal.mock.calls).toStrictEqual([
      [{ messages: [user], provider: "cloud/chat#high" }],
      [{ messages: [user] }],
    ]);
  });

  it("畸形模型选择不得静默回落到默认路由", async () => {
    const { relay, ai } = await harness();
    await expect(
      relay({ messages: [user], model: "cloud/chat#" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.AI_PROVIDER_INVALID,
    });
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
  });
});

describe("SopCollabController · 中继工具往返与载荷边界", () => {
  it.each([undefined, ""])(
    "assistant 内容为 %p 时保留调用与结果关联并规范参数",
    async (content) => {
      const { relay, ai } = await harness();
      const calls = [
        {
          ...call,
          id: " read-1 ",
          function: { name: " status ", arguments: { n: 1 } },
        },
        { ...call, id: "read-2", function: { name: "status" } },
        {
          ...call,
          id: "read-3",
          function: { name: "status", arguments: "[2]" },
        },
      ];
      const replies = calls.map(({ id }) => ({
        role: "tool",
        tool_call_id: id,
        content: "ok",
      }));
      const request = { role: "assistant", content, tool_calls: calls };
      await relay({ messages: [user, request, ...replies] });
      expect(ai.chatMultimodal).toHaveBeenCalledWith({
        messages: [
          user,
          {
            role: "assistant",
            content: content ?? [],
            tool_calls: [
              { ...call, function: { name: "status", arguments: '{"n":1}' } },
              { ...call, id: "read-2" },
              calls[2],
            ],
          },
          ...replies.map((reply) => ({
            ...reply,
            tool_call_id: reply.tool_call_id.trim(),
          })),
        ],
      });
    },
  );

  const required = ErrorCode.SOP_COLLAB_MESSAGE_CONTENT_REQUIRED;
  const invalidRole = ErrorCode.SOP_COLLAB_MESSAGE_ROLE_INVALID;
  const tooLarge = ErrorCode.SOP_COLLAB_MESSAGE_CONTENT_TOO_LARGE;
  const oversized = "x".repeat(100_001);
  const assistant = (tool_calls: unknown): Message => ({
    role: "assistant",
    tool_calls,
  });
  const tool = (content: unknown): Message => ({
    role: "tool",
    tool_call_id: "read-1",
    content,
  });
  const url = "https://example.invalid/".padEnd(2049, "x");
  const image = { type: "image_url", image_url: { url } };
  it.each<[string, Message, ErrorCode]>([
    ["调用列表为空", assistant([]), required],
    ["调用超过 32 个", assistant(Array<ToolCall>(33).fill(call)), required],
    ["空调用项", assistant([null]), required],
    ["调用缺少函数", assistant([{ id: "read-1" }]), required],
    ["调用缺少标识", assistant([{ ...call, id: 1 }]), required],
    ["未知调用类型", assistant([{ ...call, type: "custom" }]), required],
    [
      "参数过长",
      assistant([
        { ...call, function: { name: "status", arguments: oversized } },
      ]),
      tooLarge,
    ],
    ["未知角色", { role: "unknown", content: "ok" }, invalidRole],
    ["结果缺少关联", { role: "tool", content: "ok" }, invalidRole],
    ["结果为空", tool(""), required],
    ["结果非文本", tool([]), required],
    ["结果过长", tool(oversized), tooLarge],
    ["无文本也无调用", assistant(null), required],
    ["空片段", { ...user, content: [null] }, required],
    [
      "文本片段过长",
      { ...user, content: [{ type: "text", text: oversized }] },
      tooLarge,
    ],
    ["远程图片地址过长", { ...user, content: [image] }, required],
  ])("%s：指出出错消息，不请求上游", async (_, message, errorCode) => {
    const { relay, ai } = await harness();
    await expect(relay({ messages: [user, message] })).rejects.toMatchObject({
      errorCode,
      params: { index: 1 },
    });
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
  });

  it("仅有工具调用或用量仍算有效响应，三者皆空才报依赖不可用", async () => {
    const { relay, ai } = await harness();
    const empty = {
      content: " ",
      model: "chat",
      usage: { tokensIn: 0, tokensOut: 0 },
    };
    ai.chatMultimodal
      .mockResolvedValueOnce({ ...empty, toolCalls: [call] })
      .mockResolvedValueOnce({ ...empty, usage: { tokensIn: 0, tokensOut: 1 } })
      .mockResolvedValueOnce({ ...empty, toolCalls: [] });
    const send = () => relay({ messages: [user] });
    await expect(send()).resolves.toEqual({ ...empty, toolCalls: [call] });
    await expect(send()).resolves.toMatchObject({
      toolCalls: null,
      usage: { tokensOut: 1 },
    });
    await expect(send()).rejects.toMatchObject({
      errorCode: ErrorCode.DEPENDENCY_UNAVAILABLE,
    });
  });
});
