import { createServer, type Server } from "https";
import type { AddressInfo } from "net";
import type { TLSSocket } from "tls";
import { createOtelTracingRuntime } from "../otel-tracing.runtime";
import {
  createTlsFixture,
  opensslAvailable,
  type TlsFixture,
} from "./otel-tracing-tls-fixtures";

/**
 * R36 platform-otlp-tls：真实 HTTPS 回环（Node https server + openssl 自签
 * CA/server/client 证书）。验证：
 * - 不带 CA → 对自签 server 握手失败，无 OTLP POST；
 * - 带 CA（httpAgentOptions.ca）→ 握手成功，收到 /v1/traces span；
 * - mTLS（server requestCert + rejectUnauthorized）带 client cert/key → 成功；
 * - mTLS 无客户端证书 → 失败；
 * - 只配 client cert（缺 key）→ 告警 + 不启用半套 mTLS → 失败。
 */
const TRACE_ID = "11223344556677889900aabbccddeeff";
const describeWithOpenssl = opensslAvailable() ? describe : describe.skip;

interface CapturedRequest {
  method?: string;
  url?: string;
  body: Buffer;
  clientAuthorized?: boolean;
}

interface HttpsCollector {
  port: number;
  requests: CapturedRequest[];
  tlsClientErrors: number;
  waitForRequest(timeoutMs?: number): Promise<CapturedRequest>;
  close(): Promise<void>;
}

interface HttpsCollectorOptions {
  cert: string;
  key: string;
  ca?: string;
  requestCert?: boolean;
  rejectUnauthorized?: boolean;
}

async function startHttpsCollector(
  options: HttpsCollectorOptions,
): Promise<HttpsCollector> {
  const requests: CapturedRequest[] = [];
  let tlsClientErrors = 0;
  const waiters: Array<(request: CapturedRequest) => void> = [];
  const server: Server = createServer(
    {
      cert: options.cert,
      key: options.key,
      ca: options.ca,
      requestCert: options.requestCert ?? false,
      rejectUnauthorized: options.rejectUnauthorized ?? false,
    },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const captured: CapturedRequest = {
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks),
          clientAuthorized: (req.socket as TLSSocket).authorized,
        };
        requests.push(captured);
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end("{}");
        for (const waiter of waiters.splice(0)) waiter(captured);
      });
    },
  );
  server.on("tlsClientError", () => {
    tlsClientErrors++;
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    get tlsClientErrors() {
      return tlsClientErrors;
    },
    waitForRequest(timeoutMs = 5000): Promise<CapturedRequest> {
      if (requests.length > 0) return Promise.resolve(requests[0]);
      return new Promise<CapturedRequest>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(new Error(`HTTPS collector 未在 ${timeoutMs}ms 内收到请求`)),
          timeoutMs,
        );
        waiters.push((request) => {
          clearTimeout(timer);
          resolve(request);
        });
      });
    },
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

function errorText(value: unknown): string {
  if (value instanceof Error) return value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 断言 forceFlush 失败并返回错误文本（不能静默成功）。 */
async function captureFlushFailure(
  runtime: ReturnType<typeof createOtelTracingRuntime>,
): Promise<string> {
  let failure: unknown;
  try {
    await runtime.forceFlush();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeDefined();
  const text = errorText(failure);
  expect(text).not.toContain("BEGIN");
  expect(text).not.toContain("PRIVATE KEY");
  return text;
}

describeWithOpenssl("OTLP/HTTP over HTTPS 真回环（openssl 自签证书）", () => {
  let fixture: TlsFixture;

  beforeAll(() => {
    fixture = createTlsFixture();
  });

  afterAll(() => {
    fixture.cleanup();
  });

  it("不带 CA：对自签 server 握手失败、无 OTLP POST（默认 TLS 校验仍在）", async () => {
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
    });
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 1000,
      shutdownTimeoutMs: 1000,
    });
    try {
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.untrusted",
        })
        .end();
      const text = await captureFlushFailure(runtime);
      expect(text).toMatch(
        /UNABLE_TO_VERIFY|SELF_SIGNED|self-signed|unable to verify|unable to get local issuer/i,
      );
      expect(collector.requests).toHaveLength(0);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
    }
  }, 15000);

  it("带 CA（tlsCertificatePath → httpAgentOptions.ca）：握手成功并收到该 span", async () => {
    const warnings: string[] = [];
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
    });
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 2000,
      shutdownTimeoutMs: 2000,
      tlsCertificatePath: fixture.caCertPath,
      onWarning: (message) => warnings.push(message),
    });
    try {
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.ca.trusted",
          attributes: { executionId: "e-tls-ca" },
        })
        .end();
      await runtime.forceFlush();
      const request = await collector.waitForRequest();
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/traces");
      const spans = spansOf(request.body);
      expect(spans).toHaveLength(1);
      expect(spans[0].traceId).toBe(TRACE_ID);
      expect(spans[0].name).toBe("tls.ca.trusted");
      expect(warnings).toEqual([]);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
    }
  }, 15000);

  it("mTLS：server requestCert + client cert/key → 成功（server 确认客户端已授权）", async () => {
    const warnings: string[] = [];
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
      ca: fixture.caCert,
      requestCert: true,
      rejectUnauthorized: true,
    });
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 2000,
      shutdownTimeoutMs: 2000,
      tlsCertificatePath: fixture.caCertPath,
      tlsClientCertificatePath: fixture.clientCertPath,
      tlsClientKeyPath: fixture.clientKeyPath,
      onWarning: (message) => warnings.push(message),
    });
    try {
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.mtls.ok",
        })
        .end();
      await runtime.forceFlush();
      const request = await collector.waitForRequest();
      expect(request.url).toBe("/v1/traces");
      expect(request.clientAuthorized).toBe(true);
      const spans = spansOf(request.body);
      expect(spans[0].traceId).toBe(TRACE_ID);
      expect(spans[0].name).toBe("tls.mtls.ok");
      expect(warnings).toEqual([]);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
    }
  }, 15000);

  it("mTLS 无客户端证书：被 server 拒绝、无 OTLP POST", async () => {
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
      ca: fixture.caCert,
      requestCert: true,
      rejectUnauthorized: true,
    });
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 1000,
      shutdownTimeoutMs: 1000,
      tlsCertificatePath: fixture.caCertPath,
    });
    try {
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.mtls.missing-client",
        })
        .end();
      const text = await captureFlushFailure(runtime);
      expect(text).toMatch(/certificate required|alert/i);
      expect(collector.requests).toHaveLength(0);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
    }
  }, 15000);

  it("只配 client cert 缺 key：告警 + 不启用半套 mTLS（server 仍拒绝）", async () => {
    const warnings: string[] = [];
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
      ca: fixture.caCert,
      requestCert: true,
      rejectUnauthorized: true,
    });
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 1000,
      shutdownTimeoutMs: 1000,
      tlsCertificatePath: fixture.caCertPath,
      tlsClientCertificatePath: fixture.clientCertPath,
      onWarning: (message) => warnings.push(message),
    });
    try {
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("必须成对");
      expect(warnings[0]).not.toContain("BEGIN");
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.mtls.half",
        })
        .end();
      const text = await captureFlushFailure(runtime);
      expect(text).toMatch(/certificate required|alert/i);
      expect(collector.requests).toHaveLength(0);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
    }
  }, 15000);

  it("材料读失败时仍显式传 httpAgentOptions：覆盖 exporter SDK 自读 env 的 fallback，不绕过成对校验", async () => {
    // 模拟「env 里有一套合法 client cert/key，但本服务解析出的路径有一项读失败」：
    // 若我们不显式传 httpAgentOptions，exporter 0.302 会自己读 env 并用上这整套
    // mTLS 材料，绕过 resolveOtlpTlsMaterial 的 fail-safe。
    const savedCert = process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE;
    const savedKey = process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY;
    process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE = fixture.clientCertPath;
    process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY = fixture.clientKeyPath;
    const collector = await startHttpsCollector({
      cert: fixture.serverCert,
      key: fixture.serverKey,
      ca: fixture.caCert,
      requestCert: true,
      rejectUnauthorized: true,
    });
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: `https://127.0.0.1:${collector.port}`,
      serviceName: "admin-api-test",
      sampler: "always_on",
      timeoutMillis: 1000,
      shutdownTimeoutMs: 1000,
      tlsCertificatePath: fixture.caCertPath,
      tlsClientCertificatePath: fixture.clientCertPath,
      tlsClientKeyPath: `${fixture.dir}/missing-client.key`,
      onWarning: (message) => warnings.push(message),
    });
    try {
      expect(warnings.some((message) => message.includes("读取失败"))).toBe(
        true,
      );
      runtime
        .startSpan({
          traceId: TRACE_ID,
          parentSpanId: null,
          name: "tls.mtls.env-fallback",
        })
        .end();
      const text = await captureFlushFailure(runtime);
      expect(text).toMatch(/certificate required|alert/i);
      expect(collector.requests).toHaveLength(0);
    } finally {
      await runtime.shutdown().catch(() => undefined);
      await collector.close();
      if (savedCert === undefined) {
        delete process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE;
      } else {
        process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE = savedCert;
      }
      if (savedKey === undefined) {
        delete process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY;
      } else {
        process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY = savedKey;
      }
    }
  }, 15000);

  it("http:// endpoint + TLS 路径：告警说明不生效；读失败只告警不阻断 runtime 创建", async () => {
    const httpWarnings: string[] = [];
    const httpRuntime = createOtelTracingRuntime({
      endpoint: "http://127.0.0.1:9",
      serviceName: "admin-api-test",
      sampler: "always_on",
      tlsCertificatePath: fixture.caCertPath,
      onWarning: (message) => httpWarnings.push(message),
    });
    try {
      expect(httpWarnings).toHaveLength(1);
      expect(httpWarnings[0]).toContain("不是 https://");
    } finally {
      await httpRuntime.shutdown().catch(() => undefined);
    }

    const failedWarnings: string[] = [];
    const failedRuntime = createOtelTracingRuntime({
      endpoint: "https://127.0.0.1:9",
      serviceName: "admin-api-test",
      sampler: "always_on",
      tlsCertificatePath: `${fixture.dir}/missing-ca.pem`,
      onWarning: (message) => failedWarnings.push(message),
    });
    try {
      expect(failedWarnings).toHaveLength(1);
      expect(failedWarnings[0]).toContain("OTEL_EXPORTER_OTLP_CERTIFICATE");
      expect(failedWarnings[0]).toContain("读取失败");
      expect(failedWarnings[0]).not.toContain("BEGIN");
    } finally {
      await failedRuntime.shutdown().catch(() => undefined);
    }
  }, 15000);
});
