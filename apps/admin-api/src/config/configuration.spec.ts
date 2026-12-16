import { parseJwtExpiresIn, JWT_EXPIRES_IN_MAX_MS } from "./configuration";

const ORIGINAL_ENV = process.env;

describe("configuration production secret validation", () => {
  beforeEach(() => {
    jest.resetModules();
    process.env = {
      ...ORIGINAL_ENV,
      NODE_ENV: "production",
      DB_PASSWORD: "strong-database-password",
      JWT_SECRET: "strong-jwt-secret-at-least-32-characters",
      JWT_REFRESH_SECRET: "strong-refresh-secret-at-least-32-characters",
      EXECUTOR_SECRET: "strong-executor-secret",
      SEC_SECRETS_KEY: "test-secrets-key-at-least-32-chars-long-0123456789",
      CORS_ORIGINS: "https://admin.example.com",
      INITIAL_ADMIN_PASSWORD: "changed-on-first-login",
    };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  it.each([
    ["JWT_SECRET", "change_me_to_a_random_secret_32chars", /JWT_SECRET/],
    [
      "JWT_REFRESH_SECRET",
      "change_me_to_another_random_secret_32chars",
      /JWT_REFRESH_SECRET/,
    ],
    [
      "EXECUTOR_SECRET",
      "change_me_to_a_random_token_16chars",
      /EXECUTOR_SECRET/,
    ],
    // E-03: .env.example 的初始管理员口令占位值同样必须被生产 fail-fast
    // 拒绝——占位值与 weakValues 名单的耦合在此钉住（改占位需同步改名单）
    [
      "INITIAL_ADMIN_PASSWORD",
      "change_me_immediately",
      /INITIAL_ADMIN_PASSWORD/,
    ],
  ])(
    "rejects the .env.example placeholder for %s in production",
    (name, value, expectedError) => {
      process.env[name] = value;

      expect(() => {
        jest.isolateModules(() => {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          require("./configuration");
        });
      }).toThrow(expectedError);
    },
  );

  // E-03: INITIAL_ADMIN_PASSWORD 弱值 fail-fast（compose 缺省口令已移除，
  // 配置层兜底——仅在该值存在时校验，未设置 = 跳过种子放行）
  const rejectAdminPassword = (value: string) => {
    process.env.INITIAL_ADMIN_PASSWORD = value;
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).toThrow(/INITIAL_ADMIN_PASSWORD/);
  };

  it("E-03: rejects the removed compose default Admin@123456 in production", () => {
    rejectAdminPassword("Admin@123456");
  });

  it("E-03: rejects known weak initial admin passwords in production", () => {
    rejectAdminPassword("change_me_immediately");
    rejectAdminPassword("admin123");
    rejectAdminPassword("12345678");
  });

  it("E-03: rejects short (<8 chars) initial admin passwords in production", () => {
    rejectAdminPassword("Adm@1");
  });

  it("E-03: allows an unset INITIAL_ADMIN_PASSWORD in production (skip seed)", () => {
    delete process.env.INITIAL_ADMIN_PASSWORD;
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).not.toThrow();
  });

  it("E-03: allows a strong initial admin password in production", () => {
    process.env.INITIAL_ADMIN_PASSWORD = "R7#kQz2vLp9$Wm4xTb3n";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).not.toThrow();
  });

  // SEC-01: access token TTL 时长格式 + ≤24h（1d）上限，生产环境 fail-fast。
  it("SEC-01: rejects JWT_EXPIRES_IN=7d (over 24h cap) in production", () => {
    process.env.JWT_EXPIRES_IN = "7d";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).toThrow(/JWT_EXPIRES_IN/);
  });

  it("SEC-01: rejects malformed JWT_EXPIRES_IN format in production", () => {
    process.env.JWT_EXPIRES_IN = "abc";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).toThrow(/JWT_EXPIRES_IN/);
  });

  it("SEC-01: allows JWT_EXPIRES_IN=15m (and 1d cap) in production", () => {
    process.env.JWT_EXPIRES_IN = "15m";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).not.toThrow();

    process.env.JWT_EXPIRES_IN = "1d";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).not.toThrow();
  });

  // SEC-04: 生产环境 SEC_SECRETS_KEY 必填，缺失即启动失败。
  it("SEC-04: rejects missing SEC_SECRETS_KEY in production", () => {
    delete process.env.SEC_SECRETS_KEY;
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).toThrow(/SEC_SECRETS_KEY/);
  });

  // 2026-10-23（真机缺陷）：B-3 的 registry https 校验只认 loopback，而
  // compose 形态用的是**内网服务名**（http://registry-npm:4873）——补上
  // registry 键之后 admin-api 反而启动即崩（校验 throw → 容器重启循环）。
  // 语义澄清：威胁是「凭据经公网明文传输」，桥接网内服务名流量不出宿主。
  // 故补 REGISTRY_ALLOW_PRIVATE_NETWORK 显式 opt-in；默认姿态不变。
  describe("B-3 registry https 校验 + 内网服务名 opt-in", () => {
    const loadWithRegistry = (env: Record<string, string | undefined>) => {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    };

    afterEach(() => {
      delete process.env.ADMIN_PYPI_REGISTRY_URL;
      delete process.env.NPM_REGISTRY_URL;
      delete process.env.PYPI_REGISTRY_URL;
      delete process.env.REGISTRY_ALLOW_PRIVATE_NETWORK;
    });

    it("公网 http 地址仍然拒绝（默认姿态不变）", () => {
      expect(() =>
        loadWithRegistry({ NPM_REGISTRY_URL: "http://npm.example.com:4873" }),
      ).toThrow(/NPM_REGISTRY_URL/);
    });

    it("内网服务名 + 未开 opt-in → 仍然拒绝", () => {
      expect(() =>
        loadWithRegistry({
          NPM_REGISTRY_URL: "http://registry-npm:4873",
          REGISTRY_ALLOW_PRIVATE_NETWORK: undefined,
        }),
      ).toThrow(/REGISTRY_ALLOW_PRIVATE_NETWORK/);
    });

    it("内网服务名 + REGISTRY_ALLOW_PRIVATE_NETWORK=true → 放行", () => {
      expect(() =>
        loadWithRegistry({
          NPM_REGISTRY_URL: "http://registry-npm:4873",
          ADMIN_PYPI_REGISTRY_URL: "http://registry-pypi:8003",
          REGISTRY_ALLOW_PRIVATE_NETWORK: "true",
        }),
      ).not.toThrow();
    });

    it("opt-in 也不放行带点的主机名（那是公网地址，不是服务名）", () => {
      expect(() =>
        loadWithRegistry({
          NPM_REGISTRY_URL: "http://npm.internal.example.com:4873",
          REGISTRY_ALLOW_PRIVATE_NETWORK: "true",
        }),
      ).toThrow(/NPM_REGISTRY_URL/);
    });

    it("loopback 无需 opt-in（本地 Verdaccio 既有行为不变）", () => {
      expect(() =>
        loadWithRegistry({ NPM_REGISTRY_URL: "http://127.0.0.1:4873" }),
      ).not.toThrow();
    });
  });
});

describe("configuration (ARCH-004/005/006) throttle, redis tls, db synchronize", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NODE_ENV;
    delete process.env.THROTTLE_LIMIT;
    delete process.env.THROTTLE_TTL;
    delete process.env.DB_SYNCHRONIZE;
    delete process.env.REDIS_TLS;
    delete process.env.REDIS_TLS_REJECT_UNAUTHORIZED;
    delete process.env.CORS_ALLOWED_ORIGINS;
    delete process.env.CORS_ORIGINS;
    delete process.env.DB_PASSWORD;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  const loadConfig = () => {
    let cfg: Record<string, any>;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cfg = require("./configuration").default();
    });
    return cfg!;
  };

  it("defaults throttle to 60 requests / 60s (tightened from 100)", () => {
    const cfg = loadConfig();
    expect(cfg.throttle.limit).toBe(60);
    expect(cfg.throttle.ttl).toBe(60000);
  });

  it("allows throttle override via THROTTLE_LIMIT / THROTTLE_TTL", () => {
    process.env.THROTTLE_LIMIT = "30";
    process.env.THROTTLE_TTL = "30000";
    const cfg = loadConfig();
    expect(cfg.throttle.limit).toBe(30);
    expect(cfg.throttle.ttl).toBe(30000);
  });

  it("defaults DB_SYNCHRONIZE to false regardless of NODE_ENV inference", () => {
    expect(loadConfig().database.synchronize).toBe(false);
    process.env.NODE_ENV = "development";
    expect(loadConfig().database.synchronize).toBe(false);
  });

  it("enables synchronize only with explicit DB_SYNCHRONIZE=true outside production", () => {
    process.env.DB_SYNCHRONIZE = "true";
    process.env.NODE_ENV = "development";
    expect(loadConfig().database.synchronize).toBe(true);
  });

  it("forces synchronize=false in production even with DB_SYNCHRONIZE=true, and fails fast", () => {
    process.env = {
      ...process.env,
      NODE_ENV: "production",
      DB_PASSWORD: "strong-database-password",
      JWT_SECRET: "strong-jwt-secret-at-least-32-characters",
      JWT_REFRESH_SECRET: "strong-refresh-secret-at-least-32-characters",
      EXECUTOR_SECRET: "strong-executor-secret",
      SEC_SECRETS_KEY: "test-secrets-key-at-least-32-chars-long-0123456789",
      CORS_ALLOWED_ORIGINS: "https://admin.example.com",
      DB_SYNCHRONIZE: "true",
    };
    // production fail-fast block (module load) rejects DB_SYNCHRONIZE outright
    expect(() => loadConfig()).toThrow(/DB_SYNCHRONIZE/);
  });

  it("exposes redis TLS options: off by default, enabled via REDIS_TLS=true", () => {
    expect(loadConfig().redis.tls).toBe(false);
    process.env.REDIS_TLS = "true";
    const cfg = loadConfig();
    expect(cfg.redis.tls).toBe(true);
    expect(cfg.redis.tlsRejectUnauthorized).toBe(true);
    process.env.REDIS_TLS_REJECT_UNAUTHORIZED = "false";
    expect(loadConfig().redis.tlsRejectUnauthorized).toBe(false);
  });

  // S5: optional Verdaccio service account for the registry proxy — unset
  // keeps the anonymous behavior, set values surface under registry.npm.
  it("S5: defaults the npm registry service account to empty (anonymous listing preserved)", () => {
    delete process.env.NPM_REGISTRY_TOKEN;
    delete process.env.NPM_REGISTRY_USER;
    delete process.env.NPM_REGISTRY_PASS;
    delete process.env.NPM_REGISTRY_URL;
    const cfg = loadConfig();
    // R-12: registry.npm 现含 url 字段（默认 http://localhost:4873）。
    expect(cfg.registry.npm).toEqual({
      url: "http://localhost:4873",
      token: "",
      user: "",
      pass: "",
    });
  });

  it("S5: maps NPM_REGISTRY_TOKEN / NPM_REGISTRY_USER / NPM_REGISTRY_PASS into registry.npm", () => {
    process.env.NPM_REGISTRY_TOKEN = "t0k3n";
    process.env.NPM_REGISTRY_USER = "svc";
    process.env.NPM_REGISTRY_PASS = "svc-pass";
    delete process.env.NPM_REGISTRY_URL;
    const cfg = loadConfig();
    expect(cfg.registry.npm).toEqual({
      url: "http://localhost:4873",
      token: "t0k3n",
      user: "svc",
      pass: "svc-pass",
    });
  });
});

describe("configuration (ARCH-001) CORS_ALLOWED_ORIGINS whitelist", () => {
  const ORIGINAL_ENV = process.env;

  // production 模块加载即触发全部 fail-fast 校验，需要先满足其它强校验。
  //
  // INITIAL_ADMIN_PASSWORD 必须在列：CI 的 admin-api-test job 级 env 为 e2e 种子
  // 设了弱口令 admin123（.github/workflows/ci.yml），而下面各用例以
  // `{ ...ORIGINAL_ENV, ...STRONG_PRODUCTION_ENV }` 重建环境——缺这一项时宿主弱
  // 口令会经 ORIGINAL_ENV 漏进来，被 E-03 弱口令 fail-fast 误杀（表现为「合法
  // 白名单」用例抛 INITIAL_ADMIN_PASSWORD 错）。本地 shell 无该变量，故不复现。
  const STRONG_PRODUCTION_ENV = {
    NODE_ENV: "production",
    DB_PASSWORD: "strong-database-password",
    JWT_SECRET: "strong-jwt-secret-at-least-32-characters",
    JWT_REFRESH_SECRET: "strong-refresh-secret-at-least-32-characters",
    EXECUTOR_SECRET: "strong-executor-secret",
    SEC_SECRETS_KEY: "test-secrets-key-at-least-32-chars-long-0123456789",
    INITIAL_ADMIN_PASSWORD: "Str0ng-PRODUCTION-Admin-Passphrase",
  };

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.CORS_ALLOWED_ORIGINS;
    delete process.env.CORS_ORIGINS;
    delete process.env.ALLOW_LOOPBACK_CORS;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  const loadConfig = () => {
    let cfg: Record<string, any>;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cfg = require("./configuration").default();
    });
    return cfg!;
  };

  it("parses CORS_ALLOWED_ORIGINS into cors.allowedOrigins", () => {
    process.env.CORS_ALLOWED_ORIGINS =
      "https://a.example.com, https://b.example.com";
    expect(loadConfig().cors.allowedOrigins).toEqual([
      "https://a.example.com",
      "https://b.example.com",
    ]);
  });

  it("falls back to legacy CORS_ORIGINS when CORS_ALLOWED_ORIGINS is unset", () => {
    process.env.CORS_ORIGINS = "http://localhost:5176,http://192.168.3.47:5176";
    expect(loadConfig().cors.allowedOrigins).toEqual([
      "http://localhost:5176",
      "http://192.168.3.47:5176",
    ]);
  });

  it("defaults to an empty whitelist in development (localhost:* applies at runtime)", () => {
    expect(loadConfig().cors.allowedOrigins).toEqual([]);
  });

  it("rejects production startup without an explicit whitelist", () => {
    process.env = { ...ORIGINAL_ENV, ...STRONG_PRODUCTION_ENV };
    expect(() => loadConfig()).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it("rejects production startup with localhost origins in the whitelist", () => {
    process.env = {
      ...ORIGINAL_ENV,
      ...STRONG_PRODUCTION_ENV,
      CORS_ALLOWED_ORIGINS: "https://admin.example.com,http://localhost:5176",
    };
    expect(() => loadConfig()).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it("accepts a valid explicit production whitelist", () => {
    process.env = {
      ...ORIGINAL_ENV,
      ...STRONG_PRODUCTION_ENV,
      CORS_ALLOWED_ORIGINS: "https://admin.example.com",
    };
    expect(loadConfig().cors.allowedOrigins).toEqual([
      "https://admin.example.com",
    ]);
  });

  it("allows localhost origins only with explicit ALLOW_LOOPBACK_CORS=true", () => {
    process.env = {
      ...ORIGINAL_ENV,
      ...STRONG_PRODUCTION_ENV,
      CORS_ALLOWED_ORIGINS: "http://localhost:8088,http://127.0.0.1:8088",
      ALLOW_LOOPBACK_CORS: "true",
    };
    expect(loadConfig().cors.allowedOrigins).toEqual([
      "http://localhost:8088",
      "http://127.0.0.1:8088",
    ]);
  });

  // ARCH-27 (SEC-02 收编): production 下 CORS origin 必须是合法 http(s) URL
  // —— 校验从 main.ts 收编到配置层 fail-fast。
  it("rejects a production origin that is not a valid URL (moved from main.ts)", () => {
    process.env = {
      ...ORIGINAL_ENV,
      ...STRONG_PRODUCTION_ENV,
      CORS_ALLOWED_ORIGINS: "admin.example.com",
    };
    expect(() => loadConfig()).toThrow(/必须以 http:\/\/ 或 https:\/\//);
  });

  it("rejects a production origin that looks like a scheme but is not a URL", () => {
    process.env = {
      ...ORIGINAL_ENV,
      ...STRONG_PRODUCTION_ENV,
      CORS_ALLOWED_ORIGINS: "http://",
    };
    expect(() => loadConfig()).toThrow(/不是合法的 URL/);
  });
});

// ARCH-27（配置中心收口）: 此前存在读取点但未注册的 env 在 configuration.ts
// 补映射后的行为钉子 —— 消费方一律经 ConfigService 读这些配置节。
describe("configuration (ARCH-27) newly registered config sections", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  const loadConfig = () => {
    let cfg: Record<string, any>;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cfg = require("./configuration").default();
    });
    return cfg!;
  };

  it("registers throttle.loginLimit from LOGIN_THROTTLE_LIMIT (default 20)", () => {
    expect(loadConfig().throttle.loginLimit).toBe(20);
    process.env.LOGIN_THROTTLE_LIMIT = "5";
    expect(loadConfig().throttle.loginLimit).toBe(5);
  });

  it("SEC-09: registers throttle.enabled (default true; THROTTLE_ENABLED=false bypasses all rate limiting)", () => {
    expect(loadConfig().throttle.enabled).toBe(true);
    process.env.THROTTLE_ENABLED = "false";
    expect(loadConfig().throttle.enabled).toBe(false);
    delete process.env.THROTTLE_ENABLED;
    expect(loadConfig().throttle.enabled).toBe(true);
  });

  it("SEC-09: registers throttle domain profiles (auth 10/min strict, ops 30/min default; env overridable)", () => {
    const cfg = loadConfig();
    expect(cfg.throttle.authLimit).toBe(10);
    expect(cfg.throttle.authTtl).toBe(60000);
    expect(cfg.throttle.opsLimit).toBe(30);
    expect(cfg.throttle.opsTtl).toBe(60000);
    process.env.THROTTLE_AUTH_LIMIT = "5";
    process.env.THROTTLE_OPS_LIMIT = "100";
    const overridden = loadConfig();
    expect(overridden.throttle.authLimit).toBe(5);
    expect(overridden.throttle.opsLimit).toBe(100);
  });

  it("registers app.requestTimeoutMs from REQUEST_TIMEOUT_MS (default 30000)", () => {
    delete process.env.REQUEST_TIMEOUT_MS;
    expect(loadConfig().app.requestTimeoutMs).toBe(30000);
    process.env.REQUEST_TIMEOUT_MS = "45000";
    expect(loadConfig().app.requestTimeoutMs).toBe(45000);
  });

  // R15 · task-58：**接线**用例（判据本身在 common/utils 的独立 spec）。
  // 这里只证明「配置层真的调用了校验」——删掉 configuration.ts 里的
  // `resolveRequestTimeoutMs(...)` 接线，本用例立刻红（反证）。
  it("R15: REQUEST_TIMEOUT_MS ≥ 客户端上传超时（60000）⇒ 配置加载即抛错（fail-fast）", () => {
    process.env.REQUEST_TIMEOUT_MS = "60000";
    expect(() => loadConfig()).toThrow(/REQUEST_TIMEOUT_MS/);
    // 边界值也必须拒绝（相等 = 同刻到期 = 竞态）。
    expect(() => loadConfig()).toThrow(/严格小于/);
    process.env.REQUEST_TIMEOUT_MS = "59999";
    expect(loadConfig().app.requestTimeoutMs).toBe(59999);
  });

  it("registers app.apiBaseUrl from API_BASE_URL (default empty = unset)", () => {
    expect(loadConfig().app.apiBaseUrl).toBe("");
    process.env.API_BASE_URL = "https://api.example.com";
    expect(loadConfig().app.apiBaseUrl).toBe("https://api.example.com");
  });

  it("registers initialAdmin section (password default empty = skip seed)", () => {
    // CI runner 环境可能自带 INITIAL_ADMIN_PASSWORD（e2e 侧配置）——用例语义是
    // "env 缺省时默认空"，先剥离环境再断言，避免宿主环境泄漏进断言。
    delete process.env.INITIAL_ADMIN_PASSWORD;
    delete process.env.INITIAL_ADMIN_EMAIL;
    const cfg = loadConfig();
    expect(cfg.initialAdmin.password).toBe("");
    expect(cfg.initialAdmin.email).toBe("admin@autoflow.local");
    process.env.INITIAL_ADMIN_PASSWORD = "seed-secret";
    process.env.INITIAL_ADMIN_EMAIL = "seed@example.com";
    const overridden = loadConfig().initialAdmin;
    expect(overridden.password).toBe("seed-secret");
    expect(overridden.email).toBe("seed@example.com");
  });

  it("registers logRetention.days from LOG_RETENTION_DAYS (default 30)", () => {
    expect(loadConfig().logRetention.days).toBe(30);
    process.env.LOG_RETENTION_DAYS = "7";
    expect(loadConfig().logRetention.days).toBe(7);
  });

  it("registers executor.allowPrivateNetwork from EXECUTOR_ALLOW_PRIVATE_NETWORK", () => {
    expect(loadConfig().executor.allowPrivateNetwork).toBe(false);
    process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = "true";
    expect(loadConfig().executor.allowPrivateNetwork).toBe(true);
  });

  // Q7 执行记录保留（task_executions）。这是**不可逆硬删除**的保留期旋钮：
  // 缺省必须与硬编码时期一致（90），且**非法值必须回退 90 而不是 0/NaN**
  // ——cutoff 一旦被推到未来就会删空整张表，是这条配置唯一的危险方向。
  it("registers taskExecutionRetention.days from TASK_EXECUTION_RETENTION_DAYS (default 90)", () => {
    delete process.env.TASK_EXECUTION_RETENTION_DAYS;
    expect(loadConfig().taskExecutionRetention.days).toBe(90);

    process.env.TASK_EXECUTION_RETENTION_DAYS = "365";
    expect(loadConfig().taskExecutionRetention.days).toBe(365);

    process.env.TASK_EXECUTION_RETENTION_DAYS = "7";
    expect(loadConfig().taskExecutionRetention.days).toBe(7);
  });

  it("taskExecutionRetention.days 非法/零/负数一律回退 90（绝不产生会删空表的 cutoff）", () => {
    for (const bad of ["", "abc", "0", "-1", "-90", "NaN"]) {
      process.env.TASK_EXECUTION_RETENTION_DAYS = bad;
      expect(loadConfig().taskExecutionRetention.days).toBe(90);
    }
  });

  // ARCH-35 P1（生产事故 2026-09-23）：部署归属偏好开关。
  // 这是修「部署在 A、任务跑在 B」主因的开关——默认必须是 **true**，
  // 且只有字面量 "false" 才关闭（其余任何值/未设置都保持开启）。
  // 若默认值被误改成 false，修复会**静默失效**（服务照常启动、日志无异常、
  // 任务照旧派到未部署该应用的执行器上）——故在此钉住默认值与关闭语义。
  it("ARCH-35: registers executor.preferDeployedExecutor (默认 true，仅 'false' 关闭)", () => {
    delete process.env.EXECUTOR_PREFER_DEPLOYED;
    expect(loadConfig().executor.preferDeployedExecutor).toBe(true);

    process.env.EXECUTOR_PREFER_DEPLOYED = "false";
    expect(loadConfig().executor.preferDeployedExecutor).toBe(false);

    // 显式 true 与任意其它值都视为开启（宽松解析，只认 "false"）。
    process.env.EXECUTOR_PREFER_DEPLOYED = "true";
    expect(loadConfig().executor.preferDeployedExecutor).toBe(true);
    process.env.EXECUTOR_PREFER_DEPLOYED = "0";
    expect(loadConfig().executor.preferDeployedExecutor).toBe(true);
  });

  // FEAT-22 方案 A v1（生产反馈 2026-09-30：once 部署 5 秒失效，webhook 任务
  // 漂移到非部署设备）：部署设备集合的派发约束模式。默认必须是 **prefer**
  // （存量零行为变化）；只有字面量 "strict" 才进入硬约束——约束模式改变派发
  // 落点（存在部署行即收窄候选集 + 集合不可用排队不换机），必须显式选择，
  // 任何其它值（含大小写不符、未设置）都回落 prefer，绝不误入。
  it("FEAT-22: registers executor.deploymentPolicy (默认 prefer，仅 'strict' 生效)", () => {
    delete process.env.EXECUTOR_DEPLOYMENT_POLICY;
    expect(loadConfig().executor.deploymentPolicy).toBe("prefer");

    process.env.EXECUTOR_DEPLOYMENT_POLICY = "strict";
    expect(loadConfig().executor.deploymentPolicy).toBe("strict");

    process.env.EXECUTOR_DEPLOYMENT_POLICY = "STRICT";
    expect(loadConfig().executor.deploymentPolicy).toBe("prefer");
    process.env.EXECUTOR_DEPLOYMENT_POLICY = "";
    expect(loadConfig().executor.deploymentPolicy).toBe("prefer");
  });

  it("registers app.trustProxy from TRUST_PROXY (default false)", () => {
    expect(loadConfig().app.trustProxy).toBe(false);
    process.env.TRUST_PROXY = "true";
    expect(loadConfig().app.trustProxy).toBe(true);
  });

  it("registers app.hostname from HOSTNAME (fallback empty on Windows dev)", () => {
    delete process.env.HOSTNAME;
    expect(loadConfig().app.hostname).toBe("");
    process.env.HOSTNAME = "container-7f3a";
    expect(loadConfig().app.hostname).toBe("container-7f3a");
  });

  // R-12（DEEP_REVIEW 0ef3bbe）: 此前绕过配置中心裸读的 env 补映射——
  // 消费方一律经 ConfigService 读这些配置节，不再裸读原始 env 键。
  it("R-12: registers app.adminApiUrl from ADMIN_API_URL (default empty = runtime 503)", () => {
    delete process.env.ADMIN_API_URL;
    expect(loadConfig().app.adminApiUrl).toBe("");
    process.env.ADMIN_API_URL = "https://admin.example.com";
    expect(loadConfig().app.adminApiUrl).toBe("https://admin.example.com");
  });

  it("R-12: registers registry.npm.url from NPM_REGISTRY_URL (default http://localhost:4873)", () => {
    delete process.env.ADMIN_NPM_REGISTRY_URL;
    delete process.env.NPM_REGISTRY_URL;
    expect(loadConfig().registry.npm.url).toBe("http://localhost:4873");
    process.env.NPM_REGISTRY_URL = "http://registry.internal:4873";
    expect(loadConfig().registry.npm.url).toBe("http://registry.internal:4873");
  });

  /**
   * R207（2026-11-09 生产缺陷回归）：admin 侧必须走**独立键**。
   *
   * 事故：`.env` 里 `NPM_REGISTRY_URL=` 是**有意**的置空（执行器语义：空串 ⇒
   * 执行器回落 npmjs.com 官方源，见 docker-compose.yml 的 B-2 注记）。而 admin
   * 此前直接复用该键 ⇒ 拿到空串 ⇒ 回落 `http://localhost:4873`（**容器自己**，
   * registry-npm 是另一个容器）⇒ 控制台「包注册中心」页恒 `REGISTRY_UPSTREAM_FAILED`。
   *
   * 判据：`ADMIN_NPM_REGISTRY_URL` 优先于 `NPM_REGISTRY_URL`，且**空串不等于未设置**
   * ——这是 `${VAR-default}` 与 `${VAR:-default}` 的差别，也是本缺陷的根。
   */
  it("R207: registry.npm.url 优先 ADMIN_NPM_REGISTRY_URL（执行器的空串契约不受影响）", () => {
    // ① admin 专用键优先
    process.env.ADMIN_NPM_REGISTRY_URL = "http://registry-npm:4873";
    process.env.NPM_REGISTRY_URL = "https://registry.npmjs.org";
    expect(loadConfig().registry.npm.url).toBe("http://registry-npm:4873");

    // ② 事故形态：执行器键显式置空（本仓 .env 的真实值）不影响 admin 的取值
    process.env.NPM_REGISTRY_URL = "";
    expect(loadConfig().registry.npm.url).toBe("http://registry-npm:4873");

    // ③ 未设 admin 键时兼容旧部署（只配了 NPM_REGISTRY_URL 的容器外场景）
    delete process.env.ADMIN_NPM_REGISTRY_URL;
    process.env.NPM_REGISTRY_URL = "http://registry.internal:4873";
    expect(loadConfig().registry.npm.url).toBe("http://registry.internal:4873");

    // ④ 两者都没有才回退 localhost（既有行为，逐字节不变）
    delete process.env.NPM_REGISTRY_URL;
    expect(loadConfig().registry.npm.url).toBe("http://localhost:4873");
  });

  it("R-12: registers metricsStream section with defaults (maxGlobal 32 / interval 3000 / idlePing 15000)", () => {
    delete process.env.METRICS_STREAM_MAX_GLOBAL;
    delete process.env.METRICS_STREAM_INTERVAL_MS;
    delete process.env.METRICS_STREAM_IDLE_PING_MS;
    const cfg = loadConfig();
    expect(cfg.metricsStream.maxStreamsGlobal).toBe(32);
    expect(cfg.metricsStream.intervalMs).toBe(3000);
    expect(cfg.metricsStream.idlePingMs).toBe(15000);
  });

  it("R-12: metricsStream env overrides are honored", () => {
    process.env.METRICS_STREAM_MAX_GLOBAL = "64";
    process.env.METRICS_STREAM_INTERVAL_MS = "1500";
    process.env.METRICS_STREAM_IDLE_PING_MS = "5000";
    const cfg = loadConfig();
    expect(cfg.metricsStream.maxStreamsGlobal).toBe(64);
    expect(cfg.metricsStream.intervalMs).toBe(1500);
    expect(cfg.metricsStream.idlePingMs).toBe(5000);
  });

  it("R-12: registers executionsStream.idlePingMs (default 30000, env overridable)", () => {
    delete process.env.EXECUTIONS_STREAM_IDLE_PING_MS;
    expect(loadConfig().executionsStream.idlePingMs).toBe(30000);
    process.env.EXECUTIONS_STREAM_IDLE_PING_MS = "45000";
    expect(loadConfig().executionsStream.idlePingMs).toBe(45000);
  });

  // ── 本轮审计收口（F-1 / F-5b / F-6）─────────────────────────────────────
  it("F-1: registers scheduler.reconcileEvery from SCHEDULER_RECONCILE_EVERY (default 5)", () => {
    delete process.env.SCHEDULER_RECONCILE_EVERY;
    expect(loadConfig().scheduler.reconcileEvery).toBe(5);
    process.env.SCHEDULER_RECONCILE_EVERY = "10";
    expect(loadConfig().scheduler.reconcileEvery).toBe(10);
  });

  it("F-1: scheduler.reconcileEvery 非法值回退 5（消费侧自愈路径不做关闭语义）", () => {
    for (const bad of ["0", "-3", "abc"]) {
      process.env.SCHEDULER_RECONCILE_EVERY = bad;
      expect(loadConfig().scheduler.reconcileEvery).toBe(5);
    }
  });

  it("F-5b: registers agent.mediaRetentionDays from AGENT_MEDIA_RETENTION_DAYS (default 7)", () => {
    delete process.env.AGENT_MEDIA_RETENTION_DAYS;
    expect(loadConfig().agent.mediaRetentionDays).toBe(7);
    process.env.AGENT_MEDIA_RETENTION_DAYS = "14";
    expect(loadConfig().agent.mediaRetentionDays).toBe(14);
  });

  it("F-5b: agent.mediaRetentionDays 非法值回退 7（与消费方旧运行时回退一致）", () => {
    for (const bad of ["0", "-3", "abc"]) {
      process.env.AGENT_MEDIA_RETENTION_DAYS = bad;
      expect(loadConfig().agent.mediaRetentionDays).toBe(7);
    }
  });

  it("F-6: registers ai.openaiMaxTokens from OPENAI_MAX_TOKENS (default 500 = 旧硬编码)", () => {
    delete process.env.OPENAI_MAX_TOKENS;
    expect(loadConfig().ai.openaiMaxTokens).toBe(500);
    process.env.OPENAI_MAX_TOKENS = "2048";
    expect(loadConfig().ai.openaiMaxTokens).toBe(2048);
    process.env.OPENAI_MAX_TOKENS = "abc";
    expect(loadConfig().ai.openaiMaxTokens).toBe(500);
  });

  // ── PERF-1 / PERF-2（后端性能项）────────────────────────────────────────
  it("PERF-1: registers database.slowQueryMs from DB_SLOW_QUERY_MS (default 1000ms)", () => {
    delete process.env.DB_SLOW_QUERY_MS;
    expect(loadConfig().database.slowQueryMs).toBe(1000);
    process.env.DB_SLOW_QUERY_MS = "250";
    expect(loadConfig().database.slowQueryMs).toBe(250);
    // 0 = 显式关闭（必须原样透传，不能被 `|| 1000` 吃掉）
    process.env.DB_SLOW_QUERY_MS = "0";
    expect(loadConfig().database.slowQueryMs).toBe(0);
  });

  it("PERF-2: registers systemConfig.cacheTtlMs from SYSTEM_CONFIG_CACHE_TTL_MS (default 1000ms)", () => {
    delete process.env.SYSTEM_CONFIG_CACHE_TTL_MS;
    expect(loadConfig().systemConfig.cacheTtlMs).toBe(1000);
    process.env.SYSTEM_CONFIG_CACHE_TTL_MS = "5000";
    expect(loadConfig().systemConfig.cacheTtlMs).toBe(5000);
    // 0 = 关闭（同上：不能被 `|| 1000` 吃掉，否则「关掉缓存」变成「缓 1s」）
    process.env.SYSTEM_CONFIG_CACHE_TTL_MS = "0";
    expect(loadConfig().systemConfig.cacheTtlMs).toBe(0);
  });
});

describe("SEC-01/04 non-production lenient posture", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV, NODE_ENV: "development" };
    delete process.env.JWT_EXPIRES_IN;
    delete process.env.SEC_SECRETS_KEY;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  it("does not fail-fast on missing SEC_SECRETS_KEY or long/invalid JWT_EXPIRES_IN", () => {
    process.env.JWT_EXPIRES_IN = "7d";
    expect(() => {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("./configuration");
      });
    }).not.toThrow();
  });
});

describe("parseJwtExpiresIn (SEC-01 duration validator)", () => {
  it("accepts s/m/h/d durations within the 24h cap", () => {
    expect(parseJwtExpiresIn("30s")).toBe(30_000);
    expect(parseJwtExpiresIn("15m")).toBe(15 * 60_000);
    expect(parseJwtExpiresIn("1h")).toBe(3_600_000);
    expect(parseJwtExpiresIn("1d")).toBe(JWT_EXPIRES_IN_MAX_MS);
  });

  it("rejects malformed format and durations over 24h", () => {
    expect(() => parseJwtExpiresIn("abc")).toThrow(/格式非法/);
    expect(() => parseJwtExpiresIn("")).toThrow(/格式非法/);
    expect(() => parseJwtExpiresIn("7d")).toThrow(/24h/);
    expect(() => parseJwtExpiresIn("25h")).toThrow(/24h/);
  });
});
