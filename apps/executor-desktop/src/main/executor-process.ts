import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { app, BrowserWindow } from 'electron';
import { AppConfig } from './config-store';
import { decryptToken } from './token-crypto';
import log from './logger';
import {
  buildExecutorChildEnv,
  buildUvChildEnv,
  resolveBundledUvPath as resolveBundledUvPathPure,
  resolveInterpretersDir as resolveInterpretersDirPure,
} from './uv-paths';
import { listLocalIPv4s } from './network-util';
import { augmentedPath, parsePathList } from './shell-path';
import { LineSplitter } from './child-line-splitter';
import {
  advanceHeartbeatHysteresis,
  initialHeartbeatHysteresisState,
  type HeartbeatHysteresisState,
} from './notifier-rules';
// B-1②/B-9：启动期端口探测与 executor 健康面原语（纯 Node 模块，见该文件头注）。
import {
  isPortReachable,
  probeHealthLive,
  requestExecutorShutdown,
  waitForPortFree,
} from './port-probe';
// P2-1：start/stop 的在飞互斥原语（纯模块，语义见 lifecycle-mutex.ts 头注）。
import { createLifecycleMutex } from './lifecycle-mutex';
// W31-C1：/health/admin-status 的「三态冲突 + 在线/离线意图」判定（纯函数，见该文件头注）。
import { decideAdminStatus } from './executor-health-read';

export type ExecutorStatus = 'stopped' | 'pending' | 'online' | 'offline';

type StatusChangeCallback = (status: ExecutorStatus) => void;

/** Resolve the stored token (plaintext or enc:ss: envelope) to plaintext. */
function resolveToken(config: AppConfig): string {
  try {
    return decryptToken(config.executorToken);
  } catch (err: unknown) {
    log.error(`Failed to resolve executor token: ${(err instanceof Error ? err.message : undefined) ?? err}`);
    return '';
  }
}

/**
 * 定位随客户端分发的 uv（python_task_multiversion）。
 * 决策逻辑在 `uv-paths.ts`（纯函数、可自检）；这里只注入 Electron 的运行时值。
 */
export function resolveBundledUvPath(): string | null {
  return resolveBundledUvPathPure({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userDataDir: app.getPath('userData'),
    platform: process.platform,
    existsFile: (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
  });
}

/**
 * 解释器缓存池目录（`UV_PYTHON_INSTALL_DIR`）。
 *
 * 默认落在 `userData` 而不是安装目录：Windows 上安装目录通常是
 * `Program Files`，标准用户无写权限，uv 下载解释器会直接失败；且卸载/升级
 * 不该连带删掉已下载的解释器（每版本几十 MB）。用户可用 config.uvPythonInstallDir 覆盖。
 */
export function resolveInterpretersDir(config: AppConfig): string {
  return resolveInterpretersDirPure(config.uvPythonInstallDir, app.getPath('userData'));
}

export class ExecutorProcess {
  private proc: ChildProcess | null = null;
  private stopping = false;
  private onStatusChange: StatusChangeCallback | null = null;
  /** W31-C1：冲突三态变化回调（见 setRegistrationConflictCallback 的注释）。 */
  private onRegistrationConflictChange: ((conflict: boolean | null) => void) | null = null;
  private currentStatus: ExecutorStatus = 'stopped';
  /**
   * B-1②：启动期探测到目标端口已有**健康** executor 在听时的「复用」标记。
   * 复用语义（最小实现）：跳过 spawn、仅挂健康轮询并标记 running——本会话
   * 不持有子进程句柄，退出只走 HTTP 优雅停机（见 stop() 的 attach 分支）。
   */
  private attachedExisting = false;
  /** B-13：部署成功的日志信号钩子（index.ts 接线到保留期清扫）。 */
  onDeploySwitch: (() => void) | null = null;
  /**
   * 最近一次 start() 下发给子进程的端口与共享令牌（仅主进程内存，与子进程 env
   * 同源）。stop() 的 HTTP 优雅停机通道凭此构造请求——必须用子进程**实际**拿到
   * 的值而不是当前配置：配置可能在启动后被改过但尚未重启。
   */
  private childPort: number | null = null;
  private childSharedToken = '';
  /**
   * 停机宽限上限。与 executor-node gracefulShutdown 的任务排空窗口（main.ts
   * maxWait = 30s）对齐：正常情况下子进程远早于该上限退出（drain 完成即退），
   * 超时才强杀兜底。旧值 8s 会把 executor-node 正在进行的 30s 排空拦腰截断。
   */
  private static readonly STOP_GRACE_MS = 30_000;
  /**
   * R23: admin registration/heartbeat verdict. F-2 后主判据为
   * /health/admin-status 结构化状态（applyAdminStatus）；inferStatusFromLog
   * 仅作旧内嵌 bundle（无该端点）的降级回退。为 'failed'（Register/Heartbeat
   * 失败且无成功信号）时，/health/live 存活**不得**把托盘翻回 'online'。
   */
  private adminRegistration: 'unknown' | 'registered' | 'failed' = 'unknown';

  /**
   * W31-C1：`/token` 409 慢性冲突态三态（true / false / null=未上报）。
   *
   * 与 `adminRegistration` **独立**：冲突场景里心跳是成功的（静态 token 心跳照常
   * 201），所以它既不改 online/offline，也不改注册判定——只作为一个可读事实供
   * 健康面板与托盘 tooltip 显形。判定本身在 `executor-health-read.ts` 的
   * `parseRegistrationConflict`（`'true'` 之类非 boolean 一律算未上报）。
   */
  private registrationConflict: boolean | null = null;

  /**
   * P2-1：start/stop 的在飞互斥（IPC 面此前没有，托盘路径的 B7 布尔互斥只能
   * "忽略"点击、救不了"stop 被吞"）。决策语义见 lifecycle-mutex.ts 头注：
   * 同向并发共享 promise（双击 start 只 spawn 一次）、反向并发排队（启动探测
   * 窗口期的 stop 等 start 落定后如实执行，不再被 `!this.proc` 早退分支吞掉）。
   */
  private lifecycleMutex = createLifecycleMutex();

  /**
   * NETOPT-G P1-5：离线判定的迟滞状态（连续失败计数 + 上次成功时刻）。
   * 仅在 applyAdminStatus（结构化端点主判据）里推进；见 notifier-rules.ts
   * 的 advanceHeartbeatHysteresis 注释（一天 86 次误报的修复）。
   */
  private heartbeatHysteresis: HeartbeatHysteresisState =
    initialHeartbeatHysteresisState();
  /**
   * B-12：/health/live **liveness 通道**自己的迟滞状态。旧 catch 分支一次
   * 探针失败（3s 超时窗口内的网络抖动/GC 停顿）就立刻 notifyStatus('offline')
   * ——与 NETOPT-G P1-5 修掉的"单点心跳快照误报"同型，只是换了通道。
   * 刻意不与 heartbeatHysteresis（admin 状态通道）共用同一份状态：两通道
   * 合并计数会互相掩盖（同 heartbeat.ts F-3 分通道的理由），但**口径**一致：
   * 连续 3 次失败、或距上次成功 >90s 才判离线。
   */
  private livenessHysteresis: HeartbeatHysteresisState =
    initialHeartbeatHysteresisState();
  /**
   * NETOPT-2⑦: 子进程输出按行缓冲（一个 data chunk ≠ 一行）。每次 start()
   * 重建；进程退出时 flush 冲洗残留半行。详见 child-line-splitter.ts 头注。
   */
  private stdoutSplitter = new LineSplitter((line) => this.emitChildLine(line, false));
  private stderrSplitter = new LineSplitter((line) => this.emitChildLine(line, true));

  getStatus(): ExecutorStatus {
    return this.currentStatus;
  }

  setStatusCallback(cb: StatusChangeCallback): void {
    this.onStatusChange = cb;
  }

  /** 最近一次 `/health/admin-status` 的冲突三态（null = 从未上报/端点不可用）。 */
  getRegistrationConflict(): boolean | null {
    return this.registrationConflict;
  }

  /**
   * W31-C1：冲突态变化回调（托盘 tooltip 用）。
   *
   * 刻意**不复用** `onStatusChange`：冲突出现/消失时 online/offline 往往不变
   * （409 期间心跳一直成功），复用它会让托盘要么收不到通知、要么被误当成
   * 状态切换（后者会触发离线通知）。本回调只在**值真的变了**时触发。
   */
  setRegistrationConflictCallback(cb: (conflict: boolean | null) => void): void {
    this.onRegistrationConflictChange = cb;
  }

  /**
   * TR-09：平台连通性事实源（HeartbeatMonitor）向执行器进程状态机同步。
   *
   * HeartbeatMonitor 的 admin 直达探针比本地 `/health/admin-status` 轮询更早
   * 感知「与平台断连」。此前它只更新托盘，`getStatus()`/状态页 hero 仍停在
   * online——同一时刻三个面两个事实。这里把心跳结论并入**同一条** notifyStatus：
   * `getStatus()`、`executor:status-change` 广播、托盘与通知回调一次性收敛。
   *
   * 不覆盖自身 8s 轮询兜底：本方法只是一次外部状态注入，健康轮询照常运行；
   * 后续它自己的探针成功/失败仍可纠正状态（这正是兜底的含义）。
   */
  applyHeartbeatStatus(status: 'online' | 'offline'): void {
    if (this.currentStatus !== status) this.notifyStatus(status);
  }

  private notifyStatus(status: ExecutorStatus): void {
    this.currentStatus = status;
    this.onStatusChange?.(status);
    // 广播到所有渲染进程
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('executor:status-change', status);
      }
    });
  }

  private getEntryPath(): string {
    if (app.isPackaged) {
      return path.join(process.resourcesPath, 'executor-node', 'index.js');
    }
    /*
     * 开发态指向编译产物（resources/ 与 dist/ 同级，在 app root 下）。
     *
     * 不能只用 app.getAppPath()：它返回的是**入口脚本所在目录**。用
     * `electron .` 启动时是包根，路径成立；但 Playwright `_electron.launch`
     * / 直接 `electron dist/main/index.js` 启动时它是 `dist/main`，拼出来
     * 变成 `dist/main/resources/executor-node/index.js`（不存在）——子进程
     * 秒退 `MODULE_NOT_FOUND`，向导只看到 8 秒健康检查超时，错误信息完全
     * 指不到真正原因。以 __dirname（dist/main）向上两级取包根，两种启动形态
     * 都成立；若部署布局意外变化，再回退到 app.getAppPath()。
     */
    const fromDist = path.resolve(__dirname, '..', '..', 'resources', 'executor-node', 'index.js');
    const fromAppPath = path.join(app.getAppPath(), 'resources', 'executor-node', 'index.js');
    return fs.existsSync(fromDist) ? fromDist : fromAppPath;
  }

  /**
   * P2-1：对外入口收敛到互斥层。原实现体移入 doStart——它的 `if (this.proc)`
   * 早退闸只防"已跑起来再 start"，防不了 spawn 前探测窗口（1.5s 端口探测 +
   * 最长 10s 等端口释放，此窗口 this.proc 仍为 null）内的重入与反向并发。
   */
  async start(config: AppConfig): Promise<void> {
    return this.lifecycleMutex.run('start', () => this.doStart(config));
  }

  private async doStart(config: AppConfig): Promise<void> {
    if (this.proc) {
      log.warn('ExecutorProcess.start() called but process is already running');
      return;
    }
    if (this.attachedExisting) {
      log.warn('ExecutorProcess.start() called but an existing executor is already attached');
      return;
    }
    this.stopping = false;
    this.attachedExisting = false;
    this.adminRegistration = 'unknown';
    // 记录下发给子进程的端口/令牌（stop 的 HTTP 优雅停机通道用，见字段注释）。
    this.childPort = config.executorPort;
    this.childSharedToken = resolveToken(config);
    this.notifyStatus('pending');

    // ── B-1②：启动期端口占用检测（孤儿执行器处理）──────────────────
    // 场景：主进程崩溃兜底退出/被强杀后，executor-node 子进程没有父亡联动
    // （Job Object，记录为 N-06 不做），成孤儿继续占着端口接任务；桌面重启后
    // 直接 spawn 会 EADDRINUSE——子进程秒退、只留一行日志，UI 毫无反馈。
    // spawn 前先探测，三分支：
    //   free     → 正常 spawn（下方主路径）；
    //   healthy  → 有健康的 /health/live 在听 → 按最小语义「复用」：跳过 spawn、
    //              挂健康轮询并标记 running（健康轮询会把状态翻成 online），
    //              不再制造第二个绑不上端口的子进程；
    //   occupied → 不健康（非 executor 或已僵死）：仅当 /api/shutdown（带共享
    //              令牌）被受理——即确认监听者是持同一凭据的本执行器——才请它
    //              退出并等端口释放；其余一律**不杀**（可能是用户的其它服务），
    //              置 offline 并向调用方抛错（托盘/向导/设置页各自如实呈现）。
    const startPort = config.executorPort;
    if (await isPortReachable(startPort, 1_500)) {
      if (await probeHealthLive(startPort, 3_000)) {
        log.info(
          `Port ${startPort} already served by a healthy executor; attaching without spawn (B-1 orphan reuse)`,
        );
        this.attachedExisting = true;
        this.startHealthPoll(startPort);
        return;
      }
      log.warn(
        `Port ${startPort} is occupied by a non-healthy listener; requesting our executor (shared token) to shut down`,
      );
      const accepted = await requestExecutorShutdown(startPort, this.childSharedToken, 5_000);
      if (accepted) {
        const freed = await waitForPortFree(startPort, 10_000);
        if (!freed) {
          this.notifyStatus('offline');
          throw new Error(
            `端口 ${startPort} 上的旧执行器已收到停机请求，但 10 秒内仍未释放端口，本次启动已取消`,
          );
        }
      } else {
        this.notifyStatus('offline');
        throw new Error(
          `端口 ${startPort} 已被占用，且占用者不是本执行器的健康实例（已拒绝停机请求，不会强杀未知进程）。` +
            '请确认该端口是否被其它程序占用，或先结束旧的执行器进程后再启动',
        );
      }
    }

    const entryPath = this.getEntryPath();
    log.info(`Starting executor-node from: ${entryPath}`);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      // 与子进程的全部环境契约集中在 buildExecutorChildEnv（纯函数、有自检）：
      // 那里记录了 BIND_ADDRESS / EXECUTOR_ALLOW_PRIVATE_NETWORK 两个
      // "漏了不报错、只是永远不工作"的键为什么必须存在。
      ...buildExecutorChildEnv({
        appName: config.executorName,
        port: config.executorPort,
        bindAddress: config.executorHost,
        executorHost: config.executorHost,
        executorAddressPublic: config.executorAddressPublic,
        // 「对外地址」留空 + 默认通配监听（0.0.0.0）时，用第一块真实网卡兜底，
        // 绝不能把 0.0.0.0 注册给 admin（reserved，无条件被拒，见 uv-paths 注释）。
        fallbackLanIp: listLocalIPv4s()[0] ?? '',
        // P3-1：设置页日志级别透传给 executor-node（此前 config.logLevel 是
        // 没有任何消费者的死字段）。
        logLevel: config.logLevel,
        // ARCH-33：pull 回连模式。开启后执行器主动长轮询，admin 无需反向连入
        // 本机——「公网中台 + 内网办公机」拓扑下这是唯一能通的形态。
        pullMode: config.pullMode === true,
        adminApiUrl: config.adminApiUrl,
        workDir: config.workDir,
        maxConcurrentTasks: config.maxConcurrentTasks,
        // SEC-NEW-1: config may hold the enc:ss: envelope — resolve to the real
        // secret for the child env (the only consumer that needs plaintext).
        sharedToken: resolveToken(config),
      }),
    };

    // ---- python_task_multiversion：uv 与解释器池 ----
    // 客户端执行器与 python 执行器**功能对等**：声明了 runtimeVersion 的任务
    // 同样要走 uv 的多版本解释器。这里只负责把"用哪个 uv、池放哪"告诉子进程，
    // 具体解析链与回退由 executor-node 自己决定（UV_BIN → PATH → bundled）。
    const bundledUv = resolveBundledUvPath();
    const configuredUv = (config.uvPath || '').trim();
    const uvBin = configuredUv || bundledUv || null;
    if (configuredUv) {
      // 用户显式指定优先于自带（例如内网自建 uv 分发）。
      log.info(`Using configured uv (uvPath): ${configuredUv}`);
    } else if (bundledUv) {
      log.info(`Using bundled uv: ${bundledUv}`);
    } else if (!env.UV_BIN) {
      // 不覆盖用户可能已在系统环境里设的 UV_BIN。
      log.info(
        'No bundled uv found; executor-node will fall back to PATH lookup. ' +
          'Tasks declaring a Python runtimeVersion need uv available.',
      );
    }
    const interpretersDir = resolveInterpretersDir(config);
    Object.assign(
      env,
      buildUvChildEnv({
        uvBin,
        interpretersDir,
        mirror: config.uvPythonInstallMirror,
        pypiRegistryUrl: config.pypiRegistryUrl,
        downloadTimeoutMs: config.interpreterDownloadTimeoutMs,
      }),
    );
    // 环境里已有 UV_BIN（用户系统级配置）且我们没自带/没显式指定时，
    // buildUvChildEnv 不会写 UV_BIN，此处保持原值即可（已被 ...process.env 带入）。
    log.info(`Interpreter pool dir: ${interpretersDir}`);

    // ---- macOS 登录 shell PATH 补丁（spawn 前）----
    // 从 Finder/Dock 启动的 .app 不经过用户登录 shell，拿不到 ~/.zshrc /
    // ~/.zprofile 贡献的 PATH（Homebrew/pyenv 等）——于是机器上明明装了
    // python/git，任务仍一律 command not found（与 Windows Store python 桩
    // 同一「症状类」，见 shell-path.ts 头注）。这里把登录 shell 的 PATH
    // **前置**合并进子进程 env：用户选的解释器优先于 /usr/bin 的系统桩。
    //
    // fail-open：非 darwin 直接 no-op；解析失败/超时/异常一律保持原 env。
    // PATH 补丁是「锦上添花」，绝不能让它把执行器启动阻断或拖慢。
    try {
      const mergedPath = await augmentedPath({ currentPath: env.PATH });
      if (mergedPath !== undefined) {
        // 只报「新增了几条」：完整 PATH 又长又含用户名/内网路径，不进日志。
        const added =
          parsePathList(mergedPath, process.platform).length -
          parsePathList(env.PATH ?? '', process.platform).length;
        env.PATH = mergedPath;
        log.info(
          `Applied macOS login-shell PATH to executor child env (added ${added} entries)`,
        );
      }
    } catch (err) {
      log.warn(
        `Failed to resolve login-shell PATH; continuing with inherited PATH: ${
          err instanceof Error ? err.message : err
        }`,
      );
    }

    this.proc = spawn(process.execPath, [entryPath], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // 4-4（audit-r4）：桌面端任务进程不让抢占 UI——Windows 下调低子进程
    // 优先级为 BelowNormal（无 Linux niceness 等价物；POSIX 保持默认，避免
    // 在生产 Linux 上误伤任务吞吐）。best-effort：失败不阻断启动。
    // NETOPT-2⑧: 此前为这一条调用一次性 spawn powershell——每次启动执行器都
    // 拉起一个 PowerShell 进程（冷启动数百 ms～秒级 CPU + 一闪而过的黑窗风险）。
    // 改用 Node 内建 os.setPriority（Node ≥10.14）：同步、零进程开销、跨版本
    // 稳定。失败（如被组策略/安全软件限制）仅 warn，不阻断启动。
    if (process.platform === 'win32' && this.proc.pid !== undefined) {
      try {
        os.setPriority(this.proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch (err) {
        log.warn(
          `Failed to set executor priority to BelowNormal: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    // Start health-polling as primary online/offline signal
    this.startHealthPoll(config.executorPort);

    // NETOPT-2⑦: data 回调只做按行缓冲拆分——此前每个 chunk 直送
    // handleChildOutput，多行 chunk / 跨块半行都会让合法 JSON 行进不了
    // 结构化通道（详见 child-line-splitter.ts 头注）。
    this.proc.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutSplitter.feed(chunk.toString('utf-8'));
    });

    this.proc.stderr?.on('data', (chunk: Buffer) => {
      this.stderrSplitter.feed(chunk.toString('utf-8'));
    });

    this.proc.on('exit', (code, signal) => {
      log.info(`Executor exited: code=${code} signal=${signal}`);
      // NETOPT-2⑦: 退出时冲洗残留半行（不以换行结束的最后一行也算一行）。
      this.stdoutSplitter.flush();
      this.stderrSplitter.flush();
      this.proc = null;
      this.stopHealthPoll();
      if (!this.stopping) {
        this.notifyStatus('offline');
      } else {
        this.notifyStatus('stopped');
      }
    });

    this.proc.on('error', (err) => {
      log.error(`Failed to start executor: ${err instanceof Error ? err.message : String(err)}`);
      this.proc = null;
      this.stopHealthPoll();
      this.notifyStatus('offline');
    });
  }

  /** P2-1：对外入口收敛到互斥层（同 start；语义见 lifecycle-mutex.ts 头注）。 */
  async stop(): Promise<void> {
    return this.lifecycleMutex.run('stop', () => this.doStop());
  }

  private async doStop(): Promise<void> {
    if (!this.proc) {
      // B-1②：无子进程句柄——可能是 attach 模式（复用了既有监听者），也可能
      // 本就没启动过。attach 模式下没有 kill 句柄，唯一停机通道是 HTTP 优雅
      // 停机：只有持同一共享令牌的本执行器才会受理；外部进程拒绝时我们无法
      // （也不该）强杀。
      this.stopHealthPoll();
      if (this.attachedExisting) {
        const accepted = await this.requestGracefulHttpShutdown();
        if (accepted && this.childPort) {
          this.attachedExisting = false;
          await waitForPortFree(this.childPort, 10_000);
        } else if (!accepted) {
          // P3-4：优雅停机被拒（未配置共享令牌 / 401 / 超时——执行器可能持
          // 轮换前的旧令牌）或通道不可用。旧实现在此仍置 stopped 并解除关联
          // ——「已停止」是谎话：进程还活着、端口还被占着，且 isRunning() 翻
          // false 后用户连重试停止的入口都没了。这里如实保持 attached 与当前
          // 状态（online）：状态不翻、停止按钮还在，用户可重试或手工清理孤儿。
          // 说明：executor-node 的 /health 载荷不含 pid 字段（routes/health.ts），
          // 无法在日志里附 pid，仅如实上报端口与原因。
          log.warn(
            'Graceful shutdown of the attached executor was not accepted ' +
              '(no shared token configured, refused, or timed out — the executor may hold a pre-rotation token). ' +
              `It is still running and occupying port ${this.childPort ?? '?'}; ` +
              'status is kept as-is instead of reporting stopped. Retry stop or remove the orphan process manually.',
          );
          return;
        }
      }
      this.childPort = null;
      this.childSharedToken = '';
      this.notifyStatus('stopped');
      return;
    }
    this.stopping = true;
    // NETOPT-D P3-3: drain 期（上限 30s）health poll 仍跑会把 pending 翻回
    // online（/health/live 恒 200）——观感闪烁；先停 poll，代际守卫清在飞请求。
    this.stopHealthPoll();
    this.notifyStatus('pending');

    return new Promise((resolve) => {
      const proc = this.proc!;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.proc = null;
        this.notifyStatus('stopped');
        resolve();
      };
      const timer = setTimeout(() => {
        log.warn(
          `Graceful shutdown timeout (${ExecutorProcess.STOP_GRACE_MS / 1000}s), force-killing`,
        );
        this.forceKillTree(proc);
        finish();
      }, ExecutorProcess.STOP_GRACE_MS);

      proc.once('exit', finish);

      // 三平台统一的停机序：先请 executor-node 的 HTTP 关停端点（子进程收到后
      // 跑与 SIGTERM 完全相同的 gracefulShutdown：30s 排空任务 → 停回调线程 →
      // flushLogs → notifyOffline），成功则等它自行退出。
      // 端点不可用（无令牌 / 被拒 / 超时）时回落旧路径：win32 直接树杀——
      // ELECTRON_RUN_AS_NODE 子进程在 Windows 收不到可用的 SIGTERM（proc.kill
      // 等价 TerminateProcess，graceful 链根本不会跑），强杀是唯一兜底；
      // POSIX 的 SIGTERM 仍走既有 graceful 链，语义与 HTTP 端点一致。
      void this.requestGracefulHttpShutdown().then((gracefulAccepted) => {
        if (settled) return; // 子进程已退出（exit 事件先行）
        if (gracefulAccepted) {
          log.info('Graceful shutdown accepted by executor; waiting for drain');
          return;
        }
        log.warn('HTTP graceful shutdown unavailable; falling back to signal/kill');
        if (process.platform === 'win32') {
          this.forceKillTree(proc);
        } else {
          proc.kill('SIGTERM');
        }
      });
    });
  }

  /**
   * 请求 executor-node 的 POST /api/shutdown（仅本机可达 + 共享令牌鉴权，与
   * /api/* 同一凭据源）。子进程应答 2xx 即视为已受理并开始优雅停机。
   *
   * 为什么必须走 HTTP：Windows 下子进程经 ELECTRON_RUN_AS_NODE 启动，任务栏
   * 无控制台、信号不可达——taskkill /F 只会立刻整树强杀，executor-node 的
   * gracefulShutdown（排空回调 → flushLogs → notifyOffline）全被跳过，内存态
   * 回调队列里的任务终态随之丢失，中台任务永久卡 running。HTTP 是该形态下唯一
   * 能携带"优雅停机"语义的通道。
   *
   * 返回 false = 通道不可用（未配置令牌 / 非 2xx / 连接失败 / 超时），调用方
   * 回落信号/强杀路径。绝不让该请求阻塞停机：3s 超时，失败立即回落。
   */
  private requestGracefulHttpShutdown(): Promise<boolean> {
    const port = this.childPort;
    const token = this.childSharedToken;
    if (!port || !Number.isFinite(port) || !token) {
      // 未配置共享令牌时 executor-node 的 /api/* fail-closed（503），请求必然
      // 被拒——不必发起，直接回落。
      return Promise.resolve(false);
    }
    // B-1②：与启动期端口占用处理共用同一原语（port-probe.requestExecutorShutdown），
    // 端点/鉴权/超时语义单一来源，避免两份 HTTP 拼装各自漂移。拒绝/不可达的
    // 具体原因由 stop() 的 "HTTP graceful shutdown unavailable" 统一落日志。
    return requestExecutorShutdown(port, token, 3_000);
  }

  /** win32: kill the executor and every descendant process tree. */
  private forceKillTree(proc: ChildProcess): void {
    if (process.platform === 'win32' && proc.pid !== undefined) {
      try {
        spawn('taskkill', ['/T', '/F', '/PID', String(proc.pid)], { stdio: 'ignore' });
      } catch (_) {
        proc.kill('SIGKILL');
      }
    } else {
      try {
        proc.kill('SIGKILL');
      } catch (_) {
        /* already dead */
      }
    }
  }

  isRunning(): boolean {
    // B-1②：attach 模式没有子进程句柄，但对用户语义就是"执行器在运行"
    // （托盘/状态页据此显示停止按钮，config:save 的重启协商也应覆盖它）。
    if (this.attachedExisting) return true;
    return this.proc !== null && this.proc.exitCode === null;
  }

  private healthPollTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * 首次 3s 延迟检查的句柄。此前该 setTimeout 未保存句柄，stopHealthPoll()
   * 只能清掉 interval——若在启动后 3s 内停止执行器（或进程立即崩溃），
   * 这一次 check 仍会触发，对已停止/已被新实例占用的端口发出探测请求，
   * 并把状态回写成 online/offline（覆盖正确的 stopped）。故与 interval
   * 一并纳入 stopHealthPoll 统一取消。
   */
  private healthPollFirstTimer: ReturnType<typeof setTimeout> | null = null;
  /** 代际计数：stop 后仍在飞的 check 回调凭此丢弃过期结果。 */
  private healthPollGen = 0;

  /**
   * F-2（中台↔执行器深度审查）：/health/admin-status 的结构化状态（语义解析）。
   *
   * 判据契约（与 executor-node routes/health.ts 的端点注释一一对应）：
   * - `heartbeatStatus === 'ok'`（或等价地 registration==='registered'）→ 在线；
   * - `heartbeatStatus === 'failed'` 或 `registration === 'failed'` → 离线；
   * - `unknown` / 端点不可用 / 字段缺失（旧 bundle）→ **维持现状，不降级**
   *   （启动早期从未成功过心跳是正常态，不得据此把托盘打回 offline）。
   *
   * 旧实现只靠日志文本匹配（inferStatusFromLog），executor-node 侧日志文案
   * 一经 i18n/重构即静默失效——托盘显示「在线」但执行器实际已离线。结构化
   * 端点优先；日志推断保留为旧内嵌 bundle 的降级回退（双通道互为保险）。
   */
  private applyAdminStatus(
    data:
      | {
          registration?: string;
          heartbeatStatus?: string;
          lastHeartbeatTime?: string | null;
          adminApiReachable?: boolean | null;
          /** W31-C1：`/token` 409 慢性冲突自报（三态：true/false/键缺席=未上报）。 */
          registrationConflict?: boolean;
        }
      | undefined
      | null,
  ): void {
    // W31-C1：把「载荷形状 → 判定意图」抽成纯函数（executor-health-read.ts 的
    // decideAdminStatus），本方法只保留**迟滞状态推进**。抽出的动机是让
    // 「冲突三态 × heartbeatStatus」九格能在裸 Node 下逐格断言——此前这段判定
    // 埋在 Electron 类里，只能靠读代码相信它。判据本身**逐字未变**：
    //   ok → online；failed / registration==='failed' → failed；其余 → 维持现状。
    const decision = decideAdminStatus(data);
    if (!decision) return;

    // 冲突三态**先落盘**：三个分支都会 return，放到分支里会漏掉「心跳 ok 但冲突中」
    // 这一格——而那正是 409 的真实形态（心跳成功、令牌取不到）。
    this.applyRegistrationConflict(decision.conflict);

    // NETOPT-G P1-5（离线误报迟滞）：`heartbeatStatus` 是**最近一次**心跳的
    // 结果，一次瞬时抖动（跨境链路上 `socket hang up` / TLS 握手中断，生产
    // 实测占 4.5%）就会是 'failed'。旧实现据此**立刻**判离线并弹系统通知，
    // 而中台真实判死阈值是 90s——一天 86 次"离线"里 72 次是这种误报。
    //
    // 现在把单点快照升级为带迟滞的判定：连续失败 3 次、或距上次成功 >90s
    // （与中台 heartbeatInterval×3 同源）才判离线；成功立即判在线。
    if (decision.verdict === 'online') {
      this.adminRegistration = 'registered';
      const ev = advanceHeartbeatHysteresis(
        this.heartbeatHysteresis,
        'ok',
        Date.now(),
      );
      this.heartbeatHysteresis = ev.state;
      if (this.currentStatus !== 'online') {
        this.notifyStatus('online');
      }
      return;
    }

    if (decision.verdict === 'failed') {
      const ev = advanceHeartbeatHysteresis(
        this.heartbeatHysteresis,
        'failed',
        Date.now(),
      );
      this.heartbeatHysteresis = ev.state;
      // 迟滞未达阈值：**不**改状态（维持在线），避免单次抖动误报。
      // registration === 'failed' 单独出现时仍走同一迟滞（它同样是"某一次"
      // 判定的产物），但计数器不因重复轮询而重复累加——每轮 8s 一次，3 轮
      // 约 24s，远快于中台 90s 判死，不会掩盖真实掉线。
      if (!ev.offline) return;
      this.adminRegistration = 'failed';
      if (this.currentStatus !== 'offline') {
        this.notifyStatus('offline');
      }
      return;
    }
    // 'unknown' / 字段缺失 → 维持现状（不降级、不越权断言在线）。
  }

  /**
   * W31-C1：冲突三态落盘 + 变化通知。
   *
   * null（未上报）会**覆盖**上一轮的 true/false：旧 bundle 恒缺席该键 ⇒ 恒 null ⇒
   * 面板显示「未上报」，那正是我们要表达的事实；保留旧值反而会把「执行器被换成
   * 旧版/端点消失」这件事藏起来。`decideAdminStatus` 对非对象载荷返回 null，
   * 所以「探测整个失败」这种噪声不会把已知状态冲掉。
   */
  private applyRegistrationConflict(conflict: boolean | null): void {
    if (this.registrationConflict === conflict) return;
    this.registrationConflict = conflict;
    this.onRegistrationConflictChange?.(conflict);
  }

  /**
   * 探测本地执行器的 /health/admin-status（结构化 admin 连通性视图）。
   * 成功解析出有效形状时返回数据；端点 404（旧 bundle）或任何失败返回 null，
   * 由调用方回退到日志推断通道。
   */
  private fetchAdminStatus(
    port: number,
  ): Promise<{
    registration?: string;
    heartbeatStatus?: string;
    lastHeartbeatTime?: string | null;
    adminApiReachable?: boolean | null;
    /** W31-C1：node 与 python 的 /health/admin-status 都恒发该键；旧 bundle 缺席 = 未上报。 */
    registrationConflict?: boolean;
  } | null> {
    return new Promise((resolve) => {
      const httpMod = require('http') as typeof import('http');
      const req = httpMod.get(
        { hostname: '127.0.0.1', port, path: '/health/admin-status', timeout: 3000 },
        (res) => {
          res.resume();
          if (!res.statusCode || res.statusCode >= 400) {
            resolve(null);
            return;
          }
          let raw = '';
          res.on('data', (c: Buffer) => {
            raw += c.toString();
          });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(raw) as Record<string, unknown>;
              resolve(
                typeof parsed === 'object' && parsed !== null
                  ? (parsed as {
                      registration?: string;
                      heartbeatStatus?: string;
                      lastHeartbeatTime?: string | null;
                      adminApiReachable?: boolean | null;
                      registrationConflict?: boolean;
                    })
                  : null,
              );
            } catch {
              resolve(null);
            }
          });
        },
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
    });
  }

  /**
   * Start polling executor-node's /health/live endpoint. This is a
   * liveness signal only: R23 — a passing poll must not override a known
   * admin-registration failure (see adminRegistration / applyAdminStatus).
   * F-2: 每轮同时拉取 /health/admin-status 结构化状态并优先采用。
   */
  private startHealthPoll(port: number): void {
    this.stopHealthPoll();
    const gen = ++this.healthPollGen;
    // B-12：每次 start 都是一轮新的 liveness 监控——上一次 start 留下的失败
    // 计数/成功锚点不得带入（与 stopHealthPoll 的代际清场同语义）。
    this.livenessHysteresis = initialHeartbeatHysteresisState();
    // Poll every 8 seconds; first check after 3s to allow executor to start
    let firstCheck = true;
    const check = async () => {
      // 代际守卫：stop 之后（或已被新一次 start 取代）的在飞请求必须丢弃，
      // 否则会在执行器已停止后把状态改回 online/offline。
      if (gen !== this.healthPollGen) return;
      try {
        // F-2: 结构化 admin 状态优先（端点 404/超时 → null → 回退日志推断）
        const adminStatus = await this.fetchAdminStatus(port);
        if (gen !== this.healthPollGen) return;
        this.applyAdminStatus(adminStatus);

        const http = require('http') as typeof import('http');
        await new Promise<void>((resolve, reject) => {
          const req = http.get(
            { hostname: '127.0.0.1', port, path: '/health/live', timeout: 3000 },
            (res) => {
              res.resume();
              // R177：此前写成三元**当语句**用（丢弃返回值）⇒ eslint 的
              // `no-unused-expressions` 报错。改成 if/else：语义完全相同，且可读性更好。
              if (res.statusCode && res.statusCode < 400) resolve();
              else reject(new Error(`HTTP ${res.statusCode}`));
            },
          );
          req.on('error', reject);
          req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        });
        if (gen !== this.healthPollGen) return;
        // B-12：liveness 成功即清零该通道失败计数（与 admin 通道的 applyAdminStatus
        // 成功路径同口径——迟滞状态必须能在恢复时自愈，否则一次成功前的旧失败
        // 会一直累积到下一轮抖动误判）。
        const ok = advanceHeartbeatHysteresis(this.livenessHysteresis, 'ok', Date.now());
        this.livenessHysteresis = ok.state;
        if (this.adminRegistration === 'failed') {
          // Process alive but admin registration/heartbeat is failing: the
          // tray must show offline until a success signal clears the flag.
          if (this.currentStatus !== 'offline') {
            this.notifyStatus('offline');
          }
        } else if (this.currentStatus !== 'online') {
          this.notifyStatus('online');
        }
      } catch {
        if (gen !== this.healthPollGen) return;
        // B-12：liveness 失败走与 admin 状态同一口径的迟滞（连续 3 次失败、
        // 或距上次成功 >90s 才判离线），不再"一次探针失败立刻 offline"。
        // 启动宽限（firstCheck）与"仅从 online/pending 翻转"的原语义保留。
        const ev = advanceHeartbeatHysteresis(this.livenessHysteresis, 'failed', Date.now());
        this.livenessHysteresis = ev.state;
        if (
          !firstCheck &&
          ev.offline &&
          (this.currentStatus === 'online' || this.currentStatus === 'pending')
        ) {
          this.notifyStatus('offline');
        }
      }
      firstCheck = false;
    };
    // First check after 3s to allow the executor to bind its port
    this.healthPollFirstTimer = setTimeout(check, 3000);
    this.healthPollTimer = setInterval(check, 8000);
  }

  private stopHealthPoll(): void {
    // 递增代际，令所有在飞/待发的 check 回调立即失效
    this.healthPollGen++;
    if (this.healthPollFirstTimer) {
      clearTimeout(this.healthPollFirstTimer);
      this.healthPollFirstTimer = null;
    }
    if (this.healthPollTimer) {
      clearInterval(this.healthPollTimer);
      this.healthPollTimer = null;
    }
  }

  /**
   * B-2：休眠唤醒后的迟滞锚点重置（与 HeartbeatMonitor.resetForResume 同期
   * 由 index.ts 的 powerMonitor('resume') 调用）。
   *
   * applyAdminStatus（admin 状态通道）与 startHealthPoll 的 catch 分支
   * （liveness 通道）都锚在 lastSuccessAt 上——机器休眠数小时后，旧锚点让
   * 唤醒首轮失败立即满足 silentTooLong(>90s) 而误判离线。重置为「未判定」
   * 态后，首轮失败只推进计数、不判死（见 notifier-rules 的判定口径）。
   */
  resetHysteresisForResume(): void {
    this.heartbeatHysteresis = initialHeartbeatHysteresisState();
    this.livenessHysteresis = initialHeartbeatHysteresisState();
  }

  /**
   * Infer admin connectivity from executor-node log lines and record it in
   * `adminRegistration`. F-2: 结构化 /health/admin-status 端点已是主判据；
   * 本方法降级为旧 bundle 的**回退通道**（端点 404/不可用时的兜底），日志
   * 文案演进不再承担状态判定的唯一职责。语义保持：'online' 由 admin 面
   * 心跳结果决定，而非本地 liveness 单独决定。
   */
  private inferStatusFromLog(line: string): void {
    // Registration/heartbeat success confirms admin connectivity beyond just liveness
    if (line.includes('Registered to admin-api') || line.includes('Heartbeat succeeded')) {
      this.adminRegistration = 'registered';
      // NETOPT-G P1-5：与结构化路径共用同一迟滞状态（两条通道互斥——结构化
      // 端点可用时不走这里），成功即清零。
      const ok = advanceHeartbeatHysteresis(this.heartbeatHysteresis, 'ok', Date.now());
      this.heartbeatHysteresis = ok.state;
      if (this.currentStatus !== 'online') {
        this.notifyStatus('online');
      }
      return;
    }
    // Registration/heartbeat failure: process alive but admin unreachable
    if (line.includes('Register failed') || line.includes('Heartbeat failed')) {
      const ev = advanceHeartbeatHysteresis(
        this.heartbeatHysteresis,
        'failed',
        Date.now(),
      );
      this.heartbeatHysteresis = ev.state;
      // 同一迟滞口径：单次失败不再立刻判离线（旧实现在此处一次即报，
      // 生产一天 86 次误报的主因之一）。未达阈值维持现状。
      if (!ev.offline) return;
      this.adminRegistration = 'failed';
      if (this.currentStatus === 'online' || this.currentStatus === 'pending') {
        this.notifyStatus('offline');
      }
    }
  }

  private broadcastLog(line: string): void {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('executor:log-line', line);
      }
    });
  }

  /**
   * NETOPT-2⑦: 单行交付点（LineSplitter 的回调）。日志格式与旧实现逐字一致
   * （stdout → log.info `[executor] …`，stderr → log.warn `[executor:err] …`），
   * 差别只在「按行」而非「按 chunk」。
   */
  private emitChildLine(line: string, isErr: boolean): void {
    if (isErr) {
      log.warn(`[executor:err] ${line.trim()}`);
    } else {
      log.info(`[executor] ${line.trim()}`);
    }
    this.handleChildOutput(line);
    // B-13：`[deploy] Current release for <app> now points to <key>` 是执行器
    // 部署成功的日志信号（与 app-name-recovery 采集的是同一行）——桌面端没有
    // 部署事件的直连通道，借这条日志触发保留期清扫（钩子由 index.ts 接线，
    // sweep 自身有在飞守卫，重复行无害）。
    if (!isErr && line.includes('now points to')) {
      try {
        this.onDeploySwitch?.();
      } catch {
        /* 清扫钩子绝不影响日志/状态主链 */
      }
    }
  }

  /**
   * 6-1（audit-r4）：结构化解析子进程输出。
   *
   * executor-node 在 LOG_FORMAT=json 下输出单行 JSON 日志（logger.ts 的
   * json 格式：timestamp/level/message + 元字段 + traceId）。
   * 文本推断（inferStatusFromLog）不受影响。
   *
   * B-6（审计三轮）：此前这里还会对 JSON 行**额外广播** `executor:log-structured`
   * 到所有窗口——但 preload 从未暴露该通道、渲染层零消费，是纯耗 CPU/带宽的
   * 死通道（每行日志一次 JSON.parse + 一次 webContents.send）。渲染层日志面
   * （StatusWindow 的 normalizeLogLine）已从文本行解析出级别并精确着色，存在
   * 等价数据源，故按"渲染已有等价日志源则删广播"的最小处置直接删除。
   */
  private handleChildOutput(line: string): void {
    const trimmed = line.trim();
    if (trimmed) {
      this.broadcastLog(line);
      this.inferStatusFromLog(line);
    }
  }
}
