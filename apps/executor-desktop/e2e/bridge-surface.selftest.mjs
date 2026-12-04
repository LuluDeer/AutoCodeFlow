#!/usr/bin/env node
/**
 * 桥面递归守卫的变异反证（headless，node 直跑，无需 Electron）：
 *   node apps/executor-desktop/e2e/bridge-surface.selftest.mjs
 *
 * 构造一个 mock electronAPI：嵌套 acfConsole + 一个偷偷新增的方法。
 * 旧守卫 `Object.keys(mock)` 看不到新方法；递归收集必须能发现它，
 * 否则说明 e2e 里的通道白名单又变成摆设。
 */
import assert from 'node:assert/strict';
import bridgeSurface from './bridge-surface.js';

const { collectBridgeSurface } = bridgeSurface;

const ACF_METHODS = [
  'login', 'logout', 'getSession', 'listPendingApprovals', 'decideApproval',
  'listSopDrafts', 'publishSop', 'assignSop', 'listExecutors', 'listProjects',
  'getSystemConfig', 'testConnection', 'registerForUser', 'listMyExecutors',
  'requestBinding',
];

const mockElectronAPI = {
  getConfig: () => ({}),
  createSession: () => {}, // localAgent 的扁平方法：顶层键，必须原样保留
  bootTheme: 'system',     // 非函数值：顶层键保留，但不产生子项
  acfConsole: Object.fromEntries(ACF_METHODS.map((name) => [name, () => {}])),
};

// 红队变异：往嵌套对象里偷偷加一个方法，顶层 key 集合完全不变。
const SNEAKY = '__redteamSneakyMethod';
mockElectronAPI.acfConsole[SNEAKY] = () => {};

// 控制组：证明旧守卫为什么恒绿。
assert.equal(
  Object.keys(mockElectronAPI).includes(SNEAKY),
  false,
  '旧式 Object.keys 竟然看到了嵌套方法，变异夹具失效',
);

const surface = collectBridgeSurface(mockElectronAPI);

// 变异必须被发现（这是本反证的核心判据）。
assert.ok(
  surface.includes(`acfConsole.${SNEAKY}`),
  `递归收集漏掉嵌套新增方法 acfConsole.${SNEAKY}：守卫仍是摆设`,
);

// 白名单要求的 15 个 acfConsole 方法一个都不能少。
for (const name of ACF_METHODS) {
  assert.ok(
    surface.includes(`acfConsole.${name}`),
    `递归收集漏掉 acfConsole.${name}`,
  );
}

// 顶层键与扁平 localAgent 方法保持原语义。
for (const name of ['getConfig', 'createSession', 'bootTheme', 'acfConsole']) {
  assert.ok(surface.includes(name), `递归收集漏掉顶层键 ${name}`);
}

// 深度闸：第三层对象里的方法不得被卷入桥面。
const deepMock = {
  acfConsole: {
    login: () => {},
    nested: { thirdLevelMethod: () => {} },
  },
};
const deepSurface = collectBridgeSurface(deepMock);
assert.ok(deepSurface.includes('acfConsole.login'), '二层方法应被收集');
assert.ok(
  !deepSurface.some((name) => name.startsWith('acfConsole.nested')),
  `递归深度超过 2：${deepSurface.join(', ')}`,
);

console.log(
  `bridge-surface selftest: PASS — 嵌套新增方法 acfConsole.${SNEAKY} 被递归收集发现；` +
  `15 个 acfConsole 方法齐全；深度 ≤2 闸生效（共 ${surface.length} 项）`,
);
