"""R18/task-74：`_truncate_logs` 的 marker 也必须计入 max_chars 预算。

改前实测：`CALLBACK_LOGS_MAX_CHARS=512000` 时 `_truncate_logs('x'*600000)`
输出 **512039** 字符（`half = max_length // 2` 没有扣除 marker 的 39 字符），
超过 admin `CallbackItemDto.logs` 的 `@MaxLength(512_000)`，整批回调 400。
修复后任何 max_chars 下都必须满足 `len(out) <= max_chars`。
"""
from __future__ import annotations

import pytest

from config import settings
from routers import execute as execute_module


@pytest.mark.parametrize('max_chars', [10_000, 512_000])
def test_truncate_logs_output_never_exceeds_max_chars(monkeypatch, max_chars):
    """默认 10k 与配置到 admin 上限 512k 都不允许 marker overshoot。"""
    monkeypatch.setattr(settings, 'callback_logs_max_chars', max_chars)
    text = 'HEAD' + 'x' * (max_chars + 100_000) + 'TAIL'
    out = execute_module._truncate_logs(text)

    assert len(out) <= max_chars, (
        f'_truncate_logs 输出 {len(out)} 字符，超过 max_chars={max_chars}'
    )
    assert 'truncated' in out
    assert f'total {len(text)} chars' in out
    # 头尾都必须保留（尾部诊断价值最高）。
    assert out.startswith('HEAD')
    assert out.endswith('TAIL')


def test_truncate_logs_under_limit_unchanged(monkeypatch):
    monkeypatch.setattr(execute_module, '_callback_logs_max_chars', lambda: 100)
    text = 'short-enough'
    assert execute_module._truncate_logs(text) == text


def test_truncate_logs_exact_limit_unchanged(monkeypatch):
    monkeypatch.setattr(execute_module, '_callback_logs_max_chars', lambda: 100)
    text = 'x' * 100
    assert execute_module._truncate_logs(text) == text


def test_truncate_logs_max_smaller_than_marker_returns_marker_prefix(monkeypatch):
    """边界：max_chars 比 marker 还短 ⇒ 返回 marker 前缀，长度 ≤ max_chars。"""
    monkeypatch.setattr(execute_module, '_callback_logs_max_chars', lambda: 10)
    out = execute_module._truncate_logs('x' * 100)

    assert len(out) == 10
    assert out == '\n...[trunc'


def test_truncate_logs_zero_max_returns_empty(monkeypatch):
    """边界：max_chars <= 0（配置读取处不会出现，纯防御）⇒ 空串。"""
    monkeypatch.setattr(execute_module, '_callback_logs_max_chars', lambda: 0)
    assert execute_module._truncate_logs('x' * 100) == ''


def test_truncate_logs_one_over_limit_stays_within_budget(monkeypatch):
    """刚好超 1 字符也必须收进预算（不能因 half 取整而溢出）。"""
    monkeypatch.setattr(execute_module, '_callback_logs_max_chars', lambda: 100)
    out = execute_module._truncate_logs('x' * 101)

    assert len(out) <= 100
    assert 'truncated' in out
