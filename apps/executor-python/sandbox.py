"""任务沙箱与资源限制（SEC-NEW: F-1 / B-1）。

本模块把"任务代码在宿主进程空间直接运行"这一最大短板分层收敛：

F-1 —— 进程隔离（可选，配置驱动）
----------------------------------
``build_sandbox_cmd(cmd, work_dir, tmpdir)`` 在 ``TASK_SANDBOX=bwrap`` 时用
bubblewrap 把任务包进**用户命名空间 + 只读根文件系统 + PrivateTmp**：

    bwrap --die-with-parent --unshare-all --share-net \\
          --ro-bind / / --bind <work_dir> <work_dir> \\
          --tmpfs /tmp --proc /proc --dev /dev \\
          --chdir <work_dir> -- <cmd...>

* ``--unshare-all``（含 user/pid/ipc/uts/cgroup）+ ``--share-net``：任务拥有
  独立命名空间，网络保持可用（任务本质是自动化脚本，断网即废）；
* ``--ro-bind / /``：宿主根文件系统只读——任务无法篡改解释器缓存池
  ``/data/interpreters``、无法改写 ``.git_cache`` 污染后续任务、无法触碰
  宿主二进制；
* ``--tmpfs /tmp`` + ``--bind <work_dir>``：只有任务自己的工作目录可写；
* **用户命名空间**是 F-1 对凭据外泄的核心缓解：跨命名空间后任务进程
  （ns 内 uid 0 → 宿主非特权 uid）对宿主进程的 ``/proc/<pid>/environ``
  访问因 uid 不匹配被 ptrace 拒绝——EXECUTOR_SECRET / EXECUTION_CALLBACK_SECRET
  无法经 ``/proc`` 读到；
* ``--die-with-parent``：执行器 kill 任务进程组时，bwrap 及其子进程随之
  消亡，不留孤儿。

**fail-closed 纪律**：配置了 ``TASK_SANDBOX=bwrap`` 但 bwrap 二进制缺失/
用户命名空间被宿主禁用时，任务**直接失败**（``SandboxUnavailable``），
绝不静默降级为无沙箱运行。``''``（默认）= 不启用，本地开发/测试行为
逐字节不变；生产容器由 docker-compose 显式开启。

B-1 —— 资源上限（始终生效，POSIX）
-----------------------------------
``build_rlimit_limits(settings, timeout_seconds)`` 产出 ``{RLIMIT 名: (soft,
hard)}``（名字而非数值常量：这份 dict 就是 launcher 的 argv 契约，见
``task_launcher.py``），``build_launcher_cmd(cmd, limits)`` 把命令包进
**新 exec 的单线程启动器**：``python3 -I task_launcher.py '<json>' -- <cmd...>``。
启动器在 exec 之前施加 RLIMIT_*：

* RLIMIT_AS    —— 地址空间上限（``task_memory_limit_mb``，默认 2048MB）。
  ``a=[0]*10**10`` 在**子进程**内 OOM，而不是拖垮执行器上所有并发任务
  （报告 B-1 的原始 DoS 面）；
* RLIMIT_CPU   —— **本进程含其全部线程**累计的 CPU 秒（``task_cpu_limit_seconds``，0 回落为
  ``ceil(timeout) × CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS``，
  见下方「发现 6」；永不早于墙钟超时触发）；
* RLIMIT_FSIZE —— 单文件写上限（``task_fsize_limit_mb``）；
* RLIMIT_NOFILE—— fd 上限（``task_nofile_limit``）；
* RLIMIT_NPROC —— 进程数上限（``task_nproc_limit``，默认 0 不设，因
  NPROC 按真实 UID 计，任务与执行器同 UID 时会连带约束执行器）。

**EXEC-02（审计 P2）：为什么不再是 preexec_fn。** 旧实现返回一个
``preexec_fn`` 在 fork 与 exec 之间跑 Python（``os.setsid`` + setrlimit）。
执行器是**多线程**进程，而 CPython 明确标注「fork 后 exec 前跑 Python 代码」
在多线程下可能死锁（子进程只继承调用线程，`_PyImport_AcquireLock` / malloc
等跨线程锁无人释放 → 任务进程 exec 前挂住）。``task_launcher.py`` 是**新
exec** 的解释器（天然单线程、无继承锁面），它施加限制后 ``os.execvpe`` 真实
命令（PID 不变 → pgid 杀树语义不变）。任务进程的**独立进程组**由父进程的
``start_new_session=True``（posix_spawn SETSID，内核态、child 内零 Python）
建立，launcher 里的 ``setsid()`` 只是兜底。

Windows 无等价原语（Job Object 需额外工程），win32 上这些限制跳过并
记录 warning（``build_rlimit_limits`` 返回 None → 不包 launcher，spawn
kwargs 与任务行为逐字节不变）；沙箱同样只在 POSIX 生效。

环境隔离
--------
``with_task_tmpdir(env, work_dir)`` 为每个任务创建私有 ``<work_dir>/.tmp``
（0o700）并把 TMPDIR/TEMP/TMP 指过去——即便不启用 bwrap，也确保任务
临时文件留在自己的工作目录内（可被 TTL 清扫回收），不写宿主 /tmp。
"""
from __future__ import annotations

import json
import logging
import math
import os
import shutil
import stat
import sys
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# TASK_SANDBOX 支持的取值（与 config.py 的校验保持一致）
SANDBOX_NONE = ''
SANDBOX_BWRAP = 'bwrap'

# win32 无 RLIMIT_* 原语：每个任务都打一行会刷屏，只在首个任务子进程上记一次。
_win32_rlimit_noted = False

#: darwin 不实现 RLIMIT_AS（见 build_rlimit_limits 的注释）：同样每个任务都会
#: 失败一次，故与 win32 同款——首次 warn，其后静默（避免每任务刷一行）。
_darwin_rlimit_as_noted = False

#: B-1 认的资源白名单。这份名单是**父进程与 task_launcher 的唯一契约**：
#: 父进程只产出名字（JSON 可序列化，不含平台数值常量），launcher 侧再按同一
#: 名单做一次校验（不信任 argv）。
RLIMIT_NAMES: tuple[str, ...] = (
    'RLIMIT_AS',
    'RLIMIT_CPU',
    'RLIMIT_FSIZE',
    'RLIMIT_NOFILE',
    'RLIMIT_NPROC',
)

#: 启动器脚本路径（随执行器代码一起发布）。用 ``Path(__file__)`` 而不是
#: ``sys.path``/cwd：任务子进程的 cwd 是任务工作目录，那里不可信。
LAUNCHER_SCRIPT: Path = Path(__file__).resolve().with_name('task_launcher.py')

#: 执行器代码根目录（用于定位并遮罩 ``<executorRoot>/.env``）。
EXECUTOR_ROOT: Path = Path(__file__).resolve().parent


# ---------------------------------------------------------------------------
# 发现 6（审计 2026-12-01 / executor-runtime）：RLIMIT_CPU 与墙钟口径对齐
#
# 缺陷：旧口径 ``cpu = int(timeout) + 60`` 把 RLIMIT_CPU 当成了墙钟秒。但
# RLIMIT_CPU 计的是**本进程自身（含其全部线程）**累计消耗的 CPU 秒，不是墙钟秒：
# 一个进程在 P 核上真并行跑 1 秒墙钟 = P 秒 CPU。于是 4 路线程并行的 CPU-bound
# 任务在 (300+60)/4 ≈ **90s 墙钟**就烧完 360 CPU 秒 → 软限先发 SIGXCPU、硬限
# （+10s）随后 SIGKILL，而墙钟预算还有 210s。并行度越高，误杀越早。
#
# 【实测】node worker_threads ×4 忙等、墙钟 30s：旧口径 ulimit -t 30 → 7.5s 被杀
# （正好 30/4）；新口径 180 → 活到 30s 墙钟（同一实验在 node 侧
# process-rlimits.ts 的等价路径上完成，两侧都经 /bin/sh + ulimit/launcher）。
#
# 口径澄清（同一次实测，与审计原文不同、以实测为准）：RLIMIT_CPU **不**包含已
# wait 的子进程 CPU——/proc/<pid>/stat 的 cutime/cstime 会涨，但内核的 CPU 定时器
# 只在本进程 utime+stime 上触发。实测：4 路 fork/exec 子进程累计烧到 78 CPU 秒，
# 父进程 ulimit -t 40 仍活到墙钟。因此受影响的形态是**单进程多线程真并行**
# （node worker_threads / OpenMP / JVM / native 线程池）；python 纯线程受 GIL
# 限制在 ~1×，不被放大；pytest-xdist / make -j4 这类 fork/exec 并行里每个子进程
# 各自继承同一上限，也不被并行度放大。三者在新公式下都更安全（放宽只减少误杀）。
#
# 新口径（与 node 侧 process-rlimits.ts 同一公式、同一组 env 名）：
#
#   cpuLimit = ceil(wallTimeoutSec) × CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS
#
# 契约：**CPU 上限不早于墙钟超时触发**。墙钟 kill（执行器的任务超时 + 进程组杀）
# 永远是第一顺位；RLIMIT_CPU 退回它本来的定位——「墙钟定时器失效」时的第二道保险。
#
# 为什么默认系数是 4、余量是 60（推导与 node 侧逐字同源，两处必须同步改）：
#   * 4 是被审计误杀案例的目标并行度（旧口径下 4 路 ≈ 90s 被杀 = (300+60)/4）；
#   * 取更大（如 16）会把单进程失控任务的天花板从 1260s 抬到 4860s，稀释这层
#     保险的价值；4 是「覆盖典型并行」与「保险仍有牙齿」之间的折中；
#   * 60s 余量覆盖 launcher fork/exec、进程树收尾（子进程 wait 前的 CPU 记账
#     延迟）、ceil 取整误差与定时器抖动——旧口径的 +60 宽限语义原样保留。
#   默认 TASK_TIMEOUT_SECONDS=300 → 1260 CPU 秒（旧口径 360）；单核忙等任务在
#   300s 墙钟内最多烧 300 CPU 秒，撞不到 1260，照旧由墙钟 kill 收尾。
#
# 为什么不选「多进程任务不施加 RLIMIT_CPU」那条路：判「是不是多线程/多进程」要
# 运行期采进程树，而 setrlimit 必须在 exec 前一次性写入；argv 静态特征（-j/-n）
# 既不可靠，又会漏掉 ``npm run build`` / JVM / OpenMP 这类隐式并行。放宽系数是
# 唯一不需要猜的形态。
#
# 代价与兜底（放宽 RLIMIT 后宿主被 CPU 打满怎么办）：单进程失控任务可用的 CPU 秒
# 从 360 涨到 1260，仍是有界值，且下列兜底都在 RLIMIT_CPU 之外：
#   ① 墙钟 kill 永远是第一顺位（执行器的任务超时 + 进程组杀，本改动未触碰）；
#   ② 容器 cgroup cpu 配额（docker-compose.yml 给执行器 ``cpus: '1.0'``，
#      staging 0.5）——真把宿主打满的那层天花板在编排侧，不在 rlimit；
#   ③ RLIMIT_AS（默认 2048MB）与内存看门狗覆盖 OOM 面；
#   ④ 需要更硬的天花板时显式配 task_cpu_limit_seconds / TASK_CPU_LIMIT_SECONDS
#      （逃生舱，优先级最高）。
# ---------------------------------------------------------------------------

#: 并发系数：CPU 上限 = 墙钟 × 本系数 + 余量（默认 4，推导见上）。
CPU_CONCURRENCY_ALLOWANCE: int = 4

#: 余量（秒）：覆盖引导/收尾/取整/记账抖动（默认 60，推导见上）。
CPU_LIMIT_MARGIN_SECONDS: int = 60

#: 硬限相对软限的余量（秒）：软限到点先 SIGXCPU，给任务一个收尾窗口。
CPU_HARD_LIMIT_GRACE_SECONDS: int = 10

#: 并发系数的 env 旋钮（与 node process-rlimits.ts 同名，运维只记一套名字）。
CPU_CONCURRENCY_ALLOWANCE_ENV = 'TASK_CPU_CONCURRENCY_ALLOWANCE'

#: 余量的 env 旋钮（与 node process-rlimits.ts 同名）。
CPU_LIMIT_MARGIN_ENV = 'TASK_CPU_LIMIT_MARGIN_SECONDS'


def _read_non_negative_int_env(name: str, fallback: int, minimum: int) -> int:
    """读一个 >= minimum 的整数 env；空/非法回落 fallback 并记一行 warning。"""
    raw = os.environ.get(name, '').strip()
    if not raw:
        return fallback
    try:
        parsed = int(raw, 10)
    except ValueError:
        parsed = -1
    if parsed < minimum:
        logger.warning(
            '[%s] 非法值 %r（期望 >= %d 的整数）——回落默认 %d', name, raw, minimum, fallback
        )
        return fallback
    return parsed


def resolve_cpu_concurrency_allowance() -> int:
    """并发系数（env TASK_CPU_CONCURRENCY_ALLOWANCE，下限 1：0 会立即打死任务）。"""
    return _read_non_negative_int_env(
        CPU_CONCURRENCY_ALLOWANCE_ENV, CPU_CONCURRENCY_ALLOWANCE, 1
    )


def resolve_cpu_limit_margin_seconds() -> int:
    """余量秒数（env TASK_CPU_LIMIT_MARGIN_SECONDS，下限 0）。"""
    return _read_non_negative_int_env(CPU_LIMIT_MARGIN_ENV, CPU_LIMIT_MARGIN_SECONDS, 0)


def derive_cpu_limit_seconds(
    timeout_seconds: float,
    *,
    allowance: Optional[int] = None,
    margin_seconds: Optional[int] = None,
) -> int:
    """由墙钟超时推导 RLIMIT_CPU 软限（秒）。返回 0 = 不施加 CPU 上限。

    不变量：返回值 >= ceil(timeout_seconds) × 并发系数，即**永不在墙钟超时之前
    触发**。``timeout <= 0`` / 非有限值（不限时任务）→ 0，保持既有语义「没有
    墙钟预算就没有 CPU 预算」。

    ``allowance`` / ``margin_seconds`` 显式给出时优先于 env（默认读 env → 常量）；
    非法值（0/负数/非整数）按「串行 + 零余量」兜底，绝不产出低于墙钟的上限。
    """
    try:
        wall = math.ceil(timeout_seconds)
    except (TypeError, ValueError, OverflowError):
        return 0
    if wall <= 0:
        return 0
    effective_allowance = allowance if allowance is not None else None
    if effective_allowance is None:
        effective_allowance = resolve_cpu_concurrency_allowance()
    if not isinstance(effective_allowance, int) or effective_allowance < 1:
        effective_allowance = 1
    effective_margin = margin_seconds
    if effective_margin is None:
        effective_margin = resolve_cpu_limit_margin_seconds()
    if not isinstance(effective_margin, int) or effective_margin < 0:
        effective_margin = 0
    return wall * effective_allowance + effective_margin


class SandboxUnavailable(RuntimeError):
    """沙箱/资源限制配置启用但无法满足（bwrap 缺失 / 用户命名空间被禁 /
    资源限制启动器不可用）。

    调用方（routers/execute.py）把它转成任务失败，绝不降级运行。
    """


def build_rlimit_limits(
    settings,
    timeout_seconds: float,
    *,
    include_nproc: bool = True,
) -> Optional[dict[str, tuple[int, int]]]:
    """Build the task-process rlimit spec from settings (POSIX only).

    Returns ``{name: (soft, hard)}`` or None on win32 (no resource module
    semantics) / when every limit is disabled, so callers can skip the
    launcher wrapper entirely and keep spawn args untouched.

    ``include_nproc=False`` is for the prepare-stage subprocesses (git/uv):
    RLIMIT_NPROC is charged per *real UID*, and uv legitimately spawns helper
    processes of its own, so prepare keeps the historical "no NPROC" shape.
    """
    global _win32_rlimit_noted, _darwin_rlimit_as_noted
    if sys.platform == 'win32':
        # Windows 宿主开发路径：无 RLIMIT_* 原语（Job Object 需额外工程），
        # 跳过但记一行说明——生产跑在 Linux 容器，这里只是开发机不崩。
        if not _win32_rlimit_noted:
            logger.info(
                'RLIMIT_* task resource caps are not available on win32; '
                'skipping them for task children (POSIX containers are the '
                'production path, where the caps apply). Job Object upgrade '
                'plan: docs/deployment.md Windows chapter §4b'
            )
            _win32_rlimit_noted = True
        return None

    limits: dict[str, tuple[int, int]] = {}
    mb = settings.task_memory_limit_mb
    if mb and mb > 0:
        value = mb * 1024 * 1024
        # task-18：darwin **不实现** RLIMIT_AS——内核把该资源恒报 RLIM_INFINITY，
        # setrlimit 任何有限值都以 ValueError('current limit exceeds maximum
        # limit') 失败。仍照常产出该项（语义不变：launcher 会试、失败后打
        # AUTOCF_LAUNCHER_WARN，Linux 上则真正生效），但**进程内只记一次**说明，
        # 否则每个任务都会在 launcher 里再刷一行 WARN（Round 2 实测）。
        #
        # 为什么不直接在 darwin 上删掉这一项：删掉会让"任务声明了内存上限"这件事
        # 在本地开发机上彻底消失，测试也无法观察到"降级可见"这条纪律；保留 +
        # 一次性说明，Linux 生产路径的语义一字不改。
        if sys.platform == 'darwin' and not _darwin_rlimit_as_noted:
            logger.warning(
                'RLIMIT_AS is not enforceable on darwin (the kernel does not '
                'implement it); task children will report RLIM_INFINITY and the '
                'launcher will warn once per task. Linux containers are the '
                'production path, where the cap applies.'
            )
            _darwin_rlimit_as_noted = True
        limits['RLIMIT_AS'] = (value, value)

    cpu = settings.task_cpu_limit_seconds or 0
    if not cpu:
        # 发现 6：显式配置优先（运维收紧上限的逃生舱），否则按「墙钟 × 并发系数
        # + 余量」推导——旧口径 int(timeout)+60 会在并行任务上早于墙钟触发。
        # 0（不限时）时推导结果同为 0：任务超时路径已负责 kill。
        cpu = derive_cpu_limit_seconds(timeout_seconds)
    if cpu and cpu > 0:
        # 硬限留 10s 余量：软限到点先 SIGXCPU，让墙钟 kill 或任务自己收尾，
        # 避免硬限提前打断正常收尾。
        limits['RLIMIT_CPU'] = (cpu, cpu + CPU_HARD_LIMIT_GRACE_SECONDS)

    fsize_mb = settings.task_fsize_limit_mb
    if fsize_mb and fsize_mb > 0:
        value = fsize_mb * 1024 * 1024
        limits['RLIMIT_FSIZE'] = (value, value)

    nofile = settings.task_nofile_limit
    if nofile and nofile > 0:
        limits['RLIMIT_NOFILE'] = (nofile, nofile)

    if include_nproc:
        nproc = settings.task_nproc_limit
        if nproc and nproc > 0:
            limits['RLIMIT_NPROC'] = (nproc, nproc)

    if not limits:
        return None
    return limits


def _encode_limits(limits) -> str:
    """Validate + serialize the rlimit spec for the launcher argv.

    The launcher re-validates (it never trusts argv), but failing here keeps
    the failure inside the executor with a readable message **before** a
    process is spawned — and makes it impossible to hand the launcher a spec
    that would make it bail out after the fact.
    """
    if not isinstance(limits, dict):
        raise SandboxUnavailable(
            f'资源限制参数非法（不是映射）：{limits!r}；已 fail-closed，未降级为无资源限制运行'
        )
    payload: dict[str, list[int]] = {}
    for name, pair in limits.items():
        if name not in RLIMIT_NAMES:
            raise SandboxUnavailable(
                f'资源限制参数非法：未知资源 {name!r}（允许：{", ".join(RLIMIT_NAMES)}）；'
                '已 fail-closed，未降级为无资源限制运行'
            )
        if not isinstance(pair, (tuple, list)) or len(pair) != 2:
            raise SandboxUnavailable(
                f'资源限制参数非法：{name} 必须是 (soft, hard)；'
                '已 fail-closed，未降级为无资源限制运行'
            )
        soft, hard = pair
        if type(soft) is not int or type(hard) is not int:
            raise SandboxUnavailable(
                f'资源限制参数非法：{name} 的 soft/hard 必须是整数：{pair!r}；'
                '已 fail-closed，未降级为无资源限制运行'
            )
        if soft < 1 or hard < soft:
            raise SandboxUnavailable(
                f'资源限制参数非法：{name} 要求 1 <= soft <= hard，实际 {pair!r}；'
                '已 fail-closed，未降级为无资源限制运行'
            )
        payload[name] = [soft, hard]
    return json.dumps(payload, sort_keys=True)


def build_launcher_cmd(cmd: list[str], limits) -> list[str]:
    """Wrap ``cmd`` so RLIMIT_* are applied by ``task_launcher.py``.

    ``limits`` is the output of :func:`build_rlimit_limits` (or None). None /
    empty → returns ``cmd`` unchanged (zero-overhead path: no rlimits
    configured, or win32 where RLIMIT has no equivalent).

    The launcher is a **freshly exec'd** interpreter, so no Python runs
    between fork and exec of the task itself (EXEC-02): that is what removes
    the multi-threaded-fork deadlock surface of the old ``preexec_fn``. It
    keeps the PID (``execvpe``), so the executor's pgid-based tree kill still
    targets the task's own process group (established by the spawn's
    ``start_new_session``).
    """
    if not limits:
        return cmd
    if sys.platform == 'win32':
        # 防御性：build_rlimit_limits 在 win32 恒返回 None。真走到这里说明调用
        # 方绕过了配置层——宁可失败，也不静默变成「无资源限制执行」。
        raise SandboxUnavailable(
            '资源限制启动器（task_launcher）仅支持 POSIX；win32 无 RLIMIT_* 原语；'
            '已 fail-closed，未降级为无资源限制运行'
        )
    if not sys.executable:
        # 嵌入式/冻结解释器可能没有 sys.executable。此时无法起 launcher —— 宁可
        # 让任务失败，也不静默丢掉资源上限继续跑。
        raise SandboxUnavailable(
            '资源限制启动器需要 sys.executable，但当前解释器未报告可执行路径；'
            '已 fail-closed，未降级为无资源限制运行'
        )
    spec = _encode_limits(limits)
    return [sys.executable, '-I', str(LAUNCHER_SCRIPT), spec, '--', *cmd]


def _resolve_work_dir_root(settings, work_dir: Path) -> Optional[Path]:
    """Return the workDirRoot ancestor to mask with ``--tmpfs`` inside bwrap."""
    configured = getattr(settings, 'work_dir', None)
    if configured:
        cfg_path = Path(configured)
        if work_dir != cfg_path and work_dir.is_relative_to(cfg_path):
            return cfg_path if str(cfg_path) != '/' else None
        try:
            w_res = work_dir.resolve()
            c_res = cfg_path.resolve()
            if w_res != c_res and w_res.is_relative_to(c_res):
                return c_res if str(c_res) != '/' else None
        except OSError:
            pass
    parent = work_dir.parent
    if parent != work_dir and str(parent) != '/':
        return parent
    return None


def _is_path_under(path: Path, root: Path) -> bool:
    if path.is_relative_to(root):
        return True
    try:
        return path.resolve().is_relative_to(root.resolve())
    except OSError:
        return False


def _read_venv_home_dir(venv_dir: Path) -> Optional[Path]:
    """Extract ``home`` from ``<venv_dir>/pyvenv.cfg`` if readable."""
    cfg_path = venv_dir / 'pyvenv.cfg'
    try:
        raw = cfg_path.read_text(encoding='utf-8', errors='replace')
    except OSError:
        return None
    for line in raw.splitlines():
        if '=' not in line:
            continue
        k, _, v = line.partition('=')
        if k.strip().lower() == 'home' and v.strip():
            return Path(v.strip())
    return None


def _bind_root_under(exe_path: Path, root: Path) -> Optional[Path]:
    """Derive the minimal read-only directory under ``root`` needed by ``exe_path``."""
    matched_root: Optional[Path] = None
    target: Path = exe_path
    if exe_path.is_relative_to(root):
        matched_root = root
    else:
        try:
            root_res = root.resolve()
            exe_res = exe_path.resolve()
            if exe_res.is_relative_to(root_res):
                matched_root = root_res
                target = exe_res
        except OSError:
            return None
    if matched_root is None or target == matched_root:
        return None
    rel = target.relative_to(matched_root)
    if not rel.parts:
        return None
    # Task venv: <root>/.venvs/<task_id>/... -> mount ONLY that task's venv dir.
    if rel.parts[0] == '.venvs':
        if len(rel.parts) >= 2:
            return matched_root / '.venvs' / rel.parts[1]
        return None
    # Interpreter prefix under root (e.g. .../cpython-3.12/bin/python3)
    if target.parent.name == 'bin' and target.parent.parent != matched_root and target.parent.parent.is_relative_to(matched_root):
        return target.parent.parent
    if target.parent != matched_root and target.parent.is_relative_to(matched_root):
        return target.parent
    return target


def _bind_root_for_exe(exe_path: Path, work_dir_root: Optional[Path]) -> Optional[Path]:
    """Derive the minimal read-only directory under ``work_dir_root`` or ``/tmp`` needed by ``exe_path``.

    Checks ``work_dir_root`` first (so task venvs under ``<workDirRoot>/.venvs``
    keep minimal per-task scope even when ``work_dir_root`` itself is inside
    ``/tmp``), then checks ``Path('/tmp')`` so Python/uv interpreters residing
    under ``/tmp`` receive ``--ro-bind`` instead of disappearing behind
    ``--tmpfs /tmp`` (ENOENT).
    """
    if work_dir_root is not None:
        found = _bind_root_under(exe_path, work_dir_root)
        if found is not None:
            return found
    tmp_path = Path('/tmp')
    if work_dir_root is None or work_dir_root != tmp_path:
        return _bind_root_under(exe_path, tmp_path)
    return None


def _collect_work_dir_ro_binds(
    cmd: list[str],
    work_dir: Path,
    work_dir_root: Optional[Path],
) -> list[str]:
    """Collect explicit ``--ro-bind`` paths for task venv/interpreter under masked roots."""
    if not cmd:
        return []
    raw_exe = cmd[0]
    if not raw_exe or (os.sep not in raw_exe and not Path(raw_exe).is_absolute()):
        return []

    candidates: list[Path] = []
    exe_path = Path(raw_exe)

    primary = _bind_root_for_exe(exe_path, work_dir_root)
    if primary is not None:
        candidates.append(primary)
        home_dir = _read_venv_home_dir(primary)
        if home_dir is not None:
            home_bind = _bind_root_for_exe(home_dir / 'python', work_dir_root)
            if home_bind is not None:
                candidates.append(home_bind)

    try:
        resolved_exe = exe_path.resolve()
    except OSError:
        resolved_exe = exe_path
    if resolved_exe != exe_path:
        resolved_bind = _bind_root_for_exe(resolved_exe, work_dir_root)
        if resolved_bind is not None:
            candidates.append(resolved_bind)

    result: list[Path] = []
    tmp_path = Path('/tmp')
    try:
        tmp_resolved = tmp_path.resolve()
    except OSError:
        tmp_resolved = tmp_path
    forbidden_roots: set[Path] = {tmp_path, tmp_resolved}
    if work_dir_root is not None:
        forbidden_roots.add(work_dir_root)
        forbidden_roots.add(work_dir_root / '.venvs')
    for cand in candidates:
        if cand in forbidden_roots:
            continue
        if _is_path_under(cand, work_dir):
            continue
        if any(cand == existing or cand.is_relative_to(existing) for existing in result):
            continue
        result.append(cand)
    return [str(p) for p in result]


def _executor_env_files(work_dir: Path, work_dir_root: Optional[Path]) -> list[str]:
    """Locate ``<executorRoot>/.env`` to mask with ``--ro-bind /dev/null`` when present."""
    env_path = EXECUTOR_ROOT / '.env'
    try:
        if not env_path.exists() or env_path.is_dir():
            return []
    except OSError:
        return []
    if _is_path_under(env_path, work_dir):
        return []
    if work_dir_root is not None and _is_path_under(env_path, work_dir_root):
        return []
    return [str(env_path)]


def build_sandbox_cmd(
    cmd: list[str],
    work_dir: Path,
) -> list[str]:
    """Wrap ``cmd`` in the configured sandbox (F-1).

    * ``settings.task_sandbox == 'bwrap'`` → bubblewrap wrapper with hardened
      filesystem isolation: immediately after ``--ro-bind / /``, mounts
      ``--tmpfs <workDirRoot>`` to mask sibling workDirs, ``callbacks/``,
      ``dead-letter/``, ``logs/``, ``.device-identity``, and ``.git_cache/``,
      then ``--bind <wd> <wd>``, plus explicit ``--ro-bind`` for any task
      venv/interpreter under ``workDirRoot``, and masks ``<executorRoot>/.env``
      with ``--ro-bind /dev/null`` when present.
      bwrap missing or unusable → raise SandboxUnavailable (fail-closed).
    * anything else (default '') → returns ``cmd`` unchanged (零变化).
    """
    settings = _get_settings()
    if settings.task_sandbox != SANDBOX_BWRAP:
        return cmd
    if sys.platform == 'win32':
        raise SandboxUnavailable(
            'TASK_SANDBOX=bwrap 在 Windows 上不受支持；请取消 TASK_SANDBOX，'
            '或改在已安装 bubblewrap 的 Linux 上运行执行器'
        )
    bwrap = shutil.which('bwrap')
    if not bwrap:
        raise SandboxUnavailable(
            'TASK_SANDBOX=bwrap 已配置，但 PATH 上没有 bwrap 二进制；'
            '请安装 bubblewrap（apt install bubblewrap / apk add bubblewrap）'
            '或取消 TASK_SANDBOX —— 拒绝在无沙箱模式下运行任务'
        )
    wd = str(work_dir)
    argv: list[str] = [
        bwrap,
        '--die-with-parent',
        '--unshare-all',
        '--share-net',
        '--ro-bind', '/', '/',
    ]

    work_dir_root = _resolve_work_dir_root(settings, work_dir)

    # Always mount --tmpfs /tmp BEFORE --bind <wd> and --ro-bind <ro_path>
    # (even when work_dir_root is outside /tmp) so PrivateTmp never hides
    # --ro-bind interpreters/venvs residing under /tmp.
    argv.extend(['--tmpfs', '/tmp'])
    if work_dir_root is not None and str(work_dir_root) != '/tmp':
        argv.extend(['--tmpfs', str(work_dir_root)])

    argv.extend(['--bind', wd, wd])

    for ro_path in _collect_work_dir_ro_binds(cmd, work_dir, work_dir_root):
        argv.extend(['--ro-bind', ro_path, ro_path])

    for env_path in _executor_env_files(work_dir, work_dir_root):
        argv.extend(['--ro-bind', '/dev/null', env_path])

    argv.extend([
        '--proc', '/proc',
        '--dev', '/dev',
        '--chdir', wd,
        '--',
        *cmd,
    ])
    return argv


def with_task_tmpdir(env: dict[str, str], work_dir: Path) -> None:
    """Point TMPDIR/TEMP/TMP at a private per-task dir under work_dir.

    The dir is created 0o700 inside the (already 0o700) work dir so task temp
    files are scoped to the task and reclaimed by the disk TTL sweep.
    """
    tmpdir = work_dir / '.tmp'
    try:
        tmpdir.mkdir(parents=True, exist_ok=True)
        os.chmod(tmpdir, stat.S_IRWXU)
    except OSError as exc:  # 非关键：失败则沿用继承的 TMP 值
        logger.warning('create task tmpdir failed (non-critical): %s', exc)
        return
    env['TMPDIR'] = str(tmpdir)
    env['TEMP'] = str(tmpdir)
    env['TMP'] = str(tmpdir)


def _get_settings():
    # 延迟导入避免循环依赖（config 不依赖本模块；execute 依赖本模块与 config）
    from config import settings

    return settings
