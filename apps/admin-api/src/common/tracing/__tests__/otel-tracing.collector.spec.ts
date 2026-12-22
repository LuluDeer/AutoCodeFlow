import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { TracingService } from "../tracing.service";

const TRACE_ID = "11223344556677889900aabbccddeeff";

function configFor(port: number): ConfigService {
  return {
    get: (key: string) => {
      switch (key) {
        case "tracing.enabled":
          return true;
        case "tracing.otlpEndpoint":
          return `http://127.0.0.1:${port}`;
        case "tracing.tracesSampler":
          return "always_on";
        default:
          return undefined;
      }
    },
  } as unknown as ConfigService;
}

describe("OTLP/HTTP collector stub（进程内真实 HTTP 回环）", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("startSpan/end 后 onModuleDestroy flush 出 POST /v1/traces，收到该 span", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const requests: Array<{
      method?: string;
      url?: string;
      contentType?: string;
      body: Buffer;
    }> = [];
    let markRequestReceived: (() => void) | undefined;
    const requestReceived = new Promise<void>((resolve) => {
      markRequestReceived = resolve;
    });

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        requests.push({
          method: req.method,
          url: req.url,
          contentType: req.headers["content-type"],
          body: Buffer.concat(chunks),
        });
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end("{}");
        markRequestReceived?.();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const service = new TracingService(configFor(port));

    try {
      const end = service.startSpan(TRACE_ID, "collector.stub.span", {
        executionId: "e-collector",
      });
      end();
      await service.onModuleDestroy();
      await requestReceived;

      expect(requests.length).toBeGreaterThanOrEqual(1);
      const request = requests[0];
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/traces");
      expect(request.contentType).toContain("application/json");
      expect(request.body.length).toBeGreaterThan(0);
      const payload = JSON.parse(request.body.toString("utf8"));
      const spans = payload.resourceSpans.flatMap((resourceSpan: any) =>
        resourceSpan.scopeSpans.flatMap((scopeSpan: any) => scopeSpan.spans),
      );
      expect(spans).toHaveLength(1);
      expect(spans[0].traceId).toBe(TRACE_ID);
      expect(spans[0].name).toBe("collector.stub.span");
      expect(spans[0].parentSpanId).toBeUndefined();
    } finally {
      await service.onModuleDestroy();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15000);
});
