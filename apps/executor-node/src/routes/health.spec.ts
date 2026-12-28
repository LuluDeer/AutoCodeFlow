import request from 'supertest';
import express from 'express';
import * as http from 'http';
import * as os from 'os';

const mockConfig: {
  adminApiUrl: string;
  adminApiUrlInternal: string;
  adminApiUrlExternal?: string;
  adminApiUrls?: string[];
  appName: string;
  executorAddress: string;
  maxConcurrentTasks: number;
  token: string;
} = {
  adminApiUrl: 'http://admin-public:3105',
  adminApiUrlInternal: 'http://admin-internal:3105',
  adminApiUrlExternal: '',
  adminApiUrls: undefined,
  appName: 'test-executor',
  executorAddress: 'localhost:3002',
  maxConcurrentTasks: 10,
  token: 'test-token',
};

const mockGetCurrentAdminUrl = jest.fn<string | undefined, []>(() => undefined);
jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: () => mockGetCurrentAdminUrl(),
}));

// R67-C4：/health/admin-status 现在走生成的 AdminStatus 出站自校验，而
// `executorVersion` / `protocolVersion` 是**必填**键——mock 里必须给出真实值，
// 否则 res.json 会把 undefined 键丢掉、自校验直接把 500 抛出来（这正是 self-check
// 该有的牙齿，不是把校验放松的理由）。
jest.mock('../config', () => ({
  config: mockConfig,
  EXECUTOR_VERSION: '1.2.3-test',
  PROTOCOL_VERSION: 9,
}));
// A3: 就绪用例要把内存水位钉死（`os.freemem` 与 `os.cpus` 一样不可重定义，
// jest.spyOn 会抛 "Cannot redefine property"），否则 ready/503 会随 CI 机器
// 内存水位随机翻转。固定为「已用 10%」，远低于就绪阈值 90%。
jest.mock('os', () => {
  const actual = jest.requireActual('os');
  let cpuTick = 0;
  return {
    ...actual,
    freemem: () => actual.totalmem() * 0.9,
    cpus: () => {
      cpuTick += 1;
      return [
        {
          model: 'mock-cpu',
          speed: 2400,
          times: { user: cpuTick * 10, nice: 0, sys: cpuTick * 5, idle: cpuTick * 85, irq: 0 },
        },
      ];
    },
  };
});
jest.mock('../scheduler', () => ({ runningCount: jest.fn(() => 0) }));
jest.mock('../task-worker', () => ({
  taskWorkerManager: {
    getStats: jest.fn(() => ({ idle: true })),
  },
}));

import {
  buildAdminHealthPath,
  buildAdminHealthRequestOptions,
  checkAdminApi,
  healthRouter,
  resetCpuSampleForTest,
  sampleCpuPercent,
  sendCheckedPayload,
} from './health';
// A3-C：就绪出参契约用生成的 schema 现校验
// R67-C4（Wave31）：/health 与 /health/admin-status 同批进出口自校验
import {
  AdminStatusSchema,
  HealthReadyResponseSchema,
  HealthStatusSchema,
} from '../generated/protocol.schemas';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP server address');
      resolve(address.port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('health route admin API probing', () => {
  let server: http.Server | undefined;
  let requestedPaths: string[];

  beforeEach(() => {
    requestedPaths = [];
    mockConfig.adminApiUrl = 'http://admin-public:3105';
    mockConfig.adminApiUrlInternal = 'http://admin-internal:3105';
    mockConfig.adminApiUrlExternal = '';
    mockConfig.adminApiUrls = undefined;
    mockConfig.token = 'test-token';
    mockGetCurrentAdminUrl.mockReset();
    mockGetCurrentAdminUrl.mockReturnValue(undefined);
    delete process.env.EXECUTOR_SHARED_TOKEN;
    delete process.env.EXECUTOR_SECRET;
  });

  afterEach(async () => {
    delete process.env.EXECUTOR_SHARED_TOKEN;
    delete process.env.EXECUTOR_SECRET;
    mockConfig.adminApiUrlExternal = '';
    mockConfig.adminApiUrls = undefined;
    mockGetCurrentAdminUrl.mockReset();
    mockGetCurrentAdminUrl.mockReturnValue(undefined);
    resetCpuSampleForTest();
    if (server) {
      await close(server);
      server = undefined;
    }
  });

  it('builds a single /api/health path for service-root and /api base URLs', () => {
    expect(buildAdminHealthPath(new URL('http://admin:3105'))).toBe('/api/health');
    expect(buildAdminHealthPath(new URL('http://admin:3105/'))).toBe('/api/health');
    expect(buildAdminHealthPath(new URL('http://admin:3105/api/'))).toBe('/api/health');
    expect(buildAdminHealthPath(new URL('http://admin:3105/base'))).toBe('/base/api/health');
  });

  it('builds HTTPS request options with the default 443 port', () => {
    expect(buildAdminHealthRequestOptions(new URL('https://admin-internal.example.com'))).toEqual(
      expect.objectContaining({
        hostname: 'admin-internal.example.com',
        port: 443,
        path: '/api/health',
        method: 'GET',
      }),
    );
  });

  it('checks the internal admin API URL before the public URL', async () => {
    server = http.createServer((req, res) => {
      requestedPaths.push(req.url || '');
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrl = 'http://admin-public.invalid:3105';
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;

    await expect(checkAdminApi()).resolves.toBe(true);

    expect(requestedPaths).toEqual(['/api/health']);
  });

  it('P2: probes getCurrentAdminUrl() first (HA ADMIN_API_URLS / live failover)', async () => {
    server = http.createServer((req, res) => {
      requestedPaths.push(req.url || '');
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrl = 'http://admin-public.invalid:3105';
    mockConfig.adminApiUrlInternal = 'http://admin-internal.invalid:3105';
    mockGetCurrentAdminUrl.mockReturnValue(`http://127.0.0.1:${port}`);

    await expect(checkAdminApi()).resolves.toBe(true);
    expect(requestedPaths).toEqual(['/api/health']);
  });

  it('P2: respects config.adminApiUrls and config.adminApiUrlExternal when admin-client is uninitialized or primary fails', async () => {
    server = http.createServer((req, res) => {
      requestedPaths.push(req.url || '');
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrl = 'http://admin-public.invalid:3105';
    mockConfig.adminApiUrlInternal = 'http://admin-internal.invalid:3105';

    // 1. ADMIN_API_URLS respected when getCurrentAdminUrl() is undefined
    mockConfig.adminApiUrls = [`http://127.0.0.1:${port}`];
    await expect(checkAdminApi()).resolves.toBe(true);
    expect(requestedPaths).toEqual(['/api/health']);

    // 2. ADMIN_API_URL_EXTERNAL respected when ADMIN_API_URLS is unset
    requestedPaths = [];
    mockConfig.adminApiUrls = undefined;
    mockConfig.adminApiUrlExternal = `http://127.0.0.1:${port}`;
    await expect(checkAdminApi()).resolves.toBe(true);
    expect(requestedPaths).toEqual(['/api/health']);

    // 3. Secondary fallback to ADMIN_API_URL_EXTERNAL if getCurrentAdminUrl() fails
    requestedPaths = [];
    mockGetCurrentAdminUrl.mockReturnValue('http://127.0.0.1:1');
    mockConfig.adminApiUrlExternal = `http://127.0.0.1:${port}`;
    await expect(checkAdminApi()).resolves.toBe(true);
    expect(requestedPaths).toEqual(['/api/health']);
  });

  it('reports tokenValid from runtime executor token env', async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}`;
    mockConfig.token = '';
    process.env.EXECUTOR_SECRET = 'legacy-token';

    const app = express();
    app.use('/', healthRouter);

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.tokenValid).toBe(true);
  });

  it('NETOPT-C P3: /health/ready returns 503 while the executor is shutting down (drain window)', async () => {
    const shutdownState = require('../shutdown-state') as {
      setExecutorShuttingDown: (v: boolean) => void;
      resetShutdownStateForTest: () => void;
    };
    shutdownState.setExecutorShuttingDown(true);
    try {
      const app = express();
      app.use('/', healthRouter);
      const res = await request(app).get('/health/ready');
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('not_ready');
      expect(res.body.reason).toMatch(/执行器正在停机/);
    } finally {
      shutdownState.resetShutdownStateForTest();
    }
  });

  it('reports adminApiReachable on GET /health', async () => {
    server = http.createServer((req, res) => {
      requestedPaths.push(req.url || '');
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}`;

    const app = express();
    app.use('/', healthRouter);

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.adminApiReachable).toBe(true);
    expect(res.body.appName).toBe('test-executor');
    expect(requestedPaths).toEqual(['/api/health']);
  });

  // P1-1（本轮审计）：/token 409 慢性冲突态经 /health 与 /health/admin-status
  // 暴露。auth.ts 在 409 时置位 heartbeat-state 的 registrationConflict，成功
  // 取回 token 即清除；这里直接驱动 heartbeat-state 验证两个暴露面的翻转。
  it('P1-1: exposes registrationConflict on /health and /health/admin-status, flipping with the token chain', async () => {
    const heartbeatState = require('../heartbeat-state') as {
      setRegistrationConflict: (v: boolean) => void;
      resetAdminStatusForTest: () => void;
    };
    server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}`;

    const app = express();
    app.use('/', healthRouter);

    try {
      heartbeatState.resetAdminStatusForTest();

      // 默认：无冲突。
      const calm = await request(app).get('/health');
      expect(calm.body.registrationConflict).toBe(false);
      const calmStatus = await request(app).get('/health/admin-status');
      expect(calmStatus.body.registrationConflict).toBe(false);

      // 409 置位 → 两个暴露面都为 true。
      heartbeatState.setRegistrationConflict(true);
      const conflicted = await request(app).get('/health');
      expect(conflicted.body.registrationConflict).toBe(true);
      const conflictedStatus = await request(app).get('/health/admin-status');
      expect(conflictedStatus.body.registrationConflict).toBe(true);

      // token 链恢复（auth.ts clearTokenConflict）→ 撤销。
      heartbeatState.setRegistrationConflict(false);
      const healed = await request(app).get('/health');
      expect(healed.body.registrationConflict).toBe(false);
    } finally {
      heartbeatState.resetAdminStatusForTest();
    }
  });
});

// E-20（DEEP_REVIEW 0ef3bbe）：探针端点与 Windows 指标口径。
describe('health probes (E-20)', () => {
  // A3: 就绪用例需要起本地 admin 存根来钉死「可达 / 不可达」两个方向。
  let server: http.Server | undefined;

  function buildApp(): express.Express {
    const app = express();
    app.use('/', healthRouter);
    return app;
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    resetCpuSampleForTest();
    if (server) {
      await close(server);
      server = undefined;
    }
  });

  it('serves the canonical liveness/readiness paths (/health/live, /health/ready)', async () => {
    const app = buildApp();

    const live = await request(app).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.text).toBe('OK');

    const ready = await request(app).get('/health/ready');
    // 200 ready / 503 not_ready 都合法（取决于跑测试的机器负载），但路径必须存在
    // 且载荷是二者之一——旧实现的漂移路径（python 用 /health/readiness）在这里 404。
    // A3: status 值由契约统一为 ready/not_ready（旧值 'unready' 已废弃）。
    expect([200, 503]).toContain(ready.status);
    expect(['ready', 'not_ready']).toContain(ready.body.status);
  });

  // A3（executor-protocol）：就绪判定的三方 parity——node 原先只看资源、python
  // 只看 admin 连通性，各缺一块。现在两侧都是「资源 + admin 连通性」，形状与
  // 状态码统一（ready→200 / not_ready→503，reason 非空）。见 protocol.json。
  it('reports 503 not_ready with a reason when admin-api is unreachable (A3)', async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = 500;
      res.end('down');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;

    const app = buildApp();
    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('not_ready');
    expect(typeof res.body.reason).toBe('string');
    expect(res.body.reason).toContain('admin-api 不可达');
    // 运维要能直接从探针响应看出探的是哪个地址
    expect(res.body.reason).toContain('/api/health');
  });

  it('reports 200 ready when admin-api is reachable and resources are ample (A3)', async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;

    const app = buildApp();
    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });

  // A3-C 反证有牙：ready / not_ready 两个分支的真实出参都必须被**生成的**
  // HealthReadyResponse 接受——status 值域或形状漂移（如退回旧值 'unready'）立即红。
  it('ready (200) body conforms to the generated HealthReadyResponse schema', async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;

    const res = await request(buildApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(HealthReadyResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it('not_ready (503) body conforms to the generated HealthReadyResponse schema', async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = 500;
      res.end('down');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;

    const res = await request(buildApp()).get('/health/ready');
    expect(res.status).toBe(503);
    expect(HealthReadyResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it('derives CPU% from os.cpus() time deltas — cross-platform, unlike loadavg (Windows≡0)', () => {
    // loadavg() 在 Windows 恒为 [0,0,0]（旧实现因此把 CPU 恒报 0）。本测试用
    // 合成 cpus() 时间片证明取值走的是「相邻采样差分」而不是 loadavg。
    // os.cpus 在现代 Node 上是不可重定义属性（jest.spyOn 会抛），因此采样器
    // 接受一个注入的 reader。
    const cpu = (busy: number, idle: number) => [{
      model: 'x', speed: 1,
      times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
    }] as unknown as os.CpuInfo[];

    let current = cpu(100, 100);
    const readCpus = () => current;

    resetCpuSampleForTest();
    expect(sampleCpuPercent(readCpus)).toBe(0); // 首个采样只建立基线

    current = cpu(150, 150); // Δbusy=50, Δtotal=100
    expect(sampleCpuPercent(readCpus)).toBeCloseTo(50, 5);

    current = cpu(200, 200); // Δbusy=50, Δtotal=100
    expect(sampleCpuPercent(readCpus)).toBeCloseTo(50, 5);
  });

  it('clamps the CPU sample to 100 and never goes negative on a clock reset', () => {
    const cpu = (busy: number, idle: number) => [{
      model: 'x', speed: 1,
      times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
    }] as unknown as os.CpuInfo[];

    let current = cpu(1000, 1000);
    const readCpus = () => current;

    resetCpuSampleForTest();
    sampleCpuPercent(readCpus);
    // 时间片回绕（Δtotal <= 0）不得产出 NaN/负值
    current = cpu(0, 0);
    const value = sampleCpuPercent(readCpus);
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(100);
  });

  it('reports diskUsage as a percentage or null — never the old -1 sentinel', async () => {
    const res = await request(buildApp()).get('/health');

    expect(res.status).toBe(200);
    if (res.body.diskUsage !== null) {
      expect(typeof res.body.diskUsage).toBe('number');
      expect(res.body.diskUsage).toBeGreaterThanOrEqual(0);
    }
    expect(res.body.diskUsage).not.toBe(-1);
    expect(typeof res.body.cpuUsage).toBe('number');
    expect(res.body.cpuUsage).toBeGreaterThanOrEqual(0);
    expect(res.body.cpuUsage).toBeLessThanOrEqual(100);
  });

  it('keeps the degraded verdict consistent with the reported metrics (null disk must not degrade)', async () => {
    const res = await request(buildApp()).get('/health');
    const { cpuUsage, memUsage, diskUsage } = res.body;

    const expectedHealthy =
      cpuUsage < 80 && memUsage < 80 && (diskUsage === null || diskUsage < 90);
    expect(res.body.status).toBe(expectedHealthy ? 'healthy' : 'degraded');
  });
});

// R67-C4/C5（Wave31）：健康面进协议（出站自校验）+ 探针路径两端对称。
//
// C4 的实测缺口：`/health` 与 `/health/admin-status` 一直是裸 `res.json`，没有
// 像 `/health/ready` 那样的**生成 schema 出站自校验**；而 `/health/admin-status`
// 恰恰是桌面在线/离线判定的唯一结构化判据（executor-desktop applyAdminStatus）。
// C5：node 有 `/health/live` 但没有 `/health/readiness`，python 反过来——
// 同一套探针宿主管两种执行器时，缺的那条路径会 404，而多数探针把 404 读成
// 「路径错」直接判死。
describe('R67-C4/C5: 健康面契约与探针路径对称', () => {
  let server: http.Server | undefined;

  function buildApp(): express.Express {
    const app = express();
    app.use('/', healthRouter);
    return app;
  }

  async function adminStub(statusCode: number): Promise<void> {
    server = http.createServer((_req, res) => {
      res.statusCode = statusCode;
      res.end(statusCode === 200 ? 'ok' : 'down');
    });
    const port = await listen(server);
    mockConfig.adminApiUrlInternal = `http://127.0.0.1:${port}/api/`;
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    resetCpuSampleForTest();
    if (server) {
      await close(server);
      server = undefined;
    }
  });

  it('C5: /health/readiness 是 /health/ready 的 deprecated 别名——同状态码、同载荷', async () => {
    await adminStub(200);
    const app = buildApp();

    const ready = await request(app).get('/health/ready');
    const alias = await request(app).get('/health/readiness');

    expect(alias.status).toBe(ready.status);
    expect(alias.body).toEqual(ready.body);
    // 别名走的是**同一个 handler**（不是第二份判定），故 ready 分支必然一致。
    expect(alias.body.status).toBe('ready');
  });

  it('C5: 停机排水窗口内别名与规范路径同样回 503 not_ready（别名不得绕过排水判定）', async () => {
    const shutdownState = require('../shutdown-state') as {
      setExecutorShuttingDown: (v: boolean) => void;
      resetShutdownStateForTest: () => void;
    };
    shutdownState.setExecutorShuttingDown(true);
    try {
      const app = buildApp();
      const ready = await request(app).get('/health/ready');
      const alias = await request(app).get('/health/readiness');

      expect(ready.status).toBe(503);
      expect(ready.body.status).toBe('not_ready');
      expect(alias.status).toBe(503);
      expect(alias.body.status).toBe('not_ready');
      expect(alias.body.reason).toMatch(/执行器正在停机/);
    } finally {
      shutdownState.resetShutdownStateForTest();
    }
  });

  it('C5: 两端探针路径对称——node 必须有 /health/live 与 /health/readiness', async () => {
    await adminStub(200);
    const app = buildApp();

    const live = await request(app).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.text).toBe('OK');

    // 别名存在性（path 404 会让存量容器探针判死，而不是判「不健康」）
    const alias = await request(app).get('/health/readiness');
    expect([200, 503]).toContain(alias.status);
  });

  it('C4: /health 出参满足生成的 HealthStatus（含 canonical cpuUsage/memUsage 与状态枚举）', async () => {
    await adminStub(200);
    const res = await request(buildApp()).get('/health');

    expect(res.status).toBe(200);
    expect(HealthStatusSchema.safeParse(res.body).success).toBe(true);
    // D-1：canonical 键在这端必须是 cpuUsage/memUsage（旧 python 键 cpu/mem 不该出现）
    expect(typeof res.body.cpuUsage).toBe('number');
    expect(typeof res.body.memUsage).toBe('number');
    expect(res.body.cpu).toBeUndefined();
    expect(res.body.mem).toBeUndefined();
    // D-2：状态枚举统一为 healthy|degraded（旧值 'ok' 必须被拒）
    expect(['healthy', 'degraded']).toContain(res.body.status);
  });

  it('C4: /health/admin-status 出参满足生成的 AdminStatus，且恰好那 10 个键（strictObject）', async () => {
    await adminStub(200);
    const res = await request(buildApp()).get('/health/admin-status');

    expect(res.status).toBe(200);
    expect(AdminStatusSchema.safeParse(res.body).success).toBe(true);
    expect(Object.keys(res.body).sort()).toEqual([
      'adminApiReachable',
      'executorVersion',
      'heartbeatStatus',
      'lastHeartbeatTime',
      'protocolVersion',
      'registered',
      'registration',
      'registrationConflict',
      'timestamp',
      'uptimeSec',
    ]);
    // 三态：启动早期是 unknown，不得被压成 failed/registered
    expect(['unknown', 'registered', 'failed']).toContain(res.body.registration);
    expect(['ok', 'failed', 'unknown']).toContain(res.body.heartbeatStatus);
  });

  it('C4 反证有牙：出站自校验对漂移的载荷抛错 ⇒ 500（不是静默发出去）', async () => {
    const app = express();
    // 正例控制组：合法的最小载荷必须 200（否则「永远 500」也能让下面的负例通过）
    app.get('/ok-probe', (_req, res) => {
      sendCheckedPayload(
        res,
        {
          status: 'healthy',
          appName: 'x',
          address: 'y',
          cpuUsage: 1,
          memUsage: 2,
          adminApiReachable: true,
          tokenValid: true,
          lastHeartbeat: null,
        },
        HealthStatusSchema,
        '/ok-probe',
        'HealthStatus',
      );
    });
    // 负例：少一个**必填** canonical 键（旧实现只发 cpu/mem 的形态）
    app.get('/missing-cpu-probe', (_req, res) => {
      sendCheckedPayload(res, { status: 'healthy', appName: 'x' }, HealthStatusSchema, '/missing-cpu-probe', 'HealthStatus');
    });
    // 负例：状态枚举退回旧值 'ok'（python 侧的历史漂移）
    app.get('/legacy-status-probe', (_req, res) => {
      sendCheckedPayload(
        res,
        {
          status: 'ok',
          appName: 'x',
          address: 'y',
          cpuUsage: 1,
          memUsage: 2,
          adminApiReachable: true,
          tokenValid: true,
          lastHeartbeat: null,
        },
        HealthStatusSchema,
        '/legacy-status-probe',
        'HealthStatus',
      );
    });
    // 负例：admin-status 多一个键（strictObject ⇒ 桌面会读到未登记字段）
    app.get('/extra-key-probe', (_req, res) => {
      sendCheckedPayload(
        res,
        {
          registered: true,
          registration: 'registered',
          heartbeatStatus: 'ok',
          lastHeartbeatTime: null,
          adminApiReachable: true,
          registrationConflict: false,
          executorVersion: '1.0.0',
          protocolVersion: 9,
          uptimeSec: 1,
          timestamp: 't',
          extra: 'nope',
        },
        AdminStatusSchema,
        '/extra-key-probe',
        'AdminStatus',
      );
    });

    await expect(request(app).get('/ok-probe')).resolves.toMatchObject({ status: 200 });
    for (const route of ['/missing-cpu-probe', '/legacy-status-probe', '/extra-key-probe']) {
      const res = await request(app).get(route);
      expect([route, res.status]).toEqual([route, 500]);
    }
  });
});
