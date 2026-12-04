import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  startDeployedApp,
  type AppStartState,
  type DaemonSpec,
  type StartAppForControl,
  type StartedAppSpec,
} from './deploy';

type CapturedArgs = Parameters<StartAppForControl>;

interface Capture {
  count: number;
  args: CapturedArgs | null;
  fn: StartAppForControl;
}

function captureStart(): Capture {
  const capture: Capture = {
    count: 0,
    args: null,
    fn: (...args) => {
      capture.count += 1;
      capture.args = args;
    },
  };
  return capture;
}

function freshState(): AppStartState {
  return {
    runningApps: new Map<string, ChildProcess>(),
    startedAppSpecs: new Map<string, StartedAppSpec>(),
    daemonSpecs: new Map<string, DaemonSpec>(),
  };
}

function fakeChild(pid: number): ChildProcess {
  return { pid, killed: false } as unknown as ChildProcess;
}

function seedRelease(
  workDir: string,
  appId: string,
  version: string,
  deploymentId: string,
  rootMeta: Record<string, unknown>,
  releaseMeta: Record<string, unknown>,
  dotenv?: string,
): { appRoot: string; releaseDir: string } {
  const appRoot = path.join(workDir, 'apps', appId);
  const releaseDir = path.join(appRoot, 'releases', version, deploymentId);
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(
    path.join(appRoot, 'app.json'),
    JSON.stringify({ appId, lastVersion: version, lastDeploymentId: deploymentId, ...rootMeta }),
    'utf-8',
  );
  fs.writeFileSync(path.join(releaseDir, 'app.json'), JSON.stringify(releaseMeta), 'utf-8');
  if (dotenv !== undefined) {
    fs.writeFileSync(path.join(releaseDir, '.env'), dotenv, 'utf-8');
  }
  return { appRoot, releaseDir };
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: '内存 startedAppSpecs 命中：直接复用既有启动参数',
    run: () => {
      const state = freshState();
      const spec: StartedAppSpec = {
        appRoot: '/fixture/app-a',
        deployDir: '/fixture/app-a/releases/1.0.0/dep-mem',
        runtime: 'node',
        entrypoint: 'main.js',
        runMode: 'daemon',
        envVars: { PORT: '9100' },
        runtimeVersion: null,
      };
      state.startedAppSpecs.set('dep-mem', spec);
      const capture = captureStart();

      const result = startDeployedApp('dep-mem', { state, startApp: capture.fn });
      if (!result.ok) throw new Error(result.error);
      assert.equal(result.ok, true);
      assert.equal(result.source, 'memory');
      assert.equal(capture.count, 1);
      assert.ok(capture.args);
      assert.equal(capture.args[0], 'dep-mem');
      assert.equal(capture.args[1], spec.appRoot);
      assert.equal(capture.args[2], spec.deployDir);
      assert.equal(capture.args[4], 'main.js');
      assert.deepEqual(capture.args[6], { PORT: '9100' });
    },
  },
  {
    name: '磁盘重建：无内存 spec 时从 release/app.json 还原最小 spec',
    run: () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-disk-'));
      try {
        const { appRoot, releaseDir } = seedRelease(
          workDir, 'app-a', '1.0.0', 'dep-disk',
          { runtime: 'node', runMode: 'daemon' },
          { runtime: 'node', entrypoint: 'main.js', runMode: 'daemon', env: { PORT: '8080' } },
        );
        const state = freshState();
        const capture = captureStart();

        const result = startDeployedApp('dep-disk', { workDir, state, startApp: capture.fn });
        if (!result.ok) throw new Error(result.error);
        assert.equal(result.ok, true);
        assert.equal(result.source, 'disk');
        assert.equal(result.appId, 'app-a');
        assert.equal(result.releaseKey, '1.0.0/dep-disk');
        assert.ok(capture.args);
        assert.equal(capture.args[1], appRoot);
        assert.equal(capture.args[2], releaseDir);
        assert.equal(capture.args[3], 'node');
        assert.equal(capture.args[4], 'main.js');
        assert.equal(capture.args[5], 'daemon');
        assert.deepEqual(capture.args[6], { PORT: '8080' });
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '路径穿越拒绝：deploymentId 必须过 isSafePathSegment',
    run: () => {
      for (const bad of ['../evil', 'a/b', '..', '/absolute', '.hidden']) {
        const capture = captureStart();
        const result = startDeployedApp(bad, { state: freshState(), startApp: capture.fn });
        assert.equal(result.ok, false);
        if (result.ok) throw new Error(`${bad} 必须被拒绝`);
        assert.equal(result.status, 400);
        assert.equal(capture.count, 0);
      }
    },
  },
  {
    name: '未知 deploymentId：明确 404，不静默新建/猜测',
    run: () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-unknown-'));
      try {
        const capture = captureStart();
        const result = startDeployedApp('dep-missing', { workDir, state: freshState(), startApp: capture.fn });
        assert.equal(result.ok, false);
        if (result.ok) throw new Error('未知 deploymentId 必须失败');
        assert.equal(result.status, 404);
        assert.match(result.error, /找不到 deploymentId dep-missing/);
        assert.equal(capture.count, 0);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: '幂等：runningApps 已有进程时直接返回 alreadyRunning，不重复 spawn',
    run: () => {
      const state = freshState();
      state.runningApps.set('dep-running', fakeChild(4321));
      state.startedAppSpecs.set('dep-running', {
        appRoot: '/fixture/app-a',
        deployDir: '/fixture/app-a/releases/1.0.0/dep-running',
        runtime: 'node',
        entrypoint: 'main.js',
        runMode: 'daemon',
        envVars: {},
      });
      const capture = captureStart();

      const result = startDeployedApp('dep-running', { state, startApp: capture.fn });
      if (!result.ok) throw new Error(result.error);
      assert.equal(result.ok, true);
      assert.equal(result.alreadyRunning, true);
      assert.equal(result.pid, 4321);
      assert.equal(capture.count, 0);
    },
  },
  {
    name: 'env 白名单：只读 app.json 指定字段，绝不读 .env 全文或密钥字段',
    run: () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-env-'));
      try {
        seedRelease(
          workDir, 'app-a', '1.0.0', 'dep-env',
          { runtime: 'node', runMode: 'daemon' },
          {
            runtime: 'node',
            entrypoint: 'main.js',
            envVars: { PORT: '8081', EXECUTOR_SECRET: 'secret-from-envvars', API_KEY: 'key-from-envvars' },
            env: { NODE_ENV: 'production', EXECUTOR_SECRET: 'secret-from-env' },
          },
          'EXECUTOR_SECRET=secret-from-dotenv\nPORT=9999\n',
        );
        const capture = captureStart();
        const result = startDeployedApp('dep-env', { workDir, state: freshState(), startApp: capture.fn });
        if (!result.ok) throw new Error(result.error);
        assert.equal(result.ok, true);
        assert.ok(capture.args);
        const env = capture.args[6];
        assert.equal(env.PORT, '8081');
        assert.equal(env.NODE_ENV, 'production');
        assert.equal('EXECUTOR_SECRET' in env, false);
        assert.equal('API_KEY' in env, false);
        assert.equal(Object.values(env).some((value) => String(value).includes('secret')), false);
        assert.equal(Object.values(env).some((value) => String(value).includes('9999')), false);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'runtime 白名单：shell 与非白名单 runtime 一律拒绝',
    run: () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-runtime-'));
      try {
        seedRelease(
          workDir, 'app-a', '1.0.0', 'dep-shell',
          { runtime: 'shell', runMode: 'daemon' },
          { runtime: 'shell', entrypoint: 'main.sh' },
        );
        const capture = captureStart();
        const result = startDeployedApp('dep-shell', { workDir, state: freshState(), startApp: capture.fn });
        assert.equal(result.ok, false);
        if (result.ok) throw new Error('shell runtime 必须拒绝');
        assert.equal(result.status, 400);
        assert.match(result.error, /runtime 不在启动白名单/);
        assert.equal(capture.count, 0);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'python3 别名与 runtimeVersion：重建为 startApp 可接受的 python spec',
    run: () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-python-'));
      try {
        seedRelease(
          workDir, 'app-a', '1.0.0', 'dep-python',
          { runtime: 'python3', runMode: 'daemon' },
          { runtime: 'python3', runtimeVersion: '3.11', entrypoint: 'main.py' },
        );
        const capture = captureStart();
        const result = startDeployedApp('dep-python', { workDir, state: freshState(), startApp: capture.fn });
        if (!result.ok) throw new Error(result.error);
        assert.equal(result.ok, true);
        assert.ok(capture.args);
        assert.equal(capture.args[3], 'python');
        assert.equal(capture.args[4], 'main.py');
        assert.equal(capture.args[7], '3.11');
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];

async function main(): Promise<void> {
  const failures: string[] = [];
  for (const item of cases) {
    try {
      await item.run();
      console.log(`✓ ${item.name}`);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      failures.push(`${item.name}: ${reason}`);
      console.error(`✗ ${item.name}: ${reason}`);
    }
  }
  if (failures.length > 0) {
    console.error(`app-start selftest FAIL (${failures.length}/${cases.length})`);
    process.exitCode = 1;
    return;
  }
  console.log(`app-start selftest OK (${cases.length}/${cases.length})`);
}

void main();
