"""SEC-NEW: 任务沙箱与资源限制（F-1/B-1）单元测试。

覆盖：
* ``build_rlimit_limits`` —— 配置驱动的 RLIMIT_* 规格组装（win32 跳过、全零返回
  None、prepare 路径可排除 NPROC）。**EXEC-02 起不再返回 preexec_fn**：规格是
  ``{名: (soft, hard)}``，由 ``task_launcher.py`` 在新 exec 的单线程解释器里施加
  （真跑行为见 tests/test_task_launcher.py，spawn 侧见
  tests/test_exec_02_launcher.py）；
* ``build_launcher_cmd`` —— launcher 包装形状（argv 直传、无 shell 拼接）与
  limits 严格校验（畸形 → SandboxUnavailable，fail-closed）；
* ``build_sandbox_cmd`` —— bwrap 包装结构；fail-closed（配置启用但二进制缺失 → 抛
  SandboxUnavailable，绝不静默降级）；'' 默认零变化；
* ``with_task_tmpdir`` —— 私有 tmpdir + TMPDIR/TEMP/TMP 指向。
"""
import json
import math
import sys
from pathlib import Path

import pytest

import sandbox
from sandbox import (
    CPU_CONCURRENCY_ALLOWANCE,
    CPU_LIMIT_MARGIN_SECONDS,
    RLIMIT_NAMES,
    SandboxUnavailable,
    build_launcher_cmd,
    build_rlimit_limits,
    build_sandbox_cmd,
    derive_cpu_limit_seconds,
    resolve_cpu_concurrency_allowance,
    resolve_cpu_limit_margin_seconds,
    with_task_tmpdir,
)


class _Settings:
    """最小 settings 替身：只承载 sandbox 模块读取的字段。"""

    def __init__(self, **kw):
        defaults = dict(
            task_sandbox='',
            task_memory_limit_mb=2048,
            task_cpu_limit_seconds=0,
            task_fsize_limit_mb=4096,
            task_nofile_limit=1024,
            task_nproc_limit=0,
        )
        defaults.update(kw)
        for name, value in defaults.items():
            setattr(self, name, value)


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_builds_expected_spec(monkeypatch):
    monkeypatch.delenv('TASK_CPU_CONCURRENCY_ALLOWANCE', raising=False)
    monkeypatch.delenv('TASK_CPU_LIMIT_MARGIN_SECONDS', raising=False)
    settings = _Settings()
    limits = build_rlimit_limits(settings, timeout_seconds=120)
    assert limits == {
        'RLIMIT_AS': (2048 * 1024 * 1024, 2048 * 1024 * 1024),
        # 发现 6：120 × 4 + 60 = 540（旧口径 180），硬限 +10
        'RLIMIT_CPU': (540, 550),
        'RLIMIT_FSIZE': (4096 * 1024 * 1024, 4096 * 1024 * 1024),
        'RLIMIT_NOFILE': (1024, 1024),
    }
    # 默认 NPROC=0 不设
    assert 'RLIMIT_NPROC' not in limits


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_cpu_falls_back_to_wall_times_allowance(monkeypatch):
    monkeypatch.delenv('TASK_CPU_CONCURRENCY_ALLOWANCE', raising=False)
    monkeypatch.delenv('TASK_CPU_LIMIT_MARGIN_SECONDS', raising=False)
    settings = _Settings(task_cpu_limit_seconds=0)
    limits = build_rlimit_limits(settings, timeout_seconds=30)
    assert limits is not None
    # 发现 6：30 × 4 + 60 = 180（旧口径 90 = 4 路并行第 22s 就被杀）
    assert limits['RLIMIT_CPU'] == (180, 190)


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_explicit_cpu_config_still_wins(monkeypatch):
    """显式配置仍然优先（运维收紧上限的逃生舱）——发现 6 不改这条语义。"""
    monkeypatch.delenv('TASK_CPU_CONCURRENCY_ALLOWANCE', raising=False)
    monkeypatch.delenv('TASK_CPU_LIMIT_MARGIN_SECONDS', raising=False)
    settings = _Settings(task_cpu_limit_seconds=120)
    limits = build_rlimit_limits(settings, timeout_seconds=300)
    assert limits is not None
    assert limits['RLIMIT_CPU'] == (120, 130)


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_unlimited_wall_keeps_cpu_unset(monkeypatch):
    """不限时任务（timeout 0）不派生 CPU 上限——既有语义「没有墙钟预算就没有
    CPU 预算」，否则会把 0 推成 60s 的隐性上限。"""
    monkeypatch.delenv('TASK_CPU_CONCURRENCY_ALLOWANCE', raising=False)
    monkeypatch.delenv('TASK_CPU_LIMIT_MARGIN_SECONDS', raising=False)
    settings = _Settings(task_cpu_limit_seconds=0)
    limits = build_rlimit_limits(settings, timeout_seconds=0)
    assert limits is not None
    assert 'RLIMIT_CPU' not in limits


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_includes_nproc_when_configured():
    settings = _Settings(task_nproc_limit=64)
    limits = build_rlimit_limits(settings, timeout_seconds=30)
    assert limits is not None
    assert limits['RLIMIT_NPROC'] == (64, 64)


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_build_rlimit_limits_prepare_excludes_nproc():
    """prepare（git/uv）刻意不套 NPROC——uv 自己会 spawn 辅助进程（沿用旧形状）。"""
    settings = _Settings(task_nproc_limit=64)
    limits = build_rlimit_limits(settings, timeout_seconds=30, include_nproc=False)
    assert limits is not None
    assert 'RLIMIT_NPROC' not in limits
    # 其余限制照旧
    assert limits['RLIMIT_NOFILE'] == (1024, 1024)


def test_rlimit_all_disabled_returns_none():
    settings = _Settings(
        task_memory_limit_mb=0,
        task_cpu_limit_seconds=0,
        task_fsize_limit_mb=0,
        task_nofile_limit=0,
        task_nproc_limit=0,
    )
    assert build_rlimit_limits(settings, timeout_seconds=0) is None


def test_rlimit_limits_none_on_win32(monkeypatch):
    """win32 无 RLIMIT_* 原语：返回 None（调用方据此跳过 launcher 包装）。"""
    monkeypatch.setattr(sandbox, 'sys', type('_Sys', (), {'platform': 'win32'})())
    assert build_rlimit_limits(_Settings(), timeout_seconds=60) is None
    # 一次性 info 日志（每个进程只记一行，避免刷屏）也是这条路径的一部分
    assert sandbox._win32_rlimit_noted is True


# ---------------------------------------------------------------------------
# EXEC-02：launcher 包装（child 内零 Python 代码 + limits 严格校验）
# ---------------------------------------------------------------------------

def test_build_launcher_cmd_wraps_in_single_threaded_launcher():
    cmd = ['git', 'clone', '--bare', 'url', '/tmp/cache']
    limits = {'RLIMIT_AS': (1024, 1024)}
    wrapped = build_launcher_cmd(cmd, limits)

    # 新解释器 + launcher 脚本 + JSON 规格 + `--` + 真实命令（逐项 argv，无 shell）
    assert wrapped[0] == sys.executable
    assert wrapped[1] == '-I'                      # 隔离模式：不读 PYTHON* / cwd
    assert wrapped[2] == str(sandbox.LAUNCHER_SCRIPT)
    assert Path(wrapped[2]).is_file()
    assert json.loads(wrapped[3]) == {'RLIMIT_AS': [1024, 1024]}
    assert wrapped[4] == '--'
    assert wrapped[5:] == cmd


def test_launcher_wraps_the_sandbox_wrapper(monkeypatch):
    """bwrap 与 rlimit 的组合顺序：launcher 最外层，bwrap 在 `--` 之后。

    run_task 先 ``build_sandbox_cmd`` 再 ``build_launcher_cmd`` —— 限制施加在
    bwrap 进程上，由它连同任务进程一起继承进用户命名空间（与改前 preexec 施加
    在 bwrap 上逐字同义）；bwrap 自己的 `--` 仍是末尾，任务命令不被 launcher
    的 `--` 抢走。
    """
    monkeypatch.setattr(sandbox, '_get_settings', lambda: _Settings(task_sandbox='bwrap'))
    monkeypatch.setattr(sandbox.shutil, 'which', lambda _name: '/usr/bin/bwrap')

    inner = build_sandbox_cmd(['python', 'main.py'], Path('/tmp/work'))
    outer = build_launcher_cmd(inner, {'RLIMIT_AS': (1024, 1024)})

    assert outer[0] == sys.executable and outer[1] == '-I'
    assert outer[4] == '--'                    # launcher 自己的分隔符
    assert outer[5] == '/usr/bin/bwrap'        # bwrap 是被 launcher exec 的命令
    assert '--unshare-all' in outer
    assert outer[-3:] == ['--', 'python', 'main.py']   # bwrap 的 `--` 仍是末尾


def test_build_launcher_cmd_is_noop_without_limits():
    cmd = ['python3', 'main.py']
    assert build_launcher_cmd(cmd, None) is cmd
    assert build_launcher_cmd(cmd, {}) is cmd


def test_rlimit_names_match_launcher_allowlist():
    """父进程产出的名字必须与 launcher 的白名单逐项一致（跨进程契约）。"""
    import task_launcher

    assert set(RLIMIT_NAMES) == set(task_launcher.ALLOWED_LIMITS)


@pytest.mark.parametrize(
    'limits',
    [
        ['RLIMIT_AS'],                                   # 不是映射
        {'RLIMIT_BOGUS': (1, 1)},                        # 未知资源
        {'RLIMIT_AS': (1024,)},                          # 不是二元组
        {'RLIMIT_AS': (1024, 1024, 1024)},               # 三元组
        {'RLIMIT_AS': ('1024', '1024')},                 # 非整数
        {'RLIMIT_AS': (True, True)},                     # bool 不是整数语义
        {'RLIMIT_AS': (0, 0)},                           # 0 等于"禁止"该资源
        {'RLIMIT_AS': (2048, 1024)},                     # soft > hard
    ],
)
def test_build_launcher_cmd_rejects_malformed_limits(limits):
    """畸形 limits 必须在 spawn 之前失败，绝不让 launcher 在 exec 前才崩。"""
    with pytest.raises(SandboxUnavailable, match='fail-closed'):
        build_launcher_cmd(['true'], limits)


def test_build_launcher_cmd_requires_sys_executable(monkeypatch):
    """嵌入式解释器没有 sys.executable：宁可失败，不静默丢限制。"""
    monkeypatch.setattr(sandbox.sys, 'executable', '')
    with pytest.raises(SandboxUnavailable, match='fail-closed'):
        build_launcher_cmd(['true'], {'RLIMIT_AS': (1024, 1024)})


def test_build_launcher_cmd_rejects_limits_on_win32(monkeypatch):
    monkeypatch.setattr(sandbox, 'sys', type('_Sys', (), {'platform': 'win32'})())
    with pytest.raises(SandboxUnavailable, match='POSIX'):
        build_launcher_cmd(['true'], {'RLIMIT_AS': (1024, 1024)})


def test_sandbox_none_returns_cmd_unchanged():
    settings = _Settings(task_sandbox='')
    cmd = ['python', 'main.py']
    assert build_sandbox_cmd(cmd, Path('/tmp/work')) is cmd


def test_sandbox_bwrap_missing_is_fail_closed(monkeypatch):
    settings = _Settings(task_sandbox='bwrap')
    monkeypatch.setattr('sandbox._get_settings', lambda: settings)
    monkeypatch.setattr('sandbox.shutil.which', lambda _name: None)
    with pytest.raises(SandboxUnavailable, match='bwrap'):
        build_sandbox_cmd(['python', 'main.py'], Path('/tmp/work'))


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap 仅 Linux')
def test_sandbox_bwrap_wraps_command(monkeypatch):
    settings = _Settings(task_sandbox='bwrap')
    monkeypatch.setattr('sandbox._get_settings', lambda: settings)
    monkeypatch.setattr('sandbox.shutil.which', lambda _name: '/usr/bin/bwrap')
    wrapped = build_sandbox_cmd(['python', 'main.py'], Path('/tmp/work'))
    assert wrapped[0] == '/usr/bin/bwrap'
    assert '--die-with-parent' in wrapped
    assert '--unshare-all' in wrapped
    assert '--share-net' in wrapped
    assert '--ro-bind' in wrapped and '/' in wrapped
    assert '--tmpfs' in wrapped and '/tmp' in wrapped
    assert wrapped[-3] == '--'
    assert wrapped[-3:] == ['--', 'python', 'main.py']


def test_with_task_tmpdir_sets_env_and_creates_dir(tmp_path):
    env = {'PATH': '/usr/bin'}
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    with_task_tmpdir(env, work_dir)
    tmpdir = work_dir / '.tmp'
    assert tmpdir.is_dir()
    assert env['TMPDIR'] == str(tmpdir)
    assert env['TEMP'] == str(tmpdir)
    assert env['TMP'] == str(tmpdir)


def test_with_task_tmpdir_does_not_clobber_other_env(tmp_path):
    env = {'PATH': '/usr/bin', 'TMPDIR': '/shared/tmp'}
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    with_task_tmpdir(env, work_dir)
    assert env['PATH'] == '/usr/bin'
    assert env['TMPDIR'] == str(work_dir / '.tmp')


# ---------------------------------------------------------------------------
# 审计 2026-12-01 / executor-runtime 发现 6：RLIMIT_CPU 不得早于墙钟超时
#
# 旧口径 `cpu = int(timeout) + 60` 把「本进程（含其全部线程）累计的 CPU 秒」当成
# 「墙钟秒」：一个进程在 P 核上真并行跑 1 秒墙钟 = P 秒 CPU，4 路线程并行的
# CPU-bound 任务在 (300+60)/4 ≈ 90s 墙钟就烧完 360 CPU 秒被内核 SIGKILL（硬限
# +10s），而墙钟预算还有 210s。与 node 侧 process-rlimits.ts 同一口径、同一组 env
# 旋钮。【实测】node worker_threads ×4、墙钟 30s：旧口径 ulimit -t 30 → 7.5s 被杀，
# 新口径 180 → 活到 30s 墙钟。RLIMIT_CPU **不**含已 wait 的子进程 CPU（4 路
# fork/exec 子进程烧到 78 CPU 秒时，父进程 ulimit -t 40 仍活到墙钟）。
#
# 本块钉住三条契约：
#   a) 并行 4 路：CPU 上限 >= 4 × 墙钟；
#   b) 单进程：仍是有上界的有限值（RLIMIT_CPU 作为「墙钟定时器失效」的第二道
#      保险必须保留，不能退化成不设限）；
#   c) 反证：旧公式在同一条不变量下必须为红。
# ---------------------------------------------------------------------------

#: 并行度上限：与实现里的默认并发系数同名同值（发现 6 的推导参数）
PARALLEL_WORKERS = 4

#: 跨端契约：两个旋钮的 env 名与 node 侧完全一致（运维只记一套名字）
ALLOWANCE_ENV = sandbox.CPU_CONCURRENCY_ALLOWANCE_ENV
MARGIN_ENV = sandbox.CPU_LIMIT_MARGIN_ENV


def _clear_cpu_env(monkeypatch):
    """默认口径测试：先摘掉两个旋钮，避免开发机/CI 上的真实 env 影响断言。"""
    monkeypatch.delenv(ALLOWANCE_ENV, raising=False)
    monkeypatch.delenv(MARGIN_ENV, raising=False)


def _cpu_limit_soft(settings, timeout_seconds):
    limits = build_rlimit_limits(settings, timeout_seconds=timeout_seconds)
    assert limits is not None
    return limits['RLIMIT_CPU'][0]


def _assert_cpu_budget_covers_parallelism(cpu, wall, parallel):
    """不变量（发现 6 的核心断言）：CPU 上限 >= 墙钟窗口内 P 路并行能烧掉的 CPU 秒。"""
    assert cpu >= wall * parallel, (
        f'RLIMIT_CPU soft={cpu}s 早于墙钟 {wall}s × {parallel} 路并行'
        f'（窗口内累计 CPU 上限 {wall * parallel}s）——任务会在墙钟超时前被 SIGKILL'
    )


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_finding6_parallel_workers_cpu_cap_covers_wall_clock(monkeypatch):
    _clear_cpu_env(monkeypatch)
    wall = 300
    cpu = _cpu_limit_soft(_Settings(task_cpu_limit_seconds=0), wall)
    _assert_cpu_budget_covers_parallelism(cpu, wall, PARALLEL_WORKERS)
    assert cpu > wall


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
@pytest.mark.parametrize('wall', [30, 60, 120, 600, 3600])
def test_finding6_parallel_workers_cpu_cap_covers_wall_clock_all_scales(monkeypatch, wall):
    _clear_cpu_env(monkeypatch)
    cpu = _cpu_limit_soft(_Settings(task_cpu_limit_seconds=0), wall)
    _assert_cpu_budget_covers_parallelism(cpu, wall, PARALLEL_WORKERS)


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_finding6_single_process_still_has_a_finite_upper_bound(monkeypatch):
    """b) 放宽 CPU 上限不能退化成「不设限」：单进程也必须撞得到有限上界。"""
    _clear_cpu_env(monkeypatch)
    cpu = _cpu_limit_soft(_Settings(task_cpu_limit_seconds=0), 300)
    assert isinstance(cpu, int) and cpu > 0
    # 有界：与墙钟线性相关（系数 = 并发系数），不是无穷也不是任意大
    assert cpu == _cpu_limit_soft(_Settings(task_cpu_limit_seconds=0), 300)
    assert cpu < 300 * 100


@pytest.mark.skipif(sys.platform == 'win32', reason='RLIMIT_* 仅 POSIX 语义')
def test_finding6_legacy_formula_would_fail_the_same_invariant(monkeypatch):
    """c) 反证：旧公式 int(wall)+60 在同一条不变量下为红。"""
    legacy_cpu = lambda wall: int(wall) + 60  # noqa: E731 — 旧口径，仅作反证
    with pytest.raises(AssertionError, match='早于墙钟'):
        _assert_cpu_budget_covers_parallelism(legacy_cpu(300), 300, 4)
    # 旧公式在单路串行下恰好通过——这正是它「看起来没问题」的原因
    _assert_cpu_budget_covers_parallelism(legacy_cpu(300), 300, 1)
    # 新口径两种并行度都通过
    new_cpu = _cpu_limit_soft(_Settings(task_cpu_limit_seconds=0), 300)
    _assert_cpu_budget_covers_parallelism(new_cpu, 300, 4)
    _assert_cpu_budget_covers_parallelism(new_cpu, 300, 1)


# ---------------------------------------------------------------------------
# 发现 6：公式、常量与 env 旋钮（与 node process-rlimits.ts 同一套名字/默认值）
# ---------------------------------------------------------------------------

def test_finding6_env_names_are_the_cross_side_contract():
    """env 名是跨端契约：node 与 python 必须逐字相同，运维只记一套名字。"""
    assert ALLOWANCE_ENV == 'TASK_CPU_CONCURRENCY_ALLOWANCE'
    assert MARGIN_ENV == 'TASK_CPU_LIMIT_MARGIN_SECONDS'
    assert CPU_CONCURRENCY_ALLOWANCE == 4
    assert CPU_LIMIT_MARGIN_SECONDS == 60


def test_finding6_default_formula_values(monkeypatch):
    _clear_cpu_env(monkeypatch)
    assert derive_cpu_limit_seconds(300) == 1260      # 旧口径 360
    assert derive_cpu_limit_seconds(120) == 540
    assert derive_cpu_limit_seconds(30) == 180
    assert derive_cpu_limit_seconds(3600) == 14460


def test_finding6_fractional_wall_rounds_up_before_scaling(monkeypatch):
    _clear_cpu_env(monkeypatch)
    assert derive_cpu_limit_seconds(0.5) == 1 * 4 + 60
    assert derive_cpu_limit_seconds(60.2) == 61 * 4 + 60
    for wall in (0.5, 1, 7.3, 30, 120.9, 300, 3600, 86400):
        assert derive_cpu_limit_seconds(wall) >= math.ceil(wall)


def test_finding6_unlimited_wall_yields_zero(monkeypatch):
    _clear_cpu_env(monkeypatch)
    assert derive_cpu_limit_seconds(0) == 0
    assert derive_cpu_limit_seconds(-5) == 0
    assert derive_cpu_limit_seconds(float('nan')) == 0
    assert derive_cpu_limit_seconds(float('inf')) == 0
    assert derive_cpu_limit_seconds(None) == 0


def test_finding6_env_knobs_override_defaults(monkeypatch):
    monkeypatch.setenv(ALLOWANCE_ENV, '8')
    monkeypatch.setenv(MARGIN_ENV, '0')
    assert resolve_cpu_concurrency_allowance() == 8
    assert resolve_cpu_limit_margin_seconds() == 0
    assert derive_cpu_limit_seconds(300) == 2400
    # 经 build_rlimit_limits 的真实口径同样生效
    limits = build_rlimit_limits(_Settings(task_cpu_limit_seconds=0), timeout_seconds=300)
    assert limits is not None
    assert limits['RLIMIT_CPU'] == (2400, 2410)


def test_finding6_invalid_env_falls_back_to_defaults(monkeypatch):
    monkeypatch.setenv(ALLOWANCE_ENV, '0')     # 0 会立即打死任务 → 必须回落
    monkeypatch.setenv(MARGIN_ENV, 'abc')
    assert resolve_cpu_concurrency_allowance() == CPU_CONCURRENCY_ALLOWANCE
    assert resolve_cpu_limit_margin_seconds() == CPU_LIMIT_MARGIN_SECONDS


def test_finding6_explicit_args_beat_env(monkeypatch):
    monkeypatch.setenv(ALLOWANCE_ENV, '2')
    monkeypatch.setenv(MARGIN_ENV, '5')
    assert derive_cpu_limit_seconds(100) == 2 * 100 + 5
    assert derive_cpu_limit_seconds(100, allowance=16, margin_seconds=0) == 1600
    # 非法显式值（0 / 负数）按「串行 + 零余量」兜底，绝不产出低于墙钟的上限
    assert derive_cpu_limit_seconds(100, allowance=0, margin_seconds=-1) == 100


# ---------------------------------------------------------------------------
# task-18：darwin 的 RLIMIT_AS 一次性记录
#
# darwin 内核不实现 RLIMIT_AS（setrlimit 恒失败、读回 RLIM_INFINITY）。旧实现
# 每个任务都在 launcher 里刷一行 AUTOCF_LAUNCHER_WARN，日志被同一句淹掉。
# 现在在父进程侧**首次 warn，其后静默**；规格本身不变（Linux 语义一字不改）。
# ---------------------------------------------------------------------------

def _force_platform(monkeypatch, platform: str):
    """把 sandbox 模块看到的 sys.platform 固定成给定值。"""
    monkeypatch.setattr(sandbox, 'sys', type('_Sys', (), {'platform': platform})())


def test_darwin_rlimit_as_is_reported_once_not_per_task(monkeypatch, caplog):
    _force_platform(monkeypatch, 'darwin')
    monkeypatch.setattr(sandbox, '_darwin_rlimit_as_noted', False)
    settings = _Settings()

    with caplog.at_level('WARNING', logger=sandbox.logger.name):
        first = build_rlimit_limits(settings, timeout_seconds=30)
        second = build_rlimit_limits(settings, timeout_seconds=30)
        third = build_rlimit_limits(settings, timeout_seconds=30)

    # 语义不变：三次都照常产出 RLIMIT_AS（launcher 会试、失败后留痕）。
    expected = (2048 * 1024 * 1024, 2048 * 1024 * 1024)
    for limits in (first, second, third):
        assert limits is not None
        assert limits['RLIMIT_AS'] == expected

    # 连续多次构造只产生**一条** RLIMIT_AS 说明。
    notices = [r for r in caplog.records if 'RLIMIT_AS is not enforceable' in r.message]
    assert len(notices) == 1, [r.message for r in caplog.records]


def test_linux_path_never_emits_the_darwin_notice(monkeypatch, caplog):
    """Linux（生产路径）语义一字不改：不产生 darwin 说明，规格照常。"""
    _force_platform(monkeypatch, 'linux')
    monkeypatch.setattr(sandbox, '_darwin_rlimit_as_noted', False)

    with caplog.at_level('WARNING', logger=sandbox.logger.name):
        limits = build_rlimit_limits(_Settings(), timeout_seconds=30)

    assert limits is not None
    assert limits['RLIMIT_AS'] == (2048 * 1024 * 1024, 2048 * 1024 * 1024)
    assert not [r for r in caplog.records if 'RLIMIT_AS is not enforceable' in r.message]
    # Linux 上不应把一次性标记置位（否则真跑到 darwin 会漏掉那条说明）。
    assert sandbox._darwin_rlimit_as_noted is False


# ---------------------------------------------------------------------------
# R12 · task-48：bwrap argv 的**顺序即语义**（此前只断言"包含"，不钉位置）
#
# 变异反证（R12 变异普查）：把 `build_sandbox_cmd` 里任意相邻两项对调
# （`--die-with-parent`/`--unshare-all`、`--unshare-all`/`--share-net`、
# `--ro-bind`/`--bind` …），整套 pytest **全绿**——`test_sandbox_bwrap_wraps_
# command` 只做 `in` 成员判断，而 bwrap 的参数是**位置敏感**的：
#
#   * `--ro-bind / /` 之后的 `--bind <wd> <wd>` 才是"先把全盘只读挂上、再把
#     本任务目录单独覆盖成可写"。两行对调 ⇒ 工作目录先可写、随后被只读挂载
#     覆盖 ⇒ 任务**一个字节都写不进去**（且失败发生在任务内部，执行器只能
#     报"任务失败"，看不出是挂载顺序错了）。
#   * `--unshare-all` 之后的 `--share-net` 才表示"其余命名空间全隔离、唯独
#     共享网络"。对调 ⇒ 网络也被 unshare ⇒ 所有要出网的任务（pip/npm/API）
#     静默断网。
#   * `--die-with-parent` 必须在内层命令之前，否则 bwrap 退出后任务进程成孤儿。
#
# 这三条都是"跑得下去但跑错"族：没有异常、没有错误码，只有行为不同。
# ---------------------------------------------------------------------------

@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap 仅 Linux')
def test_sandbox_bwrap_argv_order_is_semantic(monkeypatch):
    """钉住 bwrap argv 的**相对顺序**（成员判断抓不到的语义）。"""
    settings = _Settings(task_sandbox='bwrap')
    monkeypatch.setattr('sandbox._get_settings', lambda: settings)
    monkeypatch.setattr('sandbox.shutil.which', lambda _name: '/usr/bin/bwrap')
    cmd = build_sandbox_cmd(['python', 'main.py'], Path('/tmp/work'))

    def idx(flag):
        assert flag in cmd, f'bwrap argv 缺少 {flag}'
        return cmd.index(flag)

    # ① 全盘只读挂载必须在工作目录可写挂载**之前**：后挂的覆盖先挂的。
    assert idx('--ro-bind') < idx('--bind'), (
        '--ro-bind 必须在 --bind 之前：对调后工作目录被只读挂载覆盖，任务无法写盘')

    # ② 命名空间全隔离必须在共享网络之前：后置的 --share-net 才把网络放回来。
    assert idx('--unshare-all') < idx('--share-net'), (
        '--share-net 必须在 --unshare-all 之后：对调后网络也被 unshare，任务静默断网')

    # ③ die-with-parent 必须早于任何挂载/命令（否则任务进程成孤儿）。
    assert idx('--die-with-parent') < idx('--ro-bind')

    # ④ `--` 分隔符必须**恰好**在真实命令之前（最后一个选项之后）。
    sep = cmd.index('--')
    assert cmd[sep + 1:] == ['python', 'main.py']
    assert sep == len(cmd) - 3


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap 仅 Linux')
def test_sandbox_bwrap_mounts_tmpfs_tmp_before_binds_and_exposes_tmp_interpreter(
    monkeypatch, tmp_path
):
    """P1 regression: --tmpfs /tmp must precede --bind/--ro-bind even when
    work_dir_root is outside /tmp, and /tmp-resident interpreters must receive
    --ro-bind so they are not hidden behind PrivateTmp (ENOENT)."""
    work_root = tmp_path / 'data-tasks'
    wd = work_root / 'exec-1'
    wd.mkdir(parents=True)
    # Use a real directory path outside /tmp for work_dir_root if tmp_path is under /tmp
    outside_root = Path('/var/lib/acf-test-tasks')
    outside_wd = outside_root / 'exec-1'

    settings = _Settings(task_sandbox='bwrap')
    settings.work_dir = str(outside_root)
    monkeypatch.setattr('sandbox._get_settings', lambda: settings)
    monkeypatch.setattr('sandbox.shutil.which', lambda _name: '/usr/bin/bwrap')

    tmp_interp_prefix = Path('/tmp/acf-uv-pool/cpython-3.12')
    tmp_interp_bin = tmp_interp_prefix / 'bin' / 'python3'
    argv = build_sandbox_cmd([str(tmp_interp_bin), 'main.py'], outside_wd)

    def find_pair(flag, val):
        for i in range(len(argv) - 1):
            if argv[i] == flag and argv[i + 1] == val:
                return i
        raise AssertionError(f'missing {flag} {val!r} in {argv!r}')

    tmpfs_tmp_idx = find_pair('--tmpfs', '/tmp')
    tmpfs_work_idx = find_pair('--tmpfs', str(outside_root))
    bind_wd_idx = find_pair('--bind', str(outside_wd))
    ro_interp_idx = find_pair('--ro-bind', str(tmp_interp_prefix))

    assert tmpfs_tmp_idx < bind_wd_idx
    assert tmpfs_work_idx < bind_wd_idx
    assert tmpfs_tmp_idx < ro_interp_idx
    assert argv[ro_interp_idx:ro_interp_idx + 3] == [
        '--ro-bind', str(tmp_interp_prefix), str(tmp_interp_prefix),
    ]

    # Direct file in /tmp must only --ro-bind that file, never all of /tmp
    direct_argv = build_sandbox_cmd(['/tmp/python3', 'main.py'], outside_wd)
    ro_pairs = [
        (direct_argv[i + 1], direct_argv[i + 2])
        for i in range(len(direct_argv) - 2)
        if direct_argv[i] == '--ro-bind'
    ]
    assert ('/tmp/python3', '/tmp/python3') in ro_pairs
    assert ('/tmp', '/tmp') not in ro_pairs

    # Task venv under work_dir_root whose pyvenv.cfg home lives under /tmp
    # must receive --ro-bind for BOTH the venv and the /tmp base interpreter.
    venv_dir = work_root / '.venvs' / 'task-99'
    (venv_dir / 'bin').mkdir(parents=True)
    venv_py = venv_dir / 'bin' / 'python3'
    venv_py.write_text('#!/bin/sh\n', encoding='utf-8')
    (venv_dir / 'pyvenv.cfg').write_text(
        f'home = {tmp_interp_prefix / "bin"}\n', encoding='utf-8'
    )
    settings_real = _Settings(task_sandbox='bwrap')
    settings_real.work_dir = str(work_root)
    monkeypatch.setattr('sandbox._get_settings', lambda: settings_real)

    venv_argv = build_sandbox_cmd([str(venv_py), 'main.py'], wd)
    venv_ro_pairs = [
        (venv_argv[i + 1], venv_argv[i + 2])
        for i in range(len(venv_argv) - 2)
        if venv_argv[i] == '--ro-bind'
    ]
    assert (str(venv_dir), str(venv_dir)) in venv_ro_pairs
    assert (str(tmp_interp_prefix), str(tmp_interp_prefix)) in venv_ro_pairs
    assert venv_argv.index('--tmpfs') < venv_argv.index('--bind')

