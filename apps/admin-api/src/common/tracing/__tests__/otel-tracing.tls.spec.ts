import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import {
  OTEL_TLS_CERTIFICATE_ENV,
  OTEL_TLS_CLIENT_CERTIFICATE_ENV,
  OTEL_TLS_CLIENT_KEY_ENV,
  resolveOtlpTlsMaterial,
} from "../otel-tracing.tls";
import {
  createTlsFixture,
  opensslAvailable,
  type TlsFixture,
} from "./otel-tracing-tls-fixtures";

const describeWithOpenssl = opensslAvailable() ? describe : describe.skip;

describe("resolveOtlpTlsMaterial 纯逻辑（无 openssl 也可跑）", () => {
  it("未配置任何路径（含空白）：configured=false、零读取、零告警", () => {
    const reader = jest.fn(() => {
      throw new Error("未配置路径时不应该读文件");
    });
    expect(resolveOtlpTlsMaterial({}, reader)).toEqual({
      configured: false,
      material: {},
      warnings: [],
    });
    expect(
      resolveOtlpTlsMaterial(
        {
          certificatePath: "   ",
          clientCertificatePath: "",
          clientKeyPath: undefined,
        },
        reader,
      ),
    ).toEqual({ configured: false, material: {}, warnings: [] });
    expect(reader).not.toHaveBeenCalled();
  });

  it("只配 client cert 或只配 client key：告警并忽略，不读盘、不启用半套 mTLS", () => {
    const reader = jest.fn(() => "should-not-read");
    const certOnly = resolveOtlpTlsMaterial(
      { clientCertificatePath: "/tmp/only-cert.pem" },
      reader,
    );
    expect(certOnly.configured).toBe(true);
    expect(certOnly.material).toEqual({});
    expect(certOnly.warnings).toHaveLength(1);
    expect(certOnly.warnings[0]).toContain(OTEL_TLS_CLIENT_CERTIFICATE_ENV);
    expect(certOnly.warnings[0]).toContain(OTEL_TLS_CLIENT_KEY_ENV);
    expect(certOnly.warnings[0]).toContain("必须成对");
    expect(certOnly.warnings[0]).toContain(
      "缺少 OTEL_EXPORTER_OTLP_CLIENT_KEY",
    );

    const keyOnly = resolveOtlpTlsMaterial(
      { clientKeyPath: "/tmp/only-key.pem" },
      reader,
    );
    expect(keyOnly.configured).toBe(true);
    expect(keyOnly.material).toEqual({});
    expect(keyOnly.warnings).toHaveLength(1);
    expect(keyOnly.warnings[0]).toContain(
      "缺少 OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE",
    );
    expect(reader).not.toHaveBeenCalled();
  });

  it("读失败告警只含 env 名/路径/errno，不含任何文件内容或 PEM 标记", () => {
    const r = resolveOtlpTlsMaterial({
      certificatePath: "/definitely/missing/otlp-ca.pem",
    });
    expect(r.configured).toBe(true);
    expect(r.material).toEqual({});
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain(OTEL_TLS_CERTIFICATE_ENV);
    expect(r.warnings[0]).toContain("读取失败");
    expect(r.warnings[0]).toContain("ENOENT");
    expect(r.warnings[0]).toContain("/definitely/missing/otlp-ca.pem");
    expect(r.warnings[0]).not.toContain("BEGIN");
    expect(r.warnings[0]).not.toContain("PRIVATE KEY");
  });

  it("空文件/非 PEM：明确告警并丢弃该材料（不抛、不阻断）", () => {
    const empty = resolveOtlpTlsMaterial(
      { certificatePath: "/virtual/empty.pem" },
      () => "  \n",
    );
    expect(empty.material).toEqual({});
    expect(empty.warnings[0]).toContain("为空");
    expect(empty.warnings[0]).toContain(OTEL_TLS_CERTIFICATE_ENV);

    const garbage = resolveOtlpTlsMaterial(
      { certificatePath: "/virtual/garbage.pem" },
      () => "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
    );
    expect(garbage.material).toEqual({});
    expect(garbage.warnings[0]).toContain("不是有效 PEM 证书");
    // 告警文案不回显输入内容。
    expect(garbage.warnings[0]).not.toContain("AAAA");
    expect(garbage.warnings[0]).not.toContain("BEGIN CERTIFICATE");
  });
});

describeWithOpenssl(
  "resolveOtlpTlsMaterial 真实 PEM 校验（openssl 夹具）",
  () => {
    let fixture: TlsFixture;

    beforeAll(() => {
      fixture = createTlsFixture();
    });

    afterAll(() => {
      fixture.cleanup();
    });

    it("CA：路径 trim 后读 UTF-8 原文进 material.ca；仅 CA 时只读一个文件", () => {
      const reader = jest.fn((filePath: string) =>
        readFileSync(filePath, "utf8"),
      );
      const r = resolveOtlpTlsMaterial(
        { certificatePath: `  ${fixture.caCertPath}  ` },
        reader,
      );
      expect(r.configured).toBe(true);
      expect(r.warnings).toEqual([]);
      expect(r.material).toEqual({ ca: fixture.caCert });
      expect(reader).toHaveBeenCalledTimes(1);
      expect(reader).toHaveBeenCalledWith(fixture.caCertPath);
    });

    it("client cert/key 成对：cert/key 原样进入 material；CA 可同时配置", () => {
      const r = resolveOtlpTlsMaterial({
        certificatePath: fixture.caCertPath,
        clientCertificatePath: fixture.clientCertPath,
        clientKeyPath: fixture.clientKeyPath,
      });
      expect(r.warnings).toEqual([]);
      expect(r.material).toEqual({
        ca: fixture.caCert,
        cert: fixture.clientCert,
        key: fixture.clientKey,
      });
    });

    it("CA 文件不存在 / 不是证书 / 为空：告警、不传 ca、不抛", () => {
      const missing = resolveOtlpTlsMaterial({
        certificatePath: join(fixture.dir, "no-such-ca.pem"),
      });
      expect(missing.material).toEqual({});
      expect(missing.warnings[0]).toContain("读取失败");
      expect(missing.warnings[0]).toContain("ENOENT");

      const badPath = join(fixture.dir, "bad-ca.pem");
      writeFileSync(badPath, "this is not a certificate\n");
      const bad = resolveOtlpTlsMaterial({ certificatePath: badPath });
      expect(bad.material).toEqual({});
      expect(bad.warnings[0]).toContain("不是有效 PEM 证书");
      expect(bad.warnings[0]).not.toContain("this is not a certificate");

      const emptyPath = join(fixture.dir, "empty-ca.pem");
      writeFileSync(emptyPath, " \n");
      const empty = resolveOtlpTlsMaterial({ certificatePath: emptyPath });
      expect(empty.material).toEqual({});
      expect(empty.warnings[0]).toContain("为空");
    });

    it("client cert/key 任一读失败：两者都不传；告警不含私钥/证书内容", () => {
      const certMissing = resolveOtlpTlsMaterial({
        clientCertificatePath: join(fixture.dir, "missing-client.crt"),
        clientKeyPath: fixture.clientKeyPath,
      });
      expect(certMissing.material).toEqual({});
      expect(certMissing.warnings[0]).toContain(
        OTEL_TLS_CLIENT_CERTIFICATE_ENV,
      );
      expect(certMissing.warnings[0]).toContain("读取失败");

      const keyMissing = resolveOtlpTlsMaterial({
        clientCertificatePath: fixture.clientCertPath,
        clientKeyPath: join(fixture.dir, "missing-client.key"),
      });
      expect(keyMissing.material).toEqual({});
      expect(keyMissing.warnings[0]).toContain(OTEL_TLS_CLIENT_KEY_ENV);
      expect(keyMissing.warnings[0]).toContain("读取失败");

      const logged = JSON.stringify([
        certMissing.warnings,
        keyMissing.warnings,
      ]);
      expect(logged).not.toContain("BEGIN");
      expect(logged).not.toContain("PRIVATE KEY");
      expect(logged).not.toContain(fixture.clientKey.split("\n")[1]);
    });

    it("证书/私钥不匹配：告警并丢弃两者（不启用半套 mTLS）", () => {
      const r = resolveOtlpTlsMaterial({
        clientCertificatePath: fixture.clientCertPath,
        clientKeyPath: fixture.serverKeyPath,
      });
      expect(r.material).toEqual({});
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain("不匹配");
      expect(r.warnings[0]).toContain(OTEL_TLS_CLIENT_CERTIFICATE_ENV);
      expect(r.warnings[0]).toContain(OTEL_TLS_CLIENT_KEY_ENV);
      expect(r.warnings[0]).not.toContain("BEGIN");
    });

    it("客户端证书/私钥文件不是有效 PEM：分别告警并丢弃整对", () => {
      const badCertPath = join(fixture.dir, "bad-client.crt");
      writeFileSync(badCertPath, "not a client cert\n");
      const badCert = resolveOtlpTlsMaterial({
        clientCertificatePath: badCertPath,
        clientKeyPath: fixture.clientKeyPath,
      });
      expect(badCert.material).toEqual({});
      expect(badCert.warnings[0]).toContain("不是有效 PEM 证书");
      expect(badCert.warnings[0]).not.toContain("not a client cert");

      const badKeyPath = join(fixture.dir, "bad-client.key");
      writeFileSync(badKeyPath, "not a private key\n");
      const badKey = resolveOtlpTlsMaterial({
        clientCertificatePath: fixture.clientCertPath,
        clientKeyPath: badKeyPath,
      });
      expect(badKey.material).toEqual({});
      expect(badKey.warnings[0]).toContain("不是有效 PEM 私钥");
      expect(badKey.warnings[0]).not.toContain("not a private key");
    });
  },
);
