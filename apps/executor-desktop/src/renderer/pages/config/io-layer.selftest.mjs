/**
 * R7-B：配置 IO 层的**取数面自检 + 实现体唯一性**（源码文本契约的加固面）。
 *
 * 背景：设置页的检查更新 / 配置导出导入 / 诊断报告导出的实现已从
 * `ConfigPage.tsx` 搬进 `pages/config/use-config-io.ts`（写路径 + 状态）与
 * `pages/config/io-result.ts`（结果归一的纯函数）。源码文本契约必须读**实现
 * 真正所在的文件**——只读页面的话，搬一次文件守卫就静默变成"还在、但牙没了"。
 *
 * 这里钉两件事（都是 STC-073 先例的同一处置思路："另有一条断言钉住实现只在
 * 协作者、Facade 侧只剩转发"）：
 *
 *   ① **取数面自检**：本页读到的三个文件必须各自含预期锚点。锚点不在位时报
 *      "取数面漏了文件（实现又被搬到别处？）"，而不是让下游断言红成
 *      "代码真的没了"——两者的处置完全不同（前者是守卫自身坏了）。
 *   ② **实现体唯一性**：五条 IO 写路径实现体在 IO 层**各恰好一份**，且**不得
 *      回流页面**。只查"锚点存在"是不够的：实现体被复制一份、或被搬到第三个
 *      文件时，"存在"仍然成立 ⇒ 必须用计数钉住"唯一一份"。
 *
 * 刻意留在 `renderer.selftest.mjs` 之外的原因：那一份文件已在体量基线里
 * （棘轮只许降不许增），守卫越写越长会先撞上体量红线；把它放进
 * `pages/config/` 下与被测实现同目录，既让"守卫与实现在一起"成立，也让
 * 本文件对基线棘轮零影响（<600 非注释行、最长函数 <300）。
 *
 * 由 `renderer.selftest.mjs` 尾部 import 驱动（`npm run test:renderer`）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fieldErrorProps } from './agent-matrix.ts';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

const configPage = read('../ConfigPage.tsx');
const ioLayer = read('./use-config-io.ts');
const ioResult = read('./io-result.ts');

let checked = 0;
const check = (cond, msg) => {
  checked += 1;
  if (!cond) throw new Error(`R7-B 配置 IO 取数面: ${msg}`);
};

// ── ① 取数面自检：三个文件各自必须含预期锚点 ─────────────────────────
for (const [file, src, anchors] of [
  ['pages/ConfigPage.tsx', configPage, [
    // A-3 哨兵字面量与它的 i18n 映射必须留在页面（跨进程契约：主进程
    // ipc-handlers.ts 回的是同一个字面量，主进程侧 selftest 以
    // ConfigPage.tsx 为取数面钉住"哨兵 ⇒ 双语文案、不得内联中文"）。
    'UPDATER_UNSUPPORTED_INSTALL',
    "t('cfg.gen.updateUnsupportedInstall')",
    // EXEC-03：macOS 未签名包哨兵 + 手动下载文案映射，同一契约第二分支。
    'UPDATER_UNSIGNED_DARWIN',
    "t('cfg.gen.updateUnsignedDarwin')",
    // 按钮接线仍必须在页面（IO 层没有 JSX）。
    'exportDiagnostics',
    'exportConfig',
    'importConfig',
  ]],
  ['pages/config/use-config-io.ts', ioLayer, [
    'exportDiagnosticReport',
    'planImportResult',
    'setAutoLaunch',
    'try',
  ]],
  ['pages/config/io-result.ts', ioResult, [
    'cfg.io.importFailed',
    'cfg.io.diagnosticFailed',
    'planUpdateCheckText',
  ]],
]) {
  for (const anchor of anchors) {
    check(src.includes(anchor),
      `${file} 缺锚点「${anchor}」——取数面漏了文件（IO 实现又被搬到别处？），不是代码真的没了`);
  }
}

// ── ② 实现体唯一性：各恰好一份，且不得回流页面 ───────────────────────
const IO_BODIES = [
  'async function exportDiagnostics',
  'async function importConfig',
  'async function exportConfig',
  'async function checkUpdate',
  'function toggleAutoLaunch',
];
for (const body of IO_BODIES) {
  const n = ioLayer.split(body).length - 1;
  check(n === 1, `${body} 在 IO 层出现 ${n} 次（应为 1）——实现体被复制或搬到了取数面之外`);
  check(!configPage.includes(body),
    `ConfigPage 又长回了 ${body} 的实现体——IO 写路径应只在 pages/config/use-config-io.ts（页面只留接线）`);
}
// 结果归一的四个纯函数同样各恰好一份（同一理由）。
for (const fn of ['planExportResult(', 'planImportResult(', 'planDiagnosticsResult(', 'planUpdateCheckText(']) {
  const n = ioLayer.split(fn).length - 1;
  check(n === 1, `${fn} 在 IO 层出现 ${n} 次（应为 1）——结果归一的实现被复制或搬到了取数面之外`);
}

// ── ③ 页面侧只留接线：三处状态位仍由页面消费（JSX 里读得到） ─────────
for (const anchor of ['ioBusy', 'ioMsg', 'diagBusy', 'diagMsg', 'checking', 'checkMsg']) {
  check(configPage.includes(anchor), `页面不再消费 ${anchor}——IO 层的状态没有出口（JSX 接线丢了？）`);
}

// ── ④ 实现面的纪律（PLAN-EXECUTOR-DESKTOP-UX 5.2 的"接线 + 纪律"随实现
//    一起搬过来）：旧版 preload 缺通道必须降级、失败必须页内可见、reject 后
//    按钮必须能再点（try/catch/finally）。这三条原本锚在 ConfigPage.tsx 上，
//    实现搬走后继续锚页面就变成"断言实现体在页面"（假红/假绿两向都可能）
//    ⇒ 按 STC-073 先例改为锚实现真正所在的文件。 ─────────────────────
check(ioLayer.includes("typeof window.electronAPI.exportDiagnosticReport === 'function'"),
  '诊断导出必须做 typeof 守卫（旧 preload 下会同步抛异常导致白屏）');
check(ioLayer.includes('diagMsg') && ioResult.includes('cfg.io.diagnosticFailed'),
  '诊断导出失败必须页内可见（diagMsg + cfg.io.diagnosticFailed）');
check(/async function exportDiagnostics\(\)[\s\S]{0,900}?try\s*\{[\s\S]{0,600}?\}\s*catch[\s\S]{0,400}?\}\s*finally\s*\{/.test(ioLayer),
  'exportDiagnostics 必须 try/catch/finally（否则失败后按钮永久禁用）');
// 导出/导入同理：两条链路各自的 try/catch/finally 不得缺（同一缺陷形态）
check(/async function exportConfig\(\)[\s\S]{0,900}?try\s*\{[\s\S]{0,600}?\}\s*catch[\s\S]{0,400}?\}\s*finally\s*\{/.test(ioLayer),
  'exportConfig 必须 try/catch/finally（否则失败后按钮永久禁用）');
check(/async function importConfig\(\)[\s\S]{0,2000}?try\s*\{[\s\S]{0,1200}?\}\s*catch[\s\S]{0,400}?\}\s*finally\s*\{/.test(ioLayer),
  'importConfig 必须 try/catch/finally（否则失败后按钮永久禁用）');
check(/async function checkUpdate\(\)[\s\S]{0,900}?try\s*\{[\s\S]{0,600}?\}\s*catch[\s\S]{0,400}?\}\s*finally\s*\{/.test(ioLayer),
  'checkUpdate 必须 try/catch/finally（否则失败后按钮永久禁用）');
// F-38：检查更新的 6s 自动清除定时器必须随卸载清理
check(/checkMsgTimerRef[\s\S]{0,200}?clearTimeout/.test(ioLayer),
  'checkMsg 的 6s 定时器必须在卸载时清理（F-38：否则对已卸载组件 setState）');

// ── ⑤ A-3 跨进程契约：**去注释后**仍须在页面里 ────────────────────────
// 主进程侧 updater.selftest.ts 以 ConfigPage.tsx 的 includes 断言"哨兵 ⇒ 双语
// 文案"；`includes` 会被**注释**满足（哨兵字面量在解释性注释里出现过多次）。
// 本条比它更强：剥掉注释后再查，确保哨兵字面量与 i18n 映射是**代码**里的
// 活字面量，而不是注释里的回声。跨进程契约（主进程回的就是这个字面量）一旦
// 被"注释满足"，A-3 的"不得内联中文"守卫就形同虚设。
{
  const codeOnly = configPage
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  check(codeOnly.includes("'UPDATER_UNSUPPORTED_INSTALL'"),
    'A-3 哨兵字面量必须作为代码里的活字面量存在（注释里出现不算）');
  check(codeOnly.includes("t('cfg.gen.updateUnsupportedInstall')"),
    'A-3 哨兵必须映射成 i18n 双语文案（不得内联中文）');
  check(codeOnly.includes("'UPDATER_UNSIGNED_DARWIN'"),
    'EXEC-03 未签名哨兵必须作为代码里的活字面量存在（注释里出现不算）');
  check(codeOnly.includes("t('cfg.gen.updateUnsignedDarwin')"),
    'EXEC-03 未签名哨兵必须映射成 i18n 双语文案（不得内联中文）');
}

console.log(`R7-B 配置 IO 取数面: ${checked} 条断言通过（取数面自检 / 实现体唯一性 / 页面接线）`);

// R377 CF-04/05/06/12：本地模型表单的焦点/滚动/错误 aria/英文示例/短视口契约。
// 单独成文件（与实现在同目录），由本入口统一接线，避免撑大既有守卫或
// renderer.selftest.mjs 的体量棘轮。
const lmSection = read('./LocalModelSection.tsx');
const lmCss = read('../../styles/pages/config-v5.css');
const lmI18n = read('../../i18n.ts');

let lmChecked = 0;
const lmCheck = (cond, msg) => {
  lmChecked += 1;
  if (!cond) throw new Error(`R377 本地模型表单: ${msg}`);
};

// ── CF-05：标签样式 ─────────────────────────────────────────────────
const titleRule = /\.cfgx-row-title \{([\s\S]*?)\}/.exec(lmCss)?.[1] ?? '';
lmCheck(/font-size:\s*var\(--fs-sm\)/.test(titleRule), '.cfgx-row-title 必须用全站标签字号 --fs-sm（12px）');
lmCheck(/font-weight:\s*600/.test(titleRule), '.cfgx-row-title 必须 600 字重');
lmCheck(/color:\s*var\(--text2\)/.test(titleRule), '.cfgx-row-title 必须用 --text2 标签色');

// ── CF-05：错误节点 + 输入 ARIA 关联 ────────────────────────────────
lmCheck(lmSection.includes('id={`cfgx-err-${field}`}'), '错误节点 id 必须是 cfgx-err-<field>');
lmCheck(lmSection.includes('className="cfgx-error" role="alert"'), '错误节点必须用 .cfgx-error + role=alert（不得回到 .cfg-hint 灰色）');
const errProps = fieldErrorProps({ baseUrl: 'x' }, 'baseUrl');
lmCheck(errProps.className === 'input error', 'fieldErrorProps 有错时必须加 .error');
lmCheck(errProps['aria-invalid'] === true, 'fieldErrorProps 有错时必须 aria-invalid=true');
lmCheck(errProps['aria-describedby'] === 'cfgx-err-baseUrl', 'aria-describedby 必须指向错误节点 id');
for (const field of ['baseUrl', 'model', 'temperature', 'maxTokens']) {
  lmCheck(lmSection.includes(`fieldErrorProps(errors, '${field}')`), `校验字段 ${field} 的输入必须接 fieldErrorProps`);
}

// ── CF-04：聚焦 / 滚动 / 焦点归还 ───────────────────────────────────
lmCheck(lmSection.includes('ref={formRef}') && lmSection.includes('ref={addButtonRef}'), '表单与「新增模型」按钮必须持有 ref');
lmCheck(lmSection.includes("form.scrollIntoView({ block: 'start' })"), '打开表单必须 scrollIntoView 到顶部');
lmCheck(lmSection.includes("querySelector<HTMLInputElement>('input[data-autofocus]')"), '必须定位表单首个 input');
lmCheck(lmSection.includes('focus({ preventScroll: true })'), '首个 input 必须获得焦点（避免与滚动互相抢）');
lmCheck((lmSection.match(/restoreAddFocusRef\.current = true/g) ?? []).length >= 2, '取消与保存成功两条关闭路径都必须标记归还焦点');
lmCheck(lmSection.includes('addButtonRef.current?.focus()'), '关闭后焦点必须回到「新增模型」按钮');

// ── CF-06：示例文案走 i18n，英文值无中文 ─────────────────────────────
const zhBlock = lmI18n.slice(lmI18n.indexOf('  zh: {'), lmI18n.indexOf('  en: {'));
const enBlock = lmI18n.slice(lmI18n.indexOf('  en: {'));
const zhExample = /'cfg\.localModel\.example': '([^']*)'/.exec(zhBlock)?.[1];
const enExample = /'cfg\.localModel\.example': '([^']*)'/.exec(enBlock)?.[1];
lmCheck(zhExample === '示例：', `zh 示例词条应为「示例：」（得到 ${JSON.stringify(zhExample)}）`);
lmCheck(typeof enExample === 'string' && enExample.trim() !== '' && !/[\u4e00-\u9fff]/.test(enExample), `en 示例词条必须非空且无中文（得到 ${JSON.stringify(enExample)}）`);
lmCheck((lmSection.match(/t\('cfg\.localModel\.example'\)/g) ?? []).length >= 2, 'Base URL 与模型名两条 hint 都必须走 cfg.localModel.example');
lmCheck(!lmSection.includes('示例：'), 'LocalModelSection 不得再硬编码「示例：」');

// ── CF-12：短视口 padding 不再只限英文 ──────────────────────────────
const shortWide = /@media \(max-height: 720px\) and \(min-width: 960px\) \{([\s\S]*?)\n\}/.exec(lmCss)?.[1] ?? '';
lmCheck(shortWide.includes('.cfgx-row') && !shortWide.includes("html[lang='en']"), '≥960 短视口 padding 必须对中文生效（不得只限 html[lang=en]）');
lmCheck(lmCss.includes('@media (max-height: 720px) and (max-width: 959px)'), '760 档必须有短视口 padding 覆盖');

console.log(`R377 本地模型表单 a11y: ${lmChecked} 条断言通过（焦点/滚动/错误 aria/英文示例/短视口）`);


// R378 CF-07/08/09：配置页中等缺陷的回归断言。
// 与上方 IO 守卫分开陈列：这里钉的是「纯函数真行为 + 页面只做接线」，
// 不是配置 IO 的取数面。三组断言分别对应：
//   CF-07 端口 99999 钳制后不得同时报范围错误（0/负数/非数字仍报错）；
//   CF-08 搜索「主题/外观/开机启动/自动运行/模型/API 地址」命中正确分区；
//   CF-09 网络页「当前生效」显示本页监听地址/端口/回连模式，连接页四项不回归。
const cfPage = configPage;
{
  const { portRangeErrorOf } = await import('./port-range.ts');
  const { effectiveSummaryOf } = await import('./effective-summary.ts');
  const { searchResultsOf } = await import('./search-index.ts');
  const { FIELD_SEARCH_KEYWORDS, searchFieldKeysOf } = await import('./search-config.ts');

  let cfChecked = 0;
  const cfCheck = (cond, msg) => {
    cfChecked += 1;
    if (!cond) throw new Error(`R378 CF-07/08/09: ${msg}`);
  };
  const cfEq = (got, want, msg) => {
    cfChecked += 1;
    const a = JSON.stringify(got);
    const b = JSON.stringify(want);
    if (a !== b) throw new Error(`R378 CF-07/08/09: ${msg}（得到 ${a}，期望 ${b}）`);
  };

  // ── CF-07：钳制值 vs 范围错误互斥（真值表）──────────────────────────
  const portError = (raw, settled) => portRangeErrorOf({ raw, settled, min: 1, max: 65535 });
  cfCheck(portError('99999', 65535) === false,
    '99999 失焦已钳到 65535 时不得再显示「端口范围」错误（CF-07 核心）');
  cfCheck(portError('65536', 65535) === false, '刚越上界（65536）同样只提示已调整，不报错');
  cfCheck(portError('  99999 ', 65535) === false, '首尾空白不影响上界钳制判定');
  cfCheck(portError('8002', 8002) === false, '区间内合法值不报错');
  cfCheck(portError('1', 1) === false, '下界 1 合法');
  cfCheck(portError('65535', 65535) === false, '上界 65535 合法');
  cfCheck(portError('', 8002) === false, '空串回落默认，不报「非法」（既有语义）');
  cfCheck(portError('   ', 8002) === false, '纯空白同空串');
  cfCheck(portError('0', 1) === true, '0 仍按既有规则报错（不因本次修复被放过）');
  cfCheck(portError('-5', 1) === true, '负数仍报错');
  cfCheck(portError('abc', 8002) === true, '非数字仍报错');
  cfCheck(portError('0.5', 0) === true, '小数前缀解析为 0，低于下界仍报错');
  cfCheck(portError('70000', 65535) === false, '其它超上界整数同样只提示不报错');
  // 页面接线：onBlur 必须把收口值传给校验，且 numBlur 必须返回 settled。
  cfCheck(/onBlur=\{\(e\) => \{\s*const settled = numBlur\('executorPort', EXECUTOR_PORT, e\.target\.value\);\s*validatePortRange\(e\.target\.value, settled\.parsed\);/.test(cfPage),
    '端口 onBlur 必须用 settled.parsed 做范围校验（否则 99999 仍会报错）');
  cfCheck(/function numBlur\(key: string, rule: NumRule, raw: string\): \{ parsed: number; clamped: boolean \}/.test(cfPage),
    'numBlur 必须返回收口结果供调用方复用');
  cfCheck(cfPage.includes("t('cfg.error.clamped', clampNotice.executorPort)"),
    '上界钳制必须由 clampNotice（非红色 role=status）表达「已调整为 65535」');

  // ── CF-08：搜索命中字段 + 分区 + 同义词（真行为）────────────────────
  const cfT = (key) => ({
    'cfg.section.connection': '连接与身份',
    'cfg.section.network': '网络地址',
    'cfg.section.about': '关于与更新',
    'cfg.section.localModel': '本地模型',
    'cfg.conn.adminApiLabel': 'Admin API 地址',
    'cfg.net.portLabel': '监听端口',
    'cfg.gen.themeLabel': '外观主题',
    'cfg.gen.autoLaunchTitle': '开机自动启动桌面端',
    'cfg.gen.autoRunTitle': '启动时自动运行执行器',
    'cfg.gen.logLevelLabel': '日志级别',
  })[key] ?? key;
  const cfSections = [
    { id: 'connection', labelKey: 'cfg.section.connection' },
    { id: 'network', labelKey: 'cfg.section.network' },
    { id: 'about', labelKey: 'cfg.section.about' },
    { id: 'localModel', labelKey: 'cfg.section.localModel' },
  ];
  const cfKeys = {
    connection: ['adminApiUrl'],
    network: ['executorHost', 'executorPort', 'pullMode'],
    about: ['logLevel', 'autoStartExecutor', 'themeMode', 'autoLaunch'],
    localModel: [],
  };
  const cfLabels = [
    ['adminApiUrl', 'cfg.conn.adminApiLabel'],
    ['executorPort', 'cfg.net.portLabel'],
    ['themeMode', 'cfg.gen.themeLabel'],
    ['autoLaunch', 'cfg.gen.autoLaunchTitle'],
    ['autoStartExecutor', 'cfg.gen.autoRunTitle'],
    ['logLevel', 'cfg.gen.logLevelLabel'],
  ];
  const cfKeywords = {
    themeMode: ['主题', '外观', '深色', '浅色', 'theme', 'appearance', 'dark', 'light'],
    autoLaunch: ['开机启动', '开机自启', '自启动', '随系统启动', 'launch at login', 'startup'],
    autoStartExecutor: ['开机启动', '自动运行', '自启动', 'auto run', 'startup'],
    adminApiUrl: ['api 地址', '中台地址', '平台地址', 'admin api'],
  };
  const cfSearch = (query) => searchResultsOf({
    query, sections: cfSections, sectionKeys: cfKeys, fieldLabelKeys: cfLabels, fieldKeywords: cfKeywords, t: cfT,
  });
  const fieldHit = (hits, id, section) => hits.some((h) => h.kind === 'field' && h.id === id && h.section === section);
  cfCheck(fieldHit(cfSearch('主题'), 'themeMode', 'about'), '「主题」必须命中关于页 themeMode');
  cfCheck(fieldHit(cfSearch('外观'), 'themeMode', 'about'), '「外观」必须命中关于页 themeMode');
  cfCheck(fieldHit(cfSearch('开机启动'), 'autoLaunch', 'about'), '「开机启动」必须命中关于页 autoLaunch（同义词）');
  cfCheck(fieldHit(cfSearch('自动运行'), 'autoStartExecutor', 'about'), '「自动运行」必须命中 autoStartExecutor');
  cfCheck(cfSearch('模型').some((h) => h.kind === 'section' && h.section === 'localModel'),
    '「模型」必须命中「本地模型」分区（provider 表单字段范围见汇报）');
  cfCheck(fieldHit(cfSearch('API 地址'), 'adminApiUrl', 'connection'), '「API 地址」必须命中 Admin API 地址');
  cfCheck(fieldHit(cfSearch('端口'), 'executorPort', 'network'), '「端口」既有命中不回归');
  cfEq(cfSearch('zzz-not-exist'), [], '无匹配才空态');
  cfCheck(cfPage.includes("['themeMode', 'cfg.gen.themeLabel']"), 'FIELD_LABEL_KEYS 必须含 themeMode');
  cfCheck(cfPage.includes("['autoLaunch', 'cfg.gen.autoLaunchTitle']"), 'FIELD_LABEL_KEYS 必须含 autoLaunch');
  const searchConfig = read('./search-config.ts');
  cfCheck(searchConfig.includes("about: ['themeMode', 'autoLaunch']"),
    '搜索键表必须把 themeMode/autoLaunch 放进 about 分区');
  cfEq(searchFieldKeysOf({ about: ['logLevel'], network: ['executorPort'] }).about,
    ['logLevel', 'themeMode', 'autoLaunch'], 'searchFieldKeysOf 追加仅搜索字段且不改原表');
  cfEq(searchFieldKeysOf({ about: ['logLevel'], network: ['executorPort'] }).network,
    ['executorPort'], '无仅搜索字段的分区保持原键不变');
  cfEq(FIELD_SEARCH_KEYWORDS.autoLaunch.includes('开机启动'), true,
    'autoLaunch 同义词必须含「开机启动」');
  cfCheck(cfPage.includes('fieldKeywords: FIELD_SEARCH_KEYWORDS'),
    '页面必须把同义词表交给 searchResultsOf（否则「开机启动」仍无结果）');

  // ── CF-09：右栏按分区生成（真值表）──────────────────────────────────
  const net = effectiveSummaryOf({
    section: 'network',
    saved: { executorHost: '0.0.0.0', executorPort: 8002, pullMode: true, adminApiUrl: 'http://192.168.1.10:3001' },
    agentLabel: '标准',
    portFallback: 8002,
    concurrencyFallback: 10,
  });
  cfEq(net.map((item) => item.labelKey),
    ['cfg.net.hostLabel', 'cfg.net.portLabel', 'cfg.net.pullToggleLabel', 'cfgx.effective.platform'],
    '网络页四项 = 监听地址/监听端口/回连模式/平台地址');
  cfEq(net.map((item) => item.value), ['0.0.0.0', '8002', 'on', 'http://192.168.1.10:3001'],
    '网络页显示已保存的监听地址 0.0.0.0、端口 8002、回连开启与平台地址');
  cfEq(net[2].valueKey, 'wizard.finish.pullOn', '回连模式值走 i18n（已开启/On）');
  const netDefaults = effectiveSummaryOf({
    section: 'network',
    saved: { executorHost: '', executorPort: null, pullMode: false, adminApiUrl: '' },
    agentLabel: '',
    portFallback: 8002,
    concurrencyFallback: 10,
  });
  cfEq(netDefaults.map((item) => item.value), ['0.0.0.0', '8002', 'off', '—'],
    '网络页脏值回落：空 host→0.0.0.0、null 端口→8002、回连关、平台地址—');
  cfEq(netDefaults[2].valueKey, 'wizard.finish.pullOff', '回连关闭值走 i18n');
  const conn = effectiveSummaryOf({
    section: 'connection',
    saved: {
      adminApiUrl: 'http://192.168.1.10:3001', executorAddressPublic: '192.168.1.20:8002',
      maxConcurrentTasks: 10, agentPermissionProfile: 'standard',
    },
    agentLabel: '标准（沙箱内试跑验证）',
    portFallback: 8002,
    concurrencyFallback: 10,
  });
  cfEq(conn.map((item) => item.labelKey),
    ['cfgx.effective.platform', 'cfgx.effective.public', 'cfgx.effective.concurrency', 'cfgx.effective.agent'],
    '连接页保持原四项（不回归）');
  cfEq(conn.map((item) => item.value),
    ['http://192.168.1.10:3001', '192.168.1.20:8002', '10', '标准（沙箱内试跑验证）'],
    '连接页取值仍来自已保存基线');
  cfCheck(!net.some((item) => item.key === 'agent'), '网络页不再混入 Agent 档位项');
  cfCheck(!conn.some((item) => item.key === 'host' || item.key === 'pull'), '连接页不混入网络监听项');
  cfCheck(cfPage.includes('section="connection"') && cfPage.includes('section="network"'),
    '两分区必须各自挂 EffectiveCard（连接页四项不回归 / 网络页换字段）');
  const effectiveCard = read('./EffectiveCard.tsx');
  cfCheck(effectiveCard.includes('data-cfgx-effective-section={section}')
    && effectiveCard.includes('data-cfgx-effective={item.key}'),
  '右栏必须带分区/条目锚点（probe 断言用）');
  cfCheck(effectiveCard.includes('agentRawNode') && cfPage.includes('data-raw-enum={String(savedForm.agentPermissionProfile'),
    '连接页 Agent 档位原枚举必须仍退到 data-*（既有守卫）');

  // ── CF-10：关于页 IA 拆分（同分区两组 + 诊断默认折叠）──────────────────
  const aboutView = read('./AboutSection.tsx');
  const aboutViewHelper = read('./about-view.ts');
  const cfgTexts = read('../../local-agent/texts.ts');
  const cfgI18n = read('../../i18n.ts');
  const cfgCss = read('../../styles/pages/config-v5.css');
  cfCheck(cfPage.includes("import AboutSection from './config/AboutSection'")
    && cfPage.includes('<AboutSection'), '关于页 JSX 必须外提到 AboutSection 并只剩一次挂载');
  cfCheck(!cfPage.includes('cfg-about-group-needs-save')
    && !cfPage.includes('data-cfgx-field="notifyEnabled"'), '旧内联关于页 JSX 不得留在主函数（体量棘轮）');
  cfCheck(cfPage.includes("{ labelKey: 'cfgx.nav.system', sections: ['about'] }"),
    'NAV_GROUPS / 分区 key 不因 IA 重组而改变（深链与 Alt 序号同步）');
  cfCheck(aboutView.includes('data-testid="cfg-about-group-needs-save"')
    && aboutView.includes('data-testid="cfg-about-group-instant"'),
  '两个带标题的分组块必须保留既有 testid（回归探针锚点）');
  const aboutFields = ['uiLanguage', 'logLevel', 'autoStartExecutor', 'notifyEnabled',
    'notifyQuietHoursEnabled', 'notifyQuietStart', 'themeMode', 'autoLaunch'];
  cfCheck(aboutFields.every((key) => aboutView.includes(`field="${key}"`)),
    '8 个字段的 data-cfgx-field 锚点必须逐一保留（搜索命中/编辑/保存不回归）');
  const coreOrder = ['uiLanguage', 'themeMode', 'notifyEnabled']
    .map((key) => aboutView.indexOf(`field="${key}"`));
  cfCheck(coreOrder.every((n) => n >= 0) && coreOrder[0] < coreOrder[1] && coreOrder[1] < coreOrder[2],
    '首屏三项核心字段顺序：界面语言 → 外观主题 → 系统通知');
  cfCheck(/<details\s+className="cfgx-maint"\s+data-testid="cfg-about-maintenance">/.test(aboutView)
    && !/<details[^>]*\bopen\b/.test(aboutView),
  '诊断与维护必须是默认折叠的原生 <details>（无 open 属性）');
  cfCheck(['checkUpdate', 'exportConfig', 'importConfig', 'exportDiagnostics', 'HealthPanelCard']
    .every((anchor) => aboutView.includes(anchor)),
  '折叠区内三张运维卡与既有 IO 接线逐字保留');
  cfCheck(aboutViewHelper.includes('export function uiLanguageValue')
    && cfPage.includes("import { uiLanguageValue } from './config/about-view'"),
  '界面语言受控值判定共用一份，页面不再内联');
  for (const key of ['cfgx.ia.groupCore', 'cfgx.ia.groupAdvanced', 'cfgx.ia.maintenance', 'cfgx.ia.maintenanceHint']) {
    cfEq(cfgTexts.split(`'${key}':`).length - 1, 2, `新文案 ${key} 必须 zh/en 成对（texts.ts，各一份）`);
  }
  cfCheck(!cfgI18n.includes('cfgx.ia.'), 'CF-10 新文案不得占 i18n.ts 棘轮（+0 行）');
  cfCheck(cfgCss.includes('.cfgx-maint > .cfgx-maint-summary') && cfgCss.includes('.cfgx-maint[open]'),
    'config-v5.css 必须自带折叠摘要/展开态样式（不改 C1 的 pages.css）');

  console.log(`R378 CF-07/08/09 + R380 CF-10: ${cfChecked} 条断言通过（端口钳制/搜索命中/右栏分区/IA 折叠）`);
}
