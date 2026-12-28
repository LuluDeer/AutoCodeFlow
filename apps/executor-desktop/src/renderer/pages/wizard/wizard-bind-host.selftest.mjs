/**
 * R5-T1：向导 bind host 纯函数自检（由 renderer.selftest.mjs 入口 import 驱动）。
 *
 * 两段：① 真执行 wizardBindHost 的取值表（含脏值安全回落）；② 源码锚点，
 * 钉住 checkPort / finish / canNext / 完成页摘要四处都接到同一函数，防止
 * 后续有人把硬编码 '0.0.0.0' 或「端口失败仍可下一步」改回去。
 */
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { wizardBindHost, DEFAULT_WIZARD_BIND_HOST } from './wizard-bind-host.ts';
import { buildSkipPayload } from './wizard-form.ts';
import { checkAdminApiUrl } from './wizard-url.ts';
import { classifySaveError, redactInternalKeys } from './wizard-errors.ts';

const eq = (actual, expected, msg) => assert.equal(actual, expected, msg);

// ── ① 取值表：空值回落 / 已存值沿用 / 脏值安全回落 ──────────────────────
eq(DEFAULT_WIZARD_BIND_HOST, '0.0.0.0', '缺省常量与 config-store 默认一致');

eq(wizardBindHost(undefined), '0.0.0.0', '首次安装（undefined）→ 回落默认');
eq(wizardBindHost(null), '0.0.0.0', '读取失败（null）→ 回落默认');
eq(wizardBindHost(''), '0.0.0.0', '空串 → 回落默认');
eq(wizardBindHost('   '), '0.0.0.0', '纯空白是脏值，等同未配置 → 回落默认');

eq(wizardBindHost('127.0.0.1'), '127.0.0.1', '仅本机回环：原样沿用');
eq(wizardBindHost('0.0.0.0'), '0.0.0.0', '全网卡默认：原样沿用');
eq(wizardBindHost('192.168.1.20'), '192.168.1.20', '指定网卡：原样沿用');
eq(wizardBindHost('::1'), '::1', 'IPv6 回环：原样沿用（不得被当脏值丢掉）');

// 脏值：非字符串一律回落，不把意外类型送进 IPC / bind。
for (const dirty of [0, 1, false, true, {}, [], ['127.0.0.1'], NaN]) {
  eq(wizardBindHost(dirty), '0.0.0.0', `脏值 ${String(dirty)} → 回落默认`);
}
// 合法值逐字节保留：不做 trim / 改写，和已落盘配置一致。
eq(wizardBindHost(' 127.0.0.1 '), ' 127.0.0.1 ', '非空合法串原样返回');

// ── ② 四处接线锚点（防硬编码回流） ─────────────────────────────────────
const here = resolve(import.meta.dirname);
const wizardSrc = readFileSync(resolve(here, '..', 'Wizard.tsx'), 'utf8');
const code = wizardSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

assert.match(code, /import\s*\{\s*wizardBindHost\s*\}\s*from\s*'\.\/wizard\/wizard-bind-host'/);
assert.match(code, /const bindHost\s*=\s*wizardBindHost\(wizardCfg\?\.executorHost\)/, '真源只算一次');
assert.match(code, /executorHost:\s*bindHost\b/, 'finish() 必须与探针同源');
assert.match(code, /checkPort\(form\.executorPort,\s*bindHost\)/, 'checkPort 必须按真实 bind host 探测');
assert.match(code, /portResult\?\.available\s*!==\s*false/, '端口探测失败必须拦住「下一步」');
assert.match(code, /wizard\.finish\.keyBindHost/, '完成页必须展示 bind host 摘要');
assert.doesNotMatch(code, /checkPort\(form\.executorPort,\s*'0\.0\.0\.0'\)/, '探针不得再硬编码全网卡');

console.log('wizard-bind-host selftest ok');

// R381：向导修复切片（跳过载荷保留、URL 内联校验、a11y/800×600 接线）。
const fresh = {
  adminApiUrl: '',
  executorName: '',
  executorPort: 8002,
  executorAddressPublic: '',
  executorToken: '',
  uvPythonInstallMirror: '',
  pullMode: true,
  autoStartExecutor: true,
  autoStart: false,
};

// ── WZ-01：已配置机器跳过 = 保留原配置 + 只关自动运行 ──────────────────
{
  const saved = {
    configured: true,
    adminApiUrl: 'http://10.20.30.40:3001',
    executorName: 'prod-executor',
    executorPort: 9100,
    executorAddressPublic: '10.20.30.40:9100',
    executorToken: '******',
    uvPythonInstallMirror: 'https://registry.npmmirror.com/-/binary/python-build-standalone',
    pullMode: false,
    autoStartExecutor: true,
    autoStart: true,
    executorHost: '127.0.0.1',
    maxConcurrentTasks: 7,
    logLevel: 'debug',
  };
  const payload = buildSkipPayload({ saved, fresh, bindHost: '127.0.0.1' });
  eq(payload.adminApiUrl, saved.adminApiUrl, 'WZ-01: adminApiUrl 必须保留');
  eq(payload.executorName, saved.executorName, 'WZ-01: 名称必须保留');
  eq(payload.executorPort, saved.executorPort, 'WZ-01: 端口必须保留');
  eq(payload.executorAddressPublic, saved.executorAddressPublic, 'WZ-01: 对外地址必须保留');
  eq(payload.executorToken, saved.executorToken, 'WZ-01: token 掩码必须原样回传（保留已存密钥）');
  eq(payload.uvPythonInstallMirror, saved.uvPythonInstallMirror, 'WZ-01: 下载源必须保留');
  eq(payload.pullMode, false, 'WZ-01: 回连模式保留已存值');
  eq(payload.autoStart, true, 'WZ-01: 跳过只关自动运行，不动开机自启');
  eq(payload.autoStartExecutor, false, 'WZ-01: 语义上关闭 autoStartExecutor');
  eq(payload.executorHost, '127.0.0.1', 'WZ-01: 监听地址沿用已存值');
  eq(payload.maxConcurrentTasks, 7, 'WZ-01: 未暴露档位不得被冲回默认');
  eq(payload.logLevel, 'debug', 'WZ-01: 日志级别不得被冲回默认');
  eq(payload.workDir, '', 'WZ-01: 工作目录仍按既有跳过语义清空');
}

// ── WZ-01：全新机器跳过仍走本地默认 ────────────────────────────────────
{
  const payload = buildSkipPayload({ saved: { configured: false }, fresh, bindHost: '0.0.0.0' });
  eq(payload.adminApiUrl, '', 'WZ-01: 全新机器 URL 仍为空');
  eq(payload.executorPort, 8002, 'WZ-01: 全新机器端口仍为 8002');
  eq(payload.pullMode, true, 'WZ-01: 全新机器保留回连模式默认开');
  eq(payload.autoStartExecutor, false, 'WZ-01: 全新机器跳过关闭自动运行');
  eq(payload.autoStart, false, 'WZ-01: 全新机器跳过关闭开机自启');
}

// ── WZ-04：URL 校验（私网/回环放行）────────────────────────────────────
{
  const invalid = (value, problem) => {
    const verdict = checkAdminApiUrl(value);
    eq(verdict.ok, false, `WZ-04: ${value} 应判非法`);
    eq(verdict.problem, problem, `WZ-04: ${value} 的错误类型`);
  };
  invalid('', 'empty');
  invalid('   ', 'empty');
  invalid('abc', 'invalid');
  invalid('ftp://example.com:3001', 'invalid');
  invalid('http://', 'invalid');
  invalid('http://user:pass@example.com:3001', 'userinfo');
  invalid('http://example.com:3001?x=1', 'queryHash');
  invalid('http://example.com:3001#frag', 'queryHash');

  for (const value of [
    'http://192.168.1.10:3001',
    'http://127.0.0.1:3001',
    'http://[::1]:3001',
    'https://intranet.local:3001/api',
  ]) {
    const verdict = checkAdminApiUrl(value);
    eq(verdict.ok, true, `WZ-04: ${value} 是合法地址（私网/回环必须放行）`);
    eq(verdict.value, value, `WZ-04: ${value} 原样返回`);
  }
}

// ── WZ-04：保存错误映射不暴露内部键名 ─────────────────────────────────
{
  eq(classifySaveError('adminApiUrl 必须是绝对 http(s) URL'), 'adminApiUrl', 'WZ-04: URL 字段错误归类');
  eq(classifySaveError('uvPath 必须是绝对路径'), 'uvPath', 'WZ-04: uvPath 字段错误归类');
  eq(classifySaveError('保存被拒绝：配置写入失败'), 'other', 'WZ-04: 非字段错误归类');
  const redacted = redactInternalKeys('adminApiUrl 必须是绝对 http(s) URL', {
    adminApiUrl: 'Admin API 地址',
  });
  eq(redacted.includes('adminApiUrl'), false, 'WZ-04: 脱敏后不得残留内部键名');
  eq(redacted, 'Admin API 地址 必须是绝对 http(s) URL', 'WZ-04: 键名替换为 UI 标签');
}

// ── 接线锚点：Wizard.tsx ──────────────────────────────────────────────
{
  const here = resolve(import.meta.dirname);
  const wizardSrc = readFileSync(resolve(here, '..', 'Wizard.tsx'), 'utf8')
    + readFileSync(resolve(here, 'step-welcome.tsx'), 'utf8');
  const code = wizardSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  // WZ-01：skipLocalOnly 必须走 buildSkipPayload，且不得再整包 DEFAULT_FORM。
  const skipBody = code.match(/async function skipLocalOnly[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(skipBody.includes('buildSkipPayload'), 'WZ-01: 跳过必须走 buildSkipPayload');
  assert.ok(!skipBody.includes('...DEFAULT_FORM'), 'WZ-01: 跳过不得再用 DEFAULT_FORM 整包覆盖');
  assert.ok(code.includes('friendlySaveError'), 'WZ-04: 保存错误必须走友好文案映射');

  // WZ-03：内网提示态主按钮直接前进，且中性提示内不再有第二个前进按钮。
  assert.match(code, /if \(testedOk \|\| needsSaveNotice\) \{/, 'WZ-03: 内网提示态必须直接前进');
  assert.ok(!code.includes('t(\'wizard.connect.privateContinue\')'), 'WZ-03: 不得保留「继续下一步」双入口');

  // WZ-04：URL 字段 aria + 焦点。
  const urlInput = code.match(/<Input\s+ref=\{urlRef\}[\s\S]*?\/>/)?.[0] ?? '';
  assert.ok(urlInput.includes('invalid={isInvalid}'), 'WZ-04: URL 输入必须把格式和连接失败传给 Input');
  assert.doesNotMatch(urlInput, /aria-invalid=/, 'WZ-04: 不得用格式校验覆盖 Input 的失败语义');
  assert.ok(code.includes('aria-describedby={describedBy || undefined}'), 'WZ-04: URL 输入必须 aria-describedby');
  assert.ok(code.includes('setUrlProblem(verdict.problem)') && code.includes('urlRef.current?.focus()'), 'WZ-04: 非法 URL 必须聚焦字段');

  // WZ-05：空名称点 Next 出错误 + 聚焦。
  assert.ok(code.includes('setNameTouched(true)') && code.includes('nameRef.current?.focus()'), 'WZ-05: 空名称 Next 必须聚焦名称输入');
  assert.ok(code.includes("lt('localWb3.wizardFix.nameRequired')"), 'WZ-05: 名称必填错误文案缺失');
  assert.ok(!code.includes('disabled={!canNext}'), 'WZ-05: Next 不得再静默禁用');

  // WZ-06：步骤 1 渲染跳过失败错误条 + 重试。
  assert.ok(code.includes('data-testid="wizard-skip-error"'), 'WZ-06: 步骤 1 错误条缺失');
  assert.ok(code.includes("lt('localWb3.wizardFix.skipRetry')"), 'WZ-06: 跳过失败重试入口缺失');

  // WZ-07/08：步骤条 progressbar 语义 + 端口失败 role=alert。
  assert.ok(code.includes('role="progressbar"'), 'WZ-07: 步骤条必须 role=progressbar');
  assert.ok(code.includes('aria-valuenow={step}'), 'WZ-07: 步骤条必须 aria-valuenow');
  assert.ok(code.includes("aria-current={i + 1 === step ? 'step' : undefined}"), 'WZ-07: 当前步必须 aria-current=step');
  assert.ok(code.includes("role={portResult.available ? 'status' : 'alert'}"), 'WZ-08: 端口失败必须 role=alert');

  // WZ-09/10：Token 掩码说明 + 回连模式不自动填对外地址。
  const tokenField = readFileSync(resolve(here, 'executor-token-field.tsx'), 'utf8');
  assert.ok(tokenField.includes("lt('localWb3.wizardFix.tokenMaskHint')"), 'WZ-09: Token 保持原值说明缺失');
  assert.ok(tokenField.includes('disabled={tokenMasked}'), 'WZ-09: 掩码哨兵不应可被「显示密钥」揭示');
  assert.ok(code.includes('!form.pullMode'), 'WZ-10: 回连模式开启时不得自动填对外地址');
  assert.ok(code.includes("lt('localWb3.wizardFix.publicLabelPull')"), 'WZ-10: 回连模式对外地址标签缺失');
}

// ── 文案：texts.ts 中英成对 ───────────────────────────────────────────
{
  const here = resolve(import.meta.dirname);
  const texts = readFileSync(resolve(here, '..', '..', 'local-agent', 'texts.ts'), 'utf8');
  const keys = [
    'localWb3.wizardFix.progressAria',
    'localWb3.wizardFix.urlRequired',
    'localWb3.wizardFix.urlInvalid',
    'localWb3.wizardFix.urlUserInfo',
    'localWb3.wizardFix.urlQueryHash',
    'localWb3.wizardFix.nameRequired',
    'localWb3.wizardFix.skipRetry',
    'localWb3.wizardFix.skipKeepHint',
    'localWb3.wizardFix.privateNextHint',
    'localWb3.wizardFix.skipWarningHint',
    'localWb3.wizardFix.tokenMaskHint',
    'localWb3.wizardFix.publicLabelPull',
    'localWb3.wizardFix.publicPlaceholderPull',
    'localWb3.wizardFix.saveUrlInvalid',
    'localWb3.wizardFix.saveUvInvalid',
    'localWb3.wizardFix.uvPathLabel',
    'localWb3.wizardFix.maxTasksLabel',
  ];
  for (const key of keys) {
    const hits = texts.split(`'${key}':`).length - 1;
    eq(hits, 2, `文案 ${key} 必须 zh/en 各一条`);
  }
}

// ── WZ-11/12：大窗限宽居中 + 矮窗主体可滚动 ───────────────────────────
{
  const here = resolve(import.meta.dirname);
  const wizardSrc = readFileSync(resolve(here, '..', 'Wizard.tsx'), 'utf8');
  const styles = readFileSync(resolve(here, 'wizard.css'), 'utf8');
  assert.match(wizardSrc, /className="wizard flex w-full max-w-\[580px\][^"]*"/, 'WZ-12: 大窗卡片限宽 580px');
  assert.match(wizardSrc, /wizard-canvas [^"]*items-center justify-center/, 'WZ-12: 卡片在可用区域居中');
  assert.match(styles, /\.wizard-scroll\s*\{[^}]*overflow-y: auto/, 'WZ-11: 矮窗主体可滚动');
  assert.match(styles, /\.wizard-scroll\s*\{[^}]*overflow-wrap: anywhere/, 'WZ-11: 连续错误或摘要文本可折行');
  assert.match(wizardSrc, /role="progressbar"[\s\S]*?<\/span>\s*<nav/, 'WZ-13: 回退按钮不可被进度条隐藏');
  assert.match(wizardSrc, /disabled=\{!done \|\| saving\}/, 'WZ-13: 仅已完成步骤可回退，保存中不可跳转');
  const steps = ['step-welcome', 'step-source', 'step-finish'].map(file => readFileSync(resolve(here, `${file}.tsx`), 'utf8'));
  const allSteps = [wizardSrc, ...steps].join('\n');
  eq(allSteps.match(/className="wizard-scroll"/g)?.length, 5, 'WZ-11: 五步正文均可独立滚动');
  for (const step of [steps[0], steps[2]]) {
    assert.match(step, /<InlineNotice[^>]*tabIndex=\{-1\}[^>]*wizard-error/, 'WZ-14: 保存失败应可聚焦');
  }
}

console.log('wizard-fixes selftest ok (WZ-01/03/04/05/06/07/08/09/10/11/12/13/14)');
