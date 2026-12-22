import type { RendererLocale } from '../../i18n';
import type { Translate } from './types';

/**
 * 设置页密度填充片的**局部**双语文案（不写全局 i18n 表）。
 *
 * 三个内容较少的分区（外观 / 运行时与维护 / 扩展资源）在 1440×900 下
 * 内容底部到视口底部约有 390px 纯空白；本表只服务这三块「当前生效上下文」
 * 辅助摘要，键都以 `settings.density.` 开头，便于与全局 cfg 文案区分。
 */
const TABLE: Record<RendererLocale, Record<string, string>> = {
  zh: {
    'settings.density.appearance.title': '当前生效',
    'settings.density.appearance.description': '以下为当前窗口已生效的外观设置，修改后立即应用',
    'settings.density.appearance.themeLabel': '生效主题',
    'settings.density.appearance.themeHint': '实际渲染为{0}；跟随系统时随系统外观切换',
    'settings.density.appearance.fontLabel': '界面字号',
    'settings.density.appearance.fontHint': '在 12–18px 之间即时缩放，布局尺寸保持不变',
    'settings.density.appearance.terminalFontLabel': '终端字号',
    'settings.density.appearance.terminalFontHint': '仅调整两端终端输出与输入的字号，当前已打开终端即时生效',
    'settings.density.appearance.languageLabel': '界面语言',
    'settings.density.appearance.languageHintAuto': '跟随系统语言（当前{0}）',
    'settings.density.appearance.languageHintManual': '手动选择；切换语言后界面重新载入',
    'settings.density.appearance.applyLabel': '生效方式',
    'settings.density.appearance.applyValue': '即时生效',
    'settings.density.appearance.applyHint': '点击主题或字号后立刻应用，不需要底部保存',

    'settings.density.system.title': '当前运行配置',
    'settings.density.system.description': '取自已保存的配置与当前系统状态，只读展示',
    'settings.density.system.logLevelLabel': '日志级别',
    'settings.density.system.autoLaunchLabel': '开机启动',
    'settings.density.system.autoLaunchHintOn': '登录系统后自动启动桌面端',
    'settings.density.system.autoLaunchHintOff': '登录系统后不自动启动桌面端',
    'settings.density.system.autoLaunchUnsupported': '当前客户端未提供开机启动接口',
    'settings.density.system.diagnosticsLabel': '诊断入口',
    'settings.density.system.diagnosticsReady': '可导出诊断包',
    'settings.density.system.diagnosticsHint': '在上方「配置备份与诊断」中导出，结果就地提示',

    'settings.density.common.on': '已开启',
    'settings.density.common.off': '未开启',

    'settings.density.ext.title': '当前作用域与入口',
    'settings.density.ext.scopeLabel': '当前作用域',
    'settings.density.ext.sourceLabel': '配置来源',
    'settings.density.ext.entriesLabel': '已有入口',
    'settings.density.ext.entriesValue': '工具栏「新增 / 筛选 / 刷新」',
    'settings.density.ext.entriesHint': '新增与编辑在列表上方，加载失败可就地重试',
    'settings.density.ext.typeLabel': '类型说明',
  },
  en: {
    'settings.density.appearance.title': 'Currently in effect',
    'settings.density.appearance.description': 'Appearance values already applied in this window; changes take effect immediately',
    'settings.density.appearance.themeLabel': 'Active theme',
    'settings.density.appearance.themeHint': 'Rendered as {0}; follows the system appearance when set to system',
    'settings.density.appearance.fontLabel': 'Interface font size',
    'settings.density.appearance.fontHint': 'Scales live between 12–18px without changing layout dimensions',
    'settings.density.appearance.terminalFontLabel': 'Terminal font size',
    'settings.density.appearance.terminalFontHint': 'Changes only terminal output and input text in both panes; open terminals update immediately',
    'settings.density.appearance.languageLabel': 'Interface language',
    'settings.density.appearance.languageHintAuto': 'Follows the system language (currently {0})',
    'settings.density.appearance.languageHintManual': 'Chosen manually; the interface reloads after switching',
    'settings.density.appearance.applyLabel': 'Apply mode',
    'settings.density.appearance.applyValue': 'Immediate',
    'settings.density.appearance.applyHint': 'Theme and font size apply instantly; no bottom-bar save needed',

    'settings.density.system.title': 'Current runtime config',
    'settings.density.system.description': 'Read-only summary of the saved config and current system state',
    'settings.density.system.logLevelLabel': 'Log level',
    'settings.density.system.autoLaunchLabel': 'Launch at login',
    'settings.density.system.autoLaunchHintOn': 'Starts the desktop app automatically after system login',
    'settings.density.system.autoLaunchHintOff': 'Does not start the desktop app after system login',
    'settings.density.system.autoLaunchUnsupported': 'Launch at login is unavailable in this client',
    'settings.density.system.diagnosticsLabel': 'Diagnostics',
    'settings.density.system.diagnosticsReady': 'Diagnostic bundle export available',
    'settings.density.system.diagnosticsHint': 'Export from “Config backup & diagnostics” above; results appear inline',

    'settings.density.common.on': 'On',
    'settings.density.common.off': 'Off',

    'settings.density.ext.title': 'Scope and entry points',
    'settings.density.ext.scopeLabel': 'Current scope',
    'settings.density.ext.sourceLabel': 'Source',
    'settings.density.ext.entriesLabel': 'Existing entry points',
    'settings.density.ext.entriesValue': 'Toolbar: Add / Filter / Refresh',
    'settings.density.ext.entriesHint': 'Add and edit live above the list; failed loads can be retried in place',
    'settings.density.ext.typeLabel': 'Type',
  },
};

function interpolate(text: string, args: (string | number | boolean)[]): string {
  return text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)] ?? ''));
}

/** 只解析本表；未登记键原样返回键名（避免把全局文案表耦合进纯度较高的摘要层）。 */
export function createSettingsDensityTexts(locale: RendererLocale): Translate {
  const own = TABLE[locale];
  return (key, ...args) => {
    const value = own[key];
    return typeof value === 'string' ? interpolate(value, args) : key;
  };
}

export function hasSettingsDensityKey(locale: RendererLocale, key: string): boolean {
  return typeof TABLE[locale][key] === 'string';
}

/** 供自检比对 zh/en 键集是否逐项一致。 */
export function settingsDensityKeys(locale: RendererLocale): string[] {
  return Object.keys(TABLE[locale]).sort();
}
