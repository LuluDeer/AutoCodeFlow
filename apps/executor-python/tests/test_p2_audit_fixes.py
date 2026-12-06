"""P2 批（执行器服务审计 2026-10-26）的修复钉住测试。

覆盖四项审计发现：
- P2-4：心跳载荷补 `maxConcurrentTasks`（admin 容量核算不再依赖注册期快照）；
- P2-5：`heartbeat_interval_seconds` 钳到 5..60（node config.ts 同款）；
- P2-9：accept 对 timeout 三键（timeoutSeconds/timeout_seconds/timeout）的
  1..86400 边界手检——负值此前被 `_clamp_timeout_seconds` 静默钳成 1 秒；
- P2-10：请求体 2MB 上限（对齐 node express.json limit='2mb'）。
"""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

import scheduler as scheduler_module
from config import settings

try:  # Python 3.11+：内建异常组
    _ExceptionGroup = ExceptionGroup
except NameError:  # pragma: no cover - Python 3.10（README 声明的最低版本）
    from exceptiongroup import ExceptionGroup as _ExceptionGroup


def _create_mock_response(status_code: int = 200) -> httpx.Response:
    request = httpx.Request('POST', 'http://test.com')
    return httpx.Response(status_code, request=request)


async def _capture_heartbeat_body(mock_client) -> dict:
    """跑一次 _send_heartbeat，返回发往 admin 的 JSON 载荷。"""
    with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
         patch('scheduler.psutil.virtual_memory') as mem_mock:
        mem_mock.return_value = SimpleNamespace(percent=2.0)
        await scheduler_module._send_heartbeat(mock_client, 'test-token')
    return mock_client.post.call_args.kwargs['json']


# ---------------------------------------------------------------------------
# P2-4：心跳载荷补 maxConcurrentTasks
# ---------------------------------------------------------------------------

class TestHeartbeatCarriesMaxConcurrentTasks:
    """P2-4：admin 容量核算不再依赖注册期快照（node scheduler.ts E9 对齐）。"""

    @pytest.mark.asyncio
    async def test_heartbeat_carries_max_concurrent_tasks(self, monkeypatch):
        monkeypatch.setattr(settings, 'max_concurrent_tasks', 7)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=_create_mock_response(200))
        body = await _capture_heartbeat_body(mock_client)

        assert body['maxConcurrentTasks'] == 7

    @pytest.mark.asyncio
    async def test_heartbeat_reflects_hot_reloaded_value(self, monkeypatch):
        """热更语义：reload 改 settings 后，下一个心跳回传新值（读属性而非
        注册期快照）——这是本修复的存在理由。"""
        monkeypatch.setattr(settings, 'max_concurrent_tasks', 10)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=_create_mock_response(200))
        body = await _capture_heartbeat_body(mock_client)
        assert body['maxConcurrentTasks'] == 10

        monkeypatch.setattr(settings, 'max_concurrent_tasks', 3)
        mock_client2 = AsyncMock()
        mock_client2.post = AsyncMock(return_value=_create_mock_response(200))
        body2 = await _capture_heartbeat_body(mock_client2)
        assert body2['maxConcurrentTasks'] == 3

    def test_heartbeat_payload_key_always_present(self):
        """逐键断言：键始终存在（三态纪律——发送即事实，缺键 = 旧执行器）。"""
        payload = scheduler_module._heartbeat_payload(1.0, 2.0)
        assert 'maxConcurrentTasks' in payload
        assert payload['maxConcurrentTasks'] == settings.max_concurrent_tasks


# ---------------------------------------------------------------------------
# P2-5：heartbeat_interval_seconds 钳到 5..60
# ---------------------------------------------------------------------------

class TestHeartbeatIntervalClamp:
    """P2-5：0/负值防心跳风暴，>60 防 admin 判死窗外静默摘除。"""

    def _make(self, value: int):
        from config import Settings
        return Settings(heartbeat_interval_seconds=value)

    def test_zero_clamps_to_5(self):
        assert self._make(0).heartbeat_interval_seconds == 5

    def test_negative_clamps_to_5(self):
        assert self._make(-30).heartbeat_interval_seconds == 5

    def test_below_min_clamps_to_5(self):
        assert self._make(1).heartbeat_interval_seconds == 5

    def test_upper_bound_60_kept(self):
        assert self._make(60).heartbeat_interval_seconds == 60

    def test_above_max_clamps_to_60(self):
        assert self._make(300).heartbeat_interval_seconds == 60

    def test_default_30_unchanged(self):
        from config import Settings
        assert Settings().heartbeat_interval_seconds == 30

    def test_in_range_values_unchanged(self):
        assert self._make(5).heartbeat_interval_seconds == 5
        assert self._make(30).heartbeat_interval_seconds == 30


# ---------------------------------------------------------------------------
# P2-9：accept 对 timeout 三键的 1..86400 边界手检
# ---------------------------------------------------------------------------

@pytest.fixture()
def execute_module():
    from routers import execute as execute_module
    return execute_module


async def _noop_run_and_callback(req, entry=None):
    """accept 用例的后台任务替身：登记路径的真实 _run_and_callback 会跑
    prepare（git/解释器探测/子进程），测试绝不能让它落地。

    语义必须忠实于真身：accept 成功路径已 increment_running（非预留模式），
    真身的 finally 无条件 decrement_running——替身同样要归还，否则账本
    泄漏会让后续用例（如 TestHeartbeatReservedSlots 的预留断言）复现
    「上限满 → 预留 False」的假象。"""
    import scheduler as _sched
    from routers.execute import unregister_live_execution
    _sched.decrement_running()
    unregister_live_execution(req.executionId)


class TestAcceptTimeoutBounds:
    """P2-9：`timeout_seconds: -5` 在 node 上 400、在 python 上曾钳成 1 秒。"""

    @pytest.mark.asyncio
    @pytest.mark.parametrize('key,value', [
        ('timeoutSeconds', -1),
        ('timeout_seconds', -5),
        ('timeout', -1),
        ('timeoutSeconds', 86401),
        ('timeout_seconds', 86401),
        ('timeout', 86401),
    ])
    async def test_out_of_bounds_timeout_rejected_before_registration(
            self, execute_module, key, value):
        req = execute_module.ExecuteRequest(
            executionId='exec-timeout-bound-1',
            task={'runtime': 'python', key: value},
        )
        with pytest.raises(execute_module.ExecutionRejected) as exc:
            await execute_module.accept_execution(req)
        assert exc.value.status_code == 400
        assert '1..86400' in exc.value.detail
        # 400 形态必须发生在登记之前：live 表不得留下该 executionId
        assert not execute_module.execution_exists('exec-timeout-bound-1')

    @pytest.mark.asyncio
    @pytest.mark.parametrize('key,value', [
        ('timeoutSeconds', 0),
        ('timeout_seconds', 0),
        ('timeout', 0),
    ])
    async def test_zero_is_explicitly_unbounded_not_rejected(
            self, execute_module, monkeypatch, key, value):
        """0 = 显式不限时（E-02 契约），手检必须放行——反证：若误拒 0，
        admin 默认创建的任务（timeout=0）会全部 400。run_task 全桩，仅验证
        accept 放行。"""
        monkeypatch.setattr(execute_module, '_run_and_callback',
                            _noop_run_and_callback)
        monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 0)
        monkeypatch.setattr(execute_module.settings, 'work_dir',
                            '/tmp/acf-p2-zero-wd')
        req = execute_module.ExecuteRequest(
            executionId=f'exec-zero-ok-{key}',
            task={'runtime': 'python', key: 0},
        )
        result = execute_module.accept_execution(req)
        assert result['status'] == 'accepted'

    @pytest.mark.asyncio
    async def test_string_timeout_rejected(self, execute_module):
        """字符串形态在协议闸（strict）就该被拒——本手检不放松它。"""
        req = execute_module.ExecuteRequest(
            executionId='exec-timeout-str',
            task={'runtime': 'python', 'timeout_seconds': '3600'},
        )
        with pytest.raises(execute_module.ExecutionRejected) as exc:
            await execute_module.accept_execution(req)
        assert exc.value.status_code == 400

    @pytest.mark.asyncio
    async def test_in_bounds_timeout_accepted(self, execute_module, monkeypatch):
        """1 与 86400（合法边界）必须穿过 accept 手检。run_task 全桩。"""
        monkeypatch.setattr(execute_module, '_run_and_callback',
                            _noop_run_and_callback)
        monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 0)
        monkeypatch.setattr(execute_module.settings, 'work_dir',
                            '/tmp/acf-p2-bounds-wd')

        for i, value in enumerate([1, 86400]):
            eid = f'exec-timeout-ok-{i}'
            req = execute_module.ExecuteRequest(
                executionId=eid,
                task={'runtime': 'python', 'timeout_seconds': value},
            )
            result = execute_module.accept_execution(req)
            assert result['status'] == 'accepted'

    @pytest.mark.asyncio
    async def test_protocol_vector_negative_alias_rejected_by_generated_schema(
            self):
        """protocol.json P2-9 向量：生成物必须拒 timeout_seconds 越界。"""
        from generated.protocol_schemas import TaskConfig
        from pydantic import ValidationError

        for payload in (
                {'timeout_seconds': -5},
                {'timeout_seconds': 86401},
                {'timeout_seconds': -1},
        ):
            with pytest.raises(ValidationError) as exc:
                TaskConfig.model_validate(payload)
            assert ('timeout_seconds',) == tuple(
                str(p) for p in exc.value.errors()[0]['loc'])

    def test_protocol_vectors_present_in_contract_file(self):
        """契约文件必须携带 P2-9 新向量（防向量被清掉后断言永真）。"""
        from pathlib import Path
        protocol_path = (Path(__file__).parents[3] / 'packages'
                         / 'executor-protocol' / 'protocol.json')
        protocol = json.loads(protocol_path.read_text(encoding='utf-8'))
        vectors = {v['name']: v for v in
                   protocol['schemaVectors']['TaskConfig']['invalid']}
        assert 'timeout_seconds-below-min' in vectors
        assert vectors['timeout_seconds-below-min']['payload'] == {
            'timeout_seconds': -5}
        assert vectors['timeout_seconds-below-min']['expectErrorPath'] == [
            'timeout_seconds']
        assert 'timeout_seconds-above-max' in vectors
        # schema 边界字段必须在
        field = protocol['schemas']['TaskConfig']['properties']['timeout_seconds']
        assert field.get('minimum') == 0
        assert field.get('maximum') == 86400


# ---------------------------------------------------------------------------
# P2-10：请求体 2MB 上限
# ---------------------------------------------------------------------------

class TestRequestBodySizeLimit:
    """P2-10：uvicorn 默认不限长 → Content-Length 预检 + 流式计数双闸。"""

    @pytest.fixture()
    def size_client(self):
        # TEST-CLOCK（审计 optimization-2026-12-01 test-suite.md P5 第 3 项）：
        # `main.lifespan` 里有**两处真实等待**，都与本节要守的「Content-Length
        # 预检 + 流式计数」双闸无关，但每个 TestClient 实例都要各付一次：
        #   1) 启动的中台可达性探测失败会 `await asyncio.sleep(1)` + `sleep(2)`
        #      退避重试 ⇒ 无 admin-api 的环境白等 3.0s（实测 setup 3.02s/例）。
        #      仓内既有用法就是把它换成恒成功的替身（test_callback_persistence /
        #      test_maintenance / test_kill 共 6 处），这里沿用；
        #   2) 停机 drain 先 `_callback_retry_stop.set()` 再等后台重发任务收尾，
        #      而该任务正卡在 `asyncio.sleep(CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS)`
        #      （1.0s）里 ⇒ teardown 固定白等 1.0s。把**扫描间隔**换成 10ms
        #      后，stop 判定在 10ms 内被看到（语义不变：仍然是「等一轮扫描结束
        #      再退出」，只是那一轮变短了）。
        from routers import execute as execute_module

        from main import app

        with patch('main.check_admin_api_connectivity',
                   new=AsyncMock(return_value=True)), \
             patch.object(execute_module, 'CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS', 0.01):
            with TestClient(app, headers={'Authorization': 'Bearer testsecret'}) as c:
                yield c

    def test_oversized_content_length_rejected_413(self, size_client):
        payload = {'executionId': 'exec-big', 'task': {'runtime': 'python'}}
        body = json.dumps(payload).encode()
        resp = size_client.post(
            '/api/execute',
            content=body,
            headers={
                'Authorization': 'Bearer testsecret',
                'Content-Type': 'application/json',
                'Content-Length': str(3 * 1024 * 1024),
            },
        )
        assert resp.status_code == 413

    def test_normal_request_unaffected(self, size_client, monkeypatch):
        """2MB 内的合法载荷照常进入 accept（中间件零误伤）。"""
        import routers.execute as execute_module

        monkeypatch.setattr(execute_module, '_run_and_callback',
                            _noop_run_and_callback)
        monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 0)
        monkeypatch.setattr(execute_module.settings, 'work_dir',
                            '/tmp/acf-p2-10-workdir')

        payload = {'executionId': 'exec-p2-10-ok', 'task': {'runtime': 'python'}}
        resp = size_client.post('/api/execute', json=payload)
        assert resp.status_code == 200
        assert resp.json()['status'] == 'accepted'

    def test_2mb_limit_constant_matches_node(self):
        from request_size_limit import MAX_BODY_BYTES
        assert MAX_BODY_BYTES == 2 * 1024 * 1024

    # ------------------------------------------------------------------
    # 2026-12-06 回归：chunked（无 Content-Length）超限必须 413
    #
    # 旧行为两道坑：
    #   ① 纯 Starlette 下游：`_BodyTooLarge` 被 BaseHTTPMiddleware 的 anyio
    #      TaskGroup 包成 ExceptionGroup ⇒ `except _BodyTooLarge` 捕获不到 ⇒ 500；
    #   ② 真实 /api/execute：FastAPI body 解析把读取异常统一吞成 400
    #      （"There was an error parsing the body"）⇒ 中间件根本看不到异常。
    # 期望：两条路径都是 413，且超限即停止读取（node 侧同载荷即 413）。
    # ------------------------------------------------------------------

    @pytest.mark.asyncio
    async def test_chunked_oversize_rejected_413_and_stops_early(self):
        """真实 /api/execute：chunked 3MB ⇒ 413，且已读字节 < 声明载荷。"""
        from main import app

        chunk = b'x' * (256 * 1024)
        total = 3 * 1024 * 1024
        consumed = {'bytes': 0}

        async def chunked_body():
            while consumed['bytes'] < total:
                consumed['bytes'] += len(chunk)
                yield chunk

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
                transport=transport, base_url='http://testserver') as client:
            resp = await client.post(
                '/api/execute',
                content=chunked_body(),
                headers={
                    'Authorization': 'Bearer testsecret',
                    'Content-Type': 'application/json',
                },
            )

        assert resp.status_code == 413, resp.text
        detail = resp.json()['detail']
        assert '请求体超过' in detail
        assert consumed['bytes'] < total, (
            f'已读 {consumed["bytes"]} / {total} 字节 —— 超限后仍在继续读取'
        )
        # 响应里的 received 是**服务端**计数：也必须 < 声明载荷（不是把整包读完才拒）。
        import re
        match = re.search(r'received ≈ (\d+)', detail)
        assert match is not None, detail
        assert int(match.group(1)) < total, (
            f'服务端计数 {match.group(1)} / {total} —— 未在读 body 时提前短路'
        )

    @pytest.mark.asyncio
    async def test_chunked_under_limit_passes(self, monkeypatch):
        """chunked 合法载荷（<2MB）照常透传到 accept（中间件零误伤）。"""
        import routers.execute as execute_module
        from main import app

        monkeypatch.setattr(execute_module, '_run_and_callback',
                            _noop_run_and_callback)
        monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 0)
        monkeypatch.setattr(execute_module.settings, 'work_dir',
                            '/tmp/acf-p2-10-workdir')

        payload = {'executionId': 'exec-p2-10-chunked-ok',
                   'task': {'runtime': 'python'}}
        body = json.dumps(payload).encode()
        chunks = [body[i:i + 4096] for i in range(0, len(body), 4096)]

        async def chunked_body():
            for part in chunks:
                yield part

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
                transport=transport, base_url='http://testserver') as client:
            resp = await client.post(
                '/api/execute',
                content=chunked_body(),
                headers={
                    'Authorization': 'Bearer testsecret',
                    'Content-Type': 'application/json',
                },
            )

        assert resp.status_code == 200, resp.text
        assert resp.json()['status'] == 'accepted'

    @pytest.mark.asyncio
    async def test_nested_exception_group_mapped_to_413(self):
        """纯 Starlette 下游：嵌套 ExceptionGroup 里的 _BodyTooLarge 也要转 413。

        旧实现只 `except _BodyTooLarge` ⇒ 异常组冒到 ServerErrorMiddleware ⇒ 500。
        本用例同时反证「只展开一层」不够：anyio 的包装可能嵌套多层。
        """
        from starlette.applications import Starlette
        from starlette.routing import Route

        from request_size_limit import _BodyTooLarge, RequestSizeLimitMiddleware

        async def boom(request):
            inner = _ExceptionGroup('inner', [_BodyTooLarge(4242)])
            raise _ExceptionGroup('outer', [inner])

        app = Starlette(routes=[Route('/boom', boom, methods=['POST'])])
        app.add_middleware(RequestSizeLimitMiddleware, max_bytes=2 * 1024 * 1024)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
                transport=transport, base_url='http://testserver') as client:
            resp = await client.post('/boom', content=b'{}')

        assert resp.status_code == 413, resp.text
        assert '4242' in resp.json()['detail']

    def test_find_body_too_large_recurses_and_rejects_other_groups(self):
        """helper 递归找叶子；不含 _BodyTooLarge 的异常组返回 None（由 dispatch 原样 reraise）。"""
        from request_size_limit import _BodyTooLarge, _find_body_too_large

        found = _find_body_too_large(
            _ExceptionGroup('a', [_ExceptionGroup('b', [_BodyTooLarge(7)])])
        )
        assert isinstance(found, _BodyTooLarge)
        assert found.received == 7
        assert _find_body_too_large(_ExceptionGroup('a', [ValueError('other')])) is None

    @staticmethod
    def _request_probe():
        from starlette.requests import Request

        scope = {
            'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1',
            'method': 'POST', 'scheme': 'http', 'path': '/probe',
            'raw_path': b'/probe', 'query_string': b'', 'root_path': '',
            'headers': [], 'server': ('testserver', 80),
            'client': ('127.0.0.1', 12345),
        }

        async def empty_receive():
            return {'type': 'http.request', 'body': b'', 'more_body': False}

        return Request(scope, empty_receive)

    @pytest.mark.asyncio
    async def test_dispatch_maps_bare_body_too_large(self):
        """`_BodyTooLarge` 直接冒到 dispatch（无异常组包装）时也转 413。"""
        from request_size_limit import _BodyTooLarge, RequestSizeLimitMiddleware

        middleware = RequestSizeLimitMiddleware(app=None)

        async def call_next(_request):
            raise _BodyTooLarge(99)

        resp = await middleware.dispatch(self._request_probe(), call_next)
        assert resp.status_code == 413
        assert '99' in resp.body.decode('utf-8')

    @pytest.mark.asyncio
    async def test_dispatch_reraises_unrelated_exception_group(self):
        """不含 `_BodyTooLarge` 的异常组原样抛出（不把无关故障改写成 413）。"""
        from request_size_limit import RequestSizeLimitMiddleware

        middleware = RequestSizeLimitMiddleware(app=None)

        async def call_next(_request):
            raise _ExceptionGroup('outer', [ValueError('boom')])

        with pytest.raises(_ExceptionGroup):
            await middleware.dispatch(self._request_probe(), call_next)
