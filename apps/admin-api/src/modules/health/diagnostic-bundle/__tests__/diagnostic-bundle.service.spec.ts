// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1005 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createSign, generateKeyPairSync } from "node:crypto";
import { BadRequestException, HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { DataSource } from "typeorm";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { ControlPlaneDoctorService } from "../../doctor.service";
import type { HealthService } from "../../health.service";
import {
  DiagnosticAliasRedactor,
  computeBundleSha256,
  sha256Hex,
} from "../diagnostic-alias-redactor.util";
import { DiagnosticBundleController } from "../diagnostic-bundle.controller";
import {
  DIAGNOSTIC_BUNDLE_AUDIT_RESOURCE,
  DIAGNOSTIC_BUNDLE_EXPORT_AUDIT_ACTION,
  DiagnosticBundleService,
} from "../diagnostic-bundle.service";
import { DIAGNOSTIC_BUNDLE_FORMAT } from "../dto/diagnostic-bundle.dto";
import { validateEgressProxyConfig } from "../egress-proxy-validator.util";

// ── Minimal ASN.1 DER helper to mint genuine self-signed X.509 PEM certs in-process ──

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([tag]),
    derLength(content.length),
    content,
  ]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(value: number): Buffer {
  const bytes: number[] = [];
  let n = value;
  do {
    bytes.unshift(n & 0xff);
    n >>= 8;
  } while (n > 0);
  if (bytes[0] & 0x80) bytes.unshift(0x00);
  return derTag(0x02, Buffer.from(bytes));
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let v = parts[i];
    const enc: number[] = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      enc.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yy = String(date.getUTCFullYear()).slice(-2);
  const s = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, "ascii"));
}

function derBitString(data: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), data]));
}

function derRdnCn(cn: string): Buffer {
  return derSeq(
    derSet(derSeq(derOid("2.5.4.3"), derTag(0x0c, Buffer.from(cn, "utf8")))),
  );
}

function mintSelfSignedCertPem(options: {
  cn: string;
  notBefore: Date;
  notAfter: Date;
  isCa: boolean;
}): { certPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const privateKeyPem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();

  // ecdsa-with-SHA256 = 1.2.840.10045.4.3.2
  const sigAlg = derSeq(derOid("1.2.840.10045.4.3.2"));
  const name = derRdnCn(options.cn);

  // BasicConstraints (2.5.29.19): SEQUENCE { cA BOOLEAN TRUE } or empty SEQUENCE
  const bcValue = options.isCa
    ? derSeq(derTag(0x01, Buffer.from([0xff])))
    : derSeq();
  const bcExt = derSeq(
    derOid("2.5.29.19"),
    derTag(0x01, Buffer.from([0xff])), // critical = TRUE
    derTag(0x04, bcValue),
  );
  const extensions = derTag(0xa3, derSeq(bcExt));

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(1001),
    sigAlg,
    name,
    derSeq(derUtcTime(options.notBefore), derUtcTime(options.notAfter)),
    name,
    spkiDer,
    extensions,
  );

  const signer = createSign("SHA256");
  signer.update(tbs);
  signer.end();
  const signature = signer.sign(privateKey);

  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  const b64 =
    certDer
      .toString("base64")
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`,
    privateKeyPem,
  };
}

// ── Test Suite ────────────────────────────────────────────────────────────────

describe("DiagnosticAliasRedactor", () => {
  it("assigns deterministic cross-file consistent aliases and never leaks raw values or mappings", () => {
    const redactor = new DiagnosticAliasRedactor();
    redactor.registerSecret("DbP@ssw0rd_Prod_99!").registerHost("redis-master");

    const fileA = redactor.redactValue({
      summary:
        "DB postgres://acf_app:DbP@ssw0rd_Prod_99!@pg-prod-01.corp.internal:5432/prod failed; alert oncall@acme.corp from 10.24.8.15",
      tokenLeak: "Authorization: Bearer sk-proj-CrossFileToken99887766",
    });

    const fileB = redactor.redactValue({
      database: { host: "PG-PROD-01.CORP.INTERNAL", port: 5432 },
      redis: { host: "redis-master", port: 6379 },
      executorAddress: "http://[::ffff:10.24.8.15]:4001/health",
      contact: "ONCALL@ACME.CORP",
      error:
        "Upstream redis-master refused connection; retry with Bearer sk-proj-CrossFileToken99887766 and DbP@ssw0rd_Prod_99!",
    });

    const serialized = JSON.stringify({ fileA, fileB });

    // Zero raw sensitive material anywhere.
    expect(serialized).not.toContain("DbP@ssw0rd_Prod_99!");
    expect(serialized).not.toContain("acf_app");
    expect(serialized).not.toContain("sk-proj-CrossFileToken99887766");
    expect(serialized).not.toContain("10.24.8.15");
    expect(serialized).not.toContain("pg-prod-01.corp.internal");
    expect(serialized).not.toContain("PG-PROD-01.CORP.INTERNAL");
    expect(serialized).not.toContain("redis-master");
    expect(serialized).not.toContain("oncall@acme.corp");
    expect(serialized).not.toContain("ONCALL@ACME.CORP");

    // Cross-file alias correlation preserved!
    expect(fileA.summary).toContain("[SECRET_01]");
    expect(fileA.summary).toContain("[HOST_01]:5432");
    expect(fileA.summary).toContain("[EMAIL_01]");
    expect(fileA.summary).toContain("[IP_01]");
    expect(fileA.tokenLeak).toBe("Authorization: Bearer [SECRET_02]");

    expect(fileB.database.host).toBe("[HOST_01]");
    expect(fileB.redis.host).toBe("[HOST_02]");
    expect(fileB.executorAddress).toBe("http://[IP_01]:4001/health");
    expect(fileB.contact).toBe("[EMAIL_01]");
    expect(fileB.error).toContain("[HOST_02]");
    expect(fileB.error).toContain("Bearer [SECRET_02]");
    expect(fileB.error).toContain("[SECRET_01]");

    // Stats expose counts ONLY (never raw mapping values).
    const stats = redactor.getRedactionStats();
    expect(stats).toEqual({
      secretsAliased: 2,
      ipsAliased: 1,
      hostsAliased: 2,
      emailsAliased: 1,
    });
    expect(Object.keys(stats).sort()).toEqual([
      "emailsAliased",
      "hostsAliased",
      "ipsAliased",
      "secretsAliased",
    ]);
    expect(JSON.stringify(redactor)).toBe(JSON.stringify(stats));
  });

  it("is idempotent and preserves benign diagnostic identifiers, filenames, UUIDs, and digests", () => {
    const redactor = new DiagnosticAliasRedactor();
    const input = {
      file: "doctor-report.json",
      action: "health.diagnostic_bundle.export",
      configKey: "ai.providers",
      id: "550e8400-e29b-41d4-a716-446655440000",
      version: "v2.4.1.0",
      timestamp: "2026-12-27T05:00:00.000Z",
      sha256: "a".repeat(64),
      configFingerprint: "0123456789abcdef",
      note: "Contact admin@corp.internal on 10.0.1.5",
    };

    const first = redactor.redactValue(input);
    const statsAfterFirst = redactor.getRedactionStats();
    const second = redactor.redactValue(first);
    const statsAfterSecond = redactor.getRedactionStats();

    expect(first.file).toBe("doctor-report.json");
    expect(first.action).toBe("health.diagnostic_bundle.export");
    expect(first.configKey).toBe("ai.providers");
    expect(first.id).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(first.version).toBe("v2.4.1.0");
    expect(first.timestamp).toBe("2026-12-27T05:00:00.000Z");
    expect(first.sha256).toBe("a".repeat(64));
    expect(first.configFingerprint).toBe("0123456789abcdef");
    expect(first.note).toBe("Contact [EMAIL_01] on [IP_01]");

    expect(second).toEqual(first);
    expect(statsAfterSecond).toEqual(statsAfterFirst);
  });

  it("handles PEM private keys, circular references, and URL-encoded registered secrets", () => {
    const redactor = new DiagnosticAliasRedactor();
    redactor.registerSecret("p@ss/word+99");

    const circular: Record<string, unknown> = {
      msg: "encoded=p%40ss%2Fword%2B99 raw=p@ss/word+99",
      pem: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----",
    };
    circular.self = circular;

    const out = redactor.redactValue(circular);
    expect(out.msg).toBe("encoded=[SECRET_01] raw=[SECRET_01]");
    expect(out.pem).toBe("[SECRET_02]");
    expect(out.self).toBe("[CIRCULAR]");
    expect(JSON.stringify(out)).not.toContain("p@ss/word+99");
    expect(JSON.stringify(out)).not.toContain("MIIEvQIBADAN");
  });
});

describe("DiagnosticBundleService.exportBundle", () => {
  function createRichMocks() {
    const configMap: Record<string, unknown> = {
      "app.nodeEnv": "production",
      "app.logLevel": "info",
      "app.trustProxy": true,
      "app.hostname": "control-plane-01.corp.internal",
      "secrets.key":
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "database.host": "pg-prod-01.corp.internal",
      "database.port": 5432,
      "database.poolSize": 20,
      "database.password": "SuperSecretDbPass!2026",
      "database.synchronize": false,
      "database.slowQueryMs": 1000,
      "database.readReplicaUrl":
        "postgres://ro_user:ReplicaSecret#88@pg-ro-02.corp.internal:5432/prod",
      "redis.host": "redis-prod-01.corp.internal",
      "redis.port": 6379,
      "redis.db": 0,
      "redis.password": "RedisUltraSecret!77",
      "redis.tls": true,
      "redis.tlsRejectUnauthorized": true,
      "ai.provider": "openai",
      "ai.openaiApiKey": "sk-proj-OpenAiMasterSecretKey123456",
      "ai.openaiModel": "gpt-4o-mini",
      "ai.qwenBaseUrl": "https://llm.corp.internal:8443/v1",
      "ai.ollamaHost": "http://10.24.8.15:11434",
      "ai.allowPrivateNetwork": true,
      "notification.allowPrivateNetwork": false,
      "cors.allowedOrigins": ["https://console.corp.internal"],
    };

    const configService = {
      get: jest.fn((key: string) => configMap[key]),
    } as unknown as ConfigService;

    const doctorService = {
      runDoctor: jest.fn().mockResolvedValue({
        generatedAt: "2026-12-27T05:00:00.000Z",
        overallState: "problem",
        readOnly: true,
        configFingerprint: "1122334455667788",
        checksExecuted: ["infra", "mcp"],
        counts: { total: 2, ok: 1, warn: 0, problem: 1, unknown: 0 },
        checks: [
          {
            id: "infra",
            title: "Infra",
            state: "warn",
            summary:
              "Executor 10.24.8.15 slow against pg-prod-01.corp.internal:5432; notify sre@acme.corp",
            durationMs: 12,
            metrics: { primaryDbHost: "pg-prod-01.corp.internal" },
          },
          {
            id: "mcp",
            title: "MCP",
            state: "problem",
            summary:
              "MCP server https://mcp.corp.internal/sse rejected Bearer sk-proj-OpenAiMasterSecretKey123456",
            durationMs: 18,
            metrics: { unhealthyEnabledCount: 1 },
          },
        ],
        summaryMarkdown:
          "## Doctor\n- DB pg-prod-01.corp.internal failed for sre@acme.corp",
      }),
    } as unknown as ControlPlaneDoctorService;

    const healthService = {
      checkDatabase: jest.fn().mockResolvedValue({
        status: "healthy",
        details: "Connected to pg-prod-01.corp.internal:5432",
      }),
      checkRedis: jest.fn().mockResolvedValue({
        status: "healthy",
        details: "PONG from redis-prod-01.corp.internal:6379",
      }),
      checkQueue: jest.fn().mockResolvedValue({
        status: "healthy",
        size: 3,
      }),
      checkExecutors: jest.fn().mockResolvedValue({
        status: "degraded",
        onlineCount: 1,
        totalCount: 2,
        details: "10.24.8.15 offline",
      }),
      checkTasks: jest.fn().mockResolvedValue({
        status: "healthy",
        activeCount: 10,
        totalCount: 15,
        runningCount: 1,
      }),
      checkScheduler: jest.fn().mockResolvedValue({ status: "healthy" }),
      checkDisk: jest.fn().mockResolvedValue({
        status: "healthy",
        usedPercent: 42,
      }),
      checkMemory: jest.fn().mockReturnValue({
        status: "healthy",
        heapUsedPercent: 35,
      }),
    } as unknown as HealthService;

    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (
          sql.includes('FROM "system_configs"') &&
          sql.includes("safePreview")
        ) {
          return [
            {
              key: "ai.openaiApiKey",
              isSecret: true,
              configured: true,
              safePreview: null,
            },
            {
              key: "ai.qwenBaseUrl",
              isSecret: false,
              configured: true,
              safePreview: "https://llm.corp.internal:8443/v1",
            },
          ];
        }
        if (sql.includes('FROM "system_configs"')) {
          return [
            { key: "ai.provider", value: "openai", isSecret: false },
            {
              key: "ai.providers",
              value: JSON.stringify([
                {
                  id: "corp-llm",
                  transport: "openai-compatible",
                  enabled: true,
                  baseUrl: "https://llm.corp.internal:8443/v1",
                  model: "qwen-max",
                },
              ]),
              isSecret: false,
            },
          ];
        }
        if (sql.includes('FROM "executors"')) {
          return [
            {
              id: "550e8400-e29b-41d4-a716-446655440001",
              appName: "worker-gpu",
              address: "http://10.24.8.15:4001",
              status: "offline",
              offlineReason: "stale_timeout",
              dispatchMode: "push",
              groupName: "gpu-pool",
              runningTaskCount: 0,
              maxConcurrentTasks: 4,
              deadLetterCount: 2,
              cpuUsage: 12.5,
              memUsage: 48.2,
              diskUsage: 33.1,
              lastHeartbeat: new Date("2026-12-27T04:55:00.000Z"),
            },
          ];
        }
        if (sql.includes('FROM "task_executions"')) {
          return [
            { status: "success", count: 42 },
            { status: "failed", count: 3 },
          ];
        }
        if (sql.includes('FROM "ai_provider_key_states"')) {
          return [
            {
              providerId: "corp-llm",
              keyFingerprint: "abcdef0123456789",
              cooldownUntil: null,
              consecutiveFailures: 0,
            },
          ];
        }
        if (sql.includes('FROM "mcp_client_servers"')) {
          return [
            {
              id: "550e8400-e29b-41d4-a716-446655440099",
              name: "corp-git-mcp",
              enabled: true,
              allowPrivateNetwork: true,
              status: "error",
              lastError:
                "401 Unauthorized from https://mcp.corp.internal/sse using SuperSecretDbPass!2026; owner sre@acme.corp; custom=ExtraSecretToken42",
              credentialId: "cred-1",
            },
          ];
        }
        return [];
      }),
    } as unknown as DataSource;

    const auditService = {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    return {
      configService,
      doctorService,
      healthService,
      dataSource,
      auditService,
    };
  }

  it("exports 5-file archive with cross-file consistent aliases, zero leakage, valid SHA-256 manifest, and metadata-only audit", async () => {
    const mocks = createRichMocks();
    const service = new DiagnosticBundleService(
      mocks.doctorService,
      mocks.healthService,
      mocks.dataSource,
      mocks.configService,
      mocks.auditService,
    );

    const archive = await service.exportBundle(
      {
        maxItemsPerSection: 50,
        extraRedactSecrets: ["ExtraSecretToken42"],
      },
      { id: 7, username: "admin" },
    );

    expect(archive.format).toBe(DIAGNOSTIC_BUNDLE_FORMAT);
    expect(archive.files.map((f) => f.path)).toEqual([
      "doctor-report.json",
      "config-shape.json",
      "queue-executors-snapshot.json",
      "provider-mcp-health.json",
      "manifest.json",
    ]);

    const archiveJson = JSON.stringify(archive);

    // 1. ZERO raw secret, IP, internal hostname, or email leakage anywhere in archive.
    const forbiddenRawTokens = [
      "SuperSecretDbPass!2026",
      "ReplicaSecret#88",
      "RedisUltraSecret!77",
      "sk-proj-OpenAiMasterSecretKey123456",
      "ExtraSecretToken42",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "10.24.8.15",
      "pg-prod-01.corp.internal",
      "redis-prod-01.corp.internal",
      "mcp.corp.internal",
      "llm.corp.internal",
      "console.corp.internal",
      "control-plane-01.corp.internal",
      "sre@acme.corp",
    ];
    for (const token of forbiddenRawTokens) {
      expect(archiveJson).not.toContain(token);
    }

    // 2. Cross-file alias consistency proof!
    const fileByPath = new Map(archive.files.map((f) => [f.path, f]));
    const doctorStr = JSON.stringify(
      fileByPath.get("doctor-report.json")!.content,
    );
    const configStr = JSON.stringify(
      fileByPath.get("config-shape.json")!.content,
    );
    const queueStr = JSON.stringify(
      fileByPath.get("queue-executors-snapshot.json")!.content,
    );
    const providerStr = JSON.stringify(
      fileByPath.get("provider-mcp-health.json")!.content,
    );

    // Same executor IP across doctor-report, config-shape (ollamaHost), and queue-executors-snapshot.
    const ipInDoctor = doctorStr.match(/\[IP_\d{2}\]/)?.[0];
    expect(ipInDoctor).toBe("[IP_01]");
    expect(configStr).toContain(ipInDoctor!);
    expect(queueStr).toContain(`http://${ipInDoctor}:4001`);

    // Same DB host across doctor-report, config-shape, and queue-executors-snapshot.
    const dbHostAlias = (
      fileByPath.get("config-shape.json")!.content.database as { host: string }
    ).host;
    expect(dbHostAlias).toMatch(/^\[HOST_\d{2}\]$/);
    expect(doctorStr).toContain(`${dbHostAlias}:5432`);
    expect(queueStr).toContain(`${dbHostAlias}:5432`);

    // Same MCP host across doctor-report and provider-mcp-health.
    const mcpError = (
      fileByPath.get("provider-mcp-health.json")!.content.mcpServers as {
        items: Array<{ lastError: string }>;
      }
    ).items[0].lastError;
    const mcpHostInProvider = mcpError.match(
      /https:\/\/(\[HOST_\d{2}\])\/sse/,
    )?.[1];
    expect(mcpHostInProvider).toMatch(/^\[HOST_\d{2}\]$/);
    expect(doctorStr).toContain(`https://${mcpHostInProvider}/sse`);

    // Same LLM host across config-shape and provider-mcp-health.
    const qwenOriginInConfig = (
      fileByPath.get("config-shape.json")!.content.ai as { qwenBaseUrl: string }
    ).qwenBaseUrl;
    const llmHostInConfig = qwenOriginInConfig.match(/\[HOST_\d{2}\]/)?.[0];
    expect(llmHostInConfig).toMatch(/^\[HOST_\d{2}\]$/);
    expect(providerStr).toContain(`https://${llmHostInConfig}:8443`);

    // Same email across doctor-report and provider-mcp-health.
    const emailInDoctor = doctorStr.match(/\[EMAIL_\d{2}\]/)?.[0];
    expect(emailInDoctor).toBe("[EMAIL_01]");
    expect(providerStr).toContain(emailInDoctor!);

    // Alias stats have positive counts and ONLY count keys.
    expect(archive.aliasStats.secretsAliased).toBeGreaterThanOrEqual(3);
    expect(archive.aliasStats.ipsAliased).toBe(1);
    expect(archive.aliasStats.hostsAliased).toBeGreaterThanOrEqual(5);
    expect(archive.aliasStats.emailsAliased).toBe(1);

    // 3. Per-file SHA-256, manifest.json, and bundleSha256 cryptographic verification!
    for (const file of archive.files) {
      const canonical = JSON.stringify(file.content);
      expect(file.sha256).toBe(sha256Hex(canonical));
      expect(file.bytes).toBe(Buffer.byteLength(canonical, "utf8"));
    }
    const manifestContent = fileByPath.get("manifest.json")!.content as {
      format: string;
      generatedAt: string;
      aliasStats: typeof archive.aliasStats;
      files: Array<{ path: string; sha256: string; bytes: number }>;
    };
    expect(manifestContent.format).toBe(DIAGNOSTIC_BUNDLE_FORMAT);
    expect(manifestContent.generatedAt).toBe(archive.generatedAt);
    expect(manifestContent.aliasStats).toEqual(archive.aliasStats);
    expect(manifestContent.files).toEqual(
      archive.files.slice(0, 4).map(({ path, sha256, bytes }) => ({
        path,
        sha256,
        bytes,
      })),
    );
    expect(archive.bundleSha256).toBe(computeBundleSha256(archive.files));

    // Tampering with any file breaks sha256 & bundleSha256.
    const mutatedDoctor = {
      ...fileByPath.get("doctor-report.json")!.content,
      tampered: true,
    };
    expect(sha256Hex(JSON.stringify(mutatedDoctor))).not.toBe(
      fileByPath.get("doctor-report.json")!.sha256,
    );

    // 4. Metadata-only audit log emitted with exact action.
    expect(mocks.auditService.log).toHaveBeenCalledTimes(1);
    const auditPayload = (mocks.auditService.log as jest.Mock).mock.calls[0][0];
    expect(auditPayload).toEqual({
      userId: 7,
      username: "admin",
      action: DIAGNOSTIC_BUNDLE_EXPORT_AUDIT_ACTION,
      resource: DIAGNOSTIC_BUNDLE_AUDIT_RESOURCE,
      resourceId: "control-plane",
      result: "success",
      detail: {
        format: DIAGNOSTIC_BUNDLE_FORMAT,
        generatedAt: archive.generatedAt,
        bundleSha256: archive.bundleSha256,
        fileCount: 5,
        aliasStats: archive.aliasStats,
      },
    });
    expect(JSON.stringify(auditPayload)).not.toContain(
      "SuperSecretDbPass!2026",
    );
    expect(JSON.stringify(auditPayload)).not.toContain("10.24.8.15");
  });

  it("fails open cleanly when optional dependencies are absent or DB/Redis/Audit throw", async () => {
    // 1. Completely unwired service (zero DI deps).
    const bareService = new DiagnosticBundleService();
    const bareArchive = await bareService.exportBundle();
    expect(bareArchive.format).toBe(DIAGNOSTIC_BUNDLE_FORMAT);
    expect(bareArchive.files).toHaveLength(5);
    expect(bareArchive.bundleSha256).toBe(
      computeBundleSha256(bareArchive.files),
    );

    // 2. Dependencies present but DB / Redis / Doctor / Audit all fail.
    const failingDoctor = {
      runDoctor: jest
        .fn()
        .mockRejectedValue(
          new Error("ECONNREFUSED 10.99.0.5:5432 password=DbFailPass99"),
        ),
    } as unknown as ControlPlaneDoctorService;

    const failingHealth = {
      checkDatabase: jest.fn().mockRejectedValue(new Error("DB down")),
      checkRedis: jest
        .fn()
        .mockRejectedValue(
          new Error("ECONNREFUSED redis://:RedPass1@10.99.0.6:6379"),
        ),
      checkQueue: jest.fn().mockRejectedValue(new Error("Redis unavailable")),
      checkExecutors: jest.fn().mockRejectedValue(new Error("DB down")),
      checkTasks: jest.fn().mockRejectedValue(new Error("DB down")),
      checkScheduler: jest.fn().mockRejectedValue(new Error("DB down")),
      checkDisk: jest.fn().mockResolvedValue({ status: "healthy" }),
      checkMemory: jest.fn().mockReturnValue({ status: "healthy" }),
    } as unknown as HealthService;

    const missingTableErr = Object.assign(
      new Error('relation "executors" does not exist'),
      { code: "42P01" },
    );
    const failingDataSource = {
      query: jest.fn().mockRejectedValue(missingTableErr),
    } as unknown as DataSource;

    const failingAudit = {
      log: jest.fn().mockRejectedValue(new Error("audit table readonly")),
    } as unknown as AuditService;

    const degradedService = new DiagnosticBundleService(
      failingDoctor,
      failingHealth,
      failingDataSource,
      undefined,
      failingAudit,
    );

    const degradedArchive = await degradedService.exportBundle();
    const serialized = JSON.stringify(degradedArchive);

    expect(degradedArchive.files).toHaveLength(5);
    expect(degradedArchive.bundleSha256).toBe(
      computeBundleSha256(degradedArchive.files),
    );
    // Even failure error messages are redacted!
    expect(serialized).not.toContain("DbFailPass99");
    expect(serialized).not.toContain("RedPass1");
    expect(serialized).not.toContain("10.99.0.5");
    expect(serialized).not.toContain("10.99.0.6");
  });

  it("propagates explicit BadRequestException when invalid checks filter is requested", async () => {
    const doctorService = {
      runDoctor: jest
        .fn()
        .mockRejectedValue(new BadRequestException("unknown check id")),
    } as unknown as ControlPlaneDoctorService;

    const service = new DiagnosticBundleService(doctorService);
    await expect(
      service.exportBundle({ checks: ["nonexistent_check"] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("Egress Proxy Validator (validate-proxy)", () => {
  const now = new Date("2026-12-27T05:00:00.000Z");

  it("validates corporate HTTPS proxy, custom CA PEM, allow/deny/noProxy rules, and NEVER leaks basic-auth credentials", () => {
    const { certPem } = mintSelfSignedCertPem({
      cn: "Corp Root CA",
      notBefore: new Date("2026-01-01T00:00:00.000Z"),
      notAfter: new Date("2028-01-01T00:00:00.000Z"),
      isCa: true,
    });

    const result = validateEgressProxyConfig(
      {
        proxyUrl:
          "https://svc_egress_user:UltraSecretProxyPass99!@proxy.corp.internal:8443?debug=1",
        allowedUrls: [
          "https://api.openai.com/v1/chat/completions",
          "https://internal-registry.corp.internal/packages",
        ],
        deniedUrls: [
          "http://169.254.169.254/latest/meta-data/",
          "http://100.100.100.200/latest/meta-data/",
          "http://127.0.0.1:6379/",
          "https://blocked.example.com/exfil",
        ],
        noProxyHosts: [".corp.internal", "10.0.0.0/8"],
        customCaPem: certPem,
        allowPrivateNetwork: false,
      },
      now,
    );

    const serialized = JSON.stringify(result);

    // Zero credential leakage!
    expect(serialized).not.toContain("svc_egress_user");
    expect(serialized).not.toContain("UltraSecretProxyPass99!");
    expect(serialized).not.toContain("debug=1");

    expect(result.valid).toBe(true);
    expect(result.proxy).toMatchObject({
      valid: true,
      sanitizedUrl: "https://[REDACTED]@proxy.corp.internal:8443",
      protocol: "https:",
      host: "proxy.corp.internal",
      port: 8443,
      hasCredentials: true,
      isMetadata: false,
      ssrfBlocked: false,
    });

    expect(result.customCa.provided).toBe(true);
    expect(result.customCa.valid).toBe(true);
    expect(result.customCa.certificateCount).toBe(1);
    expect(result.customCa.certificates[0]).toMatchObject({
      index: 1,
      isCa: true,
      expired: false,
      notYetValid: false,
    });
    expect(result.customCa.certificates[0].fingerprint256).toMatch(
      /^[0-9a-f]{64}$/,
    );

    // Allowed URLs routing: public via proxy, .corp.internal direct bypass.
    expect(result.evaluations[0]).toMatchObject({
      list: "allowedUrls",
      effectiveAction: "allow",
      routing: "via_proxy",
      matchedRule: "allow_list",
      passed: true,
    });
    expect(result.evaluations[1]).toMatchObject({
      list: "allowedUrls",
      effectiveAction: "allow",
      routing: "direct_bypass",
      matchedRule: "allow_list",
      passed: true,
    });

    // Denied URLs: metadata & loopback blocked by SSRF, explicit domain by deny rule.
    expect(result.evaluations[2]).toMatchObject({
      list: "deniedUrls",
      isMetadata: true,
      ssrfBlocked: true,
      matchedRule: "ssrf_metadata_guard",
      passed: true,
    });
    expect(result.evaluations[3]).toMatchObject({
      list: "deniedUrls",
      isMetadata: true,
      ssrfBlocked: true,
      matchedRule: "ssrf_metadata_guard",
      passed: true,
    });
    expect(result.evaluations[4]).toMatchObject({
      list: "deniedUrls",
      ssrfBlocked: true,
      matchedRule: "ssrf_address_policy",
      passed: true,
    });
    expect(result.evaluations[5]).toMatchObject({
      list: "deniedUrls",
      ssrfBlocked: false,
      matchedRule: "explicit_deny_rule",
      passed: true,
    });

    expect(result.summary).toMatchObject({
      totalEvaluated: 6,
      passed: 6,
      failed: 0,
      ssrfBlocked: 3,
      errorCount: 0,
      warningCount: 0,
    });
  });

  it("blocks cloud metadata proxy URLs (IPv4, IPv4-mapped IPv6, IPv6 IMDS, Alibaba, GCP) and unsupported protocols without leaking creds", () => {
    const metadataProxies = [
      "http://u:SecretA@169.254.169.254:8080",
      "http://u:SecretB@[::ffff:169.254.169.254]:8080",
      "http://u:SecretC@100.100.100.200:8080",
      "http://u:SecretD@[fd00:ec2::254]:8080",
      "http://u:SecretE@metadata.google.internal:80",
    ];

    for (const proxyUrl of metadataProxies) {
      const res = validateEgressProxyConfig({ proxyUrl }, now);
      expect(res.valid).toBe(false);
      expect(res.proxy.valid).toBe(false);
      expect(res.proxy.isMetadata).toBe(true);
      expect(res.proxy.ssrfBlocked).toBe(true);
      expect(res.issues.map((i) => i.code)).toContain(
        "PROXY_SSRF_METADATA_BLOCKED",
      );
      const json = JSON.stringify(res);
      expect(json).not.toMatch(/Secret[A-E]/);
    }

    const badProtocol = validateEgressProxyConfig(
      { proxyUrl: "gopher://admin:NeverEchoThisPass@proxy.corp.internal:70" },
      now,
    );
    expect(badProtocol.valid).toBe(false);
    expect(badProtocol.issues.map((i) => i.code)).toContain(
      "PROXY_PROTOCOL_UNSUPPORTED",
    );
    expect(JSON.stringify(badProtocol)).not.toContain("NeverEchoThisPass");

    const malformed = validateEgressProxyConfig(
      { proxyUrl: "http://admin:MalformedSecret99@not a valid host" },
      now,
    );
    expect(malformed.valid).toBe(false);
    expect(malformed.proxy.sanitizedUrl).toBe("[INVALID_URL]");
    expect(JSON.stringify(malformed)).not.toContain("MalformedSecret99");
  });

  it("rejects PRIVATE KEY in customCaPem, expired CA certs, and malformed PEM", () => {
    const { certPem: expiredCert, privateKeyPem } = mintSelfSignedCertPem({
      cn: "Expired Corp CA",
      notBefore: new Date("2020-01-01T00:00:00.000Z"),
      notAfter: new Date("2024-01-01T00:00:00.000Z"),
      isCa: true,
    });

    const withPrivKey = validateEgressProxyConfig(
      {
        proxyUrl: "socks5://10.20.30.40:1080",
        customCaPem: privateKeyPem,
      },
      now,
    );
    expect(withPrivKey.valid).toBe(false);
    expect(withPrivKey.customCa.valid).toBe(false);
    expect(withPrivKey.issues.map((i) => i.code)).toContain(
      "CA_PEM_CONTAINS_PRIVATE_KEY",
    );
    expect(JSON.stringify(withPrivKey)).not.toContain(
      privateKeyPem.split("\n")[1],
    );

    const withExpired = validateEgressProxyConfig(
      {
        proxyUrl: "socks5h://10.20.30.40:1080",
        customCaPem: expiredCert,
      },
      now,
    );
    expect(withExpired.valid).toBe(false);
    expect(withExpired.customCa.valid).toBe(false);
    expect(withExpired.customCa.certificates[0].expired).toBe(true);
    expect(withExpired.issues.map((i) => i.code)).toContain("CA_PEM_EXPIRED");

    const withNonBase64Pem = validateEgressProxyConfig(
      {
        proxyUrl: "https://proxy.corp.internal:8443",
        customCaPem:
          "-----BEGIN CERTIFICATE-----\nNOT_VALID_DER_DATA_AT_ALL_1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ\n-----END CERTIFICATE-----",
      },
      now,
    );
    expect(withNonBase64Pem.valid).toBe(false);
    expect(withNonBase64Pem.customCa.valid).toBe(false);
    expect(withNonBase64Pem.issues.map((i) => i.code)).toContain(
      "CA_PEM_INVALID_BASE64",
    );

    const withBadAsn1Pem = validateEgressProxyConfig(
      {
        proxyUrl: "https://proxy.corp.internal:8443",
        customCaPem: `-----BEGIN CERTIFICATE-----\n${Buffer.from("not-an-x509-asn1-certificate-payload-0123456789").toString("base64")}\n-----END CERTIFICATE-----`,
      },
      now,
    );
    expect(withBadAsn1Pem.valid).toBe(false);
    expect(withBadAsn1Pem.customCa.valid).toBe(false);
    expect(withBadAsn1Pem.issues.map((i) => i.code)).toContain(
      "CA_PEM_PARSE_FAILED",
    );
  });

  it("enforces deny-takes-precedence conflict detection and allowPrivateNetwork toggle on allowedUrls", () => {
    const blockedPrivate = validateEgressProxyConfig(
      {
        proxyUrl: "http://10.20.30.40:3128",
        allowedUrls: [
          "http://10.24.8.15:8080/v1",
          "http://169.254.169.254/latest/meta-data/",
          "https://conflict.example.com/api",
        ],
        deniedUrls: ["https://conflict.example.com"],
        allowPrivateNetwork: false,
      },
      now,
    );

    expect(blockedPrivate.valid).toBe(false);
    expect(blockedPrivate.evaluations[0]).toMatchObject({
      matchedRule: "ssrf_address_policy",
      effectiveAction: "deny",
      passed: false,
    });
    expect(blockedPrivate.evaluations[1]).toMatchObject({
      matchedRule: "ssrf_metadata_guard",
      effectiveAction: "deny",
      passed: false,
    });
    expect(blockedPrivate.evaluations[2]).toMatchObject({
      matchedRule: "deny_list_conflict",
      effectiveAction: "deny",
      passed: false,
    });

    // With allowPrivateNetwork=true, RFC1918 private LAN is allowed, while metadata stays unconditionally blocked!
    const enabledPrivate = validateEgressProxyConfig(
      {
        proxyUrl: "http://10.20.30.40:3128",
        allowedUrls: [
          "http://10.24.8.15:8080/v1",
          "http://169.254.169.254/latest/meta-data/",
        ],
        allowPrivateNetwork: true,
      },
      now,
    );
    expect(enabledPrivate.valid).toBe(false);
    expect(enabledPrivate.evaluations[0]).toMatchObject({
      matchedRule: "allow_list",
      effectiveAction: "allow",
      passed: true,
    });
    expect(enabledPrivate.evaluations[1]).toMatchObject({
      matchedRule: "ssrf_metadata_guard",
      effectiveAction: "deny",
      passed: false,
    });
  });
});

describe("DiagnosticBundleController authz & routing", () => {
  it("declares ADMIN-only JwtAuthGuard without @WriteGuard or @Public and HTTP 200 on both POST routes", () => {
    expect(Reflect.getMetadata(PATH_METADATA, DiagnosticBundleController)).toBe(
      "health/diagnostic-bundle",
    );
    expect(Reflect.getMetadata(ROLES_KEY, DiagnosticBundleController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, DiagnosticBundleController),
    ).toEqual([JwtAuthGuard]);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, DiagnosticBundleController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, DiagnosticBundleController),
    ).toBeUndefined();

    const exportHandler = DiagnosticBundleController.prototype.exportBundle;
    expect(Reflect.getMetadata(PATH_METADATA, exportHandler)).toBe("export");
    expect(Reflect.getMetadata(METHOD_METADATA, exportHandler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, exportHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, exportHandler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, exportHandler)).toBeUndefined();

    const proxyHandler = DiagnosticBundleController.prototype.validateProxy;
    expect(Reflect.getMetadata(PATH_METADATA, proxyHandler)).toBe(
      "validate-proxy",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proxyHandler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proxyHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proxyHandler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, proxyHandler)).toBeUndefined();
  });

  it("delegates exportBundle and validateProxy to service with JWT and API-key actor mapping", async () => {
    const service = {
      exportBundle: jest.fn().mockResolvedValue({
        format: DIAGNOSTIC_BUNDLE_FORMAT,
        generatedAt: "2026-12-27T05:00:00.000Z",
        aliasStats: {
          secretsAliased: 0,
          ipsAliased: 0,
          hostsAliased: 0,
          emailsAliased: 0,
        },
        files: [],
        bundleSha256: "0".repeat(64),
      }),
      validateProxy: jest.fn().mockReturnValue({ valid: true }),
    } as unknown as DiagnosticBundleService;

    const controller = new DiagnosticBundleController(service);

    const jwtUser: AuthUser = {
      id: 42,
      username: "ops-admin",
      email: "ops-admin@acme.corp",
      role: UserRole.ADMIN,
      isActive: true,
    };
    await controller.exportBundle({ maxItemsPerSection: 25 }, jwtUser);
    expect(service.exportBundle).toHaveBeenCalledWith(
      { maxItemsPerSection: 25 },
      { id: 42, username: "ops-admin" },
    );

    const apiKeyUser: ApiKeyUser = {
      type: "apiKey",
      apiKeyId: 1,
      userId: 99,
      keyPrefix: "acf_live",
      scope: "manage",
    };
    await controller.exportBundle({}, apiKeyUser);
    expect(service.exportBundle).toHaveBeenLastCalledWith(
      {},
      { id: 99, username: "apikey:acf_live" },
    );

    const proxyRes = controller.validateProxy({
      proxyUrl: "https://proxy.corp.internal:8443",
    });
    expect(proxyRes).toEqual({ valid: true });
    expect(service.validateProxy).toHaveBeenCalledWith({
      proxyUrl: "https://proxy.corp.internal:8443",
    });
  });
});
