/**
 * R7 · task-30：`/app-start` 的停机拒绝语义。
 *
 * 要求区分两种失败：
 *   · 停机中拒绝（AppLaunchAbortedError，spawn 前闸）⇒ **503 + retryable:true**
 *     ——控制台按「稍后重试」呈现，而不是「启动失败」；
 *   · 真启动失败（runtime 缺失 / spawn 异常等）⇒ **500**，文案保持
 *     「启动应用失败：…」。
 *
 * 用真实 fs（临时 workDir）+ 真实 `startApp` 的 spawn 前闸；只有 500 分支用注入
 * 的 startApp 制造确定性失败（真实工具链探测在 CI 上不可控，不属本用例标的）。
 */
import express from 'express';
import * as path from 'path';
import request from 'supertest';

jest.mock('../config', () => {
  const fsMod = require('fs');
  const osMod = require('os');
  const pathMod = require('path');
  const workDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'acf-app-start-status-'));
  return {
    config: {
      workDir,
      npmRegistryUrl: '',
      pythonRegistryUrl: '',
      uvPythonInstallDir: pathMod.join(workDir, 'interpreters'),
      uvBin: '',
      pypiRegistryUrl: '',
      pypiExtraIndexUrl: '',
      token: 'test-shared-token',
      allowPrivateNetwork: true,
      adminApiUrl: '',
      adminApiUrlInternal: '',
      adminApiUrlExternal: '',
      executorAddress: '',
      executorAddressPublic: '',
    },
  };
});

jest.mock('../admin-client', () => ({ post: jest.fn(async () => ({ data: {} })) }));
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

import {
  abortDeployInFlight,
  deployRouter,
  resetDaemonRestartState,
  resetDeployAbortForTest,
  runningApps,
  startedAppSpecs,
  startDeployedApp,
  type AppStartState,
  type StartedAppSpec,
} from './deploy';
import { appLaunchAbortedError, appStartErrorBody } from './deploy-app-launch';
import { config } from '../config';

const app = express();
app.use(express.json());
app.use('/api', deployRouter);

const workDir = (config as unknown as { workDir: string }).workDir;

function specFor(deploymentId: string): StartedAppSpec {
  return {
    appRoot: path.join(workDir, 'apps', 'status-app'),
    deployDir: path.join(workDir, 'apps', 'status-app', 'releases', '1.0.0', deploymentId),
    runtime: 'shell',
    entrypoint: 'main.sh',
    runMode: 'daemon',
    envVars: {},
  };
}

function stateWith(deploymentId: string): AppStartState {
  const state: AppStartState = {
    runningApps: new Map(),
    startedAppSpecs: new Map([[deploymentId, specFor(deploymentId)]]),
    daemonSpecs: new Map(),
  };
  return state;
}

afterEach(() => {
  abortDeployInFlight(); // 让残留的 abort 状态不污染后续用例
  resetDeployAbortForTest();
  resetDaemonRestartState();
  runningApps.clear();
  startedAppSpecs.clear();
});

describe('startDeployedApp 的失败归类', () => {
  it('停机拒绝（spawn 前闸）⇒ 503 + retryable:true，且文案含「正在停机」「稍后重试」', () => {
    abortDeployInFlight();
    const result = startDeployedApp('dep-shutdown', { state: stateWith('dep-shutdown') });
    expect(result).toEqual({
      ok: false,
      status: 503,
      error: '执行器正在停机，应用未启动，请稍后重试',
      retryable: true,
    });
    if (!result.ok) {
      expect(result.error).toContain('正在停机');
      expect(result.error).toContain('稍后重试');
    }
  });

  it('真启动失败（非停机异常）⇒ 500，文案保持「启动应用失败：…」，且不带 retryable', () => {
    const result = startDeployedApp('dep-broken', {
      state: stateWith('dep-broken'),
      startApp: () => {
        throw new Error('runtime "python" not available');
      },
    });
    expect(result).toEqual({
      ok: false,
      status: 500,
      error: '启动应用失败：runtime "python" not available',
    });
    if (!result.ok) expect(result.retryable).toBeUndefined();
  });

  it('注入的停机拒绝错误同样归类为 503（不依赖 isExecutorShuttingDown 全局标志）', () => {
    const result = startDeployedApp('dep-typed', {
      state: stateWith('dep-typed'),
      startApp: () => {
        throw appLaunchAbortedError('dep-typed');
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(503);
      expect(result.retryable).toBe(true);
    }
  });

  it('已运行的应用在停机时仍返回 alreadyRunning（幂等查询，未启动任何新进程）', () => {
    const state = stateWith('dep-running');
    state.runningApps.set('dep-running', { pid: 4321 } as never);
    abortDeployInFlight();
    const result = startDeployedApp('dep-running', { state });
    expect(result).toMatchObject({ ok: true, alreadyRunning: true, pid: 4321 });
  });
});

describe('POST /api/app-start 的 HTTP 状态码', () => {
  it('停机拒绝 ⇒ 503 + body.retryable=true（控制台可识别为可重试）', async () => {
    startedAppSpecs.set('dep-http-shutdown', specFor('dep-http-shutdown'));
    abortDeployInFlight();

    const res = await request(app).post('/api/app-start').send({ deploymentId: 'dep-http-shutdown' });

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      ok: false,
      error: '执行器正在停机，应用未启动，请稍后重试',
      retryable: true,
    });
    expect(appStartErrorBody({ ok: false, status: 503, error: 'x', retryable: true })).toHaveProperty('retryable', true);
  });
});
