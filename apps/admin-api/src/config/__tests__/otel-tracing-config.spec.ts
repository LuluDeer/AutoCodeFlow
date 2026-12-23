import configuration from "../configuration";

/**
 * R35 platform-otlp-options：configuration() 的 tracing 新字段映射。
 *
 * 只验证「env 文本 → 配置对象」的纯解析接线；非法值必须静默回落（不能因
 * telemetry 配置让控制面起不来）。真实 header 值绝不打印——用例里没有
 * console 输出。
 */
describe("configuration · tracing OTLP 生产化字段（R35）", () => {
  const KEYS = [
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_COMPRESSION",
    "OTEL_EXPORTER_OTLP_TIMEOUT_MS",
    "OTEL_SHUTDOWN_TIMEOUT_MS",
    "OTEL_EXPORTER_OTLP_CERTIFICATE",
    "OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE",
    "OTEL_EXPORTER_OTLP_CLIENT_KEY",
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  interface TracingConfig {
    otlpHeaders?: Record<string, string>;
    otlpCompression?: string;
    otlpTimeoutMs?: number;
    shutdownTimeoutMs?: number;
    otlpTlsCertificatePath?: string;
    otlpTlsClientCertificatePath?: string;
    otlpTlsClientKeyPath?: string;
  }

  function tracing(): TracingConfig {
    return (configuration() as { tracing: TracingConfig }).tracing;
  }

  it("默认未配置：4 项都是 undefined（与 R34 行为一致）", () => {
    const cfg = tracing();
    expect(cfg.otlpHeaders).toBeUndefined();
    expect(cfg.otlpCompression).toBeUndefined();
    expect(cfg.otlpTimeoutMs).toBeUndefined();
    expect(cfg.shutdownTimeoutMs).toBeUndefined();
    expect(cfg.otlpTlsCertificatePath).toBeUndefined();
    expect(cfg.otlpTlsClientCertificatePath).toBeUndefined();
    expect(cfg.otlpTlsClientKeyPath).toBeUndefined();
  });

  it("合法值：headers 解析、压缩归一、超时转数字", () => {
    process.env.OTEL_EXPORTER_OTLP_HEADERS =
      "Authorization=Bearer%20token-1, X-Tenant-Id = tenant-abc";
    process.env.OTEL_EXPORTER_OTLP_COMPRESSION = "GZIP";
    process.env.OTEL_EXPORTER_OTLP_TIMEOUT_MS = "1500";
    process.env.OTEL_SHUTDOWN_TIMEOUT_MS = "50";
    const cfg = tracing();
    expect(cfg.otlpHeaders).toEqual({
      Authorization: "Bearer token-1",
      "X-Tenant-Id": "tenant-abc",
    });
    expect(cfg.otlpCompression).toBe("gzip");
    expect(cfg.otlpTimeoutMs).toBe(1500);
    expect(cfg.shutdownTimeoutMs).toBe(50);
  });

  it("R36 TLS 路径：三个标准 env 只 trim 映射为配置字段，不读盘/不解析内容", () => {
    process.env.OTEL_EXPORTER_OTLP_CERTIFICATE = "  /etc/ssl/otel/ca.crt  ";
    process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE =
      "/etc/ssl/otel/client.crt";
    process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY = " /etc/ssl/otel/client.key ";
    const cfg = tracing();
    expect(cfg.otlpTlsCertificatePath).toBe("/etc/ssl/otel/ca.crt");
    expect(cfg.otlpTlsClientCertificatePath).toBe("/etc/ssl/otel/client.crt");
    expect(cfg.otlpTlsClientKeyPath).toBe("/etc/ssl/otel/client.key");
  });

  it("R36 TLS 路径：空/全空白 → undefined（= 未配置，与 R35 行为一致）", () => {
    process.env.OTEL_EXPORTER_OTLP_CERTIFICATE = "   ";
    process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE = "";
    process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY = "\t";
    const cfg = tracing();
    expect(cfg.otlpTlsCertificatePath).toBeUndefined();
    expect(cfg.otlpTlsClientCertificatePath).toBeUndefined();
    expect(cfg.otlpTlsClientKeyPath).toBeUndefined();
  });

  it("非法压缩保留给 runtime 告警；非法超时按未配置处理（不抛错）", () => {
    process.env.OTEL_EXPORTER_OTLP_COMPRESSION = "br";
    process.env.OTEL_EXPORTER_OTLP_TIMEOUT_MS = "0";
    process.env.OTEL_SHUTDOWN_TIMEOUT_MS = "soon";
    const cfg = tracing();
    // 不在配置层静默吞掉：runtime 才能对未知值告警（不含原值）并按 none 处理。
    expect(cfg.otlpCompression).toBe("br");
    expect(cfg.otlpTimeoutMs).toBeUndefined();
    expect(cfg.shutdownTimeoutMs).toBeUndefined();
  });
});
