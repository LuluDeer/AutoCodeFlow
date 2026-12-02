"""R5（task-25）：python 侧 ``LogStreamPusher`` 的**断线重连补传顺序**。

与 node 侧 ``log-stream-pusher.reconnect.spec.ts`` 是**同一组断言**——两侧写的是
同一张 admin 表（``ExecutionLogLine``，按 ``fromLine + i`` 落库），断线语义必须
逐条一致，否则同一部署下"python 执行器的日志补齐、node 的缺一段"这种差异只会在
出故障时才被发现。

本文件用**真实本地 http server**（不是 MockTransport 替身）做可控 admin，因为
断线有两种形态，替身只能造出第一种：

  ① 建连前断（请求没到 admin）；
  ② **admin 已落库，响应在回程丢**（客户端只看到异常）。

形态 ② 才是重连补传的核心：执行器必须重发同一片，而 admin 侧必须幂等。

断言：
  · 重连后**续传起点** ``fromLine`` = 未确认的最小行号（不跳号）；
  · 最终 admin 侧收到的行集合与执行器产出的**逐行相等**（不重不漏）；
  · 重发同一片时 admin 收到的 fromLine 重复是**允许**的，契约是 admin
    ``appendLogChunk`` 的 first-write-wins 幂等（本文件用同语义的假 admin 验证）。
"""
import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import log_stream_pusher as lsp
from log_stream_pusher import MAX_PUSH_ATTEMPTS, LogStreamPusher


class _FakeAdmin:
    """按 fromLine + i 落库，**同号不同内容保留首次**（= admin first-write-wins）。"""

    def __init__(self):
        self.store: dict[int, str] = {}
        self.received: list[dict] = []
        self.drop_response_on: set[int] = set()
        self.drop_before_write_on: set[int] = set()
        self.request_count = 0
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    # ---- HTTP 侧（同步线程，由 _FakeAdmin 自己管） ----
    def _handle(self, body: bytes) -> tuple[int, bytes]:
        self.request_count += 1
        n = self.request_count
        if n in self.drop_before_write_on:
            return (-1, b'')  # 调用方负责断开
        try:
            parsed = json.loads(body.decode('utf-8'))
        except Exception:
            return (400, b'bad json')
        self.received.append(parsed)
        for i, line in enumerate(parsed.get('lines', [])):
            self.store.setdefault(parsed['fromLine'] + i, line)
        if n in self.drop_response_on:
            return (-1, b'')
        return (200, json.dumps({'count': len(parsed.get('lines', []))}).encode())

    def start(self) -> int:
        admin = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def do_POST(self):  # noqa: N802 - stdlib 命名
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(length) if length else b''
                status, payload = admin._handle(body)
                if status < 0:
                    # 已落库但响应回程丢：直接关连接，客户端只能看到异常。
                    self.close_connection = True
                    try:
                        self.connection.close()
                    except Exception:
                        pass
                    return
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args):  # 静音
                return

        self._server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self._server.server_address[1]

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def lines(self) -> list[str]:
        return [self.store[k] for k in sorted(self.store)]


@pytest.fixture
def admin_env(monkeypatch):
    """把 pusher 的出站目标指向本地假 admin（真实 socket，不是 MockTransport）。"""
    admin = _FakeAdmin()
    port = admin.start()

    async def fake_token():
        return 'REAL-TOKEN'

    class _Client:
        """最小 httpx 兼容壳：把 (method, url, json=, headers=) 映射成真实 HTTP。"""

        async def post(self, url, *, headers=None, json=None, timeout=None):
            return await _post_via_socket(url, headers, json)

    async def _post_via_socket(url, headers, payload):
        import urllib.request

        def _blocking():
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode('utf-8'),
                headers={**(headers or {}), 'Content-Type': 'application/json'},
                method='POST',
            )
            try:
                with urllib.request.urlopen(req, timeout=5) as resp:
                    return resp.status, resp.read()
            except Exception as err:  # 断连 / 4xx / 5xx 都走同一条失败路径
                return getattr(err, 'code', None), str(err).encode('utf-8')

        # 真实网络 IO 放到线程里，保留 await 挂起点（CancelledError 分支需要）。
        status, body = await asyncio.to_thread(_blocking)
        if status is None:
            raise RuntimeError(f'connection dropped: {body!r}')
        return _Resp(status, body)

    class _Resp:
        def __init__(self, status_code, content):
            self.status_code = status_code
            self._content = content
            self.text = content.decode('utf-8', 'replace')

    async def fake_request_with_self_heal(client, method, url, *, token=None, headers=None, **kwargs):
        return await _post_via_socket(
            url, {**(headers or {}), 'Authorization': f'Bearer {token}'}, kwargs.get('json')
        )

    monkeypatch.setattr(lsp, 'get_current_token', fake_token)
    monkeypatch.setattr(lsp, 'request_with_self_heal', fake_request_with_self_heal)
    monkeypatch.setattr(lsp, 'build_admin_api_url', lambda path: f'http://127.0.0.1:{port}/api{path}')
    import scheduler

    monkeypatch.setattr(scheduler, 'get_http_client', lambda: object())
    try:
        yield admin
    finally:
        admin.stop()


def _run(coro):
    return asyncio.run(coro)


def test_reconnect_resumes_from_unacked_line_without_gap(admin_env):
    """① 中段断线（admin 已落库、响应丢失）→ 续传起点是未确认的最小行号。"""
    admin = admin_env
    admin.drop_response_on.add(2)  # 第 2 片落库后断响应

    pusher = LogStreamPusher('exec-py-1')

    async def scenario():
        for i in range(250):
            await pusher.add_line(f'line-{i}')
        await pusher.final_flush()  # 片1 成功、片2 落库但客户端看到失败
        first_round = [c['fromLine'] for c in admin.received]
        await pusher.final_flush()  # 重连：从片2 续传

        return first_round

    first_round = _run(scenario())
    assert first_round == [0, 100], f'首次投递应只有片1/片2，实际 {first_round}'

    second_round = [c['fromLine'] for c in admin.received[2:]]
    # 断言点：续传起点 = 未确认的最小行号（100），而不是跳过它从 200 开始。
    assert second_round[0] == 100, f'续传起点错误：{second_round}'
    assert second_round == [100, 200], f'续传顺序错误：{second_round}'

    # ② 最终行集合逐行相等（不重不漏）。
    assert admin.lines() == [f'line-{i}' for i in range(250)]
    assert len(admin.store) == 250


def test_reconnect_before_connect_retries_same_from_line(admin_env):
    """① 建连前断（admin 未落库）→ 同一 fromLine 重发。"""
    admin = admin_env
    admin.drop_before_write_on.add(1)

    pusher = LogStreamPusher('exec-py-2')

    async def scenario():
        for i in range(150):
            await pusher.add_line(f'l-{i}')
        await pusher.final_flush()  # 片1 建连即断
        assert admin.received == []
        await pusher.final_flush()  # 重连：从 0 重新开始

    _run(scenario())
    assert [c['fromLine'] for c in admin.received] == [0, 100]
    assert admin.lines() == [f'l-{i}' for i in range(150)]


def test_reconnect_keeps_line_order_when_new_lines_arrive(admin_env):
    """② 断线窗口内继续产出：补传不得把新行插到缺口前面。"""
    admin = admin_env
    admin.drop_response_on.add(1)

    pusher = LogStreamPusher('exec-py-3')

    async def scenario():
        for i in range(100):
            await pusher.add_line(f'a-{i}')
        await pusher.final_flush()  # 落库但失败 → 回填
        for i in range(100):
            await pusher.add_line(f'b-{i}')
        await pusher.final_flush()  # 重连：先补片1，再发片2

    _run(scenario())
    from_lines = [c['fromLine'] for c in admin.received]
    assert from_lines == sorted(from_lines), f'到达顺序与行号相反：{from_lines}'
    assert admin.lines() == [f'a-{i}' for i in range(100)] + [f'b-{i}' for i in range(100)]


def test_drop_after_retry_budget_leaves_marker_on_gap_line(admin_env):
    """② 断线超过重试上限 → 丢片留 marker，落在缺口行号上（不静默）。"""
    admin = admin_env
    for n in range(1, MAX_PUSH_ATTEMPTS + 1):
        admin.drop_before_write_on.add(n)

    pusher = LogStreamPusher('exec-py-4')

    async def scenario():
        await pusher.add_line('doomed-line')
        for _ in range(MAX_PUSH_ATTEMPTS):
            await pusher.final_flush()
        await pusher.final_flush()  # marker

    _run(scenario())
    marker = next(
        (c for c in admin.received
         if len(c['lines']) == 1 and 'dropped after repeated push failures' in c['lines'][0]),
        None,
    )
    assert marker is not None, f'没有留下丢行 marker：{admin.received}'
    assert marker['fromLine'] == 0


def test_resend_same_chunk_is_idempotent(admin_env):
    """③ 契约：同 fromLine 同内容重发 = 幂等成功（admin first-write-wins）。"""
    admin = admin_env
    pusher = LogStreamPusher('exec-py-5')

    async def scenario():
        for i in range(10):
            await pusher.add_line(f'x-{i}')
        await pusher.final_flush()
        # 等价于客户端重发同一片（已落库、客户端以为失败）
        await lsp.request_with_self_heal(
            None, 'post', lsp.build_admin_api_url('/executions/exec-py-5/logs'),
            token='REAL-TOKEN', json={'fromLine': 0, 'lines': [f'x-{i}' for i in range(10)]},
        )

    _run(scenario())
    assert len(admin.store) == 10, '重发同一片不得产生重复行'
    assert admin.lines() == [f'x-{i}' for i in range(10)]


def test_backpressure_marker_is_not_duplicated_by_reconnect(admin_env):
    """② marker 不重复：一次背压窗口只产生一条（补传不得放大）。"""
    admin = admin_env
    pusher = LogStreamPusher('exec-py-6')

    async def scenario():
        for i in range(1001):
            await pusher.add_line(f'p-{i}')
        await pusher.final_flush()
        await pusher.final_flush()

    _run(scenario())
    markers = [c for c in admin.received if 'dropped by local backpressure' in (c['lines'][0] or '')]
    assert len(markers) == 1, f'marker 被放大成 {len(markers)} 条：{markers}'
