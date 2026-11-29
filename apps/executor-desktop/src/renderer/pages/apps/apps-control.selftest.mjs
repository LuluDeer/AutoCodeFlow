import assert from 'node:assert/strict';
import { appControlVisibility } from '../status/status-helpers.ts';
import {
  controlLocatorOf,
  controlStatusLabelKey,
  controlTargetOf,
  hasRealAppControl,
  resolveAppControlInvoke,
  START_METHOD_ALIASES,
  STOP_METHOD_ALIASES,
} from './apps-control.ts';

const ok = async () => ({ ok: true });

// 1. 方法齐全 → buttons，两处判据交叉一致（别名 appStart/appStop 同样算真按钮）
const both = { startApp: ok, stopApp: ok };
assert.equal(appControlVisibility(both), 'buttons', '两个真方法都在才显示真按钮');
assert.equal(hasRealAppControl(both), true, 'apps-control 判据须与 appControlVisibility 同义');
const aliases = { appStart: ok, appStop: ok };
assert.equal(appControlVisibility(aliases), 'buttons', '别名 appStart/appStop 同样视为真按钮');
assert.equal(hasRealAppControl(aliases), true);

// 2. 缺一 → guidance（fail-closed：绝不放假按钮）
for (const [api, why] of [
  [null, '无 api'],
  [{}, '空 api'],
  [{ startApp: ok }, '只有 start'],
  [{ stopApp: ok }, '只有 stop'],
  [{ startApp: ok, appStop: undefined }, '另一别名未暴露'],
  [{ startApp: 'yes', stopApp: 'yes' }, '非函数不算可调用'],
]) {
  assert.equal(appControlVisibility(api), 'guidance', `${why} 必须降级 guidance`);
  assert.equal(hasRealAppControl(api), false, `${why} 不得出现真按钮`);
}

// 3. 定位字段从该行 app 记录权威字段取，不手拼；deploymentId 不进 IPC 参数
const entry = { appId: 'app-alpha', releaseKey: 'rel-2026-11-29', deploymentId: 'dep-uuid-1234' };
assert.deepEqual(controlLocatorOf(entry), { appId: 'app-alpha', releaseKey: 'rel-2026-11-29' });
assert.equal(Object.hasOwn(controlLocatorOf(entry), 'deploymentId'), false, 'deploymentId 不得作为 IPC 参数');
assert.equal(controlLocatorOf({ ...entry, releaseKey: '' }), null, '缺 releaseKey 不得发请求');
assert.equal(controlLocatorOf({ ...entry, appId: '' }), null, '缺 appId 不得发请求');
assert.equal(controlLocatorOf(null), null);

// 4. 目标定位：stop 选实际在跑的那条，start 选 current；两者定位都取权威 releaseKey
const mk = (id, key, current) => ({ appId: 'app-alpha', deploymentId: id, releaseKey: key, isCurrent: current });
const oldEntry = mk('dep-old', 'rel-old', false);
const currentEntry = mk('dep-cur', 'rel-cur', true);
const group = { appId: 'app-alpha', entries: [oldEntry, currentEntry], current: currentEntry };
assert.equal(
  controlTargetOf(group, { 'dep-old': { running: true } }, 'stop'),
  oldEntry,
  'stop 必须停实际在跑的版本（current 指向 ≠ 进程活着）',
);
assert.equal(controlTargetOf(group, {}, 'stop'), currentEntry, '无在跑条目退回 current');
assert.equal(
  controlTargetOf(group, { 'dep-old': { running: true } }, 'start'),
  currentEntry,
  'start 始终取当前版本',
);
assert.deepEqual(
  controlLocatorOf(controlTargetOf(group, { 'dep-old': { running: true } }, 'stop')),
  { appId: 'app-alpha', releaseKey: 'rel-old' },
  'stop 的 IPC 定位必须落在在跑版本的 releaseKey 上',
);

// 5. 行内状态标签四态映射
assert.equal(controlStatusLabelKey('running'), 'appx.status.running');
assert.equal(controlStatusLabelKey('scheduled'), 'appx.status.scheduled');
assert.equal(controlStatusLabelKey('stopped'), 'appx.status.stopped');
assert.equal(controlStatusLabelKey('unknown'), 'appx.runningUnknownStatus');

// 6. 方法解析与别名集合（与 appControlVisibility 同源）
assert.equal(resolveAppControlInvoke(both, 'start'), ok);
assert.equal(resolveAppControlInvoke(both, 'stop'), ok);
assert.equal(resolveAppControlInvoke({ startApp: ok }, 'stop'), null, '缺 stop 时不得解析出可调用方法');
assert.deepEqual([...START_METHOD_ALIASES], ['startApp', 'appStart']);
assert.deepEqual([...STOP_METHOD_ALIASES], ['stopApp', 'appStop']);

console.log('apps-control selftest: all assertions passed');
