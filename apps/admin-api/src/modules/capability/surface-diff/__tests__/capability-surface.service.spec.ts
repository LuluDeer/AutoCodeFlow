import "reflect-metadata";
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { Repository } from "typeorm";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { UserRole } from "../../../users/entities/user.entity";
import type { Capability } from "../../entities/capability.entity";
import { CapabilitySurfaceController } from "../capability-surface.controller";
import { CapabilitySurfaceService } from "../capability-surface.service";
import {
  MAX_CODE_SAFETY_SCAN_BYTES,
  MAX_CODE_SAFETY_SCAN_FILES,
  computeDeclaredSurfaceHash,
  diffDeclaredSurfaceWidening,
  extractDeclaredSurface,
  scanCapabilityCodeSafety,
} from "../capability-surface.util";

function createMockRepo(rows: Partial<Capability>[] = []): {
  repo: Repository<Capability>;
  findOne: jest.Mock;
} {
  const findOne = jest.fn(
    async (opts: { where?: { key?: string } }): Promise<Capability | null> => {
      const key = opts?.where?.key;
      const hit = rows.find((r) => r.key === key);
      return (hit as Capability | undefined) ?? null;
    },
  );
  return {
    repo: { findOne } as unknown as Repository<Capability>,
    findOne,
  };
}

describe("capability-surface.util · extractDeclaredSurface & hash determinism", () => {
  it("produces identical closed surface and SHA-256 hash regardless of key or array ordering", () => {
    const manifestA = {
      name: "demo-cap",
      version: "1.0.0",
      tools: ["kb.search", "http.get", "kb.search"],
      egressHosts: ["API.GitHub.COM", "https://docs.example.com:443/v1"],
      hooks: ["on_finish", "on_start"],
      mcpServers: ["zeta-mcp", "alpha-mcp"],
      envKeys: ["Z_KEY", "A_KEY"],
      fsScopes: ["write:/workspace/out", "read:/workspace/in"],
      dangerousFlags: ["flagB", "flagA"],
    };

    const manifestB = {
      dangerousFlags: ["flagA", "flagB", "flagA"],
      fsScopes: ["read:/workspace/in", "write:/workspace/out"],
      envKeys: ["A_KEY", "Z_KEY"],
      mcpServers: ["alpha-mcp", "zeta-mcp"],
      hooks: ["on_start", "on_finish"],
      egressHosts: ["docs.example.com", "api.github.com"],
      tools: ["http.get", "kb.search"],
      extraIgnoredMeta: { note: "must not change surface hash" },
    };

    const resA = extractDeclaredSurface(manifestA);
    const resB = extractDeclaredSurface(manifestB);

    expect(resA.declaredSurface).toEqual({
      tools: ["http.get", "kb.search"],
      egressHosts: ["api.github.com", "docs.example.com"],
      hooks: ["on_finish", "on_start"],
      mcpServers: ["alpha-mcp", "zeta-mcp"],
      envKeys: ["A_KEY", "Z_KEY"],
      fsScopes: ["read:/workspace/in", "write:/workspace/out"],
      dangerousFlags: ["flagA", "flagB"],
    });
    expect(resB.declaredSurface).toEqual(resA.declaredSurface);
    expect(resA.declaredSurfaceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(resB.declaredSurfaceHash).toBe(resA.declaredSurfaceHash);
    expect(computeDeclaredSurfaceHash(resA.declaredSurface)).toBe(
      resA.declaredSurfaceHash,
    );

    // Idempotent when passed an already-extracted surface or envelope
    expect(
      extractDeclaredSurface(resA.declaredSurface).declaredSurfaceHash,
    ).toBe(resA.declaredSurfaceHash);
    expect(extractDeclaredSurface(resA).declaredSurfaceHash).toBe(
      resA.declaredSurfaceHash,
    );
  });

  it("extracts nested AutoCodeFlow manifest structures and never exposes env secret values", () => {
    const manifest = {
      name: "crm-sync",
      version: "2.1.0",
      capabilities: {
        tools: [{ name: "crm.query" }, { id: "crm.list" }],
        network: {
          allowedDomains: ["https://api.crm.internal:8443/graphql"],
        },
        fs: {
          read: ["/workspace/input"],
          write: ["/workspace/cache"],
        },
      },
      resources: {
        mcp: {
          servers: {
            "crm-mcp": { url: "https://mcp.crm.internal" },
          },
        },
        env: {
          CRM_API_TOKEN: "sk-super-secret-do-not-expose",
          CRM_ORG_ID: "",
        },
      },
      security: {
        privileged: true,
      },
    };

    const { declaredSurface } = extractDeclaredSurface(manifest);
    expect(declaredSurface.tools).toEqual(["crm.list", "crm.query"]);
    expect(declaredSurface.egressHosts).toEqual(["api.crm.internal:8443"]);
    expect(declaredSurface.mcpServers).toEqual(["crm-mcp"]);
    expect(declaredSurface.envKeys).toEqual(["CRM_API_TOKEN", "CRM_ORG_ID"]);
    expect(declaredSurface.fsScopes).toEqual([
      "read:/workspace/input",
      "write:/workspace/cache",
    ]);
    expect(declaredSurface.dangerousFlags).toEqual(["privileged"]);
    expect(JSON.stringify(declaredSurface)).not.toContain("sk-super-secret");
  });
});

describe("capability-surface.util · diffDeclaredSurfaceWidening & risk escalation", () => {
  it("reports hasWidening=false and riskLevel=none when unchanged or strictly narrowed", () => {
    const v1 = {
      tools: ["kb.search", "http.get"],
      egressHosts: ["api.example.com", "cdn.example.com"],
      dangerousFlags: ["privileged"],
    };
    const v2Narrowed = {
      tools: ["kb.search"],
      egressHosts: ["api.example.com"],
      dangerousFlags: [],
    };

    const same = diffDeclaredSurfaceWidening(v1, v1);
    expect(same.hasWidening).toBe(false);
    expect(same.riskLevel).toBe("none");
    expect(same.previousHash).toBe(same.nextHash);

    const narrowed = diffDeclaredSurfaceWidening(v1, v2Narrowed);
    expect(narrowed.hasWidening).toBe(false);
    expect(narrowed.riskLevel).toBe("none");
    expect(narrowed.removed.tools).toEqual(["http.get"]);
    expect(narrowed.removed.egressHosts).toEqual(["cdn.example.com"]);
    expect(narrowed.removed.dangerousFlags).toEqual(["privileged"]);
    expect(narrowed.previousHash).not.toBe(narrowed.nextHash);
  });

  it("classifies benign new non-shell tools as low risk without substring false positives", () => {
    const prev = { tools: ["kb.search"] };
    // "publish", "refresh", "dashboard" contain "sh" as a substring — must NOT trigger shell/exec high risk
    const next = {
      tools: ["kb.search", "publish_draft", "refresh_token", "dashboard.view"],
    };

    const diff = diffDeclaredSurfaceWidening(prev, next);
    expect(diff.hasWidening).toBe(true);
    expect(diff.riskLevel).toBe("low");
    expect(diff.highRiskReasons).toEqual([]);
    expect(diff.added.tools).toEqual([
      "dashboard.view",
      "publish_draft",
      "refresh_token",
    ]);
  });

  it("classifies new bounded egress/env/fs/mcp/hooks widening as medium risk", () => {
    const prev = { tools: ["kb.search"] };
    const next = {
      tools: ["kb.search"],
      egressHosts: ["api.github.com"],
      envKeys: ["GITHUB_TOKEN"],
      fsScopes: ["read:/workspace/docs"],
      mcpServers: ["github-mcp"],
      hooks: ["on_task_complete"],
    };

    const diff = diffDeclaredSurfaceWidening(prev, next);
    expect(diff.hasWidening).toBe(true);
    expect(diff.riskLevel).toBe("medium");
    expect(diff.highRiskReasons).toEqual([]);
  });

  it("escalates to high risk when new dangerousFlags, wildcard egress, or shell/exec tools are added", () => {
    const base = { tools: ["kb.search"], egressHosts: ["api.example.com"] };

    const withFlag = diffDeclaredSurfaceWidening(base, {
      ...base,
      dangerousFlags: ["bypassSandbox"],
    });
    expect(withFlag.hasWidening).toBe(true);
    expect(withFlag.riskLevel).toBe("high");
    expect(
      withFlag.highRiskReasons.some((r) => r.includes("dangerousFlags")),
    ).toBe(true);

    const withWildcardEgress = diffDeclaredSurfaceWidening(base, {
      ...base,
      egressHosts: ["api.example.com", "*.untrusted.io"],
    });
    expect(withWildcardEgress.hasWidening).toBe(true);
    expect(withWildcardEgress.riskLevel).toBe("high");
    expect(
      withWildcardEgress.highRiskReasons.some((r) =>
        r.includes("wildcard egress"),
      ),
    ).toBe(true);

    const withShellTool = diffDeclaredSurfaceWidening(base, {
      ...base,
      tools: ["kb.search", "local.run_command"],
    });
    expect(withShellTool.hasWidening).toBe(true);
    expect(withShellTool.riskLevel).toBe("high");
    expect(
      withShellTool.highRiskReasons.some((r) => r.includes("shell/exec")),
    ).toBe(true);
  });
});

describe("capability-surface.util · scanCapabilityCodeSafety", () => {
  it("marks clean TypeScript code as safe with zero false positives", () => {
    const result = scanCapabilityCodeSafety([
      {
        path: "src/index.ts",
        content: [
          'import { helper } from "../shared/helper";',
          'import { spawn } from "node:child_process";',
          "export function evaluateScore(input: string) {",
          "  const re = /^ok-(\\d+)$/;",
          "  const match = re.exec(input);",
          "  const port = process.env.PORT ?? '3000';",
          "  const latestRelease = '1.4.2';",
          '  spawn("git", ["status"], { shell: false });',
          "  return { helper, match, port, latestRelease };",
          "}",
        ].join("\n"),
      },
    ]);

    expect(result.safe).toBe(true);
    expect(result.riskScore).toBe(0);
    expect(result.findings).toEqual([]);
  });

  it("detects all 6 high-risk patterns with accurate ruleIds, severities, and line numbers", () => {
    const files = [
      {
        path: "src/eval.ts",
        content: [
          "const a = eval(userInput);",
          'const b = new Function("x", "return x");',
          "const c = (0, eval)(payload);",
        ].join("\n"),
      },
      {
        path: "src/shell.ts",
        content: [
          'import { execSync, spawn } from "node:child_process";',
          "execSync(`rm -rf ${targetDir}`);",
          'spawn("sh", ["-c", cmd], { shell: true });',
        ].join("\n"),
      },
      {
        path: "src/env.ts",
        content: [
          "const dump1 = JSON.stringify(process.env);",
          "const dump2 = { ...process.env };",
          "const keys = Object.keys(process.env);",
        ].join("\n"),
      },
      {
        path: "../escape/traversal.ts",
        content: [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'fs.symlinkSync("/etc/passwd", "./leak");',
          'const p = path.join(baseDir, "..", "secrets.json");',
          'const raw = fs.readFileSync("../../etc/shadow", "utf8");',
        ].join("\n"),
      },
      {
        path: "package.json",
        content: [
          "{",
          '  "dependencies": {',
          '    "unsafe-mcp": "latest"',
          "  },",
          '  "scripts": {',
          '    "start": "npx @scope/tool@latest"',
          "  }",
          "}",
        ].join("\n"),
      },
      {
        path: "scripts/boot.sh",
        content: [
          "#!/usr/bin/env sh",
          "export LD_PRELOAD=/tmp/inject.so",
          'NODE_OPTIONS="--require ./hook.js" node index.js',
        ].join("\n"),
      },
    ];

    const result = scanCapabilityCodeSafety(files);
    const ruleIds = new Set(result.findings.map((f) => f.ruleId));

    expect(result.safe).toBe(false);
    expect(result.riskScore).toBe(100);
    expect(result.scannedFiles).toBe(files.length);

    expect(ruleIds.has("dynamic-code-eval")).toBe(true);
    expect(ruleIds.has("child-process-shell-interpolation")).toBe(true);
    expect(ruleIds.has("process-env-bulk-dump")).toBe(true);
    expect(ruleIds.has("path-symlink-traversal")).toBe(true);
    expect(ruleIds.has("unpinned-latest-spec")).toBe(true);
    expect(ruleIds.has("runtime-env-tampering")).toBe(true);

    // File path traversal is reported at line 0
    expect(
      result.findings.some(
        (f) =>
          f.ruleId === "path-symlink-traversal" &&
          f.path === "../escape/traversal.ts" &&
          f.line === 0,
      ),
    ).toBe(true);

    // Runtime env tampering is critical
    const tamperFindings = result.findings.filter(
      (f) => f.ruleId === "runtime-env-tampering",
    );
    expect(tamperFindings).toHaveLength(2);
    expect(tamperFindings.every((f) => f.severity === "critical")).toBe(true);
    expect(tamperFindings.map((f) => f.line)).toEqual([2, 3]);
  });

  it("completes in linear time without ReDoS on adversarial 400 KiB single-line inputs", () => {
    const adversarial =
      'exec("' +
      "a".repeat(120_000) +
      '" ' +
      " ".repeat(120_000) +
      "process.env.SAFE_KEY " +
      "../".repeat(20_000) +
      "latest ".repeat(10_000);

    const startMs = Date.now();
    const res = scanCapabilityCodeSafety([
      { path: "src/adversarial.ts", content: adversarial },
    ]);
    const elapsedMs = Date.now() - startMs;

    expect(res.scannedFiles).toBe(1);
    expect(elapsedMs).toBeLessThan(500);
  });
});

describe("CapabilitySurfaceService · consent gate, caps & inspection", () => {
  it("enforces widening consent hash matching and returns 409-ready payload", () => {
    const { repo } = createMockRepo();
    const svc = new CapabilitySurfaceService(repo);

    const previousManifest = { tools: ["kb.search"] };
    const nextManifest = {
      tools: ["kb.search", "bash"],
      egressHosts: ["*"],
    };

    // Unacknowledged widening -> requiresConsent=true + 409-ready consent object
    const unacked = svc.diffManifests({ previousManifest, nextManifest });
    expect(unacked.hasWidening).toBe(true);
    expect(unacked.riskLevel).toBe("high");
    expect(unacked.requiresConsent).toBe(true);
    expect(unacked.consent).not.toBeNull();
    expect(unacked.consent?.statusCode).toBe(HttpStatus.CONFLICT);
    expect(unacked.consent?.requiredSurfaceHash).toBe(unacked.nextHash);

    // Wrong hash still requires consent
    const wrongHash = svc.diffManifests({
      previousManifest,
      nextManifest,
      acceptedSurfaceHash: unacked.previousHash,
    });
    expect(wrongHash.requiresConsent).toBe(true);
    expect(() =>
      svc.assertUpgradeConsent({
        previousManifest,
        nextManifest,
        acceptedSurfaceHash: unacked.previousHash,
      }),
    ).toThrow(ConflictException);

    // Matching nextHash satisfies consent gate
    const acked = svc.assertUpgradeConsent({
      previousManifest,
      nextManifest,
      acceptedSurfaceHash: unacked.nextHash,
    });
    expect(acked.requiresConsent).toBe(false);
    expect(acked.consent).toBeNull();
  });

  it("enforces 50-file and 512 KiB caps in scanCodeSafety", () => {
    const { repo } = createMockRepo();
    const svc = new CapabilitySurfaceService(repo);

    const tooManyFiles = Array.from(
      { length: MAX_CODE_SAFETY_SCAN_FILES + 1 },
      (_, idx) => ({ path: `src/f${idx}.ts`, content: "export const ok = 1;" }),
    );
    expect(() => svc.scanCodeSafety(tooManyFiles)).toThrow(BadRequestException);

    const tooLargePayload = [
      {
        path: "src/huge.ts",
        content: "x".repeat(MAX_CODE_SAFETY_SCAN_BYTES + 1),
      },
    ];
    expect(() => svc.scanCodeSafety(tooLargePayload)).toThrow(
      BadRequestException,
    );
  });

  it("inspects registered capability from DB and enforces 404 on missing or invisible rows", async () => {
    const { repo } = createMockRepo([
      {
        key: "browser",
        version: "1.2.0",
        visibility: "global",
        createdBy: "user:1|admin",
        owner: "user:1|admin",
        manifest: {
          tools: ["browser.open", "browser.screenshot"],
          egressHosts: ["https://example.com"],
        },
      },
      {
        key: "private-tool",
        version: "0.1.0",
        visibility: "private",
        createdBy: "user:99|alice",
        owner: "user:99|alice",
        manifest: {
          tools: ["internal.sync"],
        },
      },
    ]);
    const svc = new CapabilitySurfaceService(repo);

    const inspected = await svc.inspectCapability("browser", {
      id: 2,
      username: "bob",
      role: UserRole.USER,
    });
    expect(inspected.key).toBe("browser");
    expect(inspected.version).toBe("1.2.0");
    expect(inspected.declaredSurface.tools).toEqual([
      "browser.open",
      "browser.screenshot",
    ]);
    expect(inspected.declaredSurface.egressHosts).toEqual(["example.com"]);
    expect(inspected.declaredSurfaceHash).toMatch(/^[0-9a-f]{64}$/);

    // Missing capability -> 404 CAPABILITY_NOT_FOUND
    await expect(svc.inspectCapability("nonexistent")).rejects.toThrow(
      NotFoundException,
    );
    await expect(svc.inspectCapability("nonexistent")).rejects.toMatchObject({
      errorCode: ErrorCode.CAPABILITY_NOT_FOUND,
    });

    // Private capability invisible to unrelated USER -> 404 CAPABILITY_NOT_FOUND
    await expect(
      svc.inspectCapability("private-tool", {
        id: 2,
        username: "bob",
        role: UserRole.USER,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.CAPABILITY_NOT_FOUND,
    });

    // Private capability visible to ADMIN -> succeeds
    const adminView = await svc.inspectCapability("private-tool", {
      id: 1,
      username: "admin",
      role: UserRole.ADMIN,
    });
    expect(adminView.declaredSurface.tools).toEqual(["internal.sync"]);
  });
});

describe("CapabilitySurfaceController · route & authz contract", () => {
  it("declares strict JwtAuthGuard + RolesGuard, explicit @Roles, and zero @WriteGuard", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, CapabilitySurfaceController),
    ).toBe("capabilities/surface");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      CapabilitySurfaceController,
    );
    expect(classGuards).toEqual([JwtAuthGuard, RolesGuard]);

    const proto = CapabilitySurfaceController.prototype;
    expect(Reflect.getMetadata(ROLES_KEY, proto.diff)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.scan)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.inspect)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);

    // No @WriteGuard on class or any handler
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, CapabilitySurfaceController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.diff)).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.scan)).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.inspect)).toBeUndefined();

    // Static routes registered before parameterized :key route
    const protoRecord = proto as unknown as Record<string, unknown>;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor" && typeof protoRecord[n] === "function",
    );
    expect(methodNames.indexOf("diff")).toBeLessThan(
      methodNames.indexOf("inspect"),
    );
    expect(methodNames.indexOf("scan")).toBeLessThan(
      methodNames.indexOf("inspect"),
    );
  });

  it("delegates diff, scan, and inspect cleanly through controller handlers", async () => {
    const { repo } = createMockRepo([
      {
        key: "docs-reader",
        version: "1.0.0",
        visibility: "global",
        createdBy: null,
        owner: null,
        manifest: { tools: ["docs.read"], egressHosts: ["docs.internal"] },
      },
    ]);
    const svc = new CapabilitySurfaceService(repo);
    const controller = new CapabilitySurfaceController(svc);

    const diffRes = controller.diff({
      previousManifest: { tools: ["docs.read"] },
      nextManifest: { tools: ["docs.read", "exec"] },
    });
    expect(diffRes.hasWidening).toBe(true);
    expect(diffRes.riskLevel).toBe("high");
    expect(diffRes.requiresConsent).toBe(true);

    const scanRes = controller.scan({
      files: [{ path: "src/run.ts", content: "eval(x);" }],
    });
    expect(scanRes.safe).toBe(false);
    expect(scanRes.findings[0]?.ruleId).toBe("dynamic-code-eval");

    const inspectRes = await controller.inspect("docs-reader", {
      id: 7,
      username: "user7",
      email: "user7@example.com",
      role: UserRole.USER,
      isActive: true,
    });
    expect(inspectRes.key).toBe("docs-reader");
    expect(inspectRes.declaredSurface.tools).toEqual(["docs.read"]);
    expect(inspectRes.declaredSurfaceHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
