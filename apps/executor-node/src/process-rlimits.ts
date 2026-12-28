/**
 * L-3：任务子进程 POSIX 硬资源上限（对齐 executor-python sandbox.py 的
 * RLIMIT_NOFILE / RLIMIT_CPU）。
 *
 * Node 的 `child_process.spawn` **没有** preexec_fn / onPrepare / script 选项
 * （已核对 @types/node 24 的 SpawnOptions：只有 detached/shell/env/...），因此
 * fork 后、exec 前这一步无法从 V8 直接施加 rlimit。零原生依赖的等效做法是把
 * 任务命令包一层 `/bin/sh -c 'ulimit …; exec "$0" "$@"'`：
 *
 *   - `ulimit -n NOFILE` → RLIMIT_NOFILE（软/硬同值）；
 *   - `ulimit -t CPU`    → RLIMIT_CPU（**本进程含其全部线程**累计的 CPU 秒，
 *     任务超时的第二道保险；口径见下方「发现 6」——按可并行度放宽，绝不早于
 *     墙钟触发）；
 *   - `ulimit -f FSIZE`  → RLIMIT_FSIZE（512 字节块；A10 与 python
 *     task_fsize_limit_mb 口径对齐，默认不设，TASK_FSIZE_LIMIT_MB 可调）；
 *   - `exec "$0" "$@"`  在 sh 内 exec 成任务本体——**pid 不变**（仍是 detached
 *     建立的进程组组长），killProcessTree 的 `-pid` 组杀语义不受影响；
 *   - 所有任务参数经位置参数 `$@` 透传，**没有任何任务字符串被拼进 shell
 *     脚本本身**——与 runProcess 的 argv 数组纪律一致，不引入命令注入面。
 *
 * 平台守卫：Windows 无 ulimit 原语，直接原样返回 argv 并在首个任务记一行日志
 * （开发机不崩；生产跑在 Linux 容器）。bwrap 沙箱 argv 也在本函数之外包装，
 * 本函数拿到的已是最终 argv——ulimit 沿 sh → bwrap → 任务树继承，逐层生效。
 */
import { config } from './config';
import { logger } from './logger';

export interface RlimitWrappedArgv {
  cmd: string;
  args: string[];
}

// win32 无 ulimit：每个任务都打一行会刷屏，只在首个任务子进程记一次。
let win32Noted = false;

// ---------------------------------------------------------------------------
// 发现 6（审计 2026-12-01 / executor-runtime）：RLIMIT_CPU 与墙钟口径对齐
//
// 缺陷：旧口径 `cpu = ceil(wallTimeout) + 60` 把 RLIMIT_CPU 当成了墙钟秒。但
// RLIMIT_CPU 计的是**本进程自身（含其全部线程）**累计消耗的 CPU 秒，不是墙钟秒：
// 一个进程在 P 核上真并行跑 1 秒墙钟 = P 秒 CPU。于是 4 路线程并行的 CPU-bound
// 任务在 (300+60)/4 ≈ **90s 墙钟**就烧完 360 CPU 秒被内核 SIGKILL，而墙钟预算
// 还有 210s。误杀还带偏归因：describeProcessExit 把 SIGKILL 解释成「OOM / 超时
// 树杀」，日志里一行「CPU 配额用尽」都没有。并行度越高，误杀越早。
//
// 【实测】node worker_threads ×4 忙等，墙钟 30s：旧口径 ulimit -t 30 → 7.5s 被杀
// （正好 30/4），新口径 180 → 活到 30s 墙钟。
//
// 口径澄清（同一次实测，与审计原文不同、以实测为准）：RLIMIT_CPU **不**包含已
// wait 的子进程 CPU——/proc/<pid>/stat 的 cutime/cstime 会涨，但内核的 CPU 定时器
// 只在本进程 utime+stime 上触发。实测：4 路 fork/exec 子进程累计烧到 78 CPU 秒，
// 父进程 ulimit -t 40 仍活到墙钟。因此受影响的形态是**单进程多线程真并行**
// （node worker_threads / OpenMP / JVM / native 线程池）；python 纯线程受 GIL
// 限制在 ~1×，不被放大；make -j4 这类 fork/exec 并行里每个子进程各自继承同一
// 上限，也不被并行度放大。三者在新公式下都更安全（放宽只减少误杀）。
//
// 新口径（两侧统一，python 见 sandbox.py 的同名常量）：
//
//   cpuLimit = ceil(wallTimeoutSec) × CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS
//
// 即「墙钟窗口内 P 路并行能烧掉的累计 CPU 秒」+ 余量。契约是**CPU 上限不早于
// 墙钟超时触发**：墙钟 kill（runProcess 的 setTimeout + killProcessTree 进程组
// 杀）永远是第一顺位，RLIMIT_CPU 退回它本来的定位——「墙钟定时器失效」时的
// 第二道保险。
//
// 默认 CPU_CONCURRENCY_ALLOWANCE = 4 的推导：
//   * 4 是被审计误杀案例的目标并行度（旧口径下 4 路 ≈ 90s 被杀，正好是
//     (300 + 60) / 4），取它即「把案例里的并行度完整覆盖」；
//   * 取更大的值（如 16）会让单进程失控任务的天花板从 1260s 涨到 4860s，
//     RLIMIT_CPU 作为保险的价值随之稀释；4 是「覆盖典型并行」与「保险仍有牙齿」
//     之间的折中，且低于本仓库默认 MAX_CONCURRENT_TASKS=10 的单任务并行预期；
//   * 超出 4 路的任务（make -j16）仍可能撞到 —— 用 env 抬系数即可，属显式取舍。
//
// 默认 CPU_LIMIT_MARGIN_SECONDS = 60 的推导：覆盖 sh → (bwrap) → 任务的引导
// fork/exec、进程树收尾（子进程被 wait 之前的 CPU 记账延迟）、ceil 取整误差，
// 以及墙钟定时器与内核记账之间的抖动。旧口径的 +60 宽限语义原样保留。
//
// 默认值下的量级：TASK_TIMEOUT_SECONDS=300 → 1260 CPU 秒（旧口径 360）。
// 单核忙等任务在 300s 墙钟内最多烧 300 CPU 秒，撞不到 1260 —— 它照旧由墙钟
// kill 收尾；1260 只在「墙钟定时器失效 + 多进程」时才成为真正的天花板。
//
// 取舍（为什么不选「多进程任务不施加 RLIMIT_CPU」那条路）：判「是不是多线程/
// 多进程任务」需要运行期采进程树，而 ulimit 必须在 exec 前一次性写入；静态信息
// （argv 里有没有 -j/-n）既不可靠，又会把 `npm run build` / JVM / OpenMP 这类
// 隐式并行漏掉。放宽系数是唯一不需要猜的形态。
//
// 代价与兜底（放宽 RLIMIT 后宿主被 CPU 打满怎么办）：单进程失控任务可用的 CPU
// 秒从 360 涨到 1260，仍是有界值，且下列四道兜底都在 RLIMIT_CPU 之外：
//   ① 墙钟 kill 永远是第一顺位（runProcess 的 setTimeout + killProcessTree 组杀，
//      本改动未触碰该路径）；
//   ② 容器 cgroup cpu 配额（docker-compose.yml 给执行器 `cpus: '1.0'`，
//      staging 0.5）——真把宿主打满的那层天花板在编排侧，不在 ulimit；
//   ③ 内存看门狗（memory-watchdog.ts）覆盖 OOM 面，CPU 型任务撞不到；
//   ④ 需要更硬的天花板时显式配 TASK_CPU_LIMIT_SECONDS（逃生舱，优先级最高）。
// ---------------------------------------------------------------------------

/** 并发系数：CPU 上限 = 墙钟 × 本系数 + 余量（默认 4，推导见上）。 */
export const CPU_CONCURRENCY_ALLOWANCE = 4;

/** 余量（秒）：覆盖引导/收尾/取整/记账抖动（默认 60，推导见上）。 */
export const CPU_LIMIT_MARGIN_SECONDS = 60;

/** 并发系数的 env 旋钮（与 python sandbox.py 同名，运维只记一套名字）。 */
export const CPU_CONCURRENCY_ALLOWANCE_ENV = 'TASK_CPU_CONCURRENCY_ALLOWANCE';

/** 余量的 env 旋钮（与 python sandbox.py 同名）。 */
export const CPU_LIMIT_MARGIN_ENV = 'TASK_CPU_LIMIT_MARGIN_SECONDS';

export interface CpuLimitOptions {
  /** 覆盖并发系数（默认读 env → 常量）。 */
  concurrencyAllowance?: number;
  /** 覆盖余量秒数（默认读 env → 常量）。 */
  marginSeconds?: number;
}

function readNonNegativeIntEnv(name: string, fallback: number, min: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    logger.warn(
      `[${name}] 非法值 "${raw}"（期望 >= ${min} 的整数）——回落默认 ${fallback}`,
    );
    return fallback;
  }
  return parsed;
}

/** 并发系数（env TASK_CPU_CONCURRENCY_ALLOWANCE，下限 1：0 会立即打死任务）。 */
export function resolveCpuConcurrencyAllowance(): number {
  return readNonNegativeIntEnv(CPU_CONCURRENCY_ALLOWANCE_ENV, CPU_CONCURRENCY_ALLOWANCE, 1);
}

/** 余量秒数（env TASK_CPU_LIMIT_MARGIN_SECONDS，下限 0）。 */
export function resolveCpuLimitMarginSeconds(): number {
  return readNonNegativeIntEnv(CPU_LIMIT_MARGIN_ENV, CPU_LIMIT_MARGIN_SECONDS, 0);
}

/**
 * 由墙钟超时推导 RLIMIT_CPU 上限（秒）。返回 0 = 不施加 CPU 上限。
 *
 * 不变量：返回值 >= ceil(timeoutSec) × 并发系数，即**在 <= 该并发度的并行负载下
 * 永不在墙钟超时之前触发**。timeoutSec <= 0 / 非有限值（不限时任务）→ 0，保持
 * 既有语义「没有墙钟预算就没有 CPU 预算」。
 */
export function deriveCpuLimitSeconds(
  timeoutSec: number,
  opts: CpuLimitOptions = {},
): number {
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) return 0;
  const allowance = opts.concurrencyAllowance ?? resolveCpuConcurrencyAllowance();
  const margin = opts.marginSeconds ?? resolveCpuLimitMarginSeconds();
  // 并发系数下限 1：调用方显式传 0/负数时按「串行」处理，绝不产出 < 墙钟的上限
  const effectiveAllowance = Number.isFinite(allowance) && allowance >= 1 ? allowance : 1;
  const effectiveMargin = Number.isFinite(margin) && margin >= 0 ? margin : 0;
  return Math.ceil(timeoutSec) * effectiveAllowance + effectiveMargin;
}

/**
 * P2-6（本轮审计）：prepare 阶段子进程（git/npm/uv/pip）的 ulimit 语句表。
 *
 * prepare 的 git/npm/uv 此前完全在资源限制之外——恶意包的 install 脚本可无
 * 约束地耗尽 fd / CPU / 写满盘（审计 P2-6）。run-command.ts 在 spawn 前调本
 * 函数拼 sh 包装（与 applyTaskRlimits 同形态）。与任务侧的差异：prepare 没有
 * 逐任务的 timeoutSec 语境（clone/install 自带 30–300s 阶段超时），CPU 上限
 * 仅在显式配置 TASK_CPU_LIMIT_SECONDS>0 时施加，**不做** deriveCpuLimitSeconds
 * 那种按墙钟推导的回落——否则一个 300s 的 npm install 会被 ulimit -t 拦腰截断
 * （回归风险大于收益，NOFILE/FSIZE 才是本次的防护目标）。
 *
 * 返回空数组 = 该部署未配置任何上限（保持原 argv，零开销）。
 */
/** Visible stderr warning marker emitted when a POSIX `ulimit` call fails (parity with python launcher). */
export const RLIMIT_WARN_MARKER = 'AUTOCF_RLIMIT_WARN';

function formatRlimitStatement(
  flag: '-n' | '-t' | '-f',
  value: number,
  label: string,
): string {
  // Best-effort non-blocking cap: on success `ulimit <flag> <value>` emits
  // nothing; on failure (e.g. host hard limit lower than requested), emit a
  // visible AUTOCF_RLIMIT_WARN line to stderr instead of silently discarding
  // via `>/dev/null 2>&1`, then continue to `exec` the task.
  return `ulimit ${flag} ${value} || echo "${RLIMIT_WARN_MARKER}: ulimit ${flag} ${value} (${label}) failed" >&2`;
}

export function buildPrepareRlimitStatements(): string[] {
  if (process.platform === 'win32') return [];
  const statements: string[] = [];
  const nofile = config.taskNofileLimit;
  if (nofile > 0) {
    statements.push(formatRlimitStatement('-n', nofile, 'RLIMIT_NOFILE'));
  }
  const cpu = config.taskCpuLimitSeconds;
  if (cpu > 0) {
    statements.push(formatRlimitStatement('-t', cpu, 'RLIMIT_CPU'));
  }
  const fsizeMb = config.taskFsizeLimitMb;
  if (fsizeMb > 0) {
    statements.push(formatRlimitStatement('-f', fsizeMb * 2048, 'RLIMIT_FSIZE'));
  }
  return statements;
}

/**
 * 在 POSIX 上把 `cmd/args` 包一层施加 ulimit 的 sh 包装；不设任何上限或在
 * win32 上原样返回。
 *
 * @param cmd        最终任务命令（bwrap 包装后）
 * @param args       最终任务参数（bwrap 包装后）
 * @param timeoutSec 任务超时秒（墙钟）——CPU 上限未显式配置时回落为
 *                   `ceil(timeoutSec) × CPU_CONCURRENCY_ALLOWANCE + margin`
 *                   （发现 6：口径对齐墙钟，见 deriveCpuLimitSeconds）
 */
export function applyTaskRlimits(
  cmd: string,
  args: string[],
  timeoutSec: number,
): RlimitWrappedArgv {
  if (process.platform === 'win32') {
    if (!win32Noted) {
      logger.info(
        'POSIX ulimit task caps (NOFILE/CPU/FSIZE) are not available on win32; ' +
          'skipping them for task children (POSIX containers are the ' +
          'production path, where the caps apply)',
      );
      win32Noted = true;
    }
    return { cmd, args };
  }

  const statements: string[] = [];
  const nofile = config.taskNofileLimit;
  if (nofile > 0) {
    // 软/硬同值：超过即拒——与 python RLIMIT_NOFILE=(n,n) 同语义。
    statements.push(formatRlimitStatement('-n', nofile, 'RLIMIT_NOFILE'));
  }

  const configuredCpu = config.taskCpuLimitSeconds;
  // 发现 6：显式配置优先（运维收紧上限的逃生舱），否则按「墙钟 × 并发系数 +
  // 余量」推导——绝不再用 `ceil(timeout) + 60`，那会在并行任务上早于墙钟触发。
  const cpu = configuredCpu > 0 ? configuredCpu : deriveCpuLimitSeconds(timeoutSec);
  if (cpu > 0) {
    // ulimit -t 同时设软/硬；墙钟超时 kill 先到场（进程组杀），这里是防它失效
    // 的第二道保险——上限已按进程树累计 CPU 口径放宽，不再误伤并行任务。
    statements.push(formatRlimitStatement('-t', cpu, 'RLIMIT_CPU'));
  }

  // 第四轮审计（A10）: 单文件写上限（RLIMIT_FSIZE），与 python sandbox.py
  // 的 task_fsize_limit_mb 口径对齐。单位换算注意：POSIX `ulimit -f` 的操作数
  // 是 **512 字节块**（dash/Debian sh 按 POSIX 执行），MB → 块 = MB * 2048。
  // bash 在非 POSIX 模式下按 1024 字节块解释会导致上限翻倍（更宽松）——本包装
  // 固定经 /bin/sh（生产镜像为 dash 系），属 best-effort 防护，量纲取保守 POSIX 值。
  const fsizeMb = config.taskFsizeLimitMb;
  if (fsizeMb > 0) {
    statements.push(formatRlimitStatement('-f', fsizeMb * 2048, 'RLIMIT_FSIZE'));
  }

  if (statements.length === 0) {
    return { cmd, args };
  }

  // R12-fix（CI selftests pull-dispatch ④ exit 127 根因）：`exec "$0" "$@"`
  // 是错的——`sh -c <script> task node glue.js` 里 $0='task'（占位名）、
  // $1=真实命令、$2..=参数，`exec "$0"` 会把占位名当命令找 → command not
  // found → 127。POSIX 兼容写法：取命令到变量 → shift → `exec "$cmd" "$@"`
  // （$@ 此时从原 $2 开始）。任务参数仍经位置参数透传，无字符串拼接注入面。
  // ulimit 失败（如容器硬限制低于设定值）不阻断任务：`;` 分隔保证 exec
  // 始终执行，ulimit 只是 best-effort 防护（失败时静默放弃该档）。
  const script = `${statements.join('; ')}; cmd=$1; shift; exec "$cmd" "$@"`;
  return { cmd: '/bin/sh', args: ['-c', script, 'task', cmd, ...args] };
}
