import {
  Anchor,
  Blocks,
  Bot,
  Globe,
  Package,
  Palette,
  Server,
  Keyboard,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { LegacySectionId, SettingsView, ViewId } from './types';

export const VIEWS: readonly SettingsView[] = [
  { id: 'general', labelKey: 'settings.view.general', descKey: 'settings.view.generalDesc', icon: SlidersHorizontal },
  { id: 'appearance', labelKey: 'settings.view.appearance', descKey: 'settings.view.appearanceDesc', icon: Palette },
  { id: 'shortcuts', labelKey: 'settings.view.shortcuts', descKey: 'settings.view.shortcutsDesc', icon: Keyboard },
  { id: 'models', labelKey: 'settings.view.models', descKey: 'settings.view.modelsDesc', icon: Package, wide: true },
  { id: 'agent', labelKey: 'settings.view.agent', descKey: 'settings.view.agentDesc', icon: Bot },
  { id: 'mcp', labelKey: 'settings.ext.mcp', descKey: 'settings.ext.mcpDesc', icon: Server },
  { id: 'plugins', labelKey: 'settings.ext.plugins', descKey: 'settings.ext.pluginsDesc', icon: Blocks },
  { id: 'skills', labelKey: 'settings.ext.skills', descKey: 'settings.ext.skillsDesc', icon: Sparkles },
  { id: 'commands', labelKey: 'settings.ext.commands', descKey: 'settings.ext.commandsDesc', icon: Terminal },
  { id: 'hooks', labelKey: 'settings.ext.hooks', descKey: 'settings.ext.hooksDesc', icon: Anchor },
  { id: 'connection', labelKey: 'settings.view.connection', descKey: 'settings.view.connectionDesc', icon: Globe },
  { id: 'system', labelKey: 'settings.view.system', descKey: 'settings.view.systemDesc', icon: Wrench },
];

/**
 * 三层定位导航：
 * 1. 基础设置：常规偏好与外观
 * 2. Agent 能力：模型、权限、MCP、插件、技能、命令、钩子（AI 工作台一等公民）
 * 3. 执行器与运维：企业中台连接、网络监听、Python 运行时与诊断维护
 */
export const NAV_GROUPS: readonly { id: string; labelKey: string; viewIds: readonly ViewId[] }[] = [
  { id: 'basic', labelKey: 'settings.nav.group.basic', viewIds: ['general', 'appearance', 'shortcuts'] },
  { id: 'agent', labelKey: 'settings.nav.group.agent', viewIds: ['models', 'agent', 'mcp', 'plugins', 'skills', 'commands', 'hooks'] },
  { id: 'executor', labelKey: 'settings.nav.group.executor', viewIds: ['connection', 'system'] },
];

export const LEGACY_TO_VIEW: Record<LegacySectionId, ViewId> = {
  connection: 'connection',
  network: 'connection',
  python: 'system',
  agent: 'agent',
  localModel: 'models',
  about: 'system',
  appearance: 'appearance',
  model: 'models',
  data: 'system',
  extensions: 'mcp',
};

/** 仅纳入显式保存（需校验或可能重启执行器）的字段集合；偏好与 Agent 权限走即时自动落盘。 */
export const EXPLICIT_SAVE_FIELD_KEYS: ReadonlySet<string> = new Set([
  'adminApiUrl',
  'executorToken',
  'executorName',
  'maxConcurrentTasks',
  'executorHost',
  'executorPort',
  'executorAddressPublic',
  'pullMode',
  'uvPath',
  'uvPythonInstallMirror',
  'uvPythonInstallDir',
  'pypiRegistryUrl',
  'interpreterDownloadTimeoutMs',
]);

/** 每个设置视图所包含的字段（供搜索定位与显式保存脏点计算）。 */
export const VIEW_FIELD_KEYS: Record<ViewId, readonly string[]> = {
  general: [
    'uiLanguage',
    'notifyEnabled',
    'notifyQuietHoursEnabled',
    'notifyQuietStart',
    'notifyQuietEnd',
    'autoLaunch',
    'autoStartExecutor',
    'logLevel',
    'gitWriteEnabled',
  ],
  appearance: ['themeMode', 'uiFontSize'],
  shortcuts: [],
  models: [],
  agent: [
    'agentEnabled',
    'agentPermissionProfile',
    'agentCodeExecution',
    'agentHostAccess',
    'agentTaskExecution',
    'agentAllowedApps',
    'agentAllowedDomains',
  ],
  mcp: [],
  plugins: [],
  skills: [],
  commands: [],
  hooks: [],
  connection: [
    'adminApiUrl',
    'executorToken',
    'executorName',
    'maxConcurrentTasks',
    'executorHost',
    'executorPort',
    'executorAddressPublic',
    'pullMode',
  ],
  system: [
    'uvPath',
    'uvPythonInstallMirror',
    'uvPythonInstallDir',
    'pypiRegistryUrl',
    'interpreterDownloadTimeoutMs',
  ],
};

/** 仅用于左侧未保存黄点与底部保存栏的字段映射（只统计显式保存项）。 */
export const DIRTY_VIEW_FIELD_KEYS: Record<ViewId, readonly string[]> = {
  general: [],
  appearance: [],
  shortcuts: [],
  models: [],
  agent: [],
  mcp: [],
  plugins: [],
  skills: [],
  commands: [],
  hooks: [],
  connection: [
    'adminApiUrl',
    'executorToken',
    'executorName',
    'maxConcurrentTasks',
    'executorHost',
    'executorPort',
    'executorAddressPublic',
    'pullMode',
  ],
  system: [
    'uvPath',
    'uvPythonInstallMirror',
    'uvPythonInstallDir',
    'pypiRegistryUrl',
    'interpreterDownloadTimeoutMs',
  ],
};

export const FIELD_LABEL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['uiLanguage', 'cfg.gen.uiLanguageLabel'],
  ['themeMode', 'cfg.gen.themeLabel'],
  ['uiFontSize', 'settings.appearance.fontSizeLabel'],
  ['notifyEnabled', 'cfg.gen.notifyTitle'],
  ['notifyQuietHoursEnabled', 'cfg.gen.quietHoursTitle'],
  ['notifyQuietStart', 'cfg.gen.quietStart'],
  ['notifyQuietEnd', 'cfg.gen.quietEnd'],
  ['autoLaunch', 'cfg.gen.autoLaunchTitle'],
  ['autoStartExecutor', 'cfg.gen.autoRunTitle'],
  ['logLevel', 'cfg.gen.logLevelLabel'],
  ['gitWriteEnabled', 'settings.general.gitWriteTitle'],
  ['adminApiUrl', 'cfg.conn.adminApiLabel'],
  ['executorToken', 'cfg.conn.tokenLabel'],
  ['executorName', 'cfg.gen.nameLabel'],
  ['maxConcurrentTasks', 'cfg.gen.maxTasksLabel'],
  ['executorHost', 'cfg.net.hostLabel'],
  ['executorPort', 'cfg.net.portLabel'],
  ['executorAddressPublic', 'cfg.net.publicLabel'],
  ['pullMode', 'cfg.net.pullToggleLabel'],
  ['agentEnabled', 'cfg.agent.enableTitle'],
  ['agentPermissionProfile', 'cfg.agent.profileLabel'],
  ['agentCodeExecution', 'cfg.agent.codeExecLabel'],
  ['agentHostAccess', 'cfg.agent.hostAccessLabel'],
  ['agentTaskExecution', 'cfg.agent.taskExecLabel'],
  ['agentAllowedApps', 'cfg.agent.appsLabel'],
  ['agentAllowedDomains', 'cfg.agent.domainsLabel'],
  ['uvPath', 'cfg.py.uvPathLabel'],
  ['uvPythonInstallMirror', 'cfg.py.mirrorLabel'],
  ['uvPythonInstallDir', 'cfg.py.poolDirLabel'],
  ['pypiRegistryUrl', 'cfg.py.pypiLabel'],
  ['interpreterDownloadTimeoutMs', 'cfg.py.timeoutLabel'],
];

export const AGENT_VALUE_LABEL_KEYS: Readonly<Record<string, string>> = {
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

export const DOMAIN_RE = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function isViewId(value: unknown): value is ViewId {
  return typeof value === 'string' && VIEWS.some((view) => view.id === value);
}

export function legacySectionToView(section: string): ViewId {
  return section in LEGACY_TO_VIEW ? LEGACY_TO_VIEW[section as LegacySectionId] : 'general';
}
