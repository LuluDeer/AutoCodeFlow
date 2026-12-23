import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { createOtelTracingRuntime } from "../otel-tracing.runtime";

/**
 * F3b 验收补强：collector stub 跑在**独立 OS 进程**里（不是同进程 http server）。
 *
 * 子进程只做最小 OTLP/HTTP collector：监听 127.0.0.1 随机端口，把收到的
 * POST /v1/traces 请求（method/url/body）以 `RECEIVED:<json>` 打到 stdout。
 * 父进程走真实 OTLPTraceExporter + BatchSpanProcessor 外发，断言独立进程
 * 收到了该 span。用于把「OTLP 外发」从进程内 HTTP 回环提升到真实跨进程。
 */
const TRACE_ID = "11223344556677889900aabbccddeeff";

const COLLECTOR_CHILD = `
const http = require('http');
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  req.on('end', () => {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.end('{}');
    process.stdout.write(
      'RECEIVED:' +
        JSON.stringify({
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks).toString('utf8'),
        }) +
        '\\n',
    );
  });
});
server.listen(0, '127.0.0.1', () => {
  process.stdout.write('PORT:' + server.address().port + '\\n');
});
setTimeout(() => process.exit(0), 15000);
`;

interface ReceivedRequest {
  method?: string;
  url?: string;
  body: string;
}

/** 按行解析子进程 stdout（PORT / RECEIVED 两条协议）。 */
function watchCollector(
  child: ChildProcessWithoutNullStreams,
  onPort: (port: number) => void,
  onReceived: (received: ReceivedRequest) => void,
): void {
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("PORT:")) {
        const port = Number.parseInt(line.slice("PORT:".length), 10);
        if (Number.isInteger(port) && port > 0) onPort(port);
      } else if (line.startsWith("RECEIVED:")) {
        onReceived(JSON.parse(line.slice("RECEIVED:".length)));
      }
      newline = buffer.indexOf("\n");
    }
  });
}

describe("OTLP/HTTP collector stub（独立子进程）", () => {
  it("父进程 exporter 外发，独立 collector 进程收到 POST /v1/traces 与该 span", async () => {
    const child = spawn(process.execPath, ["-e", COLLECTOR_CHILD], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    let resolvePort: (port: number) => void = () => undefined;
    let rejectPort: (error: Error) => void = () => undefined;
    const portReady = new Promise<number>((resolve, reject) => {
      resolvePort = resolve;
      rejectPort = reject;
    });
    let resolveReceived: (received: ReceivedRequest) => void = () => undefined;
    const received = new Promise<ReceivedRequest>((resolve) => {
      resolveReceived = resolve;
    });

    child.once("error", (error) => rejectPort(error));
    child.once("exit", (code) => {
      // PORT 已出现过时可能只是 15s 自毁；只有「还没拿到端口」才算启动失败。
      rejectPort(
        new Error(
          `collector child exited before PORT (code=${code}): ${stderr}`,
        ),
      );
    });
    watchCollector(child, resolvePort, resolveReceived);

    try {
      const port = await Promise.race([
        portReady,
        new Promise<never>((_resolve, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(`collector 未在 5s 内报告端口; stderr=${stderr}`),
              ),
            5000,
          ),
        ),
      ]);
      const runtime = createOtelTracingRuntime({
        endpoint: `http://127.0.0.1:${port}`,
        serviceName: "admin-api-test",
        sampler: "always_on",
      });
      const span = runtime.startSpan({
        traceId: TRACE_ID,
        parentSpanId: null,
        name: "collector.process.span",
        attributes: { executionId: "e-process" },
      });
      expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
      span.end();
      await runtime.forceFlush();
      await runtime.shutdown();

      const request = await Promise.race([
        received,
        new Promise<never>((_resolve, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(`collector 未在 10s 内收到请求; stderr=${stderr}`),
              ),
            10000,
          ),
        ),
      ]);

      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/traces");
      const payload = JSON.parse(request.body);
      const spans = payload.resourceSpans.flatMap((resourceSpan: any) =>
        resourceSpan.scopeSpans.flatMap((scopeSpan: any) => scopeSpan.spans),
      );
      expect(spans).toHaveLength(1);
      expect(spans[0].traceId).toBe(TRACE_ID);
      expect(spans[0].name).toBe("collector.process.span");
      expect(spans[0].parentSpanId).toBeUndefined();
    } finally {
      child.kill("SIGKILL");
    }
  }, 20000);
});
