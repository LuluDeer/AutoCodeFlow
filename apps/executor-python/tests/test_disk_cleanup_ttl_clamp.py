"""R19/task-79：`disk_cleanup_ttl_days` 钳到**死信对账窗口**（``[1, 30]``）。

## 为什么

`config.py::Settings.disk_cleanup_ttl_days` 此前**没有 validator**，
`maintenance.py::cleanup_work_dir` 只做 ``max(1, settings.disk_cleanup_ttl_days)``
⇒ 可配域是 ``[1, ∞)``。而 admin 的 ``GET /executors/:address/terminal-states``
只回查 30 天（`TERMINAL_STATES_MAX_LOOKBACK_MS` 硬钳，`executor.controller.ts`），
死信文件却由本字段清扫（``<work_dir>/callbacks/dead-letter``）——配到 31d 就
「死信活得比查询窗口长」，永远对不上账：回收不掉，运维在 admin 侧也看不见。

## 口径（三端同一个数）

* admin `executor-numeric-contract.util.ts::DEAD_LETTER_TTL_MAX_DAYS = 30` 是
  契约事实源，`clampDeadLetterTtlDays` 是给 node/python 的**逐字实现规格**；
* node `config.ts::DEAD_LETTER_TTL_MAX_DAYS = 30`，`logRetentionDays` 按同口径
  钳制（R19/task-77 已落地）；
* python 本文件测的 `config.py::DEAD_LETTER_TTL_MAX_DAYS = 30` + validator。

边界语义与 admin 的 ``clampDeadLetterTtlDays`` 逐条一致（``parseInt`` 口径）：

===========  ======  ======
env 值        生效值  warn
===========  ======  ======
未设置        7       否
``7``         7       否
``1``         1       否
``30``        30      否
``0``         1       否
``-1``        1       否
``abc``       7       是（非法→默认）
``''``        7       是（非法→默认）
``31``        30      是（钳到上限）
``999``       30      是（钳到上限）
===========  ======  ======

反证：把 `config.py` 里 `_clamp_disk_cleanup_ttl_days` 的 decorator + 函数体
删掉（回到「裸字段」），``31`` / ``999`` / ``0`` 三例会红（实测，见交付说明）。
"""
from __future__ import annotations

import logging
import os
import time
from pathlib import Path

import pytest

from config import DEAD_LETTER_TTL_MAX_DAYS, Settings

_ENV_KEY = 'DISK_CLEANUP_TTL_DAYS'
_LOGGER_NAME = 'config'


def _settings_from_env(monkeypatch, raw: str | None) -> Settings:
    """按**真实 env 路径**构造 Settings（不是直接传 kwarg）。

    env 源给出的永远是字符串——这正是运维踩坑的形态（``31`` / ``abc``），
    所以必须走 `monkeypatch.setenv` 而不是 `Settings(disk_cleanup_ttl_days=31)`。
    `_env_file=None` 切断开发机 `.env`（`SELFTEST_SKIP_ENV_FILE` 已在 conftest
    里默认置 1，这里再显式一层，单跑本文件也隔离）。
    """
    if raw is None:
        monkeypatch.delenv(_ENV_KEY, raising=False)
    else:
        monkeypatch.setenv(_ENV_KEY, raw)
    return Settings(_env_file=None)


def _warnings(caplog) -> list[logging.LogRecord]:
    """只取 `config` logger 自己的 WARNING+（不把三方库噪声算进来）。"""
    return [
        record
        for record in caplog.records
        if record.name == _LOGGER_NAME and record.levelno >= logging.WARNING
    ]


# ---------------------------------------------------------------------------
# ① 契约常量本身
# ---------------------------------------------------------------------------

def test_dead_letter_ttl_max_days_is_thirty() -> None:
    """常量值 30（跨端同值断言在 test_cross_runtime_constant_parity.py）。"""
    assert DEAD_LETTER_TTL_MAX_DAYS == 30


def test_field_default_is_still_seven_days(monkeypatch, caplog) -> None:
    """默认值不变：未设置 env ⇒ 7d，且**不** warn（默认档是合法配置）。"""
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        settings = _settings_from_env(monkeypatch, None)
    assert settings.disk_cleanup_ttl_days == 7
    assert _warnings(caplog) == []


# ---------------------------------------------------------------------------
# ② 边界语义逐例（与 admin clampDeadLetterTtlDays 同口径）
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    ('raw', 'expected', 'should_warn'),
    [
        ('7', 7, False),      # 默认档：不 warn
        ('1', 1, False),      # 下界本身合法
        ('30', 30, False),    # 上界本身合法（== 死信对账窗口）
        ('0', 1, False),      # 0 → 1（0 会让清扫停摆）
        ('-1', 1, False),     # 负数 → 1（否则等于「删除一切」）
        ('-999', 1, False),
        ('abc', 7, True),     # 非法 → 默认 7
        ('', 7, True),        # 空串 → 默认 7（node envInt 同口径）
        ('31', 30, True),     # 超上限 1 天即钳
        ('999', 30, True),
    ],
)
def test_ttl_clamp_boundary_semantics(
    monkeypatch, caplog, raw: str, expected: int, should_warn: bool
) -> None:
    """`0`→1、负数→1、`abc`→7、`7`→7 不 warn、`31`/`999`→30 且 warn。"""
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        settings = _settings_from_env(monkeypatch, raw)
    assert settings.disk_cleanup_ttl_days == expected, (
        f'{_ENV_KEY}={raw!r} 应生效为 {expected}d，实际 {settings.disk_cleanup_ttl_days}d'
    )
    assert len(_warnings(caplog)) == (1 if should_warn else 0), (
        f'{_ENV_KEY}={raw!r} 的 warn 条数不符（期望 {1 if should_warn else 0} 条）：'
        f'{[r.getMessage() for r in _warnings(caplog)]}'
    )


def test_over_cap_warning_names_the_cap_and_the_reason(monkeypatch, caplog) -> None:
    """>30 的 warn 必须**一次**说清「钳到 30」与「为什么是 30」。"""
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        settings = _settings_from_env(monkeypatch, '999')
    assert settings.disk_cleanup_ttl_days == DEAD_LETTER_TTL_MAX_DAYS
    records = _warnings(caplog)
    assert len(records) == 1, f'必须只 warn 一次，实际 {len(records)} 条'
    message = records[0].getMessage()
    assert '999' in message
    assert '钳到 30d' in message
    # 原因必须可读：死信对账窗口 = admin terminal-states 的 30d 回查。
    assert 'terminal-states' in message
    assert '30d' in message


def test_invalid_value_warning_names_the_fallback(monkeypatch, caplog) -> None:
    """非法值回落默认 7d 时必须留痕（否则「手滑」与「有意配 7」不可区分）。"""
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        settings = _settings_from_env(monkeypatch, 'abc')
    assert settings.disk_cleanup_ttl_days == 7
    records = _warnings(caplog)
    assert len(records) == 1
    assert '不是整数' in records[0].getMessage()
    assert '7d' in records[0].getMessage()


@pytest.mark.parametrize(
    ('raw', 'expected'),
    [
        ('31abc', 30),   # parseInt 前缀口径：31 → 钳 30
        ('7.9', 7),      # parseInt 前缀口径：7（不是 7.9 四舍五入）
        (' 42 ', 30),    # 前后空白照常解析
        ('+5', 5),       # 显式正号
    ],
)
def test_ttl_parsing_matches_admin_parse_int(
    monkeypatch, raw: str, expected: int
) -> None:
    """字符串解析必须与 admin `clampDeadLetterTtlDays` 的 `parseInt` 同口径。

    严格 `int()` 会把 `"31abc"` / `"7.9"` 判成非法并回落 7——同一份 env 在
    node 与 python 上会得到不同天数，属于跨端漂移。
    """
    settings = _settings_from_env(monkeypatch, raw)
    assert settings.disk_cleanup_ttl_days == expected


def test_non_env_types_fall_back_or_truncate(caplog) -> None:
    """非字符串来源（直接构造 Settings）也必须守住同一条边界。

    * `True`：bool 是 int 子类，不拦就会被当 1 天（一启动就清空工作目录）；
    * `None` / 其它类型：不是数字 ⇒ 回落默认 7；
    * `31.9`：`Math.trunc` 口径 ⇒ 31 ⇒ 钳 30（与 admin 对 number 的处理一致）。
    """
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert Settings(
            _env_file=None, disk_cleanup_ttl_days=True
        ).disk_cleanup_ttl_days == 7
        assert Settings(
            _env_file=None, disk_cleanup_ttl_days=None
        ).disk_cleanup_ttl_days == 7
        assert Settings(
            _env_file=None, disk_cleanup_ttl_days=31.9
        ).disk_cleanup_ttl_days == 30
    assert len(_warnings(caplog)) == 3, (
        f'三次非法/越界输入各应 warn 一次：{[r.getMessage() for r in _warnings(caplog)]}'
    )


# ---------------------------------------------------------------------------
# ③ 钳制结果真的作用到清扫（不是「只在配置里好看」）
# ---------------------------------------------------------------------------

def _age(path, days: float) -> None:
    stamp = time.time() - days * 24 * 60 * 60
    os.utime(path, (stamp, stamp))


def _dead_letter(work_root, name: str, age_days: float) -> Path:
    target = work_root / 'callbacks' / 'dead-letter' / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('{}')
    _age(target, age_days)
    return target


def test_clamped_ttl_is_what_the_sweep_uses(tmp_path, monkeypatch) -> None:
    """env=31 ⇒ 生效 30d ⇒ 31 天前的死信被回收、29 天前的留下。

    这条把「配置钳制」与「磁盘后果」接上：只断言 ``== 30`` 的话，一个
    「validator 改了但 maintenance 读的是别的字段」的回归仍然全绿。
    """
    import maintenance
    from config import settings as live_settings

    clamped = _settings_from_env(monkeypatch, '31')
    assert clamped.disk_cleanup_ttl_days == 30

    monkeypatch.setattr(live_settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(
        live_settings, 'disk_cleanup_ttl_days', clamped.disk_cleanup_ttl_days
    )

    expired = _dead_letter(tmp_path, 'callback-1000-0.json', age_days=31)
    fresh = _dead_letter(tmp_path, 'callback-2000-0.json', age_days=29)

    counts = maintenance.cleanup_work_dir()  # 无参路径 = 生产定时任务路径

    assert not expired.exists(), '31 天前的死信必须被 30d 窗口回收'
    assert fresh.exists(), '29 天前的死信仍在窗口内，不能误删'
    assert counts['deadLetters'] == 1
