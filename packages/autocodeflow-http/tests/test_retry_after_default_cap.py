"""F5 regression tests: RetryConfig caps server-directed Retry-After by default.

旧行为（显式 ``max_retry_after_sec=None``）仍逐字遵从 Retry-After；默认配置
则把等待钳到 300s 以内，同时不放大较小的服务端提示，也不改变 ``max_wait_sec``
对自身指数退避的上限语义。
"""
from __future__ import annotations

import asyncio
from concurrent.futures import Future
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime

import httpx
import pytest
from tenacity import RetryCallState, wait_exponential

import autocodeflow_http.client as client_mod
from autocodeflow_http import AutoFlowHttpClient, RetryConfig
from autocodeflow_http.client import (
    BACKOFF_JITTER_SEC,
    DEFAULT_MAX_RETRY_AFTER_SEC,
    _WaitWithRetryAfter,
)

BASE = "http://api.example.com"


def _retry_state(raw: str | None, *, attempt_number: int = 1) -> RetryCallState:
    """Build a tenacity RetryCallState for a Retry-After response (or none)."""
    state = RetryCallState(None, None, (), {})
    state.attempt_number = attempt_number
    if raw is not None:
        request = httpx.Request("GET", BASE + "/data")
        response = httpx.Response(429, headers={"Retry-After": raw}, request=request)
        exc = httpx.HTTPStatusError(
            "429 Too Many Requests", request=request, response=response
        )
        outcome: Future = Future()
        outcome.set_exception(exc)
        state.outcome = outcome
    else:
        state.outcome = None
    return state


def _strategy(
    *,
    max_retry_after_sec: float | None,
    min_wait_sec: float = 1.0,
    max_wait_sec: float = 30.0,
    jitter_sec: float = 0.0,
) -> _WaitWithRetryAfter:
    return _WaitWithRetryAfter(
        wait_exponential(multiplier=min_wait_sec, max=max_wait_sec),
        max_retry_after_sec,
        jitter_sec=jitter_sec,
    )


class TestRetryAfterDefaultCap:
    """F5: default 300s server-directed ceiling; explicit None keeps old code."""

    def test_default_config_is_finite_300s(self):
        assert DEFAULT_MAX_RETRY_AFTER_SEC == 300.0
        assert RetryConfig().max_retry_after_sec == 300.0

    def test_explicit_none_is_preserved(self):
        assert RetryConfig(max_retry_after_sec=None).max_retry_after_sec is None

    def test_wait_strategy_default_matches_config_default(self):
        strategy = _WaitWithRetryAfter(wait_exponential(multiplier=1.0, max=30.0))
        assert strategy._max_retry_after == DEFAULT_MAX_RETRY_AFTER_SEC
        assert strategy(_retry_state("3600")) <= 300.0

    def test_default_config_clamps_3600_to_300_even_with_worst_case_jitter(
        self, monkeypatch
    ):
        cfg = RetryConfig()
        # Force maximum jitter so the assertion proves the returned wait
        # (including jitter) cannot pierce the 300s ceiling.
        monkeypatch.setattr(client_mod.random, "uniform", lambda low, high: high)
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            min_wait_sec=cfg.min_wait_sec,
            max_wait_sec=cfg.max_wait_sec,
            jitter_sec=BACKOFF_JITTER_SEC,
        )
        wait = strategy(_retry_state("3600"))
        assert wait <= 300.0
        assert wait == pytest.approx(300.0)

    def test_explicit_none_does_not_clamp_large_retry_after(self):
        cfg = RetryConfig(max_retry_after_sec=None)
        strategy = _strategy(max_retry_after_sec=cfg.max_retry_after_sec)
        assert strategy(_retry_state("3600")) == 3600.0

    def test_explicit_none_still_adds_bounded_jitter(self, monkeypatch):
        cfg = RetryConfig(max_retry_after_sec=None)
        monkeypatch.setattr(client_mod.random, "uniform", lambda low, high: high)
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            jitter_sec=BACKOFF_JITTER_SEC,
        )
        assert strategy(_retry_state("3600")) == 3600.0 + BACKOFF_JITTER_SEC

    def test_small_value_5_is_not_inflated_to_default_cap(self):
        cfg = RetryConfig()
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            min_wait_sec=cfg.min_wait_sec,
            max_wait_sec=cfg.max_wait_sec,
        )
        assert strategy(_retry_state("5")) == 5.0

    def test_small_value_keeps_jitter_below_default_cap(self, monkeypatch):
        cfg = RetryConfig()
        monkeypatch.setattr(client_mod.random, "uniform", lambda low, high: high)
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            jitter_sec=BACKOFF_JITTER_SEC,
        )
        wait = strategy(_retry_state("5"))
        assert 5.0 <= wait <= 5.0 + BACKOFF_JITTER_SEC
        assert wait < 300.0


class TestRetryAfterParsingPreserved:
    """Date / garbage parsing behaviour is unchanged under the default cap."""

    def test_http_date_is_parsed_and_clamped_to_default_cap(self):
        raw = format_datetime(
            datetime.now(timezone.utc) + timedelta(seconds=3600), usegmt=True
        )
        parsed = _WaitWithRetryAfter._parse_retry_after(raw)
        assert parsed is not None and 3500.0 <= parsed <= 3605.0
        cfg = RetryConfig()
        strategy = _strategy(max_retry_after_sec=cfg.max_retry_after_sec)
        assert strategy(_retry_state(raw)) == 300.0

    def test_http_date_within_cap_is_honoured(self):
        raw = format_datetime(
            datetime.now(timezone.utc) + timedelta(seconds=60), usegmt=True
        )
        cfg = RetryConfig()
        strategy = _strategy(max_retry_after_sec=cfg.max_retry_after_sec)
        wait = strategy(_retry_state(raw))
        assert 30.0 < wait <= 60.0

    @pytest.mark.parametrize(
        "raw", ["not-a-date", "Wed, 99 Foo 9999 99:99:99 GMT", "1.5.2"]
    )
    def test_garbage_retry_after_falls_back_to_backoff(self, raw):
        assert _WaitWithRetryAfter._parse_retry_after(raw) is None
        cfg = RetryConfig()
        strategy = _strategy(max_retry_after_sec=cfg.max_retry_after_sec)
        assert strategy(_retry_state(raw)) == 1.0


class TestMaxWaitSecBackoffSemantics:
    """max_wait_sec still caps only our own exponential backoff."""

    def test_max_wait_sec_caps_exponential_backoff_without_header(self):
        cfg = RetryConfig()
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            min_wait_sec=cfg.min_wait_sec,
            max_wait_sec=cfg.max_wait_sec,
        )
        state = _retry_state(None, attempt_number=10)
        assert strategy(state) == 30.0

    def test_own_backoff_above_small_retry_after_is_not_reduced(self):
        cfg = RetryConfig()
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            min_wait_sec=cfg.min_wait_sec,
            max_wait_sec=cfg.max_wait_sec,
        )
        state = _retry_state("5", attempt_number=10)
        assert strategy(state) == 30.0

    def test_cap_does_not_pull_down_larger_configured_max_wait(self):
        cfg = RetryConfig(max_wait_sec=500.0, max_retry_after_sec=300.0)
        strategy = _strategy(
            max_retry_after_sec=cfg.max_retry_after_sec,
            min_wait_sec=cfg.min_wait_sec,
            max_wait_sec=cfg.max_wait_sec,
        )
        state = _retry_state("3600", attempt_number=10)
        assert strategy(state) == 500.0


class TestClientDefaultRetryAfterCap:
    """Client wiring: default RetryConfig caps the actual tenacity sleep."""

    @pytest.mark.asyncio
    async def test_default_client_sleep_is_capped_at_300(self, respx_mock, monkeypatch):
        sleeps: list[float] = []

        async def fake_sleep(seconds: float) -> None:
            sleeps.append(seconds)

        route = respx_mock.get(BASE + "/data").mock(
            side_effect=[
                httpx.Response(429, headers={"Retry-After": "3600"}),
                httpx.Response(200, json={"ok": True}),
            ]
        )
        client = AutoFlowHttpClient(base_url=BASE)
        try:
            with monkeypatch.context() as m:
                m.setattr(asyncio, "sleep", fake_sleep)
                resp = await client.get("/data")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 2
        assert len(sleeps) == 1
        assert sleeps[0] <= 300.0

    @pytest.mark.asyncio
    async def test_explicit_none_client_sleep_stays_verbatim(
        self, respx_mock, monkeypatch
    ):
        sleeps: list[float] = []

        async def fake_sleep(seconds: float) -> None:
            sleeps.append(seconds)

        route = respx_mock.get(BASE + "/data").mock(
            side_effect=[
                httpx.Response(429, headers={"Retry-After": "3600"}),
                httpx.Response(200, json={"ok": True}),
            ]
        )
        client = AutoFlowHttpClient(
            base_url=BASE,
            retry_config=RetryConfig(
                max_retries=1,
                min_wait_sec=0.001,
                max_wait_sec=0.002,
                max_retry_after_sec=None,
            ),
        )
        try:
            with monkeypatch.context() as m:
                m.setattr(asyncio, "sleep", fake_sleep)
                resp = await client.get("/data")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 2
        assert len(sleeps) == 1
        assert 3600.0 <= sleeps[0] <= 3600.0 + BACKOFF_JITTER_SEC
