/**
 * `pages/config/connection-test-view.ts`（「测试连接」展示归类）的**真行为断言**。
 *
 * 为什么需要它：主进程的 `config:test-connection` 回包只有 `{ ok, message }`，
 * **没有原因码**——「未保存的私网地址被安全策略拦下」这一条只能按主进程拼好的
 * 完整文案识别。两个 zh/en 字面量必须逐字对应 `connection-probe.ts` 的
 * `blockedTargetMessage`：主进程改文案时本 selftest 必须先红，否则界面会静默
 * 把拒绝消息当成普通失败再显示一遍（FR-04 原缺陷）。
 *
 * 通道：与同目录其它 `*.selftest.mjs` 相同，`await import('./*.ts')` 直接跑真
 * 模块（node ≥22.6 原生解析 TypeScript），不是源码文本存在性断言。
 * 由 `renderer.selftest.mjs` 尾部 import 驱动；也可单独运行：
 *   node src/renderer/pages/config/connection-test-view.selftest.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const m = await import('./connection-test-view.ts');

let checked = 0;
const check = (cond, msg) => {
  checked += 1;
  if (!cond) throw new Error(`connection-test-view: ${msg}`);
};

// ── 1. 两个字面量与主进程逐字对应（FR-04 的跨进程契约）─────────────────
const here = fileURLToPath(new URL('.', import.meta.url));
const probe = readFileSync(`${here}../../../main/connection-probe.ts`, 'utf8');
const ZH_BLOCKED = '已拒绝连接测试：目标为私网/回环/链路本地/元数据地址';
const EN_BLOCKED = 'Connection test blocked: target is a private / loopback / link-local / metadata address';
check(probe.includes(ZH_BLOCKED), 'connection-probe.ts 含 zh 拒绝字面量（逐字）');
check(probe.includes(EN_BLOCKED), 'connection-probe.ts 含 en 拒绝字面量（逐字）');
// 同一个字面量必须真的被 render 层识别——防止「钉了主进程却用另一个串匹配」。
check(m.isUnsavedPrivateTargetMessage(ZH_BLOCKED), 'zh 字面量被归类为「需保存」');
check(m.isUnsavedPrivateTargetMessage(EN_BLOCKED), 'en 字面量被归类为「需保存」');

// ── 2. isUnsavedPrivateTargetMessage：正反用例 ─────────────────────────
check(m.isUnsavedPrivateTargetMessage(`  ${ZH_BLOCKED}  `), '首尾空白归一后仍识别（zh）');
check(m.isUnsavedPrivateTargetMessage(EN_BLOCKED.replace(/ \/ /g, '  /  ')),
  '连续空白归一后仍识别（en）');
const OTHER_MESSAGES = [
  '',
  'ok',
  'Connection refused',
  '连接失败：目标不可达',
  '无效的 URL：必须是绝对 http(s) 地址',
  'Invalid URL: must be an absolute http(s) URL',
  '已拒绝连接测试',
];
for (const message of OTHER_MESSAGES) {
  check(m.isUnsavedPrivateTargetMessage(message) === false,
    `其它消息不应判为「需保存」：${message || '(空串)'}`);
}
check(m.isUnsavedPrivateTargetMessage(undefined) === false, '非字符串（undefined）安全返回 false');
check(m.isUnsavedPrivateTargetMessage(null) === false, '非字符串（null）安全返回 false');
check(m.isUnsavedPrivateTargetMessage(42) === false, '非字符串（number）安全返回 false');

// ── 3. classifyConnectionTest：只有「失败 + 那一条消息」才是 needsSave ──
check(m.classifyConnectionTest({ ok: false, message: ZH_BLOCKED }).needsSave === true,
  'zh 拒绝回包 → needsSave');
check(m.classifyConnectionTest({ ok: false, message: EN_BLOCKED }).needsSave === true,
  'en 拒绝回包 → needsSave');
check(m.classifyConnectionTest({ ok: false, message: '连接超时' }).needsSave === false,
  '其它失败仍按普通失败呈现');
check(m.classifyConnectionTest({ ok: true, message: ZH_BLOCKED }).needsSave === false,
  'ok:true 即使消息碰巧相同也不判 needsSave');
const raw = { ok: false, message: ZH_BLOCKED };
check(m.classifyConnectionTest(raw).raw === raw, 'raw 原样透传（不破坏既有 state）');

// ── 4. shouldPromptRetestAfterSave：三条件缺一不可 ────────────────────
const PRIVATE_URL = 'http://192.168.1.10:3001';
const promptInput = (over) => ({
  pendingRetest: true, testedUrl: PRIVATE_URL, savedBefore: '', savedAfter: PRIVATE_URL, ...over,
});
check(m.shouldPromptRetestAfterSave(promptInput({})) === true,
  '地址被这次保存改成了被拦下的那个 → 提示');
check(m.shouldPromptRetestAfterSave(promptInput({ savedAfter: 'http://other:3001' })) === false,
  '保存后的地址不是被拦下的那个 → 不提示');
check(m.shouldPromptRetestAfterSave(promptInput({ savedBefore: PRIVATE_URL })) === false,
  '保存前后地址相同（没真正改地址）→ 不提示');
check(m.shouldPromptRetestAfterSave(promptInput({ pendingRetest: false })) === false,
  '此前没被拦下 → 不提示（其它保存不冒出重测引导）');
check(m.shouldPromptRetestAfterSave(promptInput({ testedUrl: '' })) === false,
  '空测试地址 → 不提示');
check(m.shouldPromptRetestAfterSave(promptInput({ testedUrl: ` ${PRIVATE_URL} `, savedAfter: PRIVATE_URL })) === true,
  '测试地址首尾空白归一后仍可比对');
check(m.shouldPromptRetestAfterSave(promptInput({ savedBefore: undefined, savedAfter: PRIVATE_URL })) === true,
  '首次配置（无旧地址）→ 提示');

console.log(`connection-test-view selftest: ${checked} checks passed`);
