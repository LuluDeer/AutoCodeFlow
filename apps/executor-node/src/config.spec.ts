import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('executor-node config admin API URLs', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.ADMIN_API_URLS;
    delete process.env.ADMIN_API_URL_INTERNAL;
    delete process.env.ADMIN_API_URL;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('uses ADMIN_API_URLS when explicitly configured', async () => {
    process.env.ADMIN_API_URL = 'http://admin-public:3105';
    process.env.ADMIN_API_URL_INTERNAL = 'http://admin-internal:3105';
    process.env.ADMIN_API_URLS = ' http://admin-a:3105, http://admin-b:3105 ';

    const { config } = await import('./config');

    expect(config.adminApiUrls).toEqual([
      'http://admin-a:3105',
      'http://admin-b:3105',
    ]);
  });

  it('falls back to ADMIN_API_URL_INTERNAL before ADMIN_API_URL', async () => {
    process.env.ADMIN_API_URL = 'http://admin-public:3105';
    process.env.ADMIN_API_URL_INTERNAL = 'http://admin-internal:3105';

    const { config } = await import('./config');

    expect(config.adminApiUrl).toBe('http://admin-public:3105');
    expect(config.adminApiUrlInternal).toBe('http://admin-internal:3105');
    expect(config.adminApiUrls).toEqual(['http://admin-internal:3105']);
  });

  it('falls back to ADMIN_API_URL when no internal URL is configured', async () => {
    process.env.ADMIN_API_URL = 'http://admin-public:3105';

    const { config } = await import('./config');

    expect(config.adminApiUrlInternal).toBe('http://admin-public:3105');
    expect(config.adminApiUrls).toEqual(['http://admin-public:3105']);
  });
});

describe('executor-node config workDir (WORK_DIR)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.WORK_DIR;
    delete process.env.Work_Dir;
    delete process.env.work_dir;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults when unset', async () => {
    const { config } = await import('./config');
    expect(config.workDir).toBe('/tmp/autocodeflow/tasks');
  });

  it('uses exact WORK_DIR', async () => {
    process.env.WORK_DIR = 'D:/exact-workdir';
    const { config } = await import('./config');
    expect(config.workDir).toBe('D:/exact-workdir');
  });

  it('falls back to case variants (Work_Dir / work_dir) — Windows env 误配', async () => {
    process.env.Work_Dir = 'D:/mis-spelled';
    const { config } = await import('./config');
    expect(config.workDir).toBe('D:/mis-spelled');

    delete process.env.Work_Dir;
    process.env.work_dir = 'D:/lower';
    jest.resetModules();
    const { config: config2 } = await import('./config');
    expect(config2.workDir).toBe('D:/lower');
  });

  it('exact WORK_DIR wins over a case variant', async () => {
    process.env.WORK_DIR = 'D:/exact';
    process.env.work_dir = 'D:/variant';
    const { config } = await import('./config');
    expect(config.workDir).toBe('D:/exact');
  });

  it('reads process.env lazily (hot-reload via env mutation)', async () => {
    const { config } = await import('./config');
    expect(config.workDir).toBe('/tmp/autocodeflow/tasks');
    process.env.WORK_DIR = 'D:/reloaded';
    expect(config.workDir).toBe('D:/reloaded');
  });
});

describe('executor-node config npmRegistryToken (改动3)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.NPM_REGISTRY_TOKEN;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('optional, defaults to empty string', async () => {
    const { config } = await import('./config');
    expect(config.npmRegistryToken).toBe('');
  });

  it('reads NPM_REGISTRY_TOKEN when set', async () => {
    process.env.NPM_REGISTRY_TOKEN = 'verdaccio-token';
    const { config } = await import('./config');
    expect(config.npmRegistryToken).toBe('verdaccio-token');
  });
});

// E-37（DEEP_REVIEW 0ef3bbe）：版本号双事实源收敛——EXECUTOR_VERSION 不再是
// 手写常量，而是运行时从本包清单读取。本测试把「上报值 == package.json version」
// 钉成不变量：任何一处单独改版都会在这里红。
describe('executor-node EXECUTOR_VERSION single source (E-37)', () => {
  it('equals package.json version (no second hand-maintained copy)', async () => {
    const { EXECUTOR_VERSION } = await import('./config');

    const pkg = require('../package.json') as { version?: string };

    expect(pkg.version).toBeTruthy();
    expect(EXECUTOR_VERSION).toBe(pkg.version);
    expect(EXECUTOR_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('is read from the manifest, not hardcoded — the module has no version literal', async () => {
    // 反证：把清单换成另一个版本时上报值必须跟着变。直接改文件不现实，因此
    // 用 jest 的模块注册表把 ../package.json 替换成桩，再重新 require config。
    jest.resetModules();
    jest.doMock('../package.json', () => ({ version: '9.9.9' }));
    try {

      const { EXECUTOR_VERSION } = require('./config') as { EXECUTOR_VERSION: string };
      expect(EXECUTOR_VERSION).toBe('9.9.9');
    } finally {
      jest.dontMock('../package.json');
      jest.resetModules();
    }
  });
});

// E-04：SSRF 逃生阀的取值兼容性。历史注释与 SSRF 报错文案都写 `=1`，而实现
// 只认 'true'——照报错提示设置却不生效是个真陷阱（rollout selftest 首跑即因
// 缺该开关、部署被判 failed 而暴露）。两种写法都必须放行。
describe('executor-node config allowPrivateNetwork (E-04 escape hatch)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to false (fail-closed) when unset', async () => {
    const { config } = await import('./config');
    expect(config.allowPrivateNetwork).toBe(false);
  });

  it.each(['true', '1'])('accepts %s as enabled', async (value) => {
    process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = value;
    const { config } = await import('./config');
    expect(config.allowPrivateNetwork).toBe(true);
  });

  it.each(['false', '0', 'yes', ''])(
    'treats %s as disabled',
    async (value) => {
      process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = value;
      const { config } = await import('./config');
      expect(config.allowPrivateNetwork).toBe(false);
    },
  );
});

// ENV-BOOL 反证：executor-python 的 `executor_pull_mode: bool`（pydantic）按
// `TRUE/True/1/yes/on/t/y` 开 pull，node 侧此前只认严格小写 'true'。同一份
// `.env` 写 `EXECUTOR_PULL_MODE=TRUE`，python executor 进入 pull 而 node
// executor 仍是 push——注册自报的 dispatchMode 相反，NAT 部署下 node 端永远
// 收不到任务。此块钉住 node 与 pydantic 的取值口径一致。
describe('executor-node config pullMode (ENV-BOOL cross-end parity)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.EXECUTOR_PULL_MODE;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to false (push) when unset', async () => {
    const { config } = await import('./config');
    expect(config.pullMode).toBe(false);
  });

  it('treats empty string as false (push)', async () => {
    process.env.EXECUTOR_PULL_MODE = '';
    const { config } = await import('./config');
    expect(config.pullMode).toBe(false);
  });

  // 反证组：修复前这 9 个值在 node 侧全部得到 false（push），与 python 相反。
  it.each(['true', 'TRUE', 'True', '1', 'yes', 'YES', 'on', 't', 'y'])(
    'accepts %s as pull mode enabled (matches executor-python pydantic bool)',
    async (value) => {
      process.env.EXECUTOR_PULL_MODE = value;
      const { config } = await import('./config');
      expect(config.pullMode).toBe(true);
    },
  );

  it.each(['false', 'FALSE', '0', 'no', 'off', 'n', 'typo-value'])(
    'treats %s as disabled (push)',
    async (value) => {
      process.env.EXECUTOR_PULL_MODE = value;
      const { config } = await import('./config');
      expect(config.pullMode).toBe(false);
    },
  );

  it('trims surrounding whitespace before deciding', async () => {
    process.env.EXECUTOR_PULL_MODE = '  TRUE  ';
    const { config } = await import('./config');
    expect(config.pullMode).toBe(true);
  });
});

// AUTOFLOW-API-URL-01：任务 env 注入的 admin 基址优先级必须与 executor-python
// 的 `admin_api.get_admin_api_base_url()` 逐条对齐（external > internal > default），
// 也与本仓 `middleware/auth.ts::getAdminApiUrl` 同序——同一进程对"admin 在哪"
// 不能给出两个答案。
describe('resolveAdminApiBaseUrl priority (AUTOFLOW-API-URL-01)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.ADMIN_API_URL;
    delete process.env.ADMIN_API_URL_INTERNAL;
    delete process.env.ADMIN_API_URL_EXTERNAL;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  async function resolve(): Promise<{ fromConfig: string; fromHelper: string }> {
    const { config } = await import('./config');
    const { resolveAdminApiBaseUrl } = await import('./admin-api-url');
    return {
      fromConfig: resolveAdminApiBaseUrl(config),
      fromHelper: resolveAdminApiBaseUrl(config),
    };
  }

  it('external 优先于 internal 与 default（python 同序）', async () => {
    // 反证：把 resolveAdminApiBaseUrl 改回 `internal || default`，
    // 本例立即转红（会得到 internal）。
    process.env.ADMIN_API_URL = 'http://admin-default:3105';
    process.env.ADMIN_API_URL_INTERNAL = 'http://admin-internal:3105';
    process.env.ADMIN_API_URL_EXTERNAL = 'https://admin.example.com/api';
    const { fromConfig } = await resolve();
    expect(fromConfig).toBe('https://admin.example.com/api');
  });

  it('无 external 时用 internal', async () => {
    process.env.ADMIN_API_URL = 'http://admin-default:3105';
    process.env.ADMIN_API_URL_INTERNAL = 'http://admin-internal:3105';
    const { fromConfig } = await resolve();
    expect(fromConfig).toBe('http://admin-internal:3105');
  });

  it('两者都缺时回落到 default（既有行为不变）', async () => {
    process.env.ADMIN_API_URL = 'http://admin-default:3105';
    const { fromConfig } = await resolve();
    expect(fromConfig).toBe('http://admin-default:3105');
  });

  it('纯函数判定与 config 解耦（可直接喂形状相同的最小对象）', async () => {
    const { resolveAdminApiBaseUrl } = await import('./admin-api-url');
    expect(resolveAdminApiBaseUrl({})).toBe('');
    expect(
      resolveAdminApiBaseUrl({ adminApiUrlInternal: 'http://internal:3105' }),
    ).toBe('http://internal:3105');
    expect(
      resolveAdminApiBaseUrl({
        adminApiUrl: 'http://default:3105',
        adminApiUrlInternal: 'http://internal:3105',
        adminApiUrlExternal: 'https://public.example.com/api',
      }),
    ).toBe('https://public.example.com/api');
  });
});
// NETOPT-C P3: env 心跳间隔上下界钳制——热更闸门是 5..60，env 解析漏下界会让
// HEARTBEAT_INTERVAL_SECONDS=1 变成每秒一次心跳（违背同一契约）。
describe('executor-node config heartbeatIntervalSeconds env clamping (NETOPT-C P3)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.HEARTBEAT_INTERVAL_SECONDS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to 30 when unset', async () => {
    const { config } = await import('./config');
    expect(config.heartbeatIntervalSeconds).toBe(30);
  });

  it('clamps below 5 up to 5 (1 / -5 would otherwise beat every second)', async () => {
    process.env.HEARTBEAT_INTERVAL_SECONDS = '1';
    const { config } = await import('./config');
    expect(config.heartbeatIntervalSeconds).toBe(5);

    delete process.env.HEARTBEAT_INTERVAL_SECONDS;
    process.env.HEARTBEAT_INTERVAL_SECONDS = '-5';
    jest.resetModules();
    const { config: c2 } = await import('./config');
    expect(c2.heartbeatIntervalSeconds).toBe(5);
  });

  it('clamps above 60 down to 60 (NETOPT-9-5)', async () => {
    process.env.HEARTBEAT_INTERVAL_SECONDS = '300';
    const { config } = await import('./config');
    expect(config.heartbeatIntervalSeconds).toBe(60);
  });

  it('non-numeric falls back to 30', async () => {
    process.env.HEARTBEAT_INTERVAL_SECONDS = 'abc';
    const { config } = await import('./config');
    expect(config.heartbeatIntervalSeconds).toBe(30);
  });

  it('env=0 clamps to the lower bound 5, not the default 30 (NETOPT-F P3-2)', async () => {
    // 旧 `parseInt(...) || 30` 会把 0 吞成默认 30——语义应为钳到下界 5
    // （与 maxConcurrentTasks 已改 envInt 的语义对齐）。
    process.env.HEARTBEAT_INTERVAL_SECONDS = '0';
    const { config } = await import('./config');
    expect(config.heartbeatIntervalSeconds).toBe(5);
  });
});

// NETOPT-E P3-5: env maxConcurrentTasks 钳 1..10000——且 0 必须走下界钳制
// （旧 `|| 10` 把 0 吞成默认 10，语义未钉；负数/NaN/>10000 各有明确落点）。
describe('executor-node config maxConcurrentTasks env clamping (NETOPT-E P3-5)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.MAX_CONCURRENT_TASKS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to 10 when unset', async () => {
    const { config } = await import('./config');
    expect(config.maxConcurrentTasks).toBe(10);
  });

  it('clamps 0 up to 1 (not the 10 default — 0 must reach the clamp)', async () => {
    process.env.MAX_CONCURRENT_TASKS = '0';
    const { config } = await import('./config');
    expect(config.maxConcurrentTasks).toBe(1);
  });

  it('clamps negatives up to 1', async () => {
    process.env.MAX_CONCURRENT_TASKS = '-5';
    const { config } = await import('./config');
    expect(config.maxConcurrentTasks).toBe(1);
  });

  it('clamps above 10000 down to 10000 (E9 adoption bound)', async () => {
    process.env.MAX_CONCURRENT_TASKS = '50000';
    const { config } = await import('./config');
    expect(config.maxConcurrentTasks).toBe(10_000);
  });

  it('non-numeric falls back to 10', async () => {
    process.env.MAX_CONCURRENT_TASKS = 'abc';
    const { config } = await import('./config');
    expect(config.maxConcurrentTasks).toBe(10);
  });
});

// `_SECONDS`。此前只读 `_SECONDS`，于是桌面端用户填的值**完全不生效**
// （设置页承诺了、执行器不读）——而若真按秒解析，300000 会被钳成 86400 秒。
describe('executor-node config interpreterDownloadTimeoutMs', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS;
    delete process.env.INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('缺省 300s', async () => {
    const { config } = await import('./config');
    expect(config.interpreterDownloadTimeoutMs).toBe(300_000);
  });

  it('_SECONDS 键按秒解析（compose 既有语义不变）', async () => {
    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS = '120';
    const { config } = await import('./config');
    expect(config.interpreterDownloadTimeoutMs).toBe(120_000);
  });

  it('_MS 键按毫秒解析（桌面端设置页下发的键）', async () => {
    // 反证：删掉 config.ts 里读 `_MS` 的那一段，本例立即转红（会回落到 300s）。
    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS = '300000';
    const { config } = await import('./config');
    expect(config.interpreterDownloadTimeoutMs).toBe(300_000);
  });

  it('_MS 优先于 _SECONDS（更具体的键赢）', async () => {
    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS = '5000';
    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS = '120';
    const { config } = await import('./config');
    expect(config.interpreterDownloadTimeoutMs).toBe(5_000);
  });

  it('_MS 越界钳到 [1s, 24h]，不会变成 24 小时', async () => {
    // 用户把"毫秒"当"秒"填（300000 想表达 5 分钟）在 _SECONDS 下会变成
    // 24 小时——_MS 键下必须得到 5 分钟。
    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS = '300000';
    const { config } = await import('./config');
    expect(config.interpreterDownloadTimeoutMs).toBe(5 * 60 * 1000);

    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS = '1';
    const { config: c2 } = await import('./config');
    expect(c2.interpreterDownloadTimeoutMs).toBe(1_000);

    process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS = '999999999';
    const { config: c3 } = await import('./config');
    expect(c3.interpreterDownloadTimeoutMs).toBe(86_400_000);
  });
});

describe('executor-node config runtime version range (PYTHON_RUNTIME_VERSION_MIN/MAX, B-3)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.PYTHON_RUNTIME_VERSION_MIN;
    delete process.env.PYTHON_RUNTIME_VERSION_MAX;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('未配置时默认 3.7 ~ 3.14（CONTRACT.md §1.1，与 executor-python config.py 同源）', async () => {
    const { config } = await import('./config');
    expect(config.runtimeVersionMin).toBe('3.7');
    expect(config.runtimeVersionMax).toBe('3.14');
  });

  it('合法覆盖值直接生效', async () => {
    process.env.PYTHON_RUNTIME_VERSION_MIN = '3.9';
    process.env.PYTHON_RUNTIME_VERSION_MAX = '3.13';
    const { config } = await import('./config');
    expect(config.runtimeVersionMin).toBe('3.9');
    expect(config.runtimeVersionMax).toBe('3.13');
  });

  it('getter 惰性读 env（热重载：改 env 即生效）', async () => {
    const { config } = await import('./config');
    expect(config.runtimeVersionMin).toBe('3.7');
    process.env.PYTHON_RUNTIME_VERSION_MIN = '3.8';
    expect(config.runtimeVersionMin).toBe('3.8');
  });

  it('非法值 warn 后回落默认（不带补丁号、X.Y 格式硬校验）', async () => {
    process.env.PYTHON_RUNTIME_VERSION_MIN = 'v3.9'; // 非 X.Y
    process.env.PYTHON_RUNTIME_VERSION_MAX = '3.13.1'; // 带补丁号
    const { config } = await import('./config');
    expect(config.runtimeVersionMin).toBe('3.7');
    expect(config.runtimeVersionMax).toBe('3.14');
  });

  it('min > max 成对校验失败 → 整体回落默认（python 侧是启动硬失败，node 侧降级）', async () => {
    process.env.PYTHON_RUNTIME_VERSION_MIN = '3.13';
    process.env.PYTHON_RUNTIME_VERSION_MAX = '3.9';
    const { config } = await import('./config');
    expect(config.runtimeVersionMin).toBe('3.7');
    expect(config.runtimeVersionMax).toBe('3.14');
  });
});

// ---------------------------------------------------------------------------
// A-6: express.json 请求体上限（python 执行器无 100KB 限制，两端对齐 2MB）
// ---------------------------------------------------------------------------

describe('A-6 — JSON_BODY_LIMIT (express.json body ceiling)', () => {
  it('is 2mb (python parity: no 100KB glue ceiling on node)', async () => {
    const { JSON_BODY_LIMIT } = await import('./config');
    expect(JSON_BODY_LIMIT).toBe('2mb');
  });

  it('accepts a >100KB glue-size dispatch body and still rejects pathological ones', async () => {
    // 功能锚点：main.ts 用同一常量装配 express.json({ limit })——用同款装配
    // 方式验证 100KB~2MB 区间的载荷不再 413（express 默认上限的回归守卫），
    // 超过上限仍 fail-closed。
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const { JSON_BODY_LIMIT } = await import('./config');

    const app = express();
    app.use(express.json({ limit: JSON_BODY_LIMIT }));
    app.post('/api/execute', (_req, res) => {
      res.status(200).json({ status: 'accepted' });
    });

    // ~150KB 的 glueSource（> express 默认 100KB，< 2MB）
    const glueSource = 'x'.repeat(150 * 1024);
    await request(app)
      .post('/api/execute')
      .send({ executionId: 'exec-big-glue', task: { runtime: 'python' }, glueSource })
      .expect(200);

    // >2MB：fail-closed 413（PayloadTooLargeError）
    const tooBig = 'x'.repeat(3 * 1024 * 1024);
    await request(app)
      .post('/api/execute')
      .send({ executionId: 'exec-too-big', task: { runtime: 'python' }, glueSource: tooBig })
      .expect(413);
  });
});


// ---------------------------------------------------------------------------
// 本轮审计修复回归锁（P3-16 磁盘水位序校验 / P3-19 TASK_TIMEOUT_SECONDS NaN 回落）
// ---------------------------------------------------------------------------

// P3-16（对齐 executor-python config.py `_validate_disk_threshold_order`）：
// warn 必须 < critical，否则「紧急清理」防线永不触发而「拒新任务」提前生效。
// 误配时两者都回落默认（90/95）+ warn 日志（node 内嵌桌面端，配置手滑不应让
// 执行器起不来——与 python 抛 ValueError 的差异是刻意的）。
describe('executor-node config disk watermark ordering (P3-16)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.DISK_WARN_PERCENT;
    delete process.env.DISK_CRITICAL_PERCENT;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to warn=90 / critical=95 when unset', async () => {
    const { config } = await import('./config');
    expect(config.diskWarnPercent).toBe(90);
    expect(config.diskCriticalPercent).toBe(95);
  });

  it('warn >= critical resets BOTH to defaults (90/95) and logs a warning', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      process.env.DISK_WARN_PERCENT = '95';
      process.env.DISK_CRITICAL_PERCENT = '90';
      const { config } = await import('./config');
      expect(config.diskWarnPercent).toBe(90);
      expect(config.diskCriticalPercent).toBe(95);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('warn == critical resets BOTH to defaults (equal means overlapping semantics)', async () => {
    process.env.DISK_WARN_PERCENT = '90';
    process.env.DISK_CRITICAL_PERCENT = '90';
    const { config } = await import('./config');
    expect(config.diskWarnPercent).toBe(90);
    expect(config.diskCriticalPercent).toBe(95);
  });

  it('keeps a valid warn < critical pair untouched', async () => {
    process.env.DISK_WARN_PERCENT = '80';
    process.env.DISK_CRITICAL_PERCENT = '92';
    const { config } = await import('./config');
    expect(config.diskWarnPercent).toBe(80);
    expect(config.diskCriticalPercent).toBe(92);
  });
});

// P3-19：TASK_TIMEOUT_SECONDS 非法值（垃圾字符串）在解析层回落默认 300 + warn。
// 旧实现 parseInt 产出 NaN 并静默传播——accept 侧 Number.isFinite(NaN)=false 让
// 每一个派发都以 400「无效的任务超时」被拒（python 同场景是启动即失败，至少显式）。
describe('executor-node config taskTimeoutSeconds invalid value fallback (P3-19)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.TASK_TIMEOUT_SECONDS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('falls back to 300 (with a warning) on a garbage value instead of propagating NaN', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      process.env.TASK_TIMEOUT_SECONDS = 'abc';
      const { config } = await import('./config');
      expect(config.taskTimeoutSeconds).toBe(300);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps explicit 0 (unbounded) and valid integers intact', async () => {
    process.env.TASK_TIMEOUT_SECONDS = '0';
    let { config } = await import('./config');
    expect(config.taskTimeoutSeconds).toBe(0);

    jest.resetModules();
    delete process.env.TASK_TIMEOUT_SECONDS;
    process.env.TASK_TIMEOUT_SECONDS = '600';
    ({ config } = await import('./config'));
    expect(config.taskTimeoutSeconds).toBe(600);
  });

  it('defaults to 300 when unset or empty', async () => {
    let { config } = await import('./config');
    expect(config.taskTimeoutSeconds).toBe(300);

    jest.resetModules();
    process.env.TASK_TIMEOUT_SECONDS = '';
    ({ config } = await import('./config'));
    expect(config.taskTimeoutSeconds).toBe(300);
  });
});

// 第十一轮①/②/④：pull 节拍 / 心跳抖动 / 日志 flush 预算的默认值与 env 钳制。
describe('executor-node runtime hardening configs (round 11)', () => {
  const originalEnv = process.env;
  const KEYS = [
    'PULL_ERROR_BACKOFF_BASE_MS',
    'PULL_ERROR_BACKOFF_MAX_MS',
    'PULL_ERROR_BACKOFF_JITTER_RATIO',
    'PULL_IDLE_BACKOFF_MIN_MS',
    'PULL_IDLE_BACKOFF_MAX_MS',
    'HEARTBEAT_JITTER_RATIO',
    'LOG_FLUSH_MAX_ROUNDS',
    'LOG_FLUSH_TIME_BUDGET_MS',
    'LOG_FLUSH_SHUTDOWN_TIMEOUT_MS',
  ];

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    for (const key of KEYS) delete process.env[key];
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults', async () => {
    const { config } = await import('./config');
    expect(config.pullErrorBackoffBaseMs).toBe(500);
    expect(config.pullErrorBackoffMaxMs).toBe(30_000);
    expect(config.pullErrorBackoffJitterRatio).toBe(0.2);
    expect(config.pullIdleBackoffMinMs).toBe(200);
    expect(config.pullIdleBackoffMaxMs).toBe(1_000);
    expect(config.heartbeatJitterRatio).toBe(0.1);
    expect(config.logFlushMaxRounds).toBe(8);
    expect(config.logFlushTimeBudgetMs).toBe(2_000);
    expect(config.logFlushShutdownTimeoutMs).toBe(5_000);
  });

  it('clamps out-of-range env values', async () => {
    process.env.PULL_ERROR_BACKOFF_BASE_MS = '1';
    process.env.PULL_ERROR_BACKOFF_MAX_MS = '999999';
    process.env.PULL_ERROR_BACKOFF_JITTER_RATIO = '9';
    process.env.PULL_IDLE_BACKOFF_MIN_MS = '-5';
    process.env.PULL_IDLE_BACKOFF_MAX_MS = '99999';
    process.env.HEARTBEAT_JITTER_RATIO = '5';
    process.env.LOG_FLUSH_MAX_ROUNDS = '0';
    process.env.LOG_FLUSH_TIME_BUDGET_MS = '1';
    process.env.LOG_FLUSH_SHUTDOWN_TIMEOUT_MS = '1';

    const { config } = await import('./config');
    expect(config.pullErrorBackoffBaseMs).toBe(50);
    expect(config.pullErrorBackoffMaxMs).toBe(600_000);
    expect(config.pullErrorBackoffJitterRatio).toBe(1);
    expect(config.pullIdleBackoffMinMs).toBe(0);
    expect(config.pullIdleBackoffMaxMs).toBe(10_000);
    expect(config.heartbeatJitterRatio).toBe(0.5);
    expect(config.logFlushMaxRounds).toBe(1);
    expect(config.logFlushTimeBudgetMs).toBe(50);
    expect(config.logFlushShutdownTimeoutMs).toBe(100);
  });
});

describe('executor-node config taskMemoryWatchdogIntervalMs (R111 clamp)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.TASK_MEMORY_WATCHDOG_INTERVAL_MS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('defaults to 2000 when unset', async () => {
    const { config } = await import('./config');
    expect(config.taskMemoryWatchdogIntervalMs).toBe(2000);
  });

  it.each(['0', '-1', 'abc', '1'])('clamps invalid/small value %s to >= 100ms', async (raw) => {
    process.env.TASK_MEMORY_WATCHDOG_INTERVAL_MS = raw;
    const { config } = await import('./config');
    expect(config.taskMemoryWatchdogIntervalMs).toBeGreaterThanOrEqual(100);
  });

  it('keeps a valid large value', async () => {
    process.env.TASK_MEMORY_WATCHDOG_INTERVAL_MS = '5000';
    const { config } = await import('./config');
    expect(config.taskMemoryWatchdogIntervalMs).toBe(5000);
  });
});

// ---------------------------------------------------------------------------
// P2-D：WORK_DIR 属主/权限校验（ensureWorkDirSafe）
// ---------------------------------------------------------------------------
describe('executor-node config ensureWorkDirSafe (P2-D WORK_DIR owner/mode)', () => {
  const itPosix = process.platform === 'win32' ? it.skip : it;
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2d-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    jest.restoreAllMocks();
  });

  it('creates a missing WORK_DIR and hardens it to 0700', async () => {
    const { ensureWorkDirSafe } = await import('./config');
    const root = makeTempDir();
    const dir = path.join(root, 'nested', 'tasks');

    expect(ensureWorkDirSafe(dir)).toBe(path.resolve(dir));
    const stats = fs.statSync(dir);
    expect(stats.isDirectory()).toBe(true);
    if (process.platform !== 'win32') {
      expect(stats.mode & 0o777).toBe(0o700);
    }
  });

  itPosix('tightens group/other-accessible existing dir to 0700 and warns', async () => {
    const { ensureWorkDirSafe } = await import('./config');
    const { logger } = await import('./logger');
    const dir = makeTempDir();
    fs.chmodSync(dir, 0o777);
    const warn = jest.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);

    ensureWorkDirSafe(dir);

    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('P2-D'));
  });

  itPosix('rejects a symlink WORK_DIR (does not follow it)', async () => {
    const { ensureWorkDirSafe } = await import('./config');
    const root = makeTempDir();
    const real = path.join(root, 'real');
    fs.mkdirSync(real, { mode: 0o700 });
    const link = path.join(root, 'link');
    fs.symlinkSync(real, link, 'dir');

    expect(() => ensureWorkDirSafe(link)).toThrow(/符号链接/);
  });

  itPosix('rejects a WORK_DIR owned by another uid', async () => {
    const { ensureWorkDirSafe } = await import('./config');
    const dir = makeTempDir();
    const current = typeof process.geteuid === 'function' ? process.geteuid() : 0;
    jest.spyOn(process, 'geteuid').mockReturnValue(current + 10_000);

    expect(() => ensureWorkDirSafe(dir)).toThrow(/属主/);
  });

  it('rejects a regular file used as WORK_DIR', async () => {
    const { ensureWorkDirSafe } = await import('./config');
    const file = path.join(makeTempDir(), 'not-a-dir');
    fs.writeFileSync(file, 'x');

    expect(() => ensureWorkDirSafe(file)).toThrow(/不是目录/);
  });
});
