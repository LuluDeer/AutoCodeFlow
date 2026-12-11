/**
 * C1（R361）本机节点 UI 纯函数与护栏自检（node 直接运行）。
 *
 * 覆盖三件事：
 * ① personal-node-texts.ts 的纯函数（状态→徽标、提示键、心跳相对时间、取值判据）；
 * ② zh/en 文案表键位严格一致（少一个键就是线上半截中文）；
 * ③ 组件/桥的安全护栏（不渲染令牌与全量指纹、状态广播可订阅、通道名成对）。
 *
 * 不跑 tsc/vite：用 TypeScript transpileModule 逐文件求值，与 acf-console.selftest.mjs 同源。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '../../..');

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`personal-node-ui selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const texts = loadTsModule(resolve(here, 'personal-node-texts.ts'));

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('zh/en 文案表键位严格一致', () => {
  const zh = Object.keys(texts.PERSONAL_NODE_TEXTS.zh).sort();
  const en = Object.keys(texts.PERSONAL_NODE_TEXTS.en).sort();
  check(zh.length === en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) check(en.includes(key), `en 缺少键 ${key}`);
});

test('七个状态都有徽标 token 与提示文案', () => {
  const states = ['unauthenticated', 'idle', 'registering', 'online', 'offline', 'conflict', 'error'];
  for (const state of states) {
    const token = texts.personalNodeBadgeToken(state);
    check(['online', 'offline', 'pending', 'denied', 'unknown'].includes(token), `${state} 徽标非法`);
    const hintKey = texts.personalNodeHintKey(state);
    check(typeof texts.PERSONAL_NODE_TEXTS.zh[hintKey] === 'string', `zh 缺 ${hintKey}`);
    check(typeof texts.PERSONAL_NODE_TEXTS.en[hintKey] === 'string', `en 缺 ${hintKey}`);
  }
  check(texts.personalNodeBadgeToken('online') === 'online', 'online 必须映射绿色徽标');
  check(texts.personalNodeBadgeToken('offline') === 'offline', 'offline 必须映射离线徽标');
  check(texts.personalNodeBadgeToken('conflict') === 'denied', 'conflict 必须是警示徽标');
});

test('心跳相对时间四档与脏值回落', () => {
  const tx = texts.createPersonalNodeTexts('zh');
  const now = Date.parse('2026-12-11T10:00:00.000Z');
  check(texts.formatHeartbeatAgo(null, now, tx) === null, 'null 应返回 null');
  check(texts.formatHeartbeatAgo('not-a-date', now, tx) === null, '非法时间应返回 null');
  check(texts.formatHeartbeatAgo('2026-12-11T09:59:30.000Z', now, tx) === tx('node.justNow'), '<60s 应显示刚刚');
  check(texts.formatHeartbeatAgo('2026-12-11T09:55:00.000Z', now, tx) === '5m', '5 分钟前应显示 5m');
  check(texts.formatHeartbeatAgo('2026-12-11T07:00:00.000Z', now, tx) === '3h', '3 小时前应显示 3h');
});

test('取值行只在真正绑定且 online/offline 时展示', () => {
  const base = {
    nodeId: 'abcd1234',
    fingerprintTail: 'deadbeef',
    lastHeartbeatAt: null,
    lastError: null,
    clientVersion: '9.9.9',
  };
  check(texts.shouldShowNodeValues(null) === false, 'null 不应展示取值');
  check(texts.shouldShowNodeValues({ ...base, state: 'unauthenticated', nodeId: null }) === false, '未登录不应展示');
  check(texts.shouldShowNodeValues({ ...base, state: 'registering' }) === false, '注册中不应展示旧值');
  check(texts.shouldShowNodeValues({ ...base, state: 'conflict' }) === false, '冲突不应展示取值');
  check(texts.shouldShowNodeValues({ ...base, state: 'online' }) === true, 'online 应展示');
  check(texts.shouldShowNodeValues({ ...base, state: 'offline' }) === true, 'offline 应展示');
});

test('组件不渲染令牌/全量指纹，且订阅状态广播', () => {
  const src = readFileSync(resolve(here, 'components/PersonalNodeCard.tsx'), 'utf8');
  for (const banned of ['machineToken', 'accessToken', 'refreshToken', 'machineTokenEnc']) {
    check(!src.includes(banned), `组件不得引用 ${banned}`);
  }
  check(src.includes('onPersonalNodeChanged'), '组件必须订阅 personalNode:changed');
  check(src.includes("data-testid=\"personal-node-card\""), '缺少测试锚点');
  check(src.includes('authenticated'), '组件必须以登录态为闸');
});

test('preload 与主进程通道名成对', () => {
  const preload = readFileSync(resolve(desktopRoot, 'src/preload/index.ts'), 'utf8');
  const ipc = readFileSync(resolve(desktopRoot, 'src/main/personal-node/ipc.ts'), 'utf8');
  for (const channel of ['personalNode:getStatus', 'personalNode:reconnect']) {
    check(preload.includes(channel), `preload 缺通道 ${channel}`);
    check(ipc.includes(channel), `主进程缺通道 ${channel}`);
  }
  check(preload.includes('personalNode:changed'), 'preload 缺广播订阅 personalNode:changed');
});

console.log(`personal-node-ui selftest ok (${passed} cases)`);
