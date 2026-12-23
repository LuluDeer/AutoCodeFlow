"""Tests for autoflow_sdk.http HttpClient and AsyncHttpClient."""
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
import httpx
import respx
from autoflow_sdk.http import (
    HttpClient,
    AsyncHttpClient,
    HttpClientError,
    ResponseTooLargeError,
)


class TestTrustEnvPinned:
    """NETOPT-D P3-2: http.py 两端 trust_env=False 无属性断言测试——
    SDK 任务 HTTP 走 admin-api/内部通道，禁代理 env（与 callback/notify
    http.py 对齐）。钉死构造 kwargs，防未来被机械改成默认 True 让任务
    回调经代理 env 泄漏。"""

    def test_sync_client_pins_trust_env_false(self, monkeypatch):
        captured: dict = {}
        orig = httpx.Client.__init__

        def spy(self, *a, **kw):
            captured.update(kw)
            return orig(self, *a, **kw)

        monkeypatch.setattr(httpx.Client, "__init__", spy)
        c = HttpClient(base_url="http://api.test")
        # F10: 与 AsyncHttpClient 对齐为懒初始化——构造期不得建连接池。
        assert captured == {}, "F10: HttpClient 不应在构造期建连接池"
        c._get_client()
        assert captured.get("trust_env") is False
        c.close()

    def test_async_client_pins_trust_env_false(self, monkeypatch):
        captured: dict = {}
        orig = httpx.AsyncClient.__init__

        def spy(self, *a, **kw):
            captured.update(kw)
            return orig(self, *a, **kw)

        monkeypatch.setattr(httpx.AsyncClient, "__init__", spy)
        c = AsyncHttpClient(base_url="http://api.test")
        # POOL-01（审计 P2）：底层 client 改为懒初始化（此前在 __init__ 里
        # 就建，导致不写 `async with` 的任务代码从不关闭连接池 → CLOSE_WAIT
        # 累积）。信任策略的断言点因此跟着移到「真正建连接池的那一刻」。
        assert captured == {}, "POOL-01: AsyncHttpClient 不应在构造期建连接池"
        c._get_client()
        assert captured.get("trust_env") is False

    def test_async_client_pool_is_lazy_and_reused(self):
        """POOL-01：懒初始化 + 实例级复用（同一实例多次请求共享一个池）。"""
        c = AsyncHttpClient(base_url="http://api.test")
        assert c._client is None, "构造期不得建池"
        first = c._get_client()
        assert c._get_client() is first, "多次请求必须复用同一连接池"

    @pytest.mark.asyncio
    async def test_async_client_aclose_resets_pool_and_rebuilds(self):
        """POOL-01：aclose 释放池；关闭后再用自动重建（语义不降级）。"""
        c = AsyncHttpClient(base_url="http://api.test")
        first = c._get_client()
        await c.aclose()
        assert c._client is None
        assert first.is_closed
        # 关闭后仍可用：重建新池（而非 AttributeError / 已关闭连接）
        second = c._get_client()
        assert second is not first
        assert not second.is_closed
        await c.aclose()

    @pytest.mark.asyncio
    async def test_async_client_close_is_alias_of_aclose(self):
        """POOL-01：close() 与 aclose() 等价（同步 SDK 习惯写法）。"""
        c = AsyncHttpClient(base_url="http://api.test")
        c._get_client()
        await c.close()
        assert c._client is None

    @pytest.mark.asyncio
    async def test_async_client_context_manager_closes_pool(self):
        """POOL-01：`async with` 退出时释放池（既有用法零变化）。"""
        async with AsyncHttpClient(base_url="http://api.test") as c:
            pool = c._get_client()
            assert not pool.is_closed
        assert pool.is_closed
        assert c._client is None


class TestHttpClientLifecycle:
    """F10: 同步客户端实例级连接池复用 + close/上下文生命周期。

    反证：退回「每请求 ``with httpx.Client(...)``」时，复用计数用例
    （construction 次数 == 1）转红；删掉 close/__exit__ 时关闭用例转红。
    """

    @staticmethod
    def _count_created(monkeypatch) -> list:
        created: list = []
        orig = httpx.Client.__init__

        def spy(self, *a, **kw):
            created.append(self)
            return orig(self, *a, **kw)

        monkeypatch.setattr(httpx.Client, "__init__", spy)
        return created

    @respx.mock
    def test_two_requests_construct_one_client(self, monkeypatch):
        created = self._count_created(monkeypatch)
        respx.get("http://api.test/one").mock(
            return_value=httpx.Response(200, json={"n": 1})
        )
        respx.get("http://api.test/two").mock(
            return_value=httpx.Response(200, json={"n": 2})
        )
        c = HttpClient(base_url="http://api.test")
        assert c._client is None, "构造期不得建连接池"

        assert c.get("/one").json() == {"n": 1}
        pool = c._client
        assert c.get("/two").json() == {"n": 2}

        assert c._client is pool, "同一实例的后续请求必须复用同一连接池"
        assert len(created) == 1, "两次请求只能构造一个 httpx.Client"
        c.close()

    def test_close_is_idempotent(self):
        c = HttpClient(base_url="http://api.test")
        pool = c._get_client()
        assert not pool.is_closed

        c.close()
        c.close()  # 幂等：重复 close 不得抛异常
        c.close()

        assert pool.is_closed
        assert c._client is None

    @respx.mock
    def test_request_after_close_rebuilds_client(self, monkeypatch):
        created = self._count_created(monkeypatch)
        respx.get("http://api.test/one").mock(
            return_value=httpx.Response(200, json={"n": 1})
        )
        respx.get("http://api.test/two").mock(
            return_value=httpx.Response(200, json={"n": 2})
        )
        c = HttpClient(base_url="http://api.test")
        c.get("/one")
        first = c._client
        c.close()
        assert first.is_closed

        # 关闭后仍可用：重建新池（与 AsyncHttpClient 的宽容语义一致）
        assert c.get("/two").json() == {"n": 2}
        second = c._client
        assert second is not first
        assert not second.is_closed
        assert len(created) == 2
        c.close()

    def test_context_manager_returns_self_and_closes(self):
        with HttpClient(base_url="http://api.test") as c:
            assert isinstance(c, HttpClient)
            pool = c._get_client()
            assert not pool.is_closed
        assert pool.is_closed
        assert c._client is None

    def test_context_manager_closes_on_exception(self):
        pool = None
        with pytest.raises(RuntimeError, match="boom"):
            with HttpClient(base_url="http://api.test") as c:
                pool = c._get_client()
                raise RuntimeError("boom")
        assert pool is not None and pool.is_closed
        assert c._client is None

    @respx.mock
    def test_error_path_closes_response_but_keeps_pool(self, monkeypatch):
        closed: list = []
        orig_close = httpx.Response.close

        def spy(response):
            closed.append(response)
            return orig_close(response)

        monkeypatch.setattr(httpx.Response, "close", spy)
        respx.get("http://api.test/err").mock(
            return_value=httpx.Response(
                500, json={"code": 500, "errorCode": "BOOM", "params": {"id": "1"}}
            )
        )
        respx.get("http://api.test/ok").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/err")

        err_resp = excinfo.value.response
        assert err_resp in closed, "异常路径必须显式 close 响应以归还连接"
        # close 只释放连接，不丢已读入内存的 body（错误码透出面不降级）
        assert err_resp.json()["errorCode"] == "BOOM"
        assert excinfo.value.error_code == "BOOM"
        assert excinfo.value.params == {"id": "1"}

        pool = c._client
        assert pool is not None and not pool.is_closed, "错误响应不得关掉整个池"
        assert c.get("/ok").json() == {"ok": True}
        assert c._client is pool
        c.close()

    @respx.mock
    def test_oversized_abort_keeps_pool_usable(self):
        respx.get("http://api.test/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        respx.get("http://api.test/ok").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=100)
        with pytest.raises(ResponseTooLargeError, match="max_response_bytes=100"):
            c.get("/big")

        pool = c._client
        assert pool is not None and not pool.is_closed, "超限中止不得关掉整个池"
        assert c.get("/ok").json() == {"ok": True}
        assert c._client is pool
        c.close()

    def test_construction_kwargs_pinned(self, monkeypatch):
        """F10 不得在复用改造中丢失 base_url/timeout/headers/trust_env。"""
        captured: dict = {}
        orig = httpx.Client.__init__

        def spy(self, *a, **kw):
            captured.update(kw)
            return orig(self, *a, **kw)

        headers = {"X-Token": "abc"}
        monkeypatch.setattr(httpx.Client, "__init__", spy)
        c = HttpClient(
            base_url="http://api.test/", timeout=12.5, headers=headers
        )
        assert captured == {}, "构造期不得建连接池（懒初始化）"
        c._get_client()
        assert captured["base_url"] == "http://api.test"
        assert captured["timeout"] == 12.5
        assert captured["headers"] == headers
        assert captured["trust_env"] is False
        c.close()

    def test_concurrent_first_access_builds_one_client(self, monkeypatch):
        """双检锁：8 个线程同时首次取 client，只能构造一个（否则泄漏池）。"""
        created = self._count_created(monkeypatch)
        c = HttpClient(base_url="http://api.test")
        barrier = threading.Barrier(8)
        results: list = []
        errors: list = []

        def worker():
            try:
                barrier.wait(timeout=5)
                results.append(c._get_client())
            except BaseException as exc:  # noqa: BLE001 - 汇总到主线程断言
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert errors == []
        assert len(results) == 8
        assert len({id(client) for client in results}) == 1
        assert len(created) == 1
        c.close()

    def test_local_keep_alive_server_reuses_connection(self):
        """端到端佐证：同一实例两次 GET 复用同一条 TCP 连接（可选增强）。"""

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):  # noqa: N802 - BaseHTTPRequestHandler 约定
                body = b'{"ok": true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):  # noqa: D401 - 静音测试日志
                return

        class CountingServer(HTTPServer):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                self.connection_count = 0
                self._count_lock = threading.Lock()

            def get_request(self):
                conn, addr = super().get_request()
                with self._count_lock:
                    self.connection_count += 1
                return conn, addr

        try:
            server = CountingServer(("127.0.0.1", 0), Handler)
        except OSError as exc:  # pragma: no cover - 沙箱禁 bind 时跳过
            pytest.skip(f"local listen unavailable: {exc}")

        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_address[1]}"
            with HttpClient(base_url=base, timeout=5.0) as c:
                assert c.get("/a").json() == {"ok": True}
                assert c.get("/b").json() == {"ok": True}
                assert server.connection_count == 1, "keep-alive 连接未被复用"
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


class TestHttpClientInit:
    def test_base_url_strips_trailing_slash(self):
        c = HttpClient(base_url="http://example.com/")
        assert c.base_url == "http://example.com"

    def test_default_timeout(self):
        c = HttpClient()
        assert c._timeout == 30.0

    def test_custom_headers(self):
        c = HttpClient(headers={"X-Token": "abc"})
        assert c._headers["X-Token"] == "abc"

    def test_default_headers_empty(self):
        c = HttpClient()
        assert c._headers == {}


class TestHttpClientRequests:
    @respx.mock
    def test_get_returns_response(self):
        respx.get("http://api.test/items").mock(return_value=httpx.Response(200, json={"items": []}))
        c = HttpClient(base_url="http://api.test")
        resp = c.get("/items")
        assert resp.status_code == 200
        assert resp.json() == {"items": []}

    @respx.mock
    def test_post_sends_json(self):
        respx.post("http://api.test/create").mock(return_value=httpx.Response(201, json={"id": "1"}))
        c = HttpClient(base_url="http://api.test")
        resp = c.post("/create", json={"name": "test"})
        assert resp.status_code == 201

    @respx.mock
    def test_get_raises_on_4xx(self):
        respx.get("http://api.test/missing").mock(return_value=httpx.Response(404))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(httpx.HTTPStatusError):
            c.get("/missing")

    @respx.mock
    def test_delete_raises_on_error(self):
        respx.delete("http://api.test/item/1").mock(return_value=httpx.Response(500))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(httpx.HTTPStatusError):
            c.delete("/item/1")


class TestAsyncHttpClientInit:
    def test_base_url_strips_slash(self):
        c = AsyncHttpClient(base_url="http://async.test/")
        assert c.base_url == "http://async.test"

    def test_timeout(self):
        c = AsyncHttpClient(timeout=10.0)
        assert c._timeout == 10.0


class TestAsyncHttpClientRequests:
    @pytest.mark.asyncio
    @respx.mock
    async def test_async_get(self):
        respx.get("http://async.test/data").mock(return_value=httpx.Response(200, json={"ok": True}))
        async with AsyncHttpClient(base_url="http://async.test") as c:
            resp = await c.get("/data")
            assert resp.status_code == 200
            assert resp.json()["ok"] is True

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_post(self):
        respx.post("http://async.test/submit").mock(return_value=httpx.Response(200, json={"done": True}))
        async with AsyncHttpClient(base_url="http://async.test") as c:
            resp = await c.post("/submit", json={"x": 1})
            assert resp.json()["done"] is True

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_get_raises_on_error(self):
        respx.get("http://async.test/err").mock(return_value=httpx.Response(403))
        async with AsyncHttpClient(base_url="http://async.test") as c:
            with pytest.raises(httpx.HTTPStatusError):
                await c.get("/err")


class TestHttpClientErrorSubclass:
    """ECO-01 parity: SDK-managed transport failures raise the HttpClientError
    subclass (node-style identifiable type) while remaining catchable as
    httpx.HTTPStatusError — zero behavior change for existing task code."""

    @respx.mock
    def test_sync_error_is_http_client_error(self):
        respx.get("http://api.test/missing").mock(return_value=httpx.Response(404))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/missing")
        # subclass relationship: existing except-clauses keep working
        assert isinstance(excinfo.value, httpx.HTTPStatusError)
        assert excinfo.value.response.status_code == 404
        assert excinfo.value.request is not None

    @respx.mock
    def test_sync_error_on_5xx(self):
        respx.post("http://api.test/boom").mock(return_value=httpx.Response(502))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError):
            c.post("/boom", json={})

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_error_is_http_client_error(self):
        respx.get("http://async.test/err").mock(return_value=httpx.Response(403))
        async with AsyncHttpClient(base_url="http://async.test") as c:
            with pytest.raises(HttpClientError) as excinfo:
                await c.get("/err")
            assert isinstance(excinfo.value, httpx.HTTPStatusError)

    @respx.mock
    def test_success_path_raises_nothing(self):
        # 2xx must never raise even with the new _raise helper
        respx.get("http://api.test/ok").mock(return_value=httpx.Response(200, json={"ok": True}))
        c = HttpClient(base_url="http://api.test")
        assert c.get("/ok").status_code == 200
        assert c.get("/ok").json()["ok"] is True

    def test_exported_from_package_root(self):
        import autoflow_sdk

        assert autoflow_sdk.HttpClientError is HttpClientError

# ---------------------------------------------------------------------------
# R31-E2: 稳定错误码透出（与 autocodeflow-http 的 ApiHttpStatusError 对等）
# ---------------------------------------------------------------------------
class TestR31E2ErrorCodePassthrough:
    """SDK 抛出的 HttpClientError 必须带 error_code / params，且三个既有面不变。

    反证：删掉 HttpClientError 的 error_code / params 两个 property（或让
    _raise 丢掉 response）后，本类全部用例转红。
    """

    BODY = {
        "code": 404,
        "message": "任务不存在",
        "errorCode": "TASK_NOT_FOUND",
        "params": {"taskId": "t-1"},
    }

    @respx.mock
    def test_sync_error_exposes_code_and_params(self):
        respx.get("http://api.test/tasks/t-1").mock(
            return_value=httpx.Response(404, json=self.BODY)
        )
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/tasks/t-1")
        err = excinfo.value
        assert err.error_code == "TASK_NOT_FOUND"
        assert err.params == {"taskId": "t-1"}
        # 既有面不变：仍是 HTTPStatusError、仍有 request/response、message 不变
        assert isinstance(err, httpx.HTTPStatusError)
        assert err.response.status_code == 404
        assert err.request is not None
        assert str(err).startswith("Client error '404 Not Found'")

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_error_exposes_code_and_params(self):
        respx.post("http://async.test/tasks").mock(
            return_value=httpx.Response(409, json={
                "code": 409,
                "message": "任务名已存在",
                "errorCode": "TASK_NAME_CONFLICT",
                "params": {"name": "nightly"},
            })
        )
        async with AsyncHttpClient(base_url="http://async.test") as c:
            with pytest.raises(HttpClientError) as excinfo:
                await c.post("/tasks", json={"name": "nightly"})
        err = excinfo.value
        assert err.error_code == "TASK_NAME_CONFLICT"
        assert err.params == {"name": "nightly"}

    @respx.mock
    def test_response_body_still_readable_after_code_access(self):
        """透出是只读附加面：读 error_code 不得消费掉 response 的 body。"""
        respx.get("http://api.test/x").mock(
            return_value=httpx.Response(500, json=self.BODY)
        )
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/x")
        err = excinfo.value
        message_before = str(err)
        assert err.error_code == "TASK_NOT_FOUND"
        assert err.params == {"taskId": "t-1"}
        # body 仍可读，message 逐字节未变
        assert err.response.json()["errorCode"] == "TASK_NOT_FOUND"
        assert str(err) == message_before

    @respx.mock
    def test_missing_code_and_params_degrade_quietly(self):
        respx.get("http://api.test/x").mock(
            return_value=httpx.Response(500, json={"code": 500, "message": "内部错误"})
        )
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/x")
        assert excinfo.value.error_code is None
        assert excinfo.value.params == {}

    @respx.mock
    def test_non_json_error_body_does_not_mask_the_http_error(self):
        respx.get("http://api.test/x").mock(
            return_value=httpx.Response(
                502, content=b"<html>bad gateway</html>", headers={"content-type": "text/html"}
            )
        )
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/x")
        assert excinfo.value.error_code is None
        assert excinfo.value.params == {}
        assert excinfo.value.response.status_code == 502

# ---------------------------------------------------------------------------
# R177-A1（对外 SDK 健壮性审计）——轴 1：3xx 也必须落在 SDK 类型里
# ---------------------------------------------------------------------------


class TestRedirectStatusIsSdkError:
    """缺陷现场（R177-A1 反证）：``_raise`` 先用 ``if resp.is_error`` 判 4xx/5xx，
    再在函数末尾无条件 ``resp.raise_for_status()``——httpx 的 ``is_error`` 只覆盖
    4xx/5xx，而 ``raise_for_status()`` 对 3xx 也抛。于是 3xx 从**末尾那条路径**
    裸抛 ``httpx.HTTPStatusError``，绕过 ``HttpClientError``：环境前面挂一层反代
    做 302（登录页 / 网关跳转）时，任务代码 ``except HttpClientError`` 会漏接，
    也拿不到 error_code。两端口径必须一致：SDK 抛出的状态错误只有一种类型。
    """

    @respx.mock
    def test_sync_3xx_raises_http_client_error(self):
        respx.get("http://api.test/moved").mock(return_value=httpx.Response(
            302, headers={"Location": "http://api.test/elsewhere"},
        ))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/moved")
        # 既有面不变：仍是 HTTPStatusError 子类，仍带 request/response
        assert isinstance(excinfo.value, httpx.HTTPStatusError)
        assert excinfo.value.response.status_code == 302
        assert excinfo.value.request is not None

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_3xx_raises_http_client_error(self):
        respx.get("http://async.test/moved").mock(return_value=httpx.Response(
            301, headers={"Location": "http://async.test/elsewhere"},
        ))
        async with AsyncHttpClient(base_url="http://async.test") as c:
            with pytest.raises(HttpClientError):
                await c.get("/moved")

    @respx.mock
    def test_3xx_error_code_degrades_quietly(self):
        respx.get("http://api.test/moved").mock(return_value=httpx.Response(
            307, headers={"Location": "http://api.test/elsewhere"},
        ))
        c = HttpClient(base_url="http://api.test")
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/moved")
        assert excinfo.value.error_code is None
        assert excinfo.value.params == {}



class TestResponseBodyCap:
    """P3-6: 响应体上限——流式读取超限即中止，rogue 对端不再能灌爆任务进程内存。

    cap 是本 SDK 的配置出口（构造参数）；与 packages/autocodeflow-http 的
    同名防护同构（50MB 默认、None 关闭、超限抛 ResponseTooLargeError）。
    """

    @respx.mock
    def test_sync_oversized_body_aborts_with_typed_error(self):
        respx.get("http://api.test/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=100)
        with pytest.raises(ResponseTooLargeError, match="max_response_bytes=100"):
            c.get("/big")

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_oversized_body_aborts_with_typed_error(self):
        respx.get("http://async.test/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        async with AsyncHttpClient(base_url="http://async.test", max_response_bytes=100) as c:
            with pytest.raises(ResponseTooLargeError, match="max_response_bytes=100"):
                await c.get("/big")

    @respx.mock
    def test_sync_body_under_cap_passes_through(self):
        respx.get("http://api.test/ok").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=1000)
        resp = c.get("/ok")
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}

    @pytest.mark.asyncio
    @respx.mock
    async def test_async_body_under_cap_passes_through(self):
        respx.get("http://async.test/ok").mock(
            return_value=httpx.Response(200, json={"ok": True})
        )
        async with AsyncHttpClient(base_url="http://async.test", max_response_bytes=1000) as c:
            resp = await c.get("/ok")
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}

    @respx.mock
    def test_cap_none_restores_unbounded_read(self):
        respx.get("http://api.test/big").mock(
            return_value=httpx.Response(200, content=b"x" * 1000)
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=None)
        resp = c.get("/big")
        assert resp.status_code == 200
        assert len(resp.content) == 1000

    @respx.mock
    def test_declared_content_length_over_cap_aborts_before_read(self):
        respx.get("http://api.test/declared").mock(
            return_value=httpx.Response(
                200, headers={"content-length": str(64 * 1024 * 1024)}, content=b"tiny"
            )
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=1000)
        with pytest.raises(ResponseTooLargeError, match="declared content-length"):
            c.get("/declared")

    @respx.mock
    def test_post_and_put_still_work_with_cap(self):
        """非 GET 动词也走 capped 读取——json= 形参不受重构影响。"""
        respx.post("http://api.test/items").mock(
            return_value=httpx.Response(201, json={"id": "1"})
        )
        respx.put("http://api.test/items/1").mock(
            return_value=httpx.Response(200, json={"id": "1"})
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=1000)
        assert c.post("/items", json={"name": "x"}).status_code == 201
        assert c.put("/items/1", json={"name": "y"}).status_code == 200

    def test_default_cap_is_exported_and_wired(self):
        from autoflow_sdk import DEFAULT_MAX_RESPONSE_BYTES as PKG_DEFAULT
        assert PKG_DEFAULT == 50 * 1024 * 1024
        assert HttpClient()._max_response_bytes == PKG_DEFAULT
        assert AsyncHttpClient()._max_response_bytes == PKG_DEFAULT

    @respx.mock
    def test_error_surface_still_works_with_cap(self):
        """帽内 4xx 依旧走 HttpClientError（capped 读取不改变错误契约）。"""
        respx.get("http://api.test/err").mock(
            return_value=httpx.Response(
                404,
                json={"code": 404, "message": "nope", "errorCode": "TASK_NOT_FOUND"},
            )
        )
        c = HttpClient(base_url="http://api.test", max_response_bytes=1000)
        with pytest.raises(HttpClientError) as excinfo:
            c.get("/err")
        assert excinfo.value.error_code == "TASK_NOT_FOUND"
