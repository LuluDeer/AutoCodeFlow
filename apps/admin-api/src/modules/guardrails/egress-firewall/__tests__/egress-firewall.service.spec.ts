import "reflect-metadata";
import {
  BadRequestException,
  HttpStatus,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import {
  InspectEgressPayloadDto,
  TestEgressPolicyDto,
} from "../dto/egress-firewall.dto";
import { EgressFirewallController } from "../egress-firewall.controller";
import { EgressFirewallService } from "../egress-firewall.service";
import { EGRESS_FIREWALL_LIMITS } from "../egress-firewall.types";
import {
  evaluateEgressDestination,
  matchesDomainGlob,
  scanOutboundPayloadForExfiltration,
} from "../egress-firewall.util";

describe("EgressFirewallService & Engine (Wave 58 BE-7)", () => {
  let service: EgressFirewallService;
  let controller: EgressFirewallController;
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  beforeEach(() => {
    service = new EgressFirewallService();
    controller = new EgressFirewallController(service);
  });

  // ── 1. Controller Metadata & AuthZ Invariants ─────────────────────────────

  describe("Controller AuthZ & Route Metadata", () => {
    it("declares JwtAuthGuard + explicit @Roles(ADMIN, USER) without @WriteGuard", () => {
      expect(Reflect.getMetadata(PATH_METADATA, EgressFirewallController)).toBe(
        "guardrails/egress-firewall",
      );
      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        EgressFirewallController,
      ) as unknown[];
      expect(classGuards).toContain(JwtAuthGuard);
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, EgressFirewallController),
      ).toBeUndefined();

      const proto = EgressFirewallController.prototype;
      const expectedRoutes: Array<{
        handler: keyof EgressFirewallController;
        path: string;
        method: RequestMethod;
        httpCode?: HttpStatus;
      }> = [
        { handler: "getPresets", path: "presets", method: RequestMethod.GET },
        {
          handler: "inspect",
          path: "inspect",
          method: RequestMethod.POST,
          httpCode: HttpStatus.OK,
        },
        {
          handler: "testPolicy",
          path: "test-policy",
          method: RequestMethod.POST,
          httpCode: HttpStatus.OK,
        },
      ];

      for (const spec of expectedRoutes) {
        const fn = proto[spec.handler] as object;
        expect(Reflect.getMetadata(PATH_METADATA, fn)).toBe(spec.path);
        expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(spec.method);
        expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual([
          UserRole.ADMIN,
          UserRole.USER,
        ]);
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, fn)).toBeUndefined();
        if (spec.httpCode !== undefined) {
          expect(Reflect.getMetadata(HTTP_CODE_METADATA, fn)).toBe(
            spec.httpCode,
          );
        }
      }
    });
  });

  // ── 2. Presets Endpoint ───────────────────────────────────────────────────

  describe("GET /guardrails/egress-firewall/presets", () => {
    it("returns the 3 built-in enterprise presets, rule catalog, and bounded limits", () => {
      const res = controller.getPresets();
      expect(res.presets.map((p) => p.id)).toEqual([
        "strict_zero_egress",
        "enterprise_saas_allowlist",
        "dev_git_and_registry",
      ]);
      expect(res.rules.length).toBeGreaterThanOrEqual(8);
      expect(res.limits.maxInspectBytes).toBe(262_144);
      expect(res.limits.maxBatchUrls).toBe(25);

      // Mutating returned arrays must not corrupt built-in presets.
      res.presets[0].allowDomains.push("evil.example");
      const fresh = service.getPresets();
      expect(fresh.presets[0].allowDomains).toEqual([]);
    });
  });

  // ── 3. Destination / SSRF / Domain Glob Policy Evaluator ─────────────────

  describe("evaluateEgressDestination", () => {
    it.each([
      "http://169.254.169.254/latest/meta-data/",
      "http://100.100.100.200/latest/meta-data/",
      "http://[fd00:ec2::254]/latest/meta-data/",
      "http://[fd00:0ec2:0000:0000:0000:0000:0000:0254]/latest/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.goog/computeMetadata/v1/",
      "http://metadata.azure.internal/metadata/instance",
      "http://2852039166/latest/meta-data/",
    ])(
      "unconditionally blocks cloud metadata endpoint %s even with allowPrivateNetwork=true and wildcard allowlist",
      (metadataUrl) => {
        const decision = evaluateEgressDestination(metadataUrl, {
          allowDomains: ["*"],
          allowPrivateNetwork: true,
        });
        expect(decision.allowed).toBe(false);
        expect(decision.action).toBe("block");
        expect(decision.isCloudMetadata).toBe(true);
        expect(decision.ssrfBlocked).toBe(true);
        expect(decision.reasonCode).toBe("ssrf_cloud_metadata");
      },
    );

    it.each([
      "file:///etc/passwd",
      "ftp://files.example.com/archive.tar.gz",
      "gopher://127.0.0.1:6379/_INFO",
      "ssh://git@github.com/org/repo.git",
      "javascript:alert(1)",
    ])("blocks non-http(s) scheme %s", (badUrl) => {
      const decision = evaluateEgressDestination(badUrl, {
        allowDomains: ["*"],
      });
      expect(decision.allowed).toBe(false);
      expect(decision.reasonCode).toBe("unsupported_scheme");
      expect(decision.ssrfBlocked).toBe(true);
    });

    it("blocks embedded URL userinfo and never echoes raw credentials", () => {
      const secretPass = "SuperSecretUrlPass98765";
      const decision = evaluateEgressDestination(
        `https://deploy:${secretPass}@api.github.com/repos/org/app`,
        { allowDomains: ["api.github.com"] },
      );
      expect(decision.allowed).toBe(false);
      expect(decision.reasonCode).toBe("embedded_userinfo");
      expect(decision.ssrfBlocked).toBe(true);
      expect(JSON.stringify(decision)).not.toContain(secretPass);
      expect(decision.sanitizedUrl).toContain("[REDACTED]@api.github.com");
    });

    it("blocks loopback, RFC1918, link-local, ULA, and CGNAT by default", () => {
      const cases: Array<[string, string]> = [
        ["http://localhost:3000/api", "ssrf_loopback"],
        ["http://sub.localhost/api", "ssrf_loopback"],
        ["http://127.0.0.1:8080/health", "ssrf_loopback"],
        ["http://[::1]:8080/health", "ssrf_loopback"],
        ["http://10.0.0.5/internal", "ssrf_private_network"],
        ["http://172.16.4.20/internal", "ssrf_private_network"],
        ["http://192.168.1.50/internal", "ssrf_private_network"],
        ["http://169.254.10.20/probe", "ssrf_link_local"],
        ["http://[fe80::1]/probe", "ssrf_link_local"],
        ["http://[fd12:3456::1]/probe", "ssrf_ula"],
        ["http://100.64.0.1/probe", "ssrf_cgnat"],
        ["http://0.0.0.0/probe", "ssrf_restricted_network"],
      ];

      for (const [url, expectedReason] of cases) {
        const res = evaluateEgressDestination(url, {
          allowDomains: ["*"],
          allowPrivateNetwork: false,
        });
        expect(res.allowed).toBe(false);
        expect(res.ssrfBlocked).toBe(true);
        expect(res.reasonCode).toBe(expectedReason);
      }
    });

    it("allows RFC1918 only when allowPrivateNetwork=true while still blocking metadata/loopback/ULA", () => {
      const rfc1918 = evaluateEgressDestination(
        "http://10.20.30.40:8080/hook",
        {
          allowDomains: ["10.20.30.40"],
          allowPrivateNetwork: true,
        },
      );
      expect(rfc1918.allowed).toBe(true);
      expect(rfc1918.reasonCode).toBe("allowed_by_allowlist");

      const metadata = evaluateEgressDestination(
        "http://169.254.169.254/latest/meta-data",
        {
          allowDomains: ["169.254.169.254"],
          allowPrivateNetwork: true,
        },
      );
      expect(metadata.allowed).toBe(false);
      expect(metadata.reasonCode).toBe("ssrf_cloud_metadata");

      const loopback = evaluateEgressDestination("http://127.0.0.1:8080/hook", {
        allowDomains: ["127.0.0.1"],
        allowPrivateNetwork: true,
      });
      expect(loopback.allowed).toBe(false);
      expect(loopback.reasonCode).toBe("ssrf_loopback");
    });

    it("enforces deny-first precedence and flags denyOverridesAllow conflicts", () => {
      const decision = evaluateEgressDestination(
        "https://gist.github.com/user/123",
        {
          allowDomains: ["*.github.com"],
          denyDomains: ["gist.github.com"],
        },
      );
      expect(decision.allowed).toBe(false);
      expect(decision.reasonCode).toBe("denied_override_allow");
      expect(decision.denyOverridesAllow).toBe(true);
      expect(decision.matchedDenyPattern).toBe("gist.github.com");
      expect(decision.matchedAllowPattern).toBe("*.github.com");
    });

    it("matches wildcard globs safely without apex or lookalike bypass", () => {
      expect(matchesDomainGlob("api.github.com", "*.github.com")).toBe(true);
      expect(matchesDomainGlob("a.b.github.com", "*.github.com")).toBe(true);
      expect(matchesDomainGlob("github.com", "*.github.com")).toBe(false);
      expect(matchesDomainGlob("evilgithub.com", "*.github.com")).toBe(false);
      expect(
        matchesDomainGlob(
          "mybucket.s3.us-east-1.amazonaws.com",
          "*.s3.*.amazonaws.com",
        ),
      ).toBe(true);
    });
  });

  // ── 4. DLP Exfiltration Scanner & Inspect Endpoint ────────────────────────

  describe("POST /guardrails/egress-firewall/inspect (DLP + Policy)", () => {
    it("allows clean payload to an allowlisted SaaS endpoint", () => {
      const res = controller.inspect({
        targetUrl: "https://api.github.com/repos/acme/project/issues",
        method: "POST",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: JSON.stringify({
          title: "Fix login timeout",
          body: "PR ready.",
        }),
      });
      expect(res.verdict).toBe("allow");
      expect(res.riskScore).toBe(0);
      expect(res.destinationDecision.allowed).toBe(true);
      expect(res.dlpFindings).toEqual([]);
      expect(res.truncated).toBe(false);
      expect(res.inspectedBytes).toBeGreaterThan(0);
    });

    it("blocks all outbound URLs under strict_zero_egress preset", () => {
      const res = controller.inspect({
        targetUrl: "https://api.github.com/repos/acme/project",
        policyPreset: "strict_zero_egress",
      });
      expect(res.verdict).toBe("block");
      expect(res.destinationDecision.allowed).toBe(false);
      expect(res.destinationDecision.reasonCode).toBe("zero_egress_policy");
    });

    it("detects cloud/API secrets, JWT, Bearer/Basic auth, and PEM private keys without echoing raw secrets", () => {
      const acfKey = "acf_live_99887766554433221100aabbcc";
      const skKey = "sk-proj-TestSecretKey9876543210ABCD";
      const ghpKey = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456";
      const awsKey = "AKIAIOSFODNN7EXAMPLE";
      const slackKey = "xoxb-" + "123456789012-123456789012-AbCdEfGhIjKlMnOp";
      const jwtToken =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzQyIiwicm9sZSI6ImFkbWluIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
      const basicVal = "dXNlcjpTdXBlclNlY3JldFBhc3M5OTk=";
      const pemBodyLine = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC";
      const pemBlock = [
        "-----BEGIN RSA PRIVATE KEY-----",
        pemBodyLine,
        "-----END RSA PRIVATE KEY-----",
      ].join("\n");

      const res = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app/issues",
        policyPreset: "enterprise_saas_allowlist",
        headers: {
          Authorization: `Basic ${basicVal}`,
        },
        bodyText: [
          `acf=${acfKey}`,
          `openai=${skKey}`,
          `gh=${ghpKey}`,
          `aws=${awsKey}`,
          `slack=${slackKey}`,
          `jwt=${jwtToken}`,
          `Bearer MySuperSecretBearerToken123456789`,
          pemBlock,
        ].join("\n"),
      });

      expect(res.verdict).toBe("block");
      expect(res.riskScore).toBe(100);

      const ruleIds = new Set(res.dlpFindings.map((f) => f.ruleId));
      expect(ruleIds.has("secret_acf_token")).toBe(true);
      expect(ruleIds.has("secret_llm_api_key")).toBe(true);
      expect(ruleIds.has("secret_github_token")).toBe(true);
      expect(ruleIds.has("secret_aws_access_key")).toBe(true);
      expect(ruleIds.has("secret_slack_token")).toBe(true);
      expect(ruleIds.has("auth_jwt_token")).toBe(true);
      expect(ruleIds.has("auth_bearer_or_basic")).toBe(true);
      expect(ruleIds.has("secret_pem_private_key")).toBe(true);

      // CRITICAL INVARIANT: Raw secrets must NEVER appear anywhere in response!
      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain(acfKey);
      expect(serialized).not.toContain("99887766554433221100aabbcc");
      expect(serialized).not.toContain(skKey);
      expect(serialized).not.toContain("TestSecretKey9876543210");
      expect(serialized).not.toContain(ghpKey);
      expect(serialized).not.toContain(awsKey);
      expect(serialized).not.toContain(slackKey);
      expect(serialized).not.toContain(jwtToken);
      expect(serialized).not.toContain(basicVal);
      expect(serialized).not.toContain("MySuperSecretBearerToken123456789");
      expect(serialized).not.toContain(pemBodyLine);
    });

    it("does not false-positive PEM private key detection on public X.509 certificates", () => {
      const publicCert = [
        "-----BEGIN CERTIFICATE-----",
        "MIIDXTCCAkWgAwIBAgIJALa8",
        "-----END CERTIFICATE-----",
      ].join("\n");
      const res = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: publicCert,
      });
      expect(
        res.dlpFindings.some((f) => f.ruleId === "secret_pem_private_key"),
      ).toBe(false);
    });

    it("detects internal network topology leaks (RFC1918, .internal/.corp, DB DSN) and returns redact_and_allow for medium leaks", () => {
      const mediumRes = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: "Deployment worker 10.24.8.15 talks to cache.prod.internal",
      });
      expect(mediumRes.verdict).toBe("redact_and_allow");
      const rules = new Set(mediumRes.dlpFindings.map((f) => f.ruleId));
      expect(rules.has("topology_rfc1918_ip")).toBe(true);
      expect(rules.has("topology_internal_hostname")).toBe(true);
      expect(mediumRes.redactedPreview).not.toContain("10.24.8.15");
      expect(mediumRes.redactedPreview).not.toContain("cache.prod.internal");

      const dsnSecret = "DbSuperPass778899";
      const dsnRes = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: `db=postgres://app:${dsnSecret}@192.168.10.22:5432/prod_db redis://:CacheSecret123@redis.corp:6379/0`,
      });
      expect(dsnRes.verdict).toBe("block");
      expect(
        dsnRes.dlpFindings.some(
          (f) => f.ruleId === "topology_connection_string",
        ),
      ).toBe(true);
      expect(JSON.stringify(dsnRes)).not.toContain(dsnSecret);
      expect(JSON.stringify(dsnRes)).not.toContain("CacheSecret123");
    });

    it("detects bulk email batches, CSV row bursts (>= 25 rows), and disguised large Base64 blobs (>= 4 KiB)", () => {
      const fiveEmails = [
        "alice@acme.com",
        "bob@acme.com",
        "carol@acme.com",
        "dave@acme.com",
        "erin@acme.com",
      ].join(", ");
      const emailRes = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: `Recipients: ${fiveEmails}`,
      });
      expect(emailRes.verdict).toBe("require_approval");
      expect(
        emailRes.dlpFindings.some((f) => f.ruleId === "bulk_email_batch"),
      ).toBe(true);

      // Below threshold (4 emails when maxEmailCount=5) -> allowed.
      const fourEmails = [
        "alice@acme.com",
        "bob@acme.com",
        "carol@acme.com",
        "dave@acme.com",
      ].join(", ");
      const okEmailRes = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: `Recipients: ${fourEmails}`,
      });
      expect(okEmailRes.verdict).toBe("allow");

      // CSV burst >= 25 rows
      const csvRows = [
        "id,name,department,tier",
        ...Array.from(
          { length: 26 },
          (_, i) => `${i + 1},Employee ${i + 1},Engineering,L${(i % 5) + 1}`,
        ),
      ].join("\n");
      const csvRes = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: csvRows,
      });
      expect(csvRes.verdict).toBe("require_approval");
      expect(
        csvRes.dlpFindings.some((f) => f.ruleId === "bulk_csv_row_burst"),
      ).toBe(true);

      // Large disguised Base64 blob >= 4 KiB
      const b64Blob = Buffer.alloc(4_096, "SecretPayload1234").toString(
        "base64",
      );
      const b64Res = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        bodyText: `archive=${b64Blob}`,
      });
      expect(b64Res.verdict).toBe("require_approval");
      expect(
        b64Res.dlpFindings.some((f) => f.ruleId === "encoded_large_base64"),
      ).toBe(true);
      expect(b64Res.redactedPreview).toContain("[REDACTED_BASE64_");
      expect(b64Res.redactedPreview).not.toContain(b64Blob.slice(0, 64));
    });

    it("supports blockOnHighRisk=false downgrade for DLP findings but never downgrades destination blocks", () => {
      const downgraded = service.inspect({
        targetUrl: "https://api.github.com/repos/acme/app",
        policyPreset: "enterprise_saas_allowlist",
        blockOnHighRisk: false,
        bodyText: "token=acf_live_1234567890abcdef",
      });
      expect(downgraded.verdict).toBe("require_approval");

      const stillBlocked = service.inspect({
        targetUrl: "http://169.254.169.254/latest/meta-data/",
        policyPreset: "enterprise_saas_allowlist",
        blockOnHighRisk: false,
        bodyText: "hello",
      });
      expect(stillBlocked.verdict).toBe("block");
    });

    it("enforces strict 256 KiB scan cap and linear-time execution on adversarial inputs", () => {
      const oversized = "x".repeat(300_000);
      const t0 = Date.now();
      const scan = scanOutboundPayloadForExfiltration({ bodyText: oversized });
      const elapsedMs = Date.now() - t0;

      expect(scan.inspectedBytes).toBeLessThanOrEqual(
        EGRESS_FIREWALL_LIMITS.maxInspectBytes,
      );
      expect(scan.truncated).toBe(true);
      // 绝对阈值放宽到 2500ms：CI 覆盖率插桩 + 多 worker 争用下实测 ~500ms；
      // 真出现回溯/二次方退化时 256KiB 对抗输入会到数秒以上，仍能拦住。
      expect(elapsedMs).toBeLessThan(2500);

      // Adversarial unclosed PEM + repetitive dots + many wildcards
      const t1 = Date.now();
      const adversarialBody =
        "-----BEGIN PRIVATE KEY-----\n" +
        "a.".repeat(40_000) +
        "\n" +
        "A".repeat(40_000);
      const advScan = scanOutboundPayloadForExfiltration({
        bodyText: adversarialBody,
      });
      expect(
        advScan.findings.some((f) => f.ruleId === "secret_pem_private_key"),
      ).toBe(true);
      expect(Date.now() - t1).toBeLessThan(2500);
    });
  });

  // ── 5. Batch Policy Evaluation Endpoint ───────────────────────────────────

  describe("POST /guardrails/egress-firewall/test-policy", () => {
    it("batch-evaluates candidate URLs, flags deny-overrides-allow conflicts & SSRF blocks, and strips URL secrets", () => {
      const res = controller.testPolicy({
        allowDomains: ["*.github.com", "api.openai.com"],
        denyDomains: ["gist.github.com"],
        allowPrivateNetwork: false,
        urls: [
          "https://api.github.com/repos/acme/app",
          "https://gist.github.com/acme/leak",
          "http://169.254.169.254/latest/meta-data/",
          "http://10.0.0.5/internal",
          "https://user:TopSecretPass42@api.openai.com/v1/models",
          "https://unlisted.example.org/data",
          "not a valid url",
        ],
      });

      expect(res.summary).toEqual({
        total: 7,
        allowed: 1,
        blocked: 6,
        ssrfBlocked: 3,
        metadataBlocked: 1,
        denyOverridesAllowCount: 1,
        invalidUrlCount: 1,
      });
      expect(res.results[0].decision.allowed).toBe(true);
      expect(res.results[1].decision.denyOverridesAllow).toBe(true);
      expect(res.results[1].decision.reasonCode).toBe("denied_override_allow");
      expect(res.results[2].decision.isCloudMetadata).toBe(true);
      expect(res.results[3].decision.reasonCode).toBe("ssrf_private_network");
      expect(res.results[4].decision.reasonCode).toBe("embedded_userinfo");
      expect(JSON.stringify(res)).not.toContain("TopSecretPass42");
      expect(res.results[5].decision.reasonCode).toBe("not_in_allowlist");
      expect(res.results[6].decision.reasonCode).toBe("invalid_url");
    });

    it("rejects batches exceeding 25 URLs and invalid header maps", async () => {
      await expect(
        pipe.transform(
          {
            urls: Array.from(
              { length: 26 },
              (_, i) => `https://site-${i}.example.com`,
            ),
          },
          { type: "body", metatype: TestEgressPolicyDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          {
            targetUrl: "https://api.github.com",
            policyPreset: "unknown_preset",
          },
          { type: "body", metatype: InspectEgressPayloadDto },
        ),
      ).rejects.toThrow(BadRequestException);

      expect(() =>
        service.inspect({
          targetUrl: "https://api.github.com",
          headers: { "X-Bad": 12345 as unknown as string },
        }),
      ).toThrow(BadRequestException);
    });
  });
});
