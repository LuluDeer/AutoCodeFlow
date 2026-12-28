import { extractJsonRpcMessages } from "../mcp-client.transport";

/**
 * R40-W2：Streamable HTTP 响应解析（JSON 直出 / SSE 分帧）单测。
 *
 * 验收级别：单测（纯函数；不打真实远端）。
 */

describe("extractJsonRpcMessages", () => {
  it("从 SSE 文本逐行提取 data: 帧，跳过心跳与非 JSON 行", () => {
    const sse = [
      "event: message",
      'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
      "",
      ": heartbeat",
      'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"t1"}]}}',
      "data: [DONE]",
    ].join("\n");
    const messages = extractJsonRpcMessages(sse);
    expect(messages).toHaveLength(2);
    expect((messages[0] as { id: number }).id).toBe(1);
    expect((messages[1] as { id: number }).id).toBe(2);
  });

  it("容忍多行 data: 前导空格", () => {
    const messages = extractJsonRpcMessages(
      'data:   {"jsonrpc":"2.0","id":9,"result":{}}',
    );
    expect(messages).toHaveLength(1);
    expect((messages[0] as { id: number }).id).toBe(9);
  });
});
