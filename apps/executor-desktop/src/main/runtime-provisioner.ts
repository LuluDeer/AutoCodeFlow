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
 * ## 诚实边界（T3 未覆盖的部分，不要误读为已实现）
 *
 * 本模块把清单条目当**普通文件**落盘：`<userData>/runtime/<runtime>/<revision>/<name>`。
 * Chromium 的 registry 产物是 **zip 归档**，解压不属于本模块，也不属于 downloader。
 * 因此 playwright 要端到端跑通，还需要一个 archive 条目类型 + 解压器（纯 JS，
 * 复用 executor-node 的 stored/deflate 口径）；在那之前，playwright 的清单只能
 * 描述「已解压的普通文件」，而 CDN 并不提供这种粒度——这是本批次**未完成**的一环，
 * 已在交付汇报里明说，不用替身冒充。
 *
 * 纯 Node 模块（**不 import electron**），故可在 `npm run test:main` 的裸 Node 进程里
 * 自检（同 runtime-downloader.ts / uv-paths.ts 的组织理由）。
 */

import { readFile as readFileAsync } from 'node:fs/promises';
import {
  downloadRuntimeFile,
  parseRuntimeManifest,
  runtimeTargetDir,
  type RuntimeDownloadFailure,
  type RuntimeDownloadRequest,
  type RuntimeDownloadResult,
  type RuntimeManifest,
} from './runtime-downloader';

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
}

/** ensure 的来源：auto 受冷却约束，manual（用户动作）不受。 */
export type ProvisionTrigger = 'auto' | 'manual';

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

    // 已完成文件的字节数（聚合进度的基数）。
    let settledBytes = 0;
    let reusedFiles = 0;
    let finalBytes = 0;

    for (const file of manifest.files) {
      if (controller.signal.aborted) {
        return this.fail(runtime, 'cancelled', '下载已被取消', attempts, {
          received: settledBytes,
          total: manifestTotal,
          cancelled: true,
        });
      }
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
      if (result.reused) reusedFiles += 1;
      settledBytes += result.bytes;
      finalBytes = settledBytes;
    }

    this.publish({
      runtime,
      status: 'ready',
      received: finalBytes,
      total: manifestTotal,
      dir,
      reason: null,
      message: null,
      attempts,
      retryable: false,
    });
    this.log(
      'info',
      `[runtime] ${runtime} 就绪：${dir}（清单 ${String(manifest.files.length)} 个文件，复用 ${String(reusedFiles)} 个）`,
    );
    return { ok: true, dir, files: manifest.files.length, reused: reusedFiles === manifest.files.length };
  }
}
