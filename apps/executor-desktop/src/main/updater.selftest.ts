/**
 * DSK-03 self-check for updater.ts 的纯函数面（node:assert，无测试框架）。
 * updater.ts 顶部 import electron/electron-updater——selftest 只拷贝/独立验证
 * 纯函数逻辑不可行（模块加载即拉 electron），因此这里以内联副本 + 「与源文件
 * 逐字节一致」双闸守卫：源码漂移时本测试红，提醒同步副本（对齐既有
 * path-domain/token-crypto selftest 形态，见下方 SYNC 注记）。
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ── SYNC 注记：与 src/main/updater.ts 保持一致的实现副本 ──────────────
// 提取规则：源文件中从「/** 预发布标识排序权重」到「resolveGenericFeedUrl
// 之前的 parseVersion 结束大括号」区间，是纯函数段（无 electron 依赖）。
// 本副本与其不一致时，下方 SYNC_GUARD 断言立即红。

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

export function isNewerVersion(a: string, b: string): boolean {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  if (pa.cmp(pb) !== 0) return pa.cmp(pb) > 0;
  return false;
}

// ── SYNC_GUARD：副本纯函数段必须与 src/main/updater.ts 一致 ───────────
// 从 src/main/updater.ts 提取纯函数段（预发布比较 + parseVersion + isNewerVersion）
// 与上方副本比对，防止两处实现漂移后 selftest 静默失真。
function extractPureSegment(source: string): string {
  const startMarker = '/** 预发布标识排序权重';
  const endMarker = '/** 解析 AUTOUPDATE_URL';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.ok(start >= 0, 'updater.ts: pure segment start marker not found');
  assert.ok(end > start, 'updater.ts: pure segment end marker not found');
  return source.slice(start, end);
}

// 副本中的可执行段：从 comparePrerelease 定义到 SYNC_GUARD 注释前的全部
// （与源文件提取段同构：comparePrerelease + parseVersion + isNewerVersion）
function extractCopySegment(source: string): string {
  const start = source.indexOf('function comparePrerelease');
  const end = source.indexOf('// ── SYNC_GUARD');
  assert.ok(start >= 0, 'selftest: copy segment start marker not found');
  assert.ok(end > start, 'selftest: copy segment end marker not found');
  return source.slice(start, end);
}

// ── 4.2 副本：releaseNotes 归一化 + 封顶 ──────────────────────────────
// 与 src/main/updater.ts 的 normalizeReleaseNotes / sanitizeReleaseNoteText
// 逐字同构。**刻意放在 SYNC_GUARD 的提取区间之外**（源文件的提取段是
// 「预发布标识排序权重 → 解析 AUTOUPDATE_URL」，releaseNotes 段在其后），
// 否则 comparePrerelease 段的逐字符比对会因为多出这一整块而红。
// 两块实现的一致性由下方 RELEASE_NOTES SYNC 守卫单独钉住。
export const RELEASE_NOTES_MAX_CHARS = 4_000;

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
    return `${joined.slice(0, RELEASE_NOTES_MAX_CHARS - 1)}…`;
  } catch {
    return '';
  }
}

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

// 副本 releaseNotes 段（供 RELEASE_NOTES SYNC 守卫与源文件同构比对）。
function extractCopyNotesSegment(source: string): string {
  const start = source.indexOf('export function normalizeReleaseNotes');
  const end = source.indexOf('// 副本 releaseNotes 段');
  assert.ok(start >= 0, 'selftest: notes copy start marker not found');
  assert.ok(end > start, 'selftest: notes copy end marker not found');
  return source.slice(start, end);
}

// 源文件 releaseNotes 段（同一对函数，位于 resolveGenericFeedUrl 之后）。
function extractSourceNotesSegment(source: string): string {
  const start = source.indexOf('export function normalizeReleaseNotes');
  const end = source.indexOf('// NETOPT-C P3: updater:error');
  assert.ok(start >= 0, 'updater.ts: notes segment start marker not found');
  assert.ok(end > start, 'updater.ts: notes segment end marker not found');
  return source.slice(start, end);
}

// ── A 副本：安装判据 + 安装期 error 归因（与 src/main/updater.ts 逐字同构）──
// 同 releaseNotes 段的处境：updater.ts 顶层 import electron，裸 node 加载即崩，
// 行为只能靠副本验证，再用「源文件必须包含同一段实现」做 SYNC 守卫。
// 区段标记：起 = 本行下方的 canInstall 定义，止 = "A 副本结束" 注释。
export function canInstall(downloadedVersion: string | null): boolean {
  return typeof downloadedVersion === 'string' && downloadedVersion.trim() !== '';
}

export interface DarwinSignatureInfo {
  mas?: boolean;
  codesign?: 'signed' | 'unsigned' | 'unknown';
  signedBuildFlag?: string;
}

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
// ── A 副本结束 ──────────────────────────────────────────────────────

/** 副本 A 段（canInstall → 「A 副本结束」之间的三个纯函数）。 */
function extractCopyInstallSegment(source: string): string {
  const start = source.indexOf('export function canInstall');
  const end = source.indexOf('// ── A 副本结束');
  assert.ok(start >= 0, 'selftest: install copy start marker not found');
  assert.ok(end > start, 'selftest: install copy end marker not found');
  return source.slice(start, end);
}

/** 源文件 A 段（canInstall → broadcast 定义之前）。 */
function extractSourceInstallSegment(source: string): string {
  const start = source.indexOf('export function canInstall');
  const end = source.indexOf('/** 给所有存活窗口广播事件');
  assert.ok(start >= 0, 'updater.ts: install segment start marker not found');
  assert.ok(end > start, 'updater.ts: install segment end marker not found');
  return source.slice(start, end);
}

// ── D-01 注入面：用 Module._load 替换 updater.ts 的三个 Electron 运行时依赖，
// 从而**直接驱动真实实现**（而不是写一份处理器副本再比对）。
// 为什么必须如此：D-01 的缺陷形态是"标志永不复位"，只有让真实的
// cancelDownload()/initUpdater()/downloadUpdate() 跑一遍、再往同一条事件总线
// 上按 electron-updater 的真实顺序发事件，才能证明"取消之后的一次真实失败
// 仍会被广播"。副本只能证明副本自己。
interface FakeUpdaterHarness {
  updater: typeof import('./updater');
  sent: Array<{ channel: string; payload: any }>;
  registered: () => string[];
  emit: (event: string, ...args: any[]) => void;
  /** 让在途 fake 下载以非取消错误失败（模拟磁盘满/网络断）。 */
  failDownload: (message: string) => void;
}

function loadUpdaterWithFakes(): FakeUpdaterHarness {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ModuleAny = require('node:module') as any;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const os = require('node:os') as typeof import('node:os');
  const sent: Array<{ channel: string; payload: any }> = [];
  const handlers = new Map<string, (...args: any[]) => void>();
  let pendingReject: ((err: Error) => void) | null = null;

  const fakeUpdater: any = {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    logger: null,
    setFeedURL() {
      /* noop */
    },
    on(event: string, cb: (...args: any[]) => void) {
      handlers.set(event, cb);
      return fakeUpdater;
    },
    emit(event: string, ...args: any[]) {
      handlers.get(event)?.(...args);
    },
    async checkForUpdates() {
      return null;
    },
    downloadUpdate(token: any) {
      return new Promise((_resolve, reject) => {
        pendingReject = reject;
        token.onCancel(() => {
          // 与 electron-updater 6.8 的真实顺序一致（AppUpdater.js:634-636）：
          // 取消时**只** emit update-cancelled，不 dispatchError；随后以
          // CancellationError reject downloadUpdate。
          fakeUpdater.emit('update-cancelled', { version: '9.9.9' });
          reject(Object.assign(new Error('cancelled'), { name: 'CancellationError' }));
        });
      });
    },
    quitAndInstall() {
      /* noop */
    },
  };

  class FakeCancellationToken {
    cancelled = false;
    private callbacks: Array<() => void> = [];
    onCancel(cb: () => void): void {
      this.callbacks.push(cb);
    }
    cancel(): void {
      if (this.cancelled) return;
      this.cancelled = true;
      this.callbacks.forEach((cb) => cb());
    }
  }

  const stubs: Record<string, unknown> = {
    electron: {
      app: {
        getVersion: () => '1.9.4',
        getPath: () => os.tmpdir(),
        isPackaged: false,
      },
      BrowserWindow: {
        getAllWindows: () => [
          {
            isDestroyed: () => false,
            webContents: {
              send: (channel: string, payload: any) => sent.push({ channel, payload }),
            },
          },
        ],
      },
    },
    'electron-log': {
      transports: { file: {}, console: {} },
      info() {
        /* noop */
      },
      warn() {
        /* noop */
      },
      error() {
        /* noop */
      },
      debug() {
        /* noop */
      },
      verbose() {
        /* noop */
      },
      silly() {
        /* noop */
      },
    },
    'electron-updater': { autoUpdater: fakeUpdater, CancellationToken: FakeCancellationToken },
  };

  const originalLoad = ModuleAny._load;
  ModuleAny._load = function (request: string, ...rest: any[]) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return originalLoad.call(this, request, ...rest);
  };
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const updater = require('./updater') as typeof import('./updater');
    return {
      updater,
      sent,
      registered: () => Array.from(handlers.keys()),
      emit: (event: string, ...args: any[]) => fakeUpdater.emit(event, ...args),
      failDownload: (message: string) => pendingReject?.(new Error(message)),
    };
  } finally {
    ModuleAny._load = originalLoad;
  }
}

async function main(): Promise<void> {
  // selftest 产物位于 apps/executor-desktop/dist-selftest/，源码在其上级 src/
  const srcPath = path.join(__dirname, '..', 'src', 'main', 'updater.ts');
  const source = fs.readFileSync(srcPath, 'utf-8');
  const pure = extractPureSegment(source);

  // 副本段与源提取段做同构归一化（去空白/去 JSDoc/去 export）后逐字符比对。
  // 副本段多出 isNewerVersion 自身（源提取段以 parseVersion 结束）——归一化时
  // 从副本段裁掉 isNewerVersion 定义（其行为由下方断言直接验证），
  // SYNC_GUARD 只防 comparePrerelease/parseVersion 两处实现漂移。
  const normalize = (s: string): string =>
    s
      .replace(/\/\*\*[\s\S]*?\*\//g, '') // JSDoc
      .replace(/\/\/[^\n]*/g, '') // 行注释
      .replace(/\bexport\s+/g, '')
      .replace(/\s+/g, '');

  let copyPure = normalize(extractCopySegment(main_copySource));
  // 裁掉副本段尾部的 isNewerVersion 定义（源提取段不含它）
  const ivIdx = copyPure.indexOf('functionisNewerVersion');
  if (ivIdx >= 0) copyPure = copyPure.slice(0, ivIdx);
  assert.equal(
    copyPure,
    normalize(pure),
    'updater selftest copy is out of sync with src/main/updater.ts — ' +
      'update the pure-function copy in updater.selftest.ts',
  );

  // ── 严格升级语义 ──────────────────────────────────────────
  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true, 'patch bump');
  assert.equal(isNewerVersion('1.1.0', '1.0.9'), true, 'minor bump');
  assert.equal(isNewerVersion('2.0.0', '1.9.9'), true, 'major bump');
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false, 'equal → false');
  assert.equal(isNewerVersion('1.0.0', '1.0.1'), false, 'downgrade → false');
  assert.equal(isNewerVersion('0.9.9', '1.0.0'), false, 'downgrade major → false');

  // v 前缀容错（GitHub tag 形态）
  assert.equal(isNewerVersion('v1.2.3', '1.2.2'), true, 'v-prefix remote');
  assert.equal(isNewerVersion('1.2.3', 'v1.2.2'), true, 'v-prefix local');

  // 预发布段语义（semver：pre < 正式版；同 pre 通道内比数字/字典序）
  assert.equal(isNewerVersion('1.1.0-alpha.1', '1.1.0-alpha.0'), true, 'pre numeric bump');
  assert.equal(isNewerVersion('1.1.0-alpha.2', '1.1.0-alpha.10'), false, 'pre numeric compare (2 < 10)');
  assert.equal(isNewerVersion('1.1.0', '1.1.0-alpha.1'), true, 'release > prerelease');
  assert.equal(isNewerVersion('1.1.0-alpha.1', '1.1.0'), false, 'prerelease < release');
  assert.equal(isNewerVersion('1.1.0-beta', '1.1.0-alpha'), true, 'pre lexicographic');

  // 非法输入绝不触发升级
  assert.equal(isNewerVersion('', '1.0.0'), false, 'empty remote');
  assert.equal(isNewerVersion('latest', '1.0.0'), false, 'non-semver remote');
  assert.equal(isNewerVersion('1.0', '1.0.0'), false, 'two-segment remote');
  assert.equal(isNewerVersion('1.0.0', ''), false, 'empty local');
  assert.equal(isNewerVersion('abc', 'def'), false, 'both garbage');
  assert.equal(isNewerVersion(undefined as any, '1.0.0'), false, 'undefined remote');
  assert.equal(isNewerVersion(42 as any, '1.0.0'), false, 'number remote');

  // ── D-04：build metadata 必须被剥离，而不是让版本"解析失败"──────────
  // 旧实现在这里返回 false（`+` 不被正则接受 → 解析 null → fail-closed），
  // 带 build 的正式发布因此被静默丢弃。semver §10：build 段不参与比较。
  assert.equal(isNewerVersion('1.10.0+build.7', '1.9.4'), true, 'D-04: build metadata 不阻止升级');
  assert.equal(isNewerVersion('1.9.4+build.9', '1.9.4'), false, 'D-04: 只有 build 差异 ≠ 新版本');
  assert.equal(isNewerVersion('1.9.4', '1.9.4+build.9'), false, 'D-04: 反向同样相等');
  assert.equal(
    isNewerVersion('1.10.0-rc.1+build.7', '1.10.0-rc.0'),
    true,
    'D-04: 预发布段与 build 段可共存',
  );
  // 解析失败的日志必须升为 warn 并带原始字符串（否则只剩一条 info，
  // 分不清"远端确实不新"与"版本号格式炸了"）。
  assert.ok(
    source.includes('updater: unparsable version, update ignored') &&
      source.includes('JSON.stringify(remote)'),
    'D-04: 版本解析失败必须 log.warn 并带原始字符串',
  );

  // ══ D-01：取消归因必须挂在 update-cancelled 上，error 是纯错误路径 ══
  {
    const harness = loadUpdaterWithFakes();
    harness.updater.initUpdater();
    assert.ok(
      harness.registered().includes('update-cancelled'),
      'D-01: initUpdater 必须注册 update-cancelled——electron-updater 6.8 在' +
        'CancellationError 时只发该事件（AppUpdater.js:634-636），error 不会因取消到达',
    );
    assert.ok(
      harness.registered().includes('error'),
      'D-01: error 处理器（真实失败路径）必须保留',
    );
    const errors = () => harness.sent.filter((m) => m.channel === 'updater:error');
    const availables = () => harness.sent.filter((m) => m.channel === 'updater:available');

    // 先制造一次 update-available，让 lastAvailableBroadcast 有值（取消后
    // 重发 available 的载荷来源）。
    harness.emit('update-available', { version: '9.9.9', releaseNotes: '' });
    assert.equal(availables().length, 1, 'D-01 前置: update-available 广播');

    // ① 取消：不广播 error，且横幅回到 available 态。
    const first = harness.updater.downloadUpdate();
    assert.deepStrictEqual(
      harness.updater.cancelDownload(),
      { ok: true, canceled: true },
      'D-01: 在途下载必须可取消',
    );
    await first;
    assert.equal(errors().length, 0, 'D-01: 用户取消不得广播 updater:error（不是失败）');
    assert.equal(
      availables().length,
      2,
      'D-01: 取消必须以 update-cancelled 为消费点重发 lastAvailableBroadcast（横幅回到 available 态）',
    );

    // ② 取消之后的**真实**失败：必须照常广播。
    // 这一条是缺陷的判决点：旧实现只在 error 处理器里复位 cancelRequested，
    // 而取消根本不会走到那里 → 标志常驻 true → 本次失败被当成"用户取消"
    // 静默吞掉（此处 errors() 为 0 次）。
    const second = harness.updater.downloadUpdate();
    harness.emit('error', new Error('404 Not Found'));
    assert.equal(
      errors().length,
      1,
      'D-01: 取消之后的一次真实失败必须广播 updater:error（不得被历史取消标志吞掉）',
    );
    harness.failDownload('disk full');
    await second;

    // ③ 恢复常态：再失败一次仍照常归因（没有一次性标志残留）。
    const third = harness.updater.downloadUpdate();
    harness.emit('error', new Error('network unreachable'));
    assert.equal(errors().length, 2, 'D-01: 后续真实失败仍必须广播（无残留吞错态）');
    harness.failDownload('network unreachable');
    await third;

    // ══════════════════════════════════════════════════════════════════
    // 第 6 轮审计 P2：install 归因**不是一个常驻 boolean**
    // 旧实现只有 error 处理器复位 `installRequested`。安装器一个事件都不发
    // （挂了 / 弹窗等人点 / 被安全软件吞了）时它永久 true ⇒ 之后每 6h 后台
    // 检查的离线/404 噪音全被当成「安装失败」弹给用户，而真正的诊断日志早已
    // 被淹没。现在：一次性消费 + 时间窗 + 新操作作废，三条闭合路径都不粘。
    // ══════════════════════════════════════════════════════════════════
    const W = harness.updater.INSTALL_ATTRIBUTION_WINDOW_MS;
    assert.ok(W > 0 && W <= 10 * 60 * 1000, `P2: 归因窗口必须是一个有限小值，实际 ${W}`);
    assert.equal(
      harness.updater.isInstallAttributionOpen(null, 1_000), false,
      'P2: 没有在飞的 install 请求时不得归因',
    );
    assert.equal(
      harness.updater.isInstallAttributionOpen(1_000, 1_500), true,
      'P2: 窗口内必须归因（install 失败要可见，A-2 语义不变）',
    );
    assert.equal(
      harness.updater.isInstallAttributionOpen(1_000, 1_000 + W), true,
      'P2: 窗口右界含等号',
    );
    assert.equal(
      harness.updater.isInstallAttributionOpen(1_000, 1_000 + W + 1), false,
      'P2: 超出窗口 → 不再归因（安装器沉默不得把标志永久粘住）',
    );
    assert.equal(
      harness.updater.isInstallAttributionOpen(2_000, 1_000), false,
      'P2: 时钟回拨不得归因（宁可少报一次，也不能错报）',
    );

    // ① 第一次安装请求 → 安装器失败必须可见
    const installErrorsBefore = errors().length;
    harness.emit('update-downloaded', { version: '9.9.9' });
    assert.equal(harness.updater.quitAndInstall().ok, true, 'P2 前置: 已下载更新时可发起安装');
    await new Promise((r) => setImmediate(r)); // quitAndInstall 的调用排在 setImmediate 里
    harness.emit('error', new Error('installer spawn failed'));
    assert.equal(
      errors().length, installErrorsBefore + 1,
      'P2: install 期真实失败必须广播（否则用户看到「点了什么都没发生」）',
    );

    // ② 紧接着的一次后台噪音：不得再借这次 install 归因（一次性消费）
    harness.emit('error', new Error('background offline (noise)'));
    assert.equal(
      errors().length, installErrorsBefore + 1,
      'P2: install 归因必须一次性消费——后续后台检查的离线噪音不得被错报成安装失败',
    );

    // ③ 第二次安装请求：第一次的异常不得影响它开始与报错
    assert.equal(harness.updater.quitAndInstall().ok, true, 'P2: 第一次失败后第二次仍能发起安装');
    await new Promise((r) => setImmediate(r));
    harness.emit('error', new Error('installer failed again'));
    assert.equal(
      errors().length, installErrorsBefore + 2,
      'P2: 第二次 install 失败仍必须如实广播（标志不是一次性的全局闸）',
    );
    harness.emit('error', new Error('background offline again'));
    assert.equal(
      errors().length, installErrorsBefore + 2,
      'P2: 第二次消费后同样不再归因（没有残留粘滞态）',
    );
  }

  // ── D2-P2-4: generic feed 只允许 https: ──────────────────────
  // 复刻 resolveGenericFeedUrl 的协议白名单（updater.ts 不可直接 import——
  // 模块加载即拉 electron）。这里既跑行为断言，又结构守卫源文件确实含
  // http: 拒绝分支，防止后续改动静默放开 http:。
  const feedProtocolGuard = (raw: string | undefined): string | null => {
    if (!raw || raw.trim() === '') return null;
    try {
      const u = new URL(raw.trim());
      if (u.protocol === 'http:') return null; // D2-P2-4 拒绝
      if (u.protocol !== 'https:') return null;
      return u.toString();
    } catch {
      return null;
    }
  };
  assert.equal(
    feedProtocolGuard('https://updates.example.com/feed/latest.yml'),
    'https://updates.example.com/feed/latest.yml',
    'D2-P2-4: https feed accepted',
  );
  assert.equal(
    feedProtocolGuard('http://updates.example.com/feed/latest.yml'),
    null,
    'D2-P2-4: http feed rejected (no signature fallback on Linux)',
  );
  assert.equal(feedProtocolGuard(''), null, 'D2-P2-4: empty feed → null');
  assert.equal(feedProtocolGuard(undefined), null, 'D2-P2-4: unset feed → null');
  assert.equal(feedProtocolGuard('ftp://updates.example.com/x'), null, 'D2-P2-4: non-http(s) → null');
  // 结构守卫：源文件必须保留 http: 拒绝分支。
  assert.ok(
    source.includes("u.protocol === 'http:'") && source.includes('refusing insecure http:'),
    'D2-P2-4: updater.ts lost the http: generic-feed rejection branch',
  );

  // ── 审计二轮 B-7①: 周期自检（结构守卫）────────────────────────
  // updater.ts 拉不起 electron，行为锁放在 updater-runcheck.selftest.ts 的
  // createPeriodicCheck 状态机用例；这里守卫接线本身不被静默拆除：
  //   · 6h 周期常量存在；
  //   · initUpdater 用周期调度器启动（首轮 delay + interval 重挂）；
  //   · 旧「启动 30s 检查一次」的一次性 setTimeout 接线已移除。
  assert.ok(
    source.includes('UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000'),
    'B-7①: updater.ts lost the 6h UPDATE_CHECK_INTERVAL_MS constant',
  );
  assert.ok(
    source.includes('createPeriodicCheck') &&
      source.includes('periodicCheck.start(UPDATE_CHECK_DELAY_MS, UPDATE_CHECK_INTERVAL_MS)'),
    'B-7①: updater.ts must start the periodic check (delay + interval re-arm)',
  );
  assert.ok(
    !source.includes('checkTimer = setTimeout'),
    'B-7①: one-shot checkTimer wiring must stay removed',
  );


  // ══════════════════════════════════════════════════════════════════════
  // 4.2 更新日志展示：releaseNotes 的归一化 + 封顶 + 载荷接线
  // ══════════════════════════════════════════════════════════════════════
  // 副本与 SYNC_GUARD 同款处境：updater.ts 顶层 import electron，行为只能靠
  // 下方副本验证，再以「源文件必须包含同样的实现锚点」做接线守卫。
  {
    // ⓪ RELEASE_NOTES SYNC：副本的 normalizeReleaseNotes + sanitizeReleaseNoteText
    //    必须与源文件逐字同构（归一化后比对，同 SYNC_GUARD 的做法）。
    {
      const copyNotes = extractCopyNotesSegment(main_copySource);
      const sourceNotes = extractSourceNotesSegment(source);
      assert.equal(
        normalize(copyNotes),
        normalize(sourceNotes),
        '4.2: updater.selftest.ts 的 releaseNotes 副本与 src/main/updater.ts 不同步 —— ' +
          '改一处必须改两处（或改为直接 import）',
      );
    }

    // ① 字符串形态：原样规整（去首尾空白）
    assert.equal(normalizeReleaseNotes('  - 修复登录超时\n- 新增诊断导出  '), '- 修复登录超时\n- 新增诊断导出', '4.2: 字符串形态仅去首尾空白');
    // ② null/undefined/脏值 → 空串（不是错误，渲染层按空串隐藏入口）
    for (const empty of [null, undefined, 42, {}, [], [null], [{ version: '1.0.0' }]]) {
      assert.equal(normalizeReleaseNotes(empty), '', `4.2: ${JSON.stringify(empty)} 归一成空串`);
    }
    // ③ 数组形态（updater.fullChangelog=true）：带版本小标题、note 为 null 的跳过
    const notes = [{ version: '1.9.0', note: '修复 A' }, { version: '1.8.0', note: '新增 B' }, { version: '1.7.0', note: null }];
    assert.equal(normalizeReleaseNotes(notes), 'v1.9.0\n修复 A\n\nv1.8.0\n新增 B', '4.2: 数组逐版本加 v 标题，note=null 跳过');
    // ④ 数组里的脏元素（字符串/数字/null）必须被忽略而不是炸掉
    assert.equal(normalizeReleaseNotes(['junk', 42, null, { version: '2.0.0', note: 'ok' }]), 'v2.0.0\nok', '4.2: 非对象元素跳过');
    // ⑤ HTML 标签必须剥掉（内容来自 GitHub Releases，是不可信外部输入；
    //    渲染层只做文本渲染，主进程这一层是第二道防线）
    assert.equal(normalizeReleaseNotes('<p>修复 <b>登录</b> 超时</p><script>alert(1)</script>'), '修复 登录 超时', '4.2: HTML 标签剥除（XSS 防线第一层）');
    assert.equal(normalizeReleaseNotes('第一行<br>第二行'), '第一行\n第二行', '4.2: <br> 转换行');
    // ⑥ 实体解码：&lt; &gt; &amp; &nbsp;（只处理最常见的四个）
    assert.equal(normalizeReleaseNotes('a &lt;b&gt; &amp; c&nbsp;d'), 'a <b> & c d', '4.2: 常见 HTML 实体解码');
    // ⑦ 控制字符清除 + CRLF 归一 + 连续空行压缩
    assert.equal(normalizeReleaseNotes('a\u0000b\r\n\r\n\r\n\r\nc'), 'ab\n\nc', '4.2: 控制字符清除 + CRLF 归一 + 空行压缩');
    // ⑧ **封顶**：超长日志必须截断到 RELEASE_NOTES_MAX_CHARS 以内
    {
      const huge = 'x'.repeat(RELEASE_NOTES_MAX_CHARS * 3);
      const out = normalizeReleaseNotes(huge);
      assert.ok(
        out.length <= RELEASE_NOTES_MAX_CHARS,
        `4.2: 超长 release notes 必须封顶到 ${RELEASE_NOTES_MAX_CHARS} 字符以内（实际 ${out.length}）`,
      );
      assert.ok(
        out.endsWith('…'),
        '4.2: 截断必须留省略标记（用户要知道"还有更多"而不是以为就这么短）',
      );
      // 边界：恰好等于上限时不截断、不加省略号
      const exact = 'y'.repeat(RELEASE_NOTES_MAX_CHARS);
      assert.equal(
        normalizeReleaseNotes(exact),
        exact,
        '4.2: 恰好等于上限时不得截断（> 而非 >=）',
      );
    }
    // ⑨ 常量本身：太小展示不了要点，太大撑爆横幅/IPC 载荷
    assert.ok(
      RELEASE_NOTES_MAX_CHARS >= 1_000 && RELEASE_NOTES_MAX_CHARS <= 16_000,
      `4.2: RELEASE_NOTES_MAX_CHARS（${RELEASE_NOTES_MAX_CHARS}）必须在 1k–16k 的合理区间`,
    );
  }

  // ── 4.2 接线守卫：源文件必须把 releaseNotes 带进 available 载荷 ──────
  {
    assert.ok(
      source.includes('normalizeReleaseNotes('),
      '4.2: updater.ts 的 update-available 分支必须调用 normalizeReleaseNotes',
    );
    assert.ok(
      // F-37（UIUX 审计）跟进：available 广播载荷抽成 lastAvailableBroadcast
      // 对象（取消下载后原样重发让横幅回 available），锚点同步为「载荷对象
      // 含 releaseNotes 字段 + broadcast 走该载荷」——意图不变：渲染层必须
      // 收到 normalizeReleaseNotes 产物的 releaseNotes。
      /lastAvailableBroadcast\s*=\s*\{[\s\S]{0,400}?releaseNotes[\s\S]{0,100}?\}/.test(source) &&
        /broadcast\(\s*UPDATE_EVENTS\.available\s*,\s*lastAvailableBroadcast\s*\)/.test(source),
      '4.2: updater:available 的广播载荷必须包含 releaseNotes 字段（F-37 起经 lastAvailableBroadcast 载荷）',
    );
    assert.ok(
      source.includes('export const RELEASE_NOTES_MAX_CHARS'),
      '4.2: updater.ts 必须导出 RELEASE_NOTES_MAX_CHARS（封顶值可被测试与渲染层引用）',
    );
    // 不得把原始 note 直接塞进载荷（绕过归一化 = 未剥 HTML + 未封顶）
    assert.ok(
      !/broadcast\(\s*UPDATE_EVENTS\.available[\s\S]{0,400}?info\.releaseNotes/.test(source),
      '4.2: available 载荷不得直接使用 info.releaseNotes（必须经 normalizeReleaseNotes）',
    );
    // preload 契约必须与主进程一致（漏字段 = 渲染层永远收不到更新日志）
    const preloadSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'preload', 'index.ts'),
      'utf-8',
    );
    assert.ok(
      /onUpdateAvailable[\s\S]{0,400}?releaseNotes/.test(preloadSrc),
      '4.2: preload 的 onUpdateAvailable 载荷类型必须包含 releaseNotes（类型漂移）',
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // A. 更新链诚实化：可安装判据 / 安装形态 / install 期 error 可见
  // ══════════════════════════════════════════════════════════════════════
  {
    // ⓪ SYNC：副本必须与源文件逐字同构（同 RELEASE_NOTES SYNC 的手法）
    assert.equal(
      normalize(extractCopyInstallSegment(main_copySource)),
      normalize(extractSourceInstallSegment(source)),
      'A: updater.selftest.ts 的 canInstall/isSelfUpdateSupported/surfaceUpdaterError ' +
        '副本与 src/main/updater.ts 不同步 —— 改一处必须改两处',
    );

    // ① 可安装判据：只看「本进程是否真的下载完成」，与 isUpdaterActive 无关
    assert.equal(canInstall(null), false, 'A-1: 没有已下载版本时不可安装');
    assert.equal(canInstall(''), false, 'A-1: 空版本号不可安装');
    assert.equal(canInstall('   '), false, 'A-1: 纯空白版本号不可安装（畸形事件不得放行）');
    assert.equal(canInstall('1.9.5'), true, 'A-1: 已下载版本可安装');

    // ② 安装形态：与 electron-updater 的分派同源（AppImageUpdater 只看 APPIMAGE）
    // EXEC-03：darwin 仅在已签名时支持；未签名（mas/codesign/构建标记三通道全缺）
    // 必须降级为 false。
    assert.equal(
      isSelfUpdateSupported('linux', '/tmp/AutoCodeFlow-1.9.5.AppImage'), true,
      'A-3: AppImage 支持应用内自更新',
    );
    assert.equal(isSelfUpdateSupported('linux', undefined), false, 'A-3: deb/rpm（无 APPIMAGE）不支持自更新');
    assert.equal(isSelfUpdateSupported('linux', ''), false, 'A-3: APPIMAGE 为空串同样不支持');
    assert.equal(isSelfUpdateSupported('win32', undefined), true, 'A-3: Windows（NSIS）恒支持');
    assert.equal(isSelfUpdateSupported('darwin', undefined, undefined), false, 'A-3: macOS 未签名（三通道全缺）不支持自更新');
    assert.equal(
      isSelfUpdateSupported('darwin', undefined, { mas: true }), true,
      'A-3: MAS 构建（Apple 签名）支持自更新',
    );
    assert.equal(
      isSelfUpdateSupported('darwin', undefined, { codesign: 'signed' }), true,
      'A-3: codesign 校验通过（Developer ID 签名）支持自更新',
    );
    assert.equal(
      isSelfUpdateSupported('darwin', undefined, { signedBuildFlag: 'signed' }), true,
      'A-3: 构建期签名标记命中支持自更新',
    );
    assert.equal(
      isSelfUpdateSupported('darwin', undefined, { codesign: 'unsigned' }), false,
      'A-3: codesign 探测为未签名时降级',
    );
    assert.equal(
      isSelfUpdateSupported('darwin', undefined, { codesign: 'unknown' }), false,
      'A-3: 签名状态未探测（unknown）保守降级，不放行',
    );

    // ③ install 期 error 必须可见，后台噪音仍静默
    assert.equal(
      surfaceUpdaterError(false, false, true), true,
      'A-2: install 请求在飞时 error 必须 surface（旧实现因 downloading=false 把它吞掉）',
    );
    assert.equal(surfaceUpdaterError(true, false, false), true, 'A-2: 用户主动检查失败必须可见');
    assert.equal(surfaceUpdaterError(false, true, false), true, 'A-2: 用户确认的下载失败必须可见');
    assert.equal(
      surfaceUpdaterError(false, false, false), false,
      'A-2: 后台定时检查的离线/私服 404 噪音仍只落日志',
    );

    // ④ 接线守卫（源文件层面，防行为被静默改回旧形态）
    assert.ok(
      !/if \(!autoUpdater\.isUpdaterActive\(\)\)/.test(source),
      'A-1: quitAndInstall 不得再拿 isUpdaterActive() 当「有没有已下载更新」的判据',
    );
    assert.ok(
      /if \(!canInstall\(downloadedUpdateVersion\)\)[\s\S]{0,400}?'UPDATER_NO_DOWNLOADED_UPDATE'/.test(source),
      'A-1: 无已下载更新时必须回既有哨兵 UPDATER_NO_DOWNLOADED_UPDATE',
    );
    assert.ok(
      /requestInstallAttribution\(\)/.test(source),
      'A-2: quitAndInstall 必须置 install 归因窗口',
    );
    assert.ok(
      /const installFailed = consumeInstallAttribution\(\)[\s\S]{0,400}?surfaceUpdaterError\(\s*runCheckState\.surfaceError,\s*downloading,\s*installFailed\s*\)/.test(
        source,
      ),
      'A-2/P2: error 处理器必须按**一次性消费的归因窗口**判定（否则 install 失败静默/粘滞）',
    );
    assert.ok(
      /function consumeInstallAttribution\([\s\S]{0,600}?installRequestedAt = null;/.test(source),
      'P2: 归因判定必须无条件复位（失败只报一次，后续 error 不得再借它归因）',
    );
    assert.ok(
      /now - requestedAt <= windowMs/.test(source) && source.includes('INSTALL_ATTRIBUTION_WINDOW_MS'),
      'P2: 归因必须有时间上界（安装器沉默时标志自己过期，不永久粘住）',
    );
    assert.ok(
      /downloadUpdate\(\): Promise<void> \{[\s\S]{0,400}?clearInstallAttribution\(\)/.test(source),
      'P2: 新一轮下载必须作废上一次的 install 归因（操作生命周期收敛到本次）',
    );
    assert.ok(
      /downloadUpdate\(\): Promise<void> \{[\s\S]{0,400}?cancelRequested = false;/.test(source),
      'P2: 新一轮下载不得继承上一次的取消请求（cancelRequested 起点复位）',
    );
    assert.ok(
      /update-downloaded'[\s\S]{0,600}?downloadedUpdateVersion = version/.test(source),
      'A-1: update-downloaded 处理器必须记录 downloadedUpdateVersion（判据的唯一数据来源）',
    );
    assert.ok(
      /downloadUpdate\(\): Promise<void> \{[\s\S]{0,700}?downloadedUpdateVersion = null/.test(source),
      'A-1: 新一轮下载开始必须作废旧的 downloadedUpdateVersion' +
        '（electron-updater 失败/取消会 clear 掉安装包，否则 canInstall 放行一次 no-op 安装）',
    );

    // ⑤ 跨文件接线：IPC 面的安装形态判定 + 渲染层的双语映射
    const ipcSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'ipc-handlers.ts'),
      'utf-8',
    );
    // A-3 前提已随 af4260ad 重构：IPC 统一过 resolveUpdaterCheckSupport；接线与真实判定一起钉。
    assert.ok(
      /ipcMain\.handle\('updater:check'[\s\S]{0,700}?resolveUpdaterCheckSupport\(\s*app\.isPackaged,\s*process\.platform,\s*process\.env\.APPIMAGE,\s*signature\s*,?\s*\)[\s\S]{0,120}?if \(!support\.ok\) return support;/.test(ipcSrc),
      'A-3: updater:check 必须经 resolveUpdaterCheckSupport(app.isPackaged, process.platform, process.env.APPIMAGE, signature) 判形态并原样回传不支持结果',
    );
    // 直接驱动真实模块（复用 D-01 stub）：不支持形态回稳定哨兵，支持形态放行（非恒真）。
    {
      const u = loadUpdaterWithFakes().updater;
      assert.deepStrictEqual(
        [
          u.resolveUpdaterCheckSupport(true, 'linux', undefined, undefined),
          u.resolveUpdaterCheckSupport(false, 'linux', '/tmp/x.AppImage', undefined),
          u.resolveUpdaterCheckSupport(true, 'win32', undefined, undefined),
          u.resolveUpdaterCheckSupport(true, 'darwin', undefined, undefined),
          u.resolveUpdaterCheckSupport(true, 'darwin', undefined, { mas: true }),
        ],
        [
          { ok: false, error: 'UPDATER_UNSUPPORTED_INSTALL' },
          { ok: false, error: 'UPDATER_UNSUPPORTED_INSTALL', development: true },
          { ok: true },
          { ok: false, error: 'UPDATER_UNSIGNED_DARWIN' },
          { ok: true },
        ],
        'A-3: deb/rpm 与开发态必须回哨兵；未签名 mac 回 UNSIGNED_DARWIN；签名/Win32/AppImage 放行',
      );
    }
    const ioStateSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'settings', 'use-config-io-state.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const updateTextsBlock = ioStateSrc.slice(ioStateSrc.indexOf('updateCheckTexts: {'), ioStateSrc.indexOf('setAutoLaunch: input.setAutoLaunch'));
    assert.ok(
      updateTextsBlock.includes('updateCheckTexts: {') &&
        /unsupportedInstall:\s*t\('cfg\.gen\.updateUnsupportedInstall'\),[\s\S]{0,200}?unsupportedSentinel:\s*'UPDATER_UNSUPPORTED_INSTALL'/.test(updateTextsBlock) &&
        /unsignedDarwin:\s*t\('cfg\.gen\.updateUnsignedDarwin'\),[\s\S]{0,200}?unsignedSentinel:\s*'UPDATER_UNSIGNED_DARWIN'/.test(updateTextsBlock) &&
        !/[\u4e00-\u9fa5]/.test(updateTextsBlock),
      'A-3: settings/use-config-io-state 必须把两个哨兵分别映射成 i18n 文案（不得内联中文）',
    );
    const i18nSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'renderer', 'i18n.ts'),
      'utf-8',
    );
    assert.equal(
      i18nSrc.split("'cfg.gen.updateUnsupportedInstall':").length - 1,
      2,
      'A-3: i18n.ts 的 zh/en 两表都必须有 cfg.gen.updateUnsupportedInstall（双语齐平）',
    );
    assert.equal(
      i18nSrc.split("'cfg.gen.updateUnsignedDarwin':").length - 1,
      2,
      'EXEC-03: i18n.ts 的 zh/en 两表都必须有 cfg.gen.updateUnsignedDarwin（双语齐平）',
    );
  }

  console.log(
    'updater selftest: all assertions passed (pure segment in sync, ' +
      `releaseNotes normalization + ${RELEASE_NOTES_MAX_CHARS}-char cap, ` +
      'install predicates + install-phase error attribution + ' +
      'P2 install-attribution window (one-shot consume, bounded lifetime))',
  );
}

// 副本源码引用（SYNC_GUARD 比对用）：读 selftest 自身的 TS 源做归一化比对。
const main_copySource = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'main', 'updater.selftest.ts'),
  'utf-8',
);

// main 现在是 async（D-01 用例要 await downloadUpdate 的结算），
// 断言失败经 catch 统一落 stderr 并以非零码退出，保持 npm run test:main 的
// 「任一 selftest 退出码非 0 即整体红」语义。
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
