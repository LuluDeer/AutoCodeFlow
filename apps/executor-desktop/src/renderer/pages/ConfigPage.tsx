import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon, { type IconName } from '../components/Icon';
import PageHeader from '../components/PageHeader';
import ConfirmBar from '../components/ConfirmBar';
// UI V5：设置工作台的行结构（左标签 / 右控件 / 下方 hint）。
import SettingRow from '../components/SettingRow';
// PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板（纯展示层，判定逻辑在
// main/health-panel.ts 的纯函数里，行为由 health-panel.selftest.ts 钉住）。
import HealthPanelCard from '../components/HealthPanelCard';
import {
  DOWNLOAD_TIMEOUT_MS,
  EXECUTOR_PORT,
  MAX_CONCURRENT_TASKS,
  displayNumber,
} from '../number-input';
// N-04：渲染层双语——文案本体在 ../i18n.ts 的 CFG_TEXTS（zh/en 扁平键表，
// 与托盘 tray-texts 同范式）；语言判定见 i18n.ts 的 resolveRendererLocale
//（i18n-DESK-01：用户设置优先，'auto' 才按 navigator.language 判定）。
import { createCfgTexts, resolveRendererLocale, type RendererLocale } from '../i18n';
// ⑤ 暗色分面：主题模式纯决策层（localStorage 持久化 + 已解析主题镜像主进程）。
import {
  applyThemeAttribute,
  parseThemeMode,
  readStoredModeOrFallback,
  resolveTheme,
  writeStoredMode,
  type ThemeMode,
} from '../theme/theme-mode';
// i18n-DESK-01：「界面语言」下拉的合法取值与默认值——与主进程
// config-sanitize.ts 的 ENUM_FIELDS / config-store defaults 同源同一份常量，
// 避免三处各写一遍 zh/en/auto 清单而漂移。
import { UI_LANGUAGE_DEFAULT, UI_LANGUAGE_VALUES } from '../../main/ui-language';
// Agent 最近结果（lastOutcome）是英文枚举（delivered / deliver_failed / …），
// 与状态页共用 main/agent-status-view 的查表映射——已知值出双语标签、表外
// 未知值原样透出。不在设置页再写一份裸枚举直出。
import { agentOutcomeLabel } from '../../main/agent-status-view';
// 保存前判断"本次改动是否真的要求重启执行器"——与主进程共用同一份字段
// 清单（main/config-restart.ts），否则改界面语言/日志级别也会被提示
// "会立即重启执行器"，把无副作用保存说成高风险操作。R7-B 第三刀：该判据
// 随 `requestSave` 搬进 pages/config/use-config-writer.ts（页面不再直接用）。
// P3-2：IPC reject 错误消息剥 Electron 包装前缀（用户可读化）。
import { ipcErrorMessage } from '../ipc-error';
// P1-1：向导保存广播 config:changed → 表单与磁盘真值合并（磁盘覆盖基线、
// 用户未提交草稿保留）。合并策略 + 合并后的全部分支判定已随读路径搬到
// pages/config/config-source.ts（R7-B 第二刀），本页不再直接调 mergeConfigWithDisk。
// P3-5：对外地址的网卡判定与向导同源（排除链路本地/回环）。
import { pickRecommendedIp } from '../network-address';
// R7-C：纯逻辑外提（本页只留 setState 与 JSX）。这些文件不含 JSX，可被 node
// 直接执行 ⇒ 本页从「只有源码文本契约」第一次有了真行为断言
// （pages/config/pure-logic.selftest.mjs 由 test:renderer 驱动）。
import { restartRequiredFieldsDiffer } from '../../main/config-restart';
import { changedEntriesOf, dirtySectionsOf } from './config/dirty';
import { classifyConnectionTest, shouldPromptRetestAfterSave } from './config/connection-test-view';
import { type NumRule, commitFromDraft, draftOrDisplay, settleDraft, withoutKey } from './config/num-draft';
import { normalizeSearchTerm, searchResultsOf } from './config/search-index';
// CF-07：端口失焦「已钳制」与「范围错误」互斥的判定（纯函数；0/负数/非数字仍报错）。
import { portRangeErrorOf } from './config/port-range';
// CF-09：右栏「当前生效」按当前分区生成（卡片外提，连接页四项不回归）。
import EffectiveCard from './config/EffectiveCard';
// CF-08：搜索范围配置（仅搜索字段 + 字段同义词）外提，主函数不再维护两张表。
import { FIELD_SEARCH_KEYWORDS, searchFieldKeysOf } from './config/search-config';
import { fieldErrorProps } from './config/agent-matrix';
import AgentPermissionMatrix from './config/AgentPermissionMatrix';
import ConfigSearchBox from './config/ConfigSearchBox';
// Round10：本地模型配置分区（离线闭环的最后一环）——UI 与深链接收各自独立成文件，
// 本页只留 import + 挂载，守住 size-caps 棘轮预算。
import LocalModelSection from './config/LocalModelSection';
import ConfigFooter from './config/ConfigFooter';
import { useLocalModelDeepLink, useConnectionDeepLink, useConfigSectionDeepLink } from './config/use-local-model-deeplink';
import { useConfigIo } from './config/use-config-io';
// R7-B 第三刀（写路径出仓）：save / requestSave / 4 个写路径原子 / Ctrl+S 键盘
// 绑定搬到 pages/config/use-config-writer.ts；其中的**判定**分支（保存前置三态、
// 运行状态降级、saveConfig 返回值三态）在 pages/config/save-plan.ts（纯函数）。
// 本页只留：调用点、`requestSaveRef` 的**身份与 render-time 赋值**（见该文件
// 头注①：写点唯一性）、`saved` 提示态（TDZ：见下方 state 注释）、以及保存
// 三处的 JSX 接线。
import { useConfigWriter } from './config/use-config-writer';
// R7-B 第二刀（读路径出仓）：首屏 loadConfig + config:changed 合并 搬到
// pages/config/use-config-source.ts；其中的**判定**分支（textarea 草稿保留与否、
// 提示文案选择、失败文案）在 pages/config/config-source.ts（纯函数，真行为断言）。
// 本页只留 hook 调用点（见下方「配置源层」）与两处 JSX 接线（错误行 / 同步提示）。
import { listText } from './config/config-source';
import { useConfigSource } from './config/use-config-source';
// T4：JS 显式 behavior 绕过 CSS 的 reduced-motion 兜底，调用点先问系统偏好。
import { prefersReducedMotion } from '../utils/scroll-reduced';


/** python_task_multiversion：设置页诊断面（实际生效的 uv / 池，见主进程 IPC）。 */
type PythonEnvStatus = {
  uvPath: string | null;
  uvSource: 'config' | 'bundled' | 'env' | 'path';
  uvFromSystemEnv: boolean;
  /** UX-DSK-UV：显式配了 uvPath 但文件用不了——"配了却没生效"。 */
  uvConfiguredButMissing?: boolean;
  /** false = 只能由 executor-node 运行时从 PATH 兜底，**不是**缺失。 */
  uvStaticallyConfirmed?: boolean;
  interpretersDir: string;
  poolEntries: string[];
  poolReadable: boolean;
  mirrorConfigured: boolean;
  pypiConfigured: boolean;
};

/** 读取 localStorage（隐私模式 / 禁用存储时返回 null，主题回落 system 不报错）。 */
function safeThemeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * CF-14：外观 select 的初值必须与**实际已应用主题**同源。
 * theme-init / main.tsx 的优先级是「localStorage → preload 注入的 config.theme
 * 快照（bootTheme）→ system」；旧实现只看 localStorage，config.theme=dark 且
 * 未写过 localStorage 时 data-theme=dark 而 select 显示「跟随系统」。
 */
function initialThemeMode(): ThemeMode {
  return readStoredModeOrFallback(safeThemeStorage(), parseThemeMode(window.electronAPI?.bootTheme));
}

function Toggle({ id, label, checked, onChange }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="toggle">
      <input type="checkbox" id={id} aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <div className="toggle-track"><div className="toggle-thumb" /></div>
    </label>
  );
}

// R3 D-03：配置页渐进披露——超过一行半的长 hint 与多段拼贴 banner 默认收起，
// 点开 summary 才展开，把「留空即用」的用户与排障文档解耦。原生
// <details>/<summary>：零 JS、无内联事件（CSP 安全），summary 天然可聚焦、
// Enter/Space 可切换（键盘可达）。label 由调用方传 i18n 键值（双语，i18n 二期
// 收尾后必传——不再留 zh 硬编码兜底默认值）；展开内容复用 .cfg-hint 的
// 11px/text3 排版。
function HintDetails({ label, children }: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <details className="cfg-hint-details">
      <summary>{label}</summary>
      <span className="cfg-hint">{children}</span>
    </details>
  );
}

// B-03 分区重组：id 由后端字段分组改为「谁在什么时候改」的心智分组——
// 连接与身份（首次安装即填 + 名称/并发）、网络、Python、Agent（实验性；
// 「实验性」是重要成熟度信号，nav 标签不改「高级」）、关于与更新（低频
// 运维项收拢）。nav 顺序不变；`general` 更名 `about`（旧 id 无残留）。
type SectionId = 'connection' | 'network' | 'python' | 'agent' | 'localModel' | 'about';

// N-04：label/desc 不再内联中文，键进 CFG_TEXTS（cfg.section.*，双语成对）。
const SECTIONS: { id: SectionId; icon: IconName; labelKey: string; descKey: string }[] = [
  { id: 'connection', icon: 'link', labelKey: 'cfg.section.connection', descKey: 'cfg.section.connectionDesc' },
  { id: 'network',    icon: 'globe', labelKey: 'cfg.section.network', descKey: 'cfg.section.networkDesc' },
  // python_task_multiversion：内网/离线部署的关键配置面。此前这些字段
  // （uvPath / 镜像 / 池目录 / PyPI 源）虽然后端全部实现，却**没有任何 UI
  // 入口**——运维只能去手工编辑 userData 里的 config.json，实际等于不可用。
  { id: 'python',     icon: 'terminal', labelKey: 'cfg.section.python', descKey: 'cfg.section.pythonDesc' },
  { id: 'agent',      icon: 'bot', labelKey: 'cfg.section.agent', descKey: 'cfg.section.agentDesc' },
  // Round10：本地模型与 Agent 同属「运行时」心智组——离线工作台的模型来自这里，
  // 排在 agent 之后 / about 之前，工作台深链直接落到本项。
  { id: 'localModel', icon: 'spark', labelKey: 'cfg.section.localModel', descKey: 'cfg.section.localModelDesc' },
  { id: 'about',      icon: 'gear', labelKey: 'cfg.section.about', descKey: 'cfg.section.aboutDesc' },
];

// SECTION_KEYS 同时驱动 nav 的 cfg-nav-dirty 未保存圆点（B-03：字段迁到哪个
// 分区，圆点就亮在哪个 nav 项——executorName/maxConcurrentTasks 随字段迁入
// connection，autoLaunch/检查更新走独立 IPC 不入表，原「基本设置」口径不变）。
const SECTION_KEYS: Record<SectionId, string[]> = {
  connection: ['adminApiUrl', 'executorToken', 'executorName', 'maxConcurrentTasks'],
  network: ['executorHost', 'executorPort', 'executorAddressPublic', 'pullMode'],
  python: ['uvPath', 'uvPythonInstallMirror', 'uvPythonInstallDir', 'pypiRegistryUrl', 'interpreterDownloadTimeoutMs'],
  agent: ['agentEnabled', 'agentPermissionProfile', 'agentCodeExecution', 'agentHostAccess', 'agentTaskExecution', 'agentAllowedApps', 'agentAllowedDomains'],
  // 本地模型走独立 IPC（getProviders/saveProvider）+ config:save 停用，不进通用表单
  // ⇒ 没有可标脏的 form 字段，空数组只让 dirtySectionsOf 认识这个分区。
  localModel: [],
  about: ['logLevel', 'autoStartExecutor', 'notifyEnabled', 'notifyQuietHoursEnabled', 'notifyQuietStart', 'notifyQuietEnd', 'uiLanguage'],
};

// CF-08：搜索键表 = 脏点键表 + 仅搜索字段（themeMode / autoLaunch）。
// 两张表都在 pages/config/search-config.ts，避免主函数继续变大。
const SEARCH_FIELD_KEYS = searchFieldKeysOf(SECTION_KEYS);

// UI V5：左侧导航按「基础 / 运行时 / 系统」分组，组内保持原有 5 个分区顺序。
// 分组标题走 cfgx.nav.*（11px / --text3），不再是每项下方的副标题。
const NAV_GROUPS: { labelKey: string; sections: SectionId[] }[] = [
  { labelKey: 'cfgx.nav.basic', sections: ['connection', 'network'] },
  { labelKey: 'cfgx.nav.runtime', sections: ['python', 'agent', 'localModel'] },
  { labelKey: 'cfgx.nav.system', sections: ['about'] },
];

// UI V5：域名校验只做 UI 提示（不去重、不阻断保存）。字形规则与主进程
// agent/domain-allowlist.ts 同源：至少一个点、标签首尾非连字符、无通配符。
const DOMAIN_RE = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

// Agent 枚举值 → 既有双语标签键（矩阵/「当前生效」展示用，不新造文案）。
const AGENT_VALUE_LABEL_KEYS: Record<string, string> = {
  '': 'cfg.agent.followPreset',
  minimal: 'cfg.agent.profileMinimal',
  standard: 'cfg.agent.profileStandard',
  developer: 'cfg.agent.profileDeveloper',
  'ops-assist': 'cfg.agent.profileOps',
  'full-trust': 'cfg.agent.profileFull',
  off: 'cfg.agent.codeExecOff',
  sandbox: 'cfg.agent.codeExecSandbox',
  host: 'cfg.agent.codeExecHost',
  none: 'cfg.agent.hostNone',
  'app-scoped': 'cfg.agent.hostScoped',
  session: 'cfg.agent.hostSession',
  'deploy-only': 'cfg.agent.taskDeployOnly',
  'isolated-runner': 'cfg.agent.taskIsolated',
};

/**
 * i18n-DESK-01：界面语言下拉的受控值——非法/缺失（手改配置文件、旧版残值）
 * 一律显示默认值「中文」，与主进程消毒层（ENUM_FIELDS fallback: 'zh'）同口径：
 * select 的 value 必须是它自己某个 option 的 value，否则浏览器会静默显示第一项，
 * 于是"盘上的值和界面显示的值不是一回事"。
 */
function uiLanguageValue(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (UI_LANGUAGE_VALUES as readonly string[]).includes(v) ? v : UI_LANGUAGE_DEFAULT;
}

// ── V4-4（X-02）：配置改动清单 ──────────────────────────────────────
// 字段 → i18n label 键（改动清单里显示人话字段名，不露内部键名）。
// 键集 = SECTION_KEYS 的并集（新字段入分区时必须同步进这张表，否则改动
// 清单里回落显示原始键名——可见但不友好，不阻断）。
const FIELD_LABEL_KEYS: Array<[string, string]> = [
  ['adminApiUrl', 'cfg.conn.adminApiLabel'],
  ['executorToken', 'cfg.conn.tokenLabel'],
  ['executorName', 'cfg.gen.nameLabel'],
  ['maxConcurrentTasks', 'cfg.gen.maxTasksLabel'],
  ['executorHost', 'cfg.net.hostLabel'],
  ['executorPort', 'cfg.net.portLabel'],
  ['executorAddressPublic', 'cfg.net.publicLabel'],
  ['pullMode', 'cfg.net.pullToggleLabel'],
  ['uvPath', 'cfg.py.uvPathLabel'],
  ['uvPythonInstallMirror', 'cfg.py.mirrorLabel'],
  ['uvPythonInstallDir', 'cfg.py.poolDirLabel'],
  ['pypiRegistryUrl', 'cfg.py.pypiLabel'],
  ['interpreterDownloadTimeoutMs', 'cfg.py.timeoutLabel'],
  ['agentEnabled', 'cfg.agent.enableTitle'],
  ['agentPermissionProfile', 'cfg.agent.profileLabel'],
  ['agentCodeExecution', 'cfg.agent.codeExecLabel'],
  ['agentHostAccess', 'cfg.agent.hostAccessLabel'],
  ['agentTaskExecution', 'cfg.agent.taskExecLabel'],
  ['agentAllowedApps', 'cfg.agent.appsLabel'],
  ['agentAllowedDomains', 'cfg.agent.domainsLabel'],
  ['logLevel', 'cfg.gen.logLevelLabel'],
  ['uiLanguage', 'cfg.gen.uiLanguageLabel'],
  ['autoStartExecutor', 'cfg.gen.autoRunTitle'],
  ['notifyEnabled', 'cfg.gen.notifyTitle'],
  ['notifyQuietHoursEnabled', 'cfg.gen.quietHoursTitle'],
  ['notifyQuietStart', 'cfg.gen.quietStart'],
  ['notifyQuietEnd', 'cfg.gen.quietEnd'],
  // CF-08：即时生效字段（不存 form，走 localStorage / autolaunch IPC）也要能被
  // 搜索命中并显示人话标签；它们不进 SECTION_KEYS，故不参与脏点与改动清单。
  ['themeMode', 'cfg.gen.themeLabel'],
  ['autoLaunch', 'cfg.gen.autoLaunchTitle'],
];

/** 改动清单取值格式化：密钥一律掩码（改动清单不能变成密钥泄露面），数组
    展开为顿号串，空值显示「（空）」，长值截断。 */
function formatDiffValue(t: (key: string, ...args: (string | number | boolean)[]) => string, key: string, value: unknown): string {
  if (key === 'executorToken') return value ? t('cfg.footer.valueMasked') : t('cfg.footer.valueEmpty');
  let text: string;
  if (Array.isArray(value)) text = value.length > 0 ? value.join('、') : t('cfg.footer.valueEmpty');
  else if (value === '' || value === undefined || value === null) text = t('cfg.footer.valueEmpty');
  else text = String(value);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/**
 * i18n-DESK-01：这次语言设置的变化是否**真的会改变界面语言**——只有会变才
 * 重载窗口。zh → auto 在中文系统上视觉零变化，白重载一次只会丢掉「已保存」
 * 提示、让用户以为界面抽了一下。
 */
function languageChangeReloadsUi(before: unknown, after: unknown): boolean {
  const getLanguage = () => navigator.language;
  return (
    resolveRendererLocale(getLanguage, uiLanguageValue(before)) !==
    resolveRendererLocale(getLanguage, uiLanguageValue(after))
  );
}

function parseListText(value: string): string[] {
  return value.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean);
}

export default function ConfigPage() {
  // N-04：整页共用一个 locale 的文案函数（同 tray「同一轮渲染锁同语言」，
  // 杜绝混语）。i18n-DESK-01：locale 来自用户在设置页选的「界面语言」
  // （main.tsx 启动时经 config:get 灌入 i18n 的模块级设置），'auto'/未设置才按
  // navigator.language 判定。语言**不热切换**——本页只读设置、不改本次渲染的
  // 语言；保存生效后走 location.reload() 重载（见 save()）用新语言重新求值。
  const locale: RendererLocale = resolveRendererLocale(() => navigator.language);
  const t = createCfgTexts(locale);
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [savedForm, setSavedForm] = useState<Record<string, unknown>>({});
  const [allowedAppsText, setAllowedAppsText] = useState('');
  const [allowedDomainsText, setAllowedDomainsText] = useState('');
  // 首屏读取的四个结果（loaded / loadError / localIPs / externalSyncMsg）归
  // pages/config/use-config-source.ts（R7-B 第二刀，读路径）——本页从 hook 返回值
  // 消费，不再自己持有。归属边界的理由见该文件头注（effect 声明顺序是语义）。
  // 写路径的 4 个异步原子（saving / checkingSaveImpact / saveImpact / saveError）
  // 与 save / requestSave / Ctrl+S 绑定归 pages/config/use-config-writer.ts
  //（R7-B 第三刀）——本页从 hook 返回值消费，并把两处展示面回写（`set()` 清
  // "已保存"提示、`discardChanges()` 清错误行）接到它交回的 setter 上。
  // `saved` 例外：它**留在页面**——既是 #6 agentStatus effect 的依赖、又被
  // `set()`（每次编辑）清除，两者都发生在 hook 调用点之前；写路径只写它，
  // 故以 setter 注入（搬进 hook 会变成渲染期读后声明变量 ⇒ TDZ 崩）。
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  // FR-04：未保存的私网地址被「测试连接」拦下时记下该地址——保存成功且地址
  // 未再变动时提示「现在可以测试连接了」。随任何一次编辑/放弃/回滚清除。
  // 同时记下**当时**的已保存地址：保存后的提示只在「地址确实被这次保存改掉、
  // 且改成的正是被拦下的那个」时出现（判定见 connection-test-view.ts）。
  const [retestPending, setRetestPending] = useState<{ testedUrl: string; savedBefore: string } | null>(null);
  // UI V5：「当前生效」卡片里的连接耗时（只测量本页测试动作，不新增 IPC）。
  const [testLatency, setTestLatency] = useState<number | null>(null);
  // UI V5：左栏设置搜索（仅本页本地态，不持久化）。
  const [searchQuery, setSearchQuery] = useState('');
  // UI V5：搜索命中字段后，等目标分区渲染完成再滚动到 data-cfgx-field 锚点。
  const [pendingField, setPendingField] = useState<string | null>(null);
  // UI V5：失焦校验提示（仅 UI 提示，不改变既有 clamp/save 语义）。
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState<SectionId>('connection');
  // DSK-04：开机自启走独立 IPC（autolaunch:get/set，即时生效，不经保存按钮），
  // 与托盘菜单的「开机自启」复选框同源（setAutoLaunch 后主进程会 rebuildMenu）。
  const [autoLaunch, setAutoLaunch] = useState(false);
  // ⑤ 主题模式：localStorage 偏好，缺失时回落 preload 的 config.theme 快照
  //（与 theme-init/main.tsx 的 data-theme 解析同一优先级，CF-14）；切换即生效。
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialThemeMode);
  // DSK-05 / 拓展包 / 5.2：检查更新、配置导出导入、诊断报告导出的 state 与
  // 写路径已归 pages/config/use-config-io.ts（R7-B 第一刀，见下方 hook 调用点）。
  // autoLaunch 的真值留在页面：它由 loadConfig() 首屏播种（读路径）。
  // V4-4（X-02）：改动清单显隐。清单内容由 form/savedForm 派生（useMemo）。
  const [showDiff, setShowDiff] = useState(false);
  // F-34（UIUX 审计）：数值输入的「输入中草稿」。controlled-clamp 的标准毛刺：
  // onChange 立即 parseBoundedInt 会把清空/中间态立刻回填成默认值——用户想
  // 输入新值得先全选再打字。输入过程只把**原样字符串**存进草稿（显示权归
  // 草稿，含空串），form 只在得到合法整数时更新（越界先钳，保证 form 恒为
  // 合法值）；blur 才走完整 parseBoundedInt（空串=回落默认、越界钳制）并清
  // 草稿——「所见即所存」的保存语义不变，输入过程中不再被回填打断。
  const [numDrafts, setNumDrafts] = useState<Record<string, string>>({});
  // P3-7：失焦钳制的一次性可读提示（key=字段名，渲染于对应字段 hint 位）。
  // 向导对同场景有显式 portRange/portRequired 错误条，设置页此前静默改写，
  // 用户不知道自己填的值被改了。6s 自动消退（同 checkMsg 的 timer 纪律）。
  const [clampNotice, setClampNotice] = useState<Record<string, string>>({});
  const clampTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => () => {
    for (const timer of Object.values(clampTimersRef.current)) clearTimeout(timer);
  }, []);
  function reportClamp(key: string, value: number): void {
    setClampNotice((prev) => ({ ...prev, [key]: String(value) }));
    const existing = clampTimersRef.current[key];
    if (existing) clearTimeout(existing);
    clampTimersRef.current[key] = setTimeout(() => {
      setClampNotice((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      delete clampTimersRef.current[key];
    }, 6000);
  }

  /** 数值输入的受控 value：键入中显示草稿原样串，其余显示安全取值（脏值回落默认）。 */
  function numValue(key: string, value: unknown, fallback: number): string {
    return draftOrDisplay(numDrafts, key, value, fallback);
  }

  /** 数值输入 onChange：草稿原样保留 + 合法整数即时入表单（越界先钳）。 */
  function numChange(key: string, rule: NumRule, raw: string): void {
    setNumDrafts((d) => ({ ...d, [key]: raw }));
    clearFieldError(key);
    const commit = commitFromDraft(rule, raw);
    if (commit !== null) set(key, commit);
  }

  /**
   * 数值输入 onBlur：完整 parseBoundedInt 收口（空串=默认/越界钳制）+ 清草稿。
   * P3-7：越界钳制不再静默——原始输入是合法整数但被改写时给一次性提示
   * （空串/非数字回落默认是「未指定」既定语义，不算钳制，不打扰）。
   * CF-07：返回收口结果，调用方（端口）据 settled.parsed 做范围校验，
   * 不再拿钳制前的原始值再报一次范围错误。
   */
  function numBlur(key: string, rule: NumRule, raw: string): { parsed: number; clamped: boolean } {
    setNumDrafts((d) => withoutKey(d, key));
    const settled = settleDraft(rule, raw);
    if (settled.clamped) reportClamp(key, settled.parsed);
    set(key, settled.parsed);
    return settled;
  }
  const changedEntries = useMemo(
    () => changedEntriesOf(form, savedForm, FIELD_LABEL_KEYS),
    [form, savedForm],
  );
  // python_task_multiversion：进入「Python 运行环境」时拉一次诊断，显示实际
  // 生效的 uv / 池路径。刻意在切到该页时刷新而不是随表单实时联动——诊断反映
  // 的是**已保存**的配置，跟着未保存的输入框变化会误导用户。
  const [pyEnv, setPyEnv] = useState<PythonEnvStatus | null>(null);
  const [pyEnvError, setPyEnvError] = useState<string | null>(null);
  // P7b：Agent 托管状态（进入 Agent 组时拉一次——反映的是**实际运行**状态，
  // 与上方未保存的表单解耦，同 pyEnv 的"显示已保存配置"语义）。
  const [agentStatus, setAgentStatus] = useState<{
    enabled: boolean; working: boolean; processed: number;
    lastOutcome: string | null; lastEffectiveProfile: string | null;
  } | null>(null);

  // ── 配置源层（R7-B 第二刀：读路径出仓）────────────────────────────────
  // 首屏 loadConfig / 一次性提示的 6s 消退 / config:changed 合并 这三条相邻的
  // effect 已搬进 pages/config/use-config-source.ts（P1-1 + NETOPT-7⑤ + P3-10）。
  //
  // 调用点**刻意落在原首屏 loadConfig effect 的那一行**：hook 内三条 effect 按
  // 同一顺序声明，于是 9 个 effect 的声明序号逐位不变——拆分前实测「页面 8 个 +
  // use-config-io 1 个 = 9 个」，本 hook 占 #2 #3 #4（#1 的 clamp 清理在其前、
  // #5–#8 在其后、#9 在 useConfigIo 里）。不靠"反正 effect 之间无依赖"来赌：
  // 顺序本身是语义——首屏先发 getConfig()、订阅随后建立；反过来会让"首屏还没
  // 返回就先收到广播"的合并基于空基线（formRef 初值 {}）。
  //
  // 归属边界：form / savedForm 仍是本页单一真值源（hook 只收当前值与 setter，
  // 自己不持有配置数据）；requestSaveRef 的 render-time 赋值属写路径，本 hook
  // 不依赖它（也不读 saving / saveError）。
  const { loaded, loadError, localIPs, externalSyncMsg, loadConfig } = useConfigSource({
    t,
    form,
    savedForm,
    setForm,
    setSavedForm,
    setAllowedAppsText,
    setAllowedDomainsText,
    setAutoLaunch,
  });

  // 切到「Python 运行环境」页时刷新诊断（旧版 preload 无此通道时静默降级为
  // 不显示诊断块，不影响其余设置项的编辑与保存）。
  //
  // EXP-06（本轮体验审查）：抽出 refreshPyEnv()，并在**保存成功后**再调一次。
  // 原实现只在 `active` 变化时拉取，于是用户在「Python 运行环境」页改完
  // uvPath / 解释器池目录 / 下载预算并点「保存配置」后，诊断块**仍显示旧值**
  // ——而诊断块的全部意义就是回答"我配的到底生效了没有"。用户因此会怀疑
  // 保存没生效而反复保存，或者带着错误的认知去排障（看不到 uv 路径已变、
  // 池里已有解释器）。这类"改完不刷新"的缺陷不会报错，只是让用户看到的
  // 信息与真实状态不一致。
  const refreshPyEnv = useCallback(() => {
    if (typeof window.electronAPI.getPythonEnvStatus !== 'function') return () => {};
    let cancelled = false;
    setPyEnvError(null);
    window.electronAPI
      .getPythonEnvStatus()
      .then((s) => { if (!cancelled) setPyEnv(s); })
      .catch((err) => {
        if (!cancelled) setPyEnvError(ipcErrorMessage(err));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (active !== 'python') return;
    return refreshPyEnv();
  }, [active, refreshPyEnv]);

  // P7b：进入 Agent 组时拉托管状态（旧版 preload 未暴露该通道时静默降级
  // 为不显示状态行——同 getAutoLaunch 先例，不影响其余设置项）。
  // 竞态守卫（同 refreshPyEnv）：切走分区 / saved 翻转会重发请求；旧响应晚
  // 到时 cancelled 已置位，不得覆盖新状态卡。catch 仍静默降级，不弹错。
  useEffect(() => {
    if (active !== 'agent') return;
    if (typeof (window as unknown as { electronAPI?: { getAgentStatus?: () => Promise<{ enabled: boolean; working: boolean; processed: number; lastOutcome: string | null; lastEffectiveProfile: string | null }> } }).electronAPI?.getAgentStatus !== 'function') return;
    let cancelled = false;
    (window as unknown as { electronAPI: { getAgentStatus: () => Promise<{ enabled: boolean; working: boolean; processed: number; lastOutcome: string | null; lastEffectiveProfile: string | null }> } })
      .electronAPI.getAgentStatus()
      .then((s) => { if (!cancelled) setAgentStatus(s); })
      .catch(() => { if (!cancelled) return undefined; });
    return () => { cancelled = true; };
  }, [active, saved]);

  function set(key: string, value: unknown) {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
    if (key === 'adminApiUrl') { setTestResult(null); setRetestPending(null); }
    // 用户重新编辑即清掉该字段上一次的失焦校验提示（不再持续报旧错）。
    setFieldErrors((prev) => withoutKey(prev, key));
  }

  function setFieldError(key: string, message: string): void { setFieldErrors((prev) => (prev[key] === message ? prev : { ...prev, [key]: message })); }

  // ⑤ 主题切换：持久化模式 → 解析已解析主题 → 写 <html> 分面 → 镜像主进程窗口底色。
  function applyThemeMode(mode: ThemeMode): void {
    writeStoredMode(mode, safeThemeStorage());
    const resolved = resolveTheme(mode, window.matchMedia('(prefers-color-scheme: dark)').matches);
    applyThemeAttribute(document.documentElement, resolved);
    window.electronAPI?.applyTheme?.(resolved);
    // 后端镜像落盘 config.theme（不经保存按钮 / 执行器重启决策），重启后首窗底色不闪错。
    window.electronAPI?.saveTheme?.(mode);
    setThemeMode(mode);
  }

  function clearFieldError(key: string): void {
    setFieldErrors((prev) => withoutKey(prev, key));
  }

  /** UI V5：Admin API 地址失焦校验（只认 http/https；空值不报「非法」）。 */
  function validateAdminApiUrl(raw: string): void {
    if (raw.trim() !== '' && !/^https?:\/\//i.test(raw.trim())) {
      setFieldError('adminApiUrl', t('cfgx.validation.url'));
    } else {
      clearFieldError('adminApiUrl');
    }
  }

  /** UI V5：必填项失焦校验（密钥 / 执行器名称）。 */
  function validateRequired(key: string, raw: string): void {
    if (raw.trim() === '') setFieldError(key, t('cfgx.validation.required'));
    else clearFieldError(key);
  }

  /**
   * UI V5：端口区间校验——与保存路径的 1–65535 钳制同口径，但不阻断。
   * CF-07：`raw` 是用户原始输入，`settled` 是失焦收口后真正写进表单的值。
   * 99999 已被钳成 65535 并由 clampNotice 显示「已调整为 65535」，此时不再
   * 叠一条红色「端口范围」把钳制结果说成非法；0/负数/非数字仍按原规则报错。
   */
  function validatePortRange(raw: string, settled: number): void {
    if (portRangeErrorOf({ raw, settled, min: EXECUTOR_PORT.min, max: EXECUTOR_PORT.max })) {
      setFieldError('executorPort', t('cfgx.validation.port'));
    } else {
      clearFieldError('executorPort');
    }
  }

  /** UI V5：Agent 域名白名单逐条校验（逗号/换行分隔，空列表不算错）。 */
  function validateDomainList(raw: string): void {
    const entries = parseListText(raw);
    if (entries.some((entry) => entry.length > 253 || !DOMAIN_RE.test(entry))) {
      setFieldError('agentAllowedDomains', t('cfgx.validation.domain'));
    } else {
      clearFieldError('agentAllowedDomains');
    }
  }

  // 搜索命中字段后：分区已切过去，下一帧把目标行滚到视野中央并聚焦目标控件。
  useEffect(() => {
    if (!pendingField) return;
    const field = pendingField;
    setPendingField(null);
    const target = document.querySelector(`[data-cfgx-field="${field}"]`);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      const ctrl = target.querySelector<HTMLElement>('input, select, textarea, button');
      ctrl?.focus({ preventScroll: true });
      target.classList.remove('cfgx-row-flash');
      void target.offsetWidth;
      target.classList.add('cfgx-row-flash');
    }
  }, [pendingField, active]);

  const dirtySections = dirtySectionsOf(form, savedForm, SECTIONS, SECTION_KEYS);
  const isDirty = dirtySections.size > 0;

  // ── 配置写路径（R7-B 第三刀：写路径出仓）──────────────────────────────
  // save / requestSave / 4 个写路径原子 / Ctrl+Cmd+S 键盘绑定 已搬进
  // pages/config/use-config-writer.ts；判定分支（保存前置三态、运行状态降级、
  // saveConfig 返回值三态）在 pages/config/save-plan.ts（纯函数）。
  //
  // 调用点**刻意落在原 Ctrl/Cmd+S 键盘 effect 的那一行**：hook 体内只声明那 1 条
  // effect，于是 9 个 effect 的声明序号逐位不变（本 hook 占 #8，#9 在 useConfigIo）。
  //
  // `requestSaveRef` 的**身份与 render-time 赋值留在本页**（该文件头注①：写点
  // 唯一性）：hook 通过 `deps.requestSaveRef` 拿到同一个对象、只在 onKeyDown
  // 体内读 `.current`，自己从不赋值。故「每次 render 刷新成最新 requestSave」
  // 仍由下面那一行赋值承担，与拆分前逐字一致。
  //
  // Alt+1..6 的分区表与 setActive 是页面的（hook 只管"按键 → 序号"）；
  // onSwitchSection 用 useCallback([]) 锁住身份，否则键盘 effect 每渲染重挂。
  // CF-13：序号可能来自 Alt+7..9（hook 按 1–9 收键），越界时保持当前分区。
  const onSwitchSection = useCallback((index: number) => {
    setActive((prev) => SECTIONS[index]?.id ?? prev);
  }, []);
  // 工作台「去配置本地模型」：切 tab 后落到本分区（早到事件由 pending 标记补跳）。
  const localModelFromWorkbench = useLocalModelDeepLink(useCallback(() => setActive('localModel'), []));
  useConnectionDeepLink(useCallback(() => setActive('connection'), []));
  // LG-25「相关设置」：历史页直达 Python / 网络分区（白名单由 hook 保证）。
  useConfigSectionDeepLink(useCallback((section) => setActive(section), []));
  // 初值只服务于"首次渲染、监听器尚未可能被触发"的那一瞬（渲染期紧接着就被
  // 赋值成真正的 requestSave）——留空实现在于让类型不必带 null 分支。
  const requestSaveRef = useRef<() => Promise<void>>(async () => {});
  // CF-11：确认条关闭后的焦点归还目标（保存按钮在确认条打开期间 disabled，
  // 「查看更改」是同一 footer 里的可聚焦兜底）。
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const viewChangesRef = useRef<HTMLButtonElement>(null);
  // T1：确认条开合由页面写入 ref，hook 在事件体内读最新值（避免解构语句内 TDZ）。
  const confirmOpenRef = useRef(false);
  const {
    saving, checkingSaveImpact, saveImpact, saveError,
    setSaveImpact, setSaveError, save, requestSave,
  } = useConfigWriter({
    t, form, savedForm, isDirty, confirmOpenRef,
    setSavedForm, setSaved, refreshPyEnv, requestSaveRef, languageChangeReloadsUi, onSwitchSection,
  });
  confirmOpenRef.current = saveImpact !== null;
  requestSaveRef.current = requestSave;

  async function test() {
    setTesting(true); setTestResult(null); setTestLatency(null); setRetestPending(null);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // 地址在请求期间被改动时，结果与输入框不再对应——丢弃，不给出错误的保存引导。
    const testedUrl = String(form.adminApiUrl || '').trim();
    try {
      const r = await window.electronAPI.testConnection(String(form.adminApiUrl || ''));
      setTestResult(r);
      // FR-04：未保存的私网地址被安全策略拦下不是「连接失败」——记下地址，由
      // 行内改用中性提示 + 保存入口（文案归类见 connection-test-view.ts）。
      if (classifyConnectionTest(r).needsSave) {
        setRetestPending({ testedUrl, savedBefore: String(savedForm.adminApiUrl ?? '') });
      }
      if (r.ok) {
        const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        setTestLatency(Math.max(0, Math.round(finishedAt - startedAt)));
      }
    } catch (err) {
      setTestResult({ ok: false, message: ipcErrorMessage(err) });
    } finally {
      setTesting(false);
    }
  }

  // V4-4（X-02）：放弃修改——回滚到最近一次保存的值。allowedApps/Domains 的
  // textarea 草稿是独立 state，必须一并回滚；数值输入的键入草稿（F-34）与
  // 连接测试结果随 URL 回滚失效。
  function discardChanges() {
    setForm(savedForm);
    setAllowedAppsText(listText(savedForm.agentAllowedApps));
    setAllowedDomainsText(listText(savedForm.agentAllowedDomains));
    setNumDrafts({});
    setFieldErrors({});
    setClampNotice({});
    for (const timer of Object.values(clampTimersRef.current)) clearTimeout(timer);
    clampTimersRef.current = {};
    setTestResult(null);
    setRetestPending(null);
    setShowDiff(false);
    setSaveError(null);
  }

  // ── 配置 IO 层（R7-B 第一刀：按读写路径分层，只抽最独立的一簇）──────────
  // 检查更新 / 配置导出导入 / 诊断报告导出 的 7 个 state 与写路径已搬进
  // pages/config/use-config-io.ts；结果归一在 pages/config/io-result.ts
  //（纯函数，由 pages/config/io-result.selftest.mjs 真执行断言）。
  // 归属边界：本簇不参与「配置值读写时序」——首屏 loadConfig / config:changed
  // 合并（读路径）在 use-config-source，save / requestSave（写路径）在
  // use-config-writer，本簇只做导出/导入/诊断与开机自启。
  //
  // 调用点刻意落在原 checkMsgTimerRef + 卸载清理 effect 所在的位置：hook 里
  // 那唯一一个 useEffect（F-38 定时器清理）因此保持**相同的声明序号**，不靠
  // "effect 之间反正无依赖"来赌顺序。
  //
  // 导入成功后要回写页面的表单/基线/textarea 草稿/测试结果——那是页面的状态，
  // 故以回调注入，并把出口收成一个可判别对象（ImportApplyOutcome）：hook 只问
  // "续行还是中止"，不按来源分支。
  // A-3：主进程在「当前安装形态不支持自更新」时回 ok:false + 稳定哨兵
  // （deb/rpm 等非 AppImage 安装：electron-updater 直接 resolve(null)、不发
  // 任何事件）。哨兵字面量与它的 i18n 映射留在本页——哨兵是**跨进程契约**
  // （主进程 ipc-handlers.ts 回的是同一个字面量），文案解析属于语言层；
  // 分支判定本身在 pages/config/io-result.ts（纯函数，可真执行断言）。
  const updateCheckTexts = {
    initiated: t('cfg.gen.checkInitiated'),
    unsupportedInstall: t('cfg.gen.updateUnsupportedInstall'),
    unsupportedSentinel: 'UPDATER_UNSUPPORTED_INSTALL',
  };
  const {
    checking, checkMsg, checkUpdate,
    ioBusy, ioMsg, ioSupported, exportConfig, importConfig,
    diagBusy, diagMsg, diagSupported, exportDiagnostics,
    toggleAutoLaunch,
  } = useConfigIo({
    t,
    updateCheckTexts,
    setAutoLaunch,
    refreshPyEnv,
    applyImportedConfig: (cfg) => {
      setForm(cfg);
      setSavedForm(cfg);
      setAllowedAppsText(listText(cfg.agentAllowedApps));
      setAllowedDomainsText(listText(cfg.agentAllowedDomains));
      setFieldErrors({});
      setClampNotice({});
      setTestResult(null);
      // i18n-DESK-01：备份文件里可能带着另一种界面语言——导入后同样需要重载
      // 才能生效（同 save() 的口径），否则用户看到"导入成功"但界面没变。
      if (languageChangeReloadsUi(savedForm.uiLanguage, cfg.uiLanguage)) {
        window.location.reload();
        return { kind: 'reload' };
      }
      return { kind: 'applied' };
    },
  });

  // ── UI V5：设置搜索 / 「当前生效」派生数据 ─────────────────────────
  // 搜索范围 = 分区名 + 该分区字段名（标签走既有双语表）。空词不显示结果。
  const searchTerm = normalizeSearchTerm(searchQuery);
  const searchResults = searchResultsOf({
    query: searchTerm,
    sections: SECTIONS,
    sectionKeys: SEARCH_FIELD_KEYS,
    fieldLabelKeys: FIELD_LABEL_KEYS,
    fieldKeywords: FIELD_SEARCH_KEYWORDS,
    t,
  });

  function pickSearchResult(result: { kind: 'section' | 'field'; id: string; section: SectionId }): void {
    setActive(result.section);
    setSearchQuery('');
    if (result.kind === 'field') setPendingField(result.id);
  }

  function agentValueLabel(value: unknown, fallback = ''): string {
    const raw = String(value ?? '') || fallback;
    const key = AGENT_VALUE_LABEL_KEYS[raw];
    return key ? t(key) : raw;
  }

  // 「当前生效」里的重启提示：与主进程/写路径共用 config-restart 单一真值源
  // （含连接/网络/并发与 5 个 Python 字段，不与实际重启行为漂移）。
  const effectiveRestartDirty = restartRequiredFieldsDiffer(savedForm, form);

  // FR-04：当前这条测试结果是否为「未保存的私网地址被拦下」。此时不按失败呈现
  //（行内给中性提示 + 保存入口；右栏「当前生效」回到「未测试」且不回显拒绝原文）。
  // 被拦下的那条结果在地址保存后即**过期**：此后不再显示「保存后即可测试」，
  // 改为下面的「现在可以测试连接了」——保存流程本身（use-config-writer）
  // 不认识连接测试状态，这一步换页在渲染期由 savedForm 派生，不新增 effect
  //（本页 useEffect 的声明序号是被 selftest 钉住的语义，见 use-config-source 头注）。
  const blockedResult = testResult !== null && classifyConnectionTest(testResult).needsSave;
  const blockedAddressSaved = retestPending !== null
    && String(savedForm.adminApiUrl ?? '').trim() === retestPending.testedUrl;
  const needsSaveNotice = blockedResult && !blockedAddressSaved;
  // 右栏「当前生效」状态卡所依据的结果：被拦下的那一条不参与（它不是连接结果）。
  const effectiveResult = blockedResult ? null : testResult;
  // FR-04：保存成功后的「现在可以测试连接了」——地址刚被保存且此前未能测试。
  // 三个条件（此前被拦下 / 已保存地址变成了被拦下的那个 / 表单已无未保存改动）
  // 缺一不提示，其它任何保存都不会冒出这句话。
  const promptRetest = retestPending !== null
    && shouldPromptRetestAfterSave({
      pendingRetest: true,
      testedUrl: retestPending.testedUrl,
      savedBefore: retestPending.savedBefore,
      savedAfter: savedForm.adminApiUrl,
    })
    && !isDirty;

  // CF-09：连接页「当前生效」的 Agent 档位——可见文本走双语，原枚举退到
  // data-*（agent-matrix.selftest 钉住这个契约，节点由 EffectiveCard 挂载）。
  const agentRawNode = (
    <dd data-raw-enum={String(savedForm.agentPermissionProfile || 'minimal')}>
      {agentValueLabel(savedForm.agentPermissionProfile, 'minimal')}
    </dd>
  );

  if (!loaded) return (
    <div className="page-loading">{t('cfg.common.loading')}</div>
  );

  // UX-DSK-NUM：端口/并发数等数值一律走 displayNumber —— 状态里若残留 NaN/null
  // （旧配置或 IPC 脏值），显示与保存必须指向同一个值。
  const port = displayNumber(form.executorPort, EXECUTOR_PORT.fallback);

  return (
    <div className="cfg-layout">

      {/* 侧边导航：搜索 + 分组（基础 / 运行时 / 系统）。
          e2e 依赖的 cfg-nav / cfg-nav-item / cfg-nav-text / cfg-nav-label /
          cfg-nav-icon / cfg-nav-dirty 类名全部保留。 */}
      <nav className="cfg-nav">
        <ConfigSearchBox
          query={searchQuery}
          term={searchTerm}
          results={searchResults}
          sectionLabelOf={(id) => t(SECTIONS.find((section) => section.id === id)?.labelKey ?? '')}
          onQueryChange={setSearchQuery}
          onPick={pickSearchResult}
          t={t}
        />
        {NAV_GROUPS.map((group) => (
          <div className="cfgx-nav-group" key={group.labelKey}>
            <div className="cfgx-nav-group-title">{t(group.labelKey)}</div>
            {group.sections.map((id) => {
              const section = SECTIONS.find((entry) => entry.id === id);
              if (!section) return null;
              return (
                <button
                  key={section.id}
                  className={`cfg-nav-item${active === section.id ? ' active' : ''}`}
                  onClick={() => setActive(section.id)}
                >
                  <span className="cfg-nav-icon"><Icon name={section.icon} /></span>
                  <span className="cfg-nav-text">
                    <span className="cfg-nav-label">
                      {t(section.labelKey)}
                      {dirtySections.has(section.id) && (
                        <span
                          className="cfg-nav-dirty"
                          title={t('cfg.common.unsavedDotTitle')}
                          aria-label={t('cfg.common.unsavedDotAria')}
                        />
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* 内容区 */}
      <div className="cfg-body">
        <div className="cfg-scroll">
          <div className="cfg-scroll-inner">

          {/* NETOPT-7⑤：首屏配置读取失败——脱离「加载中」后必须把原因呈现出来，
              否则用户看到的是一张"空表单"而无从知晓读取失败（复用 cfg-save-error
              同型错误行；不与保存失败的 state 合并，避免文案前缀撒谎）。 */}
          {loadError && (
            <div className="cfg-save-error" role="alert">
              <Icon name="warning" className="icon-xs" /> {loadError}
              {/* P3-10：读取失败给重试入口（对齐 History/Apps/日志区口径）——
                  此前只能重启应用来重载窗口。 */}
              <button type="button" className="btn btn-sm" onClick={() => loadConfig()}>{t('ui.retry')}</button>
            </div>
          )}
          {/* P1-1：向导改写配置后表单基线已随磁盘刷新的一次性提示（差异可见：
              更新字段数 + 是否有用户草稿被保留）。 */}
          {externalSyncMsg && <div className="cfg-unsaved" role="status"><span aria-hidden="true" />{externalSyncMsg}</div>}

          {/* V4-3（V-02）：分区内容收进 cfg-section（cfg-main + cfg-aside 双栏）。
              ≥1400px 宽屏：主列放字段组、右上下文栏放诊断/引导/低频说明——
              2000px 下右半不再空转；<1400px 退化为单列（aside 顺流到主列之后）。 */}
          {active === 'connection' && (
            <div className="cfg-section">
              <PageHeader
                icon={<Icon name="link" />}
                title={t('cfg.conn.title')}
                meta={t('cfg.conn.subtitle')}
              />

              <div className="cfg-main">
              <div className="cfgx-panel">
                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.conn.groupPlatform')}</div>
                  <SettingRow
                    label={t('cfg.conn.adminApiLabel')}
                    field="adminApiUrl"
                    error={fieldErrors.adminApiUrl}
                    hint={t('cfg.conn.adminApiHint')}
                  >
                    <div className="cfgx-inline">
                      <input aria-label={t('cfg.conn.adminApiLabel')} {...fieldErrorProps(fieldErrors, 'adminApiUrl')} placeholder="http://192.168.1.10:3001"
                        value={String(form.adminApiUrl || '')}
                        onChange={(e) => set('adminApiUrl', e.target.value)}
                        onBlur={(e) => validateAdminApiUrl(e.target.value)} />
                      <button className="btn cfg-test-button" onClick={test} disabled={testing}>
                        {testing ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.conn.testing')}</> : <><Icon name="zap" /> {t('cfg.conn.test')}</>}
                      </button>
                    </div>
                    {testResult && needsSaveNotice && (
                      <div className="cfgx-needs-save" role="status" data-testid="cfg-private-addr-notice">
                        <Icon name="clock" className="icon-xs" />
                        <span className="cfgx-needs-save-text">{t('cfg.conn.privateNeedsSave')}</span>
                        {/* 复用页脚同一条保存流程（requestSave：含运行中执行器的重启
                            确认条与全部保存前校验），禁用条件与页脚「保存配置」逐字一致。 */}
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid="cfg-private-addr-save"
                          onClick={() => void requestSave()}
                          disabled={saving || checkingSaveImpact || !isDirty || saveImpact !== null}
                        >
                          {saving ? t('cfg.footer.saving') : t('cfg.conn.privateSaveAction')}
                        </button>
                      </div>
                    )}
                    {testResult && !needsSaveNotice && (
                      <div className={`test-result ${testResult.ok ? 'ok' : 'fail'}`}>
                        <Icon name={testResult.ok ? 'check' : 'close'} className="icon-xs" /> {testResult.message}
                      </div>
                    )}
                    {/* FR-04(c)：地址刚被保存、此前被拦下的那次测试现在可以做了。
                        只在 promptRetest 为真时出现（其它保存不会有这句提示）。 */}
                    {promptRetest && (
                      <div className="cfgx-needs-save is-ready" role="status" data-testid="cfg-retest-ready">
                        <Icon name="check" className="icon-xs" />
                        <span className="cfgx-needs-save-text">{t('cfg.conn.retestReady')}</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid="cfg-retest-action"
                          onClick={() => void test()}
                          disabled={testing}
                        >
                          {testing ? t('cfg.conn.testing') : t('cfg.conn.retestAction')}
                        </button>
                      </div>
                    )}
                  </SettingRow>
                </div>

                {/* B-03：executorName / maxConcurrentTasks 自原「基本设置」迁入——
                    与密钥同属「装好后一次性填好的执行器自身属性」，页头即「连接与身份」；
                    原「身份与并发」组随字段迁走，组标题沿用此处（键值改「身份与并发」）。 */}
                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.conn.groupIdentity')}</div>
                  <SettingRow
                    label={t('cfg.conn.tokenLabel')}
                    field="executorToken"
                    error={fieldErrors.executorToken}
                    hint={t('cfg.conn.tokenHint')}
                  >
                    <input aria-label={t('cfg.conn.tokenLabel')} {...fieldErrorProps(fieldErrors, 'executorToken')} type="password" placeholder={t('cfg.conn.tokenPlaceholder')}
                      value={String(form.executorToken || '')}
                      onChange={(e) => set('executorToken', e.target.value)}
                      onBlur={(e) => validateRequired('executorToken', e.target.value)} />
                  </SettingRow>

                  <div className="cfgx-row-pair">
                    <SettingRow
                      label={t('cfg.gen.nameLabel')}
                      field="executorName"
                      error={fieldErrors.executorName}
                      hint={t('cfg.gen.nameHint')}
                      compact
                    >
                      <input aria-label={t('cfg.gen.nameLabel')} {...fieldErrorProps(fieldErrors, 'executorName')} placeholder={t('cfg.gen.namePlaceholder')}
                        value={String(form.executorName || '')}
                        onChange={(e) => set('executorName', e.target.value)}
                        onBlur={(e) => validateRequired('executorName', e.target.value)} />
                    </SettingRow>

                    <SettingRow
                      label={t('cfg.gen.maxTasksLabel')}
                      field="maxConcurrentTasks"
                      hint={clampNotice.maxConcurrentTasks
                        ? <span role="status">{t('cfg.error.clamped', clampNotice.maxConcurrentTasks)}</span>
                        : t('cfg.gen.maxTasksHint')}
                      compact
                    >
                      {/* UX-DSK-NUM：原实现 `parseInt(e.target.value, 10)` 无兜底——
                          清空输入框得到 NaN，显示层 `Number(form.x || 10)` 仍渲染 10，
                          于是"界面显示 10、实际保存 NaN"。NaN 经 IPC 序列化为 null，
                          主进程写入时撞 electron-store 的 schema 校验整次抛出。
                          这里与保存路径同源：留空 = 回落默认 10，越界钳到 1–100。
                          F-34：夹紧时机后移到 blur——键入过程显示草稿原样串
                          （含空串），不再清空即回填默认。 */}
                      <input aria-label={t('cfg.gen.maxTasksLabel')} className="input" type="number" min={1} max={100}
                        value={numValue('maxConcurrentTasks', form.maxConcurrentTasks, MAX_CONCURRENT_TASKS.fallback)}
                        onChange={(e) => numChange('maxConcurrentTasks', MAX_CONCURRENT_TASKS, e.target.value)}
                        onBlur={(e) => numBlur('maxConcurrentTasks', MAX_CONCURRENT_TASKS, e.target.value)} />
                    </SettingRow>
                  </div>
                </div>
              </div>
              </div>

              <aside className="cfg-aside">
                <EffectiveCard
                  section="connection"
                  saved={savedForm}
                  agentLabel={agentValueLabel(savedForm.agentPermissionProfile, 'minimal')}
                  agentRawNode={agentRawNode}
                  portFallback={EXECUTOR_PORT.fallback}
                  concurrencyFallback={MAX_CONCURRENT_TASKS.fallback}
                  effectiveResult={effectiveResult}
                  testLatency={testLatency}
                  isDirty={isDirty}
                  restartDirty={effectiveRestartDirty}
                  t={t}
                />
                {/* G-01 同源引导：首次配置的三步路标（宽屏右栏/窄屏文末）。
                    UI V5 审计：默认收起为一行 summary，避免与「当前生效」抢首屏；
                    内容（三步 + 重跑向导）完整保留，展开即可见。 */}
                <details className="cfg-guide-card cfgx-guide">
                  <summary className="cfgx-guide-summary">
                    <Icon name="bulb" className="icon-xs" /> {t('cfg.conn.guideTitle')}
                  </summary>
                  <ol className="cfg-guide-steps">
                    <li>{t('cfg.conn.guideStep1')}</li>
                    <li>{t('cfg.conn.guideStep2')}</li>
                    <li>{t('cfg.conn.guideStep3')}</li>
                  </ol>
                  {/* 重新运行初始化向导（2026-10-13 用户需求）：已配置过的机器
                      也能再走一遍引导。向导表单预填当前配置、未保存前关闭不
                      改动任何配置；保存走既有 save-and-close-wizard 链路。
                      旧版 preload 缺通道时隐藏（EXP-09 容错口径）。 */}
                  {typeof window.electronAPI.openWizard === 'function' && (
                    <button
                      type="button"
                      className="btn btn-sm cfg-guide-rerun"
                      onClick={() => { void window.electronAPI.openWizard?.(); }}
                    >
                      <Icon name="refresh" className="icon-xs" /> {t('cfg.conn.rerunWizard')}
                    </button>
                  )}
                </details>
              </aside>
            </div>
          )}

          {active === 'network' && (
            <div className="cfg-section">
              <PageHeader
                icon={<Icon name="globe" />}
                title={t('cfg.net.title')}
                meta={t('cfg.net.subtitle')}
              />

              <div className="cfg-main">
              <div className="cfgx-panel">
                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.net.groupListen')}</div>
                  <div className="cfgx-row-pair">
                    <SettingRow
                      label={t('cfg.net.hostLabel')}
                      field="executorHost"
                      hint={t('cfg.net.hostHint')}
                      compact
                    >
                      {/* P2-2：bind host 此前只在向导里硬编码 0.0.0.0、设置页无入口，
                          用户事后无法修改。它直接决定子进程的 BIND_ADDRESS。 */}
                      <input aria-label={t('cfg.net.hostLabel')} className="input" placeholder="0.0.0.0"
                        value={String(form.executorHost || '0.0.0.0')}
                        onChange={(e) => set('executorHost', e.target.value)}
                        onBlur={(e) => {
                          // 留空会让子进程拿到空 BIND_ADDRESS 并回落 127.0.0.1
                          // （只听本机、永远收不到推送）——强制回到安全默认 0.0.0.0。
                          if (!e.target.value.trim()) set('executorHost', '0.0.0.0');
                        }} />
                    </SettingRow>
                    <SettingRow
                      label={t('cfg.net.portLabel')}
                      field="executorPort"
                      error={fieldErrors.executorPort}
                      hint={clampNotice.executorPort
                        ? <span role="status">{t('cfg.error.clamped', clampNotice.executorPort)}</span>
                        : null}
                      compact
                    >
                      {/* 与「最大并发任务数」同源缺陷：清空输入框 → NaN → 显示 8002
                          却保存 null。留空回落默认端口；失焦时把 1–65535 之外的值
                          钳回（HTML min/max 不阻止手输/粘贴）。F-34：夹紧时机后移
                          到 blur——键入过程显示草稿原样串（含空串），不再清空即
                          回填默认；显示层仍走 numValue（脏值回落默认）。 */}
                      <input aria-label={t('cfg.net.portLabel')} {...fieldErrorProps(fieldErrors, 'executorPort')} type="number" min={1} max={65535} value={numValue('executorPort', form.executorPort, EXECUTOR_PORT.fallback)}
                        onChange={(e) => numChange('executorPort', EXECUTOR_PORT, e.target.value)}
                        onBlur={(e) => {
                          const settled = numBlur('executorPort', EXECUTOR_PORT, e.target.value);
                          validatePortRange(e.target.value, settled.parsed);
                        }} />
                    </SettingRow>
                  </div>
                </div>

                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.net.groupPublic')}</div>
                  <SettingRow
                    label={t('cfg.net.publicLabel')}
                    field="executorAddressPublic"
                    hint={t('cfg.net.publicHint')}
                  >
                    {/* 此前 placeholder 写「留空自动检测」，但主进程**没有任何自动
                        检测**：留空会把 executorHost 的默认值 `0.0.0.0` 注册出去，而
                        admin-api 把 0.0.0.0 归为 reserved 并**无条件拒绝**
                        （safe-http.util 的 assertSafeExecutorUrl，即便开了私网开关也
                        不放行）。用户照 placeholder 做，得到的是一个注册成功、
                        显示在线、却永远派发不到的执行器。文案改为如实说明，
                        并在留空时自动填入第一块网卡（下方已有 IP 快速填入）；
                        主进程构造子进程 env 时还会再兜底一次（buildExecutorChildEnv）。 */}
                    <input aria-label={t('cfg.net.publicLabel')} className="input" placeholder={t('cfg.net.publicPlaceholder')}
                      value={String(form.executorAddressPublic || '')}
                      onChange={(e) => set('executorAddressPublic', e.target.value)}
                      onBlur={(e) => {
                        // 留空时用第一块**可对外注册**的网卡兜底（而不是让
                        // 0.0.0.0 流到注册请求）。P3-5：与向导 D-04 同源判定
                        // （network-address.ts）——链路本地（169.254.*）与回环
                        // （127.*）不能作为对外地址，此前取 localIPs[0] 会把
                        // 这类地址填出去（与向导口径漂移）。无可推荐地址时
                        // 保留空串（用户手填），不静默填一个不可达值。
                        if (!e.target.value.trim()) {
                          const recommended = pickRecommendedIp(localIPs);
                          if (recommended) set('executorAddressPublic', `${recommended}:${port}`);
                        }
                      }} />
                  </SettingRow>

                  {localIPs.length > 0 && (
                    <SettingRow
                      label={t('cfg.net.ipPickerLabel')}
                      field="executorAddressPublicPicker"
                    >
                      <div className="ip-picker">
                        {/* P3-5：与失焦自动填充同源——链路本地/回环地址不进
                            快速选择（注册到中台后不可达），同 pickRecommendedIp */}
                        {localIPs.filter((ip) => !ip.startsWith('169.254.') && !ip.startsWith('127.')).map((ip) => {
                          const full = `${ip}:${port}`;
                          const sel = String(form.executorAddressPublic || '') === full;
                          return (
                            <button
                              type="button"
                              key={ip}
                              className={`ip-chip${sel ? ' selected' : ''}`}
                              onClick={() => set('executorAddressPublic', full)}
                              aria-pressed={sel}
                              aria-label={`${full}${sel ? t('cfg.net.ipChipSelected') : t('cfg.net.ipChipUse')}`}
                            >
                              {full}
                            </button>
                          );
                        })}
                      </div>
                    </SettingRow>
                  )}

                  {/* ARCH-33（ADR-016）：pull 回连模式。
                      桌面端的典型部署是「公网中台 + 内网办公机」，而办公机在 NAT 后
                      根本没有可填的公网地址——push 模式下 admin 每次拨入都超时
                      （生产实证 "Failed to reach executor after 3 attempts"）。
                      回连模式由执行器主动长轮询，中台无需反向连入。 */}
                  <SettingRow
                    label={t('cfg.net.pullTitle')}
                    field="pullMode"
                    hint={t('cfg.net.pullDesc')}
                  >
                    <Toggle id="pullMode" label={t('cfg.net.pullToggleLabel')} checked={form.pullMode === true}
                      onChange={(v) => set('pullMode', v)} />
                  </SettingRow>
                </div>
              </div>
              </div>

              <aside className="cfg-aside">
                <EffectiveCard
                  section="network"
                  saved={savedForm}
                  agentLabel={agentValueLabel(savedForm.agentPermissionProfile, 'minimal')}
                  agentRawNode={agentRawNode}
                  portFallback={EXECUTOR_PORT.fallback}
                  concurrencyFallback={MAX_CONCURRENT_TASKS.fallback}
                  effectiveResult={effectiveResult}
                  testLatency={testLatency}
                  isDirty={isDirty}
                  restartDirty={effectiveRestartDirty}
                  t={t}
                />
              </aside>
            </div>
          )}

          {active === 'python' && (
            <div className="cfg-section">
              <PageHeader
                icon={<Icon name="terminal" />}
                title={t('cfg.py.title')}
                meta={t('cfg.py.subtitle')}
              />

              <div className="cfg-main">
              <div className="cfgx-panel">
                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.py.groupSource')}</div>
                  <SettingRow
                    label={t('cfg.py.uvPathLabel')}
                    field="uvPath"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.py.uvPathHint')}</HintDetails>}
                  >
                    <input aria-label={t('cfg.py.uvPathLabel')} className="input" placeholder={t('cfg.py.uvPathPlaceholder')}
                      value={String(form.uvPath || '')}
                      onChange={(e) => set('uvPath', e.target.value)} />
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.py.mirrorLabel')}
                    field="uvPythonInstallMirror"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.py.mirrorHint')}</HintDetails>}
                  >
                    <input aria-label={t('cfg.py.mirrorLabel')} className="input" placeholder={t('cfg.py.mirrorPlaceholder')}
                      value={String(form.uvPythonInstallMirror || '')}
                      onChange={(e) => set('uvPythonInstallMirror', e.target.value)} />
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.py.poolDirLabel')}
                    field="uvPythonInstallDir"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.py.poolDirHint')}</HintDetails>}
                  >
                    <input aria-label={t('cfg.py.poolDirLabel')} className="input" placeholder={t('cfg.py.poolDirPlaceholder')}
                      value={String(form.uvPythonInstallDir || '')}
                      onChange={(e) => set('uvPythonInstallDir', e.target.value)} />
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.py.pypiLabel')}
                    field="pypiRegistryUrl"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.py.pypiHint')}</HintDetails>}
                  >
                    <input aria-label={t('cfg.py.pypiLabel')} className="input" placeholder={t('cfg.py.pypiPlaceholder')}
                      value={String(form.pypiRegistryUrl || '')}
                      onChange={(e) => set('pypiRegistryUrl', e.target.value)} />
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.py.timeoutLabel')}
                    field="interpreterDownloadTimeoutMs"
                    hint={clampNotice.interpreterDownloadTimeoutMs
                      ? <span role="status">{t('cfg.error.clamped', clampNotice.interpreterDownloadTimeoutMs)}</span>
                      : t('cfg.py.timeoutHint')}
                  >
                    <input aria-label={t('cfg.py.timeoutLabel')} className="input" type="number" min={0}
                      value={numValue('interpreterDownloadTimeoutMs', form.interpreterDownloadTimeoutMs, DOWNLOAD_TIMEOUT_MS.fallback)}
                      onChange={(e) => numChange('interpreterDownloadTimeoutMs', DOWNLOAD_TIMEOUT_MS, e.target.value)}
                      onBlur={(e) => numBlur('interpreterDownloadTimeoutMs', DOWNLOAD_TIMEOUT_MS, e.target.value)} />
                  </SettingRow>
                </div>
              </div>
              </div>

              <aside className="cfg-aside">
                {/* 诊断块：显示**已保存配置**下实际生效的 uv / 池。这是排查
                    "配置了却没生效"最快的一手信息（uvPath 指错、自带 uv 缺失、
                    池被配到工作目录等）。 */}
                <div className="cfgx-aside-title">
                  <Icon name="terminal" className="icon-xs" /> {t('cfgx.python.statusTitle')}
                </div>
                {pyEnv && (
                  <div className={`py-env-status ${
                    pyEnv.uvConfiguredButMissing
                      ? 'warn'
                      : pyEnv.uvPath || pyEnv.uvFromSystemEnv ? 'ok' : 'warn'
                  }`}>
                    <div className="py-env-row">
                      <span className="py-env-key">uv</span>
                      <span className="py-env-val">
                        {pyEnv.uvPath
                          ? <><code>{pyEnv.uvPath}</code>
                              <em>
                                {pyEnv.uvSource === 'config'
                                  ? (pyEnv.uvConfiguredButMissing
                                      ? t('cfg.py.uvFromConfigBroken')
                                      : t('cfg.py.uvFromConfig'))
                                  : pyEnv.uvSource === 'bundled' ? t('cfg.py.uvBundled') : ''}
                              </em>
                            </>
                          : pyEnv.uvFromSystemEnv
                            ? <><code>{t('cfg.py.uvSystemKey')}</code><em>{t('cfg.py.uvFromSystem')}</em></>
                            // UX-DSK-UV：既没显式配置也没自带 uv 时，**不等于缺失**——
                            // executor-node 启动后还会实跑 `uv --version` 做 PATH
                            // 探测。原实现一律显示"未找到 uv"，在 uv 装在 PATH 上的
                            // 机器上给出假的致命告警（诊断比没有诊断更误导）。
                            : <em className={pyEnv.uvStaticallyConfirmed === false ? '' : 'py-env-missing'}>
                                {pyEnv.uvStaticallyConfirmed === false
                                  ? t('cfg.py.uvRuntimeLookup')
                                  : t('cfg.py.uvMissing')}
                              </em>}
                      </span>
                    </div>
                    <div className="py-env-row">
                      <span className="py-env-key">{t('cfg.py.poolKey')}</span>
                      <span className="py-env-val">
                        <code>{pyEnv.interpretersDir}</code>
                        {!pyEnv.poolReadable
                          ? <em className="py-env-missing">{t('cfg.py.poolUnreadable')}</em>
                          : pyEnv.poolEntries.length > 0
                            ? <em>{t('cfg.py.poolReady', pyEnv.poolEntries.length, pyEnv.poolEntries.join('、'))}</em>
                            : <em>{t('cfg.py.poolEmpty')}</em>}
                      </span>
                    </div>
                    <div className="py-env-row">
                      <span className="py-env-key">{t('cfg.py.mirrorKey')}</span>
                      <span className="py-env-val">
                        {pyEnv.mirrorConfigured
                          ? <em>{t('cfg.py.mirrorConfigured')}</em>
                          : <em>{t('cfg.py.mirrorMissing')}</em>}
                        {' · '}
                        {pyEnv.pypiConfigured
                          ? <em>{t('cfg.py.pypiConfigured')}</em>
                          : <em>{t('cfg.py.pypiOfficial')}</em>}
                      </span>
                    </div>
                  </div>
                )}
                {pyEnvError && (
                  <div className="cfg-save-error" role="alert"><Icon name="warning" className="icon-xs" /> {t('cfg.py.envError', pyEnvError)}</div>
                )}
                <button
                  type="button"
                  className="btn btn-sm cfgx-aside-action"
                  onClick={() => { void refreshPyEnv(); }}
                  disabled={typeof window.electronAPI.getPythonEnvStatus !== 'function'}
                >
                  <Icon name="refresh" className="icon-xs" /> {t('cfgx.python.redetect')}
                </button>

                {/* D-03：多段背景说明默认收起——「留空即用」的用户不需要读 README，
                    内网/离线部署的运维点开「阅读背景」再看。 */}
                <div className="info-banner">
                  <span className="info-banner-icon"><Icon name="bulb" /></span>
                  <HintDetails label={t('cfg.details.readBg')}>
                    {t('cfg.py.bannerA')}<strong>{t('cfg.py.bannerStrongUv')}</strong>{t('cfg.py.bannerB')}<strong>{t('cfg.py.bannerStrongNoPy')}</strong>{t('cfg.py.bannerC')}<strong>{t('cfg.py.bannerStrongOnline')}</strong>{t('cfg.py.bannerD')}<strong>{t('cfg.py.bannerStrongIntranet')}</strong>{t('cfg.py.bannerE')}
                  </HintDetails>
                </div>

                {/* D-03：Python 3.7 是唯一无法在线获取的版本——例外说明收进折叠，
                    常规路径（3.8+ 在线/镜像）用户不必被这段离线运维细节打断。 */}
                <div className="info-banner">
                  <span className="info-banner-icon"><Icon name="pin" /></span>
                  <HintDetails label={t('cfg.details.py37')}>
                    <strong>{t('cfg.py.py37Strong')}</strong>{t('cfg.py.py37A')}<code>{t('cfg.py.py37Code')}</code>{t('cfg.py.py37B')}<code>{t('cfg.py.py37BCode')}</code>{t('cfg.py.py37C')}
                  </HintDetails>
                </div>
              </aside>
            </div>
          )}

          {active === 'agent' && (
            <div className="cfg-section">
              <PageHeader
                icon={<Icon name="bot" />}
                title={t('cfg.agent.title')}
                meta={t('cfg.agent.subtitle')}
              />

              <div className="cfg-main">
              <div className="cfgx-panel">
                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.agent.title')}</div>
                  <SettingRow
                    label={t('cfg.agent.enableTitle')}
                    field="agentEnabled"
                    hint={t('cfg.agent.enableDesc')}
                  >
                    <Toggle id="agentEnabled" label={t('cfg.agent.enableTitle')} checked={form.agentEnabled === true}
                      onChange={(v) => set('agentEnabled', v)} />
                  </SettingRow>
                </div>

                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.agent.groupPerms')}</div>
                  <SettingRow
                    label={t('cfg.agent.profileLabel')}
                    field="agentPermissionProfile"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.agent.profileHint')}</HintDetails>}
                  >
                    {/* P7a 只实现 minimal / standard（09 §6）；其余三档是登记在案的
                        保留名——显示为禁用项让用户知道路线图，但**选不了**（选了也
                        会被解析层钳回 minimal，界面与行为一致比可点更重要）。 */}
                    <select aria-label={t('cfg.agent.profileLabel')} className="input"
                      value={String(form.agentPermissionProfile || 'minimal')}
                      onChange={(e) => set('agentPermissionProfile', e.target.value)}>
                      <option value="minimal">{t('cfg.agent.profileMinimal')}</option>
                      <option value="standard">{t('cfg.agent.profileStandard')}</option>
                      <option value="developer" disabled>{t('cfg.agent.profileDeveloper')}</option>
                      <option value="ops-assist" disabled>{t('cfg.agent.profileOps')}</option>
                      <option value="full-trust" disabled>{t('cfg.agent.profileFull')}</option>
                    </select>
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.agent.codeExecLabel')}
                    field="agentCodeExecution"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.agent.codeExecHint')}</HintDetails>}
                  >
                    <select aria-label={t('cfg.agent.codeExecLabel')} className="input"
                      value={String(form.agentCodeExecution || '')}
                      onChange={(e) => set('agentCodeExecution', e.target.value)}>
                      <option value="">{t('cfg.agent.followPreset')}</option>
                      <option value="off">{t('cfg.agent.codeExecOff')}</option>
                      <option value="sandbox">{t('cfg.agent.codeExecSandbox')}</option>
                      <option value="host" disabled>{t('cfg.agent.codeExecHost')}</option>
                    </select>
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.agent.hostAccessLabel')}
                    field="agentHostAccess"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.agent.hostAccessHint')}</HintDetails>}
                  >
                    <select aria-label={t('cfg.agent.hostAccessLabel')} className="input"
                      value={String(form.agentHostAccess || '')}
                      onChange={(e) => set('agentHostAccess', e.target.value)}>
                      <option value="">{t('cfg.agent.hostFollowPreset')}</option>
                      <option value="none">{t('cfg.agent.hostNone')}</option>
                      <option value="app-scoped">{t('cfg.agent.hostScoped')}</option>
                      <option value="session" disabled>{t('cfg.agent.hostSession')}</option>
                    </select>
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.agent.taskExecLabel')}
                    field="agentTaskExecution"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.agent.taskExecHint')}</HintDetails>}
                  >
                    {/* P7e 前半：isolated-runner 已实现（08 §2.4 方案 A 的独立执行端点）。
                        中台上限 standard 时仍被钳回 deploy-only——与 GUI 同款集中管控。 */}
                    <select aria-label={t('cfg.agent.taskExecLabel')} className="input"
                      value={String(form.agentTaskExecution || '')}
                      onChange={(e) => set('agentTaskExecution', e.target.value)}>
                      <option value="">{t('cfg.agent.taskFollowPreset')}</option>
                      <option value="deploy-only">{t('cfg.agent.taskDeployOnly')}</option>
                      <option value="isolated-runner">{t('cfg.agent.taskIsolated')}</option>
                    </select>
                  </SettingRow>
                </div>

                <div className="cfgx-group">
                  <div className="cfgx-group-title">{t('cfg.agent.groupAllow')}</div>
                  <SettingRow
                    label={<>{t('cfg.agent.appsLabel')}<span className="cfg-label-count">{t('cfg.agent.itemsCount', Array.isArray(form.agentAllowedApps) ? form.agentAllowedApps.length : 0)}</span></>}
                    field="agentAllowedApps"
                    hint={<HintDetails label={t('cfg.details.label')}>{t('cfg.agent.appsHint')}</HintDetails>}
                  >
                    <textarea aria-label={t('cfg.agent.appsLabel')} className="input cfg-list-input" rows={6}
                      placeholder={'notepad\nexcel'}
                      value={allowedAppsText}
                      onChange={(e) => {
                        setAllowedAppsText(e.target.value);
                        set('agentAllowedApps', parseListText(e.target.value));
                      }} />
                  </SettingRow>

                  <SettingRow
                    label={<>{t('cfg.agent.domainsLabel')}<span className="cfg-label-count">{t('cfg.agent.itemsCount', Array.isArray(form.agentAllowedDomains) ? form.agentAllowedDomains.length : 0)}</span></>}
                    field="agentAllowedDomains"
                    error={fieldErrors.agentAllowedDomains}
                    hint={<HintDetails label={t('cfg.details.label')}>
                      {t('cfg.agent.domainsHintA')}<strong>{t('cfg.agent.domainsHintStrong')}</strong>{t('cfg.agent.domainsHintB')}
                    </HintDetails>}
                  >
                    <textarea aria-label={t('cfg.agent.domainsLabel')} {...fieldErrorProps(fieldErrors, 'agentAllowedDomains', 'input cfg-list-input')} rows={6}
                      placeholder={'erp.corp.com\ncrm.corp.com'}
                      value={allowedDomainsText}
                      onChange={(e) => {
                        setAllowedDomainsText(e.target.value);
                        set('agentAllowedDomains', parseListText(e.target.value));
                      }}
                      onBlur={(e) => validateDomainList(e.target.value)} />
                  </SettingRow>
                </div>
              </div>
              </div>

              <aside className="cfg-aside">
                {/* 托管状态行：反映**实际运行**状态（与上方未保存表单解耦）。
                    saved 变化后会重新拉取——保存后立即可见启停是否生效。 */}
                {agentStatus && (
                  <div className="info-banner">
                    <span className={`agent-status-dot${agentStatus.working ? ' is-working' : agentStatus.enabled ? ' is-ok' : ''}`} aria-hidden="true" />
                    <span>
                      {agentStatus.working
                        ? t('cfg.agent.statusWorking')
                        : agentStatus.enabled
                          ? t('cfg.agent.statusEnabled', agentStatus.processed)
                          : t('cfg.agent.statusDisabled')}
                      {agentStatus.lastOutcome ? t('cfg.agent.lastOutcomeFmt', agentOutcomeLabel(agentStatus.lastOutcome, locale)) : ''}
                      {agentStatus.lastEffectiveProfile ? t('cfg.agent.lastProfileFmt', agentStatus.lastEffectiveProfile) : ''}
                    </span>
                  </div>
                )}

                <AgentPermissionMatrix
                  form={form}
                  savedForm={savedForm}
                  locale={locale}
                  agentValueLabel={agentValueLabel}
                  t={t}
                />

                {/* G-01（v3 规划补落地）：「这是什么/开启后果/如何收紧」三行引导卡，
                    术语墙（SOP 指派/权限档位/钳回/沙箱）在字段 hint 里的压力由它分走 */}
                <div className="cfg-guide-card">
                  <div className="cfg-guide-title"><Icon name="bot" className="icon-xs" /> {t('cfg.agent.guideTitle')}</div>
                  <div className="cfg-guide-row"><strong>{t('cfg.agent.guideWhatT')}</strong><span>{t('cfg.agent.guideWhatBody')}</span></div>
                  <div className="cfg-guide-row"><strong>{t('cfg.agent.guideEffectT')}</strong><span>{t('cfg.agent.guideEffectBody')}</span></div>
                  <div className="cfg-guide-row"><strong>{t('cfg.agent.guideTightenT')}</strong><span>{t('cfg.agent.guideTightenBody')}</span></div>
                </div>

                {/* D-03：shield 边界长文是「安全边界说明」——默认收起，开启 Agent
                    的用户与审计者点开阅读；保留 banner 壳与图标以维持警示存在感。 */}
                <div className="info-banner">
                  <span className="info-banner-icon"><Icon name="shield" /></span>
                  <HintDetails label={t('cfg.details.boundary')}>
                    {t('cfg.agent.boundary')}
                  </HintDetails>
                </div>
              </aside>
            </div>
          )}

          {active === 'localModel' && <LocalModelSection t={t} onProvidersChanged={loadConfig} fromWorkbench={localModelFromWorkbench} />}

          {/* B-03：原「基本设置」更名「关于与更新」——executorName/maxConcurrentTasks
              已迁入「连接与身份」，此处收拢低频运维项：日志、自启/通知三开关、
              版本更新（DSK-05 手动检查）；autoLaunch 走独立 IPC 即时生效不经保存。 */}
          {active === 'about' && (
            <div className="cfg-section">
              <PageHeader
                icon={<Icon name="gear" />}
                title={t('cfg.about.title')}
                meta={t('cfg.about.subtitle')}
              />

              <div className="cfg-main">
              <div className="cfgx-panel">
                {/* LG-14：按**生效方式**拆成两组，组标题即说明——此前「开机自动启动
                    桌面端 [即时生效]」夹在两个需保存的开关之间，唯一区分是一个
                    11px 灰色标签；「外观主题」同为即时生效却没有标签。
                    两组各自的行内顺序不变，只调整了行所属的组。 */}
                <div className="cfgx-group" data-testid="cfg-about-group-needs-save">
                  <div className="cfgx-group-title">{t('cfg.gen.groupNeedsSave')}</div>
                  {/* i18n-DESK-01：界面语言（可切换，默认跟随系统）。它是全应用级
                      偏好，与日志级别同属低频设置项。三个选项 = config 键
                      uiLanguage 的三个合法取值。 */}
                  <SettingRow
                    label={t('cfg.gen.uiLanguageLabel')}
                    field="uiLanguage"
                    hint={t('cfg.gen.uiLanguageHint')}
                  >
                    <select aria-label={t('cfg.gen.uiLanguageLabel')} className="input"
                      value={uiLanguageValue(form.uiLanguage)}
                      onChange={(e) => set('uiLanguage', e.target.value)}>
                      <option value="zh">{t('cfg.gen.uiLanguageZh')}</option>
                      <option value="en">{t('cfg.gen.uiLanguageEn')}</option>
                      <option value="auto">{t('cfg.gen.uiLanguageAuto')}</option>
                    </select>
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.gen.logLevelLabel')}
                    field="logLevel"
                    hint={t('cfg.gen.logHint')}
                  >
                    {/* P3-1：logLevel 此前是没有任何消费者的死字段（向导硬编码 info、
                        设置页无入口、executor-node logger 也不读 LOG_LEVEL）。现已
                        两端打通：桌面文件日志 + 子进程 winston 均按此级别输出。 */}
                    <select aria-label={t('cfg.gen.logLevelLabel')} className="input"
                      value={['debug', 'info', 'error'].includes(String(form.logLevel))
                        ? String(form.logLevel) : 'info'}
                      onChange={(e) => set('logLevel', e.target.value)}>
                      <option value="debug">{t('cfg.gen.logDebug')}</option>
                      <option value="info">{t('cfg.gen.logInfo')}</option>
                      <option value="error">{t('cfg.gen.logError')}</option>
                    </select>
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.gen.autoRunTitle')}
                    field="autoStartExecutor"
                    hint={t('cfg.gen.autoRunDesc')}
                  >
                    <Toggle id="autoStart" label={t('cfg.gen.autoRunTitle')} checked={Boolean(form.autoStartExecutor)}
                      onChange={(v) => set('autoStartExecutor', v)} />
                  </SettingRow>

                  <SettingRow
                    label={t('cfg.gen.notifyTitle')}
                    field="notifyEnabled"
                    hint={t('cfg.gen.notifyDesc')}
                  >
                    <Toggle id="notifyEnabled" label={t('cfg.gen.notifyTitle')} checked={form.notifyEnabled !== false}
                      onChange={(v) => set('notifyEnabled', v)} />
                  </SettingRow>

                  {/* ③ 静默时段：开关默认关；起止双时间选择器，跨夜区间由规则层判定。 */}
                  <SettingRow
                    label={t('cfg.gen.quietHoursTitle')}
                    field="notifyQuietHoursEnabled"
                    hint={t('cfg.gen.quietHoursDesc')}
                  >
                    <Toggle id="notifyQuietHoursEnabled" label={t('cfg.gen.quietHoursTitle')}
                      checked={form.notifyQuietHoursEnabled === true}
                      onChange={(v) => set('notifyQuietHoursEnabled', v)} />
                  </SettingRow>
                  {/* LG-15：时间行的标签与上方开关区分（此前两行都叫「静默时段」），
                      两个时间框各带**可见**的「开始 / 结束」小标签（此前只有
                      aria-label）。cfgx-time-label 用 id 关联，点击标签聚焦对应输入框。 */}
                  <SettingRow label={t('cfg.gen.quietHoursRange')} field="notifyQuietStart">
                    <div className="cfg-time-row">
                      <div className="cfg-time-field">
                        <label className="cfgx-time-label" htmlFor="notifyQuietStart">{t('cfg.gen.quietStart')}</label>
                        <input
                          id="notifyQuietStart"
                          type="time"
                          aria-label={t('cfg.gen.quietStart')}
                          className="input"
                          disabled={form.notifyQuietHoursEnabled !== true}
                          value={String(form.notifyQuietStart ?? '22:00')}
                          onChange={(e) => set('notifyQuietStart', e.target.value)}
                        />
                      </div>
                      <div className="cfg-time-field">
                        <label className="cfgx-time-label" htmlFor="notifyQuietEnd">{t('cfg.gen.quietEnd')}</label>
                        <input
                          id="notifyQuietEnd"
                          type="time"
                          aria-label={t('cfg.gen.quietEnd')}
                          className="input"
                          disabled={form.notifyQuietHoursEnabled !== true}
                          value={String(form.notifyQuietEnd ?? '08:00')}
                          onChange={(e) => set('notifyQuietEnd', e.target.value)}
                        />
                      </div>
                    </div>
                  </SettingRow>
                </div>

                <div className="cfgx-group" data-testid="cfg-about-group-instant">
                  <div className="cfgx-group-title">{t('cfg.gen.groupInstant')}</div>
                  {/* ⑤ 外观主题：三态，默认跟随系统；localStorage 持久化，切换即生效（不经保存链路）。 */}
                  <SettingRow
                    label={<>{t('cfg.gen.themeLabel')}<span className="cfg-inline-tag">{t('cfg.gen.instantTag')}</span></>}
                    field="themeMode"
                    hint={t('cfg.gen.groupInstantDesc')}
                  >
                    <select aria-label={t('cfg.gen.themeLabel')} className="input"
                      value={themeMode}
                      onChange={(e) => applyThemeMode(e.target.value as ThemeMode)}>
                      <option value="light">{t('cfg.gen.themeLight')}</option>
                      <option value="dark">{t('cfg.gen.themeDark')}</option>
                      <option value="system">{t('cfg.gen.themeSystem')}</option>
                    </select>
                  </SettingRow>

                  {/* I-04：即时生效/需保存两种契约——autolaunch 独立 IPC 即时生效，
                      界面必须标注，否则与需保存的开关无从区分 */}
                  <SettingRow
                    label={<>{t('cfg.gen.autoLaunchTitle')}<span className="cfg-inline-tag">{t('cfg.gen.instantTag')}</span></>}
                    field="autoLaunch"
                    hint={t('cfg.gen.autoLaunchDesc')}
                  >
                    {typeof window.electronAPI.getAutoLaunch === 'function' ? (
                      <Toggle id="autoLaunch" label={t('cfg.gen.autoLaunchTitle')} checked={autoLaunch}
                        onChange={(v) => void toggleAutoLaunch(v)} />
                    ) : (
                      <span className="unsupported-label">{t('cfg.gen.unsupported')}</span>
                    )}
                  </SettingRow>
                </div>
              </div>
              </div>

              <aside className="cfg-aside">
                {/* DSK-05：手动检查更新（自动检查为启动后延迟 30s，仅生产包启用）。
                    V4-3：低频运维项收进右上下文栏（宽屏）/文末（窄屏）。 */}
                <div className="cfg-group">
                  <div className="cfg-group-title">{t('cfg.about.groupUpdate')}</div>
                  <div className="cfg-field">
                    <div className="cfg-row">
                      <button
                        type="button"
                        className="btn"
                        onClick={checkUpdate}
                        disabled={checking || typeof window.electronAPI.checkForUpdate !== 'function'}
                      >
                        {checking ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.gen.checking')}</> : <><Icon name="refresh" /> {t('cfg.gen.checkUpdate')}</>}
                      </button>
                    </div>
                    {checkMsg && <span className="cfg-hint" role="status">{checkMsg}</span>}
                  </div>
                </div>

                {/* 拓展包：配置备份（导出/导入）。与「检查更新」同栏收拢的低频
                    运维项；导出走主进程 saveDialog（掩码配置，token 不落明文），
                    导入成功后由 importConfig() 重读配置刷新整页表单。 */}
                <div className="cfg-group">
                  <div className="cfg-group-title">{t('cfg.about.groupBackup')}</div>
                  <div className="cfg-field">
                    <div className="cfg-row">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void exportConfig()}
                        disabled={ioBusy !== null || !ioSupported}
                        title={!ioSupported ? t('cfg.gen.unsupported') : undefined}
                      >
                        {ioBusy === 'export'
                          ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.exporting')}</>
                          : <><Icon name="download" /> {t('cfg.io.export')}</>}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void importConfig()}
                        disabled={ioBusy !== null || !ioSupported}
                        title={!ioSupported ? t('cfg.gen.unsupported') : undefined}
                      >
                        {ioBusy === 'import'
                          ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.importing')}</>
                          : <><Icon name="upload" /> {t('cfg.io.import')}</>}
                      </button>
                    </div>
                    <span className="cfg-hint">{t('cfg.about.backupHint')}</span>
                    {ioMsg && (
                      <div
                        className={ioMsg.kind === 'ok' ? 'test-result ok' : 'test-result fail'}
                        role={ioMsg.kind === 'ok' ? 'status' : 'alert'}
                      >
                        <Icon name={ioMsg.kind === 'ok' ? 'check' : 'warning'} className="icon-xs" /> {ioMsg.text}
                      </div>
                    )}
                  </div>
                </div>

                {/* PLAN-EXECUTOR-DESKTOP-UX 5.2：诊断报告。
                    报障的第一句话永远是「把日志发我」，但日志里没有版本、没有
                    配置、没有工作目录状态——运维得追问四五轮才能开工。这里一次
                    打包现场（脱敏配置 + 健康 + 目录可写性 + 剩余空间 + 最近日志），
                    用户点一下就能给出全部信息。 */}
                <div className="cfg-group">
                  <div className="cfg-group-title">{t('cfg.about.groupDiagnostics')}</div>
                  <div className="cfg-field">
                    {/* PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板。纯展示层——
                        数据来自主进程对**同一份** buildDiagnosticReport 输出的
                        投影（runtime/health/workDir）+ 既有 python-env-status +
                        既有 test-connection；渲染层不自行采集任何指标。
                        放在诊断组内导出按钮之上：先看"当前怎么样"，再看"要不要打包"。 */}
                    <HealthPanelCard apiUrl={String(savedForm.adminApiUrl || '')} />
                    <div className="cfg-row">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void exportDiagnostics()}
                        disabled={diagBusy || !diagSupported}
                        title={!diagSupported ? t('cfg.gen.unsupported') : undefined}
                      >
                        {diagBusy
                          ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.diagnosticExporting')}</>
                          : <><Icon name="download" /> {t('cfg.io.diagnosticExport')}</>}
                      </button>
                    </div>
                    <span className="cfg-hint">{t('cfg.about.diagnosticsHint')}</span>
                    {diagMsg && (
                      <div
                        className={diagMsg.kind === 'ok' ? 'test-result ok' : 'test-result fail'}
                        role={diagMsg.kind === 'ok' ? 'status' : 'alert'}
                      >
                        <Icon name={diagMsg.kind === 'ok' ? 'check' : 'warning'} className="icon-xs" /> {diagMsg.text}
                      </div>
                    )}
                  </div>
                </div>
              </aside>
            </div>
          )}

          </div>
        </div>

        {/* V4-4（X-01）：保存影响确认换装共享 ConfirmBar（impact 琥珀变体） */}
        {saveImpact && (
          <ConfirmBar
            variant="impact"
            titleId="cfg-save-impact-title"
            title={saveImpact === 'running' ? t('cfg.impact.runningTitle') : t('cfg.impact.unknownTitle')}
            description={saveImpact === 'running' ? t('cfg.impact.runningDesc') : t('cfg.impact.unknownDesc')}
            confirmLabel={saveImpact === 'running' ? t('cfg.impact.confirmRunning') : t('cfg.impact.confirmAnyway')}
            cancelLabel={t('cfg.impact.cancel')}
            confirmDisabled={saving}
            returnFocusRef={saveButtonRef}
            fallbackFocusSelector=".cfg-footer button:not(:disabled)"
            onConfirm={() => void save()}
            onCancel={() => setSaveImpact(null)}
          />
        )}

        {/* V4-4（X-02）：改动清单——「有未保存更改」从死文案变成可点开的
            字段级 diff（旧值→新值），配置类工具的标准闭环 */}
        {showDiff && isDirty && changedEntries.length > 0 && (
          <div className="cfg-diff-panel" role="region" aria-label={t('cfg.footer.diffAria')}>
            <div className="cfg-diff-title">{t('cfg.footer.diffTitle')}</div>
            {changedEntries.map(({ key, labelKey }) => (
              <div key={key} className="cfg-diff-row">
                <span className="cfg-diff-key">{t(labelKey)}</span>
                <span className="cfg-diff-val is-from">{formatDiffValue(t, key, savedForm[key])}</span>
                <Icon name="chevron-right" className="cfg-diff-arrow icon-xs" />
                <span className="cfg-diff-val is-to">{formatDiffValue(t, key, form[key])}</span>
              </div>
            ))}
          </div>
        )}

        {/* 底部保存栏（纯展示组件外提，守 ConfigPage 函数体 size-cap；CF-11 的焦点 ref 在此接线） */}
        <ConfigFooter
          t={t}
          isDirty={isDirty}
          changedCount={changedEntries.length}
          showDiff={showDiff}
          saving={saving}
          checkingSaveImpact={checkingSaveImpact}
          saveImpact={saveImpact}
          saveError={saveError}
          saved={saved}
          onToggleDiff={() => setShowDiff((v) => !v)}
          onDiscard={discardChanges}
          onRequestSave={() => void requestSave()}
          saveButtonRef={saveButtonRef}
          viewChangesRef={viewChangesRef}
        />
      </div>
    </div>
  );
}
