import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const here = resolve(import.meta.dirname);

function loadTs(filePath, deps = {}) {
  const source = readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: filePath,
  }).outputText;
  const mod = { exports: {} };
  const req = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`Unexpected dependency in ${filePath}: ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, req);
  return mod.exports;
}

const appsView = loadTs(resolve(here, '../../apps-view.ts'));
const uiLanguage = loadTs(resolve(here, '../../../main/ui-language.ts'));
const i18n = loadTs(resolve(here, '../../i18n.ts'), {
  '../main/ui-language': uiLanguage,
  './workbench-texts': loadTs(resolve(here, '../../workbench-texts.ts')),
});
const {
  buildAppGroups,
  countAppFilters,
  deleteActionInfo,
  firstDeletable,
  formatDeployTime,
  formatDeployLocator,
  groupStatus,
  runningActionGate,
  runModePrefix,
  sortAriaOf,
} = loadTs(resolve(here, './apps-helpers.ts'), { '../../apps-view': appsView, '../../i18n': i18n });

const eq = (got, want, msg) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`apps-helpers.selftest: ${msg} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
  }
};

// EN-06：部署时间与历史页同口径（Intl.DateTimeFormat），en/zh 各自可读；跨年保留年份。
{
  const year = new Date().getFullYear();
  const sameYear = new Date(year, 11, 13, 4, 19).getTime();
  const previousYear = new Date(year - 1, 11, 13, 4, 19).getTime();
  i18n.setRendererLanguageSetting('en');
  eq(formatDeployTime(sameYear), '12/13, 04:19', 'EN-06：en-US 同年格式');
  eq(formatDeployTime(previousYear), `12/13/${year - 1}, 04:19`, 'EN-06：en-US 跨年保留年份');
  i18n.setRendererLanguageSetting('zh');
  eq(formatDeployTime(sameYear), '12/13 04:19', 'EN-06：zh-CN 同年格式');
  eq(formatDeployTime(previousYear), `${year - 1}/12/13 04:19`, 'EN-06：zh-CN 跨年保留年份');
  eq(formatDeployTime(null), '', 'EN-06：空时间不渲染');
  eq(formatDeployTime(0), '', 'EN-06：0 视为无时间');
  i18n.setRendererLanguageSetting(undefined);
}

eq(countAppFilters([]), { all: 0, running: 0, hasCurrent: 0, noCurrent: 0, unnamed: 0, hasLog: 0 }, '空分组计数归零');

const sample = [
  { runningCount: 1, hasCurrent: true, hasName: true, hasLog: true },
  { runningCount: 0, hasCurrent: true, hasName: false, hasLog: false },
  { runningCount: 0, hasCurrent: false, hasName: true, hasLog: true },
];
eq(
  countAppFilters(sample),
  { all: 3, running: 1, hasCurrent: 2, noCurrent: 1, unnamed: 1, hasLog: 2 },
  '6 个筛选项应各自准确汇总分组计数',
);

const entries = [
  {
    appId: 'app-1', appName: 'Order Service', deploymentId: 'dep-1', version: '1.0.0',
    releaseKey: 'rel-1', isCurrent: false, deployedAt: 1000, hasLog: false,
    logPath: '', deployDir: '/d/1', appRoot: '/apps/app-1', runMode: 'daemon',
  },
  {
    appId: 'app-1', appName: 'Order Service', deploymentId: 'dep-2', version: '2.0.0',
    releaseKey: 'rel-2', isCurrent: true, deployedAt: 2000, hasLog: true,
    logPath: '/d/2/app.log', deployDir: '/d/2', appRoot: '/apps/app-1', runMode: 'daemon',
  },
  {
    appId: 'app-2', appName: null, deploymentId: 'dep-3', version: '1.0.0',
    releaseKey: 'rel-3', isCurrent: true, deployedAt: 1500, hasLog: false,
    logPath: '', deployDir: '/d/3', appRoot: '/apps/app-2', runMode: 'scheduled',
  },
];
const running = { 'dep-2': { pid: 42, running: true } };
const groups = buildAppGroups(entries, running, []);
eq(groups.length, 2, '按 appId 聚合为 2 组');
eq(groups[0].current?.deploymentId, 'dep-2', 'current 置顶');
eq(groupStatus(groups[0]), 'running', '运行中状态优先');
eq(groupStatus(groups[1]), 'scheduled', '定时应用返回 scheduled');
eq(runModePrefix(groups[0]), 'daemon · ', '有效 runMode 带分隔前缀');
eq(firstDeletable(groups[0], running)?.releaseKey, 'rel-1', '跳过 current 与 running 版本找到可删旧版');
eq(firstDeletable(groups[1], running), null, '仅 current 版本时不可删');
eq(firstDeletable(groups[0], {}, true), null, '运行态未知时保守判定为不可删（未知 ≠ 全部停止）');

// T1：运行态已知/未知两态的门禁真值表
const knownGate = runningActionGate(running, false);
eq(knownGate.unknown, false, '读取成功：unknown=false');
eq(knownGate.isRunning('dep-2'), true, '读取成功：running 徽标如实显示');
eq(knownGate.isRunning('dep-1'), false, '读取成功：未运行版本不显示 running 徽标');
eq(knownGate.blockedByRunning('dep-2'), true, '读取成功：运行中版本禁止删除');
eq(knownGate.blockedByRunning('dep-1'), false, '读取成功：可删旧版不误伤');
eq(knownGate.displayStatusOf(groups[0]), 'running', '读取成功：状态列仍按真实运行态显示');
eq(knownGate.displayStatusOf(groups[1]), 'scheduled', '读取成功：定时态保留');

const unknownGate = runningActionGate({}, true);
eq(unknownGate.unknown, true, '读取失败：unknown=true');
eq(unknownGate.isRunning('dep-2'), false, '读取失败：不得谎报「运行中」');
eq(unknownGate.blockedByRunning('dep-1'), true, '读取失败：所有版本按运行状态未知处理，删除先禁用');
eq(unknownGate.blockedByRunning('dep-999'), true, '读取失败：未知 deploymentId 同样禁用');
eq(unknownGate.displayStatusOf(groups[1]), 'unknown', '读取失败：状态列显示「运行状态未知」，不冒充已停止/定时');

// T1：deleteActionInfo 四态逐格断言（抽屉与表格菜单共用的唯一口径）。
const oldEntry = groups[0].entries.find(e => e.releaseKey === 'rel-1');
const currentEntry = groups[0].current;
eq(
  deleteActionInfo(currentEntry, knownGate, groups[0]),
  { reason: 'current', disabled: true, titleKey: 'apps.deleteBlockedCurrent', labelKey: 'appx.deleteReason.currentLabel' },
  '当前版本：原因 current，title 指当前版本阻塞',
);
eq(
  deleteActionInfo(oldEntry, knownGate, groups[0]),
  { reason: 'allowed', disabled: false, titleKey: 'apps.deleteAllowedTitle', labelKey: 'appx.deleteReason.allowedLabel' },
  '读取成功且未在跑：可删',
);
eq(
  deleteActionInfo(oldEntry, runningActionGate({ 'dep-1': { pid: 7, running: true } }, false), groups[0]),
  { reason: 'running', disabled: true, titleKey: 'apps.deleteBlockedRunning', labelKey: 'appx.deleteReason.runningLabel' },
  '运行中：原因 running，不误报为 current',
);
eq(
  deleteActionInfo(oldEntry, unknownGate, groups[0]),
  { reason: 'unknown', disabled: true, titleKey: 'appx.deleteBlockedUnknown', labelKey: 'appx.deleteReason.unknownLabel' },
  '运行态未知：原因 unknown，优先于 running 与 current',
);
// 表格菜单（deletable=null）按分组推断：
eq(
  deleteActionInfo(null, unknownGate, groups[0]).reason,
  'unknown',
  '菜单无候选 + 读取失败 → unknown 口径',
);
eq(
  deleteActionInfo(null, runningActionGate({ 'dep-1': { pid: 7, running: true } }, false), groups[0]).reason,
  'running',
  '菜单无候选 + 旧版仍在跑 → running 口径',
);
eq(
  deleteActionInfo(null, knownGate, groups[1]).reason,
  'current',
  '菜单无候选 + 仅 current 版本 → current 口径',
);

// T2：部署定位串——三字段齐全 / 缺字段 / 非法 baseURL 不硬编码域名。
eq(
  formatDeployLocator({ appId: 'app-1', deploymentId: 'dep-1', version: '1.0.0' }, 'http://console.local:3000/api/'),
  'appId=app-1\ndeploymentId=dep-1\nversion=1.0.0\nhttp://console.local:3000/applications/app-1?tab=releases&deploymentId=dep-1&version=1.0.0',
  '定位串拼 appId/deploymentId/version 与中台应用页 URL（去尾斜杠与 /api，齐全字段带两参）',
);
eq(
  formatDeployLocator({ appId: 'app-1', deploymentId: 'dep-1', version: null }, 'http://console.local:3000/api'),
  'appId=app-1\ndeploymentId=dep-1\nversion=—\nhttp://console.local:3000/applications/app-1?tab=releases&deploymentId=dep-1',
  '缺 version 用破折号占位且 URL 不拼 version 参（保留去 /api 与去尾斜杠路径）',
);
eq(
  formatDeployLocator({ appId: 'app-2', deploymentId: '  ', version: 'v-2' }, 'http://console.local:3000'),
  'appId=app-2\ndeploymentId=—\nversion=v-2\nhttp://console.local:3000/applications/app-2?tab=releases&version=v-2',
  '缺 deploymentId 只带 version；二者均缺时保持旧行为 ?tab=releases（本用例覆盖只带 version 分支）',
);
eq(
  formatDeployLocator({ appId: 'app-2', deploymentId: '', version: '   ' }, 'http://console.local:3000'),
  'appId=app-2\ndeploymentId=—\nversion=—\nhttp://console.local:3000/applications/app-2?tab=releases',
  'deploymentId/version 均缺（空串/空白）时保持旧行为只到 ?tab=releases，绝不拼占位参数',
);
eq(
  formatDeployLocator({ appId: 'app-2', deploymentId: 'dep-x', version: 'v-x' }, 'not-a-url'),
  'appId=app-2\ndeploymentId=dep-x\nversion=v-x',
  '非法 baseURL 即使字段齐全也不拼 URL、不硬编码域名',
);
eq(
  formatDeployLocator({ appId: 'app/3', deploymentId: 'dep 1', version: 'v/1.0' }, 'https://console.local:3000/api'),
  'appId=app/3\ndeploymentId=dep 1\nversion=v/1.0\nhttps://console.local:3000/applications/app%2F3?tab=releases&deploymentId=dep%201&version=v%2F1.0',
  'URL 中 appId 与两参均 encodeURIComponent（定位字段保留原始清理值）',
);

eq(sortAriaOf('name', 'app'), 'ascending', 'name 排序映射 aria-sort');
eq(sortAriaOf('recent', 'deployed'), 'descending', 'recent 排序映射 aria-sort');
eq(sortAriaOf('recent', 'app'), 'none', '非当前排序列为 none');

// AP-02：本机台账口径说明（一次只处理一个应用）必须中英成对、落在工具区之后的首屏。
{
  const src = readFileSync(resolve(here, '..', 'AppsPage.tsx'), 'utf8');
  const noteIdx = src.indexOf('data-testid="apps-one-app-at-a-time"');
  eq(noteIdx > -1, true, 'AP-02 说明需有稳定探针锚点');
  eq(src.includes("t('apps.singleAppAtATime')"), true, 'AP-02 说明必须走双语表，不再内联');
  const texts = readFileSync(resolve(here, '..', '..', 'workbench-texts.ts'), 'utf8');
  eq(texts.includes("'apps.singleAppAtATime': '一次只处理一个应用"), true, 'AP-02 中文说明在双语表');
  eq(texts.includes("'apps.singleAppAtATime': 'One app at a time"), true, 'AP-02 英文说明成对');
  eq(noteIdx > src.indexOf('className="apps-controls"'), true, 'AP-02 说明紧随工具区（首屏可见）');
}

// R388 DK-03：应用详情抽屉 <1400 模态化（aria-modal + useDialogFocus 圈闭），
// viewing 不再整页 early-return（日志查看器改为 overlay，触发节点保持挂载）。
{
  const appsPageSrc = readFileSync(resolve(here, '..', 'AppsPage.tsx'), 'utf8');
  eq(appsPageSrc.includes('if (viewing) {'), false, 'DK-03：AppsPage 不得在 viewing 时整页 early-return');
  eq(appsPageSrc.includes('{viewing ? <AppLogScreen'), true, 'DK-03：应用日志必须以 overlay 形式渲染在列表之上');
  eq(appsPageSrc.includes('useAppsDrawerFocus'), true, 'DK-03：详情抽屉必须接入 useDialogFocus 焦点圈闭');
  const drawerSrc = readFileSync(resolve(here, 'AppsDrawer.tsx'), 'utf8');
  eq(drawerSrc.includes("aria-modal={modal === true ? 'true' : 'false'}"), true, 'DK-03：抽屉 aria-modal 必须随窄窗模态态切换');
  eq(drawerSrc.includes('onKeyDown={onKeyDown}'), true, 'DK-03：抽屉根节点必须承载 Tab 圈闭处理器');

  const reactStub = {
    __esModule: true,
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: (cb) => { cb(); },
    useRef: (value) => ({ current: value }),
  };
  reactStub.default = reactStub;
  const prevWindow = globalThis.window;
  try {
    for (const narrow of [true, false]) {
      let captured = null;
      globalThis.window = {
        matchMedia: () => ({
          matches: narrow,
          addEventListener() {}, removeEventListener() {},
        }),
      };
      const focusMod = loadTs(resolve(here, './use-apps-drawer-focus.ts'), {
        react: reactStub,
        '../../local-agent/components/shared': {
          useDialogFocus: (opts) => {
            captured = opts;
            return { onKeyDown: () => opts.onClose() };
          },
        },
      });
      let closed = 0;
      const props = focusMod.useAppsDrawerFocus(true, () => { closed += 1; }, { current: null });
      eq(props.modal, narrow, narrow ? 'DK-03：760 窄窗抽屉必须为模态' : 'DK-03：1440 宽窗抽屉必须保持非模态');
      eq(captured.open, narrow, narrow ? 'DK-03：窄窗必须开启 useDialogFocus 圈闭' : 'DK-03：宽窗不得启用焦点圈闭');
      eq(captured.initialFocusSelector, '.appx-drawer-close', 'DK-03：打开时焦点落在关闭钮');
      if (narrow) {
        eq(typeof props.onKeyDown, 'function', 'DK-03：窄窗必须挂 onKeyDown');
        props.onKeyDown({ key: 'Escape' });
        eq(closed, 1, 'DK-03：抽屉 Esc 必须走统一的关闭/归还路径');
      } else {
        eq(props.onKeyDown, undefined, 'DK-03：宽窗不挂键盘圈闭处理器');
      }
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
}

console.log('apps-helpers selftest passed');
