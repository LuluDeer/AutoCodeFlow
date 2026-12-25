import type ElectronStoreClass from 'electron-store' with { 'resolution-mode': 'import' };
// @ts-expect-error TS1479：electron-store 11 为 ESM-only 包，CJS 主进程的静态
// import 在类型层被拒绝；运行时由 Electron 44 内置 Node 24 的同步 require(esm)
// 加载（已冒烟验证，见 package.json 的 _comment_deps）。
import Store from 'electron-store';
import * as os from 'os';
import { app } from 'electron';
import * as path from 'path';
import { decryptToken, encryptToken, isValueEncrypted } from './token-crypto';
import { createStoreToleratingCorruption, hardenConfigFilePermissions } from './config-recovery';
import type { UiLanguage } from './ui-language';
import type { AcfSession } from './acf-console/types';
import { normalizeBinding, type PersonalNodeBinding } from './personal-node/node-store';
import log from './logger';
import {
  assertWritableProviderHeaders,
  cleanProviderApiFormat,
  cleanProviderEffort,
  sanitizeProviderBaseUrl,
  sanitizeProviderHeaders,
  sanitizeProviderModelConfigs,
  sanitizeProviderModels,
  sanitizeProviderTimeoutMs,
} from './local-agent/r23-provider-fields';
import type { LocalModelConfig, ProviderApiFormat } from './local-agent/types';

export interface AppConfig {
  configured: boolean;
  adminApiUrl: string;
  executorName: string;
  executorHost: string;
  executorPort: number;
  executorAddressPublic: string;
  executorToken: string;
  workDir: string;
  maxConcurrentTasks: number;
  autoStart: boolean;
  autoStartExecutor: boolean;
  /** DSK-04：系统通知开关（任务终态/执行器离线时弹系统通知）。 */
  notifyEnabled: boolean;
  /** 静默时段总开关（默认关；开启后静默时段内不弹任务/离线通知）。 */
  notifyQuietHoursEnabled?: boolean;
  /** 静默时段起止时刻（HH:MM 24h，跨夜语义见 notifier-rules.inQuietHours）。 */
  notifyQuietStart?: string;
  notifyQuietEnd?: string;
  logLevel: 'info' | 'debug' | 'error';

  /**
   * i18n-DESK-01：**界面语言设置**（可切换，默认跟随系统语言）。
   *
   * 产品要求「默认英文，但优先跟随系统语言，后面也可以更换」；此前桌面端只有
   * 系统语言自动判定，用户**没有选择权**。三个取值：
   *   · 'zh'   —— 界面一律中文；
   *   · 'en'   —— 界面一律英文；
   *   · 'auto' —— 跟随系统：`zh*` → 中文，其余（含 en* 与 fr 等未支持语言）
   *     → 英文（**默认值**，见下方 defaults 与 ui-language.ts 的判定纪律）。
   * 显式 'zh' / 'en' **优先于**系统语言；非法值（手改 config.json）归一化为
   * 'en'（UI_LANGUAGE_DEFAULT，见 config-sanitize.ts 的 ENUM_FIELDS fallback）。
   *
   * 消费面：渲染层（src/renderer/i18n.ts 的模块级设置，经 renderer/main.tsx
   * 启动时从 config:get 灌入）、托盘（src/main/tray.ts 的 locale()）、崩溃兜底
   * 对话框（src/main/index.ts 注入 crash-guard 的 locale）。判定语义与消毒规则
   * 见 ui-language.ts / config-sanitize.ts 的同名字段。
   *
   * 可选字段 + defaults 补 'auto'：旧配置文件没有这个键时由 electron-store 的
   * defaults 补齐（兼容红线，与 uv* / pullMode 同处置）——升级后老用户按系统
   * 语言显示，不需要迁移。
   */
  uiLanguage?: UiLanguage;
  /** ⑤ 外观主题三态（light/dark/system，默认 system）。后端镜像键；UI 真相源是渲染层 localStorage `acf-theme-mode`。 */
  theme?: 'light' | 'dark' | 'system';

  /**
   * python_task_multiversion：uv 多版本解释器支持（全部可选）。
   *
   * 这些字段**全部可缺省**——旧版本配置文件里没有它们，electron-store 的
   * defaults 会补上，因此老用户升级后不需要迁移、也不会因为缺字段而
   * 读配置失败（兼容红线）。
   *
   * 缺省语义：
   *   - `uvPath`：空 = 用自带的 uv，没有则回退 PATH 查找；
   *   - `uvPythonInstallDir`：空 = 用 `<userData>/interpreters`；
   *   - `uvPythonInstallMirror`：空 = 用 uv 默认源（内网部署才需要）。
   */
  uvPath?: string;
  uvPythonInstallDir?: string;
  uvPythonInstallMirror?: string;
  /** 单个解释器下载超时（毫秒）。空 = executor-node 默认值。 */
  interpreterDownloadTimeoutMs?: number;
  /** 私有 PyPI 源（依赖安装用）。空 = 用默认源。 */
  pypiRegistryUrl?: string;

  /**
   * ARCH-32/ARCH-33（ADR-015/ADR-016）：pull 回连模式开关。
   *
   * `true` = 执行器主动长轮询 admin-api 领取任务**与控制面命令**（部署/停止/
   * 卸载/配置热更新/终止/包更新），admin 无需反向连入本机。
   *
   * 为什么桌面端必须有这个开关（而不是让用户手改环境变量）：桌面的典型部署
   * 就是「公网中台 + 内网办公机」——正是 push 模式必然失败的拓扑。此前设置页
   * 只提示「跨网络或 NAT 环境需填外网 IP / 域名」，但办公机在 NAT 后根本
   * 没有可填的公网地址，用户按提示怎么填都不会通。pull 模式才是该拓扑的正解。
   *
   * 兼容红线：与 uv* 字段同样**可选**，缺省 false（= 保持既有 push 行为）。
   * 旧配置文件没有这个键，electron-store 的 defaults 会补上，老用户
   * 升级后行为不变、也不需要迁移。
   */
  pullMode?: boolean;

  /**
   * R14：本地工作台 Git 写操作总开关（stage / unstage / commit / push / switchBranch）。
   * 默认 true（保持既有行为，用户可显式关闭）；旧配置缺该键由 defaults 补齐。
   */
  gitWriteEnabled: boolean;

  /**
   * P7a（agent-and-deployment / ADR-022）：执行器 Agent 权限档位（09）。
   *
   * 全部可选、缺省即最保守（与 uv* / pullMode 同款兼容红线）：旧配置文件
   * 没有这些键时由 defaults 补齐为 minimal——**升级不会让任何机器突然获得
   * Agent 能力**，Agent 是"显式开启"而非"默认开启"。
   *
   * 为什么这里只存**本地**档位：最终生效档位是 `min(本地, 中台下发上限)`
   * （ADR-022 决策 4 / 09 §4.2），中台策略经 agent-collab poll 随 sopPolicy
   * 下发，合并发生在 `agent/permission-profile.ts` 的 mergeWithCenterPolicy。
   * 落盘只存本地意图，合并结果不落盘（否则"被中台压下来"会被持久化成
   * 本地意愿，中台放宽后反而回不去）。
   *
   * 消毒纪律：这些枚举值**必须**进 config-sanitize.ts 的消毒层——conf 15
   * 移除 JSON schema 后坏值静默落盘，一个拼错的档位名（sandbox→sandox）
   * 不会报错，只会把 Agent 带到未定义行为（09 §4.1 明确点名这个踩坑风险）。
   */
  agentPermissionProfile?: string;
  agentCodeExecution?: string;
  agentSandboxBackend?: string;
  agentHostAccess?: string;
  agentTaskExecution?: string;
  /** hostAccess=app-scoped（P7c）时的应用白名单；P7a 档位下恒空。 */
  agentAllowedApps?: string[];
  /** 试跑的网络面约束（域名白名单）。 */
  agentAllowedDomains?: string[];

  /**
   * P7b：Agent 总开关。**默认 false**——ADR-022 的信任模型变更必须显式
   * 开启（同 permission-profile 的「默认最保守」）。开启后 agent-host 才会
   * 开始轮询 agent-collab 通道并接受 SOP 指派。
   */
  agentEnabled?: boolean;

  /**
   * L-CORE 本地工作台 provider 白名单键。apiKeyEnc 经 safeStorage 加密，
   * 与 executorToken 同款信封（enc:ss:...），绝不落明文。
   */
  localAgentProviders?: LocalAgentProviderRecord[];

  /**
   * 最近使用过的工作区绝对路径（仅主进程配置落盘；renderer 只读 basename 展示）。
   *
   * 写入口唯一：ConfigStore.touchRecentWorkspace，去重 + 最多 RECENT_WORKSPACES_MAX 条。
   * 可选字段 + defaults 补 []：旧配置文件缺该键时由 electron-store 补齐，升级零行为变化。
   */
  recentWorkspaces?: string[];

  /**
   * A-CORE 用户 JWT 管理面会话白名单键。accessEnc/refreshEnc 是 safeStorage
   * 信封（enc:ss:...），绝不落明文；IPC 读面只回脱敏 AcfSessionView（无 token）。
   */
  acfConsoleSession?: AcfSession;

  /**
   * C1（R361）：本机作为 personal 节点的绑定记录。
   *
   * 只允许经 `setPersonalNode` / `clearPersonalNodeBinding` 写入（setRaw 白名单
   * 会拒绝）；`machineTokenEnc` 必须是 safeStorage 信封，明文令牌绝不落盘。
   * 该键**不**出现在 getAllMasked / config:get 的返回里——渲染层只通过
   * `personalNode:getStatus` 拿脱敏状态。
   */
  personalNode?: PersonalNodeBinding;
}

/**
 * C10（Wave 26）：系统级热键的本机配置键。
 *
 * 刻意不并入 AppConfig：它不参与配置导出/导入，也不进 config-sanitize 的
 * 渲染层 config:save 白名单——系统热键开关带「注册/回滚」副作用，只能经
 * 主进程 `acfConsole:globalShortcutSet` 写入。defaults 仍补齐默认值，保证
 * 旧配置升级后读到 false / 默认键位。
 */
export interface GlobalShortcutConfig {
  /** 默认关闭；true 表示用户希望启用（是否真正注册见 global-shortcut runtime 状态）。 */
  globalShortcutEnabled: boolean;
  /** Electron accelerator；只用于「唤起/回主窗口」这一个动作。 */
  globalShortcutAccelerator: string;
}

type StoredAppConfig = AppConfig & GlobalShortcutConfig;

/** 本地 provider 落盘形状（apiKeyEnc 为 safeStorage 信封）。 */
export interface LocalAgentProviderRecord {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKeyEnc?: string;
  /**
   * R396 / DL-02：历史/手工注入的明文密钥字段（非本应用写路径产物）。
   * 读面一律掩码、写路径一律不落明文；仅保留类型声明以让消毒逻辑显式处理。
   */
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  enabled: boolean;
  /** R23：多模型列表 / 每模型配置 / 请求格式 / 思考档位必须随白名单一起落盘。 */
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfig>;
  apiFormat?: ProviderApiFormat;
  reasoningEffort?: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

// electron-store 11（conf 15）移除了 JSON schema（ajv）支持，旧 schema 里
// 的 `type` 校验职责由 config-sanitize.ts 消毒层承接（见 config-sanitize.ts
// 头注）；`default` 补默认值职责由 conf 仍支持的 `defaults` 选项承载——
// 语义不变：旧配置文件缺这些键时 electron-store 会补默认值，保证升级后
// 读配置不炸（兼容红线，与各字段的既有注释同义）。
const defaults = {
  configured: false,
  adminApiUrl: '',
  executorName: os.hostname(),
  executorHost: '0.0.0.0',
  executorPort: 8002,
  executorAddressPublic: '',
  executorToken: '',
  workDir: '',
  maxConcurrentTasks: 10,
  autoStart: false,
  autoStartExecutor: true,
  // DSK-04：系统通知默认开启（用户可在设置页关闭）
  notifyEnabled: true,
  // 静默时段默认关闭；起止 22:00 → 次日 08:00（跨夜），仅在开关开启后生效。
  notifyQuietHoursEnabled: false,
  notifyQuietStart: '22:00',
  notifyQuietEnd: '08:00',
  logLevel: 'info',
  // i18n-DESK-01：界面语言默认 **'auto'（跟随系统语言）**，系统语言无法判定或
  // 不属于中英时落到 UI_LANGUAGE_DEFAULT（英文）。产品要求原文：「默认是英文，
  // 但是也优先跟随浏览器/系统语言，后面想换也可以进行更换」——故默认值取 'auto'
  // 而非写死 'en'：写死会让中文系统的新装机默认显示英文，与「优先跟随系统语言」
  // 冲突；'auto' + 英文兜底同时满足两个诉求。
  // 旧配置文件中**已经显式存过** uiLanguage 的用户不受影响（显式值优先）。
  uiLanguage: 'auto',
  // ⑤ 外观主题默认跟随系统；旧配置缺键由 defaults 补齐，升级后行为不变。
  theme: 'system',
  // python_task_multiversion：可选，缺省即"用内置默认值"。
  // 显式给 default '' 而不是 required——旧配置文件缺这些键时 electron-store
  // 会补默认值，保证升级后读配置不炸。
  uvPath: '',
  uvPythonInstallDir: '',
  uvPythonInstallMirror: '',
  interpreterDownloadTimeoutMs: 0,
  pypiRegistryUrl: '',
  // ARCH-33：默认 false = 保持既有 push 行为。旧配置文件缺该键时由 defaults
  // 补齐，升级后行为不变（兼容红线，与 uv* 字段同处置）。
  pullMode: false,
  // R14：Git 写操作开关默认开启（保持既有行为）；用户可显式关闭。
  gitWriteEnabled: true,
  // P7a（ADR-022）：Agent 权限档位默认 **minimal**（什么都不允许）。
  // 选 minimal 而非 standard 作默认，是因为这是一次信任模型变更——09 §1
  // 「默认最保守」原则要求开箱即用档位为「什么都不能做」；且旧配置文件
  // 根本没有这些键，升级后**不允许**凭空获得"能在本机试跑生成代码"的能力。
  // 09 §7 待用户确认的「默认预设改 standard」一旦拍板，只改这里。
  agentPermissionProfile: 'minimal',
  // 细粒度覆盖缺省**空串** = "不覆盖"（跟随预设），而不是"某个轴值"。
  // 空串经消毒层保留、经 permission-profile 解析回落到预设值。
  agentCodeExecution: '',
  agentSandboxBackend: '',
  agentHostAccess: '',
  agentTaskExecution: '',
  agentAllowedApps: [],
  agentAllowedDomains: [],
  // P7b：Agent 总开关默认 false（ADR-022 显式开启原则；旧配置缺键由
  // defaults 补齐，升级后零行为变化）。
  agentEnabled: false,
  // L-CORE：本地工作台 provider 默认空——没有显式配置就不能跑本地模型。
  localAgentProviders: [],
  // 最近工作区默认空；旧配置文件缺键由 defaults 补齐，升级后行为不变。
  recentWorkspaces: [],
  // C10：系统级热键默认关闭，避免安装即抢占全局键位；键位可经配置手改。
  globalShortcutEnabled: false,
  globalShortcutAccelerator: 'CommandOrControl+Shift+E',
} satisfies Partial<StoredAppConfig>;

/** 最近工作区落盘上限：去重后最多保留 10 条绝对路径。 */
export const RECENT_WORKSPACES_MAX = 10;

/**
 * 最近工作区纯归一化：只收非空绝对路径，去重保序，截断到 max。
 * 非法项（相对路径 / 非字符串 / 空串）直接丢弃，不抛错；返回新数组。
 * 注入 max/now 便于 selftest 驱动；主进程落盘只用默认值。
 */
export function normalizeRecentWorkspaces(
  value: unknown,
  max: number = RECENT_WORKSPACES_MAX,
): string[] {
  const limit = Number.isInteger(max) && max > 0 ? Math.min(max, RECENT_WORKSPACES_MAX) : RECENT_WORKSPACES_MAX;
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed === '' || trimmed.length > 4096) continue;
    if (!path.isAbsolute(trimmed) && !path.win32.isAbsolute(trimmed)) continue;
    // Windows 盘符大小写视为同一目录；POSIX 原样。
    const key = path.win32.isAbsolute(trimmed) ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * touch：把 picked 提到队首（去重），其余保序；picked 非法时原样归一化返回。
 * 纯函数，便于 selftest 直接断言「最近一次置顶 + 去重 + 上限」三件事。
 */
export function touchRecentWorkspace(
  value: unknown,
  picked: unknown,
  max: number = RECENT_WORKSPACES_MAX,
): string[] {
  const rest = normalizeRecentWorkspaces(value, max);
  const clean = typeof picked === 'string' && picked.trim() ? picked.trim() : '';
  if (!clean || (!path.isAbsolute(clean) && !path.win32.isAbsolute(clean))) return rest;
  const key = path.win32.isAbsolute(clean) ? clean.toLowerCase() : clean;
  const deduped = rest.filter((item) => (
    (path.win32.isAbsolute(item) ? item.toLowerCase() : item) !== key
  ));
  return normalizeRecentWorkspaces([clean, ...deduped], max);
}

/**
 * Config-page fields that reference the token but must never receive the
 * real secret back over IPC (SEC-NEW-1: the renderer is an untrusted
 * display layer — it may keep editing other fields without re-typing the
 * token). The renderer sends these sentinel values back on save and they
 * are mapped to "keep the stored token" instead of overwriting it.
 */
export const TOKEN_MASK = '******';
const TOKEN_MASKS = new Set([TOKEN_MASK, '']);

/**
 * P2-A 同规则（local-agent/provider.ts 的 providerBaseUrlOrigin）：baseUrl 的
 * origin 归一（scheme + host + port）。`new URL().origin` 自动折叠默认端口并把
 * host 转小写；路径 / query / fragment 不参与比较。仅接受 http(s)，其余（含
 * 非法 URL）返回 ''，调用方按「origin 已变化」fail-closed 处理。
 *
 * 为什么在 config-store 内联一份而不 import local-agent/provider：config-store
 * 是 Electron 主进程模块，且 workspace-hub.selftest 会用 require shim 直接加载
 * 本文件源码；反向 import provider 会给裸 Node selftest 增加运行期依赖（provider
 * 还牵连 agent/runtime），破坏其隔离面。两份实现的边界由各自 selftest 钉住。
 */
function providerBaseUrlOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

/** 只有两边都能解析且 origin 全等才算同源；任一非法都按 origin 变更处理。 */
function isSameProviderOrigin(a: unknown, b: unknown): boolean {
  const left = providerBaseUrlOrigin(a);
  const right = providerBaseUrlOrigin(b);
  return left !== '' && left === right;
}

/**
 * S-2（audit-r4）：严格加密模式的开关。
 * 设 EXECUTOR_REQUIRE_ENCRYPTED_TOKEN=1/true 后，token **不得**以明文落盘：
 * 无 OS keyring（典型 Linux 无桌面/gnome-keyring 未运行）时 save() 跳过 token
 * 写入并 error 级记录，而不是按 ADR-012 的兼容姿态存明文。
 */
export function isStrictTokenEncryption(): boolean {
  const v = (process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

// electron-store 11 的默认导出即类本身；经类型导入拿到实例形状，
// 运行时构造器（any）在此收窄。name 显式传 'config'（与库默认值同值，
// 行为不变）：configFilePath() 对损坏恢复/权限收紧所用的落盘路径必须与
// store 实际读写路径是同一个，不能依赖"默认名恰好如此"的隐式契约。
type ElectronStoreInstance = ElectronStoreClass<StoredAppConfig>;
const STORE_FILE_NAME = 'config';
const StoreCtor = Store as unknown as new (options?: {
  defaults?: Partial<StoredAppConfig>;
  name?: string;
}) => ElectronStoreInstance;

export class ConfigStore {
  private store: ElectronStoreInstance;

  constructor() {
    // P1-1：config.json 损坏（断电写半行/磁盘满/手改坏 JSON）时，conf 16 的
    // `clearInvalidConfig` 默认 false → 构造抛 SyntaxError，此前直接炸进
    // crash-guard → 每次启动弹「重启即可恢复」后退出，重启永远无效（无限
    // 崩溃循环）。这里交给 config-recovery 的决策层：坏文件改名
    // `config.json.corrupt-<ts>` 留证（同目录，token 等字段可手工抢救）→
    // 以 defaults 重建继续启动。决策语义与测试见 config-recovery.ts 头注。
    this.store = createStoreToleratingCorruption<ElectronStoreInstance>({
      createStore: () => new StoreCtor({ defaults, name: STORE_FILE_NAME }),
      configPath: ConfigStore.configFilePath(),
      logWarn: (message) => log.warn(message),
    }).store;
    // 初始化 workDir 默认值
    if (!this.store.get('workDir')) {
      this.store.set('workDir', path.join(app.getPath('userData'), 'tasks'));
    }
    this.migratePlaintextToken();
    // R30：存量配置里的认证类自定义 headers 在启动迁移时剔除，避免明文继续落盘。
    this.migrateProviderAuthHeaders();
    // P3-2：构造路径可能没有触发写盘（文件不存在时 chmod 静默跳过），
    // 每次保存后的收紧才是常态生效点；此处覆盖"存量 0644 文件"场景。
    hardenConfigFilePermissions(ConfigStore.configFilePath());
  }

  /**
   * 配置文件的绝对路径（`<userData>/config.json`）。electron-store 在主进程
   * 的默认 cwd 就是 userData、默认文件名就是 'config'（构造时已显式传入），
   * 损坏恢复（P1-1）与权限收紧（P3-2）据此定位同一个文件。
   */
  static configFilePath(): string {
    return path.join(app.getPath('userData'), `${STORE_FILE_NAME}.json`);
  }

  /**
   * SEC-NEW-1 / ADR-012: one-shot lazy migration of the legacy plaintext
   * token. Encrypt-in-place on startup; if encryption is unavailable or
   * fails, keep the plaintext usable (fail-safe) and retry next launch —
   * never drop a working credential because of a migration problem.
   */
  private migratePlaintextToken(): void {
    const current = this.store.get('executorToken') as string;
    // '' and already-encrypted values need no migration.
    if (!current || isValueEncrypted(current)) return;
    const enc = encryptToken(current);
    if (enc !== null) {
      // electron-store writes are atomic (temp file + rename): the
      // plaintext is replaced by the envelope in one step, no dual-field
      // compat window (ADR-012 rejected the two-truth variant).
      this.store.set('executorToken', enc);
    }
    // enc === null → safeStorage unavailable/failed: plaintext stays, the
    // once-per-launch warn was already emitted by token-crypto.
  }

  /**
   * R30（headers-secret）：把历史版本写入的认证类自定义 headers 从磁盘剔除。
   * 复用读面同一份消毒函数（认证头直接丢弃、普通头原样保留），只在确有变化时
   * 写回；不记录任何头值，日志只提示用户改用 API Key 字段。
   */
  private migrateProviderAuthHeaders(): void {
    const rows = this.store.get('localAgentProviders');
    if (!Array.isArray(rows)) return;
    let changed = false;
    const next: LocalAgentProviderRecord[] = rows.map((raw: LocalAgentProviderRecord) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      if (!raw.headers || typeof raw.headers !== 'object' || Array.isArray(raw.headers)) return raw;
      const before = Object.keys(raw.headers).length;
      const headers = sanitizeProviderHeaders(raw.headers);
      const after = headers ? Object.keys(headers).length : 0;
      if (before === after) return raw;
      changed = true;
      const copy = { ...raw } as LocalAgentProviderRecord & Record<string, unknown>;
      if (headers) copy.headers = headers;
      else delete copy.headers;
      return copy;
    });
    if (!changed) return;
    this.store.set('localAgentProviders', next);
    log.warn('[L-CORE] 已移除 provider 自定义 headers 中的认证类请求头，请改用 API Key 字段');
  }

  /**
   * Raw read of the FULL config (encrypted token envelope intact). Main
   * process only — IPC reads must use getAllMasked(); consumers that need
   * the usable secret use getDecryptedToken() via resolveToken().
   */
  getAll(): AppConfig {
    return this.store.store as AppConfig;
  }

  /**
   * SEC-NEW-1: write path. A plaintext token arriving here is encrypted
   * before it hits the store; a stored/derived mask sentinel keeps the
   * existing stored value. When encryption is unavailable the plaintext is
   * stored as-is (ADR-012 degraded posture, warn once via token-crypto).
   */
  save(config: Partial<AppConfig>): void {
    // P2（本轮）：provider 白名单先整体校验再写任何键。否则 config:import 的
    // 标量字段（adminApiUrl 等）已先落盘、直到最后的 setter 才发现 apiKeyEnc
    // 是明文——用户看到「导入失败」，磁盘却已被部分改写。校验失败时整次 save
    // 不产生任何写入（provider 列表的原子性至少与本闸覆盖的字段一致）。
    const nextProviders = Object.prototype.hasOwnProperty.call(config, 'localAgentProviders')
      ? this.sanitizeLocalAgentProviders(
          (config.localAgentProviders ?? []) as LocalAgentProviderRecord[],
          this.getLocalAgentProviders(),
        )
      : null;
    for (const [k, v] of Object.entries(config)) {
      if (k === 'executorToken' && typeof v === 'string') {
        if (v === '') {
          // Explicit empty string = clear the token (user wiped the field).
          this.store.set(k, '');
          continue;
        }
        if (isValueEncrypted(v) || TOKEN_MASKS.has(v)) {
          // Encrypted round-trip (internal callers / getAll feed-back) and
          // mask sentinels both mean "token unchanged".
          if (!TOKEN_MASKS.has(v)) this.store.set(k, v);
          continue;
        }
        const enc = encryptToken(v, { requireEncryption: isStrictTokenEncryption() });
        if (enc !== null) {
          this.store.set(k, enc);
        } else if (isStrictTokenEncryption()) {
          // S-2：严格模式 + 无 keyring → 不写 token（保留旧值），绝不降级明文。
          // token-crypto 已 error 级记录原因与修法；此处不覆盖旧存储值。
          log.error(
            '[SEC-NEW-1] Token save rejected: encryption unavailable and ' +
              'EXECUTOR_REQUIRE_ENCRYPTED_TOKEN is set — keeping the previous stored value.',
          );
        } else {
          this.store.set(k, v);
        }
        continue;
      }
      if (k === 'localAgentProviders' || k === 'acfConsoleSession' || k === 'personalNode') {
        // 白名单键走专用 setter（逐项消毒 + clone），不接受调用方塞进来的裸对象图。
        continue;
      }
      this.store.set(k as keyof AppConfig, v);
    }
    if (nextProviders !== null) {
      this.store.set('localAgentProviders', nextProviders);
    }
    if (Object.prototype.hasOwnProperty.call(config, 'acfConsoleSession')) {
      const session = config.acfConsoleSession;
      if (session) this.setAcfConsoleSession(session);
      else this.clearAcfConsoleSession();
    }
    // P3-2：写盘后收紧权限——config.json 含执行器共享令牌，不能跟随 umask
    // 放开同机其他用户的读权限（best-effort：Windows/权限被拒时静默跳过）。
    hardenConfigFilePermissions(ConfigStore.configFilePath());
  }

  /**
   * Raw read (encrypted form intact). Only for internal main-process use —
   * never expose over IPC; use getDecryptedToken() for the real secret.
   */
  get<K extends keyof StoredAppConfig>(key: K): StoredAppConfig[K] {
    return this.store.get(key);
  }

  /** C10：系统级热键本机配置写入（不参与 config:save / 导入 / 导出白名单）。 */
  saveGlobalShortcutConfig(patch: Partial<GlobalShortcutConfig>): void {
    if (typeof patch.globalShortcutEnabled === 'boolean') {
      this.store.set('globalShortcutEnabled', patch.globalShortcutEnabled);
    }
    if (typeof patch.globalShortcutAccelerator === 'string') {
      this.store.set('globalShortcutAccelerator', patch.globalShortcutAccelerator.trim());
    }
    hardenConfigFilePermissions(ConfigStore.configFilePath());
  }

  /** R14：Git 写开关读取；缺失/非布尔按 true 处理（保持既有行为）。 */
  getGitWriteEnabled(): boolean {
    const raw = this.store.get('gitWriteEnabled');
    return typeof raw === 'boolean' ? raw : true;
  }

  /**
   * Raw write for main-process internal fields (autoStart etc.). Secret /
   * whitelist keys go through their dedicated writers (save /
   * setLocalAgentProviders / setAcfConsoleSession); the guard below enforces
   * that at runtime instead of trusting the caller.
   */
  setRaw<K extends keyof AppConfig>(key: K, value: AppConfig[K]): void {
    // P2（本轮）：把「凭据/白名单键必须走专用写入方法」从注释升级为运行时闸。
    // setRaw 是公开泛型入口，若不拦，未来任何调用方都能绕过 setLocalAgentProviders
    // 的 apiKeyEnc 写入闸或 save() 的 executorToken 加密分支。
    if (
      key === 'executorToken' ||
      key === 'localAgentProviders' ||
      key === 'acfConsoleSession' ||
      key === 'personalNode'
    ) {
      throw new Error(
        `${String(key)} 必须经专用写入方法（save / setLocalAgentProviders / setAcfConsoleSession / setPersonalNode），禁止 setRaw 绕过`,
      );
    }
    // electron-store 12（底层 conf 14）收紧了 set 的泛型：value 必须是
    // `Exclude<T[Key], undefined>`。AppConfig 含可选字段（uiLanguage? 等），
    // 于是 `AppConfig[K]` 在 K 未收窄时是含 undefined 的联合，直接传会 TS2769。
    // 这里的调用方都是「确实要写入某个值」的场景（undefined 不该走 setRaw，
    // 要清除字段应走 delete），故用断言对齐库的签名；运行时仍是同一个调用。
    this.store.set(key, value as Exclude<StoredAppConfig[K], undefined>);
  }

  /** Main-process consumers (executor-process env, future rotate flows). */
  getDecryptedToken(): string {
    return decryptToken(this.store.get('executorToken') as string);
  }

  /** L-CORE：本地 provider 白名单读取（返回 clone，调用方改不动内存态）。 */
  getLocalAgentProviders(): LocalAgentProviderRecord[] {
    const raw = this.store.get('localAgentProviders');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p): p is LocalAgentProviderRecord => !!p && typeof p === 'object')
      .map((p) => ({ ...p }));
  }

  /**
   * L-CORE/P2：provider 白名单的**唯一映射与写入闸**（setLocalAgentProviders 与
   * save() 共用；调用方拿不到未经此闸的记录）。
   *
   * apiKeyEnc 的接受形态：
   *   ① 空串 / undefined             —— 清空该 provider 的密钥；
   *   ② TOKEN_MASK（`******`）        —— 前端掩码回写 = 保留已存信封；
   *   ③ isValueEncrypted() === true   —— safeStorage 信封，原样透传（不二次加密）。
   *
   * 其它非空字符串一律**拒绝**并给可读错误。这里刻意选「拒绝」而不是
   * 「encryptToken 后静默写入」：config:import 的文件是外部输入，调用方意图
   * 无法判定；静默加密会把「导入了明文配置」这一事实掩盖掉（用户以为迁移成功，
   * 实际密钥来源/完整性无从核对）。宁可让导入失败并提示重新输入 API Key。
   *
   * ADR-012 兼容例外：本机 safeStorage 不可用且未开
   * EXECUTOR_REQUIRE_ENCRYPTED_TOKEN 时，local-agent/provider.ts 的
   * saveLocalProvider 按既有降级姿态会交来明文（无 keyring 的 Linux 离线机器
   * 必须还能保存 provider）。这里只在「确实无法加密」时保留该明文并 warn；
   * 一旦加密能力可用，明文仍被拒绝——不把降级当成绕过写入闸的通用后门。
   *
   * P2-A 同规则：掩码只允许在同 origin 的 baseUrl 上复用旧密钥；origin
   * （scheme + host + port）变化时拒绝，避免旧 Bearer key 被发往新 host。
   */
  private sanitizeLocalAgentProviders(
    providers: LocalAgentProviderRecord[],
    existing: LocalAgentProviderRecord[],
  ): LocalAgentProviderRecord[] {
    const cleaned: LocalAgentProviderRecord[] = [];
    for (const p of Array.isArray(providers) ? providers : []) {
      if (!p || typeof p !== 'object') continue;
      const id = typeof p.id === 'string' ? p.id.trim().slice(0, 120) : '';
      const baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl.trim().slice(0, 2_000) : '';
      const model = typeof p.model === 'string' ? p.model.trim().slice(0, 200) : '';
      if (!id || !baseUrl || !model) continue;
      const rec: LocalAgentProviderRecord = {
        id,
        label: typeof p.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 120) : id,
        baseUrl,
        model,
        enabled: p.enabled !== false,
      };
      // R30：写路径唯一闸——认证类请求头属于凭据，必须走 API Key 字段。
      assertWritableProviderHeaders(p.headers);
      if (p.apiKeyEnc !== undefined && typeof p.apiKeyEnc !== 'string') {
        throw new Error(
          `provider「${id}」的 apiKeyEnc 类型非法：只接受 enc:ss: 加密信封、掩码或空值`,
        );
      }
      // constant-time-exempt: 比较的是公开掩码哨兵常量而非密钥本身，仅判定「是否保留旧信封」，不涉及秘密值
      if (p.apiKeyEnc === TOKEN_MASK) {
        // getAllMasked() 回写：掩码 = 保留旧信封。
        const prev = existing.find((e) => e.id === id);
        if (prev?.apiKeyEnc) {
          // P2-A 同规则（local-agent/provider.ts 的 saveLocalProvider）：掩码
          // 表示「沿用旧密钥」，baseUrl 的 origin 一变就绝不能再把旧 Bearer key
          // 发往新 host。拒绝保存并给可读错误（不静默丢 key，也不迁移 key）。
          if (!isSameProviderOrigin(prev.baseUrl, baseUrl)) {
            throw new Error(
              `provider「${id}」baseUrl 变更后需重新输入 API Key（掩码不能跨 origin 复用旧密钥）`,
            );
          }
          rec.apiKeyEnc = prev.apiKeyEnc;
        } else if (prev?.apiKey) {
          // R396 S9 存量：磁盘只有旧明文 apiKey（无 apiKeyEnc）时也要保留并趁保存加密迁移。
          if (!isSameProviderOrigin(prev.baseUrl, baseUrl)) {
            throw new Error(
              `provider「${id}」baseUrl 变更后需重新输入 API Key（掩码不能跨 origin 复用旧密钥）`,
            );
          }
          const migrated = encryptToken(prev.apiKey, { requireEncryption: isStrictTokenEncryption() });
          rec.apiKeyEnc = migrated ?? prev.apiKey;
        }
      } else if (typeof p.apiKeyEnc === 'string' && p.apiKeyEnc !== '') {
        if (isValueEncrypted(p.apiKeyEnc)) {
          // 已是 enc:ss: 信封：原样透传，绝不二次加密。
          rec.apiKeyEnc = p.apiKeyEnc;
        } else {
          // 疑似明文。先探测本机是否具备加密能力：具备 ⇒ 拒绝（见方法头注的
          // 「拒绝优先」理由）；不具备且非严格模式 ⇒ ADR-012 降级姿态。
          const encrypted = encryptToken(p.apiKeyEnc);
          if (encrypted !== null || isStrictTokenEncryption()) {
            throw new Error(
              `provider「${id}」的 apiKeyEnc 必须是 enc:ss: 加密信封或掩码；拒绝明文落盘（请通过 provider 保存流程重新输入 API Key）`,
            );
          }
          log.warn(
            `[L-CORE] provider ${id} 的 apiKeyEnc 以明文落盘：本机 safeStorage 不可用（ADR-012 降级姿态）`,
          );
          rec.apiKeyEnc = p.apiKeyEnc;
        }
      }
      // R396 / DL-02：历史明文 apiKey 字段（真机 S9 注入形态）按 executorToken
      // 同语义处理：掩码/空串 = 保留旧密钥（不覆盖、不清空），真实值先加密再
      // 落到 apiKeyEnc，绝不让明文 key 原样留盘。明文字段本身永不写入 rec。
      if (p.apiKey !== undefined && typeof p.apiKey !== 'string') {
        throw new Error(`provider「${id}」的 apiKey 类型非法：只接受字符串`);
      }
      // constant-time-exempt: 只与展示用占位符 TOKEN_MASK 或空串比较，判断“未修改”，不比较真实密钥
      if (p.apiKey === TOKEN_MASK || p.apiKey === '') {
        // 掩码/空串 = 保留存量（executorToken 同语义）：从头注的 existing 里
        // 取回旧信封；空串不清空——这是「读面掩码回写」，不是用户主动清 key
        // （显式清空走 setLocalAgentProviders 的 apiKeyEnc:'' 分支）。
        const prev = existing.find((e) => e.id === id);
        if (prev?.apiKeyEnc && !isSameProviderOrigin(prev.baseUrl, baseUrl)) {
          throw new Error(
            `provider「${id}」baseUrl 变更后需重新输入 API Key（掩码不能跨 origin 复用旧密钥）`,
          );
        }
        if (prev?.apiKeyEnc) rec.apiKeyEnc = prev.apiKeyEnc;
        else if (prev?.apiKey) {
          // R396 S9：旧明文 key 的掩码回写必须保留（并在此刻迁移到加密信封）。
          if (!isSameProviderOrigin(prev.baseUrl, baseUrl)) {
            throw new Error(
              `provider「${id}」baseUrl 变更后需重新输入 API Key（掩码不能跨 origin 复用旧密钥）`,
            );
          }
          const migrated = encryptToken(prev.apiKey, { requireEncryption: isStrictTokenEncryption() });
          rec.apiKeyEnc = migrated ?? prev.apiKey;
        }
      } else if (typeof p.apiKey === 'string') {
        const enc = encryptToken(p.apiKey, { requireEncryption: isStrictTokenEncryption() });
        if (enc !== null) {
          rec.apiKeyEnc = enc;
        } else if (isStrictTokenEncryption()) {
          throw new Error(`provider「${id}」的 apiKey 加密不可用（严格模式），拒绝明文落盘`);
        } else {
          // ADR-012 降级姿态：与 apiKeyEnc 的明文分支同款 warn-once。
          log.warn(`[L-CORE] provider ${id} 的 apiKey 以明文落盘：safeStorage 不可用（ADR-012 降级）`);
          rec.apiKeyEnc = p.apiKey;
        }
      }
      if (Number.isFinite(p.temperature)) {
        rec.temperature = Math.min(2, Math.max(0, Number(p.temperature)));
      }
      if (Number.isFinite(p.maxTokens)) {
        rec.maxTokens = Math.min(128_000, Math.max(1, Math.floor(Number(p.maxTokens))));
      }
      // R23：旧白名单只保留 id/label/baseUrl/model/鉴权/温度/maxTokens，
      // 把设置页保存的 modelConfigs（含 reasoningEffort / thinkingBudget）
      // 与 apiFormat 全丢了 —— 下次 resolveProviderLlm 读不到，思考配置静默失效。
      // 这里统一走纯函数消毒（与 provider.ts 写路径同语义），不触碰 apiKey 安全语义。
      const models = sanitizeProviderModels(p.models);
      if (models) rec.models = models;
      const modelConfigs = sanitizeProviderModelConfigs(p.modelConfigs);
      if (modelConfigs) rec.modelConfigs = modelConfigs;
      const apiFormat = cleanProviderApiFormat(p.apiFormat);
      if (apiFormat) rec.apiFormat = apiFormat;
      const effort = cleanProviderEffort(p.reasoningEffort);
      if (effort) rec.reasoningEffort = effort;
      if (typeof p.supportsVision === 'boolean') rec.supportsVision = p.supportsVision;
      if (typeof p.supportsTools === 'boolean') rec.supportsTools = p.supportsTools;
      const timeoutMs = sanitizeProviderTimeoutMs(p.timeoutMs);
      if (timeoutMs !== undefined) rec.timeoutMs = timeoutMs;
      // R30：认证类项由 assertWritableProviderHeaders 拒绝；这里再按读面规则
      // 消毒一次，保证任何绕过闸的调用方也不会把认证头明文落盘。
      const headers = sanitizeProviderHeaders(p.headers);
      if (headers) rec.headers = headers;
      cleaned.push(rec);
    }
    return cleaned.slice(0, 50);
  }

  /**
   * L-CORE：本地 provider 白名单写入（逐字段消毒；空/非法条目直接丢弃；
   * 明文 apiKeyEnc / 跨 origin 掩码按写入闸抛错，见 sanitizeLocalAgentProviders）。
   */
  setLocalAgentProviders(providers: LocalAgentProviderRecord[]): void {
    const existing = this.getLocalAgentProviders();
    const cleaned = this.sanitizeLocalAgentProviders(providers, existing);
    this.store.set('localAgentProviders', cleaned);
  }

  /** 最近工作区读取（返回归一化 clone；非法/历史脏数据不会进入 renderer）。 */
  getRecentWorkspaces(): string[] {
    return normalizeRecentWorkspaces(this.store.get('recentWorkspaces'));
  }

  /**
   * 最近工作区落盘：pickWorkspace 成功后调用。去重、置顶、上限 10；
   * 只存绝对路径，basename 投影由 renderer 负责。返回新列表供调用方核验。
   */
  touchRecentWorkspace(picked: string): string[] {
    const next = touchRecentWorkspace(this.getRecentWorkspaces(), picked);
    this.setRaw('recentWorkspaces', next);
    return next;
  }

  /** 从最近工作区列表移除（只影响列表，不删除本地目录）。 */
  removeRecentWorkspace(picked: string): string[] {
    const clean = typeof picked === 'string' ? picked.trim() : '';
    if (!clean) return this.getRecentWorkspaces();
    const next = this.getRecentWorkspaces().filter((item) => item !== clean);
    this.setRaw('recentWorkspaces', next);
    return next;
  }

  /** A-CORE：管理面会话白名单读取（返回 clone；非信封值视为无效会话）。 */
  getAcfConsoleSession(): AcfSession | undefined {
    const raw = this.store.get('acfConsoleSession') as AcfSession | undefined;
    if (!raw || typeof raw !== 'object') return undefined;
    const accessEnc = typeof raw.accessEnc === 'string' && isValueEncrypted(raw.accessEnc)
      ? raw.accessEnc
      : '';
    const refreshEnc = typeof raw.refreshEnc === 'string' && isValueEncrypted(raw.refreshEnc)
      ? raw.refreshEnc
      : '';
    if (!accessEnc || !refreshEnc) return undefined;
    const user = raw.user && typeof raw.user === 'object' ? raw.user : undefined;
    if (!user) return undefined;
    return {
      accessEnc,
      refreshEnc,
      user: {
        id: typeof user.id === 'string' ? user.id.slice(0, 120) : '',
        username: typeof user.username === 'string' ? user.username.slice(0, 120) : '',
        role: typeof user.role === 'string' ? user.role.slice(0, 60) : 'user',
      },
      expiresAt: Number.isFinite(raw.expiresAt) ? Number(raw.expiresAt) : 0,
    };
  }

  /** A-CORE：管理面会话白名单写入（只收 safeStorage 信封；逐字段消毒）。 */
  setAcfConsoleSession(session: AcfSession): void {
    if (!session || typeof session !== 'object') return;
    const accessEnc = typeof session.accessEnc === 'string' && isValueEncrypted(session.accessEnc)
      ? session.accessEnc
      : '';
    const refreshEnc = typeof session.refreshEnc === 'string' && isValueEncrypted(session.refreshEnc)
      ? session.refreshEnc
      : '';
    if (!accessEnc || !refreshEnc) return;
    const user = session.user && typeof session.user === 'object' ? session.user : undefined;
    const clean: AcfSession = {
      accessEnc,
      refreshEnc,
      user: {
        id: typeof user?.id === 'string' ? user.id.slice(0, 120) : '',
        username: typeof user?.username === 'string' ? user.username.slice(0, 120) : '',
        role: typeof user?.role === 'string' ? user.role.slice(0, 60) : 'user',
      },
      expiresAt: Number.isFinite(session.expiresAt) ? Math.floor(session.expiresAt) : 0,
    };
    this.store.set('acfConsoleSession', clean);
  }

  /** A-CORE：退出登录——整键删除，不留残余信封。 */
  clearAcfConsoleSession(): void {
    this.store.delete('acfConsoleSession' as keyof AppConfig);
  }

  /** C1：本机节点绑定白名单读取（坏形状归一化为 undefined，不抛）。 */
  getPersonalNode(): PersonalNodeBinding | undefined {
    return normalizeBinding(this.store.get('personalNode'));
  }

  /**
   * C1：本机节点绑定白名单写入。
   *
   * 只接受已经过归一化的形状；`machineTokenEnc` 缺失（例如在无 keyring 的
   * 环境里试图写入明文令牌）直接拒绝——绝不把明文凭据写进 config.json。
   */
  setPersonalNode(binding: PersonalNodeBinding): void {
    const clean = normalizeBinding(binding);
    if (!clean || !clean.machineTokenEnc) {
      log.warn('[personal-node] binding rejected: missing or malformed credential envelope');
      return;
    }
    this.store.set('personalNode', clean);
  }

  /**
   * C1：退出登录只清节点归属，保留设备身份（installId / fingerprint / 令牌）。
   * 整键删除会让下次登录变成「一台新设备」，破坏幂等目标。
   */
  clearPersonalNodeBinding(): void {
    const current = normalizeBinding(this.store.get('personalNode'));
    if (!current) {
      this.store.delete('personalNode' as keyof AppConfig);
      return;
    }
    this.store.set('personalNode', {
      installId: current.installId,
      fingerprint: current.fingerprint,
      machineTokenEnc: current.machineTokenEnc,
    });
  }

  /**
   * R396 / DL-02：**仅主进程**读取 provider 原始记录（含真实 apiKeyEnc，
   * 供 resolveProviderLlm 解密后发送 Bearer）。绝不跨 IPC 桥、绝不进导出。
   * 与 getAllMasked 刻意分离：读面投影会掩码密钥，执行器需要的是真值。
   */
  getProviderRecordsForExecution(): LocalAgentProviderRecord[] {
    return this.getLocalAgentProviders();
  }

  /**
   * IPC-facing read (DL-02/03/04): 磁盘原始配置 → 对外安全投影。
   *
   * 刻意在本文件内联实现（而非 import 纯模块）：config-store 被多个裸 Node
   * selftest 经 require shim 加载，新增顶层依赖会要求所有 shim 同步改动；
   * 读面投影本体另有纯模块 config-read-projection.ts 供 selftest/export-flows
   * 驱动，两者行为由 config-sanitize.selftest 的对照断言钉住（同一规则集）。
   *
   * ① 已知字段白名单 + 类型钳制（DL-03：磁盘坏类型/未知字段不进 renderer）；
   * ② provider 逐条字段白名单 + 密钥掩码（DL-02：明文 apiKey 不外泄）；
   * ③ 剔除用户视图/绝对路径/设备绑定（DL-04）。
   */
  getAllMasked(): AppConfig {
    const raw = this.getAll() as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    // 与 config-sanitize 的 KNOWN_CONFIG_KEYS 对齐；IMMUTABLE 键中只有
    // `configured`（布尔标志，Wizard 首屏依赖）在**读面**回传，session 不回传。
    const readKeys = [
      'configured', 'adminApiUrl', 'executorName', 'executorHost', 'executorPort',
      'executorAddressPublic', 'workDir', 'maxConcurrentTasks', 'autoStart',
      'autoStartExecutor', 'notifyEnabled', 'notifyQuietHoursEnabled',
      'notifyQuietStart', 'notifyQuietEnd', 'theme', 'logLevel', 'uiLanguage',
      'uvPath', 'uvPythonInstallDir', 'uvPythonInstallMirror',
      'interpreterDownloadTimeoutMs', 'pypiRegistryUrl', 'pullMode',
      'gitWriteEnabled',
      'agentPermissionProfile', 'agentCodeExecution', 'agentSandboxBackend',
      'agentHostAccess', 'agentTaskExecution', 'agentAllowedApps',
      'agentAllowedDomains', 'agentEnabled',
    ] as const;
    for (const key of readKeys) if (key in raw) out[key] = raw[key];
    // DL-03：数值/枚举/布尔/清单的坏类型按 config-store defaults 钳制；这里只
    // 做读面防御，写面的完整消毒语义（域名白名单等）仍以 config-sanitize 为准。
    const numeric: [string, number, number, number][] = [
      ['executorPort', 8002, 1, 65535],
      ['maxConcurrentTasks', 10, 1, 100],
      ['interpreterDownloadTimeoutMs', 0, 0, 86_400_000],
    ];
    for (const [key, dflt, min, max] of numeric) {
      const n = Number(out[key]);
      out[key] = Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : dflt;
    }
    const enums: [string, string[], string][] = [
      ['uiLanguage', ['zh', 'en', 'auto'], 'en'],
      ['theme', ['light', 'dark', 'system'], 'system'],
      ['logLevel', ['info', 'debug', 'error'], 'info'],
    ];
    for (const [key, values, dflt] of enums) {
      const v = typeof out[key] === 'string' ? (out[key] as string).trim().toLowerCase() : '';
      out[key] = values.includes(v) ? v : dflt;
    }
    for (const key of ['autoStart', 'autoStartExecutor', 'notifyEnabled', 'notifyQuietHoursEnabled', 'pullMode', 'agentEnabled']) {
      if (key in out && typeof out[key] !== 'boolean') delete out[key];
    }
    // R14：读面把缺失/非布尔归一化为 true（保持既有行为）；只有显式 false 才关闭。
    out.gitWriteEnabled = out.gitWriteEnabled !== false;
    out.configured = raw.configured === true;
    out.executorToken = typeof raw.executorToken === 'string' && raw.executorToken !== '' ? TOKEN_MASK : '';
    // executorToken 不走通用白名单（密钥键单独处理）。
    const providers = Array.isArray(raw.localAgentProviders) ? raw.localAgentProviders : [];
    out.localAgentProviders = providers
      .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && !Array.isArray(p))
      .map((p) => {
        const view: Record<string, unknown> = {};
        for (const key of ['id', 'label', 'baseUrl', 'model', 'temperature', 'maxTokens', 'enabled']) {
          if (key in p) view[key] = p[key];
        }
        // R31（baseUrl-credential）：baseUrl 可能内嵌 userinfo/query 凭据，
        // 读面只回显剥离凭据后的地址（普通 baseUrl 逐字不变）。
        const baseUrl = sanitizeProviderBaseUrl(p.baseUrl);
        if (baseUrl !== undefined) view.baseUrl = baseUrl;
        else delete view.baseUrl;
        // R23：读面补齐落盘白名单字段，统一复用 R23 消毒函数；坏值丢弃或钳制，
        // 不引入新的安全语义，也不触碰 apiKey / apiKeyEnc 的加密与掩码规则。
        const models = sanitizeProviderModels(p.models);
        if (models) view.models = models;
        const modelConfigs = sanitizeProviderModelConfigs(p.modelConfigs);
        if (modelConfigs) view.modelConfigs = modelConfigs;
        const apiFormat = cleanProviderApiFormat(p.apiFormat);
        if (apiFormat) view.apiFormat = apiFormat;
        const effort = cleanProviderEffort(p.reasoningEffort);
        if (effort) view.reasoningEffort = effort;
        if (typeof p.supportsVision === 'boolean') view.supportsVision = p.supportsVision;
        if (typeof p.supportsTools === 'boolean') view.supportsTools = p.supportsTools;
        const timeoutMs = sanitizeProviderTimeoutMs(p.timeoutMs);
        if (timeoutMs !== undefined) view.timeoutMs = timeoutMs;
        // R30：读面复用同一消毒函数——认证类头整项剔除，明文绝不跨桥。
        const headers = sanitizeProviderHeaders(p.headers);
        if (headers) view.headers = headers;
        const hasKey =
          (typeof p.apiKeyEnc === 'string' && p.apiKeyEnc !== '') ||
          (typeof p.apiKey === 'string' && p.apiKey !== '');
        view.apiKeyEnc = hasKey ? TOKEN_MASK : '';
        return view;
      });
    return out as unknown as AppConfig;
  }
}
