import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { gunzipSync } from "zlib";
import { TracingService } from "../tracing.service";

const TRACE_ID = "11223344556677889900aabbccddeeff";
const HEADER_SECRET = "s3cr3t-token-123";

interface TracingOverrides {
  otlpHeaders?: Record<string, string>;
  otlpCompression?: string;
  otlpTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

function configFor(
  port: number,
  overrides: TracingOverrides = {},
): ConfigService {
  return {
    get: (key: string) => {
      switch (key) {
        case "tracing.enabled":
          return true;
        case "tracing.otlpEndpoint":
          return `http://127.0.0.1:${port}`;
        case "tracing.tracesSampler":
          return "always_on";
        case "tracing.otlpHeaders":
          return overrides.otlpHeaders;
        case "tracing.otlpCompression":
          return overrides.otlpCompression;
        case "tracing.otlpTimeoutMs":
          return overrides.otlpTimeoutMs;
        case "tracing.shutdownTimeoutMs":
          return overrides.shutdownTimeoutMs;
        default:
          return undefined;
      }
    },
  } as unknown as ConfigService;
}

interface CapturedRequest {
  method?: string;
  url?: string;
  contentType?: string;
  contentEncoding?: string;
  authorization?: string;
  tenantId?: string;
  body: Buffer;
}

interface CollectorStub {
  port: number;
  requests: CapturedRequest[];
  waitForRequest(): Promise<CapturedRequest>;
  close(): Promise<void>;
}

/** 进程内真实 HTTP 回环 collector：记录首个 /v1/traces 请求后回 200 `{}`。 */
async function startCollector(): Promise<CollectorStub> {
  const requests: CapturedRequest[] = [];
  let resolveRequest: (request: CapturedRequest) => void = () => undefined;
  const requestReceived = new Promise<CapturedRequest>((resolve) => {
    resolveRequest = resolve;
  });
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const header = (name: string): string | undefined => {
        const value = req.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      const captured: CapturedRequest = {
        method: req.method,
        url: req.url,
        contentType: header("content-type"),
        contentEncoding: header("content-encoding"),
        authorization: header("authorization"),
        tenantId: header("x-tenant-id"),
        body: Buffer.concat(chunks),
      };
      requests.push(captured);
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end("{}");
      resolveRequest(captured);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    waitForRequest: () => requestReceived,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function spansOf(body: Buffer | string): any[] {
  const payload = JSON.parse(
    typeof body === "string" ? body : body.toString("utf8"),
  );
  return payload.resourceSpans.flatMap((resourceSpan: any) =>
    resourceSpan.scopeSpans.flatMap((scopeSpan: any) => scopeSpan.spans),
  );
}

describe("OTLP/HTTP collector stub（进程内真实 HTTP 回环）", () => {
  const compressionCases: Array<[string, boolean]> = [
    ["none", false],
    ["gzip", true],
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("startSpan/end 后 onModuleDestroy flush 出 POST /v1/traces，收到该 span", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const collector = await startCollector();
    const service = new TracingService(configFor(collector.port));

    try {
      const end = service.startSpan(TRACE_ID, "collector.stub.span", {
        executionId: "e-collector",
      });
      end();
      await service.onModuleDestroy();
      const request = await collector.waitForRequest();

      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/traces");
      expect(request.contentType).toContain("application/json");
      // 默认（无 compression 配置）不发 Content-Encoding，body 是明文 JSON。
      expect(request.contentEncoding).toBeUndefined();
      expect(request.body.length).toBeGreaterThan(0);
      const spans = spansOf(request.body);
      expect(spans).toHaveLength(1);
      expect(spans[0].traceId).toBe(TRACE_ID);
      expect(spans[0].name).toBe("collector.stub.span");
      expect(spans[0].parentSpanId).toBeUndefined();
    } finally {
      await service.onModuleDestroy();
      await collector.close();
    }
  }, 15000);

  it("headers 原值到达 collector；Logger 全部调用参数都不含 secret；新超时配置可透传", async () => {
    const logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const collector = await startCollector();
    const service = new TracingService(
      configFor(collector.port, {
        otlpHeaders: {
          Authorization: `Bearer ${HEADER_SECRET}`,
          "X-Tenant-Id": "tenant-abc",
        },
        otlpTimeoutMs: 5000,
        shutdownTimeoutMs: 2000,
      }),
    );

    try {
      const end = service.startSpan(TRACE_ID, "collector.headers.span", {
        executionId: "e-headers",
      });
      end();
      await service.onModuleDestroy();
      const request = await collector.waitForRequest();

      expect(request.authorization).toBe(`Bearer ${HEADER_SECRET}`);
      expect(request.tenantId).toBe("tenant-abc");
      const logged = JSON.stringify([
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
      ]);
      expect(logged).not.toContain(HEADER_SECRET);
      expect(logged).not.toContain("tenant-abc");
      const spans = spansOf(request.body);
      expect(spans).toHaveLength(1);
      expect(spans[0].name).toBe("collector.headers.span");
      expect(spans[0].traceId).toBe(TRACE_ID);
    } finally {
      await service.onModuleDestroy();
      await collector.close();
    }
  }, 15000);

  it.each(compressionCases)(
    "compression=%s：压缩头与 body 形态正确，payload 仍可解析到该 span",
    async (compression, gzip) => {
      jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
      const collector = await startCollector();
      const service = new TracingService(
        configFor(collector.port, { otlpCompression: compression }),
      );

      try {
        const end = service.startSpan(
          TRACE_ID,
          `collector.${compression}.span`,
        );
        end();
        await service.onModuleDestroy();
        const request = await collector.waitForRequest();

        if (gzip) {
          expect(request.contentEncoding).toBe("gzip");
          expect(request.body.subarray(0, 2)).toEqual(
            Buffer.from([0x1f, 0x8b]),
          );
          const spans = spansOf(gunzipSync(request.body));
          expect(spans).toHaveLength(1);
          expect(spans[0].name).toBe("collector.gzip.span");
          expect(spans[0].traceId).toBe(TRACE_ID);
        } else {
          expect(request.contentEncoding).toBeUndefined();
          const spans = spansOf(request.body);
          expect(spans).toHaveLength(1);
          expect(spans[0].name).toBe("collector.none.span");
          expect(spans[0].traceId).toBe(TRACE_ID);
        }
      } finally {
        await service.onModuleDestroy();
        await collector.close();
      }
    },
    15000,
  );
});
