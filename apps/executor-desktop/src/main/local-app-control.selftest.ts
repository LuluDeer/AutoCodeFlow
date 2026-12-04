/**
 * B-BRIDGE retryable 贯通 · **第 1 跳（main）** 回归自测。
 *
 * ## 背景（Round 9 · task-38）
 *
 * executor-node 的 `/app-start` 在**执行器正在停机**时回 503 + `retryable: true`
 * （Round 7，语义「不是启动失败，是稍后重试」）。桌面端四跳此前都把这个字段丢了，
 * 用户最终看到的是「启动失败」。
 *
 * ## 为什么这个用例能抓住缺陷（而不是只做文本锚点）
 *
 * `controlDeployedApp` 已被抽到 `local-app-control.ts`（零 electron 依赖、依赖全注入），
 * 所以这里驱动的是**真分支**：给一个真 503 应答，断言 IPC 返回值里 `retryable === true`；
 * 给 500，断言字段**整个不出现**。把 `controlFailureResult` 里的 `...(retryable ? ...)`
 * 删掉，本文件的用例立刻红——这正是「反证」要求的那一条。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  controlDeployedApp,
  controlFailureResult,
  retryableOf,
  RETRYABLE_STOPPING_STATUS,
  type AppControlDeps,
} from './local-app-control';
import type { LocalRouteResult } from './app-uninstall';

const readMain = (name: string): string =>
  fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf-8');

const APP = 'app-1';
const KEY = '1.2.3/dep-1';

/** 一次「执行器正在停机」的真实应答形态（executor-node appStartErrorBody 同形）。 */
const STOPPING_503: LocalRouteResult = {
  ok: false,
  reached: true,
  status: 503,
  body: { ok: false, error: '执行器正在停机，应用未启动，请稍后重试', retryable: true },
  error: '执行器正在停机，应用未启动，请稍后重试',
};

/** 一次真启动失败（500，不带 retryable）。 */
const FAILED_500: LocalRouteResult = {
  ok: false,
  reached: true,
  status: 500,
  body: { ok: false, error: '启动应用失败：entrypoint 缺失' },
  error: '启动应用失败：entrypoint 缺失',
};

function depsFor(res: LocalRouteResult): AppControlDeps {
  return {
    workDir: '/tmp/work',
    listDeployedApps: async () => [{ appId: APP, releaseKey: KEY, deploymentId: 'dep-1' }],
    resolveReleaseDir: () => ({ ok: true, releaseDir: '/tmp/work/apps/app-1/releases/1.2.3-dep-1', appRoot: '/tmp/work/apps/app-1' }),
    resolveDeploymentIdForRelease: () => 'dep-1',
    post: async () => res,
    log: { warn: () => {}, info: () => {} },
  };
}

async function main(): Promise<void> {
  // ── ① 第 1 跳正例：503 + retryable:true ⇒ IPC 返回值带 retryable ──────
  const stopping = await controlDeployedApp(depsFor(STOPPING_503), '/api/app-start', APP, KEY);
  assert.strictEqual(stopping.ok, false);
  assert.strictEqual(stopping.retryable, true, '503 停机拒绝必须透出 retryable（第 1 跳）');
  assert.match(String(stopping.error), /稍后重试/, 'error 文本原样透出');

  // ── ② 反例：500 真失败 ⇒ **不带** retryable（不得猜成可重试）─────────
  const failed = await controlDeployedApp(depsFor(FAILED_500), '/api/app-start', APP, KEY);
  assert.strictEqual(failed.ok, false);
  assert.ok(!('retryable' in failed), '500 不得带 retryable（否则真失败会被说成"稍后重试"）');
  assert.match(String(failed.error), /entrypoint 缺失/);

  // ── ③ 反证：503 但 body 没带 retryable ⇒ 也不带（只认 executor 的显式声明）──
  const noFlag = controlFailureResult({
    ok: false, reached: true, status: 503,
    body: { ok: false, error: '执行器正在停机' }, error: '执行器正在停机',
  });
  assert.ok(!('retryable' in noFlag), '503 但 executor 未声明 retryable 时不得自行推断');

  // ── ④ 防真值化：字符串 "false" / 1 / "true" 一律不带 ─────────────────
  for (const bogus of ['false', 'true', 1, 0, {}] as unknown[]) {
    assert.strictEqual(
      retryableOf(RETRYABLE_STOPPING_STATUS, { retryable: bogus }),
      undefined,
      `body.retryable=${JSON.stringify(bogus)} 不得被真值化成 true`,
    );
  }
  assert.strictEqual(retryableOf(RETRYABLE_STOPPING_STATUS, { retryable: true }), true);
  assert.strictEqual(retryableOf(500, { retryable: true }), undefined, '非 503 一律不带');

  // ── ⑤ 安全边界：路径/清单失败仍在，且**不带** retryable ───────────────
  const rejected = await controlDeployedApp(
    { ...depsFor(STOPPING_503), resolveReleaseDir: () => ({ ok: false, error: 'releaseKey 含非法字符' }) },
    '/api/app-start', '../etc', KEY,
  );
  assert.strictEqual(rejected.ok, false);
  assert.strictEqual(rejected.error, 'releaseKey 含非法字符');
  assert.ok(!('retryable' in rejected), '被拒（非停机）不得带 retryable');

  const forged = await controlDeployedApp(
    { ...depsFor(STOPPING_503), resolveDeploymentIdForRelease: () => null },
    '/api/app-start', APP, KEY,
  );
  assert.ok(!('retryable' in forged), '权威清单查不到时不得带 retryable');

  // ── ⑥ 接线锚点：ipc-handlers 必须调外提的 controlApp（防"改回内联"）──
  const ipc = readMain('ipc-handlers.ts');
  assert.ok(ipc.includes('controlApp('), 'ipc-handlers 必须委托 local-app-control.controlDeployedApp');
  assert.ok(
    ipc.includes("from './local-app-control'"),
    'ipc-handlers 必须从 local-app-control 引入（第 1 跳的唯一实现处）',
  );

  console.log('  ✔ 第1跳 main：503+retryable 透出 / 500 不带 / 字符串 false 不真值化');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
