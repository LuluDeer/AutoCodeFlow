"""R134-A1 错误处理 / 资源生命周期审计（autocodeflow-notify）的红灯用例。

审计对象：packages/autocodeflow-notify/autocodeflow_notify/notify.py

- 轴 1（错误面）：channels 只接受 NotifyChannel 枚举，传等价的普通字符串
  ("email" / ["email"]) 会在 payload 组装阶段炸 AttributeError:
  'str' object has no attribute 'value' —— 一个不可分类、没有可操作信息的
  内部异常（而且发生在 notify() 承诺 "Never raises" 的 try 块之外）。
  同理，未知渠道名也只得到 AttributeError，而不是一条列出合法值的错误。
- 轴 1（可分类性）：失败只返回 False + 一行日志，调用方拿不到"为什么"——
  网络错 / 4xx / 5xx 无法区分，原始异常对象被丢弃。
"""
from __future__ import annotations

import json
import logging

import httpx
import pytest

from autocodeflow_notify import NotifyChannel, NotifyClient

BASE = "http://localhost:3105"
URL = "http://localhost:3105/api/notification/send"


@pytest.fixture
def client():
    c = NotifyClient(admin_api_url=BASE)
    yield c


class TestChannelArgumentValidation:
    """轴 1：非法/等价形态的 channels 参数必须给出可操作的错误，或正常工作。"""

    @pytest.mark.asyncio
    async def test_plain_string_channels_send_the_right_payload(self, respx_mock, client):
        route = respx_mock.post(URL).mock(return_value=httpx.Response(200, json={}))
        try:
            assert await client.notify("t", "m", channels=["email", "slack"]) is True
        finally:
            await client.aclose()
        body = json.loads(route.calls.last.request.content)
        assert body["channels"] == ["email", "slack"]

    @pytest.mark.asyncio
    async def test_single_string_channel_is_not_split_into_characters(self, respx_mock, client):
        route = respx_mock.post(URL).mock(return_value=httpx.Response(200, json={}))
        try:
            assert await client.notify("t", "m", channels="feishu") is True
        finally:
            await client.aclose()
        body = json.loads(route.calls.last.request.content)
        assert body["channels"] == ["feishu"]

    @pytest.mark.asyncio
    async def test_unknown_channel_raises_clear_value_error(self, client):
        with pytest.raises(ValueError, match="carrier-pigeon"):
            await client.notify("t", "m", channels=["carrier-pigeon"])
        await client.aclose()

    @pytest.mark.asyncio
    async def test_enum_channels_still_work(self, respx_mock, client):
        """回归护栏：原有枚举用法逐字节不变。"""
        route = respx_mock.post(URL).mock(return_value=httpx.Response(200, json={}))
        try:
            await client.notify("t", "m", channels=[NotifyChannel.SLACK, NotifyChannel.EMAIL])
        finally:
            await client.aclose()
        body = json.loads(route.calls.last.request.content)
        assert body["channels"] == ["slack", "email"]


class TestFailureIsClassifiable:
    """轴 1：返回 False 时必须能问出"为什么"。"""

    @pytest.mark.asyncio
    async def test_transport_failure_exposes_last_error_and_traceback(self, respx_mock, client, caplog):
        respx_mock.post(URL).mock(side_effect=httpx.ConnectError("connection refused"))
        try:
            with caplog.at_level(logging.ERROR, logger="autocodeflow_notify.notify"):
                assert await client.notify("t", "m") is False
        finally:
            await client.aclose()

        assert isinstance(client.last_error, httpx.ConnectError)
        assert "connection refused" in str(client.last_error)
        # 原始异常必须带 traceback 落日志，而不是只剩 f"{e}" 一行
        record = next(
            r for r in caplog.records if "Failed to send notification" in r.getMessage()
        )
        assert record.exc_info is not None

    @pytest.mark.asyncio
    async def test_non_2xx_records_status_code(self, respx_mock, client):
        respx_mock.post(URL).mock(return_value=httpx.Response(401, json={"message": "bad token"}))
        try:
            assert await client.notify("t", "m") is False
        finally:
            await client.aclose()
        assert client.last_status_code == 401

    @pytest.mark.asyncio
    async def test_success_resets_carried_failure_state(self, respx_mock, client):
        respx_mock.post(URL).mock(return_value=httpx.Response(200, json={}))
        try:
            assert await client.notify("t", "m") is True
        finally:
            await client.aclose()
        assert client.last_error is None
        assert client.last_status_code == 200
        assert client.last_results == {}

    @pytest.mark.asyncio
    async def test_success_exposes_per_channel_results(self, respx_mock, client):
        """V2 响应体里的逐渠道回执不能丢：all-failed 仍是 2xx/True，
        但调用方必须能从 last_results 看到 failed/blocked。"""
        respx_mock.post(URL).mock(
            return_value=httpx.Response(
                200,
                json={
                    "success": True,
                    "results": {"slack": "failed", "email": "sent"},
                },
            )
        )
        try:
            assert await client.notify("t", "m") is True
        finally:
            await client.aclose()
        assert client.last_results == {"slack": "failed", "email": "sent"}

    @pytest.mark.asyncio
    async def test_invalid_channel_clears_previous_delivery_state(
        self, respx_mock, client
    ):
        """一次失败/成功的排障状态不能泄漏到下一次参数校验失败的调用。"""
        respx_mock.post(URL).mock(
            return_value=httpx.Response(
                200, json={"results": {"email": "sent"}}
            )
        )
        try:
            assert await client.notify("t", "m") is True
            assert client.last_results == {"email": "sent"}
            with pytest.raises(ValueError, match="carrier-pigeon"):
                await client.notify("t", "m", channels=["carrier-pigeon"])
        finally:
            await client.aclose()
        assert client.last_results == {}
        assert client.last_error is None
        assert client.last_status_code is None


class TestAdminApiUrlResolution:
    """Credential/routing boundary: executors inject AUTOFLOW_ADMIN_API_URL
    (possibly with the global /api prefix) into task subprocesses; the default
    constructor must use it instead of a hard-coded localhost address."""

    def test_default_base_url_prefers_executor_injected_env(self, monkeypatch):
        monkeypatch.setenv("AUTOFLOW_ADMIN_API_URL", "http://admin-internal:3105/api")
        client = NotifyClient()
        assert client._base == "http://admin-internal:3105"

    def test_explicit_admin_api_url_wins_over_env(self, monkeypatch):
        monkeypatch.setenv("AUTOFLOW_ADMIN_API_URL", "http://admin-internal:3105")
        client = NotifyClient(admin_api_url="http://explicit:3105/api/")
        assert client._base == "http://explicit:3105"

    def test_no_env_falls_back_to_localhost(self, monkeypatch):
        monkeypatch.delenv("AUTOFLOW_ADMIN_API_URL", raising=False)
        client = NotifyClient()
        assert client._base == "http://localhost:3105"

    @pytest.mark.asyncio
    async def test_env_derived_base_reaches_notification_endpoint(
        self, respx_mock, monkeypatch
    ):
        monkeypatch.setenv("AUTOFLOW_ADMIN_API_URL", "http://admin-internal:3105/api")
        route = respx_mock.post(
            "http://admin-internal:3105/api/notification/send"
        ).mock(return_value=httpx.Response(200, json={}))
        client = NotifyClient()
        try:
            assert await client.notify("t", "m") is True
        finally:
            await client.aclose()
        assert route.called
