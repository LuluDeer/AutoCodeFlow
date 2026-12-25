/**
 * 审计二轮 B-7②：tray-texts selftest（node:assert，无测试框架）。
 * 直接驱动 src/main/tray-texts.ts 的真实实现（该模块无 electron 依赖）：
 *   · locale 判定（en* 英文，其余回落中文，含空串/未知 locale）；
 *   · i18n-DESK-01：**界面语言设置**（uiLanguage）优先于 app.getLocale()，
 *     'auto' = 跟随系统语言（zh*→zh，其余含未支持语言→en），非法值 = 默认英文（与渲染层 renderer.selftest.mjs
 *     的同一组用例对称——两端共用 ui-language.ts 的同一份规则）；
 *   · linux click 支持判定；
 *   · 双语文案表键位对齐（两语言必须提供同一组键/同一组函数，防止后续
 *     只改一种语言造成静默缺键）。
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TRAY_TEXTS, resolveTrayLocale, traySupportsClick } from './tray-texts';
import { resolveUiLanguage } from './ui-language';
import { TrayAutoLaunchState } from './tray-autolaunch';
import { autoLaunchFailureText, AUTO_LAUNCH_ERROR_DETAIL_MAX } from './autolaunch-texts';
import {
  CLOSE_TIP_MARKER_FILE,
  CLOSE_TIP_STORAGE_KEY,
  CLOSE_TIP_TEXTS,
  WORKBENCH_SETUP_TEXTS,
  parseCloseTipMarker,
  serializeCloseTipMarker,
  shouldInterceptClose,
} from './close-tip-texts';

/**
 * TR-06/TR-07：托盘入口未配置回落 + 主进程首次关闭教育的纯判定/文案/接线断言。
 *
 * 行为面（electron 无法在裸 node 启动）拆成两层：
 *   · 纯函数真执行：文案键对齐、标记解析、close 拦截真值表；
 *   · 接线锚点：tray.ts / window-manager.ts / App.tsx 的调用点存在且形态正确。
 */
function trayEntryCloseSelftest(): void {
  for (const [locale, texts] of Object.entries(CLOSE_TIP_TEXTS)) {
    assert.deepEqual(Object.keys(texts).sort(), ['confirm', 'detail', 'message', 'title'], `${locale} close-tip keys`);
    for (const [key, value] of Object.entries(texts)) {
      assert.ok(value.trim().length > 0, `${locale}.${key} 必须非空`);
    }
  }
  assert.ok(CLOSE_TIP_TEXTS.zh.message.includes('系统托盘'), 'zh close-tip 必须说清应用留在系统托盘');
  assert.ok(CLOSE_TIP_TEXTS.en.message.toLowerCase().includes('system tray'), 'en close-tip 必须说清 system tray');
  for (const [locale, texts] of Object.entries(WORKBENCH_SETUP_TEXTS)) {
    assert.deepEqual(Object.keys(texts).sort(), ['cancel', 'configure', 'detail', 'message', 'title'], `${locale} workbench-setup keys`);
    for (const [key, value] of Object.entries(texts)) {
      assert.ok(value.trim().length > 0, `${locale}.${key} 必须非空`);
    }
  }
  assert.equal(WORKBENCH_SETUP_TEXTS.zh.message, '请先配置中台地址', 'TR-06 zh 提示文案');
  assert.ok(WORKBENCH_SETUP_TEXTS.en.message.includes('Admin API URL'), 'TR-06 en 提示文案');

  // 标记文件：损坏/缺失一律视为未提示（宁可多教育一次，也不静默跳过）。
  assert.equal(parseCloseTipMarker(null), false);
  assert.equal(parseCloseTipMarker(''), false);
  assert.equal(parseCloseTipMarker('not-json'), false);
  assert.equal(parseCloseTipMarker('{}'), false);
  assert.equal(parseCloseTipMarker('{"shown":false}'), false);
  assert.equal(parseCloseTipMarker(serializeCloseTipMarker()), true, '序列化→解析必须闭环');
  assert.ok(CLOSE_TIP_STORAGE_KEY.includes('close-tip'), 'TR-07 必须复用渲染层同一个 localStorage 键');
  assert.ok(CLOSE_TIP_MARKER_FILE.endsWith('.json'), 'TR-07 主进程标记必须是 userData JSON 文件');

  // close 拦截真值表：退出/已提示放行；在飞吞掉重复；首次才教育。
  assert.equal(shouldInterceptClose({ isQuitting: false, alreadyShown: false, pending: false }), 'educate');
  assert.equal(shouldInterceptClose({ isQuitting: false, alreadyShown: true, pending: false }), 'allow');
  assert.equal(shouldInterceptClose({ isQuitting: true, alreadyShown: false, pending: false }), 'allow');
  assert.equal(shouldInterceptClose({ isQuitting: true, alreadyShown: false, pending: true }), 'allow');
  assert.equal(shouldInterceptClose({ isQuitting: false, alreadyShown: false, pending: true }), 'block-pending');

  const readMain = (rel: string): string => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf-8');
  const traySrc = readMain('tray.ts');
  const wmSrc = readMain('window-manager.ts');
  const indexSrc = readMain('index.ts');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'App.tsx'), 'utf-8');

  // TR-06：托盘点击必须探测真实窗口结果，失败走原生提示 + onOpenConfig 回落。
  assert.ok(traySrc.includes('getWorkbenchWindow()'), 'TR-06: tray.ts 必须用 getWorkbenchWindow() 探测真实打开结果');
  assert.ok(traySrc.includes('await dialog.showMessageBox'), 'TR-06: 未配置时必须弹原生提示');
  assert.ok(traySrc.includes('this.onOpenConfig?.()'), 'TR-06: 提示确认后必须回落到配置入口（setupEntryMode 已在该回调内）');
  assert.ok(traySrc.includes('void this.openWorkbench()'), 'TR-06: 托盘菜单必须走统一 openWorkbench 入口');
  assert.ok(indexSrc.includes('trayManager.onOpenWorkbench = () => {'), 'TR-06: 既有 index 注入保持不变（已配置路径行为不变）');

  // TR-07：主进程 close 教育接线（状态页/主窗同一 BrowserWindow）。
  assert.ok(wmSrc.includes("win.on('close', (event) =>"), 'TR-07: window-manager 必须挂 close 事件');
  assert.ok(wmSrc.includes('shouldInterceptClose({'), 'TR-07: close 必须走统一拦截决策');
  assert.ok(wmSrc.includes('event.preventDefault()'), 'TR-07: 首次关闭必须先阻止销毁再教育');
  assert.ok(wmSrc.includes('this.installCloseEducation(win)'), 'TR-07: 状态页/主窗创建路径必须安装关闭教育');
  assert.ok(wmSrc.includes("app.on('before-quit'"), 'TR-07: 必须排除退出流程（等价 isQuitting）');
  assert.ok(wmSrc.includes('CLOSE_TIP_STORAGE_KEY') && wmSrc.includes('executeJavaScript'),
    'TR-07: 主进程必须读取/镜像渲染层同一 localStorage 标记');
  assert.ok(wmSrc.includes('dialog.showMessageBox(win'), 'TR-07: 必须展示原生一次性提示');

  // 自定义 X 协调：写标记失败时交给主进程唯一教育，避免气泡+原生框双弹。
  assert.ok(appSrc.includes('function markCloseTipShown(): boolean'), 'TR-07: App 标记写入必须可报告失败');
  assert.ok(appSrc.includes('if (!markCloseTipShown())'), 'TR-07: 标记写失败必须回落主进程 close 教育');

  console.log('tray-entry-close selftest: all assertions passed (TR-06 fallback + TR-07 close education)');
}

/** TR-03/04：纯模块行为面（异步刷新、并发合并、失败回退、双语文案）。 */
async function trayAutoLaunchSelftest(): Promise<void> {
  // TR-03：勾选态只跟 query() 返回的 OS 真值走。
  let changes = 0;
  const state = new TrayAutoLaunchState(async () => true, () => { changes += 1; });
  assert.equal(state.checked, false, '初始未查询前不冒充已开启');
  assert.equal(await state.refresh(), true);
  assert.equal(state.checked, true, 'OS 真值 true → 勾选 true');
  assert.equal(changes, 1, '真值变化触发一次菜单重建');
  await state.refresh();
  assert.equal(changes, 1, '真值不变不得反复重建');

  // 并发 refresh 合并为一次 OS 查询（托盘连续 rebuild 不打满 isEnabled）。
  let queries = 0;
  let release!: (value: boolean) => void;
  const gated = new TrayAutoLaunchState(() => {
    queries += 1;
    return new Promise<boolean>((resolve) => { release = resolve; });
  });
  const first = gated.refresh();
  const second = gated.refresh();
  assert.equal(queries, 1, '并发 refresh 必须合并为单次查询');
  release(false);
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.equal(gated.checked, false);

  // 查询失败：保留上一次真值（不把未知冒充关闭）并落日志。
  const warnings: string[] = [];
  const failing = new TrayAutoLaunchState(
    async () => { throw new Error('os query boom'); },
    () => undefined,
    { warn: (message) => warnings.push(message) },
  );
  failing.set(true);
  assert.equal(await failing.refresh(), true);
  assert.equal(failing.checked, true, '查询失败必须保留上次真值');
  assert.strictEqual(warnings.length, 1);
  assert.ok(warnings[0].includes('os query boom'));

  // 接线面：tray.ts 只消费 OS 真值缓存；index.ts 注入 getAutoLaunchEnabled。
  const readMain = (rel: string): string => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf-8');
  const traySrc = readMain('tray.ts');
  const indexSrc = readMain('index.ts');
  assert.ok(traySrc.includes('private autoLaunchState: TrayAutoLaunchState | null'), 'TrayManager 必须持有 OS 真值缓存');
  assert.ok(traySrc.includes('this.autoLaunchState?.checked ?? false'), '勾选态必须读 OS 真值缓存');
  assert.ok(!traySrc.includes('this.getAutoLaunch?.()'), '托盘不得再读 config.autoStart 的旧回调');
  assert.ok(
    indexSrc.includes('trayManager.queryAutoLaunch = () => getAutoLaunchEnabled()'),
    'index.ts 必须注入 getAutoLaunchEnabled（与设置页 autolaunch:get 同源）',
  );
  assert.ok(
    !indexSrc.includes("trayManager.getAutoLaunch = () => configStore.get('autoStart')"),
    '托盘勾选不得再读 config.autoStart',
  );
  const toggleStart = indexSrc.indexOf('trayManager.onToggleAutoLaunch');
  const toggleBlock = indexSrc.slice(toggleStart, indexSrc.indexOf('trayManager.queryAutoLaunch', toggleStart));
  assert.ok(
    toggleBlock.includes('trayManager.rebuildMenu();'),
    'TR-03: 托盘切换后必须无条件重建菜单（点击已就地翻转 checked，失败时用 OS 真值覆盖）',
  );

  // TR-02：status 类通知点击必须切状态 Tab（而非只聚焦）。
  assert.ok(
    indexSrc.includes('notifier.onOpenStatusCallback = () => windowManager.openStatusTab()'),
    'TR-02: 通知点击必须调用 openStatusTab()',
  );
  assert.ok(
    !indexSrc.includes('notifier.onOpenStatusCallback = () => windowManager.focusOrOpenStatus()'),
    'TR-02: 不得退回只聚焦的 focusOrOpenStatus()',
  );

  // TR-04：autolaunch 失败必须弹用户可见错误（dialog.showErrorBox），并记录最近失败。
  const autoSrc = readMain('autolaunch.ts');
  assert.ok(autoSrc.includes('dialog.showErrorBox('), 'TR-04: 失败必须调用 dialog.showErrorBox');
  assert.ok(autoSrc.includes('getLastAutoLaunchFailure'), 'TR-04: 必须暴露最近失败（供设置页行内错误条后续接入）');
  assert.ok(autoSrc.includes('reportAutoLaunchFailure('), 'TR-04: enable/disable catch 必须走统一失败上报');

  const zh = autoLaunchFailureText('zh-CN', 'enable', 'EACCES: permission denied');
  assert.ok(zh.title.includes('开机自启') && zh.body.includes('无法开启') && zh.body.includes('EACCES'), 'TR-04 zh 文案');
  const en = autoLaunchFailureText('en-US', 'disable');
  assert.ok(/Launch at login/i.test(en.title) && /Failed to disable/.test(en.body), 'TR-04 en 文案');
  const long = autoLaunchFailureText('zh-CN', 'enable', 'x'.repeat(500));
  assert.ok(!long.body.includes('x'.repeat(AUTO_LAUNCH_ERROR_DETAIL_MAX + 1)), '失败详情必须截断');
}

async function main(): Promise<void> {
  // ── locale 判定 ──────────────────────────────────────────────
  assert.equal(resolveTrayLocale(() => 'en-US'), 'en', 'en-US → en');
  assert.equal(resolveTrayLocale(() => 'en'), 'en', 'en → en');
  assert.equal(resolveTrayLocale(() => 'en_GB'), 'en', 'en_GB → en');
  assert.equal(resolveTrayLocale(() => 'zh-CN'), 'zh', 'zh-CN → zh');
  // LANG-DEFAULT：产品要求「默认英文，但优先跟随系统语言」——只有系统**确实是
  // 中文**才给中文，未支持语言（fr/空/未知）一律回落**英文**（旧口径是"非 en
  // 即中文"，一台法语机器会拿到中文界面）。
  assert.equal(resolveTrayLocale(() => 'fr-FR'), 'en', 'unsupported locale falls back to en');
  assert.equal(resolveTrayLocale(() => ''), 'en', 'empty locale falls back to en');
  // 大小写不敏感（个别平台报 EN-us 形态）
  assert.equal(resolveTrayLocale(() => 'EN-us'), 'en', 'case-insensitive en prefix');

  // ── i18n-DESK-01：界面语言**设置**优先于 app.getLocale() ─────────────
  // 反证过的真实缺口：改动前托盘只有「按系统语言自动判定」，用户在设置页
  // 选了语言也无处生效（英文系统上永远看不到中文托盘菜单）。以下三组断言
  // 钉住「显式设置赢」「auto = 跟随系统语言」「非法值 = 默认英文」。
  {
    // ① 显式设置赢过系统语言（两个方向都要，防止"只测试了 en 赢"）
    assert.equal(resolveTrayLocale(() => 'en-US', 'zh'), 'zh', "显式 'zh' 必须赢过 app.getLocale()='en-US'");
    assert.equal(resolveTrayLocale(() => 'zh-CN', 'en'), 'en', "显式 'en' 必须赢过 app.getLocale()='zh-CN'");
    // ② 'auto' = 跟随系统语言（产品要求：默认英文，但优先跟随系统语言）
    assert.equal(resolveTrayLocale(() => 'en-US', 'auto'), 'en', "'auto' + en-US → en（既有判定）");
    assert.equal(resolveTrayLocale(() => 'zh-CN', 'auto'), 'zh', "'auto' + zh-CN → zh（既有判定）");
    assert.equal(resolveTrayLocale(() => 'fr-FR', 'auto'), 'en', "'auto' + 未支持语言 → en（默认英文）");
    // ③ 非法值（手改 config.json 进来的值）→ 默认英文，而不是回落自动判定
    assert.equal(resolveTrayLocale(() => 'en-US', 'fr'), 'en', "非法值 'fr' 必须按默认英文，不得回落 en-US 判定");
    assert.equal(resolveTrayLocale(() => 'en-US', ''), 'en', "空串设置 → 默认英文");
    assert.equal(resolveTrayLocale(() => 'en-US', 42), 'en', '非字符串设置 → 默认英文');
    assert.equal(resolveTrayLocale(() => 'en-US', null), 'en', 'null 设置 → 默认英文');
    // ④ 大小写/空白归一化
    assert.equal(resolveTrayLocale(() => 'zh-CN', '  EN  '), 'en', '设置值大小写/空白不敏感');
    // ⑤ 显式设置下**不该**再读系统语言（读 = 判定层还在偷看 getLocale）
    let localeReads = 0;
    resolveTrayLocale(() => { localeReads++; return 'en-US'; }, 'zh');
    assert.equal(localeReads, 0, "显式设置生效时不得调用 getLocale()（否则是'设置没赢'的另一种写法）");
    // ⑥ 与判定层的**同一份**规则同源（tray-texts 只是收窄类型，不复制逻辑）
    assert.equal(resolveUiLanguage(() => 'en-US', 'zh'), resolveTrayLocale(() => 'en-US', 'zh'), 'SYNC: 托盘与 ui-language 判定必须同源');
  }

  // ── linux click 支持 ────────────────────────────────────────
  assert.equal(traySupportsClick('darwin'), true, 'macOS supports tray click');
  assert.equal(traySupportsClick('win32'), true, 'Windows supports tray click');
  assert.equal(traySupportsClick('linux'), false, 'Linux AppIndicator has no click event');

  // ── 双语文案表键位对齐 ───────────────────────────────────────
  const zh = TRAY_TEXTS.zh;
  const en = TRAY_TEXTS.en;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'locale key sets must match');
  for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
    const a = zh[key];
    const b = en[key];
    assert.equal(typeof a, typeof b, `same value type for key ${key}`);
    if (typeof a === 'string') {
      assert.ok((a as string).length > 0, `zh.${key} must be non-empty`);
      assert.ok((b as string).length > 0, `en.${key} must be non-empty`);
    } else if (typeof a === 'function') {
      assert.equal(typeof b, 'function', `en.${key} function field`);
    } else {
      // Record 型字段（tooltip / statusLabel）：两侧的子键集合必须一致且非空
      assert.equal(typeof b, typeof a, `en.${key} record field`);
      assert.deepEqual(
        Object.keys(a as Record<string, string>).sort(),
        Object.keys(b as Record<string, string>).sort(),
        `en/zh.${key} record keys must match`,
      );
      for (const [k, v] of Object.entries(a as Record<string, string>)) {
        assert.ok(v.length > 0, `zh.${key}.${k} must be non-empty`);
        assert.ok((b as Record<string, string>)[k].length > 0, `en.${key}.${k} must be non-empty`);
      }
    }
  }
  for (const status of ['online', 'offline', 'pending', 'stopped'] as const) {
    assert.ok(zh.tooltip[status].length > 0, `zh.tooltip.${status} non-empty`);
    assert.ok(en.tooltip[status].length > 0, `en.tooltip.${status} non-empty`);
    assert.ok(zh.statusLabel[status].length > 0, `zh.statusLabel.${status} non-empty`);
    assert.ok(en.statusLabel[status].length > 0, `en.statusLabel.${status} non-empty`);
  }

  // 文案函数行为抽查
  assert.equal(zh.agentLine('工作中'), 'Agent：工作中');
  assert.equal(en.agentLine('working'), 'Agent: working');
  assert.equal(zh.agentSuffix('工作中'), '；Agent：工作中');
  assert.equal(en.agentSuffix('working'), '; Agent: working');
  assert.equal(zh.agentProcessedLine(3, '成功'), 'Agent 已处理 3 个指派；最近结果：成功');
  assert.equal(en.agentProcessedLine(3, 'ok'), 'Agent processed 3 assignments; last outcome: ok');

  // ── W31-C1：409 冲突追加句（只在冲突态出现，拼在"运行中任务"之后、Agent 之前）──
  assert.ok(zh.conflictSuffix.includes('冲突') && zh.conflictSuffix.includes('409'), 'zh 冲突句必须点明冲突与 409');
  assert.ok(/conflict/i.test(en.conflictSuffix) && en.conflictSuffix.includes('409'), 'en 冲突句必须点明 conflict 与 409');
  assert.ok(zh.conflictSuffix.startsWith('；'), 'zh 冲突句必须以分隔符开头（直接拼在状态段后）');
  assert.ok(en.conflictSuffix.startsWith('; '), 'en 冲突句必须以分隔符开头（直接拼在状态段后）');

  // ── NETOPT-DEBT 双语收尾：Agent 活动/结果标签入表（消费方 agent-status-view）──
  // 键位对齐已由上方通用循环覆盖（agentActivity / agentOutcomes 是 Record 型字段），
  // 这里钉住具体值，防止改值时把收尾前的中文残留回去。
  assert.equal(zh.agentActivity.working, '正在处理指派');
  assert.equal(zh.agentActivity.workingAfterStop, '正在处理当前指派（已停止接新单）');
  assert.equal(zh.agentActivity.disabled, '未启用');
  assert.equal(zh.agentActivity.awaitingConfig, '已启用，等待完成连接配置');
  assert.equal(zh.agentActivity.polling, '已启用，正在轮询指派');
  assert.equal(zh.agentOutcomes.none, '暂无');
  assert.equal(zh.agentOutcomes.delivered, '候选应用已交付');
  assert.equal(en.agentActivity.working, 'Working on an assignment');
  assert.equal(en.agentActivity.disabled, 'Not enabled');
  assert.equal(en.agentActivity.polling, 'Enabled, polling for assignments');
  assert.equal(en.agentOutcomes.none, 'None yet');
  assert.equal(en.agentOutcomes.delivered, 'Candidate app delivered');
  assert.equal(en.agentOutcomes.permission_denied, 'Permission denied');

  // ── V4 审计 P2：托盘菜单拓展两个新项（checkUpdate / openLogFolder）──
  // e2e n10 用例2 按label 逐项匹配真实 Menu，这里逐字节钉值与其同源。
  assert.equal(zh.checkUpdate, '检查更新...', 'zh.checkUpdate（托盘 e2e 按 label 匹配）');
  assert.equal(zh.openLogFolder, '打开日志文件夹', 'zh.openLogFolder');
  assert.equal(en.checkUpdate, 'Check for Updates...', 'en.checkUpdate');
  assert.equal(en.openLogFolder, 'Open Log Folder', 'en.openLogFolder');

  // ── R22-TRAY-STATUS：托盘「查看状态...」必须切回状态页，不是只 focus ──
  // 真机实测：停在历史页点托盘查看状态，activeTab 仍是历史。行为面由
  // e2e/round22-desktop-findings.spec.js 断言；这里钉接线锚点，防回退。
  {
    const readMain = (rel: string): string => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf-8');
    const indexSrc = readMain('index.ts');
    const wmSrc = readMain('window-manager.ts');
    assert.ok(indexSrc.includes('trayManager.onOpenStatus = () => windowManager.openStatusTab()'),
      'R22: 托盘查看状态必须调用 windowManager.openStatusTab()');
    assert.ok(!indexSrc.includes('trayManager.onOpenStatus = () => windowManager.focusOrOpenStatus()'),
      'R22: 托盘查看状态不得退回只聚焦的 focusOrOpenStatus()');
    const start = wmSrc.indexOf('openStatusTab(): void {');
    assert.ok(start >= 0, 'R22: WindowManager 必须提供 openStatusTab()');
    const block = wmSrc.slice(start, wmSrc.indexOf('openStatus(): void {', start));
    assert.ok(block.includes("this.pendingInitialTab = 'status'"),
      'R22: 新窗必须用 pendingInitialTab=status 指定初始页签（switch-tab 早于订阅会丢）');
    assert.ok(block.includes("sendTabWhenReady(win, 'status')"),
      'R22: 已有窗必须立即发 switch-tab=status');
    const sendFn = wmSrc.slice(wmSrc.indexOf('function sendTabWhenReady'), wmSrc.indexOf('function installRendererCrashRecovery'));
    assert.ok(sendFn.includes("webContents.send('switch-tab', payload)"),
      'R22: sendTabWhenReady 必须走 switch-tab 通道');
  }

  trayEntryCloseSelftest();
  await trayAutoLaunchSelftest();

  console.log('tray-texts selftest: all assertions passed (bilingual table + locale/click rules + TR-02/03/04 tray autolaunch)');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
