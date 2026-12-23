"""Tests for autoflow_sdk.callback.CallbackClient (R9, round-9; U14)."""
import datetime
import email.utils
import json
import tracemalloc

import httpx
import pytest
import respx

from autoflow_sdk import callback as callback_module
from autoflow_sdk.callback import (
    CALLBACK_MAX_ATTEMPTS,
    CALLBACK_BATCH_MAX_ITEMS,
    LOGS_MAX_LENGTH,
    CallbackClient,
    CallbackDisabledError,
)
from autoflow_sdk.http import HttpClientError

URL = "http://admin.test/api/executions/callback"

# ADR-017 阶段 3 (protocol v6): the same 64-lowercase-hex shape the executor
# reports on register/heartbeat — sha256(deviceId + ":" + installSalt).
DEVICE_FP = "3f2a1c9d8b7e6f504132a5b6c7d8e9f00a1b2c3d4e5f60718293a4b5c6d7e8f9"


def make_client(**overrides):
    kwargs = {
        "admin_api_url": "http://admin.test",
        "token": "v1.exec-1.1700000000.deadbeef",
        "executor_address": "executor-py:8001",
        "execution_id": "exec-1",
        "device_fingerprint": DEVICE_FP,
    }
    kwargs.update(overrides)
    return CallbackClient(**kwargs)


def _utf16_units(value):
    """Number of UTF-16 code units (JavaScript ``String.length``)."""
    return len(value.encode("utf-16-le", "surrogatepass")) // 2


class TestEnabledState:
    def test_enabled_with_all_three_credentials(self):
        client = make_client()
        assert client.enabled is True
        assert client.disabled_reason is None

    # U14: AUTOFLOW_EXECUTOR_ADDRESS is OPTIONAL (node-SDK / admin-api `v1.`
    # parity) — a N23 executor that never injects it must still be enabled.
    def test_enabled_without_executor_address(self):
        client = make_client(executor_address=None)
        assert client.enabled is True
        assert client.disabled_reason is None

    @pytest.mark.parametrize("missing", ["admin_api_url", "token"])
    def test_disabled_when_required_credential_absent(self, missing):
        client = make_client(**{missing: None})
        assert client.enabled is False
        env_name = {
            "admin_api_url": "AUTOFLOW_ADMIN_API_URL",
            "token": "AUTOFLOW_CALLBACK_TOKEN",
        }[missing]
        assert env_name in client.disabled_reason

    def test_empty_string_counts_as_absent(self):
        client = make_client(token="")
        assert client.enabled is False
        assert "AUTOFLOW_CALLBACK_TOKEN" in client.disabled_reason


class TestCallbackUrl:
    def test_appends_api_path(self):
        assert make_client().callback_url == URL

    def test_strips_trailing_slash(self):
        client = make_client(admin_api_url="http://admin.test/")
        assert client.callback_url == URL

    def test_no_double_api_when_base_already_has_it(self):
        client = make_client(admin_api_url="http://admin.test/api")
        assert client.callback_url == "http://admin.test/api/executions/callback"


class TestReportSuccess:
    @respx.mock
    def test_payload_and_auth_header(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        result = make_client().report_success(summary="3 rows written", duration_ms=1234)

        assert result == {"results": []}
        assert route.called
        request = route.calls.last.request
        assert request.headers["Authorization"] == "Bearer v1.exec-1.1700000000.deadbeef"
        assert json.loads(request.content) == [{
            "executionId": "exec-1",
            "status": "success",
            "executorAddress": "executor-py:8001",
            "deviceFingerprint": DEVICE_FP,
            "logs": "3 rows written",
            "durationMs": 1234,
        }]

    @respx.mock
    def test_minimal_payload_omits_optional_fields(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_success()
        item = json.loads(route.calls.last.request.content)[0]
        assert item == {
            "executionId": "exec-1",
            "status": "success",
            "executorAddress": "executor-py:8001",
            "deviceFingerprint": DEVICE_FP,
        }

    @respx.mock
    def test_302_with_json_envelope_raises_http_client_error(self):
        """3xx（反代 302 登录跳转/网关拦截）即使带成功 envelope 也不得静默返回成功。

        httpx 默认不跟随重定向；旧判错 `>= 400` 让 302 落入解包分支，admin
        实际未处理终态。与 http.py 的 raise_for_status（覆盖 3xx）同口径。
        """
        route = respx.post(URL).mock(return_value=httpx.Response(302, json={
            "ok": True,
            "code": 302,
            "message": "Redirecting to login",
            "data": {"results": []},
        }))

        with pytest.raises(HttpClientError):
            make_client().report_success()

        assert route.call_count == 1


class TestReportFailure:
    @respx.mock
    def test_error_maps_to_message_and_default_reason(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_failure(RuntimeError("upstream 503"), summary="partial run")

        item = json.loads(route.calls.last.request.content)[0]
        assert item["status"] == "failed"
        assert item["errorMessage"] == "upstream 503"
        assert item["failureReason"] == "script_error"
        assert item["logs"] == "partial run"
        assert item["executionId"] == "exec-1"
        assert item["executorAddress"] == "executor-py:8001"
        assert item["deviceFingerprint"] == DEVICE_FP

    @respx.mock
    def test_custom_failure_reason_accepted(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_failure("slow", failure_reason="timeout")
        item = json.loads(route.calls.last.request.content)[0]
        assert item["failureReason"] == "timeout"

    def test_invalid_failure_reason_rejected_before_http(self):
        with pytest.raises(ValueError, match="failure_reason"):
            make_client().report_failure("x", failure_reason="not_a_reason")

    @respx.mock
    def test_error_message_truncated_to_dto_cap(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_failure("E" * 10_000)
        item = json.loads(route.calls.last.request.content)[0]
        assert len(item["errorMessage"]) == 4096


class TestLogsUtf16Budget:
    """R33 F1（防御性收口）：`logs` 按 UTF-16 code unit（JS `String.length`）封顶。

    实测当前 admin 的 validator.js `isLength` 把代理对折成一个字符，
    512,000 个 emoji 并不触发 400；这里仍按更保守的 UTF-16 预算截断，保证
    线缆上的 `logs` 至多 512,000 个 UTF-16 单元、且不劈开代理对（可能略短）。
    """

    @respx.mock
    def test_report_success_caps_emoji_summary_at_utf16_budget(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        summary = "😀" * LOGS_MAX_LENGTH  # 512,000 code points, 1,024,000 UTF-16 units
        assert len(summary) == 512_000
        assert _utf16_units(summary) == 1_024_000

        make_client().report_success(summary=summary)

        item = json.loads(route.calls.last.request.content)[0]
        logs = item["logs"]
        assert _utf16_units(logs) <= LOGS_MAX_LENGTH
        assert _utf16_units(logs) == LOGS_MAX_LENGTH
        assert logs == "😀" * (LOGS_MAX_LENGTH // 2)

    @respx.mock
    def test_report_failure_caps_emoji_summary_at_utf16_budget(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_failure(
            RuntimeError("boom"), summary="😀" * LOGS_MAX_LENGTH
        )

        item = json.loads(route.calls.last.request.content)[0]
        logs = item["logs"]
        assert _utf16_units(logs) <= LOGS_MAX_LENGTH
        assert _utf16_units(logs) == LOGS_MAX_LENGTH
        assert logs == "😀" * (LOGS_MAX_LENGTH // 2)

    @respx.mock
    def test_truncation_never_splits_a_surrogate_pair_at_the_boundary(self):
        # 1 + 512,000 = 512,001 UTF-16 units: a naive cut at 512,000 units
        # lands inside the next emoji; the longest valid prefix is 511,999.
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        summary = "a" + "😀" * (LOGS_MAX_LENGTH // 2)
        assert _utf16_units(summary) == LOGS_MAX_LENGTH + 1

        make_client().report_success(summary=summary)

        logs = json.loads(route.calls.last.request.content)[0]["logs"]
        assert logs == "a" + "😀" * (LOGS_MAX_LENGTH // 2 - 1)
        assert _utf16_units(logs) == LOGS_MAX_LENGTH - 1
        # strict UTF-16 encoding succeeds: no lone surrogate was produced
        logs.encode("utf-16-le")

    @respx.mock
    def test_ascii_summary_still_truncated_to_cap(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_success(summary="x" * (LOGS_MAX_LENGTH + 1))

        item = json.loads(route.calls.last.request.content)[0]
        assert item["logs"] == "x" * LOGS_MAX_LENGTH

    def test_truncate_does_not_allocate_full_utf16_buffer_for_large_summary(self):
        # P-05: 旧快路径先对整串 encode('utf-16-le') ⇒ 1 MiB ASCII 先分配
        # 2 MiB 临时 bytes，再切 512k 字符（总峰值 ~2.5 MiB）。
        # 新实现只做 O(1) 上界判断 + 逐字符累加，峰值应仅约 0.5 MiB。
        truncate = callback_module._truncate_to_utf16_units
        summary = "x" * (1024 * 1024)
        tracemalloc.start()
        try:
            before, _ = tracemalloc.get_traced_memory()
            result = truncate(summary)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert len(result) == LOGS_MAX_LENGTH
        assert peak - before < 1024 * 1024

    def test_truncate_cjk_and_emoji_utf16_boundaries(self):
        truncate = callback_module._truncate_to_utf16_units
        # BMP 中文 1 unit / emoji 2 units；绝不劈开代理对，边界可短 1 unit。
        assert truncate("中😀文", max_units=4) == "中😀文"
        assert truncate("中😀文", max_units=3) == "中😀"
        assert truncate("中😀文", max_units=2) == "中"
        assert truncate("中文中文", max_units=3) == "中文中"
        assert truncate("😀中", max_units=1) == ""
        assert truncate("😀中", max_units=2) == "😀"
        assert truncate("😀中", max_units=3) == "😀中"
        assert truncate("中文😀" * 3, max_units=6) == "中文😀中文"

    def test_short_summary_hits_o1_fast_path(self):
        truncate = callback_module._truncate_to_utf16_units
        short = "中文😀"
        assert truncate(short, max_units=6) is short


class TestReportBatch:
    @respx.mock
    def test_report_fills_defaults_and_keeps_explicit_values(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report([
            {"status": "success"},
            {"executionId": "other", "status": "failed", "executorAddress": "addr-2"},
        ])
        items = json.loads(route.calls.last.request.content)
        assert items[0]["executionId"] == "exec-1"
        assert items[0]["executorAddress"] == "executor-py:8001"
        assert items[0]["deviceFingerprint"] == DEVICE_FP
        assert items[1]["executionId"] == "other"
        assert items[1]["executorAddress"] == "addr-2"

    @respx.mock
    def test_non_2xx_raises(self):
        respx.post(URL).mock(return_value=httpx.Response(401, json={"message": "Unauthorized"}))
        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()


class TestReportBatchCountValidation:
    """R33 F9：report() 本地拒绝 0 条 / >100 条，不发必被整批 400 的请求。"""

    def test_empty_batch_rejected_locally_without_http(self):
        with respx.mock(assert_all_called=False) as router:
            route = router.post(URL).mock(
                return_value=httpx.Response(200, json={"results": []})
            )
            with pytest.raises(ValueError, match="EXECUTION_CALLBACK_BATCH_EMPTY"):
                make_client().report([])
            assert route.call_count == 0

    def test_oversized_batch_rejected_locally_without_http(self):
        with respx.mock(assert_all_called=False) as router:
            route = router.post(URL).mock(
                return_value=httpx.Response(200, json={"results": []})
            )
            with pytest.raises(ValueError, match="EXECUTION_CALLBACK_BATCH_TOO_LARGE"):
                make_client().report([{"status": "success"}] * 101)
            assert route.call_count == 0

    @respx.mock
    def test_hundred_item_batch_is_still_sent(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        items = [{"status": "success"} for _ in range(CALLBACK_BATCH_MAX_ITEMS)]

        assert make_client().report(items) == {"results": []}

        assert route.call_count == 1
        sent = json.loads(route.calls.last.request.content)
        assert len(sent) == 100
        assert all(item["executionId"] == "exec-1" for item in sent)

    def test_batch_limit_matches_admin_contract(self):
        assert CALLBACK_BATCH_MAX_ITEMS == 100


class TestDisabledBehaviour:
    def test_report_raises_disabled_error(self):
        client = make_client(token=None)
        with pytest.raises(CallbackDisabledError, match="AUTOFLOW_CALLBACK_TOKEN"):
            client.report([{"status": "success"}])

    def test_convenience_methods_raise_disabled_error(self):
        client = make_client(admin_api_url=None)
        with pytest.raises(CallbackDisabledError, match="AUTOFLOW_ADMIN_API_URL"):
            client.report_success()
        with pytest.raises(CallbackDisabledError, match="AUTOFLOW_ADMIN_API_URL"):
            client.report_failure("boom")


class TestExecutorAddressOptional:
    """U14: with no AUTOFLOW_EXECUTOR_ADDRESS the client stays enabled and
    simply omits executorAddress from items (admin-api `v1.` path allows it)."""

    @respx.mock
    def test_report_success_omits_executor_address_when_unknown(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client(executor_address=None, device_fingerprint=None).report_success()
        item = json.loads(route.calls.last.request.content)[0]
        assert "executorAddress" not in item

    @respx.mock
    def test_report_failure_omits_executor_address_when_empty(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client(executor_address="", device_fingerprint=None).report_failure("boom")
        item = json.loads(route.calls.last.request.content)[0]
        assert "executorAddress" not in item
        assert item["errorMessage"] == "boom"

    @respx.mock
    def test_batch_report_only_fills_known_address(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        # device_fingerprint pinned to None as well: this case is about
        # executorAddress alone (the fingerprint has its own class below).
        make_client(executor_address=None, device_fingerprint=None).report(
            [{"status": "success"}]
        )
        item = json.loads(route.calls.last.request.content)[0]
        assert item == {"executionId": "exec-1", "status": "success"}


class TestDeviceFingerprintOptional:
    """ADR-017 阶段 3 (protocol v6): ``AUTOFLOW_DEVICE_FINGERPRINT`` mirrors
    the ``executor_address`` handling exactly — optional, stamped when known,
    and **omitted** (never empty string) when not. It is the callback face's
    row identity on the shared/legacy token path, so being present matters;
    being absent must stay invisible, not become ``""``."""

    @respx.mock
    def test_stamped_when_the_env_provides_it(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_success()
        item = json.loads(route.calls.last.request.content)[0]
        assert item["deviceFingerprint"] == DEVICE_FP
        assert item["executorAddress"] == "executor-py:8001"

    @respx.mock
    def test_report_failure_stamps_fingerprint(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report_failure("boom")
        item = json.loads(route.calls.last.request.content)[0]
        assert item["deviceFingerprint"] == DEVICE_FP

    @respx.mock
    def test_report_success_omits_fingerprint_when_unknown(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client(device_fingerprint=None).report_success()
        item = json.loads(route.calls.last.request.content)[0]
        assert "deviceFingerprint" not in item

    @respx.mock
    def test_report_failure_omits_fingerprint_when_empty(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client(device_fingerprint="").report_failure("boom")
        item = json.loads(route.calls.last.request.content)[0]
        assert "deviceFingerprint" not in item
        assert item["errorMessage"] == "boom"

    @respx.mock
    def test_batch_report_only_fills_known_fingerprint(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client(device_fingerprint=None).report([{"status": "success"}])
        item = json.loads(route.calls.last.request.content)[0]
        assert item == {
            "executionId": "exec-1",
            "status": "success",
            "executorAddress": "executor-py:8001",
        }

    @respx.mock
    def test_explicit_fingerprint_is_never_overwritten(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        make_client().report([{"status": "success", "deviceFingerprint": "explicit-fp"}])
        item = json.loads(route.calls.last.request.content)[0]
        assert item["deviceFingerprint"] == "explicit-fp"

    def test_absence_of_fingerprint_does_not_disable_the_client(self):
        client = make_client(device_fingerprint=None)
        assert client.enabled is True
        assert client.disabled_reason is None


class TestEnvelopeUnwrapping:
    """U14: admin-api's ResponseInterceptor wraps every body in
    {code, message, data}; report() must hand back the inner data so
    callers can read result["results"]."""

    @respx.mock
    def test_report_unwraps_admin_api_envelope(self):
        inner = {"results": [{"executionId": "exec-1", "success": True}]}
        respx.post(URL).mock(return_value=httpx.Response(200, json={
            "code": 200, "message": "success", "data": inner,
        }))
        assert make_client().report_success() == inner

    @respx.mock
    def test_non_enveloped_body_passes_through_unchanged(self):
        respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))
        assert make_client().report_failure("boom") == {"results": []}

    @respx.mock
    def test_envelope_with_null_data_returns_null(self):
        respx.post(URL).mock(return_value=httpx.Response(200, json={
            "code": 200, "message": "success", "data": None,
        }))
        assert make_client().report_success() is None


class TestRetrySemantics:
    """NETOPT-10-1: report() retries transport failures and 5xx/429 with
    bounded exponential backoff; 4xx stay single-shot. Backoff is neutralised
    in tests via monkeypatch so the suite stays fast and deterministic."""

    @staticmethod
    def _no_sleep(_attempt, _retry_after_s=None):
        return None

    def _patch_sleep(self, monkeypatch):
        monkeypatch.setattr(
            callback_module.CallbackClient,
            "_sleep_before_retry",
            staticmethod(lambda _attempt, _retry_after_s=None: None),
        )

    @respx.mock
    def test_transport_error_exhausts_attempts_then_propagates(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(side_effect=httpx.ReadTimeout("callback timed out"))

        with pytest.raises(httpx.ReadTimeout, match="callback timed out"):
            make_client(timeout=0.1).report_success()

        assert route.call_count == CALLBACK_MAX_ATTEMPTS

    @respx.mock
    def test_transport_error_then_success_recovers(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(side_effect=[
            httpx.ReadTimeout("blip"),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client(timeout=0.1).report_success() == {"results": []}
        assert route.call_count == 2

    @respx.mock
    def test_503_then_success_recovers(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(side_effect=[
            httpx.Response(503, text="Service Unavailable"),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        assert route.call_count == 2

    @respx.mock
    def test_429_then_success_recovers(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(side_effect=[
            httpx.Response(429, text="Too Many Requests"),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        assert route.call_count == 2

    @respx.mock
    def test_persistent_500_raises_after_all_attempts(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(return_value=httpx.Response(500, text="boom"))

        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()

        assert route.call_count == CALLBACK_MAX_ATTEMPTS

    @respx.mock
    def test_4xx_is_not_retried(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(return_value=httpx.Response(401, json={
            "code": 401, "message": "Invalid or expired execution callback token", "data": None,
        }))

        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()

        assert route.call_count == 1


class TestConnectionPool:
    """POOL-02（审计 P2，2026-10-17）：重试不得每次新建连接池。

    缺陷现场：report() 的每次尝试都在 `with httpx.Client(...)` 里新建客户端，
    最坏（3 次重试）付 3 次完整 TLS 握手——而重试恰恰发生在网络不稳时，把
    重试预算烧在建立连接上。现为实例级懒初始化单例。
    """

    @staticmethod
    def _patch_sleep(monkeypatch):
        monkeypatch.setattr(
            callback_module.CallbackClient,
            "_sleep_before_retry",
            staticmethod(lambda _attempt, _retry_after_s=None: None),
        )

    @respx.mock
    def test_retries_reuse_one_pool(self, monkeypatch):
        """3 次重试全程只建 1 个 httpx.Client（此前 3 个）。"""
        self._patch_sleep(monkeypatch)
        built = []
        orig = httpx.Client.__init__

        def spy(self, *a, **kw):
            built.append(kw)
            return orig(self, *a, **kw)

        monkeypatch.setattr(httpx.Client, "__init__", spy)
        respx.post(URL).mock(side_effect=httpx.ReadTimeout("blip"))

        client = make_client(timeout=0.1)
        with pytest.raises(httpx.ReadTimeout):
            client.report_success()

        assert len(built) == 1, f"重试期间应复用同一连接池，实际建了 {len(built)} 个"
        # 信任策略仍然钉死（内部通道禁代理）
        assert built[0].get("trust_env") is False

    @respx.mock
    def test_pool_is_lazy(self):
        """构造期不建池——只有真正 report 才建（避免未使用的实例占连接）。"""
        built = []
        orig = httpx.Client.__init__

        client = make_client()
        assert client._client is None
        # 直接检查内部状态即可，无需真的发请求
        assert not built
        del orig

    @respx.mock
    def test_close_releases_and_rebuilds(self):
        """close() 释放池；之后再 report 自动重建（语义不降级）。"""
        respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))

        client = make_client()
        client.report_success()
        first = client._client
        assert first is not None and not first.is_closed

        client.close()
        assert client._client is None
        assert first.is_closed

        client.report_success()
        second = client._client
        assert second is not None and second is not first
        client.close()

    @respx.mock
    def test_context_manager_closes(self):
        """`with CallbackClient(...)` 退出即释放（新用法，向后兼容）。"""
        respx.post(URL).mock(return_value=httpx.Response(200, json={"results": []}))

        with make_client() as client:
            client.report_success()
            pool = client._client
            assert pool is not None and not pool.is_closed
        assert pool.is_closed
        assert client._client is None

    @respx.mock
    def test_408_is_not_retried(self, monkeypatch):
        """NETOPT-C P3: 与 executor 侧 401/408 重试的差异是**有意的**——SDK 4xx
        一律单发即抛（含 408），任务作者自管终态上报。钉死单发语义，防止未来
        被顺手加进重试集而放大重复回调。"""
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(return_value=httpx.Response(408, text="Request Timeout"))

        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()

        assert route.call_count == 1


class TestNonJson2xxBody:
    """NETOPT-C P3: 2xx 但 body 非 JSON = 服务端契约违约——统一抛
    HTTPStatusError（docstring 承诺的类型契约），不再裸抛 ValueError。"""

    @respx.mock
    def test_2xx_non_json_raises_http_status_error(self):
        route = respx.post(URL).mock(return_value=httpx.Response(200, text="<html>gateway</html>"))

        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()

        assert route.call_count == 1

    @respx.mock
    def test_2xx_non_json_message_includes_body_preview(self):
        # NETOPT-E P3-2: 摘要文本必须出现在异常消息里（原实现写死消息无信息量，
        # 排查时不知道服务端回了什么）。断言前 200 字符摘要在场。
        respx.post(URL).mock(return_value=httpx.Response(200, text="<html>gateway boom</html>"))

        with pytest.raises(httpx.HTTPStatusError) as excinfo:
            make_client().report_success()
        assert "<html>gateway boom</html>" in str(excinfo.value)


class TestTrustEnvPinned:
    """NETOPT-E P3-4: SDK 回调出站必须 trust_env=False（admin 内部通道不经
    系统代理）；被误删/改成 True 时本测试立即红。"""

    def test_report_client_pins_trust_env_false(self, monkeypatch):
        captured = {}

        class _FakeResp:
            status_code = 200
            request = httpx.Request("POST", URL)

            def json(self):
                return {"ok": True}

        class _FakeClient:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def post(self, *args, **kwargs):
                return _FakeResp()

        monkeypatch.setattr(callback_module.httpx, "Client", _FakeClient)
        make_client().report_success()
        assert captured.get("trust_env") is False


class TestErrorReadability:
    @respx.mock
    def test_non_2xx_message_includes_envelope_message(self):
        respx.post(URL).mock(return_value=httpx.Response(401, json={
            "code": 401,
            "message": "Invalid or expired execution callback token",
            "data": None,
        }))
        with pytest.raises(httpx.HTTPStatusError) as excinfo:
            make_client().report_success()
        assert "Invalid or expired execution callback token" in str(excinfo.value)

    @respx.mock
    def test_non_2xx_with_validation_message_list(self):
        respx.post(URL).mock(return_value=httpx.Response(400, json={
            "code": 400,
            "message": ["executionId must be a UUID", "status must be one of the following values"],
            "data": None,
        }))
        with pytest.raises(httpx.HTTPStatusError) as excinfo:
            make_client().report_success()
        assert "executionId must be a UUID" in str(excinfo.value)

    @respx.mock
    def test_non_2xx_with_non_json_body_still_raises(self):
        respx.post(URL).mock(return_value=httpx.Response(502, text="Bad Gateway"))
        with pytest.raises(httpx.HTTPStatusError):
            make_client().report_success()

# ---------------------------------------------------------------------------
# R177-A1（对外 SDK 健壮性审计）——轴 1「错误面」与轴 2「Retry-After」
# ---------------------------------------------------------------------------


class TestErrorTypeUnified:
    """轴 1：回调通道的 HTTP 错误必须与 HttpClient 通道是同一个**导出的**类型。

    缺陷现场（R177-A1 反证）：``CallbackClient._status_error`` 直接构造
    ``httpx.HTTPStatusError``，而 ``http._raise`` 抛 ``HttpClientError``（其子类）。
    于是 ``except autoflow_sdk.HttpClientError`` 能接住 ``client.get()`` 的 404，
    却接不住 ``ctx.report_failure()`` 的 401——同一份任务代码要写两种 except，
    且回调错误拿不到 admin-api 的 ``errorCode``，用户无法区分
    「4xx 契约拒绝（不该重试）」与「429 限流（该退避）」。
    """

    BODY = {
        "code": 400,
        "message": "回调批次被拒绝",
        "errorCode": "TASK_NOT_FOUND",
        "params": {"taskId": "t-1"},
    }

    @staticmethod
    def _patch_sleep(monkeypatch):
        monkeypatch.setattr(
            callback_module.CallbackClient,
            "_sleep_before_retry",
            staticmethod(lambda _attempt, _retry_after_s=None: None),
        )

    @respx.mock
    def test_4xx_raises_exported_http_client_error(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(return_value=httpx.Response(400, json=self.BODY))

        with pytest.raises(HttpClientError) as excinfo:
            make_client().report_success()

        err = excinfo.value
        assert route.call_count == 1, "4xx 是契约拒绝，必须单发"
        assert err.error_code == "TASK_NOT_FOUND"
        assert err.params == {"taskId": "t-1"}
        # 既有面不变：仍是 httpx.HTTPStatusError（子类），仍有 response/request
        assert isinstance(err, httpx.HTTPStatusError)
        assert err.response.status_code == 400
        assert "回调批次被拒绝" in str(err)

    @respx.mock
    def test_5xx_exhausted_raises_exported_http_client_error(self, monkeypatch):
        self._patch_sleep(monkeypatch)
        route = respx.post(URL).mock(return_value=httpx.Response(503, text="busy"))

        with pytest.raises(HttpClientError) as excinfo:
            make_client().report_success()

        assert route.call_count == CALLBACK_MAX_ATTEMPTS
        assert excinfo.value.response.status_code == 503

    @respx.mock
    def test_401_is_classifiable_as_client_contract_rejection(self, monkeypatch):
        """用户脚本的真实分支：401 不重试、429 重试——两者都必须是 SDK 类型。"""
        self._patch_sleep(monkeypatch)
        respx.post(URL).mock(return_value=httpx.Response(401, json={
            "code": 401, "message": "Invalid or expired execution callback token", "data": None,
        }))

        with pytest.raises(HttpClientError) as excinfo:
            make_client().report_success()

        # 4xx 无 errorCode → error_code 为 None，但类型可分类
        assert excinfo.value.error_code is None
        assert excinfo.value.response.status_code == 401


class TestRetryAfterHonoured:
    """轴 2：429/503 必须尊重 ``Retry-After``，但有**硬上限**。

    缺陷现场（R177-A1 反证）：``report()`` 对 429/5xx 一律用 0.5s/1.0s 固定退避，
    完全无视服务端 ``Retry-After``——服务端说「5 秒后再来」，客户端 0.5 秒后
    就再撞一次，必然再吃一个 429，把 3 次尝试预算全部烧掉（node SDK 在
    ``parseRetryAfterHeader`` 里是尊重的，两包语义不一致）。

    上限的必要性：``Retry-After: 3600`` 若无上限会把任务进程钉住一小时
    （同步 API、阻塞调用方），故单次等待封顶 ``CALLBACK_RETRY_MAX_WAIT_S``。
    """

    @staticmethod
    def _record_sleeps(monkeypatch):
        calls = []

        def fake_sleep(attempt, retry_after_s=None):
            calls.append((attempt, retry_after_s))

        monkeypatch.setattr(
            callback_module.CallbackClient,
            "_sleep_before_retry",
            staticmethod(fake_sleep),
        )
        return calls

    @respx.mock
    def test_429_retry_after_seconds_is_forwarded(self, monkeypatch):
        calls = self._record_sleeps(monkeypatch)
        route = respx.post(URL).mock(side_effect=[
            httpx.Response(429, text="slow down", headers={"Retry-After": "2"}),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        assert route.call_count == 2
        assert calls[0][1] == 2.0, "必须把 Retry-After 交给退避计算，而不是忽略"

    @respx.mock
    def test_503_retry_after_http_date_is_forwarded(self, monkeypatch):
        calls = self._record_sleeps(monkeypatch)
        future = email.utils.format_datetime(
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=3),
            usegmt=True,
        )
        respx.post(URL).mock(side_effect=[
            httpx.Response(503, text="busy", headers={"Retry-After": future}),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        assert calls[0][1] is not None
        assert 0 < calls[0][1] <= 5.0

    @respx.mock
    def test_garbage_retry_after_falls_back_to_backoff(self, monkeypatch):
        calls = self._record_sleeps(monkeypatch)
        respx.post(URL).mock(side_effect=[
            httpx.Response(429, text="x", headers={"Retry-After": "not-a-date"}),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        assert calls[0][1] is None

    def test_retry_delay_is_capped_for_any_hint(self):
        """纯函数：任何 Retry-After 都被封顶（无一小时钉死）。"""
        from autoflow_sdk.callback import CALLBACK_RETRY_MAX_WAIT_S

        client_cls = callback_module.CallbackClient
        assert client_cls._retry_delay(1, 2.0) == 2.0
        assert client_cls._retry_delay(1, 1.0) == 1.0
        assert client_cls._retry_delay(2, 0.0) == 1.0  # max(backoff, hint)
        assert client_cls._retry_delay(1, 3600.0) == callback_module.CALLBACK_RETRY_MAX_WAIT_S
        assert client_cls._retry_delay(3, 999.0) == callback_module.CALLBACK_RETRY_MAX_WAIT_S

    @respx.mock
    def test_huge_retry_after_cannot_pin_the_caller(self, monkeypatch):
        """无上限的 Retry-After = 服务端一句话钉死任务进程一小时。"""
        from autoflow_sdk.callback import CALLBACK_RETRY_MAX_WAIT_S

        calls = self._record_sleeps(monkeypatch)
        respx.post(URL).mock(side_effect=[
            httpx.Response(429, text="x", headers={"Retry-After": "3600"}),
            httpx.Response(200, json={"results": []}),
        ])

        assert make_client().report_success() == {"results": []}
        # 提示被原样透传，但真正落地的等待被 _retry_delay 封顶
        assert calls[0][1] == 3600.0
        delay = callback_module.CallbackClient._retry_delay(1, 3600.0)
        assert delay == CALLBACK_RETRY_MAX_WAIT_S
        assert delay <= 5.0

    def test_retry_delay_keeps_plain_backoff_without_hint(self):
        assert callback_module.CallbackClient._retry_delay(1) == 0.5
        assert callback_module.CallbackClient._retry_delay(2) == 1.0
        # 指数退避本身仍然封顶 CALLBACK_RETRY_MAX_DELAY_S
        assert callback_module.CallbackClient._retry_delay(9) == callback_module.CALLBACK_RETRY_MAX_DELAY_S
