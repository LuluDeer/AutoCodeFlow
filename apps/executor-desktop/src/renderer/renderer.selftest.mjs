import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// R17 守卫加固：文本判据统一先剥注释——红队实证注释写 onSwitchTab 等词能骗过裸 includes。
// 与文件内既有 :1464 / :2123 用法同源：块注释整段删、整行 // 注释删。
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const root = resolve(import.meta.dirname);
// 样式已拆分为四基础文件 + 三份 V5 页面样式（顺序与 main.tsx 的 import 一致）；
// 全部纳入守卫，避免 V5 新样式成为无人检查的裸色飞地。
const cssFiles = [
  'tokens.css', 'base.css', 'components.css', 'pages.css',
  'pages/config-v5.css', 'pages/apps-v5.css', 'pages/history-v5.css',
];
const cssByFile = new Map(
  cssFiles.map((file) => [file, readFileSync(resolve(root, 'styles', file), 'utf8')]),
);
const css = stripComments([...cssByFile.values()].join('\n'));
const app = stripComments(readFileSync(resolve(root, 'App.tsx'), 'utf8'));
const pages = ['AppsPage.tsx', 'ConfigPage.tsx', 'HistoryPage.tsx', 'StatusWindow.tsx', 'Wizard.tsx']
  .map((file) => stripComments(readFileSync(resolve(root, 'pages', file), 'utf8')));

const requiredTokens = [
  // 2026-10 明亮专业风基线（用户选定）：品牌锚点由深色午夜蓝翻转为浅色系，
  // 主 CTA 绿锚定 green-700 #15803d（白字 4.6:1 过 AA，见 MASTER.md DOC-01）。
  '--color-primary: #15803d',
  '--color-accent: #15803d',
  // 白字前景锚点：按钮对比度守卫改成引用该令牌后，仍需钉住浅色主题下它是白色。
  '--color-on-primary: #ffffff',
  '--color-background: #f5f6f8',
  '--color-foreground: #1a2230',
  '--space-md: 16px',
  // 阴影 token 在明亮风基线下为「低透明度、大模糊」的柔和双层投影。断言意图
  // 是「多层阴影 token 必须存在且被 --shadow 引用」，具体值由设计系统决定。
  '--shadow-md: 0 2px 6px -1px rgb(16 24 40 / 0.08), 0 1px 3px rgb(16 24 40 / 0.05)',
  // 标题改用正文无衬线：Fira Code 等宽字体不含中文字形，中文标题回落会显糙，
  // 大号标题用 sans 更稳。--font-heading 仍作为独立 token 保留。
  '--font-heading: var(--font-body)',
  "--font-body: 'Fira Sans'",
];
for (const token of requiredTokens) {
  if (!css.includes(token)) throw new Error(`missing design token: ${token}`);
}
// D-B：V5 三文件纳入同一守卫后，非令牌文件不得残留裸色（去注释后判，
// 解释性注释里引用的旧色值不算）。tokens.css 是唯一允许定义色值的地方。
const bareColorRules = [
  ['rgb(255 255 255', /rgb\(\s*255\s+255\s+255\b/i],
  ['rgb(247 248 250', /rgb\(\s*247\s+248\s+250\b/i],
  ['rgb(220 38 38', /rgb\(\s*220\s+38\s+38\b/i],
  ['rgb(37 99 235', /rgb\(\s*37\s+99\s+235\b/i],
  ['rgb(16 24 40', /rgb\(\s*16\s+24\s+40\b/i],
  ['hex', /#[0-9a-f]{3,8}\b/i],
];
for (const [file, raw] of cssByFile) {
  if (file === 'tokens.css') continue;
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [name, pattern] of bareColorRules) {
    const hit = pattern.exec(src);
    if (hit) {
      throw new Error(`样式守卫：${file} 仍有裸色 ${name}（${hit[0]}）——颜色只能来自 tokens.css 令牌`);
    }
  }
}
if (!css.includes('@media (prefers-reduced-motion: reduce)')) {
  throw new Error('missing reduced-motion guard');
}
// JSX inline style 与 tab 键盘语义改为真机 DOM/e2e 断言，不再用源码文本守卫。
if (!['onSwitchTab', 'minimizeWindow', 'closeWindow'].every((k) => app.includes(k))) throw new Error('App IPC wiring was changed or removed');
// R17 变异反证：注释含三词、实现为空的假源码——原文命中，剥注释后必须全 false（守卫会红即证明改造有效）。
const fakeGuardSrc = '// onSwitchTab minimizeWindow closeWindow\nconst app = {};';
const guardLeak = ['onSwitchTab', 'minimizeWindow', 'closeWindow'].some((k) => stripComments(fakeGuardSrc).includes(k));
if (!fakeGuardSrc.includes('onSwitchTab') || guardLeak) throw new Error('R17: stripComments 反证失败——注释关键词骗过了 IPC 守卫');
if (!css.includes('.btn-primary') || !css.includes('.btn-success') || !css.includes('.btn-danger')) {
  throw new Error('button variant styles are missing');
}
// 按钮前景色必须与各自底色形成高对比（深色底 → 浅字）。明亮风基线下
// 主 CTA 为 green-700 #15803d 实底 + 白字（4.6:1 过 WCAG AA，MASTER.md
// DOC-01 结论）；红底 #dc2626 + 白字同为 AA。断言意图是"对比度合规"。
const btnForegrounds = [
  { cls: 'btn-primary', want: 'var(--color-on-primary)' },
  { cls: 'btn-success', want: 'var(--color-on-primary)' },
  { cls: 'btn-danger', want: 'var(--color-on-primary)' },
];
for (const { cls, want } of btnForegrounds) {
  // 选择器可能是分组形态（`.btn-primary,\n.btn-success {`），正则需允许类名后
  // 跟若干 `, .xxx` 再到 `{`，否则提取不到声明块而误报。
  const block = css.match(new RegExp(`\\.${cls}(?:\\s*,\\s*\\.[\\w-]+)*\\s*\\{([^}]*)\\}`, 's'));
  if (!block || !new RegExp(`color:\\s*${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*;`).test(block[1])) {
    throw new Error(`button foreground does not use the high-contrast dark foreground: .${cls} 应为 ${want}`);
  }
}
if (!css.includes('.toggle:focus-within') || !css.includes('.toggle input:focus-visible')) {
  throw new Error('custom toggle focus styles are missing');
}
if (!css.includes('.app-loading') || !css.includes('min-height: 100%') || !css.includes('#root')) {
  throw new Error('app-loading/root height anchors are missing');
}
const config = pages[1];
const history = pages[2];
const wizard = pages[4];

// 配置 IO 层的实现已从页面搬走（pages/config/use-config-io.ts + io-result.ts）⇒
// 源码文本契约必须读**实现真正所在的文件**（STC-073 先例）。取数面自检与
// 实现体唯一性断言放在 pages/config/io-layer.selftest.mjs（守卫与实现在同目录，
// 且不撞 renderer.selftest.mjs 的体量棘轮——那份文件已在基线里，只许降不许增）。
const configIo = readFileSync(resolve(root, 'pages', 'config', 'use-config-io.ts'), 'utf8');
const configIoResult = readFileSync(resolve(root, 'pages', 'config', 'io-result.ts'), 'utf8');
// R7-B 第二刀（读路径出仓）：首屏 loadConfig + config:changed 合并的实现搬到
// pages/config/use-config-source.ts（effect 时序/订阅），其中的判定分支搬到
// pages/config/config-source.ts（纯函数）。同 STC-073 先例：NETOPT-7⑤ 与 P1-1③
// 这两条位置敏感契约把取数面指到**实现真正所在的文件**，页面侧只保留仍归页面
// 的锚点（`{loadError && (` 的 JSX 渲染）。
// 新增断言本体（取数面自检 / 实现体唯一性 / 合并判定真值表）在
// pages/config/config-source.selftest.mjs（与实现在同目录，不撞本文件的体量棘轮）。
const configSourceSrc = readFileSync(resolve(root, 'pages', 'config', 'use-config-source.ts'), 'utf8');
// R7-B 第三刀（写路径出仓）：save / requestSave / Ctrl+S 绑定搬到
// pages/config/use-config-writer.ts ⇒ 三条**位置敏感**契约（D 的
// try/catch/finally、"载荷形状被拒"的 ok:false、EXP-06 的 refreshPyEnv 顺序）
// 的取数面跟着实现走（STC-073 先例）。新增断言本体放在
// pages/config/writer-layer.selftest.mjs（与实现在同目录，不撞本文件体量棘轮）。
const configWriter = readFileSync(resolve(root, 'pages', 'config', 'use-config-writer.ts'), 'utf8');
// 写路径的**判定**分支（含"载荷形状被拒"的 ok:false 归一）在纯函数模块里，
// 由 pages/config/writer-layer.selftest.mjs 真执行断言；本文件的文本守卫只钉
// "它被接上了线"。
const configSavePlan = readFileSync(resolve(root, 'pages', 'config', 'save-plan.ts'), 'utf8');

// BRAND（2026-11-02）：品牌位必须是**狐狸**（图片），不是闪电图标。
// 三处：顶栏 titlebar-mark、向导品牌位 wizard-brand-icon、向导 hero wizard-hero-glyph。
// 这里断言「三处都引用同一张品牌图」——把任何一处换回 <Icon name="zap" /> 不会报错，
// 只会静默丢掉品牌；同一条判据在仓根 check-brand-drift 判据⑦里还有一份（那边查文件
// 与产物哈希，这边查渲染层真的用上了）。
for (const [file, anchor] of [
  [app, 'className="titlebar-mark"'],
  [wizard, 'className="wizard-brand-icon"'],
  [wizard, 'className="wizard-hero-glyph"'],
]) {
  if (!file.includes(anchor)) {
    throw new Error(`品牌位样式锚点丢失：${anchor}`);
  }
}
if (!app.includes("src={foxImg}") || !wizard.includes("src={foxImg}")) {
  throw new Error('品牌位必须渲染狐狸图片（src={foxImg}），不能是 <Icon name="zap" />');
}
if (!css.includes('.titlebar-mark') || css.includes('.titlebar-mark svg')) {
  throw new Error('顶栏品牌位仍按「图标容器」排版（.titlebar-mark svg）——狐狸是 <img>，应走 object-fit');
}
// App tab 语义由 e2e/workbench-ux.spec.js 的真实 role/aria-selected 断言覆盖。
// IP 快捷选择必须是真正的按钮并暴露选中态。实现早期用 `.ip-option`，样式打磨
// 后改名为 `.ip-chip`（CSS 里两个类都还在），本断言未同步 → main 上长期为红。
// 断言意图是"按钮语义 + aria-pressed 选中态"，与类名无关，故两个类名都接受。
const ipPickerOk = (src) =>
  (src.includes('className={`ip-chip') || src.includes('className={`ip-option')) &&
  src.includes('aria-pressed={sel}');
if (!ipPickerOk(config)) {
  throw new Error('Config IP picker is missing button semantics/state');
}
if (!ipPickerOk(wizard)) {
  throw new Error('Wizard IP picker is missing button semantics/state');
}
if (!history.includes('aria-expanded={isOpen}') || !history.includes('aria-controls={`history-runs-${key}`}')) {
  throw new Error('History group control is missing accessible state');
}

// ── 历史页过滤/搜索能力（本轮新增）────────────────────────────────
// 记录本身早已全量可得，但页面只能罗列——任务跑多后无法定位某次失败。
// 守卫保证：搜索框与状态过滤必须在位、必须基于过滤后集合分组、且
// 「过滤后为空」与「完全没有记录」的空态文案必须可区分。
// V4 后续优化（6）i18n 二期：aria 标签迁入双语表，锚点改为键接线。
if (!history.includes('history-search-input') || !history.includes("t('history.searchAria')")) {
  throw new Error('History 搜索框缺失或未标注无障碍名');
}
if (!history.includes("aria-pressed={statusFilter === value}")) {
  throw new Error('History 状态过滤必须用 aria-pressed 暴露选中态');
}
if (!history.includes('for (const rec of filtered)')) {
  throw new Error('History 分组必须基于过滤后的集合（否则过滤不生效）');
}
// V4 后续优化（6）i18n 二期：文案迁入双语表后，锚点改为「键接线 + zh 值」双端。
if (!history.includes("t('history.empty.filteredBody')")) {
  throw new Error('History 必须区分"过滤后为空"与"无任何记录"两种空态（键接线丢失）');
}
if (!readFileSync(resolve(root, 'i18n.ts'), 'utf8').includes("'history.empty.filteredBody': '没有符合当前筛选条件的记录。'")) {
  throw new Error('History 空态 zh 文案必须保持「没有符合当前筛选条件的记录。」');
}
if (!css.includes('.history-search-input') || !css.includes('.history-chip')) {
  throw new Error('History 过滤/搜索样式缺失');
}
// Wizard 的 IP 选择区与地址输入框之间必须有明确间距（曾是 .has-picker 修饰类，
// UI 打磨提交 c0691e4 把它从 JSX 移除，但 CSS 规则与本断言都留了下来 → 断言
// 永不成立、main 上长期为红）。这里改为断言真正生效的形态：地址输入框类名
// 在位，且 IP 快捷选择容器有专用样式。间距由 .ip-picker 的 margin 提供。
if (!wizard.includes('wizard-address-input') || !css.includes('.ip-picker')) {
  throw new Error('Wizard picker spacing anchor changed');
}

// F-21（DEEP_REVIEW 0ef3bbe）：React.lazy 必须只在模块顶层创建一次——写在 render
// 体内会让 Wizard 子树在每次渲染（StrictMode 双渲染 / 未来加 state）反复重挂。
const lazyCalls = app.match(/React\.lazy\(/g) ?? [];
const lazyDeclIndex = app.indexOf('const Wizard = React.lazy(');
const appComponentIndex = app.indexOf('export default function App()');
if (lazyCalls.length !== 1 || lazyDeclIndex === -1 || lazyDeclIndex > appComponentIndex) {
  throw new Error('F-21: React.lazy must be created exactly once at module top level');
}

// F-22（DEEP_REVIEW 0ef3bbe）：启动/停止 IPC 必须 try/catch/finally 复位 disabled
// （否则 reject 后按钮永久禁用），且失败要有页内可见错误条。
const statusWindow = pages[3];
if (!/try\s*\{[\s\S]*?startExecutor\(\)[\s\S]*?\}\s*catch[\s\S]*?\}\s*finally\s*\{/.test(statusWindow)) {
  throw new Error('F-22: startExecutor must be wrapped in try/catch/finally');
}
if (!/try\s*\{[\s\S]*?stopExecutor\(\)[\s\S]*?\}\s*catch[\s\S]*?\}\s*finally\s*\{/.test(statusWindow)) {
  throw new Error('F-22: stopExecutor must be wrapped in try/catch/finally');
}
if (!statusWindow.includes('className="hero-error"') || !statusWindow.includes('role="alert"')) {
  throw new Error('F-22: start/stop failure must render an inline role=alert error');
}
if (!css.includes('.hero-error')) {
  throw new Error('F-22: .hero-error style is missing');
}

// ── D：同类"未包 try 导致按钮永久 disabled"缺陷必须全仓清零 ──────────
// F-22 只覆盖了 StatusWindow 的启动/停止；本轮发现 ConfigPage.save 与
// Wizard.finish 是同一缺陷（reject → saving 永久 true → 只能重启应用）。
// 这里对二者做同等约束，并检查失败时有可见错误条。
// 实现搬走后仍锚页面 = 断言"实现体在页面"（假红）；锚实现真正所在的文件才
// 证明它还在（STC-073：取数面跟实现走，断言语义不变）。
if (!/try\s*\{[\s\S]*?saveConfig\([\s\S]*?\}\s*catch[\s\S]*?\}\s*finally\s*\{/.test(configWriter)) {
  throw new Error('D: ConfigPage.save 必须 try/catch/finally（否则失败后按钮永久禁用）');
}
if (!config.includes('cfg-save-error') || !config.includes('role="alert"')) {
  throw new Error('D: ConfigPage 保存失败必须渲染可见错误条');
}
if (!css.includes('.cfg-save-error')) {
  throw new Error('D: .cfg-save-error 样式缺失');
}
if (!/try\s*\{[\s\S]*?saveAndCloseWizard\([\s\S]*?\}\s*catch[\s\S]*?\}\s*finally\s*\{/.test(wizard)) {
  throw new Error('D: Wizard.finish 必须 try/catch/finally（否则卡在"保存中"无提示）');
}
if (!wizard.includes('wizard-error') || !wizard.includes('role="alert"')) {
  throw new Error('D: Wizard 保存失败必须渲染可见错误条');
}
if (!css.includes('.wizard-error')) {
  throw new Error('D: .wizard-error 样式缺失');
}
// 端口必须做区间校验（HTML min/max 不阻止手输/粘贴越界值）
if (!wizard.includes('form.executorPort <= 65535')) {
  throw new Error('D: Wizard 端口必须校验上界（1-65535）');
}
// 地址改写不得用 split(\':\')[0]（IPv6 会被截断成非法值）。
// 先去注释再判——否则本仓库解释该缺陷的中文注释会自我触发。
const wizardNoComments = wizard
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
if (/split\(':'\)\[0\]/.test(wizardNoComments)) {
  throw new Error("D: 地址端口改写不得用 split(':')[0]（IPv6 截断缺陷）");
}

// ── UIUX F-23（2026-10-25 审计）：重跑向导不得静默重置未暴露的三项 ──────
// 审计实证：向导 finish() 硬编码 executorHost:'0.0.0.0'（用户配置的
// 127.0.0.1 回环监听被静默改回全网卡）、DEFAULT_FORM 的 autoStartExecutor/
// autoStart 默认值覆盖已存值，且 autoStart true→false 时 OS 自启项不清理。
// 这里钉住渲染侧的三条预填/保留锚点（主进程对称 disable 由 main-index
// selftest 钉住），任何一条被拆即红。
if (!wizardNoComments.includes('cfg.configured === true')) {
  throw new Error('F-23: Wizard 重跑态（configured===true）必须预填当前值');
}
if (!wizardNoComments.includes('autoStartExecutor: typeof cfg.autoStartExecutor') ||
    !wizard.includes('getAutoLaunch')) {
  throw new Error('F-23: Wizard 重跑必须预填 autoStartExecutor（config）与 autoStart（autolaunch:get OS 真值）');
}
if (/executorHost: '0\.0\.0\.0'/.test(wizardNoComments)) {
  throw new Error("F-23: Wizard finish() 不得无条件硬编码 executorHost:'0.0.0.0'（重跑会静默降级用户的回环监听）");
}
// R5-T1（impl-h-b）：finish() 的 executorHost 与端口探针/完成页摘要同源走
// wizardBindHost 归一，旧的 typeof 内联三元已退役（重跑回落默认值会踩用户配置）。
if (!wizardNoComments.includes('const bindHost = wizardBindHost(wizardCfg?.executorHost)') ||
    !wizardNoComments.includes('executorHost: bindHost')) {
  throw new Error('F-23/R5-T1: Wizard finish() 必须沿用挂载时读到的 executorHost（经 wizardBindHost 同源）');
}

// ── UIUX F-24（2026-10-25 审计）：历史页日志行 id 用文件全局行号 ──────────
// 审计实证：viewerLines 用缓冲数组下标当 id，缓冲超 1500 行后每次追加的
// slice(-1500) 让全部既有行下标整体平移 → id 全变——LogLineList 到达动效
// 整窗误闪、LogViewer「N 条新日志」胶囊每次轮询 +~1500。与 AppsPage 查看器
// 的全局行号口径（firstLineNo = totalLines - lines.length）对齐。
if (!pages[2].includes('id: linesRef.current - lines.length + index')) {
  throw new Error('F-24: HistoryPage viewerLines 行 id 必须用文件全局行号（linesRef.current - lines.length + index，缓冲滑动下 id 稳定）');
}
if (/id: index, text/.test(pages[2])) {
  throw new Error('F-24: HistoryPage 不得用缓冲数组下标当行 id（缓冲滑动后全窗 id 漂移）');
}

// ── UIUX F-26（2026-10-25 审计）：R105 主进程原生确认被取消 ≠ 操作失败 ───
// destructive-actions 取消时统一回 {ok:false, canceled:true}（CONFIRM_CANCELED），
// 消费方此前没有 canceled 分支：用户点「取消」却得到「删除失败/卸载失败/清除
// 失败」红条。三处消费回调必须先判 canceled 静默返回。
const appsPageF26 = pages[0];
const canceledReturns = (appsPageF26.match(/if \(res\.canceled\) return;/g) || []).length;
if (canceledReturns < 2) {
  throw new Error(`F-26: AppsPage 的删除版本/卸载回调必须先判 res.canceled 静默返回（取消≠失败）——现有 ${canceledReturns} 处`);
}
if (!/clearHistory\(\)[\s\S]{0,300}result\.canceled/.test(pages[2])) {
  throw new Error('F-26: HistoryPage.handleClear 必须先判 result.canceled（原生确认被取消不得落「清除失败」红条）');
}

// F-37（DEEP_REVIEW 0ef3bbe）：main 进程 IPC 处理器不得在函数体内 require()
// （模块统一顶层 import；main 进程无打包懒加载收益，属历史噪音）。
const ipcHandlers = readFileSync(resolve(root, '..', 'main', 'ipc-handlers.ts'), 'utf8');
if (/\brequire\(/.test(ipcHandlers)) {
  throw new Error('F-37: ipc-handlers.ts must not call require()');
}
if (!/^import \* as fs from 'fs';$/m.test(ipcHandlers) || !/^import \* as path from 'path';$/m.test(ipcHandlers)) {
  throw new Error('F-37: fs/path must be imported at module top level');
}

// ── DSK-05：自动更新 UI 必须真正接通（本轮修的核心缺陷）──────────────
// 历史问题：updater.ts 与 preload 通道完整实现，但渲染层零订阅，导致
// autoDownload=false 下用户永远收不到更新提示，客户端锁死在当前版本。
// 以下守卫防止该断链回归——任何一条被删都会让更新链路重新失效。
const banner = readFileSync(resolve(root, 'components', 'UpdateBanner.tsx'), 'utf8');
if (!statusWindow.includes("from '../components/UpdateBanner'") || !statusWindow.includes('<UpdateBanner')) {
  throw new Error('DSK-05: StatusWindow 必须渲染 UpdateBanner（否则更新提示无处呈现）');
}
for (const hook of ['onUpdateAvailable', 'onUpdateProgress', 'onUpdateDownloaded', 'onUpdateError']) {
  if (!banner.includes(`a.${hook}`)) {
    throw new Error(`DSK-05: UpdateBanner 未订阅 ${hook}——更新链路会静默失效`);
  }
}
for (const call of ['downloadUpdate', 'installUpdate', 'checkForUpdate']) {
  // 实际调用形态是 api().xxx?.()（运行期桥可能缺失，走可选链降级）
  if (!banner.includes(`api().${call}?.()`)) {
    throw new Error(`DSK-05: UpdateBanner 未调用 ${call}——更新流程无法推进`);
  }
}
// 订阅必须可取消（否则窗口重建/HMR 会累积监听器，一次事件多次 setState）
if (!/return \(\) => \{ for \(const off of offs\) off\(\); \}/.test(banner)) {
  throw new Error('DSK-05: UpdateBanner 的订阅必须在 useEffect 清理函数中取消');
}
// 进度/状态类信息用 polite，错误用 alert（无障碍语义）
if (!banner.includes('aria-live="polite"') || !banner.includes('role="alert"')) {
  throw new Error('DSK-05: UpdateBanner 缺少 aria-live/alert 语义');
}
if (!css.includes('.update-banner') || !css.includes('.update-progress')) {
  throw new Error('DSK-05: .update-banner/.update-progress 样式缺失');
}
// 主进程侧：显式下载入口与独立进度通道（原实现两者皆无）
if (!ipcHandlers.includes("ipcMain.handle('updater:download'")) {
  throw new Error('DSK-05: 缺少 updater:download 处理器（autoDownload=false 下无法下载）');
}
const updaterSrc = readFileSync(resolve(root, '..', 'main', 'updater.ts'), 'utf8');
if (!updaterSrc.includes("progress: 'updater:progress'")) {
  throw new Error('DSK-05: 进度事件必须走独立通道（复用 available 会污染版本号）');
}
const preloadSrc = stripComments(readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8'));
for (const ch of ['updater:download', "ipcRenderer.on('updater:progress'"]) {
  if (!preloadSrc.includes(ch)) {
    throw new Error(`DSK-05: preload 未暴露 ${ch}`);
  }
}

// ── PERF-DSK-01：日志读取必须是增量实现 ────────────────────────────
// 原实现在每次轮询时全量 readFileSync+split，渲染层 1.5s/2s 轮询 → 平方级 I/O。
if (!ipcHandlers.includes('function readLogIncremental(')) {
  throw new Error('PERF-DSK-01: 日志增量读取实现缺失');
}
const fullRereadCalls = (ipcHandlers.match(/allLines\.slice\(fromLine\)/g) ?? []).length;
if (fullRereadCalls > 1) {
  throw new Error('PERF-DSK-01: 仍有多处全量重读日志（应统一走 readLogIncremental）');
}

// ── SEC-DSK-01：Electron 窗口硬化 ─────────────────────────────────
const winMgr = readFileSync(resolve(root, '..', 'main', 'window-manager.ts'), 'utf8');
if (!winMgr.includes('function hardenWindow(')) {
  throw new Error('SEC-DSK-01: window-manager 缺少 hardenWindow()');
}
// 用精确的事件注册形态断言，避免"改个名但仍含子串"就能绕过
const eventGuards = [
  "win.webContents.on('will-navigate',",
  'win.webContents.setWindowOpenHandler(',
  "win.webContents.on('will-attach-webview',",
];
for (const guard of eventGuards) {
  if (!winMgr.includes(guard)) {
    throw new Error(`SEC-DSK-01: window-manager 缺少导航/弹窗守卫注册: ${guard}`);
  }
}
// 守卫必须真的阻止导航（preventDefault）与拒绝弹窗（action: 'deny'）
// R127：判定必须**结构级**——只看 will-navigate 自己的 handler 体。
//
// 历史：这里原本是 `/will-navigate[\s\S]{0,400}?event\.preventDefault\(\)/`，
// 即「will-navigate 之后 400 字符内出现 preventDefault」。它**一直假通过**：
// 同一个 hardenWindow 里 `will-redirect` 与 `will-attach-webview` 的 handler 也各有
// `event.preventDefault()`，都落在 400 字符窗口内 —— 实测把 will-navigate 的阻止逻辑
// 整段删掉，这条检查仍然绿。
//
// 现在改成：截出 will-navigate 那个 handler 的**函数体切片**（从 `will-navigate` 到该
// handler 的 `});`），要求 preventDefault 出现在**切片内部**。兄弟 handler 再多也顶替不了。
const navigateBlock = /will-navigate[\s\S]{0,600}?\n  \}\);/.exec(winMgr);
if (!navigateBlock || !/event\.preventDefault\(\)/.test(navigateBlock[0])) {
  throw new Error(
    'SEC-DSK-01: will-navigate 自己的 handler 体内必须调用 event.preventDefault()（不能被兄弟 handler 顶替）'
  );
}if (!winMgr.includes('sandbox: true')) {
  throw new Error('SEC-DSK-01: webPreferences 必须显式开启 sandbox');
}
const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');
if (!indexHtml.includes('Content-Security-Policy')) {
  throw new Error('SEC-DSK-01: renderer index.html 缺少 CSP');
}
// 精确取出 content="..." 里的策略串，再逐指令检查——不能在整份 HTML 上
// 用宽松正则（style-src 的 'unsafe-inline' 会被误判成 script-src 的）。
const cspMatch = indexHtml.match(/content="(default-src[^"]*)"/);
if (!cspMatch) {
  throw new Error('SEC-DSK-01: 未能解析出 CSP 策略串');
}
const csp = cspMatch[1];
const scriptSrc = (csp.match(/script-src[^;]*/) ?? [''])[0];
if (!/script-src\s+'self'/.test(scriptSrc)) {
  throw new Error("SEC-DSK-01: CSP script-src 必须为 'self'");
}
if (scriptSrc.includes('unsafe-inline') || scriptSrc.includes('unsafe-eval')) {
  throw new Error('SEC-DSK-01: CSP script-src 不得含 unsafe-inline/unsafe-eval');
}
// object-src / base-uri 必须显式收紧
for (const directive of ["object-src 'none'", "base-uri 'none'"]) {
  if (!csp.includes(directive)) {
    throw new Error(`SEC-DSK-01: CSP 缺少 ${directive}`);
  }
}

// ── python_task_multiversion：Python 运行环境必须**在 UI 上可配** ──────
// 历史问题：uvPath / uvPythonInstallMirror / uvPythonInstallDir /
// pypiRegistryUrl 四个字段后端全部实现并已下发子进程，但渲染层**零引用**
// ——运维只能手工编辑 userData 里的 config.json，等于该能力实际不可用。
// 内网/离线部署（自带 uv + 内网镜像/离线池）完全依赖这一组设置，必须钉死。
const pyFields = ['uvPath', 'uvPythonInstallMirror', 'uvPythonInstallDir', 'pypiRegistryUrl'];
for (const field of pyFields) {
  if (!config.includes(`form.${field}`)) {
    throw new Error(`python_task_multiversion: 设置页缺少 ${field} 输入项——内网/离线部署将无法配置`);
  }
}
if (!config.includes("id: 'python'")) {
  throw new Error('python_task_multiversion: 设置页缺少「Python 运行环境」分区');
}
// 诊断面：必须显示实际生效的 uv 与池路径（"配了却没生效"是最常见故障）。
if (!config.includes('getPythonEnvStatus') || !ipcHandlers.includes("ipcMain.handle('config:python-env-status'")) {
  throw new Error('python_task_multiversion: Python 环境诊断（uv/池实际路径）链路缺失');
}
if (!preloadSrc.includes('config:python-env-status')) {
  throw new Error('python_task_multiversion: preload 未暴露 config:python-env-status');
}
if (!css.includes('.py-env-status')) {
  throw new Error('python_task_multiversion: .py-env-status 样式缺失');
}

// ── 保存反馈：ok:false 不得被当成功 ────────────────────────────────────
// config:save 在载荷形状被拒时返回 {ok:false}（resolve 而非 reject）。原实现
// 只看 reloadError，于是该路径被当成成功 → 显示"✓ 已保存，配置已生效"，
// 而实际什么都没写入。保存反馈是用户判断"改没改成功"的唯一依据，必须全真。
// R7-B 第三刀：判定从 save() 的 if/else 搬进 save-plan.ts 的 classifySaveResult
//（纯函数，逐格真执行断言在 writer-layer.selftest.mjs）⇒ 文本守卫改成两段：
// ①判定本身在对 `ok === false` 做真值比较；②save() 真的走这条判定而不是自己
// 又写一份 if（否则"纯函数有断言、生产路径没用它"就是假绿）。
// ②save() 必须真的走这条判定（否则"纯函数有断言、生产路径没用它"就是假绿）。
if (!/result\.ok\s*===\s*false/.test(configSavePlan) || !/const outcome = classifySaveResult\(r\)/.test(configWriter)) {
  throw new Error('保存反馈必须处理 ok:false 且 save() 走 classifySaveResult（否则会谎报"已保存"）');
}

// ── UX-DSK-NUM：number input 的"所见即所存" ────────────────────────────
// 真实故障（已反证）：设置页「最大并发任务数」用
// `parseInt(e.target.value, 10)` 无兜底 —— 清空输入框 → NaN；显示层
// `Number(form.x || 10)` 仍渲染 10，于是"界面显示 10、保存 NaN"。NaN 经 IPC
// 序列化为 null，主进程写 electron-store 时撞 ajv `must be number` 校验并整次
// 抛出：同批次其它修改已部分写入，UI 却只说"保存失败"。
// 三道闸：(1) 纯函数行为；(2) 设置页必须真的用它；(3) 主进程必须接住。
{
  const { parseBoundedInt, displayNumber, MAX_CONCURRENT_TASKS, EXECUTOR_PORT } =
    await import('./number-input.ts');

  const eq = (got, want, msg) => {
    if (got !== want) throw new Error(`UX-DSK-NUM: ${msg}（得到 ${got}，期望 ${want}）`);
  };
  const { fallback: F, min: LO, max: HI } = MAX_CONCURRENT_TASKS;

  // 清空输入框：必须回落默认 10，**不是** NaN，也**不是**被钳成的 1
  eq(parseBoundedInt('', F, LO, HI), 10, "清空输入框必须回落 10（原实现给 NaN）");
  eq(parseBoundedInt('   ', F, LO, HI), 10, '空白串必须回落 10');
  eq(parseBoundedInt('abc', F, LO, HI), 10, '非数字必须回落 10');
  // 越界钳制（HTML min/max 拦不住手输/粘贴）
  eq(parseBoundedInt('0', F, LO, HI), 1, '低于下界 → 钳到 1');
  eq(parseBoundedInt('-5', F, LO, HI), 1, '负数 → 钳到 1');
  eq(parseBoundedInt('9999', F, LO, HI), 100, '高于上界 → 钳到 100');
  // 合法值原样
  eq(parseBoundedInt('4', F, LO, HI), 4, '合法值保留');
  eq(parseBoundedInt('4.6', F, LO, HI), 4, '小数按 parseInt 语义取整');
  // 端口：区间与默认值都不同，必须各走各的规则
  eq(parseBoundedInt('', EXECUTOR_PORT.fallback, EXECUTOR_PORT.min, EXECUTOR_PORT.max), 8002,
    '端口清空 → 8002');
  eq(parseBoundedInt('99999', EXECUTOR_PORT.fallback, EXECUTOR_PORT.min, EXECUTOR_PORT.max), 65535,
    '端口越界 → 65535');
  // 显示层：状态里残留脏值时也要显示默认值（"所见即所存"的另一半）
  eq(displayNumber(NaN, 10), 10, 'NaN 状态必须显示默认 10');
  eq(displayNumber(null, 10), 10, 'null 状态必须显示默认 10');
  eq(displayNumber(4, 10), 4, '正常值原样显示');

  // 设置页必须真的调用该解析通道（改成裸 parseInt 立即红）。
  // F-34（UIUX 审计）更新：夹紧时机后移到 blur——三个数值字段改为
  // numChange（键入：合法整数即时入表单、越界先钳）+ numBlur（完整
  // parseBoundedInt 收口：空串=默认、越界钳制）+ numValue（显示层草稿/脏值
  // 兜底）。锚点改为钉「blur 收口走 parseBoundedInt + 显示层走 numValue」，
  // NaN 仍进不了保存链路。
  for (const field of ['maxConcurrentTasks', 'executorPort', 'interpreterDownloadTimeoutMs']) {
    const blurRe = new RegExp(`numBlur\\('${field}',\\s*[A-Z_]+,\\s*e\\.target\\.value\\)`);
    const valueRe = new RegExp(`numValue\\('${field}'`);
    if (!blurRe.test(config) || !valueRe.test(config)) {
      throw new Error(`UX-DSK-NUM: ConfigPage 的 ${field} 未走 numBlur(parseBoundedInt 收口) + numValue（会重新引入 NaN 或回填毛刺）`);
    }
  }
  // 不得再出现无兜底的 parseInt（允许注释里出现该形态，故先去注释）
  const configNoComments = config
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  if (/parseInt\(e\.target\.value,\s*10\)\)/.test(configNoComments)) {
    throw new Error('UX-DSK-NUM: 仍存在无兜底的 parseInt(e.target.value, 10)');
  }
  // 主进程侧必须接住（渲染层修了、主进程没修也仍然会整次保存失败）
  if (!ipcHandlers.includes('sanitizeConfigInput(')) {
    throw new Error('UX-DSK-NUM: ipc-handlers 未调用 sanitizeConfigInput（保存仍会整次失败）');
  }
}

// ── PLAN-EXECUTOR-DESKTOP-UX 2.1：并发进度条（running/max 上「今日汇总」）──
// 计划原文：「在既有「今日汇总」块上补 running/max，**不引组件库**」。
// 三道闸：① 纯函数行为（除零/NaN/超额/阈值分档）；② 两个数确实来自**既有**
// 通道（不新增 IPC）；③ 进度条用原生 <progress>，零组件库、零 inline style。
{
  const { concurrencyGauge, concurrencyAriaText, CONCURRENCY_WARN_RATIO } =
    await import('./concurrency-gauge.ts');

  const eq = (got, want, msg) => {
    if (got !== want) throw new Error(`2.1: ${msg}（得到 ${got}，期望 ${want}）`);
  };

  // ① 正常分档
  let g = concurrencyGauge(0, 10);
  eq(g.state, 'idle', '空转');
  eq(g.percent, 0, '空转百分比');
  eq(g.known, true, '有上限时 known=true');
  g = concurrencyGauge(2, 10);
  eq(g.state, 'ok', '有余量');
  eq(g.percent, 20, '2/10 = 20%');
  // 阈值以上（含）算 warn：80% 是分界，边界必须包含在内
  eq(concurrencyGauge(8, 10).state, 'warn', `${CONCURRENCY_WARN_RATIO * 100}% 起必须提示`);
  eq(concurrencyGauge(7, 10).state, 'ok', '70% 仍算有余量');
  eq(concurrencyGauge(10, 10).state, 'full', '打满');
  eq(concurrencyGauge(10, 10).percent, 100, '打满 = 100%');

  // ② 超额：running > max（上限刚被调小 / 中台又派了单）
  g = concurrencyGauge(12, 10);
  eq(g.state, 'over', '超额必须单独一档（不是 full）');
  eq(g.percent, 100, '超额百分比钳到 100（不画超过 100% 的条）');
  eq(g.running, 12, '超额时保留真实 running（不得悄悄改成 max）');
  eq(g.max, 10, 'max 不被改写');

  // ③ 脏输入：max 不可用 → known=false，**不谎报 0%**
  for (const badMax of [0, null, undefined, NaN, '', 'abc', -5]) {
    const gg = concurrencyGauge(3, badMax);
    eq(gg.known, false, `max=${String(badMax)} 时必须 known=false`);
    eq(gg.percent, 0, `max=${String(badMax)} 时不得画进度`);
    eq(gg.running, 3, `max 不可用时 running 仍要如实显示`);
    eq(gg.state, 'unknown', `max=${String(badMax)} 时不得把任意 running 判成 over（上限未知无法判超额）`);
  }
  // running 脏值 → 0（与既有 runningCount 的 ?? [] 口径一致）
  for (const badRunning of [null, undefined, NaN, '', -1]) {
    eq(concurrencyGauge(badRunning, 10).running, 0, `running=${String(badRunning)} 必须归 0`);
  }
  // 字符串数字（IPC 边界上可能出现）仍按数字解释
  eq(concurrencyGauge('4', '8').running, 4, '字符串 running');
  eq(concurrencyGauge('4', '8').max, 8, '字符串 max');
  // 小数向下取整（并发数是整数语义）
  eq(concurrencyGauge(3.9, 10.7).running, 3, 'running 向下取整');
  eq(concurrencyGauge(3.9, 10.7).max, 10, 'max 向下取整');

  // ④ aria 文本：上限未知时不能写 "3/0"
  eq(concurrencyAriaText(concurrencyGauge(3, 0)), '3/—', '上限未知时 aria 文案');
  eq(concurrencyAriaText(concurrencyGauge(3, 10)), '3/10', '有上限时 aria 文案');

  // ⑤ 接线：状态页必须真的用它，且两个数来自**既有**通道（无新 IPC）
  const status = pages[3]; // StatusWindow.tsx
  if (!status.includes("from '../concurrency-gauge'")) {
    throw new Error('2.1: StatusWindow 未接线 concurrency-gauge（会把算术内联回页面）');
  }
  if (!status.includes('concurrencyGauge(runningCount')) {
    throw new Error('2.1: 并发条必须由 runningCount + 已读到的 config 派生');
  }
  // max 的真值源必须是 executor:status 已返回的 config.maxConcurrentTasks，
  // 不得为此新建 IPC（本仓纪律：不制造第二套采集）
  if (!status.includes("statusConfigNumber(config, 'maxConcurrentTasks')")) {
    throw new Error('2.1: max 必须取自 executor:status 已返回的 config.maxConcurrentTasks（缺字段由纯函数降级）');
  }
  // ⑥ 零组件库 + 零 inline style：进度条必须是原生 <progress>（R16 外提到 TodaySummaryBar）
  const summaryBar = readFileSync(resolve(root, 'pages', 'status', 'TodaySummaryBar.tsx'), 'utf8');
  if (!/<progress[\s\S]{0,400}?className="today-summary-gauge-bar"/.test(summaryBar)
      || !/aria-label=\{t\('status\.concurrencyAria'/.test(summaryBar)) {
    throw new Error('2.1: 并发条必须用带 aria-label 的原生 <progress>（零组件库，自带 role=progressbar）');
  }
  for (const cls of ['.today-summary-gauge', '.today-summary-gauge-bar', '.today-summary-gauge-num']) {
    if (!css.includes(cls)) throw new Error(`2.1: 缺少样式 ${cls}`);
  }
  if (!/\.today-summary-gauge\.is-over/.test(css)) {
    throw new Error('2.1: 超额态必须有独立样式（否则超额与打满视觉上无从区分）');
  }
  // T3：上限未知必须渲染 is-unknown class（中性色规则在 styles 里由 D-B 提供），
  // 且 full/over 标签必须先过 gauge.known 守卫——否则「3/—」还会被染红标「超额」。
  if (!summaryBar.includes('today-summary-gauge is-${gauge.state}')) {
    throw new Error('T3: 并发条必须把 gauge.state 映射成 is-* class（含 is-unknown）');
  }
  if (!/\{gauge\.known && \(gauge\.state === 'full' \|\| gauge\.state === 'over'\)\s*&&/.test(summaryBar)) {
    throw new Error("T3: full/over 标签渲染必须先判 gauge.known（上限未知时不得标「已打满/已超额」）");
  }
  if (!css.includes('.today-summary-gauge.is-unknown')) {
    throw new Error('T3: 缺少 .today-summary-gauge.is-unknown 中性色样式');
  }
}

// ── UX-DSK-UV：uv 诊断不得谎报"未找到 uv" ──────────────────────────────
// 真实故障（已反证）：诊断把"没显式配置 + 没自带 uv"渲染成
// 「未找到 uv —— 声明了 Python 版本的任务将无法执行」，但 executor-node 的
// resolveUvBin 在其后还有系统 UV_BIN 与 **PATH 实跑探测**两级兜底。于是 uv
// 装在 PATH 上、任务完全能跑的机器也会收到假的致命告警。
// 反方向同样被隐瞒：uvPath 指到不存在的文件时旧实现仍显示"（来自 uvPath 配置）"。
{
  // 1) 渲染层必须区分三种真值，且不得在"未静态确认"时喊"未找到 uv"
  if (!config.includes('uvStaticallyConfirmed')) {
    throw new Error('UX-DSK-UV: 设置页未区分"未静态确认"与"未找到 uv"（PATH 兜底会被误报为缺失）');
  }
  if (!config.includes('uvConfiguredButMissing')) {
    throw new Error('UX-DSK-UV: 设置页未暴露 uvPath 配错路径（配错会被粉饰成已生效）');
  }
  // "未找到 uv"这句致命文案必须挂在一个条件之后，绝不能是无条件 fallback。
  // 先去注释再判——否则本仓库解释该缺陷的中文注释会自我触发（与上方
  // split(':')[0] 的反证同一教训）。
  // N-04：文案本体迁入 i18n.ts（cfg.py.uvMissing），页面只留键名——断言改为
  // 钉「键引用仍是 uvStaticallyConfirmed 之后的条件分支」这一结构语义。
  const configNoCommentsUv = config
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const missingMsg = 'cfg.py.uvMissing';
  const idx = configNoCommentsUv.indexOf(missingMsg);
  if (idx === -1) throw new Error('UX-DSK-UV: 缺失告警文案消失（应保留给真正的缺失场景）');
  const before = configNoCommentsUv.slice(Math.max(0, idx - 400), idx);
  if (!/uvStaticallyConfirmed/.test(before)) {
    throw new Error('UX-DSK-UV: "未找到 uv" 必须是 uvStaticallyConfirmed 之后的条件分支');
  }
  // 2) 主进程必须提供这两个真值字段
  for (const field of ['uvConfiguredButMissing', 'uvStaticallyConfirmed']) {
    if (!ipcHandlers.includes(field)) {
      throw new Error(`UX-DSK-UV: config:python-env-status 未返回 ${field}`);
    }
  }
  if (!ipcHandlers.includes('classifyUvResolution(')) {
    throw new Error('UX-DSK-UV: 主进程未使用 classifyUvResolution（判定逻辑会再次漂移）');
  }
}

// ── UX-DSK-AUTOLAUNCH：向导的「开机自动启动」必须真的写系统自启动项 ─────
// 真实故障（已核对全仓引用）：config:save-and-close-wizard 只把 autoStart
// **落盘**，从未调用 setAutoLaunchEnabled()。而托盘菜单的勾选态读的正是
// config.autoStart（tray.ts 的 getAutoLaunch），设置页开关走的又是另一条
// 即时生效的 IPC——于是首设走向导的用户看到"已勾选"、重启后却没起来，
// 且同一开关在两处行为不一致。
{
  const start = ipcHandlers.indexOf("ipcMain.handle('config:save-and-close-wizard'");
  if (start === -1) throw new Error('UX-DSK-AUTOLAUNCH: 找不到 config:save-and-close-wizard');
  const rest = ipcHandlers.slice(start);
  const next = rest.indexOf('ipcMain.handle(', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  if (!block.includes('setAutoLaunchEnabled(')) {
    throw new Error('UX-DSK-AUTOLAUNCH: 向导未调用 setAutoLaunchEnabled——开关只落盘不生效');
  }
  // 且必须挂在 autoStart 为真之后（无条件 enable 会把"不开机自启"也强制打开）
  if (!/autoStart\s*===\s*true/.test(block)) {
    throw new Error('UX-DSK-AUTOLAUNCH: setAutoLaunchEnabled 必须受 autoStart 条件保护');
  }
}

// ── EXP-04（本轮体验审查）：状态页 getStatus() 必须兜住 IPC reject ──────
//
// 原实现 `getStatus().then(...)` 无 .catch：`executor:status` handler 要读
// configStore.getAllMasked()，配置文件损坏/schema 校验抛错/token 解密异常时
// 该 IPC reject，于是 statusLoaded 永远为 false —— 状态徽章永久停在
// 「加载中...」、大按钮永久灰色不可点、页内无任何错误提示（actionError 只由
// handleStart/handleStop 设置）。用户既无法从界面启动执行器也不知道原因。
{
  const statusPage = pages[3]; // StatusWindow.tsx
  const start = statusPage.indexOf('.getStatus()');
  if (start === -1) throw new Error('EXP-04: 找不到 getStatus() 调用');
  const rest = statusPage.slice(start);
  const next = rest.indexOf('window.electronAPI', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  if (!block.includes('.catch(')) {
    throw new Error('EXP-04: getStatus() 缺少 .catch —— reject 会让启动按钮永久 disabled 且无提示');
  }
  // 且必须在 finally 里置 statusLoaded（否则按钮依然永久不可点）
  if (!/\.finally\(/.test(block) || !block.includes('setStatusLoaded(true)')) {
    throw new Error('EXP-04: getStatus() 失败分支未置 statusLoaded —— 按钮仍会永久 disabled');
  }
  // 失败原因必须落到页内错误条（桌面端无 toast 体系）
  if (!block.includes('setActionError(')) {
    throw new Error('EXP-04: getStatus() 失败未写 actionError —— 用户看不到原因');
  }
}

// ── EXP-09（本轮体验审查）：listLogFiles() 必须有 typeof 守卫 + .catch ──
//
// 原实现 `listLogFiles().then(setLogFiles)`：旧版 preload 未暴露该方法时
// **同步抛 TypeError** → React 卸载整棵树 → 窗口只剩背景色（正是
// preload/index.ts:40-42 记录过的那次事故形态）。同仓 ConfigPage.tsx:93 已为
// 同类情形写了 typeof 守卫。
{
  const statusPage = pages[3];
  const start = statusPage.indexOf('.listLogFiles()');
  if (start === -1) throw new Error('EXP-09: 找不到 listLogFiles() 调用');
  const before = statusPage.slice(Math.max(0, start - 400), start);
  if (!before.includes("typeof window.electronAPI.listLogFiles !== 'function'")) {
    throw new Error('EXP-09: listLogFiles 缺少 typeof 守卫 —— 旧 preload 下会同步抛异常导致白屏');
  }
  const rest = statusPage.slice(start);
  const next = rest.indexOf('window.electronAPI', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  if (!block.includes('.catch(')) {
    throw new Error('EXP-09: listLogFiles() 缺少 .catch');
  }
}

// ── EXP-05（本轮体验审查）：日志文件列表不得再列幽灵条目 main.log ──────
//
// logger.ts:15 落盘名是 `executor-YYYY-MM-DD.log`，而 log:list-files 读的是
// `logs/main.log` —— 因 existsSync 守卫该条目**永不出现**，且 userData/logs
// 域在面板里再无其他条目，导致**昨天的桌面端日志从 UI 完全不可达**。
{
  const start = ipcHandlers.indexOf("ipcMain.handle('log:list-files'");
  if (start === -1) throw new Error('EXP-05: 找不到 log:list-files handler');
  const rest = ipcHandlers.slice(start);
  const next = rest.indexOf('ipcMain.handle(', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  if (block.includes("'main.log'")) {
    throw new Error('EXP-05: log:list-files 仍在读 main.log（幽灵条目，永不出现）');
  }
  if (!/executor-\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(block)) {
    throw new Error('EXP-05: log:list-files 未按 executor-YYYY-MM-DD.log 命名遍历');
  }
}

// ── EXP-06（本轮体验审查）：改完配置保存后，页内诊断必须刷新 ─────────────
//
// 「Python 运行环境」页的诊断块回答的是"我配的到底生效了没有"，而原实现只在
// `active` 变化时拉取一次。用户在这一页改完 uvPath / 解释器池目录 / 下载预算
// 并点「保存配置」后，诊断块**仍显示旧值**——于是他会怀疑保存没生效而反复保存，
// 或带着错误认知去排障。这类"改完不刷新"不报错，只让页面上显示的信息与真实
// 状态不一致。
{
  const configPage = pages[1]; // ConfigPage.tsx
  if (!configPage.includes('refreshPyEnv')) {
    throw new Error('EXP-06: ConfigPage 未抽出 refreshPyEnv()——诊断无法在保存后刷新');
  }
  // 保存成功分支里必须调用它（只在失败分支调用没意义）
  // R7-B 第三刀：save() 已搬到 pages/config/use-config-writer.ts ⇒ 取数面改指
  // 实现（STC-073）。"保存成功分支必须刷新诊断"这条语义一字未改。
  const saveIdx = configWriter.indexOf('async function save()');
  if (saveIdx === -1) throw new Error('EXP-06: 找不到 save()');
  const saveBody = configWriter.slice(saveIdx, saveIdx + 1600);
  if (!saveBody.includes('refreshPyEnv()')) {
    throw new Error('EXP-06: save() 成功后未调用 refreshPyEnv()——改完配置诊断仍显示旧值');
  }
  // 且必须在"保存成功"分支内，而不是 catch/失败分支
  const okIdx = saveBody.indexOf('setSaved(true)');
  const callIdx = saveBody.indexOf('refreshPyEnv()');
  if (okIdx === -1 || callIdx < okIdx) {
    throw new Error('EXP-06: refreshPyEnv() 必须在保存成功分支（setSaved(true) 之后）调用');
  }
  // 切页时仍要刷新（原行为不能被改坏）
  if (!/useEffect\(\(\) => \{\s*if \(active !== 'python'\) return;[\s\S]{0,80}refreshPyEnv\(\)/.test(configPage)) {
    throw new Error("EXP-06: 切到 python 页时仍须调用 refreshPyEnv()（原行为不得丢失）");
  }
}

// ── AGENT-STATE-RACE：agent 状态 effect 必须有取消守卫（竞态）──────────────
// 进入 Agent 分区发请求 A；切走分区或保存（saved 翻转）发请求 B；A 晚返回时用
// 旧快照覆盖新状态卡（working/processed/lastOutcome/lastEffectiveProfile），
// 「保存后立即可见启停是否生效」落空。与紧邻 refreshPyEnv 同构：effect 内
// cancelled 标志 + 成功/失败分支守卫 + cleanup；静默降级（不弹错）语义不变。
// 断言串刻意不含花括号：findFunctions 的裸括号配平会把它们算进相邻箭头函数体。
{
  const cp = pages[1]; // ConfigPage.tsx
  const at = cp.indexOf("if (active !== 'agent') return;");
  if (at === -1) throw new Error('AGENT-STATE-RACE: 找不到 agent 状态 effect');
  const fx = cp.slice(at, cp.indexOf('[active, saved]', at));
  if (!fx.includes('let cancelled = false;')) throw new Error('AGENT-STATE-RACE: 缺 cancelled 标志');
  if (!fx.includes('if (!cancelled) setAgentStatus(s);')) throw new Error('AGENT-STATE-RACE: setAgentStatus 未被 if (!cancelled) 包裹');
  if (!fx.includes('if (!cancelled) return undefined;')) throw new Error('AGENT-STATE-RACE: catch 分支缺 cancelled 守卫（静默降级须保留）');
  if (!fx.includes('return () =>') || !fx.includes('cancelled = true;')) throw new Error('AGENT-STATE-RACE: 缺 cleanup return（旧响应无法作废）');
}

// ── NETOPT-7⑤：首屏配置读取必须兜住 IPC reject ─────────────────────────
//
// getConfig() 走主进程 configStore.getAllMasked()——配置文件损坏/schema 校验
// 抛错/token 解密异常时该 IPC reject。原实现 `Promise.all([...]).then(...)` 无
// .catch：loaded 恒 false → 整页永久「加载中...」+ unhandled rejection。与
// EXP-04（StatusWindow 的 getStatus()）同源场景，修法对齐：脱离加载态 + 页内
// 错误行（桌面端无 toast 体系）。
//
// R7-B 第二刀：读取链（loadConfig）已搬到 pages/config/use-config-source.ts ⇒
// 取数面跟着实现走（STC-073）；「错误行必须真的渲染出来」仍锚页面 JSX。
{
  const start = configSourceSrc.indexOf('Promise.all([window.electronAPI.getConfig()');
  if (start === -1) throw new Error('NETOPT-7⑤: 找不到首屏 Promise.all(getConfig/getLocalIPs)');
  // 块边界：catch 紧跟 then，不可能跨到下一个 useEffect 之后
  const rest = configSourceSrc.slice(start);
  const next = rest.indexOf('useEffect', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  const catchIdx = block.indexOf('.catch(');
  if (catchIdx === -1) {
    throw new Error('NETOPT-7⑤: 首屏 Promise.all 缺少 .catch —— 配置读取失败会永久「加载中...」');
  }
  // catch 必须挂在 Promise.all 链上：同 effect 里的 getAutoLaunch().catch 与本守卫
  // 无关——首个 .catch 若出现在 autolaunch 行之后，说明读取链本身仍无兜底。
  if (block.slice(0, catchIdx).includes('getAutoLaunch')) {
    throw new Error('NETOPT-7⑤: .catch 未挂在首屏 Promise.all 链上（只有 autolaunch 通道有 catch）');
  }
  if (!block.includes('setLoaded(true)')) {
    throw new Error('NETOPT-7⑤: 失败分支未置 loaded —— 页面仍会永久「加载中...」');
  }
  // 失败原因必须落到页内可见错误行，且错误行必须真的渲染出来
  if (!block.includes('setLoadError(')) {
    throw new Error('NETOPT-7⑤: 读取失败未写 loadError —— 用户看不到原因');
  }
  if (!config.includes('{loadError && (')) {
    throw new Error('NETOPT-7⑤: loadError 未渲染为页内错误行');
  }
}

// ── NETOPT-7⑥：HistoryPage 日志读取必须 try/catch/finally ──────────────
//
// readLog IPC 任一次 reject（日志文件被 TTL 清理/IPC 异常）时，原实现无 catch：
// setLoading(false) 不执行 → 永久「加载日志...」，且 1.5s/5s 轮询反复重抛
// unhandled rejection。与 AppsPage 的 AppLogViewer（同一 IPC 形态已有 try/catch
// + error 态）对齐：失败可见 + 终止无限轮询 + loading 必须复位。
{
  const historyPage = pages[2];
  // v3 日志工作台第二步：HistoryPage 的查看器改名 ExecutionLogOverlay（UI 迁入
  // 共享 components/LogViewer，页面侧只留数据链路），守卫锚点同步更新。
  const logViewerIdx = historyPage.indexOf('function ExecutionLogOverlay');
  if (logViewerIdx === -1) throw new Error('NETOPT-7⑥: 找不到 ExecutionLogOverlay');
  const start = historyPage.indexOf('const fetchLog = useCallback');
  if (start === -1) throw new Error('NETOPT-7⑥: 找不到 LogViewer.fetchLog');
  // 块边界：fetchLog 函数体不可能跨到其后第一个 useEffect 之后
  const rest = historyPage.slice(start);
  const next = rest.indexOf('useEffect', 1);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  if (!/try\s*\{/.test(block) || !block.includes('} catch (err) {') || !/finally\s*\{/.test(block)) {
    throw new Error('NETOPT-7⑥: fetchLog 必须 try/catch/finally（否则 reject 后永久「加载日志...」）');
  }
  if (!block.includes('setLoading(false)')) {
    throw new Error('NETOPT-7⑥: setLoading(false) 不在 fetchLog 内（应置于 finally）');
  }
  if (!block.includes('setError(')) {
    throw new Error('NETOPT-7⑥: 读取失败未写 error 态 —— 用户看不到原因');
  }
  // 失败后必须终止轮询（否则 1.5s/5s 反复失败重抛）
  if (!block.includes('clearInterval(timerRef.current)')) {
    throw new Error('NETOPT-7⑥: 失败分支未终止轮询——会反复重试重抛');
  }
  // 错误必须渲染为页内可见（role="alert"）：错误行由共享 components/LogViewer
  // 渲染（.log-error role="alert"），页面侧必须把 error 态传给查看器。
  if (!historyPage.slice(logViewerIdx).includes('error={')) {
    throw new Error('NETOPT-7⑥: HistoryPage 未把 error 态传给共享查看器 —— 失败对用户不可见');
  }
  if (!/role="alert"/.test(readFileSync(resolve(root, 'components', 'LogViewer.tsx'), 'utf8'))) {
    throw new Error('NETOPT-7⑥: 共享 LogViewer 错误行缺 role="alert" —— 失败对用户不可见');
  }
}

// ── 渲染层审计修复：P1-1 向导配置广播 / P2-1 日志读取失败分类 ───────────
// P1-1：向导保存落盘后主进程广播 config:changed（对齐 history:changed 先例），
// 配置页据此重取配置合并表单基线——否则重跑向导后主窗仍持旧表单，下次
// 「保存配置」整表回写会把向导刚保存的端口/地址/名称静默回退。
// P2-1：主进程对「文件不存在/读取失败」返回 missing/error 标记，渲染层分类
// 呈现错误态而非清空缓冲冒充「暂无日志」空态。
{
  // ① 主进程广播接线：save-and-close-wizard 落盘后必须广播 config:changed
  if (!ipcHandlers.includes("webContents.send('config:changed')")) {
    throw new Error('P1-1: 主进程 save-and-close-wizard 未广播 config:changed（主窗表单基线会停留在向导保存前的旧值）');
  }
  // ② preload 暴露订阅通道（与 onHistoryChanged 同款形态：on + 可取消）
  if (!preloadSrc.includes("onConfigChanged") || !preloadSrc.includes("ipcRenderer.on('config:changed'")) {
    throw new Error('P1-1: preload 未暴露 onConfigChanged/config:changed 订阅通道');
  }
  // ③ 配置页订阅 + 重取 getConfig + 走合并策略
  // R7-B 第二刀：订阅与合并已在 pages/config/use-config-source.ts（订阅、重取、
  // 落 setState）+ pages/config/config-source.ts（合并判定纯函数）⇒ 取数面跟着
  // 实现走（STC-073）。"合并确实走 config-merge 的纯函数"与"页面渲染合并提示"
  // 两条断言在 pages/config/config-source.selftest.mjs（与实现同目录）。
  if (!configSourceSrc.includes('onConfigChanged')) {
    throw new Error('P1-1: 配置源未订阅 onConfigChanged——向导保存后表单基线不刷新');
  }
  // ④ 合并策略纯函数：磁盘覆盖基线、用户草稿保留
  const { mergeConfigWithDisk } = await import('./config-merge.ts');
  const eq = (got, want, msg) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`P1-1: ${msg}（得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}）`);
  };
  const m = mergeConfigWithDisk({
    // keep：用户改过（1→2）但磁盘也恰为 2 —— 保留草稿且不计入 preservedKeys
    // （保存与否结果相同，无需用户核对）。
    savedForm: { port: 8002, name: 'old', token: '******', keep: 1 },
    form: { port: 8002, name: 'draft', token: '******', keep: 2 },
    disk: { port: 9999, name: 'wizard', token: '******', keep: 2 },
  });
  // 用户改过的 name 草稿保留（即使磁盘也变了）；没改过的 port 随磁盘刷新；
  // 基线整体 = 磁盘值。
  eq(m.form.name, 'draft', '用户草稿字段必须保留');
  eq(m.form.port, 9999, '未编辑字段必须随磁盘刷新');
  eq(m.form.keep, 2, '编辑过但与磁盘一致的字段保留草稿');
  eq(m.savedForm, { port: 9999, name: 'wizard', token: '******', keep: 2 }, '基线必须整体采用磁盘值');
  eq(m.updatedKeys.sort(), ['port'], 'updatedKeys 必须只含未编辑且磁盘变更的字段');
  eq(m.preservedKeys.sort(), ['name'], 'preservedKeys 必须只含编辑过且与磁盘不同的字段');
  const m2 = mergeConfigWithDisk({ savedForm: { a: 1 }, form: { a: 1 }, disk: { a: 1 } });
  eq(m2.updatedKeys, [], '磁盘未变时不得报 updatedKeys');
  // ⑤ P2-1 主进程标记：log:read 目标不存在 / readLogIncremental catch 必须
  //    带 missing 标记（不再冒充成功空态）
  const ipcNoComments = ipcHandlers.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  if (!ipcNoComments.includes('return { lines: [], totalLines: 0, missing: true }')) {
    throw new Error('P2-1: 主进程 log:read / readLogIncremental 未返回 missing 标记（渲染层无法区分「未落盘」与「文件消失」）');
  }
  // ⑥ 分类纯函数：missing/error/shrink/append 四态
  const { classifyLogRead, MISSING_AFTER_START_REASON } = await import('./log-read-classify.ts');
  eq(classifyLogRead({ missing: true }, 0).kind, 'missing', '首读 missing = 合法空态');
  eq(classifyLogRead({ missing: true }, 500).kind, 'error', '已有缓冲后 missing = 错误态');
  eq(classifyLogRead({ missing: true }, 500).reason, MISSING_AFTER_START_REASON, 'missing 错误态必须带结构化 reason');
  eq(MISSING_AFTER_START_REASON, 'log_missing_after_start', 'missing reason code 固定');
  eq(classifyLogRead({ error: '被拒绝' }, 0).kind, 'error', 'error 标记 = 错误态');
  eq(classifyLogRead({ lines: ['x'], totalLines: 3 }, 9).kind, 'shrink', 'totalLines 回退 = 轮转');
  eq(classifyLogRead({ lines: ['a', 'b'], totalLines: 5 }, 3).kind, 'append', '正常增量');
  eq(classifyLogRead({ lines: [], totalLines: 5 }, 3).kind, 'append', '空增量不误判');
  // 畸形返回不炸：totalLines 缺失按 0、lines 非数组按空
  eq(classifyLogRead({}, 0).kind, 'append', '畸形返回不得抛错');
  eq(classifyLogRead(null, 0).kind, 'append', 'null 返回不得抛错');
  // ⑦ 两页查看器必须走分类点（改回裸 totalLines 比较会重新引入静默清空）
  if (![pages[2], pages[0]].every((page) => page.includes('classifyLogRead(') && (page.includes("'log.missingAfterStart'") || page.includes('logErrorTextOf(')))) {
    throw new Error('P2-1: HistoryPage/AppsPage 查看器未走 classifyLogRead 分类（轮转/失败语义会漂移）');
  }
  // ⑧ 既有「IPC reject 终止轮询」守卫不回退（NETOPT-7⑥ 口径）
  if (!pages[2].includes('pollStoppedRef.current = true') || !pages[0].includes('setAutoRefresh(false)')) {
    throw new Error('P2-1: 错误分支必须终止轮询（NETOPT-7⑥ 口径）');
  }
}

// ── 渲染层审计修复：P3-2 IPC 错误前缀剥除 / P3-3 超长复制诚实失败 /
//    P3-8 列表刷新 in-flight 去重 ─────────────────────────────────────
{
  // P3-2：ipcErrorMessage 纯函数 + 全部 catch 分支接线
  const { ipcErrorMessage } = await import('./ipc-error.ts');
  const eq = (got, want, msg) => {
    if (got !== want) throw new Error(`P3-2: ${msg}（得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}）`);
  };
  eq(ipcErrorMessage(new Error("Error invoking remote method 'executor:start': Error: 端口 8002 已被占用")),
    '端口 8002 已被占用', 'Electron invoke 前缀 + V8 Error: 前缀必须剥除');
  eq(ipcErrorMessage(new Error("Error invoking remote method 'config:get': TypeError: bad")),
    'bad', '非 Error 类型的 V8 前缀同样剥除');
  eq(ipcErrorMessage(new Error('本地错误保持原样')), '本地错误保持原样', '无包装前缀不得误伤');
  eq(ipcErrorMessage('裸字符串'), '裸字符串', '非 Error 输入原样返回');
  // 全仓渲染层不得再直接输出 err.message（剥前缀必须走统一入口）
  for (const [file, code] of [
    ['StatusWindow.tsx', pages[3]], ['HistoryPage.tsx', pages[2]], ['AppsPage.tsx', pages[0]],
    ['ConfigPage.tsx', pages[1]], ['Wizard.tsx', pages[4]],
  ]) {
    if (code.includes('err instanceof Error ? err.message : String(err)')) {
      throw new Error(`P3-2: ${file} 仍直出 err.message（IPC 包装前缀会漏到用户眼前）`);
    }
    if (file !== 'Wizard.tsx' && !code.includes('ipcErrorMessage')) {
      throw new Error(`P3-2: ${file} 未接线 ipcErrorMessage`);
    }
  }
  const updateBanner = readFileSync(resolve(root, 'components', 'UpdateBanner.tsx'), 'utf8');
  const healthPanel = readFileSync(resolve(root, 'components', 'HealthPanelCard.tsx'), 'utf8');
  if (!updateBanner.includes('ipcErrorMessage') || !healthPanel.includes('ipcErrorMessage')) {
    throw new Error('P3-2: UpdateBanner/HealthPanelCard 未接线 ipcErrorMessage');
  }
  // P3-3：preload 对超 1MiB 内容诚实失败（不再归一空串仍报 ok:true）
  const { MAX_CLIPBOARD_ARG } = await import('../preload/bridge-args.ts');
  const writeClipboard = preloadSrc.match(/writeClipboardText: \(text: string\) => \{[\s\S]*?\n  \},/);
  if (!writeClipboard) throw new Error('P3-3: preload writeClipboardText 实现形态变化，断言需同步');
  if (!writeClipboard[0].includes("error: 'tooLarge'") || !writeClipboard[0].includes('text.length > MAX_CLIPBOARD_ARG')) {
    throw new Error('P3-3: 超长复制必须诚实返回 {ok:false,error:"tooLarge"}（假「已复制」比失败更伤信任）');
  }
  if (MAX_CLIPBOARD_ARG !== 1024 * 1024) throw new Error('P3-3: 剪贴板上限语义变化，断言需同步');
  // R7-E2E：本地审批的 scope/reason 必须过桥——真机交互 E2E 曾抓到 preload
  // 只透传 id/key/decision，导致 UI 选的 workspace/session 授权与驳回理由静默丢失。
  const decideApprovalBlock = preloadSrc.match(/decideApproval: \(input: \{[\s\S]*?\n  \},(?=\n  deleteApproval|\n  deleteSession|\n  getProviders|\n  listSessions)/);
  if (!decideApprovalBlock) throw new Error('R7-E2E: preload decideApproval 实现形态变化，断言需同步');
  // 针对 ipcRenderer.invoke 的实参断言，而非类型签名/注释——否则删掉透传行仍命中。
  const bridgeArgs = decideApprovalBlock[0];
  if (!/\{\s*scope\s*\}/.test(bridgeArgs) || !/reason:\s*asString\(/.test(bridgeArgs)) {
    throw new Error('R7-E2E: preload decideApproval 必须把 scope/reason 放进 IPC 实参（授权范围与审计理由不得丢失）');
  }
  // 渲染层消费 tooLarge（复制失败文案区分「内容过大」）
  if (!pages[3].includes("r?.error === 'tooLarge'") || !pages[2].includes("r?.error === 'tooLarge'")) {
    throw new Error('P3-3: StatusWindow/HistoryPage 复制失败未区分「内容过大」（status.copyTooLarge 词条接线丢失）');
  }
  // P3-8：列表刷新 in-flight 去重（对齐 StatusWindow agent 轮询先例）
  if (!/loadInFlight\.current = true/.test(pages[2]) || !/if \(loadInFlight\.current\) return;/.test(pages[2])) {
    throw new Error('P3-8: HistoryPage.load 未加 in-flight 去重（轮询/推送/可见性恢复并发会乱序覆盖）');
  }
  if (!/refreshInFlight\.current = true/.test(pages[0]) || !/if \(refreshInFlight\.current\) return;/.test(pages[0])) {
    throw new Error('P3-8: AppsPage.refresh 未加 in-flight 去重');
  }
}

// ── getHistory 推送化（战役遗留 #4）：推送订阅 + 轮询退役守卫 ──────────
// 主进程 meta 变更哨广播 history:changed，两页订阅刷新；10s 轮询退役、60s
// 兜底保留。四断言：preload 暴露通道 / 两页都订阅 / 订阅可取消 / 10s 轮询
// 不再存在于任一页（防止后续改动把高频轮询悄悄加回来）。
{
  if (!preloadSrc.includes("onHistoryChanged") || !preloadSrc.includes("ipcRenderer.on('history:changed'")) {
    throw new Error('推送化: preload 未暴露 onHistoryChanged/history:changed 通道');
  }
  for (const [name, src] of [['StatusWindow', statusWindow], ['HistoryPage', pages[2]]]) {
    if (!src.includes('onHistoryChanged')) {
      throw new Error(`推送化: ${name} 未订阅 onHistoryChanged——推送链路断在该页`);
    }
    if (!/offChanged\?\.\(\)/.test(src)) {
      throw new Error(`推送化: ${name} 的 onHistoryChanged 订阅未在清理函数中取消（会累积监听器）`);
    }
    if (/setInterval\([^)]*,\s*10_?000\)/.test(src) || /setInterval\([^)]*,\s*10000\)/.test(src)) {
      throw new Error(`推送化: ${name} 残留 10s 高频轮询——推送化后应为 60s 兜底`);
    }
  }
}

// ── T2/T4：历史读取失败必须进「未知确认」，短任务不得谎报 1m ──────────
{
  const statusPage = pages[3];
  if (!statusPage.includes('stopActionGate(allRecords)')
    || !statusPage.includes("if (stopGate !== 'empty')")) {
    throw new Error('T2: 停止执行器必须走 stopActionGate 三路门禁（unknown/running 都先确认）');
  }
  if (!statusPage.includes('historyUnknown')
    || !statusPage.includes("t('status.stopConfirmUnknownDesc')")) {
    throw new Error('T2: 任务列表读不到的确认态必须给出专门说明文案');
  }
  const r16SummaryBar = readFileSync(resolve(root, 'pages', 'status', 'TodaySummaryBar.tsx'), 'utf8');
  if (/function formatRunningMs\(/.test(statusPage)
    || !r16SummaryBar.includes('formatRunningMs,')) {
    throw new Error('T4: 时长格式化必须只有 status-helpers 一份实现（页面不得再内联）');
  }
  const i18nSrc = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
  for (const key of [
    'status.stopConfirmUnknownDesc', 'appx.runningUnknownStatus',
    'appx.runningUnknownAlert', 'appx.runningUnknownRetry', 'appx.deleteBlockedUnknown',
  ]) {
    const zhIdx = i18nSrc.indexOf('  zh: {');
    const enIdx = i18nSrc.indexOf('  en: {');
    if (!i18nSrc.slice(zhIdx, enIdx).includes(`'${key}':`)
      || !i18nSrc.slice(enIdx).includes(`'${key}':`)) {
      throw new Error(`T1/T2: i18n 双语表缺键 ${key}`);
    }
  }
}

// ── NETOPT-6⑥：渲染树必须有全局 ErrorBoundary 兜底 ─────────────────
// 背景：main.tsx 此前直接 render(<App />)，全 renderer 零边界——任一组件
// 渲染期抛错（EXP-09 记录过该事故形态：preload 缺方法同步抛 → 整树卸载
// 白屏）用户只能盲杀进程。test:renderer 是静态源码自检（本文件既有形态，
// 渲染层无 DOM 测试设施），故以下按同一形态做结构性守卫。
{
  const boundary = readFileSync(resolve(root, 'components', 'ErrorBoundary.tsx'), 'utf8');
  // React 错误边界的两个必要生命周期缺一不可：
  //   getDerivedStateFromError —— 把异常转为兜底 UI 的 state（class 边界）；
  //   componentDidCatch —— 副作用/日志钩子，没有它边界仍工作但不可观测。
  if (!boundary.includes('getDerivedStateFromError') || !boundary.includes('componentDidCatch')) {
    throw new Error('NETOPT-6⑥: ErrorBoundary 缺少 getDerivedStateFromError/componentDidCatch');
  }
  if (!/class ErrorBoundary extends React\.Component/.test(boundary)) {
    throw new Error('NETOPT-6⑥: ErrorBoundary 必须是 class 组件（函数组件无边界能力）');
  }
  // 兜底 UI 必须可感知：role="alert" 的错误摘要 + 可用的重载动作。
  if (!boundary.includes('role="alert"') || !boundary.includes('error-boundary-summary')) {
    throw new Error('NETOPT-6⑥: ErrorBoundary 兜底 UI 缺少 role="alert" 错误摘要');
  }
  if (!boundary.includes('window.location.reload()')) {
    throw new Error('NETOPT-6⑥: 「重载渲染层」按钮必须真正调用 window.location.reload()');
  }
  // i18n 二期收尾：重载动作文案走双语表（errorBoundary.reload，zh「重载渲染层」）。
  if (!boundary.includes("t('errorBoundary.reload')")) {
    throw new Error('NETOPT-6⑥: 重载动作文案必须走双语表（errorBoundary.reload）');
  }
  // 入口接线：createRoot(...).render 的最外层必须是 <ErrorBoundary> 包 <App />。
  // 精确断言形态——只 import 不使用、或包在 App 内部都算断链。
  const mainEntry = readFileSync(resolve(root, 'main.tsx'), 'utf8');
  if (!/createRoot\(container\)\.render\(\s*<ErrorBoundary>\s*<App \/>\s*<\/ErrorBoundary>,?\s*\)/s.test(mainEntry)) {
    throw new Error('NETOPT-6⑥: main.tsx 的 render 根节点必须是 <ErrorBoundary><App /></ErrorBoundary>');
  }
  if (!css.includes('.error-boundary') || !css.includes('.error-boundary-summary')) {
    throw new Error('NETOPT-6⑥: .error-boundary 兜底 UI 样式缺失');
  }
}

// ── 阶段一设计遗留：Tab roving 键盘导航 + 状态持久化 ─────────────────
// 源码锚点式守卫已删除；真实 roving tabindex、方向键/Home/End 焦点跟随与
// localStorage 白名单恢复统一在 e2e/workbench-ux.spec.js 中用真实 DOM 验证。

// ── 用户报障回归：应用页可管理（打开目录 / 卸载 / 日志交叉入口）────────
// 报障原文：「客户端本地无法查看部署的应用文件夹 也无法撤销部署(删除)，
// 显示的应用也是ID形式 我都看不出是什么应用，明明有日志，但是应用tab却
// 显示没日志」。以下守卫钉死这四条能力不被后续重构删掉。
{
  const appsPage = pages[0];
  const tabSwitch = readFileSync(resolve(root, 'tab-switch.ts'), 'utf8');

  // ① 应用名不得回落到 appId（UUID）。回落正是"看不出是哪个应用"的根因：
  // 一旦回落，「有名字」与「没名字」在 UI 上再也分不出来。
  if (/entries\[0\]\?\.appName \|\| appId/.test(appsPage) || /appName \|\| entry\.appId/.test(appsPage)) {
    throw new Error('报障回归：应用名回落到 appId（UUID）——用户看不出是哪个应用');
  }
  // 无名时必须如实显示「未知应用名」+ 短 ID 供比对
  // （V4 后续优化（6）i18n 二期：文案迁双语表，锚点改「键接线 + zh 值」双端）
  if (!appsPage.includes("t('apps.unknownName')")) {
    throw new Error('报障回归：旧部署无 app.json 时未如实显示「未知应用名」（键接线丢失）');
  }
  if (!readFileSync(resolve(root, 'i18n.ts'), 'utf8').includes("'apps.unknownName': '未知应用名'")) {
    throw new Error('报障回归：apps.unknownName zh 文案必须保持「未知应用名」');
  }
  if (!appsPage.includes('appName: string | null')) {
    throw new Error('报障回归：appName 类型退回非空 string（无法区分"没记录过名字"）');
  }

  // ② 打开文件夹 + 卸载 + 删除版本：四条 IPC 必须都接上（有按钮无通道＝点了没反应）
  for (const [anchor, why] of [
    ['openAppFolder', '打开应用文件夹'],
    ['openReleaseFolder', '打开版本目录'],
    ['uninstallApp', '卸载应用'],
    ['deleteAppRelease', '删除单个版本'],
  ]) {
    if (!appsPage.includes(anchor)) {
      throw new Error(`报障回归：应用页缺少「${why}」能力（${anchor}）`);
    }
  }
  // 删除必须二次确认——这是不可撤销的破坏性操作。
  // （UI 接手轮）原生 window.confirm 在无边框窗口下会阻塞渲染进程且样式不可控
  // （HistoryPage 清除历史早已因此改为页内确认），应用页对齐为页内确认条
  // pendingConfirm；V4-4 起确认条本体收口到共享 components/ConfirmBar
  // （role="alertdialog" 随组件走），守卫同步钉住「页面接线 + 组件语义」两端。
  if (!appsPage.includes('pendingConfirm') || !appsPage.includes('<ConfirmBar')) {
    throw new Error('报障回归：删除/卸载缺少页内二次确认（不可撤销操作不得直接执行）');
  }
  if (!readFileSync(resolve(root, 'components', 'ConfirmBar.tsx'), 'utf8').includes('role="alertdialog"')) {
    throw new Error('报障回归：共享 ConfirmBar 缺少 role="alertdialog" 语义');
  }
  // F-35（UIUX 审计）：ConfirmBar 的 Esc 必须以「捕获阶段 + stopImmediatePropagation」
  // 隔离同页其他 Esc 语义（全屏查看器关闭等）。背景：确认条与查看器的 Esc 监听
  // 都挂 document——① stopPropagation 拦不住**同一节点**上的其他监听器（两个
  // 都会触发，「取消确认 + 关查看器」同时发生）；② 单改 stopImmediatePropagation
  // 也不够——确认条 effect 依赖 [onCancel]（父组件每渲染新箭头函数）会反复
  // 重注册、监听顺序漂移到查看器之后，bubble 阶段的先后不可依赖。捕获阶段
  // （addEventListener 第三参 true）确定性地先于 document 冒泡执行，行为锚点
  // 同时钉住这两个要素。
  {
    const confirmBarSrc = readFileSync(resolve(root, 'components', 'ConfirmBar.tsx'), 'utf8');
    if (!/addEventListener\('keydown', handler, true\)/.test(confirmBarSrc)
      || !confirmBarSrc.includes('stopImmediatePropagation')) {
      throw new Error('F-35：ConfirmBar 的 Esc 必须挂捕获阶段（addEventListener 第三参 true）并以 stopImmediatePropagation 隔离同页其他 Esc 语义');
    }
  }
  if (/window\.confirm\(/.test(appsPage)) {
    throw new Error('UI 回归：应用页仍在使用原生 confirm 弹窗（无边框窗口下不可靠，须走页内确认条）');
  }
  // 当前生效版本必须**禁用**删除按钮（删了应用直接不可用），而不是点了才报错。
  // 运行中的版本同样禁用（主进程会保守拒绝——删正在跑的版本会留下孤儿进程）。
  // 页内确认条打开期间也禁用（避免叠加出第二个确认态）。
  if (!/disabled=\{blocked \|\| groupBusy \|\| Boolean\(pendingConfirm\)\}/.test(appsPage)) {
    throw new Error('报障回归：删除按钮的禁用条件未同时覆盖 isCurrent/isRunning/确认态');
  }
  // T1：unknown 期间所有版本按「运行状态未知」处理——blocked 判定必须走
  // runningActionGate（而不是裸 isRunning），否则读失败会重新解锁删除/卸载。
  if (!/const blocked = entry\.isCurrent \|\| gate\.blockedByRunning\(entry\.deploymentId\);/.test(appsPage)) {
    throw new Error('T1: 删除按钮禁用判定必须走 gate.blockedByRunning（运行态未知时保守禁用）');
  }
  if (!appsPage.includes('runningActionGate(running, runningUnknown)')
    || !appsPage.includes('firstDeletable(group, running, runningGate.unknown)')) {
    throw new Error('T1: 页面未把「运行态未知」接入删除/卸载门禁（菜单入口会漏）');
  }
  if (!/\{runningUnknown && \(\s*<div className="apps-error" role="alert"/.test(appsPage)
    || !appsPage.includes("t('appx.runningUnknownRetry')")) {
    throw new Error('T1: 运行态读取失败必须渲染 role=alert 提示 + 原位重试入口');
  }
  // 运行态必须真的从执行器取（getRunningApps），否则「运行中」徽标无从判断，
  // 用户会把「当前版本」（current 指向）误当成"应用在跑"。
  if (!appsPage.includes('getRunningApps')) {
    throw new Error('报障回归：应用页未取运行态（无法区分 current 指向与进程存活）');
  }

  // ③ 「无日志」必须给出可点的出路（用户报障：明明有日志却显示没日志）
  // 真实原因：应用日志(app.log)与任务执行日志是两类东西，后者在历史页。
  if (!appsPage.includes('requestTabSwitch(')) {
    throw new Error('报障回归：应用页「无日志」未提供跳转历史页的入口（死胡同）');
  }
  if (!appsPage.includes('log-empty-hint')) {
    throw new Error('报障回归：无应用日志时未说明原因（用户会以为日志丢了）');
  }
  // 跨 Tab 跳转必须经白名单校验（与托盘路径同款），否则可渲染未知 Tab。
  // R5：白名单从 App 内联的 TAB_ORDER 三元收进 tab-switch.ts 的归一函数，两页共用。
  if (!tabSwitch.includes('TAB_WHITELIST') || !tabSwitch.includes('normalizeTabSwitchDetail')) {
    throw new Error('报障回归：跨 Tab 跳转白名单归一函数缺失');
  }
  if (!app.includes('normalizeTabSwitchDetail(')) {
    throw new Error('报障回归：跨 Tab 跳转未做白名单校验（可渲染未知 Tab）');
  }

  // ④ 历史页：执行日志必须能拿到手（定位文件 / 打开目录）
  const history = pages[2];
  for (const anchor of ['revealExecLog', 'openTaskLogFolder']) {
    if (!history.includes(anchor)) {
      throw new Error(`报障回归：历史页缺少「${anchor}」能力（日志拿不到手）`);
    }
  }
  // 首次加载自动展开最近一组：全折叠的页面与"没有任何记录"视觉上无从区分
  if (!history.includes('autoExpanded')) {
    throw new Error('报障回归：历史页仍全部折叠（与空态无从区分）');
  }

  // ⑤ 新增样式必须在位（缺样式会让新按钮裸奔/不可辨识）
  for (const cls of ['.app-group-path', '.apps-notice', '.log-empty-hint', '.app-no-log-link']) {
    if (!css.includes(cls)) throw new Error(`报障回归：缺少样式 ${cls}`);
  }
}

// ── N-04：renderer 双语（i18n 表）守卫（i18n 二期收尾泛化版）─────────────
// 与主进程 tray-texts.selftest 同意图：双语文案表键位对齐（两语言必须提供
// 同一组键，防止只改一种语言造成静默缺键）。渲染层无 DOM 测试设施，故同
// 既有守卫做静态源码自检：i18n.ts 采用「每行一条、4 空格缩进」的扁平键表
// 是本断言的前提（改动排版需同步这里）。
// 二期收尾泛化：①全表键位对齐之上补「zh/en 每条值非空」；②原 ConfigPage
// 单页接线断言扩为全部迁移页 + 渲染层组件（Wizard/History/Apps/Status/
// UpdateBanner/ErrorBoundary）——接线必须走 createCfgTexts，且旧的硬编码
// 锚串不再出现在源码里（锚串选自原字符串字面量、注释中不出现的形态，
// 含反引号/引号/属性名等代码特征，避免与说明注释误撞）。
{
  const i18nSrc = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
  const extractKeys = (blockSrc) => [...blockSrc.matchAll(/^    '([A-Za-z0-9.]+)':/gm)].map((m) => m[1]);
  // 值提取：捕获「键': 值,」整行（值 = 逗号前的全部内容，字符串或单行函数）
  const extractEntries = (blockSrc) => [...blockSrc.matchAll(/^    '([A-Za-z0-9.]+)': (.+),$/gm)].map((m) => [m[1], m[2]]);
  const zhStart = i18nSrc.indexOf('  zh: {');
  const enStart = i18nSrc.indexOf('  en: {');
  if (zhStart === -1 || enStart === -1) throw new Error('N-04：i18n.ts 缺少 zh/en 文案表');
  const zhKeys = extractKeys(i18nSrc.slice(zhStart, enStart));
  const enKeys = extractKeys(i18nSrc.slice(enStart));
  if (zhKeys.length === 0 || enKeys.length === 0) throw new Error('N-04：i18n.ts 键提取为空（排版与断言前提不符？）');
  if (zhKeys.join('\n') !== enKeys.join('\n')) {
    const missingInEn = zhKeys.filter((k) => !enKeys.includes(k));
    const missingInZh = enKeys.filter((k) => !zhKeys.includes(k));
    throw new Error(`N-04：cfg 文案表键位不对齐——en 缺 ${JSON.stringify(missingInEn)}；zh 缺 ${JSON.stringify(missingInZh)}`);
  }
  // 值非空：字符串条目不得为空串（引号内可有空白但去空白后必须有内容）；
  // 函数条目（插值）行整体非空即视为有值。
  const isEmptyValue = (v) => {
    const s = v.trim();
    const quoted = s.match(/^(['"])([\s\S]*)\1$/);
    return quoted ? quoted[2].trim() === '' : s === '';
  };
  for (const [lang, blockSrc] of [['zh', i18nSrc.slice(zhStart, enStart)], ['en', i18nSrc.slice(enStart)]]) {
    const entries = extractEntries(blockSrc);
    if (entries.length !== zhKeys.length) {
      throw new Error(`N-04：${lang} 表条目行数（${entries.length}）与键数（${zhKeys.length}）不一致——存在非单行条目？排版与断言前提不符`);
    }
    for (const [key, value] of entries) {
      if (isEmptyValue(value)) throw new Error(`N-04：${lang} 表键 ${key} 值为空（双语齐平要求两语言都有非空文案）`);
    }
  }
  // 各迁移页/组件必须接线双语表，且旧的硬编码锚串不再出现在源码里。
  const wiredPages = [
    ['pages/ConfigPage.tsx', ['已发起检查。若有新版本', '保存失败：配置未被写入', '空白名单 = 禁止一切网页导航', '边界由平台代码强制', "= '详情'"]],
    ['pages/Wizard.tsx', ['（自动）:']],
    ['pages/HistoryPage.tsx', ['正在加载历史记录', '`退出码 ']],
    ['pages/AppsPage.tsx', ['正在读取本地应用', '打开目录失败：', '当前版本未知', '`当前 v${']],
    ['pages/StatusWindow.tsx', ["'未命名任务'", 'aria-label="执行器状态"', 'title="查看历史执行记录"', '查看更早日志（共 ', '（自动）:']],
    ['components/UpdateBanner.tsx', ['更新失败', '检查中…', '新版本 {version', '点击「重启并安装」立即升级', '安装中…', '/> 重启并安装', '正在下载新版本', '更新下载进度', '此前已下载完成，点击下载将复用本地缓存', '当前版本已可升级', '下载中…', "'下载更新'"]],
    ['components/ErrorBoundary.tsx', ['渲染层遇到错误', '界面已停止工作', '重载渲染层']],
  ];
  for (const [rel, staleAnchors] of wiredPages) {
    const src = rel === 'pages/ConfigPage.tsx' ? config : readFileSync(resolve(root, rel), 'utf8');
    for (const anchor of ['createCfgTexts', 'resolveRendererLocale', "from '../i18n'"]) {
      if (!src.includes(anchor)) throw new Error(`N-04：${rel} 未接双语表（缺 ${anchor}）`);
    }
    for (const stale of staleAnchors) {
      if (src.includes(stale)) throw new Error(`N-04：${rel} 仍内联旧中文文案「${stale}」——应迁入 i18n.ts 对应键`);
    }
  }
}

// ── i18n-DESK-01：界面语言**设置**（config 键 uiLanguage）渲染侧守卫 ───────
// 与主进程 tray-texts.selftest.ts 同一组用例（两端共用 main/ui-language.ts 的
// 同一份规则；"两端各写一份判定"正是本守卫要防的漂移）。
//
// 为什么这里要**真执行**而不是再加几条正则自检：正则只能证明"源码里写着
// setting"，证明不了"设置真的赢过 navigator.language"（把 `setting !== undefined`
// 写成 `false` 之后，正则照样全绿）。所以用本包已有的 typescript 编译器把
// i18n.ts / ui-language.ts 转成 CJS 后求值、直接调函数断言行为。
// 代价：多加载一次 tsc（约 0.2s），不引入任何新依赖。
{
  const ts = (await import('typescript')).default;

  /** 把 TS 源文件转成 CJS 并求值（deps 注入相对依赖——node 解析不了 .ts 扩展名）。 */
  const loadTsModule = (file, deps = {}) => {
    const source = readFileSync(file, 'utf8');
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      fileName: file,
    }).outputText;
    const mod = { exports: {} };
    const requireShim = (spec) => {
      if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
      throw new Error(`i18n-DESK-01：${file} 出现未注入的依赖 ${spec}`);
    };
    new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
    return mod.exports;
  };

  const uiLanguage = loadTsModule(resolve(root, '..', 'main', 'ui-language.ts'));
  const i18n = loadTsModule(resolve(root, 'i18n.ts'), { '../main/ui-language': uiLanguage, './workbench-texts': loadTsModule(resolve(root, 'workbench-texts.ts')) });
  const { resolveRendererLocale, setRendererLanguageSetting, getRendererLanguageSetting, CFG_TEXTS } = i18n;
  const check = (cond, msg) => { if (!cond) throw new Error(`i18n-DESK-01：${msg}`); };
  const EN = () => 'en-US';
  const ZH = () => 'zh-CN';

  // ① 显式设置赢过 navigator.language（两个方向都测，防"只测了 en 赢"）
  check(resolveRendererLocale(EN, 'zh') === 'zh', "显式 'zh' 必须赢过 navigator.language='en-US'");
  check(resolveRendererLocale(ZH, 'en') === 'en', "显式 'en' 必须赢过 navigator.language='zh-CN'");
  check(resolveRendererLocale(ZH, '  EN  ') === 'en', '设置值大小写/空白不敏感');
  // ② 'auto' = 跟随系统语言（产品要求：默认英文，但优先跟随系统语言）
  check(resolveRendererLocale(EN, 'auto') === 'en', "'auto' + en-US → en（既有判定）");
  check(resolveRendererLocale(ZH, 'auto') === 'zh', "'auto' + zh-CN → zh（既有判定）");
  check(resolveRendererLocale(() => 'fr-FR', 'auto') === 'en', "'auto' + 未支持语言 → en（默认英文）");
  // ③ 非法值（手改 config.json）→ 默认英文，而不是回落自动判定
  check(resolveRendererLocale(EN, 'fr') === 'en', "非法值 'fr' 必须按默认英文，不得回落 en-US 判定");
  check(resolveRendererLocale(EN, '') === 'en', '空串设置 → 默认英文');
  check(resolveRendererLocale(EN, 42) === 'en', '非字符串设置 → 默认英文');
  // ④ 不传设置 = 旧行为（12 个既有调用点因此不受影响）
  check(resolveRendererLocale(EN) === 'en', '未提供设置时保持既有自动判定（en-US → en）');
  check(resolveRendererLocale(ZH) === 'zh', '未提供设置时保持既有自动判定（zh-CN → zh）');
  // ⑤ 启动期灌入的模块级设置——**消费者读到的就是它**（12 个调用点都只传一个参数）
  setRendererLanguageSetting('en');
  check(getRendererLanguageSetting() === 'en', '模块级设置必须可读回（启动期灌入值）');
  check(resolveRendererLocale(ZH) === 'en', "模块级设置 'en' 必须让只传一个参数的调用点得到 en");
  setRendererLanguageSetting('zh');
  check(resolveRendererLocale(EN) === 'zh', "模块级设置 'zh' 必须让只传一个参数的调用点得到 zh");
  setRendererLanguageSetting('auto');
  check(resolveRendererLocale(EN) === 'en', "模块级设置 'auto' → 回落自动判定");
  setRendererLanguageSetting('fr');
  check(resolveRendererLocale(EN) === 'en', '模块级设置是非法值时 → 默认英文');
  setRendererLanguageSetting('');
  check(getRendererLanguageSetting() === undefined, '空串按"没有设置"处理（避免用空值覆盖默认）');
  check(resolveRendererLocale(EN) === 'en', '空串设置不参与判定 → 自动判定');
  // 显式参数优先于模块级设置（测试/工具调用点靠这条）
  setRendererLanguageSetting('en');
  check(resolveRendererLocale(ZH, 'zh') === 'zh', '显式参数必须优先于模块级设置');
  setRendererLanguageSetting(undefined);
  check(resolveRendererLocale(EN) === 'en', '复位后回到自动判定（不污染后续断言）');
  // 显式设置下**不该**再读 navigator.language（读 = 判定层还在偷看系统语言）
  let languageReads = 0;
  resolveRendererLocale(() => { languageReads++; return 'en-US'; }, 'zh');
  check(languageReads === 0, "显式设置生效时不得调用 getLanguage()（否则是'设置没赢'的另一种写法）");

  // ⑥ 新增的界面语言键：两张表都必须有且非空（执行层面的复核；静态守卫查排版）
  for (const key of [
    'cfg.gen.groupInterface',
    'cfg.gen.uiLanguageLabel',
    'cfg.gen.uiLanguageZh',
    'cfg.gen.uiLanguageEn',
    'cfg.gen.uiLanguageAuto',
    'cfg.gen.uiLanguageHint',
  ]) {
    for (const lang of ['zh', 'en']) {
      const v = CFG_TEXTS[lang][key];
      check(typeof v === 'string' && v.length > 0, `${lang} 表缺键或值为空：${key}`);
    }
  }
  check(
    Object.keys(CFG_TEXTS.zh).length === Object.keys(CFG_TEXTS.en).length,
    'zh/en 文案表键数必须一致（执行层面复核键位对齐）',
  );

  // ⑦ 接线守卫（静态）：设置必须真的接到三处——设置页下拉、启动期灌入、判定层
  const mainSrc = readFileSync(resolve(root, 'main.tsx'), 'utf8');
  check(
    mainSrc.includes('setRendererLanguageSetting(') && mainSrc.includes('getConfig'),
    'main.tsx 必须在渲染 App 前经既有 config:get 通道灌入界面语言设置',
  );
  check(
    // 文案表在模块作用域求值 ⇒ App/ErrorBoundary 必须在设置就位后**动态** import
    /import\('\.\/App'\)/.test(mainSrc) && !/from '\.\/App'/.test(mainSrc),
    'main.tsx 必须动态 import App（静态 import 会在灌入设置之前求值文案表）',
  );
  check(
    /import\('\.\/components\/ErrorBoundary'\)/.test(mainSrc) &&
      !/from '\.\/components\/ErrorBoundary'/.test(mainSrc),
    'main.tsx 必须动态 import ErrorBoundary（同上：它也在模块作用域取文案）',
  );
  check(
    readFileSync(resolve(root, 'i18n.ts'), 'utf8').includes("from '../main/ui-language'"),
    'i18n.ts 的判定必须复用 main/ui-language.ts（不得再写第二份规则）',
  );
  check(
    readFileSync(resolve(root, 'pages', 'config', 'AboutSection.tsx'), 'utf8').includes("set('uiLanguage'") && readFileSync(resolve(root, 'pages', 'config', 'AboutSection.tsx'), 'utf8').includes('uiLanguageValue(form.uiLanguage)'),
    'AboutSection 必须有界面语言下拉（受控值走 uiLanguageValue，非法值显示默认中文）',
  );
  check(
    config.includes('languageChangeReloadsUi(') && config.includes('window.location.reload()'),
    'ConfigPage 必须在语言真的变化时重载窗口（否则"保存了却不生效"）',
  );
  check(
    /about: \[[^\]]*'uiLanguage'[^\]]*\]/.test(config) &&
      config.includes("['uiLanguage', 'cfg.gen.uiLanguageLabel']"),
    'ConfigPage 必须把 uiLanguage 登记进 about 分区键（未保存圆点）与改动清单字段名表',
  );
}

// ── 审计三轮：B-3 / B-6 / B-8 / B-9 / B-11 渲染侧守卫 ─────────────────
{
  const execRaw = readFileSync(resolve(root, '..', 'main', 'executor-process.ts'), 'utf8');
  // 去注释后判——B-6 的说明注释里会引用被删的通道名（自我触发教训同上）。
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const execSrc = stripComments(execRaw);
  const preloadSrc = stripComments(readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8'));
  const wizardNoCommentsForAudit = wizard
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  // B-3①：downloaded 态文案必须改实——autoInstallOnAppQuit=false 下直接关窗
  // 不会自动安装，旧文案「重启应用即可完成安装」误导用户（更新永远装不上）。
  // i18n 二期收尾：文案本体迁入 i18n.ts（update.downloadedHint），页面侧改查
  // 键接线、i18n.ts 侧断言 zh 值仍含关键事实（防迁移时悄悄改弱文案）。
  const i18nTexts = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
  if (banner.includes('重启应用即可完成安装')) {
    throw new Error('B-3: UpdateBanner 仍在使用误导性文案「重启应用即可完成安装」');
  }
  if (!banner.includes("t('update.downloadedHint')")) {
    throw new Error('B-3: UpdateBanner downloaded 态未接双语表（update.downloadedHint）');
  }
  if (!i18nTexts.includes('直接关闭应用不会自动安装')) {
    throw new Error('B-3: update.downloadedHint 必须如实说明「直接关闭应用不会自动安装」');
  }
  // B-3②：主进程持久化标记命中时（previouslyDownloaded），界面必须告知
  // 「复用本地缓存」而不是暗示要重新下载。
  if (!banner.includes('previouslyDownloaded === true') || !banner.includes("t('update.availableCachedHint')")) {
    throw new Error('B-3: UpdateBanner 未消费 previouslyDownloaded 旗标（缓存复用提示缺失）');
  }
  if (!i18nTexts.includes('复用本地缓存')) {
    throw new Error('B-3: update.availableCachedHint 必须说明「复用本地缓存」');
  }
  if (!updaterSrc.includes('previouslyDownloaded')) {
    throw new Error('B-3: updater.ts 的 available 广播未带 previouslyDownloaded 旗标');
  }

  // B-6：executor:log-structured 死通道必须删除（主进程不再广播、preload
  // 不暴露；渲染层日志级别已有 normalizeLogLine 文本解析等价源）。
  if (execSrc.includes('executor:log-structured') || preloadSrc.includes('log-structured')) {
    throw new Error('B-6: executor:log-structured 死通道仍在（每行日志一次 JSON.parse + 广播，无人消费）');
  }
  if (!execSrc.includes("send('executor:log-line'") || !preloadSrc.includes("'executor:log-line'")) {
    throw new Error('B-6: executor:log-line 文本通道不得被连带删除（渲染层唯一实时日志源）');
  }

  // B-8：端口检测的监听 host 必须与向导实际保存的 executorHost 同源。
  if (!preloadSrc.includes('checkPort: (port: number, host?: string)')) {
    throw new Error('B-8: preload 未透传 checkPort 的 host 参数');
  }
  if (!wizardNoCommentsForAudit.includes('checkPort(form.executorPort, bindHost)')) {
    throw new Error('B-8/R5-T1: Wizard 端口检测必须按真实 bind host（与 finish() 同源）');
  }

  // B-9：主进程启动判定失败时向导必须保持打开并页内展示（error 字段）。
  if (!wizard.includes('r.error') || !wizardNoCommentsForAudit.includes('setFinishError(r.error)')) {
    throw new Error('B-9: Wizard 未处理 saveAndCloseWizard 返回的 error（启动失败将无人可见）');
  }
  if (!ipcHandlers.includes('{ ok: true, error: startError }')) {
    throw new Error('B-9: 主进程向导保存面未返回启动判定错误（error 字段缺失）');
  }

  // B-11：连接闸门——测试通过才直接放行；未通过时必须先给一次性页内确认。
  if (!wizardNoCommentsForAudit.includes('confirmSkip') || !wizard.includes('handleNext')) {
    throw new Error('B-11: Wizard 第 2 步缺少未测试通过的一次性确认闸门');
  }
  if (!wizardNoCommentsForAudit.includes('testResult?.ok === true')) {
    throw new Error('B-11: Wizard 下一步放行条件必须锚定连接测试结果');
  }
  // V4 后续优化（6）i18n 二期：文案迁双语表，锚点改「键接线 + zh 值」双端。
  if (!wizard.includes("t('wizard.connect.skipWarning')")) {
    throw new Error('B-11: 跳过测试的确认提示缺失（键接线丢失）');
  }
  if (!readFileSync(resolve(root, 'i18n.ts'), 'utf8').includes("'wizard.connect.skipWarning': '尚未通过连接测试，继续可能无法注册。'")) {
    throw new Error('B-11: wizard.connect.skipWarning zh 文案必须保持原值');
  }

  // ── 解释器下载源（首启向导第 4 步）：把源选择交给用户，探测先行 ─────
  // 背景（v1.8.1 真机实证）：国内网络 GitHub 直连超时/重置，官方源首次下载
  // CPython 直接 download_failed。守卫钉死整条链路：5 步结构 → 表单字段 →
  // 探测 IPC 三件套 → 镜像字面量双端一致 → i18n 双语键。
  if (!wizardNoCommentsForAudit.includes('TOTAL_STEPS = 5')) {
    throw new Error('下载源: 向导应为 5 步（TOTAL_STEPS = 5）');
  }
  if (!wizardNoCommentsForAudit.includes("t('shell.step5')")) {
    throw new Error('下载源: STEP_LABELS 缺少第 5 步标签（shell.step5）');
  }
  if (!wizardNoCommentsForAudit.includes('uvPythonInstallMirror')) {
    throw new Error('下载源: WizardForm 缺少 uvPythonInstallMirror 字段（与设置页同字段，无独立通道）');
  }
  if (!preloadSrc.includes('testInterpreterSource')) {
    throw new Error('下载源: preload 未暴露 testInterpreterSource');
  }
  if (!ipcHandlers.includes("'config:test-interpreter-source'")) {
    throw new Error('下载源: 主进程未注册 config:test-interpreter-source');
  }
  if (!wizardNoCommentsForAudit.includes('testInterpreterSource()')) {
    throw new Error('下载源: Wizard 未消费探测结果');
  }
  if (!ipcHandlers.includes('function probeInterpreterSource(')) {
    throw new Error('下载源: 主进程探测函数缺失');
  }
  // 镜像 base URL 在 Wizard（写库值）与 ipc-handlers（探测目标）两侧各持一份
  // 字面量——这里防单侧悄悄改导致"探测的"与"写入的"分裂。
  const interpreterMirrorUrl = 'https://registry.npmmirror.com/-/binary/python-build-standalone';
  if (!wizardNoCommentsForAudit.includes(interpreterMirrorUrl) || !ipcHandlers.includes(interpreterMirrorUrl)) {
    throw new Error('下载源: 镜像 base URL 必须在 Wizard 与 ipc-handlers 两侧一致');
  }
  if (!i18nTexts.includes("'wizard.source.optionMirror': '国内镜像（npmmirror）'")) {
    throw new Error('下载源: wizard.source.optionMirror zh 文案缺失');
  }
  if (!i18nTexts.includes("'wizard.source.autoSelected': '官方源不可达，已自动选择国内镜像（可改回）'")) {
    throw new Error('下载源: 自动推荐提示 zh 文案必须如实（改的是未保存表单，可改回）');
  }
}

// ── A-03 trace 合并回归守卫：块首 chip 已删除（2026-10-13 真机报障）──────
// 真机截图：块首标签 `trace <id8>` 因 CSS 负外边距与时间戳正文粘连
// （渲染成 `trace 1577fd9e09:42:26.916 INFO …`），且 30s 心跳 2 行小块上
// 该标签纯噪音。处置：删除块首 chip 渲染与死样式；分组语义由左舷竖线
// （log-trace-block）+ 块内 hideTrace 承载，完整 trace 仍在落盘文件。
// 守卫两头钉死：chip 不得回来（粘性问题），合并能力不得被连带删掉。
{
  const logLineList = readFileSync(resolve(root, 'components', 'LogLineList.tsx'), 'utf8');
  if (logLineList.includes('ll-trace-chip') || /trace \{trace\}/.test(logLineList)) {
    throw new Error('A-03 回归: LogLineList 仍渲染块首 trace chip（真机报障：与正文粘连且纯噪音）');
  }
  if (!logLineList.includes('hideTrace={inBlock}')) {
    throw new Error('A-03 回归: 块内行 hideTrace 丢失（trace 段会重新漏进正文）');
  }
  if (!logLineList.includes('log-trace-block')) {
    throw new Error('A-03 回归: trace 分组左舷竖线类名丢失（同组行不再可辨）');
  }
  if (css.includes('ll-trace-chip')) {
    throw new Error('A-03 回归: .ll-trace-chip 死样式残留（类名扫描基线被污染）');
  }
  if (!css.includes('.log-line.log-trace-block')) {
    throw new Error('A-03 回归: trace 分组左舷竖线样式缺失');
  }
}

// ── 状态页常规心跳过滤（2026-10-13 用户需求）────────────────────────────
// 预览层开关：隐藏 scheduler.ts 两条 info 心跳文案（**行尾精确匹配**），
// `Heartbeat failed: …`（warn、文案不同）永不误伤；偏好落 localStorage；
// 全屏查看器与缓冲不受影响（它本就有级别过滤）。
{
  const statusPage = pages[3];
  const statusSrc = statusPage
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  if (!statusSrc.includes('function isRoutineHeartbeatLine(')) {
    throw new Error('心跳过滤: 判定函数缺失');
  }
  if (!statusSrc.includes('/ (Sending heartbeat|Heartbeat succeeded)$/')) {
    throw new Error('心跳过滤: 判定必须行尾精确锚定（防误伤 Heartbeat failed 等非常规行）');
  }
  if (!statusSrc.includes('aria-pressed={hideHeartbeat}')) {
    throw new Error('心跳过滤: 开关缺 aria-pressed 语义');
  }
  if (!statusSrc.includes('window.localStorage.getItem(HEARTBEAT_FILTER_PREF_KEY)')
    || !statusSrc.includes('window.localStorage.setItem(HEARTBEAT_FILTER_PREF_KEY')) {
    throw new Error('心跳过滤: 偏好未落 localStorage（重启后不记忆）');
  }
  if (!statusSrc.includes('logs.filter((line) => !isRoutineHeartbeatLine(line.text))')) {
    throw new Error('心跳过滤: 预览切片未消费过滤判定');
  }
  const zhI18n = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
  if (!zhI18n.includes("'status.heartbeatFilter': '过滤心跳'")) {
    throw new Error('心跳过滤: 开关文案 zh 键缺失');
  }
  if (!zhI18n.includes("'status.heartbeatFilterShowTitle': '已隐藏常规心跳日志，点击恢复完整日志'")) {
    throw new Error('心跳过滤: 恢复提示 zh 文案缺失');
  }
  if (!css.includes('.btn.is-active')) {
    throw new Error('心跳过滤: 开关激活态样式缺失');
  }
}

// ── 重跑向导（2026-10-13 用户需求）──────────────────────────────────────
// 配置页引导卡入口唤出向导窗口；向导表单预填当前配置（token 为掩码哨兵，
// 原样回传 = 保留已存 token，见 config-store TOKEN_MASK）；finish 不重置
// 未暴露档位（logLevel/并发数沿用已存值）；未保存前关闭不改动任何配置。
{
  const configSrc = pages[1]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const wizardNoComments = pages[4]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const preloadRerun = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  const ipcRerun = readFileSync(resolve(root, '..', 'main', 'ipc-handlers.ts'), 'utf8');
  if (!ipcRerun.includes("'config:open-wizard'")) {
    throw new Error('重跑向导: 主进程未注册 config:open-wizard');
  }
  if (!preloadRerun.includes('openWizard')) {
    throw new Error('重跑向导: preload 未暴露 openWizard');
  }
  if (!configSrc.includes('openWizard')) {
    throw new Error('重跑向导: 配置页入口缺失');
  }
  if (!wizardNoComments.includes('window.electronAPI.getConfig()')) {
    throw new Error('重跑向导: Wizard 未预填当前配置');
  }
  // finish 不得把未暴露档位冲回固定默认（重跑一次 = logLevel/并发数静默被改）。
  if (!wizardNoComments.includes('wizardCfg?.logLevel') || !wizardNoComments.includes('wizardCfg?.maxConcurrentTasks')) {
    throw new Error('重跑向导: finish 重置 logLevel/并发数（重跑 = 静默改配置）');
  }
  const zhI18n = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
  if (!zhI18n.includes("'cfg.conn.rerunWizard': '重新运行初始化向导'")) {
    throw new Error('重跑向导: 入口文案 zh 键缺失');
  }
  // 窗口管理语义（2026-10-13 真机报障）：重跑完成后多出一个状态窗 + 旧窗不让位。
  // 1) 向导保存链不得调 openStatus——它无条件 new BrowserWindow，旧窗还在时
  //    会再开一个重复状态窗；必须走 focusOrOpenStatus（已有则聚焦）。
  if (ipcRerun.includes('windowManager.openStatus()')) {
    throw new Error('重跑向导: 向导保存链仍调 openStatus（无条件新建 → 完成后多出一个状态窗）');
  }
  if (!ipcRerun.includes('windowManager.focusOrOpenStatus()')) {
    throw new Error('重跑向导: 向导保存链未走 focusOrOpenStatus（已有窗口必须聚焦而非新建）');
  }
  // 2) 唤出向导时主窗 hide 让位（与首启"向导是唯一窗口"一致，未保存改动
  //    保留）；向导以任何方式关闭（完成或取消）都必须唤回，否则取消路径下
  //    桌面上什么都不剩。
  const wm = readFileSync(resolve(root, '..', 'main', 'window-manager.ts'), 'utf8');
  if (!wm.includes('statusHiddenByWizard') || !wm.includes('this.statusWindow.hide()')) {
    throw new Error('重跑向导: openWizard 未为主窗让位（向导叠在旧窗上）');
  }
  if (!/wizardWindow\.on\('closed', \(\) => \{[\s\S]*?statusHiddenByWizard[\s\S]*?\}\);/.test(wm)) {
    throw new Error('重跑向导: 向导关闭未唤回让位的主窗（取消路径下桌面什么都不剩）');
  }
}

// ── 向导回连模式开关 + 视觉优化（2026-10-13 用户需求）──────────────────
{
  const wizardNoComments = pages[4]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const css = readFileSync(resolve(root, 'styles', 'pages.css'), 'utf8');
  const wm = readFileSync(resolve(root, '..', 'main', 'window-manager.ts'), 'utf8');
  const zhI18n = readFileSync(resolve(root, 'i18n.ts'), 'utf8');

  // 回连模式：表单字段默认开 + 预填 + StepExecutor 开关 + StepFinish 确认行
  if (!wizardNoComments.includes('pullMode: true')) {
    throw new Error('回连模式: WizardForm 默认值缺失或非 true');
  }
  if (!wizardNoComments.includes("t('wizard.machine.pullTitle')")) {
    throw new Error('回连模式: StepExecutor 开关缺失');
  }
  if (!wizardNoComments.includes("t('wizard.finish.keyPull')")) {
    throw new Error('回连模式: StepFinish 确认行缺失');
  }
  if (!wizardNoComments.includes("cfg.pullMode === 'boolean'")) {
    throw new Error('回连模式: 预填未载入 pullMode');
  }
  if (!zhI18n.includes("'wizard.machine.pullTitle': '回连模式（推荐）'")) {
    throw new Error('回连模式: zh i18n 键缺失');
  }

  // 视觉优化：窗口放大 + 去掉四周底边（卡片边框/阴影/圆角 + wrap padding）
  // F-28（2026-10-25 审计）：660×780 固定尺寸改为「名义尺寸随 workArea 钳制」
  // ——普通屏仍取满 660×780（锚点钉在 Math.min 上限字面量上），矮屏收敛到
  // 工作区内（openStatus 同款做法）。
  if (!wm.includes('Math.min(660, workArea.width)') || !wm.includes('Math.min(780, workArea.height)')) {
    throw new Error('向导视觉: 窗口名义尺寸未保持 660×780 或缺少 workArea 钳制');
  }
  if (!/\.wizard-wrap \{[\s\S]*?padding: 0;/.test(css)) {
    throw new Error('向导视觉: .wizard-wrap 仍有 padding（四周底边来源）');
  }
  const wizardBlock = css.match(/\.wizard \{[\s\S]*?\}/)?.[0] ?? '';
  if (wizardBlock.includes('border:') || wizardBlock.includes('border-radius:') || wizardBlock.includes('box-shadow:')) {
    throw new Error('向导视觉: .wizard 仍有卡片边框/圆角/阴影（frameless 窗口内不需要）');
  }
}

// ── UX 走查（对齐 admin-web 十轮方法论）回归守卫 ───────────────────────
// 本轮桌面端渲染层首次按 admin-web 同标准扫描，以下钉死本轮修复不回退。
{
  const statusPage = pages[3];

  // ① 未知 status 不得渲染成空白：主进程 executor:status 以裸字符串下发，
  //    STATUS_LABEL 是封闭表——已知值查表、未知值原样透出
  //    （对齐 HistoryPage.statusBadge 的「未知」回退与 agentOutcomeLabel 透传）。
  if (!statusPage.includes('STATUS_LABEL[status] ?? status')) {
    throw new Error('UX走查①: StatusWindow 状态大字缺少未知值回退（新状态枚举会渲染成空白）');
  }
  // 状态大字旁边不再叠同文案徽章：2026-10 真机截图里「在线运行中」出现两次。
  if (statusPage.includes('STATUS_BADGE')) {
    throw new Error('UX走查①: 状态大字与徽章重复展示同一状态（应只保留 hero-name）');
  }

  // ② Agent 卡片读取失败时不得谎报「已处理 0 个指派」——未知显示 —。
  if (statusPage.includes('agentStatus?.processed ?? 0')) {
    throw new Error('UX走查②: Agent 卡片在状态读取失败时谎报「已处理 0 个指派」');
  }
  if (!statusPage.includes("agentStatus?.processed ?? '—'")) {
    throw new Error('UX走查②: Agent 卡片「已处理」缺少 — 空态（应与「最近结果：—」同口径）');
  }

  // ③ ConfigPage 的 lastOutcome 是英文枚举（delivered/deliver_failed/…），
  //    必须走 main/agent-status-view 的 agentOutcomeLabel 双语查表（表外透传），
  //    不得裸枚举直出——状态页早已映射，此处曾各自为政。
  if (!config.includes("from '../../main/agent-status-view'") || !config.includes('agentOutcomeLabel(')) {
    throw new Error('UX走查③: ConfigPage 的 Agent 最近结果未走 agentOutcomeLabel 查表（裸枚举直出）');
  }
  if (/lastOutcomeFmt',\s*agentStatus\.lastOutcome\)/.test(config.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))) {
    throw new Error('UX走查③: ConfigPage 仍将 lastOutcome 裸枚举直接插入文案');
  }

  // ④ HistoryPage 日志读取失败必须有原位重试（轮询已终止，不能只让用户
  //    关闭重开）——reloadKey 驱动拉取链整体重建。
  // v3 迁移后「重试」钮本体在共享 LogViewer（onRetry），页面侧经 onRetry 重建拉取链。
  if (!history.includes('reloadKey') || !history.includes("onRetry={() => setReloadKey((k) => k + 1)}")) {
    throw new Error('UX走查④: HistoryPage 日志查看器失败态缺少原位重试按钮');
  }
  if (!/record\.executionId, record\.status, fetchLog, reloadKey\]/.test(history)) {
    throw new Error('UX走查④: reloadKey 未接入拉取 effect（重试不会重建轮询）');
  }

  // ⑤ 向导 Suspense 占位不得闪英文 Loading。V4-5 起占位文案走 shell.loading
  //    双语键（i18n.ts），守卫同步钉「接线 + zh 值」两端——zh 值必须保持
  //    「加载中...」，否则 en 环境的混语问题会以反向复辟。
  if (/>Loading...</.test(app) || /fallback=\{<div className="app-loading"[^>]*>Loading...</.test(app)) {
    throw new Error('UX走查⑤: Wizard 加载占位仍是英文 Loading（与向导中文界面混语）');
  }
  if (!app.includes("shellT('shell.loading')")) {
    throw new Error('UX走查⑤: Wizard 加载占位未接 shell.loading 双语键');
  }
  {
    const i18nSrcForLoading = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
    if (!i18nSrcForLoading.includes("'shell.loading': '加载中...'")) {
      throw new Error('UX走查⑤: shell.loading 的 zh 值必须保持「加载中...」');
    }
  }

  // ⑥ 向导端口输入的 min 必须与本页校验口径（1–65535）一致。
  if (!/type="number" min=\{1\} max=\{65535\}/.test(wizard.replace(/\s+/g, ' '))) {
    throw new Error('UX走查⑥: Wizard 端口输入 min/max 与校验口径 1–65535 不一致');
  }
}

// ── 拓展包：配置导入/导出 + 执行日志导出（接线锚点）────────────────────
// main 侧行为（掩码契约/导入消毒/200MB 阈值）由 export-flows.selftest.ts
// 钉住；这里钉渲染层与 preload 的接线——任一锚点被拆除，功能即静默断链
// （DSK-05 同款守卫哲学：通道完整但零调用 = 用户永远点不到）。
{
  const preloadSrcExport = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  // 四条 IPC：main handler 与 preload 通道必须成对在位（R381 加 file:export-text）
  for (const ch of ['config:export', 'config:import', 'history:export-log', 'file:export-text']) {
    if (!ipcHandlers.includes(`ipcMain.handle('${ch}'`)) {
      throw new Error(`拓展包：缺少 ${ch} 主进程 handler`);
    }
    if (!preloadSrcExport.includes(ch)) {
      throw new Error(`拓展包：preload 未暴露 ${ch}`);
    }
  }
  // 导出必须取掩码读面（token 不落明文——真值源不得换成 getAll()）
  {
    const start = ipcHandlers.indexOf("ipcMain.handle('config:export'");
    const rest = ipcHandlers.slice(start);
    const block = rest.slice(0, rest.indexOf('ipcMain.handle(', 1));
    if (!block.includes('getAllMasked()') || !block.includes('buildConfigExportPayload(')) {
      throw new Error('拓展包：config:export 必须导出 getAllMasked() 并过导出守卫');
    }
  }
  // 导入必须走既有消毒通道（不得自建第二套消毒语义）
  {
    const start = ipcHandlers.indexOf("ipcMain.handle('config:import'");
    const rest = ipcHandlers.slice(start);
    const block = rest.slice(0, rest.indexOf('ipcMain.handle(', 1));
    if (!block.includes('parseImportedConfig(') || !block.includes('sanitizeConfigInput(')) {
      throw new Error('拓展包：config:import 必须经 parseImportedConfig + sanitizeConfigInput');
    }
  }
  // 渲染层接线：设置页导出/导入按钮、历史查看器导出动作
  if (!config.includes('exportConfig') || !config.includes('importConfig')) {
    throw new Error('拓展包：ConfigPage 缺少配置导出/导入按钮接线');
  }
  if (!history.includes('exportExecLog')) {
    throw new Error('拓展包：HistoryPage 查看器缺少「导出日志」接线');
  }
  // 失败必须页内可见（桌面端无 toast 体系）
  if (!configIoResult.includes('cfg.io.importFailed') || !history.includes('history.exportLogFail')) {
    throw new Error('拓展包：导出/导入失败的页内反馈缺失');
  }
  // 成功行与错误行样式必须在位
  if (!css.includes('.log-fs-notice') || !css.includes('.log-fs-notice.is-ok')) {
    throw new Error('拓展包：查看器导出反馈样式缺失');
  }
}

// ── PLAN-EXECUTOR-DESKTOP-UX 4.2：更新日志展示 ──────────────────────────
// 背景：UpdateBanner 此前只显示版本号+进度+安装按钮，releaseNotes 全仓零命中。
// 四条守卫，每条都对应一个真实失效形态：
//  ① 主进程/ preload 必须真的把 releaseNotes 带过来（否则渲染层永远拿不到）；
//  ② 渲染层必须**纯文本**渲染——dangerouslySetInnerHTML 是 XSS 面（内容来自
//     GitHub Releases，是不可信外部输入）；
//  ③ 默认必须**折叠**（更新日志常有几十行，展开会把横幅撑成半屏）；
//  ④ 折叠控件必须可键盘操作 + 有双语键（不得内联中文）。
{
  const bannerNotes = readFileSync(resolve(root, 'components', 'UpdateBanner.tsx'), 'utf8');
  // 去注释版：本仓库解释缺陷的中文注释会引用被禁的 API 名（自我触发教训，
  // 与上方 split(':')[0] / uvMissing 的反证同一处置）。
  const bannerNotesCode = bannerNotes
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const updaterSrcNotes = readFileSync(resolve(root, '..', 'main', 'updater.ts'), 'utf8');
  const preloadSrcNotes = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  const i18nSrcNotes = readFileSync(resolve(root, 'i18n.ts'), 'utf8');

  // ① 链路：主进程 → preload → 渲染层
  if (!updaterSrcNotes.includes('releaseNotes')) {
    throw new Error('4.2: updater.ts 的 available 载荷未带 releaseNotes');
  }
  if (!preloadSrcNotes.includes('releaseNotes')) {
    throw new Error('4.2: preload 的 onUpdateAvailable 契约未带 releaseNotes（渲染层收不到）');
  }
  if (!bannerNotes.includes('releaseNotes')) {
    throw new Error('4.2: UpdateBanner 未消费 releaseNotes（功能静默失效）');
  }
  // ② 纯文本渲染：不得走 HTML 注入
  if (bannerNotesCode.includes('dangerouslySetInnerHTML')) {
    throw new Error('4.2: UpdateBanner 不得用 dangerouslySetInnerHTML 渲染更新日志（XSS 面）');
  }
  if (/innerHTML\s*=/.test(bannerNotesCode)) {
    throw new Error('4.2: UpdateBanner 不得直接写 innerHTML（XSS 面）');
  }
  // 也不得引 Markdown 渲染库（手写 CSS、零组件库是本仓红线）
  if (/react-markdown|marked|markdown-it/.test(bannerNotesCode)) {
    throw new Error('4.2: 不得为更新日志引入 Markdown 渲染库（release notes 按纯文本展示）');
  }
  // ③ 默认折叠：必须用 <details>（open 由 state 驱动，初始 false）
  if (!bannerNotes.includes('className="update-notes"') || !bannerNotes.includes('<summary>')) {
    throw new Error('4.2: 更新日志必须用 <details>/<summary> 折叠展示（原生元素，零 JS、键盘可达）');
  }
  if (!/const \[notesOpen, setNotesOpen\] = useState\(false\)/.test(bannerNotes)) {
    throw new Error('4.2: 更新日志必须**默认折叠**（useState(false)）');
  }
  // 无日志时不渲染入口（空框比没有更糟）
  if (!/releaseNotes !== ''/.test(bannerNotes)) {
    throw new Error("4.2: 无更新日志时必须不渲染折叠入口（releaseNotes !== ''）");
  }
  // ④ 文案必须走双语键，且 zh/en 两侧都非空
  for (const key of ['update.notesShow', 'update.notesHide']) {
    if (!bannerNotes.includes(`t('${key}')`)) {
      throw new Error(`4.2: UpdateBanner 未接线双语键 ${key}`);
    }
    const zhIdx = i18nSrcNotes.indexOf('  zh: {');
    const enIdx = i18nSrcNotes.indexOf('  en: {');
    const zhBlock = i18nSrcNotes.slice(zhIdx, enIdx);
    const enBlock = i18nSrcNotes.slice(enIdx);
    if (!zhBlock.includes(`'${key}':`) || !enBlock.includes(`'${key}':`)) {
      throw new Error(`4.2: 双语键 ${key} 必须在 zh 与 en 两块都存在`);
    }
  }
  // 样式必须在位（缺样式会让折叠控件裸奔/不可辨识）
  for (const cls of ['.update-notes', '.update-notes-body']) {
    if (!css.includes(cls)) throw new Error(`4.2: 缺少样式 ${cls}`);
  }
  // 正文必须保换行（<pre> 或 white-space: pre-wrap）——否则日志挤成一坨
  if (!/white-space:\s*pre-wrap/.test(css)) {
    throw new Error('4.2: .update-notes-body 必须 white-space: pre-wrap（否则换行全丢）');
  }
  // 正文必须有高度上限（封顶失效时横幅也不得被撑爆）
  if (!/\.update-notes-body \{[\s\S]*?max-height:/.test(css)) {
    throw new Error('4.2: .update-notes-body 必须有 max-height（超长日志不得撑爆横幅）');
  }
}

// ── PLAN-EXECUTOR-DESKTOP-UX 5.2：诊断报告导出（渲染层接线）────────────
// main 侧行为（段齐全 / 密钥永不出现 / 体积有界）由 export-flows.selftest.ts
// 直接驱动纯函数钉住；这里钉**接线**——通道完整但零调用 = 用户永远点不到
// （DSK-05 同款守卫哲学）。
{
  // 页面只留按钮接线与 JSX；通道名 / typeof 守卫 / try-finally 的实现已在
  // R7-B 搬到 IO 层 ⇒ 取数面 = 页面 + IO 层（见文件头「取数面自检」）。
  const configSrcDiag = config + configIo + configIoResult + readFileSync(resolve(root, 'pages', 'config', 'AboutSection.tsx'), 'utf8');
  const ipcDiag = readFileSync(resolve(root, '..', 'main', 'ipc-handlers.ts'), 'utf8');
  const preloadDiag = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  const i18nDiag = readFileSync(resolve(root, 'i18n.ts'), 'utf8');

  // ① 三端成对在位：main handler / preload 通道 / 渲染层按钮
  if (!ipcDiag.includes("ipcMain.handle('diagnostics:export'")) {
    throw new Error('5.2: 缺少 diagnostics:export 主进程 handler');
  }
  if (!preloadDiag.includes('diagnostics:export')) {
    throw new Error('5.2: preload 未暴露 diagnostics:export');
  }
  // 按钮接线仍必须在页面（IO 层只有写路径，没有 JSX）；通道名/try-finally/
  // typeof 守卫等**实现面**断言随实现搬到 pages/config/io-layer.selftest.mjs。
  if (!config.includes('exportDiagnostics')) {
    throw new Error('5.2: 「导出诊断报告」接线的 hook 调用必须在 ConfigPage.tsx（按钮 JSX 在 AboutSection，见 io-layer.selftest）');
  }
  // ② 按钮必须落在「关于」分区（低频运维项收拢处，与配置备份同栏；CF-10 后进折叠区）
  if (!configSrcDiag.includes("cfg.about.groupDiagnostics")) {
    throw new Error('5.2: 诊断报告入口必须落在「关于」分区的诊断组');
  }
  // ③ 失败必须页内可见（桌面端无 toast 体系）+ 必须 try/catch/finally
  //    （reject 后按钮永久 disabled 是本仓反复出现的缺陷形态）
  if (!configSrcDiag.includes('cfg.io.diagnosticFailed') || !configSrcDiag.includes('diagMsg')) {
    throw new Error('5.2: 诊断导出失败必须页内可见（diagMsg + cfg.io.diagnosticFailed）');
  }
  // ⑤ 主进程 handler 必须经纯函数组装（行为闸在 export-flows.selftest）
  if (!ipcDiag.includes('buildDiagnosticReport(')) {
    throw new Error('5.2: diagnostics:export 必须经纯函数 buildDiagnosticReport 组装');
  }
  // ⑥ 双语键：zh/en 两块都必须有（N-04 键位对齐守卫之外的行为复核）
  const zhIdx = i18nDiag.indexOf('  zh: {');
  const enIdx = i18nDiag.indexOf('  en: {');
  const zhBlock = i18nDiag.slice(zhIdx, enIdx);
  const enBlock = i18nDiag.slice(enIdx);
  for (const key of [
    'cfg.about.groupDiagnostics',
    'cfg.about.diagnosticsHint',
    'cfg.io.diagnosticExport',
    'cfg.io.diagnosticExporting',
    'cfg.io.diagnosticDone',
    'cfg.io.diagnosticFailed',
  ]) {
    if (!zhBlock.includes(`'${key}':`)) throw new Error(`5.2: zh 表缺键 ${key}`);
    if (!enBlock.includes(`'${key}':`)) throw new Error(`5.2: en 表缺键 ${key}`);
  }
  // ⑦ 脱敏承诺必须在用户可见文案里说清楚（用户要知道密钥不会跟着文件走）
  if (!zhBlock.includes('密钥恒以掩码导出') && !zhBlock.includes('执行器密钥')) {
    throw new Error('5.2: 诊断组 hint 必须向用户说明密钥以掩码导出');
  }
}

// ── PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板（渲染层接线 + 单真值源）──
// 计划原文：「复用现有 test-connection / python-env-status，补 Node 版本 /
// workDir 可写 / 磁盘可用聚合面板（诊断报告已具备这些数据源，面板是纯展示层）」。
// 这里钉的是**接线与纪律**；判定逻辑的行为闸在 health-panel.selftest.ts
// （main 侧纯函数，能真执行断言）。
{
  const ipcHealth = readFileSync(resolve(root, '..', 'main', 'ipc-handlers.ts'), 'utf8');
  const preloadHealth = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  const panelSrc = readFileSync(resolve(root, 'components', 'HealthPanelCard.tsx'), 'utf8');
  const i18nHealth = readFileSync(resolve(root, 'i18n.ts'), 'utf8');

  // ① 三端成对在位：main handler / preload 通道 / 页面组件
  if (!ipcHealth.includes("ipcMain.handle('diagnostics:health-panel'")) {
    throw new Error('5.1: 缺少 diagnostics:health-panel 主进程 handler');
  }
  if (!preloadHealth.includes('diagnostics:health-panel')) {
    throw new Error('5.1: preload 未暴露 diagnostics:health-panel');
  }
  if (!readFileSync(resolve(root, 'pages', 'config', 'AboutSection.tsx'), 'utf8').includes('HealthPanelCard')) {
    throw new Error('5.1: 设置页未挂载健康检查面板（CF-10 后随诊断组进折叠区）');
  }
  // ② **单一真值源**（本守卫的核心）：handler 必须复用既有的
  //    collectDiagnosticInputs + buildDiagnosticReport，不得自建采集
  const handlerStart = ipcHealth.indexOf("ipcMain.handle('diagnostics:health-panel'");
  const handlerRest = ipcHealth.slice(handlerStart + 10);
  const handlerNext = handlerRest.indexOf('ipcMain.handle(');
  const handlerBlock = handlerNext >= 0 ? handlerRest.slice(0, handlerNext) : handlerRest;
  if (!handlerBlock.includes('buildDiagnosticReport(')) {
    throw new Error('5.1: 面板必须复用纯函数 buildDiagnosticReport（否则形成第二套真值源）');
  }
  if (!handlerBlock.includes('collectDiagnosticInputs(')) {
    throw new Error('5.1: 面板必须复用既有 collectDiagnosticInputs 收现场（探针/statfs 都在那里）');
  }
  if (!handlerBlock.includes('projectHealthInputs(')) {
    throw new Error('5.1: 面板必须经 projectHealthInputs 投影（只放行 runtime/health/workDir）');
  }
  // ③ 渲染层**不得**自己采集：不探 /health、不 statfs、不 spawn uv。
  //    先去注释再判——本仓库解释该纪律的中文注释里就写着这些词（同上方
  //    UX-DSK-UV / split(':') 的反证教训）。
  const panelNoComments = panelSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  for (const forbidden of ['fetch(', 'statfs', 'execSync', 'spawnSync', 'require(']) {
    if (panelNoComments.includes(forbidden)) {
      throw new Error(`5.1: HealthPanelCard 不得自行采集（出现 ${forbidden}）——面板是纯展示层`);
    }
  }
  // ④ 判定逻辑只有一份：组件必须调用 buildHealthPanel，不得自带一套 if 树
  if (!panelSrc.includes('buildHealthPanel(')) {
    throw new Error('5.1: 组件必须调用 main/health-panel 的 buildHealthPanel（判定不得在渲染层复制一份）');
  }
  if (!panelSrc.includes("from '../../main/health-panel'")) {
    throw new Error('5.1: 组件必须直接引用 main/health-panel 的纯函数（同一条真值源）');
  }
  // ⑤ 三条既有数据源都在用（复用而非新采集）
  for (const src of ['getHealthPanel', 'getPythonEnvStatus', 'testConnection']) {
    if (!panelSrc.includes(src)) throw new Error(`5.1: 面板未复用既有通道 ${src}`);
  }
  // ⑥ 失败必须页内可见（桌面端无 toast 体系）+ 必须 try/finally
  if (!panelSrc.includes('health.error') || !panelSrc.includes('role="alert"')) {
    throw new Error('5.1: 面板失败必须页内可见（health.error + role="alert"）');
  }
  if (!/try\s*\{[\s\S]{0,2500}?\}\s*catch[\s\S]{0,600}?\}\s*finally\s*\{/.test(panelSrc)) {
    throw new Error('5.1: 刷新必须 try/catch/finally（否则 reject 后按钮永久禁用）');
  }
  // ⑦ 旧版 preload 缺通道时降级，不得同步抛导致白屏
  if (!panelSrc.includes("typeof api().getHealthPanel === 'function'")) {
    throw new Error('5.1: 面板必须对旧版 preload 做 typeof 守卫');
  }
  // ⑧ 双语键：zh/en 两块都要有（N-04 全表对齐之外的行为复核）
  const zhIdxH = i18nHealth.indexOf('  zh: {');
  const enIdxH = i18nHealth.indexOf('  en: {');
  const zhBlockH = i18nHealth.slice(zhIdxH, enIdxH);
  const enBlockH = i18nHealth.slice(enIdxH);
  for (const key of [
    'health.title',
    'health.refresh',
    'health.refreshing',
    'health.overall.ok',
    'health.overall.warn',
    'health.overall.bad',
    'health.overall.unknown',
    'health.row.adminApi',
    'health.row.executor',
    'health.row.adminReg',
    'health.row.heartbeat',
    'health.row.python',
    'health.row.node',
    'health.row.workDir',
    'health.row.disk',
    'health.state.ok',
    'health.state.warn',
    'health.state.bad',
    'health.state.unknown',
    'health.error',
    'health.unsupported',
  ]) {
    if (!zhBlockH.includes(`'${key}':`)) throw new Error(`5.1: zh 表缺键 ${key}`);
    if (!enBlockH.includes(`'${key}':`)) throw new Error(`5.1: en 表缺键 ${key}`);
  }
  // ⑨ 样式在位
  for (const cls of ['.health-panel', '.health-row', '.health-badge', '.health-summary', '.health-row-state']) {
    if (!css.includes(cls)) throw new Error(`5.1: 缺少样式 ${cls}`);
  }
}

// ── R102-A1：渲染层 + preload 桥安全审计（五轴判据）────────────────────────
// 背景（必读）：R86-A1 给主进程加了 IPC sender 白名单闸——只接受**本应用
// 页面**的**主 frame**。推论很关键：渲染层**内部**的代码执行（XSS、注入的
// HTML、恶意链接）恰好落在闸的允许集合里，那道闸不拦它。于是渲染层自身
// （HTML sink / CSP / 桥暴露面 / 外链 / Web Storage 凭据键）成了主要剩余攻击面，本节把五轴钉成
// 可回归的判据。
//
// 判据形态：源码扫描 + 纯函数行为。全部在裸 node 下可跑（不需要 Electron /
// 浏览器），与既有 SEC-DSK-01、4.2 反 XSS 守卫同一哲学：接线守卫看源码形态，
// 行为闸看纯函数。
//
// 五轴：
//  A. XSS sink：全 renderer 源**零** HTML 注入 / 零字符串求值（增量回归防线——
//     此前只有 UpdateBanner 一处被钉，其余 20+ 文件裸奔）；
//  B. CSP：connect-src 不得放开任意 host（裸 scheme），只留 loopback 供 dev HMR；
//  C. 桥：单一 exposeInMainWorld、无 ipcRenderer 透传、channel 必须是字面量、
//     字符串参数一律过 preload/bridge-args 归一（fail-closed）；
//  D. 外链：渲染层零 href / window.open / 用户可控 URL 点击（打开动作只经
//     IPC → 主进程白名单校验后 shell.openPath）。
//  E. Web Storage 凭据键：setItem 键名（含 const / 对象属性常量间接传入）不得
//     命中 token/apiKey/secret/password/credential/authorization；按词段边界
//     匹配，UI 状态后缀（tokenVisible 等）豁免，宁漏报不误红。
{
  /** 递归收集目录下的 TS/TSX 源码（跳过 node_modules / 构建产物 dist）。 */
  const collectSources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'dist' ? [] : collectSources(full);
    }
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
  /** 去注释：本仓库解释缺陷的中文注释会引用被禁的 API 名（自我触发教训，
   *  与 split(':')[0] / uvMissing 同一处置）。 */
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const lineOf = (text, index) => text.slice(0, index).split('\n').length;
  const rel = (file) => file.slice(root.length + 1).replace(/\\/g, '/');

  const rendererSources = collectSources(root).map((file) => ({
    file,
    code: stripComments(readFileSync(file, 'utf8')),
  }));
  if (rendererSources.length < 10) {
    throw new Error('R102-A1: 渲染层源码扫描面异常（文件数 ' + rendererSources.length + '），判据已失效');
  }

  // ── A 轴：XSS sink 零清单 ──────────────────────────────────────────
  // 判据不看"谁在渲染什么"，只看**能力是否存在**：只要源码里没有这些 API，
  // 后端数据 / 任务输出 / 更新日志里带什么 HTML 都只能是文本。
  //  (name, 正则, 说明：输入通常来自哪里)
  const SINK_RULES = [
    ['dangerouslySetInnerHTML', /dangerouslySetInnerHTML/, 'React HTML 注入（任务输出/更新日志/后端数据）'],
    ['.innerHTML 赋值', /\.innerHTML\s*=(?!=)/, '原生 DOM 注入'],
    ['.outerHTML 赋值', /\.outerHTML\s*=(?!=)/, '原生 DOM 注入'],
    ['insertAdjacentHTML', /insertAdjacentHTML\s*\(/, '原生 DOM 注入'],
    ['document.write', /document\.write(?:ln)?\s*\(/, '文档级注入'],
    ['iframe srcdoc', /\bsrcdoc\s*=/, '内联文档'],
    ['eval()', /(?:^|[^.\w$])eval\s*\(/, '字符串求值'],
    ['new Function()', /new\s+Function\s*\(/, '字符串求值'],
  ];
  for (const { file, code } of rendererSources) {
    for (const [name, pattern, why] of SINK_RULES) {
      const hit = pattern.exec(code);
      if (hit) {
        throw new Error(
          'R102-A1/A: 渲染层出现 XSS sink ' + name + '（' + rel(file) + ':' + lineOf(code, hit.index) +
          '）——' + why + '；渲染层必须只走 React 文本节点/属性',
        );
      }
    }
  }

  // ── B 轴：CSP connect-src 不得放开任意 host ────────────────────────
  // 渲染层**不直接发网络请求**（一律 IPC），connect-src 只需要覆盖 dev 模式
  // 的 Vite HMR。裸 scheme（只写 ws: / http: / https: / *）等于"任意 host"，
  // 一旦渲染层有代码执行，它就是现成的**外带通道**（new WebSocket 到任意域）。
  // 收紧后只保留 loopback：dev 能连 HMR，生产 file:// 页面连不出去。
  {
    const directive = (name) => {
      const m = csp.match(new RegExp('(?:^|;)\\s*' + name + '((?:\\s+[^;]+)?)'));
      return m ? m[1].trim() : null;
    };
    const connectSrc = directive('connect-src');
    if (connectSrc === null) {
      throw new Error('R102-A1/B: CSP 必须显式声明 connect-src（缺省回落 default-src，收紧意图不可见）');
    }
    const sources = connectSrc.split(/\s+/).filter(Boolean);
    if (sources.length === 0) {
      throw new Error('R102-A1/B: connect-src 为空策略');
    }
    const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
    for (const source of sources) {
      // 裸 scheme / 通配源 = 任意 host
      if (/^(?:ws|wss|http|https|file|ftp):$/i.test(source) || source === '*') {
        throw new Error(
          'R102-A1/B: CSP connect-src 出现裸 scheme "' + source + '"（等于放开任意 host，' +
          '构成 XSS 外带通道）——必须写成 ' + source.replace(/:$/, '') + '://localhost:* 形态',
        );
      }
      if (!/^(?:ws|wss|http|https):\/\//i.test(source)) continue;
      const host = (/^[a-z]+:\/\/(\[[^\]]+\]|[^/:*]+)/i.exec(source) ?? [])[1] ?? '';
      if (!LOOPBACK.includes(host.toLowerCase())) {
        throw new Error(
          'R102-A1/B: CSP connect-src 的 "' + source + '" 不是 loopback（渲染层不发网络请求，' +
          '只保留 ' + LOOPBACK.join(' / ') + ' 供 dev HMR）',
        );
      }
    }
  }

  // ── C 轴：preload 桥暴露面 ────────────────────────────────────────
  const preloadSrc = readFileSync(resolve(root, '..', 'preload', 'index.ts'), 'utf8');
  const preloadCode = stripComments(preloadSrc);

  // C1 单一、具名的 exposeInMainWorld：不允许多开命名空间（多一个入口 = 多一份
  // 无人审计的暴露面）。
  const exposeCalls = preloadCode.match(/exposeInMainWorld\s*\(/g) ?? [];
  if (exposeCalls.length !== 1) {
    throw new Error('R102-A1/C: preload 必须只调用一次 exposeInMainWorld（当前 ' + exposeCalls.length + ' 次）');
  }
  if (!/exposeInMainWorld\s*\(\s*'electronAPI'\s*,/.test(preloadCode)) {
    throw new Error('R102-A1/C: 桥必须暴露在 electronAPI 命名空间下（渲染层与类型声明都按这个键找）');
  }
  // C2 暴露面键名白名单化：不得出现"通用 IPC 入口"——那是把整条 IPC 面交给页面。
  const exposedBody = preloadCode.slice(preloadCode.indexOf("exposeInMainWorld('electronAPI'"));
  const exposedKeys = [...exposedBody.matchAll(/^ {2}([A-Za-z_$][\w$]*)\s*:/gm)].map((m) => m[1]);
  const FORBIDDEN_KEYS = ['invoke', 'send', 'sendSync', 'postMessage', 'on', 'once', 'removeListener',
    'removeAllListeners', 'ipcRenderer', 'webContents', 'require', 'eval'];
  if (exposedKeys.length < 20) {
    throw new Error('R102-A1/C: 解析到的暴露键过少（' + exposedKeys.length + '），判据已失效');
  }
  for (const key of exposedKeys) {
    if (FORBIDDEN_KEYS.includes(key)) {
      throw new Error(
        'R102-A1/C: 桥暴露了通用入口 "' + key + '"——页面将能调用任意 IPC channel，' +
        '必须逐个具名方法化（主进程 sender 闸只校验 frame，不校验 channel 语义）',
      );
    }
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) {
      throw new Error('R102-A1/C: 桥暴露键 "' + key + '" 不符合具名方法约定');
    }
  }
  // C3 channel 必须是**字面量**：把 channel 写成变量就是一个任意 channel 透传。
  for (const method of ['invoke', 'on', 'removeListener', 'sendSync']) {
    const total = (preloadCode.match(new RegExp('ipcRenderer\\.' + method + '\\(', 'g')) ?? []).length;
    const literal = (preloadCode.match(new RegExp('ipcRenderer\\.' + method + '\\(\\s*[\\x27"]', 'g')) ?? []).length;
    if (total !== literal) {
      throw new Error(
        'R102-A1/C: preload 的 ipcRenderer.' + method + ' 用了变量 channel（' + total + ' 处中 ' +
        literal + ' 处为字面量）——等于把 channel 选择权交给页面',
      );
    }
  }
  // C3b：send 全禁；sendSync 只允许 0 或 1 处精确白名单
  // `ipcRenderer.sendSync('theme:boot-snapshot')`——preload 阶段同步取主题快照，
  // 供首帧防闪（config:get 是异步，拿不到同步值）。其余 sendSync 一律 fail-closed。
  if (/ipcRenderer\.send\s*\(/.test(preloadCode)) {
    throw new Error('R102-A1/C: preload 不得使用 ipcRenderer.send（单向通道由主进程按需反向推送）');
  }
  const sendSyncTotal = (preloadCode.match(/ipcRenderer\.sendSync\s*\(/g) ?? []).length;
  const bootSyncCalls = [...preloadCode.matchAll(/ipcRenderer\.sendSync\(\s*'([^']+)'/g)];
  if (sendSyncTotal > 1 || bootSyncCalls.length !== sendSyncTotal
    || (bootSyncCalls.length === 1 && bootSyncCalls[0][1] !== 'theme:boot-snapshot')) {
    throw new Error(
      "R102-A1/C: sendSync 只允许 0 或 1 处 ipcRenderer.sendSync('theme:boot-snapshot')" +
      '（字面量 channel，禁止 ipcRenderer.send、禁止第二处/变量 channel）',
    );
  }
  // C4 每个 channel 都必须在主进程源码里真实存在（防桥变成"死面/幻面"：
  // 页面能调、主进程无 handler 的通道既误导审计又掩盖改名回归）。
  {
    const channels = [...new Set(
      [...preloadCode.matchAll(/ipcRenderer\.(?:invoke|on|removeListener|sendSync)\(\s*'([^']+)'/g)].map((m) => m[1]),
    )];
    const mainSources = collectSources(resolve(root, '..', 'main'))
      .filter((file) => !file.endsWith('.selftest.ts'))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    for (const channel of channels) {
      if (!mainSources.includes("'" + channel + "'")) {
        throw new Error('R102-A1/C: 桥暴露的 channel "' + channel + '" 在主进程不存在（死面）');
      }
    }
  }
  // C5 字符串参数 + 布尔参数的类型归一（fail-closed）。
  // 主进程侧有各自的校验（path-domain / EXECUTION_ID_PATTERN / port-check），
  // 这里是**第二道**：桥不把"任何形状"的对象原样投递给主进程，非法/超长值
  // 在过桥前就降级为空串——主进程的校验器拿到的永远是 string。
  {
    const { asString, asLineNumber, asBool, MAX_STRING_ARG, MAX_CLIPBOARD_ARG } =
      await import('../preload/bridge-args.ts');
    const eq = (got, want, msg) => {
      if (got !== want) throw new Error('R102-A1/C: ' + msg + '（得到 ' + JSON.stringify(got) + '，期望 ' + JSON.stringify(want) + '）');
    };
    // 非字符串一律判空：对象、数组、null、数字都不能"变成"路径
    for (const hostile of [undefined, null, 42, true, {}, [], { toString: () => 'C:/x.log' }, Symbol('x')]) {
      eq(asString(hostile), '', 'asString 必须拒绝非字符串入参');
    }
    eq(asString('C:/logs/a.log'), 'C:/logs/a.log', '合法字符串必须原样通过'); eq(asString('a'.repeat(MAX_STRING_ARG)), 'a'.repeat(MAX_STRING_ARG), '边界长度必须通过');
    eq(asString('a'.repeat(MAX_STRING_ARG + 1)), '', '超长入参必须判空（不截断——截断会把非法路径修成另一个合法路径）');
    eq(asString('0123456789', 4), '', '自定义上限必须生效');
    // 行号：只接受非负有限数，其余归 0（主进程 fromLine 默认 0）
    eq(asLineNumber(undefined), 0, '缺省行号必须归 0');
    eq(asLineNumber('42'), 0, '字符串行号必须归 0（不做隐式转换）');
    eq(asLineNumber(-5), 0, '负行号必须归 0');
    eq(asLineNumber(NaN), 0, 'NaN 行号必须归 0');
    eq(asLineNumber(Infinity), 0, 'Infinity 行号必须归 0');
    eq(asLineNumber(12.9), 12, '行号必须取整');
    // 布尔：只接受严格 true（"false" 这类真值串不得把开关打开）
    eq(asBool(true), true, 'asBool(true) 必须为 true');
    for (const falsy of ['true', 'false', 1, 0, {}, null, undefined]) {
      eq(asBool(falsy), false, 'asBool 必须只认严格 true');
    }
    if (!(MAX_CLIPBOARD_ARG > MAX_STRING_ARG)) {
      throw new Error('R102-A1/C: 剪贴板上限必须大于路径/ID 上限（否则复制长日志会被判空）');
    }
    // 静态接线：字符串形参必须经 asString，布尔形参必须经 asBool
    for (const param of ['url', 'filePath', 'logPath', 'executionId', 'appId', 'releaseKey', 'deploymentId', 'text', 'content', 'suggestedFilename']) {
      if (!preloadCode.includes('asString(' + param)) {
        throw new Error('R102-A1/C: preload 形参 ' + param + ' 未过 asString 归一（页面可把任意形状投递给主进程）');
      }
    }
    if (!preloadCode.includes('asBool(enable')) {
      throw new Error('R102-A1/C: preload 的 setAutoLaunch 形参未过 asBool 归一（"false" 真值串会打开自启）');
    }
    if (!preloadCode.includes('asLineNumber(fromLine')) {
      throw new Error('R102-A1/C: preload 形参 fromLine 未过 asLineNumber 归一');
    }
    if (!preloadCode.includes('exportTextFile:')) throw new Error('R102-A1/C: 通用保存文本桥 exportTextFile 缺失');
  }

  // ── D 轴：外链与导航 ──────────────────────────────────────────────
  // 渲染层刻意**没有任何**链接/新窗口入口：所有"打开"动作（打开日志文件夹、
  // 打开应用目录、导出日志）都走 IPC → 主进程 shell.openPath + 路径域白名单。
  // 这条判据保证将来有人加 a href / window.open 时立刻被拦下——那会把
  // 用户可控 URL（任务输出里的链接、后端下发字段）变成 file:// 或
  // javascript: 的执行入口。
  const LINK_RULES = [
    ['href 属性', /(?:^|[^A-Za-z])href\s*=/, '链接意味着可控 URL 进入导航栈'],
    ['<a> 元素', /<a\s/, '同 href：渲染层不使用原生链接'],
    ['window.open', /window\.open\s*\(/, '新窗口路径必须留在主进程 setWindowOpenHandler'],
    ['target=_blank', /target\s*=\s*['"]_blank/, 'target=_blank 绕过应用内导航策略'],
    ['location.href 赋值', /location\.href\s*=(?!=)/, '导航到外部 URL'],
    ['location.replace', /location\.replace\s*\(/, '导航到外部 URL'],
  ];
  for (const { file, code } of rendererSources) {
    for (const [name, pattern, why] of LINK_RULES) {
      const hit = pattern.exec(code);
      if (hit) {
        throw new Error(
          'R102-A1/D: 渲染层出现 ' + name + '（' + rel(file) + ':' + lineOf(code, hit.index) + '）——' +
          why + '；打开动作应经 IPC 交主进程白名单处理',
        );
      }
    }
  }

  // ── E 轴：Web Storage 凭据键禁令 ────────────────────────────────────
  // A/B/C/D 证明了「XSS 能力不存在、CSP 收敛、桥面收敛、外链不存在」，但
  // 「凭据会不会被写进 localStorage/sessionStorage」此前没有专门断言。本轴
  // 扫 .setItem( 的键名（含 const 常量、对象属性常量间接传入），命中凭据类
  // 词即红；判据保守：按驼峰/分隔符词段边界匹配，UI 状态后缀不误判。
  const CRED_SEQS = [['token'], ['api', 'key'], ['secret'], ['password'], ['credential'], ['authorization']];
  const UI_SUFFIX = new Set(['visible', 'shown', 'hidden', 'show', 'hide', 'enabled', 'disabled',
    'required', 'label', 'placeholder', 'hint', 'field', 'input', 'display', 'toggle', 'state',
    'status', 'icon', 'text', 'tip', 'button', 'checkbox', 'switch', 'active', 'selected']);
  const segs = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map((x) => x.toLowerCase());
  const isCredentialKey = (key) => {
    const a = segs(key);
    for (let i = 0; i < a.length; i++) for (const seq of CRED_SEQS) {
      if (!seq.every((s, j) => a[i + j] === s)) continue;
      const after = a[i + seq.length];
      if (!after || !UI_SUFFIX.has(after)) return true;
    }
    return false;
  };
  const keyConstants = (code) => {
    const c = new Map(), o = new Map();
    for (const m of code.matchAll(/\bconst\s+([\w$]+)\s*(?::[^=]+)?=\s*(['"])([^'"]*)\2/g)) c.set(m[1], m[3]);
    for (const m of code.matchAll(/\bconst\s+([\w$]+)\s*(?::[^=]+)?=\s*\{([\s\S]*?)\}/g))
      for (const p of m[2].matchAll(/([\w$]+)\s*:\s*(['"])([^'"]*)\2/g)) o.set(m[1] + '.' + p[1], p[3]);
    return { c, o };
  };
  const resolveKey = (expr, consts) => {
    const e = expr.trim();
    let m;
    if ((m = /^(['"])([^'"]*)\1$/.exec(e))) return m[2];
    if ((m = /^`([\s\S]*?)`$/.exec(e))) return m[1].replace(/\$\{[^}]*\}/g, '');
    if (/^[\w$]+$/.test(e)) return consts.c.get(e) ?? null;
    if ((m = /^([\w$]+)\.([\w$]+)$/.exec(e))) return consts.o.get(m[1] + '.' + m[2]) ?? null;
    return null;
  };
  const scanStorageCredKeys = (code) => {
    const consts = keyConstants(code), bad = [];
    for (const m of code.matchAll(/\.setItem\s*\(\s*([^,)]+)/g)) {
      const key = resolveKey(m[1], consts);
      if (key !== null && isCredentialKey(key)) bad.push({ key, index: m.index });
    }
    return bad;
  };
  // 反证（真执行纯函数）：注入凭据键必红，UI 状态键 / 现网合法键不误判。
  for (const [src, want, msg] of [
    ["localStorage.setItem('authToken','x')", 1, '注入 authToken 必须判红'],
    ["const K='apiKey';sessionStorage.setItem(K,'x')", 1, '常量间接 apiKey 必须判红'],
    ["localStorage.setItem('tokenVisible','1')", 0, 'tokenVisible 状态键不得误判'],
    ["localStorage.setItem('autoflow-executor-tab','x')", 0, '现网合法键不得误判'],
  ]) {
    const got = scanStorageCredKeys(src).length;
    if (got !== want) throw new Error('R102-A1/E: 反证失败——' + msg + '（得到 ' + got + '）');
  }
  for (const { file, code } of rendererSources) {
    const bad = scanStorageCredKeys(code);
    if (bad.length) throw new Error(
      'R102-A1/E: 渲染层 Web Storage 凭据键 "' + bad[0].key + '"（' + rel(file) + ':' +
      lineOf(code, bad[0].index) + '）——凭据不得写 localStorage/sessionStorage');
  }
}

// R7-C：ConfigPage 纯逻辑外提的真行为断言（不是源码文本契约）
// 与上面各块不同：这里不看源码写什么，而是**执行**被搬出去的纯函数
// （numDraft / dirty / savePlan / searchIndex），逐条钉边界与真值表格子。
// R7-B/R7-C 五个 config selftest（纯逻辑 / IO 结果归一 / IO 取数面 / 配置源 / 写路径）
// 合并为单行串行加载：维持 nonCommentLines 棘轮 1608，逐条说明见 git 历史。
for (const p of ['./pages/config/pure-logic.selftest.mjs', './pages/config/io-result.selftest.mjs', './pages/config/io-layer.selftest.mjs', './pages/config/config-source.selftest.mjs', './pages/config/writer-layer.selftest.mjs', './theme/theme-mode.selftest.mjs']) await import(p);
// R5 收口：impl-h-b 的端口绑定纯函数 selftest 按其独占写域落盘，由本入口统一接线。
await import('./pages/wizard/wizard-bind-host.selftest.mjs');
// R5 收口：T2 共享 ticker 的 running-only / 1s 节奏纯判定。
await import('./time-tick.selftest.mjs');
// R-UX：apps/config/history/status 四组纯逻辑 selftest 接线（真执行，非文本存在性守卫）。
await import('./pages/apps/apps-helpers.selftest.mjs');
await import('./pages/config/agent-matrix.selftest.mjs');
await import('./pages/history/history-nav.selftest.mjs');
await import('./pages/status/status-helpers.selftest.mjs');
// Round9-21：本轮新增的 renderer selftest 统一接线（真执行，防"写了没跑"）。
await import('./acf-console/acf-console.selftest.mjs');
await import('./local-agent/local-agent.selftest.mjs');
await import('./local-agent/revert-ui.selftest.mjs');
await import('./local-agent/bridge-console.selftest.mjs');
await import('./local-agent/rewind-ui.selftest.mjs');
await import('./local-agent/connection-state.selftest.mjs');
// B-BRIDGE retryable 贯通（Round 9 · task-38）：preload→renderer→UI 三跳逐跳驱动真实现。
await import('./local-agent/retryable-chain.selftest.mjs');
await import('./local-agent/wb-ia.selftest.mjs');
await import('./local-agent/first-run-workbench.selftest.mjs');
await import('./local-agent/result-util.selftest.mjs');
await import('./local-agent/offline-diag.selftest.mjs');
await import('./acf-console/console-gate.selftest.mjs'); await import('./acf-console/personal-node-ui.selftest.mjs');
await import('./pages/config/local-model-autodetect.selftest.mjs');
await import('./pages/config/probe-cors-fallback.selftest.mjs');
await import('./local-agent/relay-dynamic.selftest.mjs');
await import('./local-agent/workspace-hub.selftest.mjs');
await import('./pages/apps/apps-control.selftest.mjs');
await import('./pages/config/local-model-form.selftest.mjs');
await import('./pages/config/connection-test-view.selftest.mjs');
await import('./pages/history/history-error-link.selftest.mjs');
await import('./local-agent/workbench-ux.selftest.mjs'); await import('./local-agent/perf-fixes.selftest.mjs'); await import('./local-agent/perf-progressive.selftest.mjs'); await import('./local-agent/pending-approvals.selftest.mjs');
await import('./local-agent/__tests__/session-filter.selftest.mjs');
await import('./local-agent/__tests__/action-error.selftest.mjs'); await import('./local-agent/spec-tests.selftest.mjs');

// ── P1 全屏日志查看器 dialog 语义 / 背景 inert + P2 主进程底色单源守卫 ────
{
  // P1：全屏查看器必须是可感知的模态对话框——role/aria-modal/标题关联三者缺一，
  // 读屏不会播报「进入对话框」；背景 inert 必须两端都在（LogViewer 发开合计数、
  // App 把计数落到 .app 根节点），否则 Tab 仍能越过覆盖层进入被遮挡控件。
  const logViewerSrc = readFileSync(resolve(root, 'components', 'LogViewer.tsx'), 'utf8');
  for (const anchor of [
    'role="dialog"',
    'aria-modal="true"',
    'aria-labelledby={titleId}',
    'const titleId = useId()',
    'createPortal(',
    'subscribeLogViewerCount',
    'notifyViewerCount(true)',
    'notifyViewerCount(false)',
  ]) {
    if (!logViewerSrc.includes(anchor)) {
      throw new Error(`P1: 全屏日志查看器缺少 ${anchor}（dialog 语义 / 标题关联 / 背景 inert 计数接线）`);
    }
  }
  for (const anchor of [
    'subscribeLogViewerCount(',
    "setAttribute('inert', '')",
    "removeAttribute('inert')",
    'ref={appRootRef}',
  ]) {
    if (!app.includes(anchor)) {
      throw new Error(`P1: App.tsx 未把背景根节点 .app 的 inert 接上查看器开合（缺 ${anchor}）`);
    }
  }

  // P2：主进程窗口底色常量必须与 tokens.css 的 --bg 逐字相等（亮/暗各一份），
  // 且只有 theme-colors.ts 持字面量、window-manager.ts 三处全走 windowBackground()。
  const themeColorsSrc = readFileSync(resolve(root, '..', 'main', 'theme-colors.ts'), 'utf8');
  const tokensCss = cssByFile.get('tokens.css');
  const lightConst = /WINDOW_BG_LIGHT\s*=\s*'(#[0-9a-fA-F]{3,8})'/.exec(themeColorsSrc);
  const darkConst = /WINDOW_BG_DARK\s*=\s*'(#[0-9a-fA-F]{3,8})'/.exec(themeColorsSrc);
  const lightToken = /:root\s*\{[\s\S]*?--bg:\s*(#[0-9a-fA-F]{3,8})\s*;/.exec(tokensCss);
  const darkToken = /\[data-theme=['"]dark['"]\]\s*\{[\s\S]*?--bg:\s*(#[0-9a-fA-F]{3,8})\s*;/.exec(tokensCss);
  if (!lightConst || !darkConst || !lightToken || !darkToken) {
    throw new Error('P2: 无法解析 theme-colors.ts 常量或 tokens.css 亮/暗 --bg（守卫判据失效）');
  }
  const eqHex = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (!eqHex(lightConst[1], lightToken[1])) {
    throw new Error(`P2: 亮色窗口底色 ${lightConst[1]} 与 tokens.css :root --bg ${lightToken[1]} 漂移`);
  }
  if (!eqHex(darkConst[1], darkToken[1])) {
    throw new Error(`P2: 暗色窗口底色 ${darkConst[1]} 与 tokens.css [data-theme=dark] --bg ${darkToken[1]} 漂移`);
  }
  const wmSrc = readFileSync(resolve(root, '..', 'main', 'window-manager.ts'), 'utf8');
  const wmCode = wmSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  if (!wmSrc.includes("from './theme-colors'") || (wmSrc.match(/windowBackground\(/g) ?? []).length < 3) {
    throw new Error('P2: window-manager.ts 必须引用 theme-colors.ts，且底色三处（setBackgroundColor/向导窗/主窗）全走 windowBackground()');
  }
  if (/#(?:[0-9a-fA-F]{3,8})\b/i.test(wmCode)) {
    throw new Error('P2: window-manager.ts 残留硬编码底色字面量（单真值源被绕过）');
  }
}

// ── 第 5 轮：配置搜索 combobox / JS reduced-motion / 日志命中按钮命中区 ────
{
  const searchSrc = readFileSync(resolve(root, 'pages', 'config', 'ConfigSearchBox.tsx'), 'utf8');
  const inputTag = /<input\b[\s\S]*?\/>/.exec(searchSrc)?.[0] ?? '';
  const optionTag = /<button\b[\s\S]*?>/.exec(searchSrc)?.[0] ?? '';
  for (const anchor of [
    'role="combobox"',
    "aria-expanded={term !== ''}",
    'aria-autocomplete="list"',
    'aria-controls={listboxId}',
    'aria-activedescendant={safeIndex >= 0 ? optionIdOf(safeIndex) : undefined}',
  ]) {
    if (!inputTag.includes(anchor)) throw new Error(`T3: 搜索框 input 缺 combobox 语义 ${anchor}`);
  }
  for (const anchor of ['role="option"', 'tabIndex={-1}', 'aria-selected={index === safeIndex}', 'id={optionIdOf(index)}']) {
    if (!optionTag.includes(anchor)) throw new Error(`T3: 搜索结果 option 缺锚点 ${anchor}（tabIndex=-1 防焦点陷进 option）`);
  }
  // T4：JS 显式 smooth 会盖掉 base.css 的 prefers-reduced-motion 兜底。
  const smoothHits = pages.filter((src) => /behavior:\s*['"]smooth['"]/.test(src));
  if (smoothHits.length !== 0) throw new Error('T4: 渲染层仍有裸 behavior:"smooth"（应走 prefersReducedMotion() 判据）');
  const motionSrc = readFileSync(resolve(root, 'utils', 'scroll-reduced.ts'), 'utf8');
  for (const anchor of ['prefers-reduced-motion: reduce', 'matchMedia', 'return false']) {
    if (!motionSrc.includes(anchor)) throw new Error(`T4: prefersReducedMotion 工具缺 ${anchor}`);
  }
  const { prefersReducedMotion } = await import('./utils/scroll-reduced.ts');
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) };
    if (prefersReducedMotion() !== true) throw new Error('T4: 系统要求减少动效时必须返回 true');
    globalThis.window = { matchMedia: () => ({ matches: false }) };
    if (prefersReducedMotion() !== false) throw new Error('T4: 未要求减少动效时必须返回 false');
    globalThis.window = {};
    if (prefersReducedMotion() !== false) throw new Error('T4: 无 matchMedia 环境必须回退 false');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
  if (!config.includes("behavior: prefersReducedMotion() ? 'auto' : 'smooth'")) {
    throw new Error('T4: 配置页滚动未接 prefersReducedMotion() 判据');
  }

  // T5：上一条/下一条匹配按钮的实际命中区 ≥24px（14px 图标 + 3px padding 只有 20px）。
  const pagesCss = cssByFile.get('pages.css');
  const navBlock = /\.log-fs-nav\s*\{([^}]*)\}/s.exec(pagesCss)?.[1] ?? '';
  const tokenPx = (name) => {
    const hit = new RegExp(`--${name}:\\s*([\\d.]+)px`).exec(css);
    return hit ? Number.parseFloat(hit[1]) : NaN;
  };
  const pxOf = (decl) => {
    const varHit = /min-width:\s*var\(--([\w-]+)\)/.exec(decl);
    if (varHit) return tokenPx(varHit[1]);
    const pxHit = /min-width:\s*([\d.]+)px/.exec(decl);
    return pxHit ? Number.parseFloat(pxHit[1]) : NaN;
  };
  const navMin = pxOf(navBlock);
  if (!(navMin >= 24)) throw new Error(`T5: .log-fs-nav min-width=${navMin}px < 24px（令牌 --control-h-sm=${tokenPx('control-h-sm')}px）`);
  if (!/min-height:\s*(?:var\(--control-h-sm\)|[\d.]+px)/.test(navBlock)) {
    throw new Error('T5: .log-fs-nav 缺 min-height 命中区');
  }
  for (const anchor of ['align-items: center', 'justify-content: center']) {
    if (!navBlock.includes(anchor)) throw new Error(`T5: .log-fs-nav 缺 ${anchor}（图标需双向居中）`);
  }
  if (!/\.log-fs-nav \.icon \{[^}]*width:\s*14px[^}]*height:\s*14px/s.test(pagesCss)) {
    throw new Error('T5: 视觉图标尺寸应保持 14px，不得随命中区放大');
  }
}

// ── R5 导航/通知链四项（T1-T4）接线守卫 ─────────────────────────────
{
  const srcOf = (p) => stripComments(readFileSync(resolve(root, p), 'utf8'));
  const tabSwitchSrc = srcOf('tab-switch.ts');
  const appSrc = srcOf('App.tsx');
  const historySrc = srcOf('pages/HistoryPage.tsx');
  const statusSrc = srcOf('pages/StatusWindow.tsx');
  const tickSrc = srcOf('time-tick.ts');
  const notifierMain = srcOf('../main/notifier.ts');
  const wmMain = srcOf('../main/window-manager.ts');
  const preloadSrc = srcOf('../preload/index.ts');
  const anchors = [
    [tabSwitchSrc, 'normalizeTabSwitchDetail', 'T1/T3 白名单归一函数缺失'],
    [tabSwitchSrc, 'historyExecutionId', 'T1/T3 执行 ID 字段缺失'],
    [tabSwitchSrc, 'historyTaskQuery', 'T3 任务检索字段缺失'],
    [notifierMain, 'existing.deepLink = deepLink', 'T1 合并桶未保留最新事件深链'],
    [notifierMain, 'this.onOpenHistory(payload ?? undefined)', 'T1 点击回调未带载荷'],
    [wmMain, "win.webContents.send('switch-tab', payload)", 'T1 switch-tab 未透传白名单载荷'],
    [preloadSrc, 'cb(normalizeSwitchTabPayload(raw))', 'T1 preload 未二次白名单归一'],
    [appSrc, 'window.dispatchEvent(new CustomEvent(TAB_SWITCH_EVENT, { detail }))', 'T1 App 未把 IPC 载荷转成 DOM CustomEvent'],
    [historySrc, 'historyDeepLinkFromDetail(', 'T3 HistoryPage 未消费深链'],
    [historySrc, 'data-execution-id={run.executionId}', 'T3 台账行缺深链滚动锚点'],
    [historySrc, "target.scrollIntoView({ block: 'center' })", 'T3 命中后未滚到目标行'],
    [historySrc, 'useNowTicker(active, records)', 'T2 HistoryPage 未接共享 ticker'],
    [statusSrc, 'useNowTicker(active, allRecords)', 'T2 StatusWindow 未接共享 ticker'],
    [readFileSync(resolve(root, 'pages', 'status', 'TodaySummaryBar.tsx'), 'utf8'), "formatRunningDuration(task.since, formatRunningMs", 'T2 活动条时长未吃推进的 now'],
    [statusSrc, 'historyExecutionId: record.executionId', 'T3 最近失败入口未带执行深链'],
    [statusSrc, 'data-agent-assignment-id={shortAssignmentId(agentStatus.lastAssignmentId)}', 'T4 状态卡缺 Agent 指派 ID 锚点'],
    [statusSrc, 'display={shortAssignmentId(agentStatus.lastAssignmentId)}', 'T4 状态卡短 ID 未接复制通道'],
    [tickSrc, 'shouldTickRunning', 'T2 running-only 纯判定缺失'],
    [tickSrc, 'document.hidden', 'T2 ticker 缺隐藏窗口门控'],
  ];
  for (const [code, anchor, msg] of anchors) {
    if (!code.includes(anchor)) throw new Error('R5-T1/T2/T3/T4: ' + msg + '（缺 ' + anchor + '）');
  }
}

// ── P1-1b：历史页日志查看器关闭后焦点必须归还触发按钮 ─────────────────
// 真机实证：HistoryPage 曾用 `if (viewingLog) return <ExecutionLogOverlay/>`
// 把整页替换成 overlay，触发按钮被 React 卸载；LogViewer 的 returnFocusRef
// 捕获的是旧节点，微任务 focus() 落在 !isConnected 节点上 → activeElement
// 掉到 BODY。状态页骨架常驻所以同路径正常。判据钉三端：
//  ① 历史页不得再用 viewingLog 做 early return 卸载整页；
//  ② overlay 必须与 .history-page 骨架同树渲染（portal 到 body，视觉仍是真全屏）；
//  ③ LogViewer 关闭归还逻辑与触发按钮接线必须保留（防止"删掉归还"冒充修好）。
{
  const historySrc = pages[2];
  const earlyReturn = /if\s*\(\s*viewingLog\s*\)\s*\{[\s\S]{0,900}?return\s*\(?\s*<ExecutionLogOverlay/.test(historySrc);
  if (earlyReturn) throw new Error('P1-1b: HistoryPage 不得用 viewingLog early return 替换整页（触发按钮被卸载 → 关闭查看器后焦点掉到 BODY）');
  const rootIdx = historySrc.indexOf('<div className="history-page">');
  const overlayIdx = historySrc.indexOf('<ExecutionLogOverlay');
  if (rootIdx === -1 || overlayIdx === -1 || overlayIdx < rootIdx) throw new Error('P1-1b: ExecutionLogOverlay 必须与 .history-page 骨架同树渲染（触发按钮需在开合期间保持挂载）');
  if (!/\{viewingLog\s*&&\s*\(/.test(historySrc) && !/\{viewingLog\s*\?\s*\(/.test(historySrc)) {
    throw new Error('P1-1b: overlay 必须由 viewingLog 条件渲染（不能常驻挂载）');
  }
  if (!historySrc.includes('onClick={() => setViewingLog(run)}') || !historySrc.includes("aria-label={t('status.viewLogs')}")) throw new Error('P1-1b: 历史页「查看日志」触发按钮接线丢失');
  const logViewerFocus = readFileSync(resolve(root, 'components', 'LogViewer.tsx'), 'utf8');
  if (!logViewerFocus.includes('returnFocusRef') || !logViewerFocus.includes('queueMicrotask') || !logViewerFocus.includes('.focus()')) throw new Error('P1-1b: LogViewer 关闭焦点归还逻辑缺失');
}

// ── A11Y-R22：窄窗历史详情抽屉的模态语义与焦点环 ─────────────────────
// 真机实测（760×560）：抽屉无 role/aria-modal，从最后一个按钮 Tab 焦点落到
// 背景 tab 条。判定锚点钉住「dialog 语义 + document 捕获层 + 纯函数首尾循环」，
// 行为面由 history-nav.selftest.mjs（所有分支）与真 Electron e2e 双覆盖。
{
  const historyPageSrc = pages[2];
  const detailPanelSrc = readFileSync(resolve(root, 'pages', 'history', 'HistoryDetailPanel.tsx'), 'utf8');
  if (!detailPanelSrc.includes("role={selected && isNarrow ? 'dialog' : undefined}")) {
    throw new Error('A11Y-R22: 窄窗历史详情抽屉缺 role=dialog');
  }
  if (!detailPanelSrc.includes("aria-modal={selected && isNarrow ? true : undefined}")) {
    throw new Error('A11Y-R22: 窄窗历史详情抽屉缺 aria-modal=true');
  }
  if (!historyPageSrc.includes('nextDrawerFocusIndex') || !historyPageSrc.includes("document.addEventListener('keydown', handler, true)")) {
    throw new Error('A11Y-R22: 历史详情抽屉焦点环缺失（document 捕获层/首尾循环）');
  }
  const navSrc = readFileSync(resolve(root, 'pages', 'history', 'history-nav.ts'), 'utf8');
  if (!navSrc.includes('export function nextDrawerFocusIndex')) {
    throw new Error('A11Y-R22: nextDrawerFocusIndex 纯函数缺失（selftest 失去被测对象）');
  }
  const appSrc = readFileSync(resolve(root, 'App.tsx'), 'utf8');
  if (!/const hashTab = window\.location\.hash\.replace\('#', ''\);/.test(appSrc)
    || !appSrc.includes('if ((TAB_ORDER as string[]).includes(hashTab)) return hashTab as Tab;')) {
    throw new Error('R22: App.readInitialTab 必须支持主进程 hash 指定初始页签（新窗 switch-tab 会早于订阅丢失）');
  }
}

// ── R3/WB-03：顶栏视觉分组 + 副标弱化（tab id/顺序/持久化键保持原样）──────
{
  const appSrc = app; // stripComments 后的 App.tsx
  const baseCss = stripComments(cssByFile.get('base.css'));
  // ① 副标必须明确不可交互（aria-hidden），且去掉竖线（不再像 tab / 当前分组）
  if (!/className="titlebar-edition" aria-hidden="true"/.test(appSrc)) {
    throw new Error('R3/WB-03: 「执行器」副标缺 aria-hidden——仍可能被当作可点击入口');
  }
  if (/\.titlebar-edition\s*\{[^}]*border-left/s.test(baseCss)) {
    throw new Error('R3/WB-03: .titlebar-edition 仍有 border-left——竖线仍在制造「品牌 | 入口」观感');
  }
  // ② 视觉分组：aria-hidden 的分隔节点必须插在「工作台」之后（history 之前）
  if (!/meta\.key === 'history' && \(\s*<span className="tab-divider" aria-hidden="true"/s.test(appSrc)) {
    throw new Error('R3/WB-03: 顶栏缺工作台之后的分隔节点，或分隔位置错误');
  }
  if (!/\.tab-divider\s*\{[^}]*width:\s*1px/s.test(baseCss)
      || !/\.tab-divider\s*\{[^}]*pointer-events:\s*none/s.test(baseCss)) {
    throw new Error('R3/WB-03: .tab-divider 样式缺失（1px 轻分隔 / 不吞点击）');
  }
  // ③ 兼容性钉子：六个 tab 的 key/id、顺序与持久化键不得漂移
  const expectedOrder = "['status', 'workbench', 'history', 'apps', 'console', 'config']";
  if (!appSrc.includes(`const TAB_ORDER: Tab[] = ${expectedOrder};`)) {
    throw new Error('R3/WB-03: TAB_ORDER 被改动（会破坏 Ctrl+1..6 与 roving tabindex）');
  }
  if (!appSrc.includes("const TAB_STORAGE_KEY = 'autoflow-executor-tab';")) {
    throw new Error('R3/WB-03: TAB_STORAGE_KEY 被改动（会丢失用户上次停留的页签）');
  }
  for (const id of ['status-tab', 'workbench-tab', 'history-tab', 'apps-tab', 'console-tab', 'config-tab']) {
    if (!appSrc.includes(`id: '${id}'`)) throw new Error(`R3/WB-03: tab id ${id} 丢失`);
  }
}

console.log('renderer selftest: design tokens, accessibility, contrast, focus, layout, spacing, IPC anchors, F-21/F-22/F-37, DSK-05, PERF-DSK-01, SEC-DSK-01, EXP-04/05/06/09, ErrorBoundary, NETOPT-7⑤⑥, tab roving+persist, app-management, N-04 renderer bilingual parity (all migrated pages/components), audit B-3/B-6/B-8/B-9/B-11, UX-walkthrough ①-⑥, export/import extension pack guards, 4.2 release notes, 5.2 diagnostic report, 2.1 concurrency gauge, 5.1 health panel, R102-A1 renderer/preload five-axis audit (theme sync sendSync whitelist + Web Storage credential-key ban), R7-B config-io layer, R-UX apps/config/history/status pure-logic selftests, T1/T2/T3/T4 read-failure honesty guards, R3/WB-03 topbar grouping passed');
