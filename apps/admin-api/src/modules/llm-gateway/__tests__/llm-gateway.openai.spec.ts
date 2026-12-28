import {
  buildCompletionChunk,
  buildCompletionResponse,
  buildEmbeddingResponse,
  buildGatewayChatRequest,
  embeddingInputToText,
  mapOpenAiMessages,
  normalizeEmbeddingInput,
  normalizeResponseFormat,
  normalizeToolChoice,
  normalizeToolDefinitions,
  resolveFinishReason,
  toAiServiceRequest,
  toOpenAiToolCallDelta,
} from "../llm-gateway.openai";
import type { LlmGatewayError } from "../llm-gateway.errors";

function catchError(fn: () => unknown): LlmGatewayError {
  try {
    fn();
  } catch (err) {
    return err as LlmGatewayError;
  }
  throw new Error("expected error");
}

const TOOL_DEF = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get weather",
    parameters: { type: "object", properties: { city: { type: "string" } } },
  },
};

const TOOL_CALL = {
  id: "call_1",
  type: "function",
  function: { name: "get_weather", arguments: '{"city":"Shenzhen"}' },
};

describe("GW-1 mapOpenAiMessages tool-calling", () => {
  it("保留 assistant tool_calls 与 content=null 形态", () => {
    const out = mapOpenAiMessages([
      { role: "user", content: "天气如何" },
      { role: "assistant", content: null, tool_calls: [TOOL_CALL] },
    ]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({
      role: "assistant",
      content: "",
      tool_calls: [TOOL_CALL],
    });
  });

  it("role=tool 保留 tool_call_id 与 name", () => {
    const out = mapOpenAiMessages([
      {
        role: "tool",
        tool_call_id: "call_1",
        name: "get_weather",
        content: "晴",
      },
    ]);
    expect(out[0]).toEqual({
      role: "tool",
      content: "晴",
      tool_call_id: "call_1",
      name: "get_weather",
    });
  });

  it("role=tool 缺少 tool_call_id 拒绝", () => {
    const err = catchError(() =>
      mapOpenAiMessages([{ role: "tool", content: "晴" }]),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_REQUEST_INVALID");
    expect(err.message).toContain("tool_call_id");
  });

  it("tool_calls 参数对象序列化为 JSON 字符串", () => {
    const out = mapOpenAiMessages([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "f", arguments: { a: 1 } },
          },
        ],
      },
    ]);
    expect(out[0].tool_calls?.[0].function.arguments).toBe('{"a":1}');
  });

  it("assistant tool_calls 非法形态拒绝", () => {
    expect(() =>
      mapOpenAiMessages([
        { role: "assistant", content: "", tool_calls: [{ id: "c1" }] },
      ]),
    ).toThrow();
  });
});

describe("GW-1 tools / tool_choice / response_format 归一", () => {
  it("normalizeToolDefinitions 补齐缺省 description / parameters", () => {
    const tools = normalizeToolDefinitions([
      { type: "function", function: { name: "ping" } },
    ]);
    expect(tools).toEqual([
      {
        type: "function",
        function: {
          name: "ping",
          description: "",
          parameters: { type: "object", properties: {} },
        },
      },
    ]);
  });

  it("normalizeToolDefinitions 保留完整定义", () => {
    expect(normalizeToolDefinitions([TOOL_DEF])).toEqual([TOOL_DEF]);
  });

  it("normalizeToolDefinitions 非数组 / 缺名拒绝", () => {
    expect(catchError(() => normalizeToolDefinitions({})).errorCode).toBe(
      "LLM_GATEWAY_REQUEST_INVALID",
    );
    expect(() =>
      normalizeToolDefinitions([{ type: "function", function: {} }]),
    ).toThrow();
  });

  it("normalizeToolChoice 支持 auto / none / required / 具名对象", () => {
    expect(normalizeToolChoice("auto")).toBe("auto");
    expect(normalizeToolChoice("none")).toBe("none");
    expect(normalizeToolChoice("required")).toBe("required");
    expect(
      normalizeToolChoice({
        type: "function",
        function: { name: "get_weather" },
      }),
    ).toEqual({ type: "function", function: { name: "get_weather" } });
    expect(() => normalizeToolChoice("bogus")).toThrow();
  });

  it("normalizeResponseFormat 支持 text / json_object，拒绝 json_schema", () => {
    expect(normalizeResponseFormat({ type: "text" })).toBeUndefined();
    expect(normalizeResponseFormat({ type: "json_object" })).toBe(
      "json_object",
    );
    expect(normalizeResponseFormat("json_object")).toBe("json_object");
    const err = catchError(() =>
      normalizeResponseFormat({
        type: "json_schema",
        json_schema: { name: "x", schema: {} },
      }),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_REQUEST_INVALID");
    expect(err.message).toContain("json_schema");
  });

  it("buildGatewayChatRequest 不塞入未提供的字段并可由 toAiServiceRequest 透传", () => {
    const req = buildGatewayChatRequest({
      messages: [{ role: "user", content: "hi" }],
      tools: normalizeToolDefinitions([TOOL_DEF]),
      toolChoice: "required",
      responseFormat: "json_object",
      temperature: 0.3,
      topP: 0.9,
    });
    expect(req).toMatchObject({
      toolChoice: "required",
      responseFormat: "json_object",
      temperature: 0.3,
      topP: 0.9,
      purpose: "agent",
    });
    // 运行时对象与 AiService 请求同形（tool_choice 原样透传）
    expect(toAiServiceRequest(req).tools).toHaveLength(1);
    expect(toAiServiceRequest(req).toolChoice).toBe("required");
  });
});

describe("GW-1 响应体 / 流式 chunk / finish_reason", () => {
  it("buildCompletionResponse 带 tool_calls 且 finish_reason=tool_calls", () => {
    const res = buildCompletionResponse({
      id: "chatcmpl-1",
      model: "m",
      created: 1,
      content: "",
      toolCalls: [TOOL_CALL as never],
      promptTokens: 3,
      completionTokens: 4,
    });
    expect(res.choices[0].message).toMatchObject({
      role: "assistant",
      tool_calls: [TOOL_CALL],
    });
    expect(res.choices[0].finish_reason).toBe("tool_calls");
  });

  it("resolveFinishReason 区分 tool_calls / length / stop", () => {
    expect(resolveFinishReason({ toolCalls: [TOOL_CALL as never] })).toBe(
      "tool_calls",
    );
    expect(resolveFinishReason({ completionTokens: 10, maxTokens: 10 })).toBe(
      "length",
    );
    expect(resolveFinishReason({ completionTokens: 5, maxTokens: 10 })).toBe(
      "stop",
    );
    expect(resolveFinishReason({})).toBe("stop");
  });

  it("toOpenAiToolCallDelta 映射 id / name / arguments 增量", () => {
    expect(
      toOpenAiToolCallDelta({
        index: 0,
        id: "call_1",
        name: "get_weather",
        argumentsDelta: '{"city"',
      }),
    ).toEqual({
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "get_weather", arguments: '{"city"' },
    });
    expect(
      toOpenAiToolCallDelta({ index: 0, argumentsDelta: ':"SZ"}' }),
    ).toEqual({ index: 0, function: { arguments: ':"SZ"}' } });
  });

  it("buildCompletionChunk 直出 delta.tool_calls 与 finish_reason", () => {
    const chunk = buildCompletionChunk({
      id: "chatcmpl-1",
      model: "m",
      created: 1,
      toolCallDelta: {
        index: 0,
        id: "call_1",
        name: "f",
        argumentsDelta: "{}",
      },
    });
    const choice = (chunk.choices as Array<Record<string, unknown>>)[0];
    expect(choice.delta).toEqual({
      tool_calls: [
        {
          index: 0,
          id: "call_1",
          type: "function",
          function: { name: "f", arguments: "{}" },
        },
      ],
    });
    expect(choice.finish_reason).toBeNull();

    const end = buildCompletionChunk({
      id: "chatcmpl-1",
      model: "m",
      created: 1,
      finishReason: "tool_calls",
      usage: { promptTokens: 2, completionTokens: 3 },
    });
    expect(
      (end.choices as Array<Record<string, unknown>>)[0].finish_reason,
    ).toBe("tool_calls");
    expect(end.usage).toEqual({
      prompt_tokens: 2,
      completion_tokens: 3,
      total_tokens: 5,
    });
  });
});

describe("GW-1 embeddings 协议工具", () => {
  it("normalizeEmbeddingInput 接受字符串 / 字符串数组 / token 数组 / 二维 token", () => {
    expect(normalizeEmbeddingInput("hello")).toBe("hello");
    expect(normalizeEmbeddingInput(["a", "b"])).toEqual(["a", "b"]);
    expect(normalizeEmbeddingInput([1, 2, 3])).toEqual([1, 2, 3]);
    expect(normalizeEmbeddingInput([[1, 2], [3]])).toEqual([[1, 2], [3]]);
  });

  it("normalizeEmbeddingInput 拒绝空值 / 混杂数组", () => {
    expect(() => normalizeEmbeddingInput("")).toThrow();
    expect(() => normalizeEmbeddingInput([])).toThrow();
    expect(() => normalizeEmbeddingInput(["a", 1])).toThrow();
    expect(() => normalizeEmbeddingInput(123)).toThrow();
  });

  it("embeddingInputToText 拼接成预算估算文本", () => {
    expect(embeddingInputToText(["a", "b"])).toBe("a\nb");
    expect(embeddingInputToText([[1, 2]])).toBe("[1,2]");
  });

  it("buildEmbeddingResponse 组装 OpenAI list 响应", () => {
    const res = buildEmbeddingResponse({
      model: "text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      promptTokens: 4,
      totalTokens: 4,
    });
    expect(res).toEqual({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      model: "text-embedding-3-small",
      usage: { prompt_tokens: 4, total_tokens: 4 },
    });
  });
});
