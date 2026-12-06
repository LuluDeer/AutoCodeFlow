"""Unit tests for autocodeflow-http client."""
from __future__ import annotations

import pytest
import pytest_asyncio
import httpx
from unittest.mock import AsyncMock, MagicMock, patch

from autocodeflow_http import (
    ApiHttpStatusError,
    AutoFlowHttpClient,
    CircuitBreaker,
    CircuitBreakerOpenError,
    DEFAULT_MAX_RESPONSE_BYTES,
    ResponseTooLargeError,
    RetryConfig,
    SAFE_METHODS,
)


class TestCircuitBreaker:
    """Tests for the CircuitBreaker class."""

    def test_initially_closed(self):
        breaker = CircuitBreaker(failure_threshold=3)
        assert not breaker.is_open

    def test_opens_after_threshold(self):
        breaker = CircuitBreaker(failure_threshold=3, reset_timeout_sec=999)
        for _ in range(3):
            breaker.failure()
        assert breaker.is_open

    def test_resets_on_success(self):
        breaker = CircuitBreaker(failure_threshold=2, reset_timeout_sec=999)
        breaker.failure()
        breaker.failure()
        assert breaker.is_open
        breaker.success()
        assert not breaker.is_open

    def test_half_open_after_timeout(self, monkeypatch):
        import time
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=1)
        breaker.failure()
        assert breaker.is_open
        # Simulate time passing beyond reset_timeout_sec
        monkeypatch.setattr(time, "monotonic", lambda: breaker._last_failure_time + 2)
        assert not breaker.is_open  # half_open => allows probe


class TestRetryConfig:
    """Tests for RetryConfig defaults."""

    def test_default_values(self):
        cfg = RetryConfig()
        assert cfg.max_retries == 3
        assert cfg.min_wait_sec == 1.0
        assert cfg.max_wait_sec == 30.0
        assert 500 in cfg.retryable_statuses
        assert 429 in cfg.retryable_statuses
        # U4: safe-methods-only retry is the safe default.
        assert cfg.safe_methods_only is True

    def test_custom_values(self):
        cfg = RetryConfig(max_retries=5, retryable_statuses=(503,))
        assert cfg.max_retries == 5
        assert cfg.retryable_statuses == (503,)

    def test_safe_methods_only_can_be_disabled(self):
        cfg = RetryConfig(safe_methods_only=False)
        assert cfg.safe_methods_only is False


class TestTimeoutConfig:
    """2026-12-07 Python SDK 审计：timeout_sec 必须为正有限秒数。

    修前 ``timeout_sec=None`` 会原样进入 ``httpx.AsyncClient``，等于关闭全部
    超时（挂死连接可把任务拖到外层杀掉）；0/负数会让请求立即超时，inf/nan
    则会污染超时配置。统一在构造时拒绝，默认 30s 保持不变。
    """

    def test_default_timeout_is_30_seconds(self):
        client = AutoFlowHttpClient()
        assert client._timeout == 30.0

    @pytest.mark.parametrize(
        "bad", [None, 0, -1, float("inf"), float("-inf"), float("nan")]
    )
    def test_rejects_none_non_finite_and_non_positive(self, bad):
        with pytest.raises(ValueError, match="timeout_sec"):
            AutoFlowHttpClient(timeout_sec=bad)

    def test_rejects_non_numeric(self):
        with pytest.raises(ValueError, match="timeout_sec"):
            AutoFlowHttpClient(timeout_sec="30")  # type: ignore[arg-type]

    def test_accepts_positive_fractional_seconds(self):
        client = AutoFlowHttpClient(timeout_sec=0.5)
        assert client._timeout == 0.5


class TestConnectionLimits:
    """2026-12-07 Python SDK 审计：可选 httpx.Limits 透传 + 重建不丢失。"""

    @patch("autocodeflow_http.client.httpx.AsyncClient")
    def test_explicit_limits_passed_to_async_client(self, mock_async_client):
        limits = httpx.Limits(max_connections=7, max_keepalive_connections=3)
        fake = MagicMock()
        fake.is_closed = False
        mock_async_client.return_value = fake

        client = AutoFlowHttpClient(base_url="http://api.example.com", limits=limits)
        assert client._get_client() is fake
        mock_async_client.assert_called_once_with(
            timeout=30.0, trust_env=False, limits=limits
        )

    @patch("autocodeflow_http.client.httpx.AsyncClient")
    def test_default_none_omits_limits_kwarg(self, mock_async_client):
        """None 必须省略 kwarg（httpx 默认 100/20）；显式传 None 会崩。"""
        fake = MagicMock()
        fake.is_closed = False
        mock_async_client.return_value = fake

        client = AutoFlowHttpClient(base_url="http://api.example.com")
        client._get_client()
        mock_async_client.assert_called_once_with(timeout=30.0, trust_env=False)
        assert "limits" not in mock_async_client.call_args.kwargs

    @patch("autocodeflow_http.client.httpx.AsyncClient")
    def test_limits_are_reapplied_after_close_and_rebuild(self, mock_async_client):
        limits = httpx.Limits(max_connections=5, max_keepalive_connections=2)
        first = MagicMock()
        first.is_closed = False
        first.aclose = AsyncMock()
        second = MagicMock()
        second.is_closed = False
        second.aclose = AsyncMock()
        mock_async_client.side_effect = [first, second]

        client = AutoFlowHttpClient(base_url="http://api.example.com", limits=limits)
        assert client._get_client() is first
        # 模拟底层 client 被外部关闭 → 惰性重建新 client，Limits 仍须生效。
        first.is_closed = True
        assert client._get_client() is second
        assert mock_async_client.call_count == 2
        assert [
            call.kwargs["limits"] for call in mock_async_client.call_args_list
        ] == [limits, limits]


class TestAutoFlowHttpClient:
    """Tests for AutoFlowHttpClient."""

    @pytest.mark.asyncio
    async def test_get_success(self, respx_mock):
        respx_mock.get("http://api.example.com/data").mock(
            return_value=httpx.Response(200, json={"key": "value"})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        resp = await client.get("/data")
        assert resp.status_code == 200
        assert resp.json() == {"key": "value"}

    @pytest.mark.asyncio
    async def test_post_success(self, respx_mock):
        respx_mock.post("http://api.example.com/items").mock(
            return_value=httpx.Response(201, json={"id": "abc"})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        resp = await client.post("/items", data={"name": "test"})
        assert resp.status_code == 201

    @pytest.mark.asyncio
    async def test_auth_header_added(self, respx_mock):
        route = respx_mock.get("http://api.example.com/secure").mock(
            return_value=httpx.Response(200, json={})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            auth_token="my-token",
            retry_config=RetryConfig(max_retries=0),
        )
        await client.get("/secure")
        request = route.calls.last.request
        assert request.headers.get("authorization") == "Bearer my-token"

    @pytest.mark.asyncio
    async def test_circuit_breaker_blocks_request(self):
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=999)
        breaker.failure()  # trip the breaker immediately
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            circuit_breaker=breaker,
        )
        with pytest.raises(RuntimeError, match="Circuit breaker is open"):
            await client.get("/data")

    @pytest.mark.asyncio
    async def test_set_auth_token(self, respx_mock):
        route = respx_mock.get("http://api.example.com/x").mock(
            return_value=httpx.Response(200, json={})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        client.set_auth_token("new-token")
        await client.get("/x")
        assert route.calls.last.request.headers.get("authorization") == "Bearer new-token"


class TestRetryMethodSafety:
    """U4: auto-retry must stay on safe methods only by default.

    Retrying a POST/PUT/DELETE after a timeout or a 5xx that already
    committed duplicates the side effect on the external service, so
    mutating methods are attempted exactly once unless the caller
    explicitly opts back in via RetryConfig(safe_methods_only=False).
    """

    FAST = dict(max_retries=3, min_wait_sec=0.001, max_wait_sec=0.002)

    @pytest.mark.asyncio
    async def test_safe_methods_constant(self):
        assert SAFE_METHODS == frozenset({"GET", "HEAD", "OPTIONS"})

    @pytest.mark.asyncio
    async def test_post_retryable_status_not_retried_by_default(self, respx_mock):
        route = respx_mock.post("http://api.example.com/items").mock(
            return_value=httpx.Response(503)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        with pytest.raises(httpx.HTTPStatusError):
            await client.post("/items", data={"name": "x"})
        assert route.call_count == 1  # single attempt — no duplicate side effect

    @pytest.mark.asyncio
    async def test_post_connect_error_not_retried_by_default(self, respx_mock):
        route = respx_mock.put("http://api.example.com/items/1").mock(
            side_effect=httpx.ConnectError("boom")
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        with pytest.raises(httpx.ConnectError):
            await client.put("/items/1", data={"name": "x"})
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_get_retryable_status_is_retried(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[httpx.Response(503), httpx.Response(200, json={"ok": True})]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        resp = await client.get("/data")
        assert resp.status_code == 200
        assert route.call_count == 2  # 503 → one retry → 200

    @pytest.mark.asyncio
    async def test_delete_not_retried_by_default(self, respx_mock):
        route = respx_mock.delete("http://api.example.com/items/1").mock(
            return_value=httpx.Response(429)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        with pytest.raises(httpx.HTTPStatusError):
            await client.delete("/items/1")
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_post_retried_when_explicitly_enabled(self, respx_mock):
        route = respx_mock.post("http://api.example.com/items").mock(
            side_effect=[httpx.Response(503), httpx.Response(201, json={"id": "abc"})]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(safe_methods_only=False, **self.FAST),
        )
        resp = await client.post("/items", data={"name": "x"})
        assert resp.status_code == 201
        assert route.call_count == 2  # opt-in restores legacy retry-everything

    @pytest.mark.asyncio
    async def test_401_and_403_are_not_retried_and_return_response(self, respx_mock):
        route = respx_mock.get("http://api.example.com/secure").mock(
            side_effect=[httpx.Response(401), httpx.Response(403)]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )

        assert (await client.get("/secure")).status_code == 401
        assert (await client.get("/secure")).status_code == 403
        assert route.call_count == 2

    @pytest.mark.asyncio
    async def test_get_exhausts_retry_budget_as_max_retries_plus_one_attempts(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            return_value=httpx.Response(503)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=3, min_wait_sec=0.001, max_wait_sec=0.002),
        )

        with pytest.raises(httpx.HTTPStatusError):
            await client.get("/data")
        assert route.call_count == 4

    @pytest.mark.asyncio
    async def test_get_timeout_is_retried_but_post_timeout_is_not(self, respx_mock):
        get_route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[httpx.ReadTimeout("slow"), httpx.Response(200, json={"ok": True})]
        )
        post_route = respx_mock.post("http://api.example.com/items").mock(
            side_effect=httpx.ReadTimeout("slow")
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )

        assert (await client.get("/data")).status_code == 200
        with pytest.raises(httpx.ReadTimeout):
            await client.post("/items", data={"name": "x"})
        assert get_route.call_count == 2
        assert post_route.call_count == 1


# PK-09（DEEP_REVIEW 0ef3bbe）: http client 四项修复回归测试。
class TestPk09ConnectionReuse:
    """PK-09(1): AsyncClient 实例级单例，不每请求新建。"""

    @pytest.mark.asyncio
    async def test_async_client_reused_across_requests(self, respx_mock):
        respx_mock.get("http://api.example.com/a").mock(
            return_value=httpx.Response(200, json={})
        )
        respx_mock.get("http://api.example.com/b").mock(
            return_value=httpx.Response(200, json={})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        await client.get("/a")
        first_client = client._client
        await client.get("/b")
        # 第二次请求复用同一个 AsyncClient 实例（连接池）
        assert client._client is first_client
        assert not client._client.is_closed
        await client.aclose()

    @pytest.mark.asyncio
    async def test_aclose_releases_client_and_allows_lazy_rebuild(self, respx_mock):
        """PK-29：aclose() 必须真正关闭并清空实例级 client，之后请求惰性重建。

        此前只在一个用例末尾调用 aclose() 收尾，从未断言其效果——连接池释放
        与「关闭后再用」这条最容易被误改的生命周期路径零覆盖。
        """
        respx_mock.get("http://api.example.com/a").mock(
            return_value=httpx.Response(200, json={})
        )
        respx_mock.get("http://api.example.com/b").mock(
            return_value=httpx.Response(200, json={})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        await client.get("/a")
        first_client = client._client
        assert first_client is not None

        await client.aclose()
        # 已关闭且引用被清空（不是留着一个 is_closed 的僵尸实例）
        assert first_client.is_closed
        assert client._client is None

        # 关闭后再次请求 → 惰性重建一个**新的** client，功能不受影响
        resp = await client.get("/b")
        assert resp.status_code == 200
        assert client._client is not None
        assert client._client is not first_client
        assert not client._client.is_closed
        await client.aclose()

    @pytest.mark.asyncio
    async def test_aclose_is_idempotent_and_safe_before_any_request(self):
        """PK-29：未发过请求就 aclose() 不应报错；重复 aclose() 也幂等。"""
        client = AutoFlowHttpClient(base_url="http://api.example.com")
        assert client._client is None
        # 从未建过 client —— 直接关停是 no-op，不得抛异常
        await client.aclose()
        assert client._client is None
        # 重复关停同样安全
        await client.aclose()
        assert client._client is None

    @pytest.mark.asyncio
    async def test_get_client_rebuilds_when_externally_closed(self, respx_mock):
        """PK-29：底层 client 被外部关闭时，_get_client() 应重建而非复用死连接。"""
        respx_mock.get("http://api.example.com/a").mock(
            return_value=httpx.Response(200, json={})
        )
        respx_mock.get("http://api.example.com/b").mock(
            return_value=httpx.Response(200, json={})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        await client.get("/a")
        stale = client._client
        # 绕过 aclose() 直接关掉底层实例（模拟外部/超时导致的关闭）
        await stale.aclose()

        rebuilt = client._get_client()
        assert rebuilt is not stale
        assert not rebuilt.is_closed
        # 重建后的 client 仍能正常发请求
        assert (await client.get("/b")).status_code == 200
        await client.aclose()


class TestPk09HalfOpenConcurrency:
    """PK-09(2): half-open 探测同时只允许 1 个在飞。"""

    def test_half_open_allows_one_probe_then_blocks(self):
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=1)
        breaker.failure()  # trip → open
        # 模拟时间流逝 → half_open
        import time
        monkeypatch = pytest.MonkeyPatch()
        monkeypatch.setattr(time, "monotonic", lambda: breaker._last_failure_time + 2)

        # 第一次 is_open → 转入 half_open，允许探测
        assert not breaker.is_open
        # acquire_probe 成功
        assert breaker.acquire_probe() is True
        # 第二个请求 is_open → 探测在飞 → 拒绝
        assert breaker.is_open is True
        monkeypatch.undo()

    def test_probe_success_closes_breaker(self):
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=1)
        breaker.failure()
        import time
        monkeypatch = pytest.MonkeyPatch()
        monkeypatch.setattr(time, "monotonic", lambda: breaker._last_failure_time + 2)
        # 先调 is_open 触发 open→half_open 状态迁移
        assert not breaker.is_open
        assert breaker.acquire_probe() is True
        breaker.success()
        assert breaker._state == "closed"
        assert breaker._probe_in_flight is False
        monkeypatch.undo()


class TestPk09RetryAfter:
    """PK-09(3): 重试时尊重 Retry-After header。"""

    FAST = dict(max_retries=1, min_wait_sec=0.001, max_wait_sec=0.002)

    @pytest.mark.asyncio
    async def test_retry_after_header_influences_wait(self, respx_mock):
        # 第一次返回 429 + Retry-After: 5（秒），第二次 200
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[
                httpx.Response(429, headers={"Retry-After": "0.1"}),
                httpx.Response(200, json={"ok": True}),
            ]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        # 应该成功（retry-after=0.1s 可接受，不超 max_wait 太多但 ≥ base）
        import time
        start = time.monotonic()
        resp = await client.get("/data")
        elapsed = time.monotonic() - start
        assert resp.status_code == 200
        assert route.call_count == 2
        # Retry-After=0.1s 应被尊重（至少等了 ~0.1s）
        assert elapsed >= 0.08

    @pytest.mark.asyncio
    async def test_retry_after_absent_falls_back_to_exponential(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[
                httpx.Response(503),
                httpx.Response(200, json={"ok": True}),
            ]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        resp = await client.get("/data")
        assert resp.status_code == 200
        assert route.call_count == 2


class TestPk09CircuitBreakerExceptionFilter:
    """PK-09(4): 非网络异常不计入熔断失败计数。"""

    @pytest.mark.asyncio
    async def test_non_network_exception_does_not_open_breaker(self, respx_mock):
        breaker = CircuitBreaker(failure_threshold=2, reset_timeout_sec=999)
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            circuit_breaker=breaker,
            retry_config=RetryConfig(max_retries=0),
        )
        # _do 抛 ValueError（非网络异常）→ 不计熔断
        respx_mock.get("http://api.example.com/data").mock(
            side_effect=ValueError("business logic error")
        )
        with pytest.raises(ValueError):
            await client.get("/data")
        # failure_count 仍为 0（非网络异常不计入）
        assert breaker._failure_count == 0
        assert not breaker.is_open

    @pytest.mark.asyncio
    async def test_network_exception_counts_toward_breaker(self, respx_mock):
        breaker = CircuitBreaker(failure_threshold=2, reset_timeout_sec=999)
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            circuit_breaker=breaker,
            retry_config=RetryConfig(max_retries=0),
        )
        respx_mock.get("http://api.example.com/data").mock(
            side_effect=httpx.ConnectError("boom")
        )
        with pytest.raises(httpx.ConnectError):
            await client.get("/data")
        # 网络异常计入 failure_count
        assert breaker._failure_count == 1
        # 再失败一次 → 熔断打开
        with pytest.raises(httpx.ConnectError):
            await client.get("/data")
        assert breaker._failure_count == 2
        assert breaker.is_open
# NETOPT-10-5: 重试/熔断异常集对齐——ReadError（NetworkError 子类）必须可重试；
# RemoteProtocolError（ProtocolError 子类）按模块 docstring 计入熔断失败计数
# （此前两者都不重试、RemoteProtocolError 也不计熔断）。
class TestNetworkErrorExceptionAlignment:
    FAST = dict(max_retries=3, min_wait_sec=0.001, max_wait_sec=0.002)

    @pytest.mark.asyncio
    async def test_read_error_is_retried_for_safe_methods(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[httpx.ReadError("connection lost"), httpx.Response(200, json={"ok": True})]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        resp = await client.get("/data")
        assert resp.status_code == 200
        assert route.call_count == 2  # ReadError -> one retry -> 200

    @pytest.mark.asyncio
    async def test_write_error_is_retried_for_safe_methods(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=[httpx.WriteError("broken pipe"), httpx.Response(200, json={"ok": True})]
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.FAST),
        )
        resp = await client.get("/data")
        assert resp.status_code == 200
        assert route.call_count == 2

    @pytest.mark.asyncio
    async def test_remote_protocol_error_not_retried_but_counts_toward_breaker(self, respx_mock):
        breaker = CircuitBreaker(failure_threshold=2, reset_timeout_sec=999)
        route = respx_mock.get("http://api.example.com/data").mock(
            side_effect=httpx.RemoteProtocolError("peer reset")
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            circuit_breaker=breaker,
            retry_config=RetryConfig(**self.FAST),
        )
        for _ in range(2):
            with pytest.raises(httpx.RemoteProtocolError):
                await client.get("/data")
        # ProtocolError 不在重试集（NetworkError 父类之外）→ 单次尝试
        assert route.call_count == 2
        # 但计入熔断失败计数 → 两次失败后熔断打开
        assert breaker.is_open
# NETOPT-C P3: trust_env=False 四端对齐 + async context manager 兜底。
class TestClientLifecycle:
    @pytest.mark.asyncio
    async def test_client_trust_env_disabled(self):
        client = AutoFlowHttpClient(base_url="http://api.example.com")
        try:
            http_client = client._get_client()
            assert http_client.trust_env is False
        finally:
            await client.aclose()

    @pytest.mark.asyncio
    async def test_async_context_manager_closes_pool(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        async with AutoFlowHttpClient(base_url="http://api.example.com") as client:
            resp = await client.get("/data")
            assert resp.status_code == 200
            assert route.call_count == 1
            c = client._get_client()
            assert not c.is_closed
        assert c.is_closed


class TestUrlJoining:
    """base_url/path 拼接必须恰好一个斜杠，且不能吞掉 base path。"""

    @pytest.mark.asyncio
    async def test_relative_path_without_leading_slash_stays_under_base_path(
        self, respx_mock
    ):
        route = respx_mock.get("http://api.example.com/api/data").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com/api",
            retry_config=RetryConfig(max_retries=0),
        )
        try:
            resp = await client.get("data")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_doubled_leading_slash_is_normalised(self, respx_mock):
        route = respx_mock.get("http://api.example.com/data").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com/",
            retry_config=RetryConfig(max_retries=0),
        )
        try:
            resp = await client.get("//data")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_query_string_in_path_is_preserved(self, respx_mock):
        route = respx_mock.get("http://api.example.com/api/data?x=1").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com/api",
            retry_config=RetryConfig(max_retries=0),
        )
        try:
            resp = await client.get("/data?x=1")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_absolute_url_overrides_base(self, respx_mock):
        route = respx_mock.get("http://other.example.com/data").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
        )
        try:
            resp = await client.get("http://other.example.com/data")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert route.call_count == 1


# ---------------------------------------------------------------------------
# R31-E2: 稳定错误码透出（admin-api 错误体 { code, message, errorCode, params }）
# ---------------------------------------------------------------------------
class TestR31E2ErrorCodePassthrough:
    """抛出的 5xx/429 异常必须带 error_code / params，且向后兼容。

    反证：把 _do 里的 ApiHttpStatusError 换回裸 httpx.HTTPStatusError（或删掉
    两个 property）后，本类全部用例转红（AttributeError）。
    """

    #: 只发一次：避免 4 次退避拖慢测试，也让断言对准单个响应。
    ONCE = dict(max_retries=0, min_wait_sec=0.001, max_wait_sec=0.002)

    BODY = {
        "code": 503,
        "message": "服务繁忙，请稍后重试",
        "errorCode": "SERVICE_BUSY",
        "params": {"retryAfterSec": 5, "resource": "task"},
    }

    @pytest.mark.asyncio
    async def test_error_code_and_params_are_exposed(self, respx_mock):
        respx_mock.post("http://api.example.com/tasks").mock(
            return_value=httpx.Response(503, json=self.BODY)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        with pytest.raises(ApiHttpStatusError) as excinfo:
            await client.post("/tasks", data={"name": "x"})
        await client.aclose()

        err = excinfo.value
        assert err.error_code == "SERVICE_BUSY"
        assert err.params == {"retryAfterSec": 5, "resource": "task"}
        # 既有字段与 message 逐字节不变（PK-32 契约）
        assert str(err) == "503 Service Unavailable"
        assert err.response.status_code == 503
        assert isinstance(err, httpx.HTTPStatusError)  # 老 except 子句仍然命中

    @pytest.mark.asyncio
    async def test_legacy_except_clause_still_catches(self, respx_mock):
        respx_mock.get("http://api.example.com/data").mock(
            return_value=httpx.Response(500, json=self.BODY)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        try:
            with pytest.raises(httpx.HTTPStatusError) as excinfo:
                await client.get("/data")
        finally:
            await client.aclose()
        assert excinfo.value.error_code == "SERVICE_BUSY"

    @pytest.mark.asyncio
    async def test_missing_code_and_params_degrade_quietly(self, respx_mock):
        respx_mock.post("http://api.example.com/tasks").mock(
            return_value=httpx.Response(503, json={"code": 503, "message": "服务繁忙"})
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        try:
            with pytest.raises(ApiHttpStatusError) as excinfo:
                await client.post("/tasks", data={"name": "x"})
        finally:
            await client.aclose()
        assert excinfo.value.error_code is None
        assert excinfo.value.params == {}

    @pytest.mark.asyncio
    async def test_non_json_body_does_not_mask_the_http_error(self, respx_mock):
        respx_mock.post("http://api.example.com/tasks").mock(
            return_value=httpx.Response(
                503, content=b"<html>bad gateway</html>", headers={"content-type": "text/html"}
            )
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        try:
            with pytest.raises(ApiHttpStatusError) as excinfo:
                await client.post("/tasks", data={"name": "x"})
        finally:
            await client.aclose()
        assert excinfo.value.error_code is None
        assert excinfo.value.params == {}
        assert excinfo.value.response.text == "<html>bad gateway</html>"

    @pytest.mark.asyncio
    async def test_non_object_params_are_ignored(self, respx_mock):
        respx_mock.post("http://api.example.com/tasks").mock(
            return_value=httpx.Response(
                503, json={"code": 503, "errorCode": "SERVICE_BUSY", "params": ["a", "b"]}
            )
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        try:
            with pytest.raises(ApiHttpStatusError) as excinfo:
                await client.post("/tasks", data={"name": "x"})
        finally:
            await client.aclose()
        assert excinfo.value.error_code == "SERVICE_BUSY"
        assert excinfo.value.params == {}  # 非对象一律丢弃，恒为 dict

    @pytest.mark.asyncio
    async def test_non_retryable_business_error_still_returns_response(self, respx_mock):
        """PK-32 契约不变：409 等业务错误原样返回 resp，不抛、不重试。"""
        respx_mock.post("http://api.example.com/tasks").mock(
            return_value=httpx.Response(
                409,
                json={
                    "code": 409,
                    "message": "任务名已存在",
                    "errorCode": "TASK_NAME_CONFLICT",
                    "params": {"name": "x"},
                },
            )
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(**self.ONCE),
        )
        try:
            resp = await client.post("/tasks", data={"name": "x"})
        finally:
            await client.aclose()
        assert resp.status_code == 409
        assert resp.json()["errorCode"] == "TASK_NAME_CONFLICT"

class TestCircuitBreakerOpenTypedError:
    """P3-5: 熔断 open 抛有类型的 CircuitBreakerOpenError（对齐 node-sdk B-4）。

    旧实现抛裸 RuntimeError，调用方无法与编程错误区分；新类型刻意是
    RuntimeError 子类——既有 ``except RuntimeError`` 契约零漂移。
    """

    @pytest.mark.asyncio
    async def test_open_breaker_raises_typed_error(self):
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=999)
        breaker.failure()
        client = AutoFlowHttpClient(base_url="http://api.example.com", circuit_breaker=breaker)
        with pytest.raises(CircuitBreakerOpenError, match="Circuit breaker is open"):
            await client.get("/data")

    @pytest.mark.asyncio
    async def test_typed_error_is_still_a_runtime_error(self):
        """向后兼容面：旧调用方的 ``except RuntimeError`` 必须照常接住。"""
        breaker = CircuitBreaker(failure_threshold=1, reset_timeout_sec=999)
        breaker.failure()
        client = AutoFlowHttpClient(base_url="http://api.example.com", circuit_breaker=breaker)
        with pytest.raises(RuntimeError):
            await client.get("/data")


class TestResponseBodyCap:
    """P3-6: 响应体上限——流式读取超限即中止，rogue 对端不再能灌爆内存。"""

    @pytest.mark.asyncio
    async def test_oversized_body_aborts_read_with_typed_error(self, respx_mock):
        respx_mock.get("http://api.example.com/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=3, min_wait_sec=0.001, max_wait_sec=0.002),
            max_response_bytes=100,
        )
        try:
            # respx 会按 content 自动补 content-length 声明——声明检查与逐块
            # 累计检查两条路都指向同一错误；这里断言共同前缀（声明超帽路径
            # 已由 test_declared_content_length_over_cap_aborts_before_read 钉死）。
            with pytest.raises(ResponseTooLargeError, match="max_response_bytes=100"):
                await client.get("/big")
        finally:
            await client.aclose()

    @pytest.mark.asyncio
    async def test_cap_error_is_not_retried(self, respx_mock):
        """超限不是传输层故障——重试大概率同错，一次都不该多发。"""
        route = respx_mock.get("http://api.example.com/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=3, min_wait_sec=0.001, max_wait_sec=0.002),
            max_response_bytes=100,
        )
        try:
            with pytest.raises(ResponseTooLargeError):
                await client.get("/big")
        finally:
            await client.aclose()
        assert route.call_count == 1

    @pytest.mark.asyncio
    async def test_declared_content_length_over_cap_aborts_before_read(self, respx_mock):
        respx_mock.get("http://api.example.com/declared").mock(
            return_value=httpx.Response(
                200, headers={"content-length": str(64 * 1024 * 1024)}, content=b"tiny"
            )
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
            max_response_bytes=1000,
        )
        try:
            with pytest.raises(ResponseTooLargeError, match="declared content-length"):
                await client.get("/declared")
        finally:
            await client.aclose()

    @pytest.mark.asyncio
    async def test_body_under_cap_passes_through_with_full_surface(self, respx_mock):
        """帽内响应与旧非流式形态逐面兼容（json/text/headers/status）。"""
        respx_mock.get("http://api.example.com/ok").mock(
            return_value=httpx.Response(
                200, json={"ok": True}, headers={"x-trace": "t1"}
            )
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
            max_response_bytes=1000,
        )
        try:
            resp = await client.get("/ok")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}
        assert resp.headers.get("x-trace") == "t1"

    @pytest.mark.asyncio
    async def test_cap_none_restores_unbounded_read(self, respx_mock):
        respx_mock.get("http://api.example.com/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        client = AutoFlowHttpClient(
            base_url="http://api.example.com",
            retry_config=RetryConfig(max_retries=0),
            max_response_bytes=None,
        )
        try:
            resp = await client.get("/big")
        finally:
            await client.aclose()
        assert resp.status_code == 200
        assert len(resp.content) == 1000

    def test_default_cap_is_aligned_with_repo_scale(self):
        """默认帽 = 50MB（对齐 admin-api MAX_LOG_BYTES 100MB 量级、取保守值）。"""
        assert DEFAULT_MAX_RESPONSE_BYTES == 50 * 1024 * 1024
        assert AutoFlowHttpClient()._max_response_bytes == DEFAULT_MAX_RESPONSE_BYTES


class TestBackoffJitter:
    """P3-7: 退避加性抖动（对照 autoflow-sdk callback.py:422 形态）。"""

    def test_wait_strategy_adds_bounded_jitter(self):
        from autocodeflow_http.client import BACKOFF_JITTER_SEC, _WaitWithRetryAfter
        from tenacity import wait_exponential, RetryCallState

        strategy = _WaitWithRetryAfter(
            wait_exponential(multiplier=1.0, max=30.0), None
        )
        state = RetryCallState(None, None, (), {})
        state.attempt_number = 1
        state.outcome = None  # 无异常 outcome → 纯指数退避路径
        seen = set()
        for _ in range(40):
            seen.add(strategy(state))
        # 指数基值 ~1s；抖动 ∈ [0, min(0.25, wait)] → 观察值应落在这区间
        assert all(1.0 <= w <= 1.0 + BACKOFF_JITTER_SEC + 1e-9 for w in seen)
        assert len(seen) > 1, "jitter 必须让连续调用产生不同等待（抖动生效）"

    def test_protocol_error_evaluation_pinned_to_breaker_not_retry(self):
        """P3-7 评估结论钉死：ProtocolError 在熔断集、不在重试集。"""
        import httpx as _hx
        from autocodeflow_http.client import _CIRCUIT_BREAKABLE_EXC
        assert _hx.ProtocolError in _CIRCUIT_BREAKABLE_EXC
        import inspect
        from autocodeflow_http import client as client_mod
        src = inspect.getsource(client_mod.AutoFlowHttpClient._request)
        retry_tuple = src.split("retry=retry_if_exception_type((")[1].split("))")[0]
        assert "ProtocolError" not in retry_tuple
        assert "TimeoutException" in retry_tuple and "NetworkError" in retry_tuple
