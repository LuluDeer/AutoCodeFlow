"""RLIMIT_AS 的**显式平台口径**（真跑断言共用）。

## 为什么需要这个模块（2026-12-03，Round 2 task-12）

``RLIMIT_AS``（地址空间上限）在 **Linux** 上是内核真实现的硬闸：设 512MB 后
子进程 ``getrlimit`` 读回 ``(536870912, 536870912)``，超限的 ``mmap`` 直接
ENOMEM。**macOS（Darwin）不实现它**：内核把该资源的当前值恒报
``RLIM_INFINITY``，``setrlimit`` 任何有限值都以
``ValueError: current limit exceeds maximum limit`` 失败——这不是配置错，
也不是 launcher 的缺陷，而是该平台没有这个原语（与 win32 无 ``resource``
同属平台事实）。

因此「任务子进程拿到 512MB 的 RLIMIT_AS」这条断言在 macOS 上**必然不成立**。
把它无条件写成 512MB 会让本地开发机（macOS 27 / arm64）红、而 Linux CI 绿，
两边看到的结论相反。正确做法是**把平台口径写进测试**：

* Linux（生产路径，容器）——严格断言 512MB，语义一字不改；
* macOS——断言「降级为 RLIM_INFINITY **且** launcher 打了
  ``AUTOCF_LAUNCHER_WARN``」：上限没生效这件事必须**可见**（不许静默），
  而内存防线在该平台上由 ``task_memory_watchdog``（RSS 树采样，读
  ``/proc``，macOS 上同样不采样 ⇒ 明确记录为平台缺口）承担。

降级可见性比「恰好等于 512MB」更重要：静默变成「无上限执行」正是
``task_launcher`` 头注里 fail-visible 纪律要防的形态。
"""
from __future__ import annotations

import resource
import sys

#: launcher 对未生效上限的标记前缀（与 task_launcher.WARN_MARKER 同字面量；
#: 这里独立写死而不是 import launcher，避免测试支持模块反向依赖被测脚本）。
LAUNCHER_WARN_MARKER = 'AUTOCF_LAUNCHER_WARN'

#: macOS 上 RLIMIT_AS 不可施加（内核不实现该资源）。理由见模块 docstring。
ADDRESS_SPACE_UNENFORCEABLE = sys.platform == 'darwin'


def assert_address_space_limit(
    observed: list[int],
    requested: int,
    *,
    launcher_output: str,
) -> None:
    """按平台断言子进程实测到的 RLIMIT_AS（soft, hard）。

    ``launcher_output`` 是 launcher 的 stderr（test_task_launcher 里是
    ``proc.stderr``；test_exec_02 里是合并后的任务日志）——降级必须留痕。
    """
    if ADDRESS_SPACE_UNENFORCEABLE:
        assert observed == [resource.RLIM_INFINITY, resource.RLIM_INFINITY], (
            'macOS 不实现 RLIMIT_AS：子进程应读回 RLIM_INFINITY，'
            f'实测 {observed}'
        )
        # 关键：降级必须可见。launcher 的 apply_limits 对每条失败项打 WARN，
        # 缺这条就等于「静默无上限执行」。
        assert f'{LAUNCHER_WARN_MARKER}: setrlimit(RLIMIT_AS' in launcher_output, (
            'RLIMIT_AS 未生效时必须由 launcher 打 AUTOCF_LAUNCHER_WARN；'
            f'实际输出：{launcher_output!r}'
        )
        return
    # Linux 生产路径：严格断言，语义与改动前逐字相同。
    assert observed == [requested, requested], (
        f'RLIMIT_AS 应被设为 {requested}，实测 {observed}'
    )
