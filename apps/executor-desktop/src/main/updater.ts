import { app, BrowserWindow, dialog } from 'electron';
// F-37（UIUX 审计）：下载取消——electron-updater 6.x 原生支持在途下载中断：
// `downloadUpdate(cancellationToken)` + `CancellationToken.cancel()`（安装包
// 下载被 abort，downloadUpdate 的 Promise 以取消错误 reject）。调研结论：
// 原生取消可行，无需降级到「关闭弹窗 + 不自动安装」方案。
import { autoUpdater, CancellationToken } from 'electron-updater';
import log from './logger';
import { createRunCheck, createPeriodicCheck } from './updater-runcheck';
import { resolveUiLanguage } from './ui-language';
import { uiText } from './ui-texts';
// B-3②：已下载版本的持久化标记（纯 Node 模块，见该文件头注）。
import {
  isSameDownloadedVersion,
  readDownloadedUpdateMarker,
  writeDownloadedUpdateMarker,
} from './update-marker';

/**
 * DSK-03: 桌面自动更新（双源）。
 *
 * 源选择（优先级从高到低）：
 *  1) env AUTOUPDATE_URL —— 通用 HTTP 源（generic provider）。走
 *     executor-packages 通道/私有化部署的自定义更新服务器，目录布局与
 *     electron-builder 产物一致（latest-linux.yml + *.AppImage / *.deb）。
 *  2) electron-builder.yml 的 publish 段（provider: github，
 *     LuluDeer/AutoCodeFlow）—— 默认源，读取 GitHub Releases 上的
 *     latest-linux.yml 与对应安装包（打包时 electron-builder 会把
 *     app-update.yml 写进 resources/，electron-updater 自动加载）。
 *
 * 行为约束：
 *  - 仅生产环境启用（app.isPackaged 守卫在 initUpdater 调用方）；
 *  - 启动后延迟 30s 再检查，避开启动窗口的网络/IO 高峰；
 *  - autoDownload=false：检测到新版本只通知渲染层，用户确认后才下载安装；
 *  - 离线/私服无网/4xx/5xx 一律静默（log.warn 落盘），绝不打扰用户；
 *  - 版本回退（远端 <= 本地）不通知，isAvailable 保持 false。
 */

/** 启动后延迟检查的毫秒数。 */
export const UPDATE_CHECK_DELAY_MS = 30_000;

/** 审计二轮 B-7①：自动检查周期（6 小时）。旧实现只在启动 30s 后检查一次，
 *  之后永不自检——长时间驻留的桌面端会一直停在旧版本，直到用户手动点检查。 */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** updater IPC 事件通道名（preload 侧同名暴露）。 */
export const UPDATE_EVENTS = {
  available: 'updater:available',
  /** 下载进度（0-100）——独立通道，避免与 available 的 version 字段互相污染 */
  progress: 'updater:progress',
  downloaded: 'updater:downloaded',
  error: 'updater:error',
  /** TR-05：本轮检查确认「已是最新版本」。载荷 { version } = 当前 app 版本。
   *  背景检查也会广播（不弹界面）；设置页以 updater:check 的结构化返回值兜底，
   *  该通道留给需要感知「检查终态」的渲染层/诊断探针。 */
  notAvailable: 'updater:not-available',
} as const;

/**
 * updater:check 的「不支持」稳定哨兵：
 *  - `UPDATER_UNSUPPORTED_INSTALL`：app.isPackaged=false（开发模式，updater 未
 *    初始化）；或 Linux 非 AppImage（deb/rpm/pacman，electron-updater 不发事件）。
 *    渲染层用 development 标记区分开发模式提示。
 *  - `UPDATER_UNSIGNED_DARWIN`：macOS 打包态但**安装包未签名**（无 Developer ID
 *    / 未公证）。未签名包上 Squirrel.Mac 更新链不可靠（更新失败 / 被 Gatekeeper 拦），
 *    必须降级为「手动下载新版本」，不得把用户带进一条会静默失败的自更新链。
 */
export const UPDATER_UNSUPPORTED_INSTALL = 'UPDATER_UNSUPPORTED_INSTALL' as const;
export const UPDATER_UNSIGNED_DARWIN = 'UPDATER_UNSIGNED_DARWIN' as const;

export type UpdaterCheckSupportResult =
  | { ok: true }
  | {
      ok: false;
      error: typeof UPDATER_UNSUPPORTED_INSTALL | typeof UPDATER_UNSIGNED_DARWIN;
      development?: true;
    };

/**
 * TR-05：updater:check 的结构化结果（渲染层据此把「已发起检查」升级为终态）。
 *  - `{ ok:true, upToDate:true, version }`：打包态检查完成且没有更新；
 *  - `{ ok:true, upToDate:false, version }`：发现新版本（version=远端版本）；
 *  - `{ ok:true }`：检查完成但事件序列未给出可判定结果（保守回退）；
 *  - `{ ok:false, error }`：开发态/安装形态不支持或检查失败。
 */
export type UpdaterCheckResult =
  | { ok: true; upToDate?: boolean; version?: string }
  | { ok: false; error: string; development?: true };

/**
 * updater:check 前置闸门（纯函数，定向单测直接驱动）。
 * 未打包时绝不再走进 runCheck 拿「静默 no-op」冒充成功；非 AppImage / 未签名
 * 哨兵按安装形态分流。
 */
export function resolveUpdaterCheckSupport(
  isPackaged: boolean,
  platform: string,
  appImageEnv: string | undefined,
  signature: DarwinSignatureInfo | undefined,
): UpdaterCheckSupportResult {
  if (!isPackaged) {
    return { ok: false, error: UPDATER_UNSUPPORTED_INSTALL, development: true };
  }
  if (!isSelfUpdateSupported(platform, appImageEnv, signature)) {
    return {
      ok: false,
      error: platform === 'darwin' ? UPDATER_UNSIGNED_DARWIN : UPDATER_UNSUPPORTED_INSTALL,
    };
  }
  return { ok: true };
}

/**
 * 纯函数：semver 比较语义的「a 是否严格新于 b」。
 *  - 支持数值段与预发布段（-alpha.1 < 正式版；alpha.2 > alpha.1）；
 *  - 相等返回 false；回退（a 更旧）返回 false；
 *  - 解析失败的输入视为「不新于」，绝不触发升级弹窗。
 * 放在 selftest 里逐条断言（dist-selftest/updater.selftest.js）。
 */
export function isNewerVersion(a: string, b: string): boolean {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  if (pa.cmp(pb) !== 0) return pa.cmp(pb) > 0;
  return false;
}

/** 预发布标识排序权重：数字段按数值比，字符串段按字典序比（semver 规则）。 */
function comparePrerelease(l: string[], r: string[]): number {
  if (l.length === 0 && r.length === 0) return 0;
  // 无预发布段 > 有预发布段（1.0.0 > 1.0.0-alpha）
  if (l.length === 0) return 1;
  if (r.length === 0) return -1;
  const len = Math.max(l.length, r.length);
  for (let i = 0; i < len; i++) {
    const li = l[i];
    const ri = r[i];
    if (li === undefined) return -1; // 更短的一方更小
    if (ri === undefined) return 1;
    const ln = /^\d+$/.test(li);
    const rn = /^\d+$/.test(ri);
    if (ln && rn) {
      const d = Number(li) - Number(ri);
      if (d !== 0) return d > 0 ? 1 : -1;
    } else if (ln !== rn) {
      return ln ? -1 : 1; // 数字段 < 字符串段（semver 规则）
    } else {
      if (li !== ri) return li < ri ? -1 : 1;
    }
  }
  return 0;
}

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
  cmp(other: ParsedVersion): number;
}

function parseVersion(v: string): ParsedVersion | null {
  if (typeof v !== 'string') return null;
  // D-04：semver §10 规定 build metadata（`+build.7`）**不参与**优先级比较。
  // 旧正则不认 `+` → `1.10.0+build.7` 解析成 null → isNewerVersion 恒 false
  // → 带 build 的正式发布被静默丢弃（只落一条 info，用户永远看不到新版本）。
  // 这里显式接受并**丢弃** build 段（第 5 组不参与 cmp），语义与 semver 一致。
  const m = v.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const pre = m[4] ? m[4].split('.') : [];
  return {
    major,
    minor,
    patch,
    pre,
    cmp(o: ParsedVersion): number {
      if (major !== o.major) return major > o.major ? 1 : -1;
      if (minor !== o.minor) return minor > o.minor ? 1 : -1;
      if (patch !== o.patch) return patch > o.patch ? 1 : -1;
      return comparePrerelease(pre, o.pre);
    },
  };
}

/** 解析 AUTOUPDATE_URL；空/非法/非 https 返回 null（回落 GitHub 源）。 */
function resolveGenericFeedUrl(): string | null {
  const raw = process.env.AUTOUPDATE_URL;
  if (!raw || raw.trim() === '') return null;
  try {
    const u = new URL(raw.trim());
    // D2-P2-4: generic feed 只允许 https:。Linux 无签名兜底，http: 源可被中间人
    // 替换安装包；一律拒绝（回落默认源），不静默放行。
    if (u.protocol === 'http:') {
      log.warn(
        `updater: refusing insecure http: generic feed (${u.toString()}); require https: and falling back to default source`,
      );
      return null;
    }
    if (u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * PLAN-EXECUTOR-DESKTOP-UX 4.2：`updater:available` 载荷里 releaseNotes 的
 * **展示上限**（字符数）。
 *
 * 为什么必须封顶：releaseNotes 来自 GitHub Releases（或私有化 feed 的
 * latest-*.yml），内容完全由发布者决定。一个把整个 CHANGELOG 贴进 release
 * 的版本会产出几十万字符，经 IPC 序列化一次到渲染层，再被塞进横幅——主进程
 * 序列化卡顿 + 渲染层布局被撑爆，用户看到的是一条滚不动的巨墙。
 *
 * 4000 字符 ≈ 60 行中文正文：足够展示一个版本的要点，又不至于压垮横幅。
 */
export const RELEASE_NOTES_MAX_CHARS = 4_000;

/**
 * 纯函数：把 electron-updater 的 `updateInfo.releaseNotes` 归一化成**单段
 * 纯文本**（渲染层只做文本渲染，绝不走 HTML/Markdown）。
 *
 * 三种输入形态（见 builder-util-runtime 的 UpdateInfo）：
 *  · `string`            —— 常见（`updater.fullChangelog` 关闭）；
 *  · `Array<{version,note}>` —— `fullChangelog=true` 时的跨版本变更列表；
 *  · `null` / `undefined` / 其它脏值 —— 返回 ''（无更新日志，不是错误）。
 *
 * 归一化纪律：
 *  1. 数组按**版本从新到旧**拼接（electron-updater 给的顺序），每段前置
 *     `v<version>` 小标题；`note` 为 null 的版本跳过（有版本号没内容没意义）。
 *  2. 只做文本层面的规整（去 HTML 标签、压空行），**不做** Markdown → HTML
 *     转换——渲染层只用 {text}，任何标签进来都只会原样显示，没有 XSS 面。
 *  3. 超长截断到 RELEASE_NOTES_MAX_CHARS，末尾留省略标记（用户要知道"还有
 *     更多"而不是以为日志就这么短）。
 *  4. 绝不抛错——release notes 是锦上添花，任何异常都只能降级为空串，不得
 *     让 update-available 分支整体失败（那会让更新提示彻底消失）。
 *
 * 放在 selftest 里逐条断言（dist-selftest/updater.selftest.js）。
 */
export function normalizeReleaseNotes(raw: unknown): string {
  try {
    const blocks: string[] = [];
    if (typeof raw === 'string') {
      blocks.push(raw);
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item === null || typeof item !== 'object') continue;
        const entry = item as { version?: unknown; note?: unknown };
        const note = typeof entry.note === 'string' ? entry.note : '';
        if (note.trim() === '') continue;
        const version = typeof entry.version === 'string' ? entry.version.trim() : '';
        blocks.push(version ? `v${version}\n${note}` : note);
      }
    } else {
      return '';
    }

    const cleaned = blocks
      .map((block) => sanitizeReleaseNoteText(block))
      .filter((block) => block !== '');
    if (cleaned.length === 0) return '';

    const joined = cleaned.join('\n\n');
    if (joined.length <= RELEASE_NOTES_MAX_CHARS) return joined;
    // 截断标记占 1 字符（与 clip 同口径），保证结果长度 <= 上限。
    return `${joined.slice(0, RELEASE_NOTES_MAX_CHARS - 1)}…`;
  } catch {
    // 见上方纪律 4：任何异常都降级为空串。
    return '';
  }
}

/**
 * release note 正文的文本规整（normalizeReleaseNotes 的内部实现）：
 *  · HTML 标签整段删除——GitHub release body 是 Markdown，但私有化 feed 里
 *    出现过手写 HTML；渲染层不做 HTML 解析，留着标签只是噪音。
 *  · `<br>` / `</p>` / `</li>` 先换成换行，否则删标签会把相邻段落黏成一行。
 *  · 逐行去首尾空白、连续空行压成一个、整体去首尾空白。
 *  · 制表符换成两个空格（横幅是等宽排版，制表符会被浏览器渲染成巨大缩进）。
 */
function sanitizeReleaseNoteText(text: string): string {
  return text
    // <script>/<style> 整块（含内容）删除——只删标签会把 `alert(1)` 或整段 CSS
    // 当成正文留在横幅里。这里不做 HTML 解析，但这两个标签的内容永远不是
    // 人类可读的更新说明，整块丢弃比留下更接近"纯文本"的目标。
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    // 块级/换行标签 → 换行（在删标签之前处理，否则段落边界丢失）
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|li|div|h[1-6]|tr)>/gi, '\n')
    // 其余标签整段删除（含属性里的引号内容）
    .replace(/<[^>]*>/g, '')
    // HTML 实体：只处理最常见的四个，其余保持原样（不赌完整实体表）
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    // 控制字符（含 \r、\t 之外）一律清掉，防止不可见字符撑乱布局
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// NETOPT-C P3: updater:error 的显性化开关——用户主动检查 / 用户确认的下载
// 才广播；后台定时检查保持静默（离线/私服 404 不打扰用户）。
// NETOPT-D P3-1 / NETOPT-E P3-1 / NETOPT-E P2-4: runCheck 互斥 + 归因局部化
// 状态机（后台在飞→用户串行等待、用户在飞→后台跳过、error 只认最近发起方）
// 已抽到 updater-runcheck.ts（无 electron 依赖，selftest 直接驱动真实实现）。
// 这里只保留 downloading（下载显性流程标记，不属于检查状态机）。
// TR-05：本轮检查的确定性终态（供 updater:check 结构化返回）。electron-updater
// 的 checkForUpdates() 本身不告诉我们「有没有更新」，终态只在事件里出现：
//   update-available（且通过 isNewerVersion）→ available；
//   update-available 但远端不新 → not-available（generic 源手写坏版本时）；
//   update-not-available → not-available；error → error。
// 每次 doCheck 发起前清空，读点只在 user() await 返回后——与 runCheckState 的
// 串行化同源，不会被并发的后台检查污染。
type LastCheckOutcome =
  | { kind: 'available'; version: string }
  | { kind: 'not-available'; version: string }
  | { kind: 'error'; message: string };
let lastCheckOutcome: LastCheckOutcome | null = null;

// NETOPT-E P2-4: electron-updater 的 checkForUpdates 返回 Promise<UpdateCheckResult | null>，
// 状态机只认 Promise<void>——包一层丢弃返回值（检查周期语义只关心完成/失败）。
const runCheckState = createRunCheck(() => {
  lastCheckOutcome = null;
  return autoUpdater.checkForUpdates().then(() => undefined);
});
let downloading = false;
/**
 * A-1：本轮进程内 update-downloaded 已到达的版本号；null = 没有可安装的更新。
 * 这是 quitAndInstall 的**唯一**判据（见 canInstall 头注）——不能拿
 * autoUpdater.isUpdaterActive() 顶替：electron-updater 6 的该函数只判
 * app.isPackaged（node_modules/electron-updater/out/AppUpdater.js:277-283），
 * AppImage 形态下恒为 true，闸门形同不存在。
 */
let downloadedUpdateVersion: string | null = null;
/**
 * A-2 / 第 6 轮审计 P2：install 请求的**归因窗口**与发起时刻。
 *
 * 为什么需要这个标志：quitAndInstall 的失败是**异步** error 事件（安装器起
 * 不来 / 安装包被占用 / 目标目录不可写），此时 downloading 早在
 * update-downloaded 就复位成 false；不记这个标志，install 失败会被当成后台
 * 噪音静默丢弃——用户视角就是「点了『重启并安装』什么都没发生」。
 *
 * 为什么必须带**窗口**而不是一个常驻 boolean：旧实现只有 error 处理器会复位
 * 它。安装器**一个事件都不发**（挂了 / 弹窗等人点 / 被安全软件吞了）时，
 * 标志就永久 true——此后每 6h 后台检查的离线/私服 404 噪音都会被当成
 * 「安装失败」弹给用户，而真正的诊断信息（那句 warn 日志）早已被淹没。
 * 现在归因有三条闭合路径，缺一条都不会粘住：
 *   ① error 事件消费（无论窗口内外都复位，见 consumeInstallAttribution）；
 *   ② 新操作作废（新一轮下载 / 下一次 install 请求覆盖旧时刻）；
 *   ③ 窗口过期（安装器沉默超过 INSTALL_ATTRIBUTION_WINDOW_MS 后，任何 error
 *      都不再被归因为安装失败）。
 * 安装成功时进程直接退出，不需要复位。
 */
export const INSTALL_ATTRIBUTION_WINDOW_MS = 5 * 60 * 1000;

/**
 * 「这次 error 还算不算 install 请求的失败」——纯函数，selftest 直接钉窗口边界。
 * `requestedAt` 为 null（没有在飞的安装请求）或时钟回拨（now < requestedAt）
 * 一律 false：宁可少归因一次，也不能把无关噪音说成安装失败。
 */
export function isInstallAttributionOpen(
  requestedAt: number | null,
  now: number,
  windowMs: number = INSTALL_ATTRIBUTION_WINDOW_MS,
): boolean {
  return (
    typeof requestedAt === 'number' &&
    Number.isFinite(requestedAt) &&
    Number.isFinite(now) &&
    now >= requestedAt &&
    now - requestedAt <= windowMs
  );
}

/** 本次安装请求的发起时刻；null = 当前没有在飞（可归因）的安装请求。 */
let installRequestedAt: number | null = null;

/** 置位：每次 quitAndInstall 发出前调用（新一轮覆盖旧一轮，绝不叠成常驻 true）。 */
function requestInstallAttribution(now: number = Date.now()): void {
  installRequestedAt = now;
}

/** 作废：安装请求已被取代/已在别处终结（新下载开始、同步抛出、error 已消费）。 */
function clearInstallAttribution(): void {
  installRequestedAt = null;
}

/**
 * 消费一次 error 的 install 归因：**任何** error 都是这条请求的终点——
 * 窗口内返回 true（= 安装失败，需要让用户知道）并复位；窗口外/已复位返回
 * false。复位是无条件的：失败只报一次，后续 error 绝不再借这次 install 归因。
 */
function consumeInstallAttribution(now: number = Date.now()): boolean {
  const open = isInstallAttributionOpen(installRequestedAt, now);
  installRequestedAt = null;
  return open;
}

// V4 审计 P2：update-available 的系统通知出口。broadcast 只覆盖**已打开**的
// 窗口——托盘应用常态是状态窗关着，用户永远看不到「有新版本」。回调由
// index.ts 注入 notifier.notifyUpdate（与 tray.ts 的回调注入同形态，避免
// updater → notifier 的模块依赖；未注入时行为与旧版逐字节一致，只广播）。
let updateAvailableNotifier: ((version: string, previouslyDownloaded: boolean) => void) | null = null;
/** 同版本去重：6h 周期检查会对同一远端版本反复触发 update-available，
 *  系统通知不该每 6h 重复轰炸（渲染层横幅仍每次广播、状态自恢复）。 */
let lastNotifiedUpdateVersion: string | null = null;
// F-37：最近一次 update-available 的完整广播载荷。取消下载后重发它，让
// 渲染层横幅从 downloading 原路回到 available（版本号/releaseNotes 不丢），
// 不必新增事件通道（e2e 的 preload 通道白名单钉子也不动）。
let lastAvailableBroadcast: Record<string, unknown> | null = null;
// F-37：在途下载的取消令牌与「用户已请求取消」标志。标志只用于**日志归因**
// （区分 IPC cancelDownload 与其它取消源），绝不参与任何「吞错」决策。
//
// 第 6 轮审计 P2（生命周期收敛）：该标志此前只由 error 事件复位，而
// electron-updater 6.x 在取消时根本不发 error（只发 update-cancelled）——
// 一旦漏事件就常驻 true。D-01 已把消费点挪到 update-cancelled，这里再把
// **起点**也钉住：每次下载开始复位（不继承上一次的取消请求），下载终止的
// finally 再复位一次（成功/失败/取消/异常四条出口全覆盖）。
let downloadToken: CancellationToken | null = null;
let cancelRequested = false;

/** index.ts 接线：注入「更新可用 → 系统通知」回调（notifier.notifyUpdate）。 */
export function setUpdateAvailableNotifier(
  cb: ((version: string, previouslyDownloaded: boolean) => void) | null,
): void {
  updateAvailableNotifier = cb;
}

// 审计二轮 B-7①：周期调度器——首轮延迟 UPDATE_CHECK_DELAY_MS，之后每轮检查
// 完成后重挂 UPDATE_CHECK_INTERVAL_MS（调度状态机见 updater-runcheck.ts）。
// 与手动检查的并发仍由 runCheckState 串行化：用户检查在飞时，周期 tick 复用
// 其 in-flight promise，不叠加新 timer、不覆盖 error 归因。
// unref：定时器不阻止进程退出（保持旧 checkTimer.unref() 的语义）。
const periodicCheck = createPeriodicCheck({
  run: () => runCheck(false),
  schedule: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  cancel: (h) => clearTimeout(h as NodeJS.Timeout),
});

/** 周期调度已启动标志（initUpdater 幂等句柄）。 */
let periodicStarted = false;

/**
 * 初始化并启动延迟检查。仅生产环境调用（index.ts 里 app.isPackaged 守卫）。
 * 幂等：重复调用只启动一次周期调度。
 */
export function initUpdater(): void {
  if (periodicStarted) return;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  // electron-updater 的 logger 接口与 electron-log 方法名兼容（info/warn/error…）
  autoUpdater.logger = log;

  const genericUrl = resolveGenericFeedUrl();
  if (genericUrl) {
    // 双源之 B：通用 HTTP 源（env 覆盖），供私有化/executor-packages 通道
    autoUpdater.setFeedURL({ provider: 'generic', url: genericUrl });
    log.info(`updater: generic feed ${genericUrl}`);
  }
  // 无 env 时保持打包生成的 app-update.yml（github provider），无需显式 setFeedURL

  autoUpdater.on('update-available', (info) => {
    const remote = String(info.version ?? '');
    const local = app.getVersion();
    // 兜底比较：generic 源的 latest-linux.yml 若被手写错（<= 本地版本），
    // electron-updater 某些 provider 组合不会自行拦截，这里统一再挡一道。
    if (!isNewerVersion(remote, local)) {
      // D-04：区分「远端确实不新」与「版本号根本解析不了」。旧实现两种情形
      // 都只落一条 info，解析失败（如带非 semver 后缀）等于更新被静默丢弃，
      // 日志里也看不出是"回退保护"还是"版本号格式炸了"。解析失败升为 warn
      // 并带上原始字符串（两个方向都带，便于定位是源端还是本地版本异常）。
      if (parseVersion(remote) === null || parseVersion(local) === null) {
        log.warn(
          `updater: unparsable version, update ignored — remote=${JSON.stringify(remote)} ` +
            `local=${JSON.stringify(local)}`,
        );
      } else {
        log.info(`updater: remote ${remote} not newer than local ${local}, ignored`);
      }
      // NETOPT-D P3-3: 检查周期结束（无论结果）复位 surface 标志——
      // 防残留：用户主动检查成功后，后续任意 error（如下载阶段的意外事件）
      // 仍被按用户检查归因而广播。
      // TR-05：远端不新同样属于「无更新终态」，用户检查据此显示「已是最新」。
      lastCheckOutcome = { kind: 'not-available', version: local };
      runCheckState.resetSurface();
      return;
    }
    // B-3②：与持久化的「已下载」标记比对——同一版本此前下载过（用户上次
    // 下载后直接关窗未装），告诉渲染层走"复用缓存"的展示形态。真正的缓存
    // 复用与 sha512 校验由 electron-updater 的 DownloadedUpdateHelper 完成：
    // 用户点下载时若缓存有效则**不会**重新下载（秒级哈希校验后直接进入
    // update-downloaded），缓存失效时自动回落正常下载。
    const previouslyDownloaded = isSameDownloadedVersion(
      readDownloadedUpdateMarker(updateMarkerDir()),
      remote,
    );
    log.info(
      `updater: update available ${local} -> ${remote}` +
        (previouslyDownloaded ? ' (previously downloaded, pending cache should be reused)' : ''),
    );
    lastCheckOutcome = { kind: 'available', version: remote };
    runCheckState.resetSurface();
    // PLAN-EXECUTOR-DESKTOP-UX 4.2：把 releaseNotes 一并带出去（归一化 +
    // 封顶见 normalizeReleaseNotes 头注）。**已经过文本规整的纯字符串**——
    // 渲染层只做 {text} 渲染，绝不 dangerouslySetInnerHTML（release notes 来自
    // GitHub Releases，是外部不可信内容，注入 HTML 就是 XSS 面）。
    // 空串（无日志/全被过滤）照常带上：字段恒存在让渲染层不必猜"是没日志还是
    // 旧版主进程"，展示侧按空串隐藏即可。
    const releaseNotes = normalizeReleaseNotes((info as { releaseNotes?: unknown }).releaseNotes);
    lastAvailableBroadcast = {
      version: remote,
      current: local,
      previouslyDownloaded,
      releaseNotes,
    };
    broadcast(UPDATE_EVENTS.available, lastAvailableBroadcast);
    // V4 审计 P2：广播之外补一条系统通知（状态窗关闭时横幅无人看见）。
    // 同版本只通知一次（6h 周期检查会重复触发 update-available）；新版本号
    // 到达即再通知。remote 已过 isNewerVersion（semver 字符集），进通知安全。
    if (updateAvailableNotifier && remote !== lastNotifiedUpdateVersion) {
      lastNotifiedUpdateVersion = remote;
      updateAvailableNotifier(remote, previouslyDownloaded);
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    // TR-05：无更新终态必须可见——旧实现只落一条 info，设置页永远停在
    // 「已发起检查」、托盘检查完全无反馈。广播当前 app 版本（不是 info.version：
    // 事件字段来自远端 manifest，可能是脏值；用户看到的必须是本机版本）。
    const version = app.getVersion();
    log.info(`updater: up to date (${version}, remote=${String(info.version ?? 'unknown')})`);
    lastCheckOutcome = { kind: 'not-available', version };
    runCheckState.resetSurface();
    broadcast(UPDATE_EVENTS.notAvailable, { version });
  });

  autoUpdater.on('download-progress', (p) => {
    // DSK-05：进度走独立通道。旧形态复用 available 通道并传 version:''，
    // 会把渲染层已记下的「待升级版本号」覆盖成空字符串，提示文案随即丢版本号。
    broadcast(UPDATE_EVENTS.progress, {
      percent: Math.round(p.percent),
      transferred: p.transferred,
      total: p.total,
      bytesPerSecond: p.bytesPerSecond,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    const version = String(info.version ?? '');
    log.info(`updater: update downloaded (${version})`);
    // A-1：记下「真的下载完成」的版本——install 判据的唯一来源（canInstall）。
    // 只有事件到达才置位：重启后持久化标记（B-3② 的 marker）只表示"上次下载
    // 过、缓存可复用"，本进程并未持有 downloadedUpdateHelper 的安装包，
    // 拿它当可安装判据会退回"点了没反应"的老毛病。
    downloadedUpdateVersion = version;
    // B-3②：持久化「已下载」标记（版本号 + 时刻）。下次启动若同一版本仍在
    // 待装，update-available 会带上 previouslyDownloaded 旗标，渲染层据此
    // 告知用户"复用本地缓存，不再重复下载百 MB 安装包"。写失败只落日志，
    // 绝不影响更新主链。
    if (!writeDownloadedUpdateMarker(updateMarkerDir(), version, Date.now())) {
      log.warn('updater: failed to persist the downloaded-update marker (non-fatal)');
    }
    broadcast(UPDATE_EVENTS.downloaded, { version });
  });

  // D-01：用户取消下载的**唯一**消费点。
  //
  // F-37 的旧实现把「用户取消」挂在 error 事件上，靠 cancelRequested 标志把
  // CancellationError 吞掉。但 electron-updater 6.x 的 AppUpdater.js:634-636
  // 在 CancellationError 时 emit 的是 `update-cancelled`，且下载路径的
  // dispatchError 显式跳过 CancellationError（:451）——error 根本不会因取消
  // 到达。于是标志永不复位：下一次**真实**失败（404/磁盘满/网络断）被当成
  // 「用户取消」静默吞掉，用户看不到任何失败提示，日志还错怪用户。
  // 现在：取消在本事件里闭合（复位标志 + 横幅回 available 态 + 复位 surface），
  // error 处理器只走纯错误路径，绝不因历史取消吞错。
  autoUpdater.on('update-cancelled', () => {
    // wasUserRequested 只用于日志归因（区分 IPC cancelDownload 与其它取消源），
    // 不参与任何"吞错"决策。
    const wasUserRequested = cancelRequested;
    cancelRequested = false;
    // 检查周期 surface 标志必须一并复位：取消终结了这次显性下载流程，
    // 残留 true 会让下一次后台检查的离线/404 噪音被弹给用户。
    runCheckState.resetSurface();
    log.info(
      `updater: download cancelled (${wasUserRequested ? 'user requested' : 'no local cancel request'})`,
    );
    // 横幅回到 available 态：重发最近一次 update-available 载荷（渲染层据此
    // 退出"下载中"形态、恢复"下载"按钮）。
    if (lastAvailableBroadcast) {
      broadcast(UPDATE_EVENTS.available, lastAvailableBroadcast);
    }
  });

  autoUpdater.on('error', (err) => {
    // D-01：本处理器是**纯错误路径**——绝不读取 cancelRequested。
    // 取消走 update-cancelled（见上），error 只可能代表真实失败；任何"历史
    // 取消"都不构成吞掉本次失败的理由。
    // NETOPT-C P3: 后台定时检查（启动 30s）离线/私服 404 是常态噪音，只落
    // 日志不打扰用户；仅用户主动检查（updater:check）或正在下载（DSK-03
    // 用户确认后的显性流程）时才广播 error 让渲染层显性化。
    // NETOPT-D P3-1: 标志在 runCheck 发起时覆盖（latest 语义），error 事件与
    // 检查调用异步到达，按"最近一次发起"归因。
    // NETOPT-D P3-3: 归因完成后立即复位——error 是检查周期的终结事件之一，
    // 复位不会吞掉本次 surface 判断（surface 已取局部值），只防残留污染
    // 后续后台检查的错误归类。
    const message = err instanceof Error ? err.message : String(err);
    log.warn(`updater: check/download error: ${message}`);
    // TR-05：用户检查的失败终态也要能通过 updater:check 的返回值呈现（状态窗
    // 关闭时只有广播，设置页的按钮调用点拿不到 updater:error）。
    lastCheckOutcome = { kind: 'error', message };
    // A-2：install 期的 error 也要能 surface。旧判据只看
    // surfaceError || downloading，而 install 发生在 update-downloaded 之后
    // （downloading 已复位为 false），安装器失败因此被归成后台噪音直接丢弃。
    // 第 6 轮审计 P2：install 归因走**一次性消费 + 时间窗**（见
    // consumeInstallAttribution）。旧写法读一个常驻 boolean 再手动复位，
    // 「安装器一个事件都不发」时该 boolean 永久 true ⇒ 之后所有后台噪音
    // 都被当成安装失败；现在窗口外的 error 一律不归因。
    const installFailed = consumeInstallAttribution();
    const surface = surfaceUpdaterError(runCheckState.surfaceError, downloading, installFailed);
    runCheckState.resetSurface();
    if (surface) {
      broadcast(UPDATE_EVENTS.error, { message: err.message });
    }
  });

  // 首轮：启动 30s 后；之后每轮检查完成再重挂 6h 周期（createPeriodicCheck）。
  periodicStarted = true;
  periodicCheck.start(UPDATE_CHECK_DELAY_MS, UPDATE_CHECK_INTERVAL_MS);
}

/** 后台/静默检查：错误只落日志（NETOPT-C P3）。 */
export async function checkForUpdates(): Promise<void> {
  await runCheck(false);
}

/**
 * 用户主动检查（ipc updater:check）：返回结构化终态，错误同时经 updater:error
 * 广播给已打开的窗口。TR-05：ipc 调用点靠返回值就能把「已发起检查」升级为
 * 「已是最新版本 vX / 发现新版本 / 检查失败」——状态窗未打开时也有可见反馈。
 */
export async function checkForUpdatesUserInitiated(): Promise<UpdaterCheckResult> {
  // 托盘入口不经过 ipc-handlers 的安装形态闸门，这里再判一次：dev / deb/rpm
  // / 未签名 mac 包直接返回稳定哨兵（不再假装检查过）。
  const signature = readDarwinSignature();
  const support = resolveUpdaterCheckSupport(
    app.isPackaged,
    process.platform,
    process.env.APPIMAGE,
    signature,
  );
  if (!support.ok) return support;
  await runCheck(true);
  const outcome = lastCheckOutcome;
  if (outcome?.kind === 'not-available') {
    return { ok: true, upToDate: true, version: outcome.version };
  }
  if (outcome?.kind === 'available') {
    return { ok: true, upToDate: false, version: outcome.version };
  }
  if (outcome?.kind === 'error') {
    return { ok: false, error: outcome.message };
  }
  // 事件序列没有给出终态（理论上仅旧 provider/异常路径）——保持旧语义。
  return { ok: true };
}

/** 托盘检查进行中标志（对话框反馈只保留一轮）。 */
let trayCheckInFlight = false;

/**
 * TR-05：托盘「检查更新」入口——托盘菜单没有可承载文案的界面，检查结果必须
 * 走原生对话框（选择：dialog；理由：不依赖系统通知可用性，TR-08 的降级场景
 * 下仍能给出反馈）。四态都有可见反馈：无更新 / 有新版本 / dev·安装形态不支持 /
 * 检查失败。
 */
export async function checkForUpdatesFromTray(): Promise<void> {
  // 菜单项可连点：同一次托盘检查未结束时忽略后续点击，避免对话框叠加。
  if (trayCheckInFlight) return;
  trayCheckInFlight = true;
  try {
    await showTrayCheckResult(await checkForUpdatesUserInitiated());
  } catch (err) {
    // 托盘点击不能把任何异常漏给全局 unhandledRejection（crash-guard 会弹崩溃框）。
    log.warn(`tray update check failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    trayCheckInFlight = false;
  }
}

/** 把结构化检查结果映射为托盘原生对话框并展示。 */
async function showTrayCheckResult(result: UpdaterCheckResult): Promise<void> {
  const locale = resolveUiLanguage(() => app.getLocale());
  let message: string;
  let type: 'info' | 'warning' = 'info';
  if (result.ok && result.upToDate === true) {
    message = uiText(locale, 'dialog.update.upToDate', { version: result.version ?? app.getVersion() });
  } else if (result.ok) {
    message = result.version
      ? uiText(locale, 'dialog.update.available', { version: result.version })
      : uiText(locale, 'dialog.update.checkDone');
  } else if (result.development === true) {
    message = uiText(locale, 'dialog.update.devUnsupported');
  } else if (result.error === UPDATER_UNSIGNED_DARWIN) {
    message = uiText(locale, 'dialog.update.unsignedDarwin');
  } else if (result.error === UPDATER_UNSUPPORTED_INSTALL) {
    message = uiText(locale, 'dialog.update.unsupportedInstall');
  } else {
    type = 'warning';
    message = uiText(locale, 'dialog.update.failed', { error: result.error });
  }
  try {
    await dialog.showMessageBox({
      type,
      title: uiText(locale, 'dialog.update.title'),
      message,
      buttons: [uiText(locale, 'dialog.update.ok')],
      noLink: true,
    });
  } catch (err) {
    // 对话框本身失败（无 GUI 会话等）只落日志：托盘路径不能把异常漏给全局兜底。
    log.warn(`tray update check dialog failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 检查入口（互斥 + 归因局部化，NETOPT-E P3-1 / P2-4）。
 * 状态机本体在 updater-runcheck.ts（createRunCheck），此处只委托：
 *  - 后台发起（initUpdater 定时 tick / 静默入口）：in-flight 已有检查（无论
 *    谁发起）→ 复用同一 promise（跳过），不排队、不覆盖归因——后台检查是
 *    软性的，用户检查进行中不必再排一队，且避免 latest 覆盖把后台噪音 error
 *    张冠李戴给用户。注意：并发调用**复用 in-flight promise**，并非 reject
 *    （electron-updater 只拒绝并发 checkForUpdates 本身）。
 *  - 用户发起（ipc updater:check）：若后台检查在飞，先等它结束（失败不阻
 *    断）再**串行发起自己的检查**；surfaceError 只在本次检查周期内置位、
 *    结束即复位——error 事件只认真正在跑的这次检查的发起方。
 * 这取代了 NETOPT-D P3-1 的"latest 语义"：那版并发时后台先起、用户后点，
 * 用户复用后台 in-flight 检查并把 latest 覆盖为 true，后台噪音 error 被
 * 广播给用户、而用户自己的错误（若有）被静默。
 */
function runCheck(userInitiated: boolean): Promise<void> {
  return userInitiated ? runCheckState.user() : runCheckState.background();
}

/** 用户确认后执行：下载新版本（autoDownload=false 时的显式下载入口）。
 *  F-37：下载挂 CancellationToken——cancelDownload() 可中断在途下载。 */
export async function downloadUpdate(): Promise<void> {
  downloading = true;
  // 第 6 轮审计 P2：新一次下载不继承上一次的取消请求，也不继承上一次的
  // install 归因窗口（新下载意味着上一轮 install 请求已被取代）。
  cancelRequested = false;
  clearInstallAttribution();
  // A-1：新一轮下载开始即作废"已下载版本"。electron-updater 在下载失败/取消时
  // 会 clear() 掉 downloadedUpdateHelper 并删掉临时包（out/AppUpdater.js:610
  // removeFileIfAny），旧的"已下载"事实随之失效；不清掉的话 canInstall 会放行
  // 一次注定 no-op 的 quitAndInstall——又回到"点『重启并安装』没反应"。
  downloadedUpdateVersion = null;
  downloadToken = new CancellationToken();
  try {
    await autoUpdater.downloadUpdate(downloadToken);
  } catch (err: unknown) {
    // 下载失败经 autoUpdater 'error' 事件广播（downloading 标记在位）；
    // 用户取消走 'update-cancelled'（不经过 error，见该处理器），这里只落日志兜底。
    log.warn(`updater: downloadUpdate failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
  } finally {
    downloading = false;
    downloadToken = null;
    // D-01：一次下载尝试结束即作废「取消请求」标志。取消事件的消费点只有
    // update-cancelled（同步到达，早于本 finally），所以这里复位不会吞掉它；
    // 反而保证「取消请求后下载照常完成」这类竞态不会留下一个永久陈旧的 true。
    cancelRequested = false;
  }
}

/**
 * F-37：取消在途下载（ipc updater:cancel-download）。electron-updater 6.x 原生
 * 支持：`downloadUpdate(cancellationToken)` 的令牌 `cancel()` 后安装包下载被
 * abort、downloadUpdate 以取消错误 reject。
 *
 * D-01：取消的归因**不在** error 事件上——electron-updater 在 CancellationError
 * 时 emit 的是 `update-cancelled`（AppUpdater.js:634-636），下载路径的
 * dispatchError 还显式跳过 CancellationError。标志置位后由 update-cancelled
 * 处理器复位并重发 available 载荷（横幅回到 available 态）；error 处理器
 * 不再感知取消，任何真实失败都照常归因/广播。
 *
 * 返回 canceled:false 表示当前没有可取消的在途下载（竞态：下载刚完成/已结束
 * ——此时 'update-downloaded' 事件已在路上，渲染层无需任何处理）。
 */
export function cancelDownload(): { ok: boolean; canceled: boolean } {
  if (!downloading || downloadToken === null || downloadToken.cancelled) {
    return { ok: true, canceled: false };
  }
  cancelRequested = true;
  downloadToken.cancel();
  return { ok: true, canceled: true };
}

/**
 * 用户确认后执行：下载完成的前提下退出并安装。
 * F-37（UIUX 审计）：无可安装更新时 electron-updater 的 quitAndInstall 是
 * no-op，旧实现却让 IPC 仍返回 ok:true——语义不实且渲染层无感。改为把
 * 「没有已下载更新」如实回传（error 为稳定哨兵字符串，渲染层映射双语提示；
 * 未识别的 error 原样展示）。
 */
export function quitAndInstall(): { ok: boolean; error?: string } {
  // A-1：判据换成「本进程下载完成了哪个版本」（canInstall）。旧实现在这里问
  // autoUpdater.isUpdaterActive()，而该函数只判 app.isPackaged——AppImage 形态
  // 恒 true，于是无更新时闸门不生效：quitAndInstall 是 no-op，IPC 却回 ok:true，
  // 渲染层把按钮切到「安装中…」后永远等不到重启。
  if (!canInstall(downloadedUpdateVersion)) {
    log.warn(
      `updater: quitAndInstall refused — no downloaded update (downloaded=${downloadedUpdateVersion ?? 'none'})`,
    );
    return { ok: false, error: 'UPDATER_NO_DOWNLOADED_UPDATE' };
  }
  // A-2：安装器启动（spawn 安装包 / 退出前清理）可能失败，失败以异步 'error'
  // 事件回来；置位归因窗口后由 error 处理器归因为「用户在等结果」并广播给
  // 渲染层。窗口有限（INSTALL_ATTRIBUTION_WINDOW_MS），安装器彻底沉默时
  // 标志自己过期，不会把后续后台检查的噪音错报成安装失败。
  requestInstallAttribution();
  setImmediate(() => {
    try {
      autoUpdater.quitAndInstall();
    } catch (err) {
      // 同步抛出（AppImage 路径不可写、安装包被删等）若不接住，会在 setImmediate
      // 里变成 uncaughtException → crash-guard 直接退出整个桌面端；用户只看到
      // "应用自己关了"而不知道升级失败。这里按 install 失败如实广播。
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`updater: quitAndInstall threw: ${message}`);
      clearInstallAttribution();
      broadcast(UPDATE_EVENTS.error, { message });
    }
  });
  return { ok: true };
}

/**
 * A-1：是否真的存在「已下载完成的更新」。
 *
 * 唯一判据是版本号非空字符串——它只在 update-downloaded 事件里被赋值，
 * 代表 electron-updater 的 downloadedUpdateHelper 已持有可安装的安装包。
 * 空串/null/纯空白都算"没有"（恶意或畸形事件送 '' 时不能放行）。
 * 逐条断言见 dist-selftest/updater.selftest.js。
 */
export function canInstall(downloadedVersion: string | null): boolean {
  return typeof downloadedVersion === 'string' && downloadedVersion.trim() !== '';
}

/**
 * macOS 安装包签名判定输入（运行时探测结果 + 构建期标记）。
 *
 * 三个通道任一为真即视为「已签名」；任一通道缺失（unknown / 未探测）**不判真**——
 * 未探测到签名就按未签名保守降级，避免把未签名包带进会静默失败的 Squirrel.Mac 链：
 *  - `mas`：App Store 构建（`process.mas === true`，由 Apple 签名）；
 *  - `codesign`：本机 `codesign` 校验结果：`signed` / `unsigned` / `unknown`。
 *    **预留通道**：本轮未接线（真机复核前提见 S4-2 报告未达成项），保持 unknown；
 *  - `signedBuildFlag`：打包期注入的签名标记（env `ACF_APP_SIGNED=signed`，
 *    CI 配置 Developer ID 签名时由构建流程写入）。
 */
export interface DarwinSignatureInfo {
  mas?: boolean;
  codesign?: 'signed' | 'unsigned' | 'unknown';
  signedBuildFlag?: string;
}

/**
 * 纯函数：darwin 安装包是否已签名。三个签名通道任一命中即真；
 * 全部缺失 / unknown 时返回 false（保守降级，不放行未签名包）。
 */
export function isDarwinAppSigned(sig: DarwinSignatureInfo | undefined): boolean {
  if (sig?.mas === true) return true;
  if (sig?.codesign === 'signed') return true;
  if (sig?.signedBuildFlag === 'signed') return true;
  return false;
}

/**
 * A-3：当前安装形态是否支持**应用内**自更新。
 *
 * 判据刻意与 electron-updater 自己的分派同源，不另立一套：
 *  - Windows（NSIS）：恒支持（AppUpdater.isUpdaterActive 只判 isPackaged）；
 *  - macOS：**仅当安装包已签名**才支持。未签名（无 Developer ID / 未公证）包上
 *    Squirrel.Mac 更新链不可靠（更新失败 / 被 Gatekeeper 拦），降级为手动下载；
 *  - Linux：只有 AppImage 支持——AppImageUpdater.isUpdaterActive 仅看
 *    process.env.APPIMAGE，缺失（deb/rpm/pacman/tar 安装）时直接
 *    `Promise.resolve(null)`，一个事件都不发。这时对用户谎称"已发起检查"
 *    等于永久静默：渲染层等不到 available/error，界面永远停在上一个状态。
 */
export function isSelfUpdateSupported(
  platform: string,
  appImageEnv: string | undefined,
  signature?: DarwinSignatureInfo,
): boolean {
  if (platform === 'win32') return true;
  if (platform === 'darwin') return isDarwinAppSigned(signature);
  return typeof appImageEnv === 'string' && appImageEnv !== '';
}

/**
 * A-2：'error' 事件是否该显性化给用户（归因判定，纯函数）。
 *
 * 三种「用户在等结果」的场景：
 *  - userCheck：用户主动点「检查更新」，失败必须有回音；
 *  - downloading：用户确认过的下载流程（DSK-03 的显性面）；
 *  - installRequested：install 已经发出——安装器失败必须让用户知道，
 *    而不是把界面留在「安装中…」。
 * 其余（后台定时检查的离线/私服 404）落日志即可，不打扰用户。
 */
export function surfaceUpdaterError(
  userCheck: boolean,
  downloading: boolean,
  installRequested: boolean,
): boolean {
  return userCheck || downloading || installRequested;
}

/** 给所有存活窗口广播事件（无边框窗口可能一个都没开）。 */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

/** B-3②：已下载标记的落盘目录（userData 根，与 config.json 同级）。 */
function updateMarkerDir(): string {
  return app.getPath('userData');
}

/**
 * 读取当前 darwin 签名信息（纯读、无异步副作用）。
 *
 * 已接入两个可静态判定的通道：
 *  - `mas`：`process.mas === true`（App Store 构建，Apple 签名）；
 *  - `signedBuildFlag`：构建期注入标记 env `ACF_APP_SIGNED=signed`（CI 配置
 *    Developer ID 签名时由构建流程写入；未签名产物不写）。
 *
 * `codesign` 通道（运行时 `codesign --verify` 探测）在接口里预留，但本轮未接线：
 * 其 ground truth 必须在已签名包 + 真机上复核，本切片无法达成（见 S4-2 报告
 * 「未达成项」）；未接入前该通道保持 `unknown`，不参与判真。
 */
export function readDarwinSignature(): DarwinSignatureInfo {
  const info: DarwinSignatureInfo = {};
  const proc = process as unknown as { mas?: boolean; env: Record<string, string | undefined> };
  if (proc.mas === true) info.mas = true;
  const flag = proc.env?.ACF_APP_SIGNED;
  if (typeof flag === 'string' && flag !== '') info.signedBuildFlag = flag;
  return info;
}
