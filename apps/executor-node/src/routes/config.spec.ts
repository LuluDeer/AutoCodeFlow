import request from 'supertest';
import express from 'express';

const mockConfig = {
  maxConcurrentTasks: 10,
  taskTimeoutSeconds: 300,
  heartbeatIntervalSeconds: 30,
  adminApiUrl: 'http://old-admin:3105',
  adminApiUrlInternal: 'http://old-admin:3105',
  adminApiUrlExternal: '',
  adminApiUrls: ['http://old-admin:3105'],
  token: 'test-token',
};

jest.mock('../config', () => ({ config: mockConfig }));
jest.mock('../logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../admin-client', () => ({ initAdminClients: jest.fn() }));
// NETOPT-G P1-1：auth.ts 的 token 获取改经 `admin-http-agent` 的共享实例，
// 该模块在**导入时**就调用 `axios.create(...)` 构造带 keepAlive agent 的实例。
// 此前本 mock 只提供 `post`，缺 `create` 会让整条 import 链在加载期抛
// "axios_1.default.create is not a function"（套件直接 failed to run）。
// 补上 `create`（返回仅含所需方法的实例）以还原真实 axios 的形状。
jest.mock('axios', () => {
  const instance = {
    post: jest.fn().mockResolvedValue({ status: 404 }),
    get: jest.fn().mockResolvedValue({ status: 404 }),
    request: jest.fn().mockResolvedValue({ status: 404 }),
  };
  return {
    __esModule: true,
    default: {
      post: instance.post,
      create: jest.fn(() => instance),
    },
    post: instance.post,
    create: jest.fn(() => instance),
  };
});
// config 路由新增了对 execute.ts（运行表/workDir 校验复用）与 fs（workDir
// 存在性/symlink 检查）的依赖——按边界 mock，避免拉起 execute 全链。
jest.mock('./execute', () => ({
  listActiveExecutionIds: jest.fn(() => []),
  validateExecutionWorkDir: jest.fn(() => null),
}));
jest.mock('fs');

import * as fs from 'fs';
import { configRouter } from './config';
import { initAdminClients } from '../admin-client';
import { listActiveExecutionIds, validateExecutionWorkDir } from './execute';
// A3-C：出参契约用生成的 schema 现校验（不是另写一份形状当永真断言）
import {
  ConfigReloadRequestSchema,
  ConfigReloadResponseSchema,
} from '../generated/protocol.schemas';

const mockFs = fs as jest.Mocked<typeof fs>;

const app = express();
app.use(express.json());
app.use('/api', configRouter);

function authPost(body: Record<string, unknown>) {
  return request(app)
    .post('/api/config/reload')
    .set('Authorization', 'Bearer test-token')
    .send(body);
}

describe('config reload route', () => {
  beforeEach(() => {
    mockConfig.maxConcurrentTasks = 10;
    mockConfig.taskTimeoutSeconds = 300;
    mockConfig.heartbeatIntervalSeconds = 30;
    mockConfig.adminApiUrl = 'http://old-admin:3105';
    mockConfig.adminApiUrlInternal = 'http://old-admin:3105';
    mockConfig.adminApiUrlExternal = '';
    mockConfig.adminApiUrls = ['http://old-admin:3105'];
    jest.clearAllMocks();
  });

  it('applies hot-reloaded runtime configuration values', async () => {
    const res = await authPost({
      maxConcurrentTasks: 4,
      taskTimeoutSeconds: 120,
      heartbeatIntervalSeconds: 15,
      adminApiUrl: 'http://new-admin:3105/api',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: '已更新 4 个字段',
      // A3-C：响应字段以 executor-protocol 为准（snake_case），与 python 对齐
      updated_fields: [
        'maxConcurrentTasks',
        'taskTimeoutSeconds',
        'heartbeatIntervalSeconds',
        'adminApiUrl',
      ],
      ignored_fields: [],
    });
    expect(mockConfig.maxConcurrentTasks).toBe(4);
    expect(mockConfig.taskTimeoutSeconds).toBe(120);
    expect(mockConfig.heartbeatIntervalSeconds).toBe(15);
    expect(mockConfig.adminApiUrl).toBe('http://new-admin:3105/api');
    expect(mockConfig.adminApiUrlInternal).toBe('http://new-admin:3105/api');
    expect(mockConfig.adminApiUrls).toEqual(['http://new-admin:3105/api']);
    expect(initAdminClients).toHaveBeenCalledWith(['http://new-admin:3105/api']);
  });

  it('applies admin API internal and external URL hot-reload fields', async () => {
    const res = await authPost({
      adminApiUrl: 'http://public-admin:3105/api',
      adminApiUrlInternal: 'http://internal-admin:3105/api',
      adminApiUrlExternal: 'https://admin.example.com/api',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: '已更新 3 个字段',
      updated_fields: ['adminApiUrl', 'adminApiUrlInternal', 'adminApiUrlExternal'],
      ignored_fields: [],
    });
    expect(mockConfig.adminApiUrl).toBe('http://public-admin:3105/api');
    expect(mockConfig.adminApiUrlInternal).toBe('http://internal-admin:3105/api');
    expect(mockConfig.adminApiUrlExternal).toBe('https://admin.example.com/api');
    expect(mockConfig.adminApiUrls).toEqual(['http://internal-admin:3105/api']);
    expect(initAdminClients).toHaveBeenCalledWith(['http://internal-admin:3105/api']);
  });

  it('uses explicit admin API URL list when provided', async () => {
    const res = await authPost({
      adminApiUrlInternal: 'http://internal-admin:3105/api',
      adminApiUrls: ['http://first-admin:3105/api', '  ', 'http://second-admin:3105/api'],
    });

    expect(res.status).toBe(200);
    expect(res.body.updated_fields).toEqual(['adminApiUrlInternal', 'adminApiUrls']);
    expect(mockConfig.adminApiUrlInternal).toBe('http://internal-admin:3105/api');
    expect(mockConfig.adminApiUrls).toEqual(['http://first-admin:3105/api', 'http://second-admin:3105/api']);
    expect(initAdminClients).toHaveBeenCalledWith(['http://first-admin:3105/api', 'http://second-admin:3105/api']);
  });

  it('falls back to internal admin API URL when no explicit URL list remains', async () => {
    const res = await authPost({
      adminApiUrlInternal: 'http://internal-admin:3105/api',
      adminApiUrls: [],
    });

    expect(res.status).toBe(200);
    expect(mockConfig.adminApiUrls).toEqual(['http://internal-admin:3105/api']);
    expect(initAdminClients).toHaveBeenCalledWith(['http://internal-admin:3105/api']);
  });

  it('rejects invalid hot-reload values without mutating config', async () => {
    const res = await authPost({ maxConcurrentTasks: 0 });

    expect(res.status).toBe(400);
    // NETOPT-D P3-5: 下界 1 保留，文案与上界钳制合并（1..10000 与 E9 采纳域一致）
    expect(res.body).toEqual({ error: 'maxConcurrentTasks 必须在 1 到 10000 之间' });
    expect(mockConfig.maxConcurrentTasks).toBe(10);
  });

  // NETOPT-D P3-5: 上界钳制——热更到 50000 会让 accept 放行 50000 而心跳体
  // 截到 10000（MAX_RUNNING_EXECUTION_IDS），容量账本与心跳申报永久脱节。
  it('rejects maxConcurrentTasks above 10000 without mutating config (NETOPT-D P3-5)', async () => {
    const res = await authPost({ maxConcurrentTasks: 50_000 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'maxConcurrentTasks 必须在 1 到 10000 之间' });
    expect(mockConfig.maxConcurrentTasks).toBe(10);
  });

  // NETOPT-9-5: 上限钳制——热更到 >=120s 会让 admin 自身 30s×3 的 stale 判定
  // 在每个心跳周期内误判 OFFLINE（派发停止、托盘闪烁）。
  it('rejects heartbeatIntervalSeconds above 60 without mutating config (NETOPT-9-5)', async () => {
    const res = await authPost({ heartbeatIntervalSeconds: 600 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'heartbeatIntervalSeconds 必须在 5 到 60 之间' });
    expect(mockConfig.heartbeatIntervalSeconds).toBe(30);
  });

  // A3-C：协议闸门兜底手检没覆盖的**类型/形状**错误，且发生在任何写入之前。
  it('rejects a non-numeric maxConcurrentTasks (protocol gate) without mutating config', async () => {
    const res = await authPost({ maxConcurrentTasks: '4' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 config reload 请求：maxConcurrentTasks/);
    expect(mockConfig.maxConcurrentTasks).toBe(10);
  });

  it('rejects a non-array adminApiUrls (protocol gate)', async () => {
    const before = mockConfig.adminApiUrls;
    const res = await authPost({ adminApiUrls: 'http://only-one' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 config reload 请求：adminApiUrls/);
    expect(mockConfig.adminApiUrls).toBe(before);
  });

  // A3-C 反证有牙：实际出参必须能被**生成的** ConfigReloadResponse 接受——
  // 若有人把响应改回 camelCase 或缺字段，这条立即红（契约不再只是测试引用）。
  it('every success response conforms to the generated ConfigReloadResponse schema', async () => {
    const applied = await authPost({ maxConcurrentTasks: 4 });
    expect(ConfigReloadResponseSchema.safeParse(applied.body).success).toBe(true);

    const empty = await authPost({});
    expect(empty.status).toBe(200);
    expect(ConfigReloadResponseSchema.safeParse(empty.body).success).toBe(true);

    const ignored = await authPost({ totallyUnknown: 1 });
    expect(ignored.status).toBe(200);
    expect(ConfigReloadResponseSchema.safeParse(ignored.body).success).toBe(true);
  });

  it('request schema accepts the documented valid vectors', () => {
    for (const v of [{}, { maxConcurrentTasks: 4 }, { workDir: '/tmp/x', adminApiUrls: ['http://a'] }]) {
      expect(ConfigReloadRequestSchema.safeParse(v).success).toBe(true);
    }
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/config/reload').send({ maxConcurrentTasks: 4 });

    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// workDir / WORK_DIR 热切换
// ---------------------------------------------------------------------------

describe('config reload — workDir (WORK_DIR)', () => {
  const savedWorkEnv = process.env.WORK_DIR;
  const newBase = '/tmp/af-new-workdir';

  beforeEach(() => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false });
    (listActiveExecutionIds as jest.Mock).mockReturnValue([]);
    (validateExecutionWorkDir as jest.Mock).mockReturnValue(null);
  });

  afterEach(() => {
    if (savedWorkEnv === undefined) delete process.env.WORK_DIR;
    else process.env.WORK_DIR = savedWorkEnv;
  });

  it('accepts workDir field: absolute existing non-symlink base with no active executions', async () => {
    const res = await authPost({ workDir: newBase });
    expect(res.status).toBe(200);
    expect(res.body.updated_fields).toContain('workDir');
    // config.workDir 是读 process.env.WORK_DIR 的 getter——热更新写 env 即生效
    expect(process.env.WORK_DIR).toBe(require('path').resolve(newBase));
  });

  it('accepts WORK_DIR field name alias', async () => {
    const res = await request(app)
      .post('/api/config/reload')
      .set('Authorization', 'Bearer test-token')
      .send({ WORK_DIR: newBase });
    expect(res.status).toBe(200);
    expect(res.body.updated_fields).toContain('workDir');
  });

  it('rejects relative paths', async () => {
    const res = await authPost({ workDir: 'relative/dir' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/必须是绝对路径/);
  });

  it('rejects paths containing .. segments', async () => {
    const res = await authPost({ workDir: '/tmp/good/../evil' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/必须是绝对路径/);
  });

  it('rejects a base that does not exist', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    const res = await authPost({ workDir: newBase });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/workDir 不存在/);
  });

  it('rejects a symbolic-link base', async () => {
    (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => true });
    const res = await authPost({ workDir: newBase });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/不能是符号链接/);
  });

  it('rejects while executions are still running on the old directory', async () => {
    (listActiveExecutionIds as jest.Mock).mockReturnValue(['exec-live-1']);
    const res = await authPost({ workDir: newBase });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/旧目录上仍有 1 个执行在运行/);
    expect(process.env.WORK_DIR).not.toBe(require('path').resolve(newBase));
  });

  it('rejects when an active execution workDir would escape the new base (reuses S6/Q11 guard)', async () => {
    (listActiveExecutionIds as jest.Mock).mockReturnValue(['bad-exec']);
    (validateExecutionWorkDir as jest.Mock).mockReturnValue('Invalid executionId: path traversal detected');
    const res = await authPost({ workDir: newBase });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/path traversal/);
    expect(validateExecutionWorkDir).toHaveBeenCalled();
  });

  it('validates workDir and candidate adminUrls atomically before mutating any config field', async () => {
    const resBadWorkDir = await authPost({
      maxConcurrentTasks: 4,
      taskTimeoutSeconds: 99,
      workDir: 'relative/bad',
    });
    expect(resBadWorkDir.status).toBe(400);
    expect(mockConfig.maxConcurrentTasks).toBe(10);
    expect(mockConfig.taskTimeoutSeconds).toBe(300);

    // 清空现有 fallback 后传入空 adminApiUrlInternal + 空 adminApiUrls → 400 且零部分写入
    mockConfig.adminApiUrl = '';
    const resEmptyAdmin = await authPost({
      maxConcurrentTasks: 6,
      adminApiUrlInternal: '',
      adminApiUrls: ['   '],
    });
    expect(resEmptyAdmin.status).toBe(400);
    expect(resEmptyAdmin.body.error).toMatch(/未配置任何中台/);
    expect(mockConfig.maxConcurrentTasks).toBe(10);
    expect(mockConfig.adminApiUrlInternal).toBe('http://old-admin:3105');
    expect(mockConfig.adminApiUrls).toEqual(['http://old-admin:3105']);
    expect(initAdminClients).not.toHaveBeenCalled();
  });
});
