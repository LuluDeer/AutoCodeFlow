import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ExecutorNetworkPolicyService } from "../executor-network-policy.service";
import {
  EXECUTOR_CA_CERT_MASK,
  EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS,
  buildExecutorProcessEnv,
  resolveEffectivePolicy,
  validateAllowHosts,
  validateCaCert,
  validateProxyUrl,
} from "../executor-network-policy.util";
import type { ExecutorNetworkPolicy } from "../entities/executor-network-policy.entity";

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const USER: AuthUser = {
  ...ADMIN,
  id: 7,
  username: "bob",
  role: UserRole.USER,
};

function rowOf(over: Partial<ExecutorNetworkPolicy>): ExecutorNetworkPolicy {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    scope: "global",
    executorId: null,
    proxyUrl: null,
    noProxy: null,
    caCert: null,
    allowHosts: [],
    denyPrivateNetwork: true,
    enabled: true,
    updatedBy: null,
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
    ...over,
  };
}

function makeService(rows: ExecutorNetworkPolicy[]) {
  const repo = {
    find: jest.fn(async () => rows),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const scope = String(where.scope);
      return (
        rows.find((r) =>
          scope === "global"
            ? r.scope === "global"
            : r.scope === "executor" && r.executorId === where.executorId,
        ) ?? null
      );
    }),
    create: jest.fn((obj: Partial<ExecutorNetworkPolicy>) =>
      rowOf({
        id: `11111111-1111-4111-8111-${String(rows.length + 1).padStart(12, "0")}`,
        ...obj,
      }),
    ),
    save: jest.fn(async (r: ExecutorNetworkPolicy) => {
      const idx = rows.findIndex((x) => x.id === r.id);
      if (idx >= 0) rows[idx] = r;
      else rows.push(r);
      return r;
    }),
    delete: jest.fn(async ({ id }: { id: string }) => {
      const idx = rows.findIndex((x) => x.id === id);
      if (idx >= 0) rows.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const service = new ExecutorNetworkPolicyService(
    repo as never,
    audit as never,
  );
  return { service, repo, audit };
}

describe("executor network policy (W16-6)", () => {
  it("resolveEffectivePolicy：executor 覆盖 global，敏感字段显式 null 不继承", () => {
    const global = rowOf({
      proxyUrl: "http://proxy.global:8080",
      caCert: "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----",
      noProxy: ".example.com",
    });
    const override = rowOf({
      scope: "executor",
      executorId: "exec-1",
      proxyUrl: null,
      noProxy: undefined as unknown as null,
      allowHosts: ["api.example.com"],
    });
    const merged = resolveEffectivePolicy(global, override, "exec-1");
    expect(merged.proxyUrl).toBeNull();
    expect(merged.noProxy).toBe(".example.com");
    expect(merged.allowHosts).toEqual(["api.example.com"]);
    expect(merged.source).toBe("executor");
  });

  it("buildExecutorProcessEnv：只返回白名单键、不读 process.env、禁用返回空", () => {
    const before = process.env.HTTP_PROXY;
    process.env.HTTP_PROXY = "http://should-not-leak:9999";
    try {
      const merged = resolveEffectivePolicy(
        rowOf({
          proxyUrl: "http://proxy.corp:3128",
          noProxy: "localhost,127.0.0.1",
          caCert: "PEM",
        }),
        null,
        "exec-1",
      );
      merged.caCertPath = "/etc/acf/ca.pem";
      const env = buildExecutorProcessEnv(merged);
      expect(env).toEqual({
        HTTP_PROXY: "http://proxy.corp:3128",
        HTTPS_PROXY: "http://proxy.corp:3128",
        NO_PROXY: "localhost,127.0.0.1",
        NODE_EXTRA_CA_CERTS: "/etc/acf/ca.pem",
      });
      for (const key of Object.keys(env)) {
        expect(EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS).toContain(key);
      }
      expect(JSON.stringify(env)).not.toContain("should-not-leak");
      expect(buildExecutorProcessEnv({ ...merged, enabled: false })).toEqual(
        {},
      );
    } finally {
      if (before === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = before;
    }
  });

  it("字段校验：拒绝非 http 代理/凭据、通配符主机、超长证书", () => {
    expect(() => validateProxyUrl("socks5://proxy:1080")).toThrow();
    expect(() => validateProxyUrl("http://u:p@proxy:8080")).toThrow();
    expect(() => validateAllowHosts(["*.example.com"])).toThrow();
    expect(() => validateAllowHosts(["api.example.com"])).not.toThrow();
    expect(() => validateCaCert("x".repeat(64 * 1024 + 1))).toThrow();
  });

  it("service：upsert 审计 action + 视图脱敏；非 ADMIN 写 403；缺行删 404", async () => {
    const { service, audit } = makeService([]);
    await expect(
      service.upsertGlobal(USER, { proxyUrl: "http://proxy:8080" }),
    ).rejects.toMatchObject({ errorCode: "EXECUTOR_NETWORK_POLICY_FORBIDDEN" });

    const saved = await service.upsertGlobal(ADMIN, {
      proxyUrl: "http://proxy:8080",
      caCert: "-----BEGIN CERTIFICATE-----\nSECRET\n-----END CERTIFICATE-----",
    });
    expect(saved.caCert).toBe(EXECUTOR_CA_CERT_MASK);
    expect(JSON.stringify(saved)).not.toContain("SECRET");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "executor_network_policy.upsert" }),
    );

    await expect(
      service.deleteExecutor(ADMIN, "missing"),
    ).rejects.toMatchObject({ errorCode: "EXECUTOR_NETWORK_POLICY_NOT_FOUND" });
  });

  it("service：executor 新建时未传字段固化继承 global；显式 null 清空且不继承", async () => {
    const { service } = makeService([]);
    await service.upsertGlobal(ADMIN, {
      proxyUrl: "http://proxy.global:8080",
      caCert: "-----BEGIN CERTIFICATE-----\nGLOBAL\n-----END CERTIFICATE-----",
      allowHosts: ["api.example.com"],
    });

    const inherited = await service.upsertExecutor(ADMIN, "exec-1", {
      allowHosts: ["api.other.example.com"],
    });
    expect(inherited.proxyUrl).toBe("http://proxy.global:8080");
    expect(inherited.caCert).toBe(EXECUTOR_CA_CERT_MASK);
    expect(inherited.caCertConfigured).toBe(true);
    expect(inherited.allowHosts).toEqual(["api.other.example.com"]);

    const cleared = await service.upsertExecutor(ADMIN, "exec-1", {
      proxyUrl: null,
    });
    expect(cleared.proxyUrl).toBeNull();
    expect(cleared.caCertConfigured).toBe(true);
  });
});
