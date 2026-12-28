/**
 * 运行时按需获取的**编排层**（P1「桌面安装包瘦身」切片 T3「接线」）。
 *
 * ## 与 runtime-downloader.ts 的分工
 *
 * `runtime-downloader.ts`（T2）只回答「给一个 URL + 期望 sha256，怎么安全落一个文件」。
 * 它**不含**触发时机、并发、进度聚合、取消语义、失败后的重试闸——那些是调用点的事。
 * 本模块就是那个调用点之上的编排层：把「某个运行时现在可不可用」这件事收敛成一个
 * 可观察状态机，并保证同一运行时**同时只有一次下载**。
 *
 * ## 为什么需要它（不直接在 index.ts 里调 downloadRuntimeFile）
 *
 * 1. **并发去重**：浏览器的触发点不止一处（agent-host 建立、托盘手动点「下载」、
 *    失败的自动重试），全部走 `ensure(runtime)`。同一运行时在飞时返回**同一个
 *    Promise**，因此并发触发只发一次 HTTP——否则一个 96 MB 的包会被下两三遍，
 *    抢同目录临时文件、抢 rename、还把用户带宽打满。
 * 2. **失败不重试风暴**：`auto` 来源的 ensure 在失败后进入冷却期（默认 10 分钟），
 *    期间只回放既有失败、**不发网络请求**；用户手动重试（`manual`）立即放行。
 *    这是任务书 §5 第 2 条「离线：不重试风暴」的可执行形态——冷却判断在下载之前，
 *    离线时表现为「安静地保持不可用」，而不是每分钟一轮连接超时。
 * 3. **可取消**：`cancel(runtime)` 中断在飞下载（AbortSignal 一路到 fetch 与
 *    reader.read），由 downloader 保证删临时文件、不碰既有可用版本。
 * 4. **进度可观察**：多文件清单的进度按「已完成文件的字节 + 当前文件已收字节」
 *    聚合，并按 `progressIntervalMs` 节流（快门只更新状态，不重建托盘菜单）。
 *
 * ## 清单来源
 *
 * `<resourcesPath>/runtime-manifest.json`（构建期产物，见 electron-builder.yml
 * 的 extraResources 与本模块的单测）。结构即 `RuntimeManifest`：
 * `{ runtime, revision, files: [{ name, url, sha256, sizeBytes? }] }`。
 * **清单缺失 / 不合法 = 配置错误**（fail-closed，不可重试）：这与 downloader 对
 * 「缺 sha256」的立场一致——没有清单就没有完整性依据，宁可不下载。
 *
 * ## 条目类型（R57 C7：archive 解压闭环）
 *
 * 清单 `files[]` 的条目有（且只有）两种类型，缺省 `type` 即 `'file'`：
 *
 *   · `'file'`：当普通文件落盘 `<userData>/runtime/<runtime>/<revision>/<name>`
 *     （T3 的既有语义，一字未改：先校验既有文件 → 复用；否则下载 + sha256 → 原子 rename）。
 *   · `'archive'`：zip 归档。下载（同一套 sha256/字节数/原子落盘）到 **staging 目录**
 *     → `runtime-archive.ts` 安全解压（stored/deflate、路径逃逸/重复/加密/ZIP64/炸弹
 *     闸门）→ 若清单给了 `contents` 则逐文件 sha256（+ sizeBytes）比对 → 全部通过后
 *     一次原子换入 revision 目录（`target` 缺省 = revision 目录本身）。失败只清理 staging，
 *     revision 目录里既有的可用产物不被半成品污染。
 *
 * 为什么 archive 也走 staging：Chromium 的 registry 产物是 zip 归档（CDN 不提供
 * 「已解压的普通文件」这种粒度）。直接把 zip 解到 revision 目录意味着「解压中途失败 =
 * 目录里一半是新的一半是旧的」；staging + 单次换入把半成品挡在 readyDir 之外。
 *
 * 诚实边界（本轮**未**做的部分，不要误读为已实现）：
 *
 *   · 清单生成侧（`scripts/bundle-agent-worker.cjs` 产出 `runtime-manifest.json`）与
 *     CDN 的 archive 粒度都**不在本切片**：没有 `contents` 的 archive 条目每次进程启动
 *     都会整包重下（脏检测无从做起），清单必须带上逐文件 sha256 才具备重启后复用。
 *   · 下载成功后的能力刷新（`PLAYWRIGHT_BROWSERS_PATH` 进 spawn env）仍由 index.ts 的
 *     `queueAgentBrowserEnvApply` 负责；worker env 只在 spawn 时取一次（见
 *     agent-worker-process.ts 的 `spawnEnv` 函数形态），provisioner 不做重启。
 *
 * 纯 Node 模块（**不 import electron**），故可在 `npm run test:main` 的裸 Node 进程里
 * 自检（同 runtime-downloader.ts / uv-paths.ts 的组织理由）。
 */

import { randomBytes } from 'node:crypto';
import { readFile as readFileAsync, rm } from 'node:fs/promises';
import * as path from 'node:path';
import {
  downloadRuntimeFile,
  parseRuntimeManifest,
  runtimeTargetDir,
  verifyRuntimeFile,
  type RuntimeDownloadFailure,
  type RuntimeDownloadRequest,
  type RuntimeDownloadResult,
  type RuntimeManifest,
  type RuntimeManifestFile,
} from './runtime-downloader';
import {
  RuntimeArchiveError,
  extractZipArchive,
  normalizeArchiveRelativePath,
  swapExtractedArchive,
  verifyExtractedArchive,
  type RuntimeArchiveExtraction,
  type RuntimeArchiveLimits,
} from './runtime-archive';

/** 进度节流默认值：托盘菜单重建是原生调用，不能按块触发。 */
export const RUNTIME_PROVISION_PROGRESS_INTERVAL_MS = 250;

/**
 * 自动重试冷却默认值（毫秒）。
 *
 * 取值理由：包体 96 MB 量级、单次总超时 10 分钟——冷却必须显著大于一次失败尝试
 * 的典型耗时，否则「冷却」形同虚设；同时又要短于用户「过一会儿再试」的耐心阈值。
 * 10 分钟意味着离线机器上每小时最多 6 次连接尝试，不至于打满日志或耗电。
 */
export const RUNTIME_PROVISION_RETRY_COOLDOWN_MS = 10 * 60_000;

export type ProvisionStatus = 'idle' | 'downloading' | 'ready' | 'failed' | 'cancelled';

/**
 * 可重试的失败分类。
 *
 * `config`（清单缺失/非法/shape 不符）与 `integrity`（sha256/字节数不符）**不**可重试：
 * 同一份清单再下一次只会再失败一次，且重试会掩盖「清单本身就是错的」这个真因。
 * `cancelled` 可重试——用户取消不是故障。
 */
const RETRYABLE_REASONS: ReadonlySet<RuntimeDownloadFailure> = new Set<RuntimeDownloadFailure>([
  'network',
  'timeout',
  'disk',
  'cancelled',
]);

/** 打开托盘菜单时读的状态快照（纯数据，可跨进程边界序列化）。 */
export interface RuntimeProvisionSnapshot {
  readonly runtime: string;
  readonly status: ProvisionStatus;
  /** 已收字节（聚合；ready 时为总字节）。 */
  readonly received: number;
  /** 总字节（清单全部条目都有 sizeBytes 时才有值）。 */
  readonly total: number | null;
  /** 就绪时的落点目录（`<userData>/runtime/<runtime>/<revision>`）。 */
  readonly dir: string | null;
  /** 失败分类（status='failed'/'cancelled' 时有值）。 */
  readonly reason: RuntimeDownloadFailure | null;
  /** 面向用户的一句话（含具体原因，可直接进日志与菜单）。 */
  readonly message: string | null;
  /** 本运行时累计尝试次数（含自动与手动）。 */
  readonly attempts: number;
  /** 该失败是否值得再试一次（false 时 UI 不该给「重试」按钮）。 */
  readonly retryable: boolean;
}

export type ProvisionOutcome =
  | { ok: true; dir: string; files: number; reused: boolean }
  | { ok: false; reason: RuntimeDownloadFailure; message: string; retryable: boolean };

/** 单个 archive 条目落定的结果（`files` = 解出的文件数，`bytes` = 本次下载字节）。 */
type ArchiveProvisionOutcome =
  | { ok: true; files: number; bytes: number; reused: boolean }
  | { ok: false; reason: RuntimeDownloadFailure; message: string };

/** provisionArchive 的入参（拆出来只为让 run() 保持可读，不是公开 API）。 */
interface ArchiveProvisionContext {
  readonly runtime: string;
  readonly manifest: RuntimeManifest;
  readonly entry: RuntimeManifestFile;
  readonly dir: string;
  readonly controller: AbortController;
  readonly attempts: number;
  /** 本运行时已完成条目的字节（进度基数）。 */
  readonly settledBytes: number;
  readonly manifestTotal: number | null;
}

export type ProvisionLogLevel = 'info' | 'warn' | 'error';

export interface RuntimeProvisionerOptions {
  /** Electron `app.getPath('userData')`。 */
  userDataDir: string;
  /** 运行时清单绝对路径（打包态 `<resourcesPath>/runtime-manifest.json`）。 */
  manifestPath: string;
  /** 日志出口（index.ts 传 electron-log 的 log）。 */
  log?: (level: ProvisionLogLevel, message: string) => void;
  /** 状态变化回调（托盘据此重绘；下载进度按 interval 节流）。 */
  onSnapshot?: (snapshot: RuntimeProvisionSnapshot) => void;
  /** fetch 实现（注入以便自检；生产用全局 fetch）。 */
  fetchImpl?: typeof fetch;
  /** 单次总超时，默认交给 downloader（10 分钟）。 */
  timeoutMs?: number;
  /** 进度节流窗口，默认 RUNTIME_PROVISION_PROGRESS_INTERVAL_MS。 */
  progressIntervalMs?: number;
  /** 失败后的自动重试冷却，默认 RUNTIME_PROVISION_RETRY_COOLDOWN_MS。 */
  retryCooldownMs?: number;
  /** 时钟（注入以便自检冷却；生产用 Date.now）。 */
  now?: () => number;
  /** 清单读取（注入以便自检；生产用 fs/promises.readFile utf8）。 */
  readFile?: (filePath: string) => Promise<string>;
  /** 单文件下载（注入以便自检；生产用 downloadRuntimeFile）。 */
  download?: typeof downloadRuntimeFile;
  /** archive 条目的解压限额（缺省用 runtime-archive 的默认值；自检可收紧）。 */
  archiveLimits?: RuntimeArchiveLimits;
}

/** ensure 的来源：auto 受冷却约束，manual（用户动作）不受。 */
export type ProvisionTrigger = 'auto' | 'manual';

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 归档类失败 → 下载失败分类的映射（决定 UI 的「重试」按钮与冷却）。
 *
 * `config` / `cancelled` 原样透传；`disk` 是可重试的本地故障；其余归档违规
 * （方法不支持 / 路径逃逸 / 重复条目 / 加密 / ZIP64 / 炸弹 / CRC 或 sha256 不符）
 * 一律 `integrity`：**同一个 URL 再下一次只会再失败一次**，而「重试」会掩盖
 * 「清单或 CDN 产物本身就是错的」这个真因。
 */
function archiveFailureOf(err: unknown): { reason: RuntimeDownloadFailure; message: string } {
  if (err instanceof RuntimeArchiveError) {
    if (err.code === 'cancelled') return { reason: 'cancelled', message: '下载已被取消' };
    if (err.code === 'disk') return { reason: 'disk', message: '归档解压写盘失败：' + err.message };
    if (err.code === 'config') return { reason: 'config', message: '归档解压配置错误：' + err.message };
    return { reason: 'integrity', message: '运行时归档不可接受（' + err.code + '）：' + err.message };
  }
  return { reason: 'disk', message: '归档处理失败：' + errText(err) };
}

function idleSnapshot(runtime: string): RuntimeProvisionSnapshot {
  return {
    runtime,
    status: 'idle',
    received: 0,
    total: null, // mutation-residue-ok: idle 快照还没有下载任务，总字节无从得知只能是 null；runtime-provisioner.selftest.ts:191 断言 status==='idle'，总量在 :219 另测
    dir: null,
    reason: null,
    message: null,
    attempts: 0,
    retryable: false,
  };
}

export class RuntimeProvisioner {
  private readonly userDataDir: string;
  private readonly manifestPath: string;
  private readonly log: (level: ProvisionLogLevel, message: string) => void;
  private readonly onSnapshot: ((snapshot: RuntimeProvisionSnapshot) => void) | null;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly progressIntervalMs: number;
  private readonly retryCooldownMs: number;
  private readonly now: () => number;
  private readonly readFile: (filePath: string) => Promise<string>;
  private readonly download: typeof downloadRuntimeFile;
  private readonly archiveLimits: RuntimeArchiveLimits | undefined;

  private readonly snapshots = new Map<string, RuntimeProvisionSnapshot>();
  /** 在飞的下载（**并发去重的唯一事实源**）。 */
  private readonly inflight = new Map<string, Promise<ProvisionOutcome>>();
  /** 在飞下载的取消句柄。 */
  private readonly controllers = new Map<string, AbortController>();
  /** 上一次尝试的起始时间（冷却判据）。 */
  private readonly lastAttemptAt = new Map<string, number>();
  /** 最近一次进度上报时间（节流）。 */
  private readonly lastEmitAt = new Map<string, number>();
  /** 清单解析缓存（成功后不再重复读盘；失败不缓存，便于修复后立即生效）。 */
  private manifestCache: RuntimeManifest | null = null;

  constructor(options: RuntimeProvisionerOptions) {
    this.userDataDir = options.userDataDir;
    this.manifestPath = options.manifestPath;
    this.log = options.log ?? (() => undefined);
    this.onSnapshot = options.onSnapshot ?? null;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
    const interval = options.progressIntervalMs;
    this.progressIntervalMs =
      typeof interval === 'number' && Number.isFinite(interval) && interval >= 0
        ? interval
        : RUNTIME_PROVISION_PROGRESS_INTERVAL_MS;
    const cooldown = options.retryCooldownMs;
    this.retryCooldownMs =
      typeof cooldown === 'number' && Number.isFinite(cooldown) && cooldown >= 0
        ? cooldown
        : RUNTIME_PROVISION_RETRY_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
    this.readFile = options.readFile ?? ((filePath) => readFileAsync(filePath, 'utf8'));
    this.download = options.download ?? downloadRuntimeFile;
    this.archiveLimits = options.archiveLimits;
  }

  /** 当前状态快照（未触发过时为 idle）。 */
  snapshot(runtime: string): RuntimeProvisionSnapshot {
    return this.snapshots.get(runtime) ?? idleSnapshot(runtime);
  }

  /** 全部已知运行时的状态（托盘/诊断面用）。 */
  snapshotsAll(): RuntimeProvisionSnapshot[] {
    return Array.from(this.snapshots.values());
  }

  /**
   * 就绪目录（`PLAYWRIGHT_BROWSERS_PATH` / `UV_BIN` 的上级或本体由调用方决定）。
   *
   * **同步**：spawn env 必须在 spawn 那一刻同步算出，不能等下载。返回 null 表示
   * 「本进程内还没下载成功」——调用方据此不注入 env（能力如实不可用）。
   */
  readyDir(runtime: string): string | null {
    const snap = this.snapshots.get(runtime);
    return snap && snap.status === 'ready' ? snap.dir : null;
  }

  /** 是否有在飞下载（诊断面）。 */
  isDownloading(runtime: string): boolean {
    return this.inflight.has(runtime);
  }

  /**
   * 确保某运行时可用：幂等、并发去重、失败可见。
   *
   * 顺序即契约：
   *   ① 在飞 → 直接返回同一个 Promise（**并发去重**）；
   *   ② auto 且上次失败在冷却期内 → 回放既有失败，**不发请求**；
   *   ③ 读清单（失败 = config，不可重试，且发生在任何网络请求之前）；
   *   ④ 逐文件下载（downloader 内部先校验既有文件，通过即 reused）；
   *   ⑤ 全部成功 → status='ready' + dir；任一失败 → status='failed' + reason。
   */
  async ensure(runtime: string, trigger: ProvisionTrigger = 'auto'): Promise<ProvisionOutcome> {
    const existing = this.inflight.get(runtime);
    if (existing) return existing;

    const snap = this.snapshot(runtime);
    if (trigger === 'auto' && this.inCooldown(runtime, snap)) {
      // 冷却期内不重试：如实回放上一次的失败，让调用方/用户看到的是同一事实，
      // 而不是每次轮询都把「离线」重新经历一遍超时。
      return {
        ok: false,
        reason: snap.reason ?? 'network',
        message: snap.message ?? '上次下载失败，冷却中',
        retryable: snap.retryable,
      };
    }

    // 取消句柄在**进入 run 之前**就登记：否则「点了触发、立刻点取消」这段时间
    // （还在读清单）cancel() 会返回 false，界面只能给一句「没有在飞下载」——
    // 用户无法区分「我的取消丢了」和「本来就没事」。signal 随后一路到 fetch/reader。
    const controller = new AbortController();
    this.controllers.set(runtime, controller);
    const promise = (async (): Promise<ProvisionOutcome> => {
      try {
        return await this.run(runtime, controller);
      } finally {
        this.inflight.delete(runtime);
        this.controllers.delete(runtime);
      }
    })();
    this.inflight.set(runtime, promise);
    return promise;
  }

  /** 用户手动重试：绕过冷却（真正的「点一下再试一次」）。 */
  async retry(runtime: string): Promise<ProvisionOutcome> {
    return this.ensure(runtime, 'manual');
  }

  /**
   * 取消在飞下载。
   *
   * 返回 true = 确实中断了一次在飞下载；false = 没有在飞任务（调用方据此不必
   * 重绘菜单）。状态由 downloader 的 cancelled 结果落定，这里不抢先改快照，
   * 避免「点了取消但下载其实已经成功」的假象。
   */
  cancel(runtime: string): boolean {
    const controller = this.controllers.get(runtime);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  private inCooldown(runtime: string, snap: RuntimeProvisionSnapshot): boolean {
    if (snap.status !== 'failed' && snap.status !== 'cancelled') return false;
    if (!snap.retryable) return false; // 不可重试的失败（config/integrity）也不该被自动重跑
    const last = this.lastAttemptAt.get(runtime);
    if (last === undefined) return false;
    return this.now() - last < this.retryCooldownMs;
  }

  /** 发布快照（进度按 interval 节流，状态切换恒发）。 */
  private publish(snapshot: RuntimeProvisionSnapshot): void {
    const previous = this.snapshots.get(snapshot.runtime);
    const statusChanged = !previous || previous.status !== snapshot.status;
    if (!statusChanged && this.progressIntervalMs > 0) {
      const last = this.lastEmitAt.get(snapshot.runtime) ?? 0;
      if (this.now() - last < this.progressIntervalMs) {
        // 节流只跳过回调；快照本身仍更新，托盘下次重绘读到的是最新进度。
        this.snapshots.set(snapshot.runtime, snapshot);
        return;
      }
    }
    this.lastEmitAt.set(snapshot.runtime, this.now());
    this.snapshots.set(snapshot.runtime, snapshot);
    this.onSnapshot?.(snapshot);
  }

  private fail(
    runtime: string,
    reason: RuntimeDownloadFailure,
    message: string,
    attempts: number,
    extra: { received?: number; total?: number | null; cancelled?: boolean } = {},
  ): ProvisionOutcome {
    const retryable = RETRYABLE_REASONS.has(reason);
    this.publish({
      runtime,
      status: extra.cancelled ? 'cancelled' : 'failed',
      received: extra.received ?? 0,
      total: extra.total ?? null,
      dir: null,
      reason,
      message,
      attempts,
      retryable,
    });
    const level: ProvisionLogLevel = reason === 'cancelled' ? 'info' : 'warn';
    this.log(level, `[runtime] ${runtime} 获取失败（${reason}，第 ${String(attempts)} 次）：${message}`);
    return { ok: false, reason, message, retryable };
  }

  private async loadManifest(): Promise<
    | { ok: true; manifest: RuntimeManifest }
    | { ok: false; message: string }
  > {
    if (this.manifestCache) return { ok: true, manifest: this.manifestCache };
    let text: string;
    try {
      text = await this.readFile(this.manifestPath);
    } catch (err) {
      return {
        ok: false,
        message: `运行时清单不可读：${this.manifestPath}（${errText(err)}）`,
      };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      return { ok: false, message: `运行时清单不是合法 JSON：${errText(err)}` };
    }
    const parsed = parseRuntimeManifest(raw);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    this.manifestCache = parsed.manifest;
    return { ok: true, manifest: parsed.manifest };
  }

  private async run(runtime: string, controller: AbortController): Promise<ProvisionOutcome> {
    const previous = this.snapshot(runtime);
    const attempts = previous.attempts + 1;
    this.lastAttemptAt.set(runtime, this.now());
    this.publish({
      runtime,
      status: 'downloading',
      received: 0,
      total: null, // mutation-residue-ok: 开始下载时 Content-Length 尚未到，total 由 progress 回调回填；selftest:219/229 断言最终 total=清单字节合计且进度不越界
      dir: null,
      reason: null,
      message: null,
      attempts,
      retryable: false,
    });

    // 取消可能发生在读清单期间（signal 已在 ensure 里登记）。
    if (controller.signal.aborted) {
      return this.fail(runtime, 'cancelled', '下载已被取消', attempts, { cancelled: true });
    }

    const loaded = await this.loadManifest();
    if (!loaded.ok) {
      // config：不可重试，且**零网络请求**（任务书 §5 第 3 条）。
      return this.fail(runtime, 'config', loaded.message, attempts);
    }
    const manifest = loaded.manifest;
    if (manifest.runtime !== runtime) {
      return this.fail(
        runtime,
        'config',
        `清单描述的运行时是 ${manifest.runtime}，与本次请求的 ${runtime} 不符`,
        attempts,
      );
    }
    let dir: string;
    try {
      dir = runtimeTargetDir(this.userDataDir, manifest.runtime, manifest.revision);
    } catch (err) {
      return this.fail(runtime, 'config', errText(err), attempts);
    }

    const manifestTotal = manifest.files.every((f) => typeof f.sizeBytes === 'number')
      ? manifest.files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0)
      : null;

    // 已完成条目的字节数（聚合进度的基数）。
    let settledBytes = 0;
    let reusedEntries = 0;
    let plainFiles = 0;
    let extractedFiles = 0;
    let archiveEntries = 0;

    for (const file of manifest.files) {
      if (controller.signal.aborted) {
        return this.fail(runtime, 'cancelled', '下载已被取消', attempts, {
          received: settledBytes,
          total: manifestTotal,
          cancelled: true,
        });
      }
      if (file.type === 'archive') {
        archiveEntries += 1;
        const outcome = await this.provisionArchive({
          runtime,
          manifest,
          entry: file,
          dir,
          controller,
          attempts,
          settledBytes,
          manifestTotal,
        });
        if (!outcome.ok) {
          return this.fail(runtime, outcome.reason, outcome.message, attempts, {
            received: settledBytes,
            total: manifestTotal,
            cancelled: outcome.reason === 'cancelled',
          });
        }
        if (outcome.reused) reusedEntries += 1;
        extractedFiles += outcome.files;
        settledBytes += outcome.bytes;
        continue;
      }
      plainFiles += 1;
      const request: RuntimeDownloadRequest = {
        userDataDir: this.userDataDir,
        manifest,
        fileName: file.name,
        signal: controller.signal,
        onProgress: (received) => {
          this.publish({
            runtime,
            status: 'downloading',
            received: settledBytes + received,
            total: manifestTotal,
            dir: null,
            reason: null,
            message: null,
            attempts,
            retryable: false,
          });
        },
      };
      if (this.fetchImpl !== undefined) request.fetchImpl = this.fetchImpl;
      if (this.timeoutMs !== undefined) request.timeoutMs = this.timeoutMs;

      const result: RuntimeDownloadResult = await this.download(request);
      if (!result.ok) {
        return this.fail(runtime, result.reason, result.message, attempts, {
          received: settledBytes,
          total: manifestTotal,
          cancelled: result.reason === 'cancelled',
        });
      }
      if (result.reused) reusedEntries += 1;
      settledBytes += result.bytes;
    }

    this.publish({
      runtime,
      status: 'ready',
      received: settledBytes,
      total: manifestTotal,
      dir,
      reason: null,
      message: null,
      attempts,
      retryable: false,
    });
    this.log(
      'info',
      `[runtime] ${runtime} 就绪：${dir}（清单 ${String(manifest.files.length)} 个条目：普通文件 ${String(plainFiles)} / archive ${String(archiveEntries)}，解压出 ${String(extractedFiles)} 个文件，复用 ${String(reusedEntries)} 个）`,
    );
    return { ok: true, dir, files: plainFiles + extractedFiles, reused: reusedEntries === manifest.files.length };
  }

  /**
   * 处理一个 archive 条目：复用判定 → 下载到 staging → 安全解压 → 逐文件校验 → 换入。
   *
   * 返回 `reused: true` 表示清单声明了 `contents` 且盘上逐文件 sha256 全对——
   * 此时**不发一个字节的请求**（与普通文件条目的幂等复用同一口径）。
   */
  private async provisionArchive(ctx: ArchiveProvisionContext): Promise<ArchiveProvisionOutcome> {
    const { runtime, manifest, entry, dir, controller, attempts, settledBytes, manifestTotal } = ctx;
    const canonicalTarget = normalizeArchiveRelativePath(entry.target ?? '');
    if (canonicalTarget === null) {
      return {
        ok: false,
        reason: 'config',
        message: `清单 archive 条目 ${entry.name} 的 target 非法（禁止 .. / 绝对路径 / 盘符）`,
      };
    }
    const finalDir = canonicalTarget === '' ? dir : path.join(dir, ...canonicalTarget.split('/'));
    const contents = entry.contents ?? [];

    // ① 复用：清单给了逐文件 sha256 才有「脏检测」依据；全对就不下载。
    if (contents.length > 0) {
      let allVerified = true;
      for (const content of contents) {
        const targetFile = path.join(finalDir, ...content.path.split('/'));
        const verified = await verifyRuntimeFile(targetFile, content.sha256);
        if (!verified.ok) {
          allVerified = false;
          break;
        }
        if (typeof content.sizeBytes === 'number' && verified.bytes !== content.sizeBytes) {
          allVerified = false;
          break;
        }
      }
      if (allVerified) {
        this.log('info', `[runtime] ${runtime} 归档 ${entry.name} 已在盘上且逐文件校验通过（复用，不下载）`);
        return {
          ok: true,
          files: contents.length,
          bytes: typeof entry.sizeBytes === 'number' ? entry.sizeBytes : 0,
          reused: true,
        };
      }
    }

    const stageSegment = '.staging-' + String(process.pid) + '-' + randomBytes(6).toString('hex');
    let stageDir: string;
    try {
      stageDir = runtimeTargetDir(this.userDataDir, manifest.runtime, stageSegment);
    } catch (err) {
      return { ok: false, reason: 'config', message: errText(err) };
    }
    const unpackedDir = path.join(stageDir, 'unpacked');

    try {
      // ② 下载 zip 到 staging：sha256 / sizeBytes / 原子落盘 / 取消全在 downloader 里。
      const stagedManifest: RuntimeManifest = { ...manifest, revision: stageSegment };
      const request: RuntimeDownloadRequest = {
        userDataDir: this.userDataDir,
        manifest: stagedManifest,
        fileName: entry.name,
        signal: controller.signal,
        onProgress: (received) => {
          this.publish({
            runtime,
            status: 'downloading',
            received: settledBytes + received,
            total: manifestTotal,
            dir: null,
            reason: null,
            message: null,
            attempts,
            retryable: false,
          });
        },
      };
      if (this.fetchImpl !== undefined) request.fetchImpl = this.fetchImpl;
      if (this.timeoutMs !== undefined) request.timeoutMs = this.timeoutMs;
      const downloaded: RuntimeDownloadResult = await this.download(request);
      if (!downloaded.ok) {
        return { ok: false, reason: downloaded.reason, message: downloaded.message };
      }

      // ③ 安全解压到 staging/unpacked（任何违规都在写出前或写出中止步）。
      let archiveBytes: Buffer;
      try {
        archiveBytes = await readFileAsync(downloaded.path);
      } catch (err) {
        return { ok: false, reason: 'disk', message: '读取已下载的归档失败：' + errText(err) };
      }
      let extraction: RuntimeArchiveExtraction;
      try {
        extraction = await extractZipArchive(archiveBytes, {
          targetDir: unpackedDir,
          ...(this.archiveLimits ?? {}),
          signal: controller.signal,
        });
      } catch (err) {
        const mapped = archiveFailureOf(err);
        return { ok: false, reason: mapped.reason, message: `归档 ${entry.name} 解压失败：${mapped.message}` };
      }

      // ④ 逐文件比对清单声明（声明了才查；解不出声明文件 = 归档与清单不是同一份产物）。
      const verdict = verifyExtractedArchive(extraction.files, contents);
      if (!verdict.ok) {
        return {
          ok: false,
          reason: 'integrity',
          message: `归档 ${entry.name} 与清单逐文件校验不符：${verdict.message}`,
        };
      }
      if (verdict.extraPaths.length > 0) {
        this.log(
          'info',
          `[runtime] ${runtime} 归档 ${entry.name} 解出 ${String(extraction.files.length)} 个文件，其中 ${String(verdict.extraPaths.length)} 个未在清单声明里（清单允许只钉关键文件）`,
        );
      }

      // ⑤ 换入：staging 全部校验通过后才动 revision 目录。
      const swapped = await swapExtractedArchive({
        stagingRoot: unpackedDir,
        finalDir,
        target: canonicalTarget,
      });
      if (swapped.removedPaths.length > 0) {
        this.log(
          'warn',
          `[runtime] ${runtime} 归档 ${entry.name} 换入时接管了 revision 目录里的同名顶层项：${swapped.removedPaths.join(', ')}（archive 与 file 条目同名属清单冲突）`,
        );
      }
      this.log(
        'info',
        `[runtime] ${runtime} 归档 ${entry.name} 就绪：${String(extraction.files.length)} 个文件 / ${String(extraction.totalBytes)} 字节 → ${finalDir}`,
      );
      return { ok: true, files: extraction.files.length, bytes: downloaded.bytes, reused: false };
    } finally {
      // staging 必须清掉（zip + 解压残留）：留着等于把 96 MB 的归档钉在用户数据目录里。
      try {
        await rm(stageDir, { recursive: true, force: true });
      } catch (err) {
        this.log('warn', `[runtime] 清理 staging 目录失败：${stageDir}（${errText(err)}）`);
      }
    }
  }
}
